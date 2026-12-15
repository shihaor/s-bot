import { getSettings } from './repo.js';

/**
 * GitLab REST 封装：只做 S-BOT 用到的几件事（仓库、分支、提交、MR、diff、评论、提交状态）。
 * 认证用 PRIVATE-TOKEN；地址和 token 存在设置里。
 */

export function gitlabConfigured(): boolean {
  const s = getSettings();
  return !!s.gitlabBaseUrl.trim() && !!s.gitlabToken.trim();
}

function base(): string {
  return getSettings().gitlabBaseUrl.trim().replace(/\/+$/, '');
}

async function gl(path: string, init: RequestInit = {}, timeout = 20000): Promise<any> {
  const s = getSettings();
  if (!s.gitlabBaseUrl.trim()) throw new Error('还没有配置 GitLab 地址');
  if (!s.gitlabToken.trim()) throw new Error('还没有配置 GitLab Access Token');
  const url = `${base()}/api/v4${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      'PRIVATE-TOKEN': s.gitlabToken.trim(),
      'content-type': 'application/json',
      ...(init.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeout),
  });
  const text = await res.text();
  if (!res.ok) {
    let msg = text.slice(0, 240);
    try {
      const j = JSON.parse(text);
      msg = String(j?.message ?? j?.error ?? msg);
    } catch { /* ignore */ }
    throw new Error(`GitLab ${res.status}: ${msg}`);
  }
  return text ? JSON.parse(text) : null;
}

export interface GlProject {
  id: string;
  path: string;
  name: string;
  webUrl: string;
  defaultBranch: string;
}

const mapProject = (p: any): GlProject => ({
  id: String(p.id),
  path: String(p.path_with_namespace ?? p.path ?? ''),
  name: String(p.name ?? ''),
  webUrl: String(p.web_url ?? ''),
  defaultBranch: String(p.default_branch ?? 'main'),
});

export async function searchProjects(search: string): Promise<GlProject[]> {
  const q = search.trim();
  const list = await gl(`/projects?simple=true&per_page=30&order_by=last_activity_at${q ? `&search=${encodeURIComponent(q)}` : ''}`);
  return (Array.isArray(list) ? list : []).map(mapProject);
}

export async function getProject(idOrPath: string): Promise<GlProject> {
  return mapProject(await gl(`/projects/${encodeURIComponent(idOrPath)}`));
}

export async function listBranches(projectId: string): Promise<Array<{ name: string; default: boolean; commit: string }>> {
  const list = await gl(`/projects/${encodeURIComponent(projectId)}/repository/branches?per_page=100`);
  return (Array.isArray(list) ? list : []).map((b: any) => ({
    name: String(b.name),
    default: !!b.default,
    commit: String(b.commit?.short_id ?? ''),
  }));
}

export async function listCommits(projectId: string, ref: string, page = 1): Promise<Array<{
  id: string; shortId: string; title: string; author: string; createdAt: string; webUrl: string;
}>> {
  const q = `/projects/${encodeURIComponent(projectId)}/repository/commits?per_page=30&page=${page}${ref ? `&ref_name=${encodeURIComponent(ref)}` : ''}`;
  const list = await gl(q);
  return (Array.isArray(list) ? list : []).map((c: any) => ({
    id: String(c.id ?? ''),
    shortId: String(c.short_id ?? ''),
    title: String(c.title ?? ''),
    author: String(c.author_name ?? ''),
    createdAt: String(c.created_at ?? ''),
    webUrl: String(c.web_url ?? ''),
  }));
}

export interface GlMr {
  iid: number;
  title: string;
  state: string;
  author: string;
  sourceBranch: string;
  targetBranch: string;
  webUrl: string;
  updatedAt: string;
  sha: string;
  draft: boolean;
}

const mapMr = (m: any): GlMr => ({
  iid: Number(m.iid),
  title: String(m.title ?? ''),
  state: String(m.state ?? ''),
  author: String(m.author?.name ?? m.author?.username ?? ''),
  sourceBranch: String(m.source_branch ?? ''),
  targetBranch: String(m.target_branch ?? ''),
  webUrl: String(m.web_url ?? ''),
  updatedAt: String(m.updated_at ?? ''),
  sha: String(m.sha ?? m.diff_refs?.head_sha ?? ''),
  draft: !!m.draft || !!m.work_in_progress,
});

export async function listMrs(projectId: string, state = 'opened'): Promise<GlMr[]> {
  const list = await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests?state=${encodeURIComponent(state)}&per_page=30&order_by=updated_at`);
  return (Array.isArray(list) ? list : []).map(mapMr);
}

export async function getMr(projectId: string, iid: number): Promise<GlMr> {
  return mapMr(await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}`));
}

export interface MrDiffFile {
  oldPath: string;
  newPath: string;
  newFile: boolean;
  deletedFile: boolean;
  renamedFile: boolean;
  diff: string;
}

export async function getMrDiff(projectId: string, iid: number): Promise<MrDiffFile[]> {
  // 新版用 /diffs 分页，老版本只有 /changes，两个都兜住
  let list: any[] = [];
  try {
    for (let page = 1; page <= 5; page++) {
      const part = await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}/diffs?per_page=100&page=${page}`);
      if (!Array.isArray(part) || part.length === 0) break;
      list = list.concat(part);
      if (part.length < 100) break;
    }
  } catch {
    const changes = await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}/changes`);
    list = Array.isArray(changes?.changes) ? changes.changes : [];
  }
  return list.map((d: any) => ({
    oldPath: String(d.old_path ?? ''),
    newPath: String(d.new_path ?? ''),
    newFile: !!d.new_file,
    deletedFile: !!d.deleted_file,
    renamedFile: !!d.renamed_file,
    diff: String(d.diff ?? ''),
  }));
}

export interface MrNote {
  id: number;
  body: string;
  updatedAt: string;
  author: string;
}

/** MR 的评论（最近 100 条） */
export async function listMrNotes(projectId: string, iid: number): Promise<MrNote[]> {
  const list = await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}/notes?per_page=100&sort=desc&order_by=updated_at`);
  return (Array.isArray(list) ? list : []).map((n: any) => ({
    id: Number(n.id ?? 0),
    body: String(n.body ?? ''),
    updatedAt: String(n.updated_at ?? ''),
    author: String(n.author?.name ?? n.author?.username ?? ''),
  }));
}

/** 从评论正文识别 AI 审查报告（兼容 GitLab CI 的标记和 S-BOT 自己的评论） */
export function extractReviewNote(body: string): { result: 'PASS' | 'BLOCK' | 'INFO'; clean: string } | null {
  const text = String(body ?? '');
  const isCi = text.includes('<!-- ai-code-review -->');
  const isSbot = text.includes('S-BOT 自动评审');
  if (!isCi && !isSbot) return null;
  const m = text.match(/REVIEW_RESULT:\s*(PASS|BLOCK)/);
  const result = m ? (m[1] as 'PASS' | 'BLOCK') : 'INFO';
  const clean = text
    .replace(/<!--\s*ai-code-review\s*-->/g, '')
    .replace(/^REVIEW_RESULT:\s*(PASS|BLOCK)\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return { result, clean };
}

export async function postMrNote(projectId: string, iid: number, body: string): Promise<{ id: number; url: string }> {  const r = await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests/${iid}/notes`, {
    method: 'POST',
    body: JSON.stringify({ body }),
  });
  return { id: Number(r?.id ?? 0), url: String(r?.web_url ?? '') };
}

/** 从源分支向目标分支创建 Merge Request */
export async function createMr(
  projectId: string,
  input: {
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description?: string;
    assigneeId?: number | null;
    labels?: string[];
    removeSourceBranch?: boolean;
  },
): Promise<{ iid: number; title: string; webUrl: string; sourceBranch: string; targetBranch: string }> {
  const payload: Record<string, unknown> = {
    source_branch: input.sourceBranch,
    target_branch: input.targetBranch,
    title: input.title,
    description: input.description ?? '',
  };
  if (input.assigneeId) payload.assignee_id = input.assigneeId;
  if (input.labels && input.labels.length) payload.labels = input.labels.join(',');
  if (input.removeSourceBranch) payload.remove_source_branch = true;
  const r = await gl(`/projects/${encodeURIComponent(projectId)}/merge_requests`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return {
    iid: Number(r?.iid ?? 0),
    title: String(r?.title ?? input.title),
    webUrl: String(r?.web_url ?? ''),
    sourceBranch: String(r?.source_branch ?? input.sourceBranch),
    targetBranch: String(r?.target_branch ?? input.targetBranch),
  };
}

export interface GlMember {
  id: number;
  name: string;
  username: string;
}

/** 项目成员（创建 MR 时可指派） */
export async function listProjectMembers(projectId: string): Promise<GlMember[]> {
  const list = await gl(`/projects/${encodeURIComponent(projectId)}/members/all?per_page=100`);
  return (Array.isArray(list) ? list : []).map((u: any) => ({
    id: Number(u?.id ?? 0),
    name: String(u?.name ?? u?.username ?? ''),
    username: String(u?.username ?? ''),
  })).filter((u: GlMember) => u.id > 0);
}

export async function setCommitStatus(
  projectId: string,
  sha: string,
  input: { state: 'pending' | 'running' | 'success' | 'failed' | 'canceled'; name?: string; description?: string; targetUrl?: string },
): Promise<void> {
  await gl(`/projects/${encodeURIComponent(projectId)}/statuses/${encodeURIComponent(sha)}`, {
    method: 'POST',
    body: JSON.stringify({
      state: input.state,
      name: input.name ?? 'sbot',
      description: (input.description ?? '').slice(0, 250),
      ...(input.targetUrl ? { target_url: input.targetUrl } : {}),
    }),
  });
}

/** 生成给模型看的 diff 文本（按文件截断，避免上下文爆炸） */
export function diffToPrompt(files: MrDiffFile[], maxChars = 24000, perFile = 6000): string {
  const parts: string[] = [];
  let used = 0;
  for (const f of files) {
    const head = `--- ${f.oldPath}${f.newFile ? ' (新增)' : f.deletedFile ? ' (删除)' : ''}\n+++ ${f.newPath}`;
    const body = f.diff.slice(0, perFile);
    const block = `${head}\n${body}${f.diff.length > body.length ? '\n…（该文件 diff 已截断）' : ''}`;
    if (used + block.length > maxChars) {
      parts.push(`…还有 ${files.length - parts.length} 个文件未展开（总 diff 过长）`);
      break;
    }
    parts.push(block);
    used += block.length;
  }
  return parts.join('\n\n');
}
