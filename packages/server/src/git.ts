import { execFile } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/**
 * 会话代码目录的本地 Git 能力（第一阶段）：
 * 识别仓库、状态/分支/remote/ahead-behind、提交历史、暂存与提交、pull / push。
 * 所有命令都以仓库根目录执行，不提供 force push / reset --hard 等危险操作。
 */

interface GitResult { ok: boolean; code: number; out: string }

function runGit(cwd: string, args: string[], timeout = 20000): Promise<GitResult> {
  return new Promise((res) => {
    try {
      execFile(
        'git',
        ['-c', 'core.quotepath=false', ...args],
        {
          cwd,
          windowsHide: true,
          timeout,
          maxBuffer: 8 * 1024 * 1024,
          encoding: 'utf8',
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
        },
        (err, stdout, stderr) => {
          const code = err && typeof (err as { code?: unknown }).code === 'number'
            ? Number((err as { code?: number }).code)
            : (err ? 1 : 0);
          // 不要 trim 开头的空格：git status --porcelain 的 ' M file' 首列空格有含义
          const out = `${String(stdout || '')}${stderr ? String(stderr) : ''}`.replace(/\s+$/, '');
          res({ ok: !err, code, out });
        },
      );
    } catch (e) {
      res({ ok: false, code: -1, out: String(e) });
    }
  });
}

export interface GitFileStatus {
  path: string;
  /** porcelain 的 X（暂存区状态）和 Y（工作区状态） */
  index: string;
  worktree: string;
  staged: boolean;
  untracked: boolean;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict';
}

export interface GitStatus {
  isGit: boolean;
  root: string;
  branch: string;
  detached: boolean;
  upstream: string;
  remoteName: string;
  remoteUrl: string;
  ahead: number;
  behind: number;
  dirty: number;
  staged: number;
  /** 是否正在进行合并（merge 未完成） */
  merging: boolean;
  /** 尚未解决的冲突文件 */
  conflicts: string[];
  files: GitFileStatus[];
  error?: string;
}

async function resolveRoot(dir: string): Promise<{ root: string; ok: boolean; error?: string }> {
  if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) return { root: '', ok: false, error: '目录不存在' };
  const r = await runGit(dir, ['rev-parse', '--is-inside-work-tree']);
  if (!r.ok || r.out.split(/\r?\n/)[0]?.trim() !== 'true') {
    return { root: '', ok: false, error: '不是 Git 仓库' };
  }
  const top = await runGit(dir, ['rev-parse', '--show-toplevel']);
  const root = top.ok ? (top.out.split(/\r?\n/)[0] || '').trim() : dir;
  const bound = resolve(dir);
  const realRoot = resolve(root || dir);
  const same = process.platform === 'win32'
    ? bound.toLowerCase() === realRoot.toLowerCase()
    : bound === realRoot;
  // 安全护栏：所有 Git 操作限制在当前绑定的目录内，不往上层仓库逃逸
  if (!same) {
    return { root: '', ok: false, error: '当前目录是上层 Git 仓库的子目录，请把代码目录绑定到仓库根目录后再使用 Git' };
  }
  return { root: realRoot, ok: true };
}

function mapPorcelain(code: string, untracked: boolean): GitFileStatus['status'] {
  if (untracked) return 'untracked';
  if (code.includes('U') || code === 'AA' || code === 'DD') return 'conflict';
  if (code.includes('A')) return 'added';
  if (code.includes('D')) return 'deleted';
  if (code.includes('R')) return 'renamed';
  return 'modified';
}

function parsePorcelain(out: string): GitFileStatus[] {
  const files: GitFileStatus[] = [];
  for (const raw of out.split(/\r?\n/)) {
    if (!raw || raw.length < 4) continue;
    const index = raw[0] ?? ' ';
    const worktree = raw[1] ?? ' ';
    let path = raw.slice(3).trim();
    if (!path) continue;
    if (path.includes(' -> ')) path = path.split(' -> ').pop()!.trim();
    path = path.replace(/^"|"$/g, '');
    const untracked = index === '?' && worktree === '?';
    files.push({
      path,
      index,
      worktree,
      staged: !untracked && index !== ' ' && index !== '?',
      untracked,
      status: mapPorcelain(`${index}${worktree}`, untracked),
    });
  }
  return files;
}

/** 相对路径必须落在仓库内 */
function safeRepoPath(root: string, file: string): string | null {
  const clean = String(file ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.split('/').some((s) => s === '..' || s === '')) return null;
  if (isAbsolute(clean) || /^[a-zA-Z]:/.test(clean)) return null;
  const abs = resolve(root, clean);
  const rel = relative(resolve(root), abs);
  if (!rel || rel.startsWith('..') || rel.includes(`..${sep}`)) return null;
  return clean;
}

export async function gitStatus(dir: string): Promise<GitStatus> {
  const empty: GitStatus = {
    isGit: false, root: '', branch: '', detached: false, upstream: '', remoteName: '', remoteUrl: '',
    ahead: 0, behind: 0, dirty: 0, staged: 0, merging: false, conflicts: [], files: [],
  };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ...empty, error: error ?? '不是 Git 仓库' };

  const branchRef = await runGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  let branch = branchRef.out.split(/\r?\n/)[0]?.trim() ?? '';
  let detached = false;
  if (!branch) {
    detached = true;
    const sha = await runGit(root, ['rev-parse', '--short', 'HEAD']);
    branch = sha.ok ? `(detached ${sha.out.split(/\r?\n/)[0]?.trim()})` : '(无提交)';
  }
  const up = await runGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  const upstream = up.ok ? (up.out.split(/\r?\n/)[0]?.trim() ?? '') : '';
  let ahead = 0;
  let behind = 0;
  if (upstream) {
    const cnt = await runGit(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']);
    if (cnt.ok) {
      const [a, b] = cnt.out.trim().split(/\s+/);
      ahead = Number(a) || 0;
      behind = Number(b) || 0;
    }
  }
  let remoteName = '';
  let remoteUrl = '';
  const remotes = await runGit(root, ['remote']);
  const names = remotes.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (names.length) {
    remoteName = names.includes('origin') ? 'origin' : names[0]!;
    const url = await runGit(root, ['remote', 'get-url', remoteName]);
    remoteUrl = url.ok ? (url.out.split(/\r?\n/)[0]?.trim() ?? '') : '';
  }
  const st = await runGit(root, ['status', '--porcelain', '-uall']);
  const files = st.ok ? parsePorcelain(st.out) : [];
  const mergeHead = await runGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
  const conflicts = files.filter((f) => f.status === 'conflict').map((f) => f.path);
  return {
    isGit: true,
    root,
    branch,
    detached,
    upstream,
    remoteName,
    remoteUrl,
    ahead,
    behind,
    dirty: files.length,
    staged: files.filter((f) => f.staged).length,
    merging: mergeHead.ok || conflicts.length > 0,
    conflicts,
    files,
  };
}

export interface GitCommitSummary {
  hash: string;
  short: string;
  author: string;
  email: string;
  date: number;
  subject: string;
  refs: string;
}

export async function gitLog(dir: string, limit = 30): Promise<{ isGit: boolean; commits: GitCommitSummary[]; error?: string }> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { isGit: false, commits: [], error: error ?? '不是 Git 仓库' };
  const n = Math.min(100, Math.max(1, Math.floor(limit) || 30));
  const r = await runGit(root, [
    'log', `-n`, String(n), '--date=unix',
    '--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D%x1e',
  ]);
  if (!r.ok) {
    // 空仓库（还没有任何提交）不算错误
    if (/does not have any commits yet|unknown revision|bad default revision|your current branch .* does not have any commits/i.test(r.out)) {
      return { isGit: true, commits: [] };
    }
    return { isGit: true, commits: [], error: r.out || '读取提交历史失败' };
  }
  const commits = r.out.split('\x1e').map((chunk) => chunk.trim()).filter(Boolean).map((chunk) => {
    const p = chunk.split('\x1f');
    return {
      hash: p[0] ?? '',
      short: p[1] ?? '',
      author: p[2] ?? '',
      email: p[3] ?? '',
      date: (Number(p[4]) || 0) * 1000,
      subject: p[5] ?? '',
      refs: p[6] ?? '',
    };
  }).filter((c) => c.hash);
  return { isGit: true, commits };
}

export interface GitCommitFile {
  path: string;
  status: string;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface GitCommitDetail {
  isGit: boolean;
  commit?: GitCommitSummary & { body: string };
  files: GitCommitFile[];
  diff: string;
  truncated: boolean;
  error?: string;
}

export async function gitCommitDetail(dir: string, hash: string): Promise<GitCommitDetail> {
  const empty: GitCommitDetail = { isGit: false, files: [], diff: '', truncated: false };
  if (!/^[0-9a-f]{4,40}$/i.test(hash)) return { ...empty, error: '提交编号不合法' };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ...empty, error: error ?? '不是 Git 仓库' };
  const meta = await runGit(root, ['show', '-s', '--date=unix', '--format=%H%x1f%h%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%b', hash]);
  if (!meta.ok) return { ...empty, isGit: true, error: meta.out || '找不到这次提交' };
  const p = meta.out.split('\x1f');
  const commit = {
    hash: p[0] ?? hash,
    short: p[1] ?? hash.slice(0, 7),
    author: p[2] ?? '',
    email: p[3] ?? '',
    date: (Number(p[4]) || 0) * 1000,
    subject: p[5] ?? '',
    refs: '',
    body: (p[6] ?? '').trim(),
  };
  const files: GitCommitFile[] = [];
  const numstat = await runGit(root, ['show', '--numstat', '--format=', hash]);
  if (numstat.ok) {
    for (const line of numstat.out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [a, d, ...rest] = line.split('\t');
      const path = rest.join('\t').trim();
      if (!path) continue;
      const binary = a === '-' || d === '-';
      const existing = files.find((f) => f.path === path);
      if (existing) continue;
      files.push({
        path,
        status: 'modified',
        additions: binary ? 0 : Number(a) || 0,
        deletions: binary ? 0 : Number(d) || 0,
        binary,
      });
    }
  }
  const names = await runGit(root, ['show', '--name-status', '--format=', hash]);
  if (names.ok) {
    for (const line of names.out.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const [code, ...rest] = line.split('\t');
      const path = (rest.length > 1 ? rest[rest.length - 1] : rest[0] ?? '').trim();
      if (!path) continue;
      const f = files.find((x) => x.path === path);
      if (f) f.status = code ?? 'M';
    }
  }
  const MAX = 300_000;
  const diffRes = await runGit(root, ['show', '--format=', '--patch', '--no-color', hash], 30000);
  const truncated = diffRes.out.length > MAX;
  return {
    isGit: true,
    commit,
    files,
    diff: truncated ? `${diffRes.out.slice(0, MAX)}\n…（diff 过长，已截断）` : diffRes.out,
    truncated,
  };
}

export interface GitActionResult {
  ok: boolean;
  output: string;
  error?: string;
  code?: string;
  conflicts?: string[];
  status?: GitStatus;
}

export async function gitStage(dir: string, file: string, stage: boolean): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ok: false, output: '', error: '文件路径不合法' };
  let r = await runGit(root, stage ? ['add', '--', rel] : ['reset', '-q', 'HEAD', '--', rel]);
  // 还没有任何提交时 `reset HEAD` 不存在：用 rm --cached 取消暂存
  if (!stage && !r.ok) {
    r = await runGit(root, ['rm', '--cached', '-q', '--force', '--', rel]);
  }
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: r.out || '暂存操作失败', status };
  return { ok: true, output: r.out || (stage ? `已暂存：${rel}` : `已取消暂存：${rel}`), status };
}

export async function gitCommit(dir: string, message: string): Promise<GitActionResult> {
  const msg = String(message ?? '').trim();
  if (!msg) return { ok: false, output: '', error: '请填写提交说明' };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const before = await gitStatus(root);
  if (before.staged === 0) return { ok: false, output: '', error: '没有已暂存的文件，请先勾选要提交的改动', status: before };
  const extra: string[] = [];
  const name = await runGit(root, ['config', 'user.name']);
  const email = await runGit(root, ['config', 'user.email']);
  if (!name.ok || !name.out.trim()) extra.push('-c', 'user.name=S-BOT');
  if (!email.ok || !email.out.trim()) extra.push('-c', 'user.email=sbot@local');
  const r = await runGit(root, [...extra, 'commit', '-m', msg], 60000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: r.out || '提交失败', status };
  return { ok: true, output: r.out, status };
}

export async function gitPull(dir: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const pre = await gitStatus(root);
  if (pre.merging) return { ok: false, output: '', code: 'merging', error: '上一次合并没有完成，请先处理冲突并完成合并，或终止合并', status: pre };
  if (!pre.upstream) return { ok: false, output: '', code: 'no-upstream', error: '当前分支没有设置上游分支，无法拉取', status: pre };
  if (pre.dirty > 0) return { ok: false, output: '', code: 'dirty', error: '工作区还有未提交的改动，请先提交后再拉取', status: pre };
  // 先 fetch 一次，让 ahead/behind 基于最新远程状态
  const fetched = await runGit(root, ['fetch', '--prune'], 30000);
  const st = await gitStatus(root);
  if (!fetched.ok) {
    return {
      ok: false,
      output: fetched.out,
      code: 'fetch-failed',
      error: fetched.out || 'git fetch 失败：无法连接远程仓库或认证失败',
      status: st,
    };
  }
  // 本地和远程分叉：执行 merge 拉取；有冲突时返回冲突清单交给界面弹窗处理
  if (st.ahead > 0 && st.behind > 0) {
    const r = await runGit(root, ['pull', '--no-rebase', '--no-edit'], 60000);
    const status = await gitStatus(root);
    if (status.conflicts.length > 0 || status.merging) {
      return {
        ok: false,
        output: r.out,
        code: 'conflict',
        conflicts: status.conflicts,
        error: status.conflicts.length
          ? `拉取产生 ${status.conflicts.length} 个冲突文件，请在弹窗里选择保留本地或远程版本`
          : '拉取产生了合并冲突，但没有识别到冲突文件，请检查仓库状态',
        status,
      };
    }
    if (!r.ok) return { ok: false, output: r.out, error: r.out || '拉取失败', status };
    return { ok: true, output: r.out || '已合并远程提交', status };
  }
  const r = await runGit(root, ['pull', '--ff-only'], 60000);
  const status = await gitStatus(root);
  if (!r.ok) {
    return { ok: false, output: r.out, error: r.out || '拉取失败', status };
  }
  return { ok: true, output: r.out || '已是最新，没有新的提交', status };
}

/** 解决单个冲突文件：整体采用本地（ours）或远程（theirs）版本并标记已解决 */
export async function gitResolveConflict(dir: string, file: string, strategy: 'ours' | 'theirs'): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ok: false, output: '', error: '文件路径不合法' };
  const before = await gitStatus(root);
  if (!before.conflicts.includes(rel)) return { ok: false, output: '', error: '这个文件当前不是冲突文件', status: before };
  const cmd = strategy === 'ours' ? '本地' : '远程';
  let r = await runGit(root, ['checkout', `--${strategy}`, '--', rel]);
  let note = '';
  if (!r.ok) {
    // 一方是删除（modify/delete 冲突）时 checkout 会失败：按删除处理
    const rm = await runGit(root, ['rm', '-f', '--', rel]);
    if (!rm.ok) return { ok: false, output: r.out, error: r.out || `无法采用${cmd}版本`, status: before };
    note = '（该版本已删除此文件）';
  }
  const add = await runGit(root, ['add', '-A', '--', rel]);
  const status = await gitStatus(root);
  if (!add.ok) return { ok: false, output: add.out, error: add.out || '标记冲突已解决失败', status };
  return {
    ok: true,
    output: `${rel} 已采用${cmd}版本${note}`,
    conflicts: status.conflicts,
    status,
  };
}

export interface GitConflictSide {
  exists: boolean;
  text: string;
  binary: boolean;
  truncated: boolean;
}

export interface GitConflictContent {
  isGit: boolean;
  path: string;
  ours: GitConflictSide;
  theirs: GitConflictSide;
  error?: string;
}

const EMPTY_SIDE: GitConflictSide = { exists: false, text: '', binary: false, truncated: false };

/** 读取冲突文件的本地（:2:）与远程（:3:）版本内容，用于弹窗里对照 diff */
export async function gitConflictFile(dir: string, file: string): Promise<GitConflictContent> {
  const empty: GitConflictContent = { isGit: false, path: file, ours: EMPTY_SIDE, theirs: EMPTY_SIDE };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ...empty, error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ...empty, error: '文件路径不合法' };
  const st = await gitStatus(root);
  if (!st.conflicts.includes(rel)) {
    return { ...empty, isGit: true, path: rel, error: '这个文件当前不是未解决的冲突文件' };
  }
  const load = async (stage: 2 | 3): Promise<GitConflictSide> => {
    const exists = await runGit(root, ['cat-file', '-e', `:${stage}:${rel}`]);
    if (!exists.ok) return EMPTY_SIDE;
    const sizeRes = await runGit(root, ['cat-file', '-s', `:${stage}:${rel}`]);
    const size = Number(sizeRes.out.trim()) || 0;
    const r = await runGit(root, ['show', `:${stage}:${rel}`], 30000);
    if (!r.ok) return EMPTY_SIDE;
    const binary = r.out.includes('\uFFFD') || r.out.includes('\u0000');
    if (size > 1024 * 1024) {
      return { exists: true, text: r.out.slice(0, 200_000), binary, truncated: true };
    }
    return { exists: true, text: binary ? '' : r.out, binary, truncated: false };
  };
  return { isGit: true, path: rel, ours: await load(2), theirs: await load(3) };
}

/** 外部编辑/手动解决后标记该冲突文件为已解决（检查不能还残留冲突标记） */
export async function gitMarkResolved(dir: string, file: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ok: false, output: '', error: '文件路径不合法' };
  const before = await gitStatus(root);
  if (!before.conflicts.includes(rel)) return { ok: false, output: '', error: '这个文件当前不是冲突文件', status: before };
  const abs = join(root, rel);
  let output = '';
  if (existsSync(abs)) {
    try {
      const txt = readFileSync(abs, 'utf8');
      if (/^<{7}(?: |\t|$)/m.test(txt) && /^={7}$/m.test(txt) && /^>{7}(?: |\t|$)/m.test(txt)) {
        return {
          ok: false,
          output: '',
          error: '文件里还有冲突标记（<<<<<<< / ======= / >>>>>>>），请先编辑解决冲突后再标记已解决',
          status: before,
        };
      }
    } catch {
      /* 读取失败继续交给 git 判断 */
    }
    const r = await runGit(root, ['add', '-A', '--', rel]);
    if (!r.ok) {
      const status = await gitStatus(root);
      return { ok: false, output: r.out, error: r.out || '标记冲突已解决失败', status };
    }
    output = `已标记为已解决：${rel}`;
  } else {
    const r = await runGit(root, ['rm', '-f', '--', rel]);
    if (!r.ok) {
      const status = await gitStatus(root);
      return { ok: false, output: r.out, error: r.out || '标记冲突已解决失败', status };
    }
    output = `文件已被删除，已标记为已解决：${rel}`;
  }
  const status = await gitStatus(root);
  return { ok: true, output, conflicts: status.conflicts, status };
}

/** 冲突全部解决后完成合并提交（git commit --no-edit 生成 merge commit） */
export async function gitMergeContinue(dir: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const st = await gitStatus(root);
  if (!st.merging) return { ok: false, output: '', error: '当前没有进行中的合并', status: st };
  if (st.conflicts.length > 0) {
    return { ok: false, output: '', error: `还有 ${st.conflicts.length} 个冲突文件没有解决`, conflicts: st.conflicts, status: st };
  }
  const extra: string[] = [];
  const name = await runGit(root, ['config', 'user.name']);
  const email = await runGit(root, ['config', 'user.email']);
  if (!name.ok || !name.out.trim()) extra.push('-c', 'user.name=S-BOT');
  if (!email.ok || !email.out.trim()) extra.push('-c', 'user.email=sbot@local');
  const r = await runGit(root, [...extra, 'commit', '--no-edit'], 60000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: r.out || '完成合并失败', status };
  return { ok: true, output: r.out || '合并完成', status };
}

/** 放弃本次合并（git merge --abort），回到拉取前的状态 */
export async function gitMergeAbort(dir: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const r = await runGit(root, ['merge', '--abort'], 30000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: r.out || '终止合并失败', status };
  return { ok: true, output: r.out || '已终止合并，回到拉取前的状态', status };
}

export async function gitPush(dir: string, setUpstream = false): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const st = await gitStatus(root);
  if (st.merging) return { ok: false, output: '', code: 'merging', error: '正在合并中，请先解决冲突并完成合并（或终止合并）再推送', status: st };
  if (st.dirty > 0) return { ok: false, output: '', code: 'dirty', error: '工作区还有未提交的改动，请先提交后再推送', status: st };
  if (st.detached) return { ok: false, output: '', code: 'detached', error: '当前处于分离 HEAD 状态，请先切换到分支再推送', status: st };
  if (!st.remoteName) return { ok: false, output: '', code: 'no-remote', error: '仓库没有配置远程仓库（remote）', status: st };
  if (!st.upstream) {
    const target = st.remoteName;
    if (!setUpstream) {
      return {
        ok: false,
        output: '',
        code: 'no-upstream',
        error: `当前分支「${st.branch}」还没有上游分支；确认后会执行：git push -u ${target} ${st.branch}`,
        status: st,
      };
    }
    const r = await runGit(root, ['push', '-u', target, st.branch], 90000);
    const status = await gitStatus(root);
    if (!r.ok) return { ok: false, output: r.out, error: r.out || '推送失败', status };
    return { ok: true, output: r.out || `已推送并设置上游：${target}/${st.branch}`, status };
  }
  if (st.behind > 0) {
    return { ok: false, output: '', code: 'behind', error: '远程分支有新提交，请先拉取（pull）再推送', status: st };
  }
  // 推送前先 fetch 一次，确认远程没有新提交（避免被远程拒绝或误判）
  const fetched = await runGit(root, ['fetch', '--prune'], 30000);
  const fresh = await gitStatus(root);
  if (!fetched.ok) {
    return {
      ok: false,
      output: fetched.out,
      code: 'fetch-failed',
      error: fetched.out || 'git fetch 失败：无法连接远程仓库或认证失败',
      status: fresh,
    };
  }
  if (fresh.behind > 0) {
    return { ok: false, output: '', code: 'behind', error: '远程分支有新提交，请先拉取（pull）再推送', status: fresh };
  }
  if (fresh.ahead === 0) {
    return { ok: true, output: `没有需要推送的提交（${fresh.branch} 已与 ${fresh.upstream} 同步）`, status: fresh };
  }
  const r = await runGit(root, ['push'], 90000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: r.out || '推送失败', status };
  return { ok: true, output: r.out || `已推送 ${fresh.ahead} 个提交到 ${fresh.upstream}`, status };
}
