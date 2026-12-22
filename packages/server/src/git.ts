import { execFile, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { getSettings } from './repo.js';

/**
 * 会话代码目录的本地 Git 能力：
 * 识别仓库、状态/分支/remote/ahead-behind、提交历史、暂存与按块暂存、pull / push、
 * 冲突处理、丢弃/撤销/stash、分支管理、Git 凭据（HTTPS askpass）与网络操作取消。
 * 所有命令都以仓库根目录执行，不提供 force push / reset --hard 等危险操作。
 */

interface GitResult { ok: boolean; code: number; out: string; cancelled?: boolean }

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
/** 正在执行的网络类 git 进程：按仓库根路径登记，支持取消 */
const netJobs = new Map<string, Set<ChildProcess>>();
function netKey(cwd: string): string {
  return resolve(cwd).toLowerCase();
}

/** 若设置里填了 Git 凭据（HTTPS），生成 askpass 辅助脚本并返回环境变量 */
function gitAuth(): { args: string[]; env: Record<string, string> } {
  const s = getSettings();
  const token = String(s.gitCredentialToken ?? '').trim();
  const username = String(s.gitCredentialUsername ?? '').trim() || 'oauth2';
  if (!token) return { args: [], env: {} };
  try {
    const dir = join(dataDir, 'git');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, process.platform === 'win32' ? 'askpass.cmd' : 'askpass.sh');
    if (process.platform === 'win32') {
      const content = [
        '@echo off',
        'echo %~1 | findstr /i "Username" >nul',
        'if %errorlevel%==0 (echo %SBOT_GIT_USERNAME%) else (echo %SBOT_GIT_TOKEN%)',
        '',
      ].join('\r\n');
      writeFileSync(file, content, 'latin1');
    } else {
      const content = '#!/bin/sh\ncase "$1" in *Username*|*username*) printf \'%s\\n\' "$SBOT_GIT_USERNAME" ;; *) printf \'%s\\n\' "$SBOT_GIT_TOKEN" ;; esac\n';
      writeFileSync(file, content, { encoding: 'utf8', mode: 0o755 });
    }
    return {
      args: ['-c', 'credential.helper='],
      env: { GIT_ASKPASS: file, SBOT_GIT_USERNAME: username, SBOT_GIT_TOKEN: token },
    };
  } catch {
    return { args: [], env: {} };
  }
}

function runGit(cwd: string, args: string[], timeout = 20000, input?: string, track = false): Promise<GitResult> {
  return new Promise((res) => {
    try {
      const key = track ? netKey(cwd) : '';
      const auth = track ? gitAuth() : { args: [], env: {} };
      const child = execFile(
        'git',
        ['-c', 'core.quotepath=false', ...auth.args, ...args],
        {
          cwd,
          windowsHide: true,
          timeout,
          maxBuffer: 8 * 1024 * 1024,
          encoding: 'utf8',
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...auth.env },
        },
        (err, stdout, stderr) => {
          if (key) netJobs.get(key)?.delete(child);
          const code = err && typeof (err as { code?: unknown }).code === 'number'
            ? Number((err as { code?: number }).code)
            : (err ? 1 : 0);
          const cancelled = !!(err && ((err as { killed?: boolean }).killed || (err as { signal?: string }).signal === 'SIGTERM'));
          // 不要 trim 开头的空格：git status --porcelain 的 ' M file' 首列空格有含义；
          // 只去掉末尾换行，保留 patch/文本内容里的行尾空格
          const out = `${String(stdout || '')}${stderr ? String(stderr) : ''}`.replace(/[\r\n]+$/, '');
          res({ ok: !err, code, out, cancelled });
        },
      );
      if (key) {
        let set = netJobs.get(key);
        if (!set) { set = new Set(); netJobs.set(key, set); }
        set.add(child);
      }
      if (input !== undefined && child.stdin) {
        child.stdin.end(input, 'utf8');
      }
    } catch (e) {
      res({ ok: false, code: -1, out: String(e) });
    }
  });
}

/** 取消当前仓库正在进行的 fetch / pull / push 等网络 git 进程 */
export function cancelGitNetwork(dir: string): number {
  const set = netJobs.get(netKey(dir));
  if (!set) return 0;
  let n = 0;
  for (const child of [...set]) {
    try { child.kill(); n++; } catch { /* ignore */ }
  }
  netJobs.delete(netKey(dir));
  return n;
}

/** 把常见的 git 网络/认证错误翻译成可读提示（原始输出仍保留在 output 里） */
function friendlyGitError(out: string, fallback: string): string {
  const s = String(out ?? '');
  const usingApp = !!String(getSettings().gitCredentialToken ?? '').trim();
  const where = usingApp ? '请到 设置 → Git 凭据（HTTPS）检查用户名和 Token' : '请在本机配置 Git 凭据管理器 / SSH key，或在 设置 → Git 凭据（HTTPS） 里填写 Token';
  if (/could not read Username|terminal prompts disabled|askpass|no such device or address/i.test(s)) {
    return `需要登录远程仓库：没有可用的 Git 凭据（已禁用交互式输入）。${where}。`;
  }
  if (/Authentication failed|401|Unauthorized|Invalid username or password|HTTP Basic: Access denied|access token.*(expired|invalid)/i.test(s)) {
    return `远程认证失败：用户名/密码或 Token 无效或已过期，${where}。`;
  }
  if (/Permission denied|403|Forbidden|not allowed to push|protected branch/i.test(s)) {
    return '远程权限不足：当前账号没有拉取/推送权限，或分支受保护。';
  }
  if (/could not resolve host|unable to access|Failed to connect|Connection refused|Connection timed out|Could not connect/i.test(s)) {
    return '无法连接远程仓库：请检查网络、代理或 remote 地址是否正确。';
  }
  if (/Updates were rejected|fetch first|non-fast-forward/i.test(s)) {
    return '推送被拒绝：远程有本地没有的新提交，请先拉取（pull）再推送。';
  }
  return s || fallback;
}

/** 把文件内容转成 diff 行：type=add/del/ctx/meta */
function diffHunkLines(rawHunk: string): Array<{ type: 'add' | 'del' | 'ctx' | 'meta'; text: string }> {
  const lines = rawHunk.split('\n');
  // 去掉末尾空行（patch 自身的换行）
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line, i) => {
    const clean = line.replace(/\r$/, '');
    if (i === 0) return { type: 'meta' as const, text: clean };
    if (clean.startsWith('\\')) return { type: 'meta' as const, text: clean };
    if (clean.startsWith('+')) return { type: 'add' as const, text: clean.slice(1) };
    if (clean.startsWith('-')) return { type: 'del' as const, text: clean.slice(1) };
    if (clean.startsWith(' ')) return { type: 'ctx' as const, text: clean.slice(1) };
    return { type: 'meta' as const, text: clean };
  });
}

interface ParsedPatch {
  header: string;
  hunks: Array<{ index: number; raw: string; header: string; lines: Array<{ type: 'add' | 'del' | 'ctx' | 'meta'; text: string }> }>;
}

function parseUnifiedPatch(patch: string): ParsedPatch {
  const text = String(patch ?? '');
  if (!text.trim()) return { header: '', hunks: [] };
  const lines = text.split('\n');
  const hunkStarts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.startsWith('@@ ')) hunkStarts.push(i);
  }
  if (!hunkStarts.length) return { header: text, hunks: [] };
  const header = lines.slice(0, hunkStarts[0]).join('\n');
  const hunks = hunkStarts.map((start, idx) => {
    const end = idx + 1 < hunkStarts.length ? hunkStarts[idx + 1]! : lines.length;
    const raw = lines.slice(start, end).join('\n');
    return {
      index: idx,
      raw,
      header: lines[start] ?? '',
      lines: diffHunkLines(raw),
    };
  });
  return { header, hunks };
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
  /** 是否正在进行合并（merge / stash pop 冲突未解决） */
  merging: boolean;
  /** 是否真的有 MERGE_HEAD（git pull 合并进行中，可 git merge --abort） */
  mergeInProgress: boolean;
  /** 尚未解决的冲突文件 */
  conflicts: string[];
  /** stash 条目数 */
  stashCount: number;
  files: GitFileStatus[];
  error?: string;
}

async function resolveRoot(dir: string): Promise<{ root: string; ok: boolean; error?: string }> {
  if (!dir || !existsSync(dir) || !statSync(dir).isDirectory()) return { root: '', ok: false, error: '目录不存在' };
  const r = await runGit(dir, ['rev-parse', '--is-inside-work-tree', '--show-toplevel']);
  const lines = r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!r.ok || lines[0] !== 'true') {
    return { root: '', ok: false, error: '不是 Git 仓库' };
  }
  const root = lines[1] || dir;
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
    ahead: 0, behind: 0, dirty: 0, staged: 0, merging: false, mergeInProgress: false, conflicts: [], stashCount: 0, files: [],
  };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ...empty, error: error ?? '不是 Git 仓库' };

  // 并行跑互不依赖的 git 命令，减少 Windows 下多次 spawn 的等待时间
  const [branchRef, shaRes, up, remotes, st, mergeHead, stashList] = await Promise.all([
    runGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']),
    runGit(root, ['rev-parse', '--short', 'HEAD']),
    runGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']),
    runGit(root, ['remote']),
    runGit(root, ['status', '--porcelain', '-uall']),
    runGit(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']),
    runGit(root, ['stash', 'list', '--format=%gd']),
  ]);
  let branch = branchRef.out.split(/\r?\n/)[0]?.trim() ?? '';
  let detached = false;
  if (!branch) {
    detached = true;
    branch = shaRes.ok ? `(detached ${shaRes.out.split(/\r?\n/)[0]?.trim()})` : '(无提交)';
  }
  const upstream = up.ok ? (up.out.split(/\r?\n/)[0]?.trim() ?? '') : '';
  let remoteName = '';
  let remoteUrl = '';
  const names = remotes.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (names.length) remoteName = names.includes('origin') ? 'origin' : names[0]!;
  const [cnt, url] = await Promise.all([
    upstream ? runGit(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']) : Promise.resolve({ ok: false, out: '', code: 1 }),
    remoteName ? runGit(root, ['remote', 'get-url', remoteName]) : Promise.resolve({ ok: false, out: '', code: 1 }),
  ]);
  let ahead = 0;
  let behind = 0;
  if (cnt.ok) {
    const [a, b] = cnt.out.trim().split(/\s+/);
    ahead = Number(a) || 0;
    behind = Number(b) || 0;
  }
  if (url.ok) remoteUrl = url.out.split(/\r?\n/)[0]?.trim() ?? '';
  const files = st.ok ? parsePorcelain(st.out) : [];
  const conflicts = files.filter((f) => f.status === 'conflict').map((f) => f.path);
  const stashCount = stashList.ok ? stashList.out.split(/\r?\n/).filter((l) => l.trim()).length : 0;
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
    mergeInProgress: mergeHead.ok,
    conflicts,
    stashCount,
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

async function identityArgs(root: string): Promise<string[]> {
  const extra: string[] = [];
  const name = await runGit(root, ['config', 'user.name']);
  const email = await runGit(root, ['config', 'user.email']);
  if (!name.ok || !name.out.trim()) extra.push('-c', 'user.name=S-BOT');
  if (!email.ok || !email.out.trim()) extra.push('-c', 'user.email=sbot@local');
  return extra;
}

export async function gitCommit(dir: string, message: string): Promise<GitActionResult> {
  const msg = String(message ?? '').trim();
  if (!msg) return { ok: false, output: '', error: '请填写提交说明' };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const before = await gitStatus(root);
  if (before.staged === 0) return { ok: false, output: '', error: '没有已暂存的文件，请先勾选要提交的改动', status: before };
  const extra = await identityArgs(root);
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
  const fetched = await runGit(root, ['fetch', '--prune'], 30000, undefined, true);
  const st = await gitStatus(root);
  if (fetched.cancelled) return { ok: false, output: fetched.out, code: 'cancelled', error: '操作已取消', status: st };
  if (!fetched.ok) {
    return {
      ok: false,
      output: fetched.out,
      code: 'fetch-failed',
      error: friendlyGitError(fetched.out, 'git fetch 失败：无法连接远程仓库或认证失败'),
      status: st,
    };
  }
  // 本地和远程分叉：执行 merge 拉取；有冲突时返回冲突清单交给界面弹窗处理
  if (st.ahead > 0 && st.behind > 0) {
    const r = await runGit(root, ['pull', '--no-rebase', '--no-edit'], 60000, undefined, true);
    const status = await gitStatus(root);
    if (r.cancelled) return { ok: false, output: r.out, code: 'cancelled', error: '操作已取消', status };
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
    if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '拉取失败'), status };
    return { ok: true, output: r.out || '已合并远程提交', status };
  }
  const r = await runGit(root, ['pull', '--ff-only'], 60000, undefined, true);
  const status = await gitStatus(root);
  if (r.cancelled) return { ok: false, output: r.out, code: 'cancelled', error: '操作已取消', status };
  if (!r.ok) {
    return { ok: false, output: r.out, error: friendlyGitError(r.out, '拉取失败'), status };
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
  const extra = await identityArgs(root);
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

/* ---------- fetch / diff / 按块暂存 ---------- */

export async function gitFetch(dir: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const r = await runGit(root, ['fetch', '--prune'], 30000, undefined, true);
  const status = await gitStatus(root);
  if (r.cancelled) return { ok: false, output: r.out, code: 'cancelled', error: '操作已取消', status };
  if (!r.ok) {
    return { ok: false, output: r.out, code: 'fetch-failed', error: friendlyGitError(r.out, 'git fetch 失败'), status };
  }
  return { ok: true, output: r.out || `fetch 完成（${new Date().toLocaleTimeString('zh-CN', { hour12: false })}）`, status };
}

export interface GitDiffLine { type: 'add' | 'del' | 'ctx' | 'meta'; text: string }
export interface GitDiffHunk { index: number; header: string; lines: GitDiffLine[] }

export interface GitFileDiff {
  isGit: boolean;
  path: string;
  scope: 'unstaged' | 'cached';
  patch: string;
  hunks: GitDiffHunk[];
  binary: boolean;
  notice?: string;
  error?: string;
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

/** 无 HEAD（还没首次提交）时 git diff --cached 需要拿空树比 */
async function hasHead(root: string): Promise<boolean> {
  const r = await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return r.ok;
}

async function rawFileDiff(root: string, rel: string, scope: 'unstaged' | 'cached'): Promise<GitResult> {
  const common = ['diff', '--no-color', '--no-ext-diff'];
  if (scope === 'cached') {
    if (!(await hasHead(root))) {
      return runGit(root, [...common, '--cached', EMPTY_TREE, '--', rel]);
    }
    return runGit(root, [...common, '--cached', '--', rel]);
  }
  return runGit(root, [...common, '--', rel]);
}

/** 某个文件的改动（支持未暂存 / 已暂存），拆成可逐块暂存的 hunks */
export async function gitFileDiff(dir: string, file: string, scope: 'unstaged' | 'cached' = 'unstaged'): Promise<GitFileDiff> {
  const empty: GitFileDiff = { isGit: false, path: file, scope, patch: '', hunks: [], binary: false };
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ...empty, error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ...empty, error: '文件路径不合法' };
  const st = await gitStatus(root);
  const entry = st.files.find((f) => f.path === rel);
  if (!entry) return { ...empty, isGit: true, notice: '这个文件当前没有改动' };
  if (scope === 'unstaged' && entry.untracked) {
    return { ...empty, isGit: true, path: rel, notice: '新文件（未跟踪）不能按块暂存，请整文件暂存' };
  }
  const r = await rawFileDiff(root, rel, scope);
  if (!r.ok) return { ...empty, isGit: true, path: rel, error: r.out || '读取文件改动失败' };
  if (!r.out.trim()) {
    const note = scope === 'cached' ? '这个文件没有已暂存的改动' : '这个文件没有未暂存的改动';
    return { ...empty, isGit: true, path: rel, notice: note };
  }
  const binary = /^Binary files /m.test(r.out) || r.out.includes('GIT binary patch');
  const parsed = parseUnifiedPatch(r.out);
  return {
    isGit: true,
    path: rel,
    scope,
    patch: r.out,
    binary,
    hunks: parsed.hunks.map((h) => ({ index: h.index, header: h.header, lines: h.lines })),
  };
}

/** 按块暂存（scope=unstaged）或按块取消暂存（scope=cached） */
export async function gitStageHunks(
  dir: string,
  file: string,
  scope: 'unstaged' | 'cached',
  indices: number[],
): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ok: false, output: '', error: '文件路径不合法' };
  const raw = await rawFileDiff(root, rel, scope);
  if (!raw.ok) return { ok: false, output: raw.out, error: raw.out || '读取文件改动失败' };
  const parsed = parseUnifiedPatch(raw.out);
  if (!parsed.hunks.length) return { ok: false, output: '', error: '没有可操作的改动块' };
  const picked = [...new Set(indices)]
    .filter((i) => Number.isInteger(i) && i >= 0 && i < parsed.hunks.length)
    .sort((a, b) => a - b);
  if (!picked.length) return { ok: false, output: '', error: '请选择要操作的改动块' };
  const patch = `${parsed.header}\n${picked.map((i) => parsed.hunks[i]!.raw.replace(/\r$/, '')).join('\n')}\n`;
  const args = scope === 'cached'
    ? ['apply', '--cached', '--reverse', '--recount', '--whitespace=nowarn']
    : ['apply', '--cached', '--recount', '--whitespace=nowarn'];
  const r = await runGit(root, args, 30000, patch);
  const status = await gitStatus(root);
  if (!r.ok) {
    return { ok: false, output: r.out, error: r.out ? `应用所选改动块失败：${r.out}` : '应用所选改动块失败（上下文不匹配或文件已变化）', status };
  }
  return {
    ok: true,
    output: r.out || `已${scope === 'cached' ? '取消暂存' : '暂存'} ${picked.length} 个改动块：${rel}`,
    status,
  };
}

/** 暂存区全部 diff（git diff --cached） */
export async function gitCachedDiff(dir: string): Promise<{ isGit: boolean; patch: string; empty: boolean; error?: string }> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { isGit: false, patch: '', empty: true, error: error ?? '不是 Git 仓库' };
  const args = (await hasHead(root))
    ? ['diff', '--cached', '--no-color', '--no-ext-diff']
    : ['diff', '--cached', '--no-color', '--no-ext-diff', EMPTY_TREE];
  const r = await runGit(root, args);
  if (!r.ok) return { isGit: true, patch: '', empty: true, error: r.out || '读取暂存区 diff 失败' };
  return { isGit: true, patch: r.out, empty: !r.out.trim() };
}

/* ---------- 丢弃改动 / 撤销提交 / stash ---------- */

export async function gitDiscardFile(dir: string, file: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const rel = safeRepoPath(root, file);
  if (!rel) return { ok: false, output: '', error: '文件路径不合法' };
  const before = await gitStatus(root);
  if (before.merging) return { ok: false, output: '', code: 'merging', error: '合并/冲突进行中，不能直接丢弃文件；请使用冲突处理或终止合并', status: before };
  const entry = before.files.find((f) => f.path === rel);
  if (!entry) return { ok: false, output: '', error: '这个文件当前没有改动', status: before };
  // 丢弃前把原文件备份到数据目录，误丢弃时可以从输出里的路径找回
  let backup = '';
  const absFile = join(root, rel);
  try {
    if (existsSync(absFile) && statSync(absFile).isFile()) {
      const bdir = join(dataDir, 'git-backups');
      mkdirSync(bdir, { recursive: true });
      const bfile = join(bdir, `${Date.now()}_${rel.replace(/[\\/]/g, '__')}`);
      copyFileSync(absFile, bfile);
      backup = bfile;
    }
  } catch { /* 备份失败不阻塞丢弃，但会在输出里说明 */ }
  const outs: string[] = [];
  if (entry.untracked) {
    const r = await runGit(root, ['clean', '-f', '--', rel]);
    if (!r.ok) return { ok: false, output: r.out, error: r.out || '丢弃文件失败', status: await gitStatus(root) };
    outs.push(r.out);
  } else if (entry.status === 'added' && entry.staged) {
    // 新暂存的文件：取消暂存并删除
    let r = await runGit(root, ['reset', '-q', 'HEAD', '--', rel]);
    if (!r.ok) r = await runGit(root, ['rm', '--cached', '-f', '--', rel]);
    outs.push(r.out);
    const now = await gitStatus(root);
    if (now.files.some((f) => f.path === rel && f.untracked)) {
      const clean = await runGit(root, ['clean', '-f', '--', rel]);
      outs.push(clean.out);
    }
  } else {
    // 已跟踪文件：取消暂存（如有）+ 恢复成 HEAD 版本
    const reset = await runGit(root, ['reset', '-q', 'HEAD', '--', rel]);
    if (entry.staged && reset.out) outs.push(reset.out);
    let co = await runGit(root, ['checkout', '--', rel]);
    if (!co.ok) co = await runGit(root, ['checkout', 'HEAD', '--', rel]);
    if (!co.ok) return { ok: false, output: co.out, error: co.out || '恢复文件失败', status: await gitStatus(root) };
    if (co.out) outs.push(co.out);
  }
  const status = await gitStatus(root);
  const baseOut = outs.filter(Boolean).join('\n') || `已丢弃改动：${rel}`;
  return {
    ok: true,
    output: backup ? `${baseOut}\n原文件已备份到：${backup}` : `${baseOut}\n（原文件不存在或备份失败，没有生成备份）`,
    status,
  };
}

export async function gitUndoLastCommit(dir: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const st = await gitStatus(root);
  if (st.merging) return { ok: false, output: '', error: '合并/冲突进行中，不能撤销提交', status: st };
  const parent = await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD~1']);
  if (!parent.ok) return { ok: false, output: '', error: '没有可撤销的上一次提交（当前只有 1 个提交或还没有提交）', status: st };
  const r = await runGit(root, ['reset', '--soft', 'HEAD~1'], 30000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '撤销提交失败'), status };
  return { ok: true, output: r.out || '已撤销上一次提交（soft reset），原来的改动保留在暂存区', status };
}

export async function gitStashSave(dir: string, message?: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const st = await gitStatus(root);
  if (st.merging) return { ok: false, output: '', error: '合并/冲突进行中，不能 stash；请先完成或终止合并', status: st };
  if (st.dirty === 0) return { ok: false, output: '', error: '工作区没有需要暂存的改动', status: st };
  const msg = String(message ?? '').trim() || `S-BOT 暂存 ${new Date().toLocaleString('zh-CN', { hour12: false })}`;
  const extra = await identityArgs(root);
  const r = await runGit(root, [...extra, 'stash', 'push', '-u', '-m', msg], 30000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '暂存改动（stash）失败'), status };
  return { ok: true, output: r.out || `已暂存改动：${msg}`, status };
}

export async function gitStashList(dir: string): Promise<{ isGit: boolean; stashes: Array<{ ref: string; message: string }>; error?: string }> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { isGit: false, stashes: [], error: error ?? '不是 Git 仓库' };
  const r = await runGit(root, ['stash', 'list', '--format=%gd%x1f%gs']);
  if (!r.ok) return { isGit: true, stashes: [], error: r.out || '读取 stash 列表失败' };
  const stashes = r.out.split(/\r?\n/).map((line) => {
    const [ref, message] = line.split('\x1f');
    return { ref: (ref ?? '').trim(), message: (message ?? '').trim() };
  }).filter((s) => s.ref.startsWith('stash@{'));
  return { isGit: true, stashes };
}

function stashRefOk(ref: string): boolean {
  return /^stash@\{\d+\}$/.test(ref);
}

export async function gitStashPop(dir: string, ref?: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const st = await gitStatus(root);
  if (st.merging) return { ok: false, output: '', error: '合并/冲突进行中，不能恢复 stash', status: st };
  const list = await runGit(root, ['stash', 'list']);
  if (!list.ok || !list.out.trim()) return { ok: false, output: list.out, error: '没有可恢复的 stash', status: st };
  const target = String(ref ?? '').trim() || 'stash@{0}';
  if (!stashRefOk(target)) return { ok: false, output: '', error: 'stash 编号不合法', status: st };
  const exists = (await gitStashList(root)).stashes.some((s) => s.ref === target);
  if (!exists) return { ok: false, output: '', error: `找不到 stash：${target}`, status: st };
  const r = await runGit(root, ['stash', 'pop', target], 30000);
  const status = await gitStatus(root);
  if (status.conflicts.length > 0) {
    return {
      ok: false,
      output: r.out,
      code: 'conflict',
      conflicts: status.conflicts,
      error: `恢复 stash 产生 ${status.conflicts.length} 个冲突文件，请先解决冲突（解决并提交后会自动清理 ${target}）`,
      status,
    };
  }
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '恢复 stash 失败'), status };
  return { ok: true, output: r.out || `已恢复 ${target}`, status };
}

export async function gitStashDrop(dir: string, ref: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const target = String(ref ?? '').trim();
  if (!stashRefOk(target)) return { ok: false, output: '', error: 'stash 编号不合法' };
  const exists = (await gitStashList(root)).stashes.some((s) => s.ref === target);
  if (!exists) return { ok: false, output: '', error: `找不到 stash：${target}` };
  const r = await runGit(root, ['stash', 'drop', target], 30000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: r.out || '删除 stash 失败', status };
  return { ok: true, output: r.out || `已删除 ${target}`, status };
}

/** stash pop 产生冲突后：冲突全部解决并已暂存，提交并删除对应 stash 记录 */
export async function gitStashFinish(dir: string, ref?: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const st = await gitStatus(root);
  if (st.conflicts.length > 0) return { ok: false, output: '', error: `还有 ${st.conflicts.length} 个冲突文件没有解决`, conflicts: st.conflicts, status: st };
  if (st.staged === 0) return { ok: false, output: '', error: '没有已解决并暂存的改动，无法提交', status: st };
  const list = await gitStashList(root);
  const target = String(ref ?? '').trim() || list.stashes[0]?.ref || '';
  const entry = list.stashes.find((s) => s.ref === target);
  if (!entry) return { ok: false, output: '', error: target ? `找不到 stash：${target}` : '没有 stash 记录', status: st };
  const extra = await identityArgs(root);
  const msg = `Apply stash: ${entry.message || target}`;
  const r = await runGit(root, [...extra, 'commit', '-m', msg], 60000);
  if (!r.ok) {
    const status = await gitStatus(root);
    return { ok: false, output: r.out, error: friendlyGitError(r.out, '提交冲突解决结果失败'), status };
  }
  const drop = await runGit(root, ['stash', 'drop', target], 30000);
  const status = await gitStatus(root);
  const outs = [r.out, drop.ok ? (drop.out || `已删除 ${target}`) : `提交成功，但删除 ${target} 失败：${drop.out}`].filter(Boolean).join('\n');
  return { ok: true, output: outs, status };
}

/* ---------- 分支管理 ---------- */

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string;
}

export async function gitBranches(dir: string): Promise<{ isGit: boolean; branches: GitBranch[]; error?: string }> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { isGit: false, branches: [], error: error ?? '不是 Git 仓库' };
  const r = await runGit(root, ['for-each-ref', '--sort=refname', '--format=%(HEAD)%00%(refname:short)%00%(upstream:short)', 'refs/heads']);
  if (!r.ok) return { isGit: true, branches: [], error: r.out || '读取分支失败' };
  const branches: GitBranch[] = r.out.split(/\r?\n/).map((line) => {
    const [head, name, upstream] = line.split('\x00');
    return { name: (name ?? '').trim(), current: (head ?? '').trim() === '*', upstream: (upstream ?? '').trim() };
  }).filter((b) => b.name && !/^\(|^HEAD$/.test(b.name));
  return { isGit: true, branches };
}

function branchNameOk(name: string): boolean {
  const n = String(name ?? '').trim();
  return !!n && n.length <= 120 && !/[\s~^:?*[\\]|]/.test(n) && !n.startsWith('-') && !n.endsWith('.') && !n.includes('..');
}

export async function gitSwitchBranch(dir: string, name: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const target = String(name ?? '').trim();
  if (!target) return { ok: false, output: '', error: '分支名不能为空' };
  const st = await gitStatus(root);
  if (st.merging) return { ok: false, output: '', error: '合并/冲突进行中，不能切换分支', status: st };
  if (st.dirty > 0) return { ok: false, output: '', code: 'dirty', error: '工作区还有未提交的改动，请先提交或 stash 后再切换分支', status: st };
  const list = await gitBranches(root);
  if (!list.branches.some((b) => b.name === target)) return { ok: false, output: '', error: `本地不存在分支：${target}`, status: st };
  if (st.branch === target) return { ok: true, output: `已经在分支 ${target} 上`, status: st };
  const r = await runGit(root, ['checkout', target], 30000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '切换分支失败'), status };
  return { ok: true, output: r.out || `已切换到分支 ${target}`, status };
}

export async function gitCreateBranch(dir: string, name: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const target = String(name ?? '').trim();
  if (!branchNameOk(target)) return { ok: false, output: '', error: '分支名不合法（不能包含空格、~ ^ : ? * [ \\ | 等字符，也不能以 - 开头）' };
  const st = await gitStatus(root);
  if (st.merging) return { ok: false, output: '', error: '合并/冲突进行中，不能新建分支', status: st };
  const check = await runGit(root, ['check-ref-format', '--branch', target]);
  if (!check.ok) return { ok: false, output: check.out, error: '分支名不符合 Git 规范', status: st };
  const list = await gitBranches(root);
  if (list.branches.some((b) => b.name === target)) return { ok: false, output: '', error: `分支已存在：${target}`, status: st };
  const r = await runGit(root, ['checkout', '-b', target], 30000);
  const status = await gitStatus(root);
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '新建分支失败'), status };
  return { ok: true, output: r.out || `已新建并切换到分支 ${target}`, status };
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
    const r = await runGit(root, ['push', '-u', target, st.branch], 90000, undefined, true);
    const status = await gitStatus(root);
    if (r.cancelled) return { ok: false, output: r.out, code: 'cancelled', error: '操作已取消', status };
    if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '推送失败'), status };
    return { ok: true, output: r.out || `已推送并设置上游：${target}/${st.branch}`, status };
  }
  if (st.behind > 0) {
    return { ok: false, output: '', code: 'behind', error: '远程分支有新提交，请先拉取（pull）再推送', status: st };
  }
  // 推送前先 fetch 一次，确认远程没有新提交（避免被远程拒绝或误判）
  const fetched = await runGit(root, ['fetch', '--prune'], 30000, undefined, true);
  const fresh = await gitStatus(root);
  if (fetched.cancelled) return { ok: false, output: fetched.out, code: 'cancelled', error: '操作已取消', status: fresh };
  if (!fetched.ok) {
    return {
      ok: false,
      output: fetched.out,
      code: 'fetch-failed',
      error: friendlyGitError(fetched.out, 'git fetch 失败：无法连接远程仓库或认证失败'),
      status: fresh,
    };
  }
  if (fresh.behind > 0) {
    return { ok: false, output: '', code: 'behind', error: '远程分支有新提交，请先拉取（pull）再推送', status: fresh };
  }
  if (fresh.ahead === 0) {
    return { ok: true, output: `没有需要推送的提交（${fresh.branch} 已与 ${fresh.upstream} 同步）`, status: fresh };
  }
  const r = await runGit(root, ['push'], 90000, undefined, true);
  const status = await gitStatus(root);
  if (r.cancelled) return { ok: false, output: r.out, code: 'cancelled', error: '操作已取消', status };
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '推送失败'), status };
  return { ok: true, output: r.out || `已推送 ${fresh.ahead} 个提交到 ${fresh.upstream}`, status };
}

/* ---------- Worktree 隔离 / 回退辅助 ---------- */

export async function gitRevParse(dir: string, ref = 'HEAD'): Promise<string | null> {
  const { root, ok } = await resolveRoot(dir);
  if (!ok) return null;
  const r = await runGit(root, ['rev-parse', '--verify', ref]);
  return r.ok ? r.out.trim().split(/\r?\n/)[0] || null : null;
}

export async function gitCurrentBranch(dir: string): Promise<string> {
  const { root, ok } = await resolveRoot(dir);
  if (!ok) return '';
  const r = await runGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return r.ok ? r.out.trim() : '';
}

export async function gitWorktreeAdd(
  dir: string,
  branchName: string,
  worktreePath: string,
  baseBranch?: string,
): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const branch = String(branchName ?? '').trim();
  if (!branchNameOk(branch)) return { ok: false, output: '', error: '分支名不合法（不能包含空格、~ ^ : ? * [ \\ | 等字符，也不能以 - 开头）' };
  if (!worktreePath) return { ok: false, output: '', error: 'Worktree 路径不能为空' };
  if (existsSync(worktreePath)) return { ok: false, output: '', error: `Worktree 目录已存在：${worktreePath}` };
  const list = await gitBranches(root);
  if (list.branches.some((b) => b.name === branch)) return { ok: false, output: '', error: `分支已存在：${branch}` };
  const baseRef = String(baseBranch ?? '').trim() || 'HEAD';
  const base = await gitRevParse(root, baseRef);
  if (!base) return { ok: false, output: '', error: `找不到基准分支：${baseRef}` };
  mkdirSync(dirname(resolve(worktreePath)), { recursive: true });
  const r = await runGit(root, ['worktree', 'add', '-b', branch, resolve(worktreePath), baseRef], 60000);
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '创建 Worktree 失败') };
  return { ok: true, output: r.out || `已创建独立工作区：${worktreePath}（分支 ${branch}）` };
}

export async function gitWorktreeRemove(
  dir: string,
  worktreePath: string,
  force = false,
): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  const target = resolve(String(worktreePath ?? ''));
  if (!target || target === resolve(root)) return { ok: false, output: '', error: '不能移除主工作区' };
  if (existsSync(target) && !force) {
    const st = await gitStatus(target);
    if (st.dirty > 0) return { ok: false, output: '', code: 'dirty', error: '独立工作区还有未提交改动，请先提交或确认强制移除', status: st };
  }
  const r = await runGit(root, ['worktree', 'remove', ...(force ? ['--force'] : []), target], 60000);
  if (!r.ok) {
    const prune = await runGit(root, ['worktree', 'prune']);
    if (prune.ok) return { ok: true, output: '已清理失效的 Worktree 记录' };
    return { ok: false, output: r.out, error: friendlyGitError(r.out, '移除 Worktree 失败') };
  }
  return { ok: true, output: r.out || '已移除独立工作区（分支仍保留）' };
}

/** 仅用于用户明确确认后的代码回退：重置已跟踪文件到指定提交，不删除未跟踪文件 */
export async function gitResetHard(dir: string, commit: string): Promise<GitActionResult> {
  const { root, ok, error } = await resolveRoot(dir);
  if (!ok) return { ok: false, output: '', error: error ?? '不是 Git 仓库' };
  if (!/^[0-9a-f]{6,40}$/i.test(String(commit ?? '').trim())) return { ok: false, output: '', error: '回退提交号不合法' };
  const r = await runGit(root, ['reset', '--hard', commit], 30000);
  if (!r.ok) return { ok: false, output: r.out, error: friendlyGitError(r.out, '代码回退失败') };
  const status = await gitStatus(root);
  return { ok: true, output: r.out || `已回退到 ${commit.slice(0, 7)}`, status };
}
