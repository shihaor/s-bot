import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readdir as readdirAsync, stat as statAsync } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

/**
 * 会话工作区的只读浏览 + 改动统计。
 *
 * 改动对比用 git，但 **仓库放在数据目录里**（`data/opencode/baselines/<会话>.git`），
 * 工作区里不放 `.git`：避免执行引擎把会话工作区当成 git 项目根、改变智能体的工作目录。
 * 首次访问时提交一次 baseline，之后 agent 改的/新建的文件都能算出改动行数并做只读 diff。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.cache', '.idea', '.vscode', 'dist', 'build', '.next']);
/** 建改动基线时额外跳过的构建产物目录（只影响改动追踪，不影响文件树显示） */
const BASELINE_SKIP_DIRS = new Set([...SKIP_DIRS, 'target', 'out', 'release', 'coverage', '.gradle', '.turbo', '.mvn', 'vendor']);
/** 超过这个规模就不做全量基线快照：大目录建基线要扫描/复制大量文件，会拖慢绑定目录和发消息 */
const MAX_BASELINE_FILES = Number(process.env.SBOT_BASELINE_MAX_FILES ?? 4000);
const MAX_BASELINE_MB = Number(process.env.SBOT_BASELINE_MAX_MB ?? 120);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_ENTRIES = 1500;
const MAX_DEPTH = 6;

const EXCLUDES = [
  'node_modules/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.cache/',
  'dist/',
  'build/',
  'target/',
  'out/',
  'release/',
  'coverage/',
  '.gradle/',
  '.next/',
  '.turbo/',
  'AGENTS.md',
  '*.log',
  '*.jar',
  '*.war',
  '*.class',
  '*.zip',
  '*.7z',
  '*.tar',
  '*.gz',
  '*.exe',
  '*.dll',
  '*.so',
  '*.dylib',
  '*.db',
  '*.sqlite',
  '*.sqlite3',
  '*.bin',
  '.DS_Store',
  'Thumbs.db',
  '',
].join('\n');

function repoDirFor(workTree: string): string {
  // 用路径哈希做仓库名：不同会话绑定同一个目录时共用 baseline，也不会撞名
  const key = createHash('sha1').update(resolve(workTree).toLowerCase()).digest('hex').slice(0, 16);
  return join(dataDir, 'opencode', 'baselines', `${key}.git`);
}

function runGit(args: string[], opts: { cwd?: string; timeout?: number } = {}): Promise<{ ok: boolean; out: string }> {
  return new Promise((res) => {
    try {
      execFile('git', ['-c', 'core.quotepath=false', ...args], {
        cwd: opts.cwd,
        windowsHide: true,
        timeout: opts.timeout ?? 15000,
        maxBuffer: 16 * 1024 * 1024,
      }, (err, stdout, stderr) => {
        res({ ok: !err, out: String(stdout || '') + (err ? String(stderr || '') : '') });
      });
    } catch (e) {
      res({ ok: false, out: String(e) });
    }
  });
}

/** 带独立仓库目录的 git 调用 */
function repoGit(repo: string, workTree: string, args: string[], timeout = 15000): Promise<{ ok: boolean; out: string }> {
  return runGit([`--git-dir=${repo}`, `--work-tree=${workTree}`, ...args], { timeout });
}

/** 工作区 baseline：仓库建在数据目录，只提交一次；没装 git 或目录过大就静默跳过。
 *  并发调用（绑定接口 + 代码面板同时请求）会复用同一个 job，避免索引锁冲突。 */
const baselineJobs = new Map<string, Promise<string>>();
const changesCache = new Map<string, { at: number; value: WorkspaceChanges }>();
const changesJobs = new Map<string, Promise<WorkspaceChanges>>();
const CHANGES_TTL_MS = 3000;

/** 只有真正提交成功的 baseline 才算就绪（git init 后 HEAD 文件马上就有，不能只看 HEAD） */
function baselineReady(repo: string): boolean {
  try {
    const headFile = join(repo, 'HEAD');
    if (!existsSync(headFile)) return false;
    const head = readFileSync(headFile, 'utf8').trim();
    if (head.startsWith('ref:')) {
      const ref = head.slice(4).trim();
      return !!ref && existsSync(join(repo, ref));
    }
    return !!head;
  } catch {
    return false;
  }
}

function skipMarkerFor(repo: string): string {
  return `${repo}.skip.json`;
}

function skippedReasonOf(repo: string): string {
  try {
    const f = skipMarkerFor(repo);
    if (!existsSync(f)) return '';
    const j = JSON.parse(readFileSync(f, 'utf8')) as { reason?: string };
    return String(j?.reason ?? '目录过大');
  } catch {
    return '';
  }
}

function markSkipped(repo: string, reason: string): void {
  try {
    writeFileSync(skipMarkerFor(repo), JSON.stringify({ reason, at: Date.now() }), 'utf8');
  } catch { /* ignore */ }
}

export function hasReadyBaseline(workTree: string): boolean {
  return baselineReady(repoDirFor(workTree));
}

export function baselineStatus(workTree: string): { status: 'ready' | 'pending' | 'skipped' | 'none'; reason?: string } {
  const key = resolve(workTree);
  const repo = repoDirFor(key);
  if (baselineReady(repo)) return { status: 'ready' };
  if (baselineJobs.has(key)) return { status: 'pending' };
  const reason = skippedReasonOf(repo);
  if (reason) return { status: 'skipped', reason };
  return { status: 'none' };
}

/** 快速估算目录规模（跳过常见构建产物/依赖目录，超限立即停止），避免对大仓库做全量 git add */
async function measureBaselineScope(workTree: string): Promise<{ tooLarge: boolean; files: number; bytes: number; reason?: string }> {
  let files = 0;
  let bytes = 0;
  const maxBytes = MAX_BASELINE_MB * 1024 * 1024;
  const stack: string[] = [''];
  while (stack.length) {
    const rel = stack.pop()!;
    let list;
    try {
      list = await readdirAsync(join(workTree, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    const names: string[] = [];
    for (const d of list) {
      if (d.name === 'AGENTS.md' || d.name === '.git') continue;
      const p = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        if (BASELINE_SKIP_DIRS.has(d.name)) continue;
        stack.push(p);
      } else if (d.isFile()) {
        names.push(p);
      }
    }
    if (!names.length) continue;
    files += names.length;
    if (files > MAX_BASELINE_FILES) {
      return { tooLarge: true, files, bytes, reason: `文件数超过 ${MAX_BASELINE_FILES} 个` };
    }
    const sizes = await Promise.all(names.map((p) => statAsync(join(workTree, p)).then((s) => s.size).catch(() => 0)));
    for (const n of sizes) bytes += n;
    if (bytes > maxBytes) {
      return { tooLarge: true, files, bytes, reason: `目录体积超过 ${MAX_BASELINE_MB}MB` };
    }
  }
  return { tooLarge: false, files, bytes };
}

export function ensureGitBaseline(workTree: string): Promise<string> {
  const key = resolve(workTree);
  const repo = repoDirFor(key);
  if (baselineReady(repo)) return Promise.resolve(repo);
  const running = baselineJobs.get(key);
  if (running) return running;
  const job = createBaseline(key).finally(() => baselineJobs.delete(key));
  baselineJobs.set(key, job);
  return job;
}

/** 重新以当前目录状态作为改动基线（重新绑定同一目录时用，避免改动视图停留在很久以前的快照） */
export async function refreshGitBaseline(workTree: string): Promise<string> {
  const key = resolve(workTree);
  changesCache.clear();
  const running = baselineJobs.get(key);
  if (running) { try { await running; } catch { /* ignore */ } }
  const repo = repoDirFor(key);
  try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
  try { rmSync(skipMarkerFor(repo), { force: true }); } catch { /* ignore */ }
  return ensureGitBaseline(key);
}

async function createBaseline(workTree: string): Promise<string> {
  const repo = repoDirFor(workTree);
  try {
    if (!existsSync(workTree)) return '';
    if (baselineReady(repo)) return repo;
    if (skippedReasonOf(repo)) return '';
    const scope = await measureBaselineScope(workTree);
    if (scope.tooLarge) {
      markSkipped(repo, scope.reason ?? '目录过大');
      return '';
    }
    // 上次可能留下没提交成功的半成品仓库，清掉重来
    try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
    mkdirSync(dirname(repo), { recursive: true });
    const init = await runGit(['init', '-q', '--bare', repo]);
    if (!init.ok) return '';
    await repoGit(repo, workTree, ['config', 'core.worktree', workTree.replace(/\\/g, '/')]);
    await repoGit(repo, workTree, ['config', 'core.bare', 'false']);
    try {
      mkdirSync(join(repo, 'info'), { recursive: true });
      writeFileSync(join(repo, 'info', 'exclude'), EXCLUDES, 'utf8');
    } catch { /* ignore */ }
    const add = await repoGit(repo, workTree, ['add', '-A'], 60000);
    if (!add.ok) {
      markSkipped(repo, '建立改动基线超时');
      try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
      return '';
    }
    const commit = await repoGit(repo, workTree, ['-c', 'user.name=S-BOT', '-c', 'user.email=sbot@local', 'commit', '-q', '-m', 'baseline', '--allow-empty'], 30000);
    if (!commit.ok) {
      markSkipped(repo, '建立改动基线失败');
      try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
      return '';
    }
    changesCache.clear();
    return repo;
  } catch {
    return '';
  }
}

/** 把前端传的相对路径收敛到工作区内，越界返回 null */
export function safeRel(dir: string, rel: string): string | null {
  const raw = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!raw) return '';
  if (raw.split('/').some((s) => s === '..' || s === '')) return null;
  const abs = resolve(dir, raw);
  const root = resolve(dir);
  if (abs !== root && !abs.startsWith(root + sep)) return null;
  return raw;
}

export interface TreeEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
  mtime?: number;
}

/** 扁平文件列表（宽度优先，带深度上限），前端自己拼树 */
export function listTree(dir: string): { entries: TreeEntry[]; truncated: boolean } {
  const entries: TreeEntry[] = [];
  let truncated = false;
  const walk = (rel: string, depth: number) => {
    if (truncated) return;
    let list;
    try {
      list = readdirSync(join(dir, rel), { withFileTypes: true });
    } catch {
      return;
    }
    list.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const d of list) {
      if (entries.length >= MAX_ENTRIES) {
        truncated = true;
        return;
      }
      if (d.name.startsWith('.') && d.name !== '.gitignore') continue;
      if (d.name === 'AGENTS.md') continue;
      if (d.isDirectory() && SKIP_DIRS.has(d.name)) continue;
      const path = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        entries.push({ name: d.name, path, type: 'dir' });
        if (depth + 1 < MAX_DEPTH) walk(path, depth + 1);
      } else if (d.isFile()) {
        let size = 0;
        let mtime = 0;
        try {
          const st = statSync(join(dir, path));
          size = st.size;
          mtime = st.mtimeMs;
        } catch { /* ignore */ }
        entries.push({ name: d.name, path, type: 'file', size, mtime });
      }
    }
  };
  walk('', 0);
  // 只留着有文件的目录（例如只剩 AGENTS.md 的智能体目录）
  const filePaths = entries.filter((e) => e.type === 'file').map((e) => e.path);
  const pruned = entries.filter((e) => e.type === 'file' || filePaths.some((p) => p.startsWith(`${e.path}/`)));
  return { entries: pruned, truncated };
}

/** 只列一层目录（懒加载文件树）：返回该目录下的直接子目录和文件 */
export function listDir(dir: string, rel = ''): { entries: TreeEntry[]; truncated: boolean } {
  const clean = String(rel ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const entries: TreeEntry[] = [];
  if (clean && clean.split('/').some((s) => s === '..' || s === '')) return { entries, truncated: false };
  const abs = clean ? join(dir, clean) : dir;
  let list;
  try {
    list = readdirSync(abs, { withFileTypes: true });
  } catch {
    return { entries, truncated: false };
  }
  list.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  let truncated = false;
  for (const d of list) {
    if (entries.length >= 2000) { truncated = true; break; }
    if (d.name.startsWith('.') && d.name !== '.gitignore') continue;
    if (d.name === 'AGENTS.md') continue;
    if (d.isDirectory() && SKIP_DIRS.has(d.name)) continue;
    const path = clean ? `${clean}/${d.name}` : d.name;
    if (d.isDirectory()) {
      entries.push({ name: d.name, path, type: 'dir' });
    } else if (d.isFile()) {
      let size = 0;
      let mtime = 0;
      try {
        const st = statSync(join(abs, d.name));
        size = st.size;
        mtime = st.mtimeMs;
      } catch { /* ignore */ }
      entries.push({ name: d.name, path, type: 'file', size, mtime });
    }
  }
  return { entries, truncated };
}

/** 按文件名/路径搜索文件（用于文件树搜索；限制返回条数） */
export function searchFiles(dir: string, q: string, limit = 200): { entries: TreeEntry[]; truncated: boolean } {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return { entries: [], truncated: false };
  const tree = listTree(dir);
  const hits = tree.entries.filter((e) => e.type === 'file' && e.path.toLowerCase().includes(needle));
  return { entries: hits.slice(0, limit), truncated: tree.truncated || hits.length > limit };
}

export interface ChangeFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
  mtime?: number;
}

export interface WorkspaceChanges {
  git: boolean;
  files: ChangeFile[];
  added: number;
  removed: number;
  /** 没有改动基线时的提示（正在建立 / 目录过大已跳过） */
  notice?: string;
}

const statusOf = (code: string): ChangeFile['status'] => {
  if (code.includes('A') || code.includes('?')) return 'added';
  if (code.includes('D')) return 'deleted';
  return 'modified';
};

async function computeWorkspaceChanges(workTree: string, dir: string, repo: string): Promise<WorkspaceChanges> {
  const empty: WorkspaceChanges = { git: false, files: [], added: 0, removed: 0 };
  const st = await repoGit(repo, workTree, ['status', '--porcelain', '-uall']);
  if (!st.ok) return empty;
  const prefix = relative(workTree, dir).replace(/\\/g, '/');
  const strip = (p: string) => (prefix ? (p.startsWith(`${prefix}/`) ? p.slice(prefix.length + 1) : '') : p);
  const files: ChangeFile[] = [];
  const seen = new Set<string>();
  for (const line of st.out.split('\n')) {
    if (!line.trim()) continue;
    const code = line.slice(0, 2);
    let path = line.slice(3).trim();
    if (path.includes(' -> ')) path = path.split(' -> ').pop()!.trim();
    path = path.replace(/^"|"$/g, '');
    const rel = strip(path);
    if (!rel || seen.has(rel)) continue;
    if (rel === '.gitignore' || rel === 'AGENTS.md' || rel.endsWith('/AGENTS.md')) continue;
    seen.add(rel);
    files.push({ path: rel, status: statusOf(code), added: 0, removed: 0, binary: false });
  }
  if (!files.length) return { git: true, files, added: 0, removed: 0 };
  // 未跟踪文件先标记为 intent-to-add，numstat 才能算出行数
  await repoGit(repo, workTree, ['add', '-N', '.'], 30000);
  const num = await repoGit(repo, workTree, ['diff', '--numstat', 'HEAD'], 30000);
  if (num.ok) {
    for (const line of num.out.split('\n')) {
      if (!line.trim()) continue;
      const [a, r, ...rest] = line.split('\t');
      const path = strip(rest.join('\t').trim().replace(/^"|"$/g, ''));
      if (!path) continue;
      const f = files.find((x) => x.path === path);
      if (!f) continue;
      const binary = a === '-' || r === '-';
      f.binary = binary;
      f.added = binary ? 0 : Number(a) || 0;
      f.removed = binary ? 0 : Number(r) || 0;
    }
  }
  for (const f of files) {
    try { f.mtime = statSync(join(dir, f.path)).mtimeMs; } catch { /* 已删除的文件取不到 mtime */ }
  }
  const added = files.reduce((n, f) => n + f.added, 0);
  const removed = files.reduce((n, f) => n + f.removed, 0);
  return { git: true, files, added, removed };
}

/** 相对 baseline 的改动清单（untracked 也算新增）；带 3 秒缓存 + 并发合并，避免面板轮询反复跑 git */
export async function workspaceChanges(workTree: string, dir: string): Promise<WorkspaceChanges> {
  const repo = repoDirFor(workTree);
  const empty = (notice = ''): WorkspaceChanges => ({
    git: false, files: [], added: 0, removed: 0, ...(notice ? { notice } : {}),
  });
  if (!baselineReady(repo)) {
    const state = baselineStatus(workTree);
    if (state.status === 'skipped') return empty(`已跳过改动追踪（${state.reason ?? '目录过大'}）`);
    if (state.status === 'pending') return empty('正在建立改动基线…');
    return empty();
  }
  const key = `${resolve(workTree)}|${resolve(dir)}`;
  const cached = changesCache.get(key);
  if (cached && Date.now() - cached.at < CHANGES_TTL_MS) return cached.value;
  const inflight = changesJobs.get(key);
  if (inflight) return inflight;
  const job = computeWorkspaceChanges(workTree, dir, repo).finally(() => changesJobs.delete(key));
  changesJobs.set(key, job);
  const value = await job;
  changesCache.set(key, { at: Date.now(), value });
  return value;
}

export interface FileContent {
  path: string;
  text: string;
  truncated: boolean;
  binary: boolean;
  size: number;
}

function isBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export function readWorkspaceFile(dir: string, rel: string): FileContent {
  const abs = join(dir, rel);
  const size = statSync(abs).size;
  if (size > MAX_FILE) {
    return { path: rel, text: '', truncated: true, binary: false, size };
  }
  const buf = readFileSync(abs);
  if (isBinary(buf)) return { path: rel, text: '', truncated: false, binary: true, size };
  return { path: rel, text: buf.toString('utf8'), truncated: false, binary: false, size };
}

/** baseline 里的原始内容（新建文件返回空串） */
export async function originalFile(workTree: string, dir: string, rel: string): Promise<{ text: string; exists: boolean }> {
  const repo = repoDirFor(workTree);
  if (!baselineReady(repo)) return { text: '', exists: false };
  const prefix = relative(workTree, dir).replace(/\\/g, '/');
  const path = prefix ? `${prefix}/${rel}` : rel;
  const r = await repoGit(repo, workTree, ['show', `HEAD:${path}`], 20000);
  if (!r.ok) return { text: '', exists: false };
  return { text: r.out, exists: true };
}
