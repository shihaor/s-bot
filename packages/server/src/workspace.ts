import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const MAX_FILE = 2 * 1024 * 1024;
const MAX_ENTRIES = 1500;
const MAX_DEPTH = 6;

const EXCLUDES = [
  'node_modules/',
  '.venv/',
  'venv/',
  '__pycache__/',
  '.cache/',
  'AGENTS.md',
  '*.log',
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

/** 工作区 baseline：仓库建在数据目录，只提交一次；没装 git 就静默跳过。
 *  并发调用（绑定接口 + 代码面板同时请求）会复用同一个 job，避免索引锁冲突。 */
const baselineJobs = new Map<string, Promise<string>>();

export function ensureGitBaseline(workTree: string): Promise<string> {
  const key = resolve(workTree);
  const running = baselineJobs.get(key);
  if (running) return running;
  const job = createBaseline(key).finally(() => baselineJobs.delete(key));
  baselineJobs.set(key, job);
  return job;
}

/** 重新以当前目录状态作为改动基线（重新绑定同一目录时用，避免改动视图停留在很久以前的快照） */
export async function refreshGitBaseline(workTree: string): Promise<string> {
  const key = resolve(workTree);
  const running = baselineJobs.get(key);
  if (running) { try { await running; } catch { /* ignore */ } }
  const repo = repoDirFor(key);
  try { rmSync(repo, { recursive: true, force: true }); } catch { /* ignore */ }
  return ensureGitBaseline(key);
}

async function createBaseline(workTree: string): Promise<string> {
  const repo = repoDirFor(workTree);
  try {
    if (!existsSync(workTree)) return '';
    if (existsSync(join(repo, 'HEAD'))) return repo;
    // 上次进程被杀可能留下索引锁，超时后自动清掉
    const lock = join(repo, 'index.lock');
    try {
      if (existsSync(lock) && Date.now() - statSync(lock).mtimeMs > 60_000) rmSync(lock, { force: true });
    } catch { /* ignore */ }
    mkdirSync(dirname(repo), { recursive: true });
    const init = await runGit(['init', '-q', '--bare', repo]);
    if (!init.ok) return '';
    await repoGit(repo, workTree, ['config', 'core.worktree', workTree.replace(/\\/g, '/')]);
    await repoGit(repo, workTree, ['config', 'core.bare', 'false']);
    try {
      mkdirSync(join(repo, 'info'), { recursive: true });
      writeFileSync(join(repo, 'info', 'exclude'), EXCLUDES, 'utf8');
    } catch { /* ignore */ }
    const add = await repoGit(repo, workTree, ['add', '-A'], 120000);
    if (!add.ok) return '';
    const commit = await repoGit(repo, workTree, ['-c', 'user.name=S-BOT', '-c', 'user.email=sbot@local', 'commit', '-q', '-m', 'baseline', '--allow-empty'], 120000);
    return commit.ok ? repo : '';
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
}

const statusOf = (code: string): ChangeFile['status'] => {
  if (code.includes('A') || code.includes('?')) return 'added';
  if (code.includes('D')) return 'deleted';
  return 'modified';
};

/** 相对 baseline 的改动清单（untracked 也算新增） */
export async function workspaceChanges(workTree: string, dir: string): Promise<WorkspaceChanges> {
  const empty: WorkspaceChanges = { git: false, files: [], added: 0, removed: 0 };
  const repo = repoDirFor(workTree);
  if (!existsSync(join(repo, 'HEAD'))) return empty;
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
  if (!existsSync(join(repo, 'HEAD'))) return { text: '', exists: false };
  const prefix = relative(workTree, dir).replace(/\\/g, '/');
  const path = prefix ? `${prefix}/${rel}` : rel;
  const r = await repoGit(repo, workTree, ['show', `HEAD:${path}`], 20000);
  if (!r.ok) return { text: '', exists: false };
  return { text: r.out, exists: true };
}
