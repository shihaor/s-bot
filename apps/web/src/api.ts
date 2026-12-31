import type {
  Agent, AgentActivity, AgentModelParams, AgentReplyLength, AgentSpeakingStyle, AgentTone,
  ChatIntro, Conversation, GroupWorkflow, HandoffPackage, Message, ModelInfo, Task,
} from '@sbot/shared';

/** 可以指向内网服务器（设置里保存），留空就是本地内置服务 */
export function apiBase(): string {
  return localStorage.getItem('sbot.server') ?? '';
}

export function apiUrl(path: string): string {
  if (/^https?:\/\//.test(path)) return path;
  return `${apiBase().replace(/\/$/, '')}${path}`;
}

export function apiIdentity(): string | null {
  return localStorage.getItem('sbot.user');
}

function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  const user = apiIdentity();
  if (user) headers.set('x-sbot-user', user);
  // Mattermost 单点登录后的本地会话令牌（服务端以后可用于接口鉴权）
  const token = localStorage.getItem('sbot.authToken');
  if (token && !headers.has('authorization')) headers.set('authorization', `Bearer ${token}`);
  return globalThis.fetch(apiUrl(path), { ...init, headers });
}

async function getJson<T>(url: string): Promise<T> {
  const res = await apiFetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json() as Promise<T>;
}

export async function fetchAgents(): Promise<Agent[]> {
  const r = await getJson<{ data: Agent[] }>('/api/agents');
  return r.data;
}

export interface AgentMemoryMessage {
  id: string;
  role: 'user' | 'assistant' | string;
  authorType: string;
  authorName: string | null;
  text: string;
  createdAt: number;
}

export interface AgentMemory {
  agentId: string;
  agentName: string;
  conversation: { id: string; title: string; createdAt: number; updatedAt: number } | null;
  messages: AgentMemoryMessage[];
  /** 私聊记忆总条数（不受搜索过滤影响） */
  totalMessages: number;
  /** 跨会话发言时会带入最近多少条记忆 */
  crossMemoryCount: number;
  /** 会带入跨会话记忆的消息 ID */
  crossMemoryIds: string[];
  query: string;
  groups: Array<{ id: string; title: string; updatedAt: number; ownMessages: number }>;
}

/** 查看智能体的私聊记忆内容；q 非空时按关键词检索 */
export async function fetchAgentMemory(agentId: string, q = ''): Promise<AgentMemory> {
  const suffix = q.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  const r = await getJson<{ data: AgentMemory }>(`/api/agents/${encodeURIComponent(agentId)}/memory${suffix}`);
  return r.data;
}

export async function fetchConversations(): Promise<Conversation[]> {
  const r = await getJson<{ data: Conversation[] }>('/api/conversations');
  return r.data;
}

export async function fetchMessages(conversationId: string, limit?: number): Promise<Message[]> {
  const q = limit ? `?limit=${encodeURIComponent(String(limit))}` : '';
  const r = await getJson<{ data: Message[] }>(`/api/conversations/${conversationId}/messages${q}`);
  return r.data;
}

/* ---------- 全局搜索 ---------- */

export interface GlobalSearchMessage {
  id: string;
  conversationId: string;
  conversationTitle: string;
  authorType: string;
  authorName: string | null;
  authorColor: string | null;
  authorInitial: string | null;
  role: string;
  snippet: string;
  createdAt: number;
}

export interface GlobalSearchConversation {
  id: string;
  title: string;
  type: string;
  updatedAt: number;
  snippet: string;
  /** 该会话最后一条消息 */
  lastMessage?: { text: string; authorName: string; at: number } | null;
}

export interface GlobalSearchResult {
  query: string;
  conversations: GlobalSearchConversation[];
  messages: GlobalSearchMessage[];
}

export async function searchAll(query: string, conversationId?: string | null): Promise<GlobalSearchResult> {
  const params = new URLSearchParams({ q: query });
  if (conversationId) params.set('conversationId', conversationId);
  const r = await getJson<{ data: GlobalSearchResult }>(`/api/search?${params.toString()}`);
  return r.data;
}

/** 正在执行的那一轮的实时快照：切页面/刷新后用它把“正在执行的步骤”补回来 */
export interface LiveRunData {
  running: boolean;
  agentId?: string;
  agentName?: string;
  agentRole?: string;
  agentColor?: string;
  agentInitial?: string;
  text?: string;
  tools?: Array<{ toolId: string; name: string; detail: string; status: 'running' | 'ok' | 'failed'; output?: string; durationMs?: number }>;
}

export async function fetchLiveRun(conversationId: string): Promise<LiveRunData> {
  const r = await getJson<{ data: LiveRunData }>(`/api/conversations/${conversationId}/live`);
  return r.data;
}

/** 停止某会话当前正在执行的一轮；不依赖原来的 SSE 连接，刷新后的页面也能用 */
export async function stopConversationRun(conversationId: string): Promise<boolean> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/stop`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok) throw new Error(body?.error || `停止失败（HTTP ${res.status}）`);
  return !!body?.data?.stopped;
}

export async function fetchRuntime(): Promise<{ mode: string; label: string }> {
  return getJson('/api/runtime');
}

export async function fetchIntro(conversationId: string): Promise<ChatIntro> {
  const r = await getJson<{ data: ChatIntro }>(`/api/conversations/${conversationId}/intro`);
  return r.data;
}

/* ---------- 真人 ---------- */

export interface HumanInfo {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  /** 自定义头像（data URL） */
  avatar?: string;
  simulated?: boolean;
  online?: boolean;
  /** 本机备注（别名） */
  remark?: string;
  createdAt: number;
}

/** 设置/清除真人备注；remark 传空串表示恢复原名 */
export async function updateHumanRemark(id: string, remark: string, name?: string): Promise<HumanInfo> {
  const res = await apiFetch(`/api/humans/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ remark, name }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HumanInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `设置备注失败 ${res.status}`);
  return body.data;
}

/** 更新真人的头像 / 名字 / 职位 / 颜色等资料 */
export async function updateHumanProfile(
  id: string,
  patch: { name?: string; role?: string; color?: string; initial?: string; avatar?: string },
): Promise<HumanInfo> {
  const res = await apiFetch(`/api/humans/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HumanInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `保存资料失败 ${res.status}`);
  return body.data;
}

export async function loginHuman(name: string, role: string): Promise<HumanInfo> {
  const res = await apiFetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, role }),
  });
  if (!res.ok) throw new Error('登录失败');
  const r = (await res.json()) as { data: HumanInfo };
  return r.data;
}

/* ---------- Mattermost 单点登录 ---------- */

export interface MattermostSsoStart {
  url: string;
  state: string;
  redirectUri: string;
}

export interface MattermostSsoPoll {
  status: 'pending' | 'done' | 'error';
  token?: string;
  user?: HumanInfo;
  mattermost?: { id: string; username: string; name: string; email: string; role: string; position: string };
  error?: string;
}

/** 发起 Mattermost 单点登录：返回授权地址（交给系统浏览器打开） */
export async function startMattermostSso(): Promise<MattermostSsoStart> {
  const redirectUri = `${window.location.origin}/api/auth/mattermost/callback`;
  const res = await apiFetch('/api/auth/mattermost/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirectUri }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: MattermostSsoStart; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `启动单点登录失败（${res.status}）`);
  return body.data;
}

export async function pollMattermostSso(state: string): Promise<MattermostSsoPoll> {
  const res = await apiFetch(`/api/auth/mattermost/status?state=${encodeURIComponent(state)}`);
  const body = (await res.json().catch(() => ({}))) as { data?: MattermostSsoPoll; error?: string };
  if (!res.ok) throw new Error(body.error || `查询登录状态失败（${res.status}）`);
  return body.data ?? { status: 'pending' };
}

export interface MattermostMe {
  user: HumanInfo;
  mattermost: { id: string; username: string };
}

/** 用本地保存的会话令牌恢复 Mattermost 用户；未登录或过期返回 null */
export async function fetchMattermostMe(): Promise<MattermostMe | null> {
  const token = localStorage.getItem('sbot.authToken');
  if (!token) return null;
  const res = await apiFetch('/api/auth/mattermost/me', {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const body = (await res.json().catch(() => ({}))) as { data?: MattermostMe };
  return body.data ?? null;
}

export async function logoutMattermost(): Promise<void> {
  await apiFetch('/api/auth/mattermost/logout', { method: 'POST' }).catch(() => {});
  try { localStorage.removeItem('sbot.authToken'); } catch { /* ignore */ }
}

export async function addHumanMember(conversationId: string, name: string, role: string): Promise<Conversation> {
  const res = await apiFetch(`/api/conversations/${conversationId}/humans`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, role }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: Conversation; error?: string };
  if (!res.ok) throw new Error(body.error ?? '邀请失败');
  return body.data!;
}

export interface AgentCoachDraft {
  name: string;
  role: string;
  description: string;
  skills: string[];
  systemPrompt: string;
  color: string;
  group?: string;
  tags?: string[];
}

export async function coachAgent(messages: { role: 'user' | 'assistant'; content: string }[]): Promise<{
  reply: string;
  draft: AgentCoachDraft | null;
  drafts: AgentCoachDraft[];
}> {
  const res = await apiFetch('/api/agents/coach', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { reply: string; draft: AgentCoachDraft | null; drafts: AgentCoachDraft[] };
    error?: string;
  };
  if (!res.ok || !body.data) throw new Error(body.error ?? `智能体教练不可用（${res.status}）`);
  return { reply: body.data.reply, draft: body.data.draft, drafts: body.data.drafts ?? (body.data.draft ? [body.data.draft] : []) };
}

export interface ExecutionPlan {
  type: 'execution-plan';
  planId: string;
  conversationId: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  agentColor: string;
  title: string;
  htmlName: string;
  sourceMessageId: string;
}

export async function startExecution(plan: ExecutionPlan, allowTools: boolean): Promise<void> {
  const res = await apiFetch('/api/executions/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...plan, allowTools }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? `开始实现失败（${res.status}）`);
}

export async function createAgent(input: {
  name: string;
  role: string;
  color: string;
  avatar?: string;
  description: string;
  greeting?: string;
  starterQuestions?: string[];
  speakingStyle?: AgentSpeakingStyle;
  replyLength?: AgentReplyLength;
  tone?: AgentTone;
  defaultActivity?: AgentActivity;
  defaultIntervalSecs?: number;
  subagents?: boolean;
  modelParams?: AgentModelParams;
  version?: string;
  owner?: string;
  skills: string[];
  systemPrompt: string;
  modelId: string | null;
  visibility: 'team' | 'private';
  tools: { read?: boolean; web?: boolean; shell?: boolean };
  kbIds?: string[];
  group?: string;
  tags?: string[];
  shared?: boolean;
  shareMemory?: boolean;
}): Promise<Agent> {
  const res = await apiFetch('/api/agents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('创建智能体失败');
  const r = (await res.json()) as { data: Agent };
  return r.data;
}

export async function ensureDm(agentId: string): Promise<Conversation> {  const res = await apiFetch('/api/conversations/dm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentId }),
  });
  if (!res.ok) throw new Error('打开单聊失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

/** 和真人的单聊，没有就新建 */
export async function ensureHumanDm(humanId: string): Promise<Conversation> {
  const res = await apiFetch('/api/conversations/dm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ humanId }),
  });
  if (!res.ok) throw new Error('打开真人单聊失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

/* ---------- 智能体分身：同一智能体的多个独立会话 ---------- */

export interface AgentCloneResult {
  agentId: string;
  agentName: string;
  clones: Conversation[];
}

/** 为智能体创建分身会话（默认 1 个），每个分身有独立上下文与工作区 */
export async function createAgentClones(agentId: string, count = 1): Promise<Conversation[]> {
  const res = await apiFetch(`/api/agents/${encodeURIComponent(agentId)}/clones`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ count }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: AgentCloneResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `创建分身失败（HTTP ${res.status}）`);
  return body.data.clones;
}

export async function fetchAgentClones(agentId: string): Promise<Conversation[]> {
  const r = await getJson<{ data: Conversation[] }>(`/api/agents/${encodeURIComponent(agentId)}/clones`);
  return r.data;
}

export async function createGroup(title: string, memberIds: string[], workflow?: GroupWorkflow | null, discussionMode?: 'workflow' | 'free'): Promise<Conversation> {
  const res = await apiFetch('/api/conversations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title, memberIds, workflow, discussionMode }),
  });
  if (!res.ok) throw new Error('创建群聊失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

/* ---------- 聊天逻辑图 ---------- */

export async function fetchGroupWorkflow(conversationId: string): Promise<GroupWorkflow | null> {
  const r = await getJson<{ data: GroupWorkflow | null }>(`/api/conversations/${conversationId}/workflow`);
  return r.data;
}

export async function saveGroupWorkflow(conversationId: string, graph: GroupWorkflow): Promise<GroupWorkflow> {
  const res = await apiFetch(`/api/conversations/${conversationId}/workflow`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ graph }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: GroupWorkflow; error?: string };
  if (!res.ok) throw new Error(body.error ?? '保存聊天逻辑失败');
  return body.data!;
}

/** 重新按流程走：清除「已出结论」标记 */
export async function restartGroupWorkflow(conversationId: string): Promise<void> {
  const res = await apiFetch(`/api/conversations/${conversationId}/workflow/restart`, { method: 'POST' });
  if (!res.ok) throw new Error('重新启用流程失败');
}

export async function generateGroupWorkflow(conversationId: string): Promise<GroupWorkflow> {
  const res = await apiFetch(`/api/conversations/${conversationId}/workflow/generate`, { method: 'POST' });
  if (!res.ok) throw new Error('生成聊天逻辑失败');
  const r = (await res.json()) as { data: GroupWorkflow };
  return r.data;
}

export async function previewGroupWorkflow(memberIds: string[], withHuman = true): Promise<GroupWorkflow> {
  const res = await apiFetch('/api/workflows/preview', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memberIds, withHuman }),
  });
  if (!res.ok) throw new Error('生成聊天逻辑失败');
  const r = (await res.json()) as { data: GroupWorkflow };
  return r.data;
}

export interface WorkflowCoachResult {
  status: 'question' | 'ready';
  reply: string;
  graph?: GroupWorkflow;
  memberIds?: string[];
}

export async function coachWorkflow(
  agentIds: string[],
  memberIds: string[],
  messages: Array<{ role: 'user' | 'assistant'; content: string }>,
  text: string,
): Promise<WorkflowCoachResult> {
  const res = await apiFetch('/api/workflows/coach', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentIds, memberIds, messages, text }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: WorkflowCoachResult; error?: string };
  if (!res.ok) throw new Error(body.error ?? '生成失败');
  return body.data ?? { status: 'question', reply: '能再说一遍吗？' };
}

export async function approveWorkflow(runId: string, nodeId: string, decision: 'pass' | 'changes'): Promise<void> {
  const res = await apiFetch(`/api/workflow/runs/${runId}/approve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nodeId, decision }),
  });
  if (!res.ok) throw new Error('提交确认失败');
}

export async function updateConversation(
  id: string,
  patch: { title?: string; pinned?: boolean; muted?: boolean; modelId?: string | null; discussionMode?: 'workflow' | 'free'; permissionMode?: 'supervised' | 'auto-edit' | 'full'; maxHumans?: number },
): Promise<Conversation> {
  const res = await apiFetch(`/api/conversations/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('更新会话失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

export async function deleteConversation(id: string): Promise<void> {
  const res = await apiFetch(`/api/conversations/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('删除会话失败');
}

export async function addMember(id: string, agentId: string): Promise<Conversation> {
  const res = await apiFetch(`/api/conversations/${id}/members`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ agentId }),
  });
  if (!res.ok) throw new Error('添加成员失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

export async function removeMember(id: string, agentId: string): Promise<Conversation> {
  const res = await apiFetch(`/api/conversations/${id}/members/${agentId}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('移除成员失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

export async function updateMember(
  id: string,
  agentId: string,
  patch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime'; intervalSecs?: number },
): Promise<Conversation> {
  const res = await apiFetch(`/api/conversations/${id}/members/${agentId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('更新成员失败');
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

export async function importAgentPack(base64: string): Promise<{ agent: Agent; conversationId: string; messages: number; duplicate?: boolean }> {
  const res = await apiFetch('/api/agents/import-pack', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ base64 }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { agent: Agent; conversationId: string; messages: number; duplicate?: boolean }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '导入失败');
  return body.data;
}

export async function updateAgent(
  id: string,
  patch: Record<string, unknown>,
): Promise<Agent> {
  const res = await apiFetch(`/api/agents/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('更新智能体失败');
  const r = (await res.json()) as { data: Agent };
  return r.data;
}

export async function deleteAgent(id: string): Promise<void> {
  const res = await apiFetch(`/api/agents/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('删除智能体失败');
}

/* ---------- 模型 ---------- */

export async function fetchModels(): Promise<ModelInfo[]> {
  const r = await getJson<{ data: ModelInfo[] }>('/api/models');
  return r.data;
}

export async function createModel(input: {
  name: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  tools: boolean;
  stream: boolean;
}): Promise<ModelInfo> {
  const res = await apiFetch('/api/models', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('创建模型失败');
  const r = (await res.json()) as { data: ModelInfo };
  return r.data;
}

export async function updateModel(
  id: string,
  patch: { name?: string; model?: string; baseUrl?: string; apiKey?: string; tools?: boolean; stream?: boolean },
): Promise<ModelInfo> {
  const res = await apiFetch(`/api/models/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('更新模型失败');
  const r = (await res.json()) as { data: ModelInfo };
  return r.data;
}

export async function deleteModel(id: string): Promise<void> {
  const res = await apiFetch(`/api/models/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('删除模型失败');
}

export async function setDefaultModel(id: string): Promise<void> {
  const res = await apiFetch(`/api/models/${id}/default`, { method: 'POST' });
  if (!res.ok) throw new Error('设置默认模型失败');
}

export async function testModel(id: string): Promise<{ ok: boolean; error?: string; ms?: number; status?: number }> {
  const res = await apiFetch(`/api/models/${id}/test`, { method: 'POST' });
  return (await res.json()) as { ok: boolean; error?: string; ms?: number; status?: number };
}

/* ---------- 模型拓扑：用量 + 测评 ---------- */

export interface UsageModelRow {
  id: string;
  name: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
  cost: number;
  todayTokensIn: number;
  todayTokensOut: number;
  todayCost: number;
  steps: number;
}

export interface UsageSummary {
  days: number;
  models: UsageModelRow[];
  totals: { tokensIn: number; tokensOut: number; cost: number };
  engine: boolean;
}

export async function fetchUsageSummary(days = 30): Promise<UsageSummary> {
  const r = await getJson<{ data: UsageSummary }>(`/api/usage/summary?days=${days}`);
  return r.data;
}

export interface TopologyNode {
  id: string;
  name: string;
  sub: string;
  kind: 'infra' | 'model' | 'service' | 'data';
  status: 'online' | 'warn' | 'offline';
  icon: string;
  detail: string;
  address?: string;
  meta: Record<string, unknown>;
}

export interface TopologyRelation {
  from: string;
  to: string;
  label?: string;
  kind?: string;
}

export interface TopologyData {
  nodes: TopologyNode[];
  relations?: TopologyRelation[];
  generatedAt: number;
  summary: { online: number; warn: number; offline: number };
}

export async function fetchTopology(refresh = false): Promise<TopologyData> {
  const r = await getJson<{ data: TopologyData }>(`/api/topology${refresh ? '?refresh=1' : ''}`);
  return r.data;
}

export interface ModelCapItem {
  key: string;
  label: string;
  detail: string;
  source: string;
}

export interface ModelCapTask {
  label: string;
  fit: 'good' | 'warn' | 'bad';
  why: string;
}

export interface ModelCapabilitiesPayload {
  updatedAt: number;
  full: boolean;
  latencyMs: number;
  toolsOk: boolean;
  tokensIn: number;
  tokensOut: number;
  reply: string;
  longContext?: { ok: boolean; latencyMs: number; note: string };
  instruction?: { ok: boolean; note: string; sample: string };
  selfIntro?: { about: string; can: string[]; cannot: string[]; bestFor: string[]; raw?: string };
}

export interface ModelCapabilityReport {
  modelId: string;
  name: string;
  model: string;
  baseUrl: string;
  host: string;
  isDefault: boolean;
  configured: boolean;
  probedAt: number | null;
  full: boolean;
  latencyMs: number | null;
  toolsOk: boolean | null;
  contextWindow: number | null;
  caps: ModelCapabilitiesPayload | null;
  strengths: ModelCapItem[];
  limits: ModelCapItem[];
  tasks: ModelCapTask[];
}

export async function fetchModelCapabilities(id: string): Promise<ModelCapabilityReport> {
  const r = await getJson<{ data: ModelCapabilityReport }>(`/api/models/${encodeURIComponent(id)}/capabilities`);
  return r.data;
}

export async function probeModel(id: string, full = false): Promise<{
  latencyMs: number;
  toolsOk: boolean;
  tokensIn: number;
  tokensOut: number;
  meta: Record<string, unknown>;
  longContext?: { ok: boolean; latencyMs: number; note: string };
  instruction?: { ok: boolean; note: string; sample: string };
  selfIntro?: { about: string; can: string[]; cannot: string[]; bestFor: string[]; raw?: string };
  report: ModelCapabilityReport;
}> {
  const res = await apiFetch(`/api/models/${id}/probe${full ? '?full=1' : ''}`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '测评失败');
  return body.data;
}

/* ---------- GitLab ---------- */

export interface GlProject { id: string; path: string; name: string; webUrl: string; defaultBranch: string }
export interface GlMr {
  iid: number; title: string; state: string; author: string; sourceBranch: string; targetBranch: string;
  webUrl: string; updatedAt: string; sha: string; draft: boolean;
}
export interface GlDiffFile {
  oldPath: string; newPath: string; newFile: boolean; deletedFile: boolean; renamedFile: boolean; diff: string;
}
export interface GlMessage {
  id: string; kind: string; title: string; body: string; url: string;
  projectId: string; projectName: string; mrIid: number | null; unread: boolean; createdAt: number;
  externalId?: string; result?: string; meta?: Record<string, unknown>;
}
export interface GlLink {
  conversationId: string; projectId: string; projectPath: string; projectName: string; branch: string; createdAt: number;
}

export async function fetchGitlabStatus(): Promise<{ configured: boolean; baseUrl: string; unread: number }> {
  const r = await getJson<{ data: { configured: boolean; baseUrl: string; unread: number } }>('/api/gitlab/status');
  return r.data;
}

export async function testGitlab(): Promise<{ ok: boolean; username: string; name: string }> {
  const res = await apiFetch('/api/gitlab/test', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '连接失败');
  return body.data;
}

export async function searchGitlabProjects(search: string): Promise<GlProject[]> {
  const r = await getJson<{ data: GlProject[] }>(`/api/gitlab/projects?search=${encodeURIComponent(search)}`);
  return r.data;
}

export async function fetchGitlabLink(conversationId: string): Promise<GlLink | null> {
  const r = await getJson<{ data: GlLink | null }>(`/api/gitlab/link/${encodeURIComponent(conversationId)}`);
  return r.data;
}

/** 所有会话绑定的 GitLab 仓库（新的在前） */
export async function fetchGitlabLinks(): Promise<GlLink[]> {
  const r = await getJson<{ data: GlLink[] }>('/api/gitlab/links');
  return r.data ?? [];
}

export async function bindGitlabRepo(conversationId: string, projectPath: string, branch?: string): Promise<{ project: GlProject; link: GlLink }> {
  const res = await apiFetch('/api/gitlab/link', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId, projectPath, branch }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '绑定失败');
  return body.data;
}

/** 从 remote URL 里取项目路径：支持 https / ssh / git@host:path */
export function parseGitRemotePath(url: string): string {
  const s = String(url ?? '').trim();
  if (!s) return '';
  const m1 = s.match(/^(?:https?|ssh|git):\/\/(?:[^@/]+@)?[^/]+\/(.+)$/i);
  if (m1) return decodeURIComponent(m1[1]!).replace(/^\/+/, '').replace(/\.git$/i, '');
  const m2 = s.match(/^[^@\s]+@[^:]+:(.+)$/);
  if (m2) return m2[1]!.replace(/^\/+/, '').replace(/\.git$/i, '');
  return '';
}

export interface GitlabCreatedMr {
  iid: number;
  title: string;
  webUrl: string;
  sourceBranch: string;
  targetBranch: string;
}

export interface GitlabMember {
  id: number;
  name: string;
  username: string;
}

/** 项目成员（创建 MR 可指派） */
export async function fetchGitlabMembers(projectId: string): Promise<GitlabMember[]> {
  const r = await getJson<{ data: GitlabMember[] }>(`/api/gitlab/members?projectId=${encodeURIComponent(projectId)}`);
  return r.data ?? [];
}

/** 从源分支创建 Merge Request */
export async function createGitlabMr(input: {
  projectId: string;
  sourceBranch: string;
  targetBranch: string;
  title: string;
  description?: string;
  assigneeId?: number | null;
  labels?: string[];
  removeSourceBranch?: boolean;
}): Promise<GitlabCreatedMr> {
  const res = await apiFetch('/api/gitlab/mr/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: GitlabCreatedMr; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '创建 MR 失败');
  return body.data;
}

export async function unbindGitlabRepo(conversationId: string): Promise<void> {
  await apiFetch(`/api/gitlab/link/${encodeURIComponent(conversationId)}`, { method: 'DELETE' });
}

export async function fetchGitlabBranches(projectId: string): Promise<Array<{ name: string; default: boolean; commit: string }>> {
  const r = await getJson<{ data: Array<{ name: string; default: boolean; commit: string }> }>(`/api/gitlab/branches?projectId=${encodeURIComponent(projectId)}`);
  return r.data;
}

export async function fetchGitlabCommits(projectId: string, ref: string, page = 1): Promise<Array<{
  id: string; shortId: string; title: string; author: string; createdAt: string; webUrl: string;
}>> {
  const r = await getJson<{ data: any[] }>(`/api/gitlab/commits?projectId=${encodeURIComponent(projectId)}&ref=${encodeURIComponent(ref)}&page=${page}`);
  return r.data;
}

export async function fetchGitlabMrs(projectId: string, state = 'opened'): Promise<GlMr[]> {
  const r = await getJson<{ data: GlMr[] }>(`/api/gitlab/mrs?projectId=${encodeURIComponent(projectId)}&state=${encodeURIComponent(state)}`);
  return r.data;
}

export async function fetchGitlabMr(projectId: string, iid: number): Promise<{ mr: GlMr; files: GlDiffFile[] }> {
  const r = await getJson<{ data: { mr: GlMr; files: GlDiffFile[] } }>(`/api/gitlab/mr?projectId=${encodeURIComponent(projectId)}&iid=${iid}`);
  return r.data;
}

export async function reviewGitlabMr(input: { projectId: string; iid: number; post?: boolean; modelId?: string }): Promise<{
  report: string; posted: boolean; noteUrl: string; messageId: string; files: number; model: string;
}> {
  const res = await apiFetch('/api/gitlab/mr/review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '审查失败');
  return body.data;
}

export async function postGitlabMrStatus(input: { projectId: string; iid: number; state: string; name?: string; description?: string }): Promise<void> {
  const res = await apiFetch('/api/gitlab/mr/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || '回写测试结果失败');
  }
}

export async function fetchGitlabMessages(): Promise<GlMessage[]> {
  const r = await getJson<{ data: GlMessage[] }>('/api/gitlab/messages');
  return r.data;
}

export async function readGitlabMessages(input: { id?: string; all?: boolean }): Promise<{ unread: number }> {
  const res = await apiFetch('/api/gitlab/messages/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { unread: number } };
  return body.data ?? { unread: 0 };
}

export async function syncGitlab(): Promise<{ added: number; unread: number; errors: string[] }> {
  const res = await apiFetch('/api/gitlab/sync', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '同步失败');
  return body.data;
}

export async function linkTaskMr(taskId: string, url: string, title: string): Promise<void> {
  await apiFetch(`/api/tasks/${taskId}/mr`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, title }),
  });
}

/** 同步 MR 上的 AI 审查报告（force 跳过 60 秒节流） */
export async function syncGitlabReviews(force = false): Promise<{ skipped: boolean; created: number; updated: number; scanned: number; errors: string[] }> {
  const res = await apiFetch(`/api/gitlab/reviews/sync${force ? '?force=1' : ''}`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '同步审查报告失败');
  return body.data;
}

/** 把一条审查通知生成任务并挂到绑定会话 */
export async function createGitlabMessageTask(id: string, input: {
  title?: string;
  description?: string;
  priority?: 'high' | 'mid' | 'low';
  assigneeId?: string | null;
  conversationId?: string | null;
}): Promise<{ task: Task; conversationId: string | null; assigneeId: string | null }> {
  const res = await apiFetch(`/api/gitlab/messages/${encodeURIComponent(id)}/task`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '生成任务失败');
  return body.data;
}

/* ---------- 消息中心：统一消息列表 + 技术组件中心公告 ---------- */

export type MessageSource = 'gitlab' | 'center-notice';

export interface UnifiedMessage {
  id: string;
  source: MessageSource;
  kind: string;
  title: string;
  body: string;
  summary: string;
  author: string;
  url: string;
  projectId: string;
  projectName: string;
  mrIid: number | null;
  unread: boolean;
  createdAt: number;
  pinned: boolean;
  externalId?: string;
  result?: string;
  meta?: Record<string, unknown>;
}

export interface MessageCenterStatus {
  unread: number;
  bySource: { gitlab: number; 'center-notice': number };
  gitlab: { configured: boolean; baseUrl: string; unread: number };
  center: { url: string; lastSyncAt: number; lastError: string; syncing: boolean; unread: number };
}

export interface NoticeSyncResult {
  added: number;
  updated: number;
  removed: number;
  total: number;
  unread: number;
  errors: string[];
  at: number;
}

/** 智能体共享公告里携带的结构化智能体详情 */
export interface SharedAgentNoticeAgent {
  id?: string;
  name?: string;
  role?: string;
  color?: string;
  initial?: string;
  avatar?: string;
  description?: string;
  owner?: string;
  model?: string;
  group?: string;
  version?: string;
  skills?: string[];
  kbIds?: string[];
  tags?: string[];
  tools?: string[];
  systemPrompt?: string;
}

export interface SharedAgentNoticePayload {
  kind?: string;
  schemaVersion?: number;
  version?: string;
  event?: 'share' | 'version' | string;
  fromVersion?: string;
  actor?: string;
  note?: string;
  instanceId?: string;
  terminalName?: string;
  sharer?: string;
  agentId?: string;
  sharedAt?: number;
  agent?: SharedAgentNoticeAgent;
}

const SHARED_AGENT_BLOCK_RE = /<!--\s*sbot:shared-agent:start\s*-->([\s\S]*?)<!--\s*sbot:shared-agent:end\s*-->/;

/** 解析公告正文里的智能体共享结构化数据；普通公告返回 null */
export function parseSharedAgentNotice(body: string): SharedAgentNoticePayload | null {
  const m = String(body ?? '').match(SHARED_AGENT_BLOCK_RE);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[1].trim());
    if (!obj || typeof obj !== 'object') return null;
    if (!obj.agent || typeof obj.agent !== 'object') return null;
    return obj as SharedAgentNoticePayload;
  } catch {
    return null;
  }
}

/** 去掉结构化数据块，只保留可见公告正文 */
export function stripSharedAgentMarker(body: string): string {
  return String(body ?? '')
    .replace(/\n?<!--\s*sbot:shared-agent:start\s*-->[\s\S]*?<!--\s*sbot:shared-agent:end\s*-->\n?/g, '')
    .replace(/\n?<!--\s*sbot:shared-plugin:start\s*-->[\s\S]*?<!--\s*sbot:shared-plugin:end\s*-->\n?/g, '')
    .trim();
}

export interface SharedPluginNoticePayload {
  kind?: string;
  schemaVersion?: number;
  pluginId: string;
  name: string;
  version: string;
  author?: string;
  sharer?: string;
  terminalName?: string;
  event?: 'share' | 'update' | string;
  publishedAt?: number;
  sharedAt?: number;
  description?: string;
  tags?: string[];
  features?: string[];
  configGuide?: string;
  readme?: string;
}

const SHARED_PLUGIN_BLOCK_RE = /<!--\s*sbot:shared-plugin:start\s*-->([\s\S]*?)<!--\s*sbot:shared-plugin:end\s*-->/;

/** 解析公告正文里的插件发布结构化数据；普通公告返回 null */
export function parseSharedPluginNotice(body: string): SharedPluginNoticePayload | null {
  const m = String(body ?? '').match(SHARED_PLUGIN_BLOCK_RE);
  if (!m) return null;
  try {
    const obj = JSON.parse(m[1].trim());
    if (!obj || typeof obj !== 'object') return null;
    if (!obj.pluginId && !obj.name) return null;
    return {
      kind: obj.kind,
      schemaVersion: obj.schemaVersion,
      pluginId: String(obj.pluginId ?? obj.id ?? ''),
      name: String(obj.name ?? obj.pluginId ?? ''),
      version: String(obj.version ?? '1.0.0'),
      author: obj.author ? String(obj.author) : undefined,
      sharer: obj.sharer ? String(obj.sharer) : undefined,
      terminalName: obj.terminalName ? String(obj.terminalName) : undefined,
      event: obj.event ? String(obj.event) : undefined,
      publishedAt: Number.isFinite(Number(obj.publishedAt)) ? Number(obj.publishedAt) : undefined,
      sharedAt: Number.isFinite(Number(obj.sharedAt)) ? Number(obj.sharedAt) : undefined,
      description: obj.description ? String(obj.description) : undefined,
      tags: Array.isArray(obj.tags) ? obj.tags.map(String) : undefined,
      features: Array.isArray(obj.features) ? obj.features.map(String) : undefined,
      configGuide: obj.configGuide ? String(obj.configGuide) : undefined,
      readme: obj.readme ? String(obj.readme) : undefined,
    };
  } catch {
    return null;
  }
}

export async function fetchMessageCenter(source?: MessageSource): Promise<UnifiedMessage[]> {
  const q = source ? `?source=${encodeURIComponent(source)}` : '';
  const r = await getJson<{ data: UnifiedMessage[] }>(`/api/messages${q}`);
  return r.data;
}

export async function fetchMessageStatus(): Promise<MessageCenterStatus> {
  const r = await getJson<{ data: MessageCenterStatus }>('/api/messages/status');
  return r.data;
}

export async function readMessages(input: { id?: string; all?: boolean; source?: MessageSource }): Promise<{ unread: number }> {
  const res = await apiFetch('/api/messages/read', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { unread: number } };
  return body.data ?? { unread: 0 };
}

export async function syncNotices(): Promise<NoticeSyncResult> {
  const res = await apiFetch('/api/notices/sync', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: NoticeSyncResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '同步公告失败');
  return body.data;
}

export async function createNoticeTask(id: string, input: {
  mode?: 'interpret' | 'task';
  title?: string;
  description?: string;
  priority?: 'high' | 'mid' | 'low';
  assigneeId?: string | null;
  conversationId?: string | null;
}): Promise<{ task: Task; conversationId: string | null; assigneeId: string | null }> {
  const res = await apiFetch(`/api/notices/${encodeURIComponent(id)}/task`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '生成任务失败');
  return body.data;
}

/* ---------- 智能体结构化定义 ---------- */

export interface AgentManifestData {
  manifest: Record<string, unknown>;
  yaml: string;
  configHash?: string;
}

export interface AgentVersionInfo {
  id: string;
  agentId: string;
  version: string;
  manifest: Record<string, unknown>;
  configHash?: string;
  config?: Record<string, unknown>;
  parentVersionId?: string;
  status?: string;
  source?: string;
  note: string;
  author: string;
  createdAt: number;
  /** 该版本的 YAML 原文（用于查看/对比） */
  yaml?: string;
}

export interface AgentReleaseInfo {
  id: string;
  agentId: string;
  versionId: string;
  fromVersionId?: string;
  action: string;
  actor: string;
  reason: string;
  createdAt: number;
}

export async function fetchAgentManifest(id: string): Promise<{ manifest: Record<string, unknown>; yaml: string; configHash?: string; versions: AgentVersionInfo[]; releases: AgentReleaseInfo[] }> {
  const r = await getJson<{ data: { manifest: Record<string, unknown>; yaml: string; configHash?: string; versions: AgentVersionInfo[]; releases: AgentReleaseInfo[] } }>(`/api/agents/${id}/manifest`);
  return r.data;
}

export async function saveAgentManifest(id: string, yaml: string, note = ''): Promise<{ agent: Agent; yaml: string; version: AgentVersionInfo }> {
  const res = await apiFetch(`/api/agents/${id}/manifest`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ yaml, note }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '保存失败');
  return body.data;
}

export async function rollbackAgentVersion(id: string, versionId: string): Promise<Agent> {
  const res = await apiFetch(`/api/agents/${id}/versions/${versionId}/rollback`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: { agent: Agent }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '回滚失败');
  return body.data.agent;
}

export async function releaseAgentVersion(id: string, versionId: string, reason = ''): Promise<{ agent: Agent; version: AgentVersionInfo }> {
  const res = await apiFetch(`/api/agents/${id}/versions/${versionId}/release`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { agent: Agent; version: AgentVersionInfo }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '发布失败');
  return body.data;
}

export async function rejectAgentVersion(id: string, versionId: string): Promise<AgentVersionInfo> {
  const res = await apiFetch(`/api/agents/${id}/versions/${versionId}/reject`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: AgentVersionInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '拒绝候选版本失败');
  return body.data;
}

export async function importAgentManifest(yaml: string, overwrite = false): Promise<Agent> {
  const res = await apiFetch('/api/agents/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ yaml, overwrite }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: Agent; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '导入失败');
  return body.data;
}

/* ---------- 智能体效能诊断 / 反馈 / AI 优化 ---------- */

export interface AgentDiagnosisIssue {
  key: string;
  title: string;
  dimension: string;
  severity: 'high' | 'mid' | 'low';
  count: number;
  total: number;
  detail: string;
  evidence: string[];
  suggestions: string[];
}

export interface AgentDiagnosisReport {
  agentId: string;
  agentName: string;
  rangeDays: number;
  since: number;
  generatedAt: number;
  currentVersion: { id: string; version: string; configHash: string; createdAt: number } | null;
  totals: {
    messages: number;
    errorMessages: number;
    toolCalls: number;
    toolErrors: number;
    toolErrorRate: number | null;
    tokensIn: number;
    tokensOut: number;
    cost: number;
    tasksTotal: number;
    tasksDone: number;
    tasksCanceled: number;
    tasksOpen: number;
    tasksOverdue: number;
    taskCompletionRate: number | null;
    workflowSteps: number;
    workflowErrors: number;
    verdictPass: number;
    verdictChanges: number;
    verdictChangeRate: number | null;
    feedbackAdopt: number;
    feedbackReject: number;
    feedbackRework: number;
    adoptionRate: number | null;
    reworkRate: number | null;
  };
  issues: AgentDiagnosisIssue[];
  evidence: {
    failedTasks: Array<{ id: string; title: string; status: string; note: string; at: number }>;
    changeVerdicts: Array<{ stepId: string; runId: string; nodeId: string; snippet: string; at: number }>;
    negativeFeedback: Array<{ id: string; rating: string; note: string; source: string; taskId: string; at: number }>;
    toolErrorSamples: Array<{ messageId: string; toolName: string; detail: string; at: number }>;
  };
  recentFeedback: AgentFeedbackInfo[];
  versions: Array<{ id: string; version: string; status: string; note: string; createdAt: number }>;
}

export interface AgentFeedbackInfo {
  id: string;
  agentId: string;
  rating: 'adopt' | 'reject' | 'rework';
  note: string;
  source: string;
  conversationId: string;
  messageId: string;
  taskId: string;
  createdAt: number;
}

export async function fetchAgentDiagnosis(id: string, days = 30): Promise<AgentDiagnosisReport> {
  const r = await getJson<{ data: AgentDiagnosisReport }>(`/api/agents/${id}/diagnosis?days=${days}`);
  return r.data;
}

export interface AgentUsageUser {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  isLocal: boolean;
  messages: number;
  lastAt: number;
}

export interface AgentUsageTrendPoint {
  date: string;
  label: string;
  questions: number;
  replies: number;
  tasks: number;
}

export interface AgentUsageRecentItem {
  id: string;
  kind: 'conversation' | 'task';
  title: string;
  conversationId?: string;
  conversationType?: string;
  actorName?: string;
  summary?: string;
  status?: string;
  at: number;
}

export interface AgentUsageReport {
  agentId: string;
  rangeDays: number;
  since: number;
  generatedAt: number;
  users: {
    total: number;
    local: number;
    colleagues: number;
    list: AgentUsageUser[];
  };
  questions: number;
  replies: number;
  errorReplies: number;
  conversations: number;
  tasks: {
    total: number;
    done: number;
    canceled: number;
    open: number;
    overdue: number;
    completionRate: number | null;
  };
  lastUsedAt: number;
  trend: AgentUsageTrendPoint[];
  recent: AgentUsageRecentItem[];
}

export async function fetchAgentUsage(id: string, days = 30): Promise<AgentUsageReport> {
  const r = await getJson<{ data: AgentUsageReport }>(`/api/agents/${encodeURIComponent(id)}/usage?days=${encodeURIComponent(String(days))}`);
  return r.data;
}

export async function submitAgentFeedback(agentId: string, input: {
  rating: 'adopt' | 'reject' | 'rework';
  note?: string;
  source?: string;
  conversationId?: string;
  messageId?: string;
  taskId?: string;
}): Promise<AgentFeedbackInfo> {
  const res = await apiFetch(`/api/agents/${agentId}/feedback`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: AgentFeedbackInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '提交反馈失败');
  return body.data;
}

export interface OptimizationChange {
  component?: string;
  operation?: string;
  target?: string;
  before?: string;
  after?: string;
  reason?: string;
  evidenceRef?: string;
}

export interface OptimizationProposalInfo {
  id: string;
  taskId: string;
  agentId: string;
  candidateVersionId: string;
  summary: string;
  diagnosis: {
    problem?: string;
    evidence?: string[];
    rootCauses?: string[];
  };
  changes: OptimizationChange[];
  reasoning: string;
  expectedEffect: Record<string, unknown>;
  riskAssessment: { risks?: string[] };
  testCases: string[];
  status: 'pending' | 'applied' | 'ignored' | string;
  createdAt: number;
  candidateVersion?: string;
  candidateYaml?: string;
}

export interface OptimizationTaskInfo {
  id: string;
  agentId: string;
  baseVersionId: string;
  diagnosis: Record<string, unknown>;
  objective: Record<string, unknown>;
  status: 'running' | 'done' | 'error' | string;
  error: string;
  createdAt: number;
  finishedAt: number | null;
}

export async function startAgentOptimization(agentId: string, input: { days?: number; goal?: string; focus?: string[] } = {}): Promise<OptimizationTaskInfo> {
  const res = await apiFetch(`/api/agents/${agentId}/optimizations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: OptimizationTaskInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '发起优化失败');
  return body.data;
}

export async function fetchAgentOptimizations(agentId: string): Promise<{ tasks: OptimizationTaskInfo[]; proposals: OptimizationProposalInfo[] }> {
  const r = await getJson<{ data: { tasks: OptimizationTaskInfo[]; proposals: OptimizationProposalInfo[] } }>(`/api/agents/${agentId}/optimizations`);
  return r.data;
}

export async function fetchOptimizationTask(taskId: string): Promise<{ task: OptimizationTaskInfo; proposals: OptimizationProposalInfo[] }> {
  const r = await getJson<{ data: { task: OptimizationTaskInfo; proposals: OptimizationProposalInfo[] } }>(`/api/optimizations/${taskId}`);
  return r.data;
}

export async function applyOptimizationProposal(pid: string, reason = ''): Promise<{ proposal: OptimizationProposalInfo; agent: Agent; version: AgentVersionInfo }> {
  const res = await apiFetch(`/api/optimizations/proposals/${pid}/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { proposal: OptimizationProposalInfo; agent: Agent; version: AgentVersionInfo }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '应用优化方案失败');
  return body.data;
}

export async function ignoreOptimizationProposal(pid: string): Promise<OptimizationProposalInfo> {
  const res = await apiFetch(`/api/optimizations/proposals/${pid}/ignore`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: OptimizationProposalInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '忽略方案失败');
  return body.data;
}

/* ---------- 技能结构化定义 ---------- */

export interface SkillVersionInfo {
  id: string;
  skillId: string;
  version: string;
  manifest: Record<string, unknown>;
  note: string;
  author: string;
  createdAt: number;
  yaml?: string;
}

export async function fetchSkillManifest(id: string): Promise<{ manifest: Record<string, unknown>; yaml: string; versions: SkillVersionInfo[]; legacy?: boolean }> {
  const r = await getJson<{ data: { manifest: Record<string, unknown>; yaml: string; versions: SkillVersionInfo[]; legacy?: boolean } }>(`/api/skills/${encodeURIComponent(id)}/manifest`);
  return r.data;
}

export async function saveSkillManifest(id: string, yaml: string, note = ''): Promise<{ yaml: string; version: SkillVersionInfo }> {
  const res = await apiFetch(`/api/skills/${encodeURIComponent(id)}/manifest`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ yaml, note }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: any; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '保存失败');
  return body.data;
}

export async function rollbackSkillVersion(id: string, versionId: string): Promise<void> {
  const res = await apiFetch(`/api/skills/${encodeURIComponent(id)}/versions/${versionId}/rollback`, { method: 'POST' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || '回滚失败');
  }
}

export async function importSkillManifest(yaml: string, overwrite = false): Promise<{ id: string }> {
  const res = await apiFetch('/api/skills/import-manifest', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ yaml, overwrite }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { id: string }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '导入失败');
  return body.data;
}

export async function fetchModelIds(baseUrl: string, apiKey: string): Promise<string[]> {
  const res = await apiFetch('/api/models/fetch-list', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseUrl, apiKey }),
  });
  const body = (await res.json()) as { data?: string[]; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? '获取模型列表失败');
  return body.data;
}

/* ---------- 任务 ---------- */

export async function fetchTasks(): Promise<Task[]> {
  const r = await getJson<{ data: Task[] }>('/api/tasks');
  return r.data;
}

export async function createTask(input: {
  title: string;
  description?: string;
  conversationId?: string | null;
  creatorName?: string;
  priority?: 'high' | 'mid' | 'low';
  assigneeId?: string | null;
  dueDate?: number | null;
  projectId?: string | null;
  projectTitle?: string;
  centerTaskId?: string | null;
  centerTaskUrl?: string;
  source?: Task['source'];
  pinned?: boolean;
  snoozedUntil?: number | null;
  archivedAt?: number | null;
  parentTaskId?: string | null;
  checklist?: Task['checklist'];
  /** 关联服务器：服务端会自动把任务指派给该服务器的关联智能体 */
  serverId?: string;
}): Promise<Task> {
  const res = await apiFetch('/api/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error('创建任务失败');
  const r = (await res.json()) as { data: Task };
  return r.data;
}

export interface TaskChainStep {
  index: number;
  title: string;
  description: string;
  priority: 'high' | 'mid' | 'low';
  agentId: string | null;
  agentName: string;
  taskId: string;
  task: Task;
}

export interface TaskChainPlan {
  kind: 'chain';
  id: string;
  title: string;
  summary: string;
  fallback: boolean;
  prompt: string;
  steps: TaskChainStep[];
}

export interface CompanionChatResult {
  kind: 'chat';
  id: string;
  prompt: string;
  reply: string;
  suggestions?: string[];
}

export interface HomeActionField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'textarea' | 'select';
  placeholder?: string;
  hint?: string;
  required?: boolean;
  value?: string;
  hasValue?: boolean;
  options?: Array<{ value: string; label: string; hint?: string }>;
}

export interface HomeActionView {
  kind: 'workbench';
  id: string;
  actionId: 'theme.configure' | 'ragflow.configure' | 'server.connect' | 'mattermost.configure' | 'mattermost.send' | 'model.configure' | 'seafile.configure' | 'gitlab.configure' | 'jmeter.configure' | 'browser.configure' | 'office.configure';
  title: string;
  reply: string;
  submitLabel?: string;
  status: 'collecting' | 'error' | 'select_kb' | 'completed';
  fields: HomeActionField[];
  values?: Record<string, string>;
  error?: string;
  result?: Record<string, any> | null;
  datasets?: Array<{ id: string; name: string; description?: string; documentCount?: number; enabled?: boolean }>;
  selectedKbIds?: string[];
}

export type HomePromptResult = TaskChainPlan | CompanionChatResult | HomeActionView;

export async function replyHomeAction(id: string, input: { text?: string; values?: Record<string, string> }): Promise<HomeActionView> {
  const res = await apiFetch(`/api/home/actions/${encodeURIComponent(id)}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HomeActionView; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `配置回复失败（${res.status}）`);
  return body.data;
}

export async function executeHomeAction(id: string, input: { values?: Record<string, string> }): Promise<HomeActionView> {
  const res = await apiFetch(`/api/home/actions/${encodeURIComponent(id)}/execute`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HomeActionView; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `执行配置失败（${res.status}）`);
  return body.data;
}

export async function selectHomeActionKb(id: string, ids: string[]): Promise<HomeActionView> {
  const res = await apiFetch(`/api/home/actions/${encodeURIComponent(id)}/kb`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HomeActionView; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `保存知识库选择失败（${res.status}）`);
  return body.data;
}

export async function cancelHomeAction(id: string): Promise<void> {
  await apiFetch(`/api/home/actions/${encodeURIComponent(id)}/cancel`, { method: 'POST' }).catch(() => undefined);
}

export interface HomePromptHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

/** 首页一句话：AI 先判断是闲聊陪伴（直接回复）还是任务需求（拆解成任务链并创建任务） */
export async function createTaskChain(input: {
  prompt: string;
  creatorName?: string;
  /** 首页当前会话的上文（陪伴对话历史），让 AI 连续理解追问与指代 */
  history?: HomePromptHistoryItem[];
  /** 首页随消息上传的文件（fileId / 本地路径 / 文本内容） */
  parts?: unknown[];
}): Promise<HomePromptResult> {
  const res = await apiFetch('/api/task-chains', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HomePromptResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `生成任务链失败（${res.status}）`);
  return body.data;
}

/** 首页任务链服务端持久化：列出最近的任务链（刷新/重启/切换客户端后可恢复） */
export async function fetchTaskChains(): Promise<Array<Record<string, any>>> {
  const body = await getJson<{ data: Array<Record<string, any>> }>('/api/task-chains');
  return Array.isArray(body.data) ? body.data : [];
}

export async function saveTaskChain(chain: Record<string, any>): Promise<void> {
  const id = String(chain?.id ?? '').trim();
  if (!id) return;
  const res = await apiFetch(`/api/task-chains/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(chain),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `保存任务链失败（${res.status}）`);
  }
}

export async function deleteTaskChain(id: string): Promise<void> {
  if (!id) return;
  await apiFetch(`/api/task-chains/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined);
}

/* ---------- 首页 AI 问候 ---------- */

export interface HomeGreetingFestival {
  name: string;
  daysUntil: number;
  dateText: string;
  restDays?: number;
  statutory?: boolean;
}

export interface HomeGreetingResult {
  greet: string;
  sub: string;
  source: 'ai' | 'fallback';
  moment: {
    dateText: string;
    weekday: string;
    period: string;
    periodLabel: string;
    festivals: HomeGreetingFestival[];
  };
}

export interface HomeGreetingStats {
  activeCount: number;
  highCount: number;
  projectCount: number;
  alertsCount: number;
  topTaskTitle: string;
  topProjectTitle: string;
}

export async function fetchHomeGreeting(input: {
  name: string;
  now: number;
  stats: HomeGreetingStats;
  /** 跳过缓存，让 AI 现场生成一条新的关心内容 */
  fresh?: boolean;
  /** 上一句内容，让 AI 换一个角度写，避免重复 */
  previous?: string;
}): Promise<HomeGreetingResult> {
  const res = await apiFetch('/api/home-greeting', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: HomeGreetingResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `生成首页问候失败（${res.status}）`);
  return body.data;
}

/* ---------- 任务建议 & 技术组件中心 ---------- */

export interface TaskSuggestion {
  title: string;
  description: string;
  priority: 'high' | 'mid' | 'low';
  project: string;
  dueDate?: string;
}

export async function fetchTaskSuggestion(conversationId: string): Promise<TaskSuggestion | null> {
  const r = await getJson<{ data?: { suggestion?: TaskSuggestion | null } }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/task-suggestion`,
  );
  return r.data?.suggestion ?? null;
}

export interface CenterProject {
  id: string;
  title: string;
  describe: string;
}

export async function fetchCenterProjects(q = ''): Promise<CenterProject[]> {
  const res = await apiFetch(`/api/center/projects${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  const body = (await res.json().catch(() => ({}))) as { data?: CenterProject[]; error?: string };
  if (!res.ok) throw new Error(body.error || `读取技术组件中心项目失败（${res.status}）`);
  return body.data ?? [];
}

export interface RegisterCenterTaskResult {
  projectId: string;
  projectTitle: string;
  taskId: string;
  createdProject: boolean;
}

export async function registerCenterTask(input: {
  projectId?: string | null;
  projectTitle?: string;
  taskName: string;
  describe?: string;
  priority?: 'high' | 'mid' | 'low';
  dueDate?: number | null;
}): Promise<RegisterCenterTaskResult> {
  const res = await apiFetch('/api/center/tasks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: RegisterCenterTaskResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `登记技术组件中心失败（${res.status}）`);
  return body.data;
}

export interface CenterProjectTask {
  id: string;
  taskName: string;
  describe: string;
  businessId: string;
  projectTitle: string;
  status: string;
  level: string;
  dutyUserId: string;
  userId: string;
  startTime: number | null;
  deadLine: number | null;
  createTime: number | null;
  finishTime: number | null;
  completeUser: string;
  testUser: string;
}

export async function fetchCenterMyTasks(): Promise<CenterProjectTask[]> {
  const res = await apiFetch('/api/center/tasks/mine');
  const body = (await res.json().catch(() => ({}))) as { data?: CenterProjectTask[]; error?: string };
  if (!res.ok) throw new Error(body.error || `读取技术组件中心任务失败（${res.status}）`);
  return body.data ?? [];
}

/** 读取单个技术组件中心任务详情 */
export async function fetchCenterTaskDetail(id: string): Promise<CenterProjectTask> {
  const res = await apiFetch(`/api/center/tasks/${encodeURIComponent(id)}`);
  const body = (await res.json().catch(() => ({}))) as { data?: CenterProjectTask; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `读取中心任务详情失败（${res.status}）`);
  return body.data;
}

export interface CenterStatusData {
  centerUrl: string;
  mattermostLoggedIn: boolean;
  loggedIn: boolean;
  user?: { id: string; account: string; realName: string; roleName: string };
  error?: string;
}

export async function fetchCenterStatus(): Promise<CenterStatusData> {
  const r = await getJson<{ data: CenterStatusData }>('/api/center/status');
  return r.data;
}

export interface CenterWorkReport {
  id: string;
  createTime: number;
  userId: string;
  userName: string;
  type: string;
  businessId: string;
  workContent: string;
  nextWorkContent: string;
  issue: string;
  monthSummary: string;
  nextMonthPlan: string;
  summary: string;
  nextPlan: string;
  yearSummary: string;
  yearPlan: string;
  nextYearPlan: string;
}

export async function fetchWorkReports(input: {
  dimension: 'personal' | 'project';
  projectId?: string;
  startTime?: number;
  endTime?: number;
}): Promise<CenterWorkReport[]> {
  const params = new URLSearchParams({ dimension: input.dimension });
  if (input.projectId) params.set('projectId', input.projectId);
  if (input.startTime) params.set('start', String(input.startTime));
  if (input.endTime) params.set('end', String(input.endTime));
  const res = await apiFetch(`/api/work/reports?${params.toString()}`);
  const body = (await res.json().catch(() => ({}))) as { data?: CenterWorkReport[]; error?: string };
  if (!res.ok) throw new Error(body.error || `读取工作内容失败（${res.status}）`);
  return body.data ?? [];
}

/** 根据本地任务自动生成的工作内容（日报 / 周报 / 月报 / 年报素材） */
export interface AutoWorkReport {
  id: string;
  type: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
  bucketKey: string;
  label: string;
  createTime: number;
  workContent: string;
  nextWorkContent: string;
  issue: string;
  taskCount: number;
  completedCount: number;
  openCount: number;
  canceledCount: number;
  /** 是否由 AI 总结生成 */
  ai?: boolean;
}

export interface AutoWorkReports {
  day: AutoWorkReport[];
  week: AutoWorkReport[];
  month: AutoWorkReport[];
  year: AutoWorkReport[];
  counts?: Partial<Record<'DAY' | 'WEEK' | 'MONTH' | 'YEAR', number>>;
  ai?: boolean;
  aiModel?: string;
  aiError?: string;
}

export async function fetchAutoWorkReports(input: {
  dimension: 'personal' | 'project';
  projectId?: string;
  projectTitle?: string;
  start: number;
  end: number;
  period: 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
}): Promise<AutoWorkReports> {
  const params = new URLSearchParams({ dimension: input.dimension });
  if (input.projectId) params.set('projectId', input.projectId);
  if (input.projectTitle) params.set('projectTitle', input.projectTitle);
  params.set('start', String(input.start));
  params.set('end', String(input.end));
  params.set('period', input.period);
  const res = await apiFetch(`/api/work/reports/auto?${params.toString()}`);
  const body = (await res.json().catch(() => ({}))) as { data?: AutoWorkReports; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `生成工作内容失败（${res.status}）`);
  return body.data;
}

export async function updateTask(
  id: string,
  patch: {
    title?: string;
    description?: string;
    conversationId?: string | null;
    priority?: string;
    status?: Task['status'];
    assigneeId?: string | null;
    dueDate?: number | null;
    projectId?: string | null;
    projectTitle?: string;
    centerTaskId?: string | null;
    centerTaskUrl?: string;
    source?: Task['source'];
    pinned?: boolean;
    snoozedUntil?: number | null;
    archivedAt?: number | null;
    parentTaskId?: string | null;
    checklist?: Task['checklist'];
    workspaceMode?: 'shared' | 'worktree';
    repoDir?: string;
    worktreePath?: string;
    baseBranch?: string;
    branchName?: string;
    baseCommit?: string;
  },
): Promise<Task> {
  const res = await apiFetch(`/api/tasks/${id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('更新任务失败');
  const r = (await res.json()) as { data: Task };
  return r.data;
}

export async function deleteTask(id: string): Promise<void> {
  const res = await apiFetch(`/api/tasks/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('删除任务失败');
}

/* ---------- 任务独立工作区 / Git / MR / Rewind ---------- */

async function taskJson<T>(res: Response, fallback: string): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as { data?: T; error?: string; code?: string };
  if (!res.ok || body.data === undefined) {
    const err = new Error(body.error || `${fallback}（${res.status}）`) as Error & { code?: string };
    err.code = body.code;
    throw err;
  }
  return body.data;
}

export async function createTaskWorktree(taskId: string, input: { repoDir?: string; baseBranch?: string; branchName?: string } = {}): Promise<Task> {
  const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/worktree`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return taskJson<Task>(res, '创建独立工作区失败');
}

export async function removeTaskWorktree(taskId: string, force = false): Promise<Task> {
  const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/worktree/remove`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ force }),
  });
  return taskJson<Task>(res, '移除独立工作区失败');
}

export async function fetchTaskGitStatus(taskId: string): Promise<GitStatus> {
  const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/git/status`);
  return taskJson<GitStatus>(res, '读取任务 Git 状态失败');
}

export async function fetchTaskGitDiff(taskId: string, file: string, scope: 'unstaged' | 'cached' = 'unstaged'): Promise<GitFileDiff> {
  const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/git/diff?file=${encodeURIComponent(file)}&scope=${scope}`);
  return taskJson<GitFileDiff>(res, '读取文件差异失败');
}

export async function suggestTaskCommitMessage(taskId: string): Promise<string> {
  const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/git/suggest-message`, { method: 'POST' });
  const data = await taskJson<{ message: string }>(res, '生成提交信息失败');
  return data.message;
}

export function commitTaskGit(taskId: string, message: string, files?: string[]): Promise<GitActionResult> {
  return apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/git/commit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message, files }),
  }).then((res) => taskJson<GitActionResult>(res, '提交失败'));
}

export function pushTaskGit(taskId: string): Promise<GitActionResult> {
  return apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/git/push`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setUpstream: true }),
  }).then((res) => taskJson<GitActionResult>(res, '推送失败'));
}

export async function createTaskGitMr(taskId: string, input: { projectId?: string; targetBranch?: string; title?: string; description?: string } = {}): Promise<{ mr: GitlabCreatedMr; task: Task }> {
  const res = await apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/git/mr`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return taskJson<{ mr: GitlabCreatedMr; task: Task }>(res, '创建 MR 失败');
}

export function rewindTaskCode(taskId: string): Promise<GitActionResult> {
  return apiFetch(`/api/tasks/${encodeURIComponent(taskId)}/rewind-code`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  }).then((res) => taskJson<GitActionResult>(res, '代码回退失败'));
}

export async function rewindConversation(conversationId: string, messageId: string): Promise<{ deleted: number; kept: number; messages: Message[] }> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/rewind`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messageId }),
  });
  return taskJson<{ deleted: number; kept: number; messages: Message[] }>(res, '对话回退失败');
}

/** 实验室：让服务端按这个智能体最近的记忆生成梦境（去噪 / 去重 / 摘要 → 3 句梦） */
export async function fetchLabDream(name: string, role: string): Promise<string[]> {
  const res = await apiFetch('/api/lab/dream', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, role }),
  });
  if (!res.ok) return [];
  const r = (await res.json()) as { data?: { lines?: string[] } };
  return Array.isArray(r.data?.lines) ? (r.data!.lines as string[]) : [];
}

/* ---------- 交接 ---------- */

export async function exportConversation(id: string): Promise<HandoffPackage> {
  const r = await getJson<{ data: HandoffPackage }>(`/api/conversations/${id}/export`);
  return r.data;
}

export async function importConversation(
  id: string,
  pkg: unknown,
): Promise<{ importedMessages: number; importedTasks: number }> {
  const res = await apiFetch(`/api/conversations/${id}/import`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(pkg),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { importedMessages: number; importedTasks: number }; error?: string };
  if (!res.ok) throw new Error(body.error ?? '导入失败');
  return body.data ?? { importedMessages: 0, importedTasks: 0 };
}

/* ---------- opencode ---------- */

export async function replyPermission(requestID: string, decision: 'once' | 'always' | 'reject'): Promise<void> {
  const res = await apiFetch(`/api/permissions/${requestID}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ decision }),
  });
  if (!res.ok) throw new Error('审批回复失败');
}

export interface FormField {
  key: string;
  title?: string;
  description?: string;
  type: string;
  options?: Array<{ value: string; label: string; description?: string }>;
  default?: string | number | boolean;
  placeholder?: string;
}

/** 回答 opencode 弹出的提问表单 */
export async function replyForm(formID: string, answer: Record<string, unknown>): Promise<void> {
  const res = await apiFetch(`/api/forms/${formID}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ answer }),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(body.error || '表单回复失败');
}

/* ---------- 待处理的提问 / 审批（重连后补拉） ---------- */

export interface PendingInteraction {
  forms: Array<{ formID: string; conversationId: string; agentId: string; messageId?: string; title: string; fields: FormField[] }>;
  permissions: Array<{ requestID: string; conversationId: string; agentId: string; messageId?: string; action: string; resources: string[] }>;
}

export async function fetchPendingInteractions(): Promise<PendingInteraction> {
  const r = await getJson<{ data: PendingInteraction }>('/api/pending/interactions');
  return r.data;
}

/** 预览文件内容 */
export async function previewFile(path: string): Promise<{ name: string; path: string; size: number; content?: string; truncated?: boolean; binary?: boolean }> {
  const r = await getJson<{ data: { name: string; path: string; size: number; content?: string; truncated?: boolean; binary?: boolean } }>(
    `/api/files/preview?path=${encodeURIComponent(path)}`,
  );
  return r.data;
}

/** 在文件管理器里打开文件所在目录 */
export async function revealFile(path: string): Promise<void> {
  const res = await apiFetch('/api/files/reveal', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!res.ok) throw new Error('打开目录失败');
}

export interface OpencodeStatusData {
  available: boolean;
  running: boolean;
  bin?: string;
  version?: string;
  url?: string;
  error?: string;
  /** 扫到了引擎但版本太低时的实际版本号 */
  tooLowVersion?: string;
  /** 需要的最低版本 */
  minVersion?: string;
  /** 系统版本过低（缺少 ConPTY） */
  incompatibleOs?: string;
  /** 最近一次探测失败原因 */
  probeError?: string;
  dataDir?: string;
  sidecarDir?: string;
  configFile?: string;
}

export async function fetchOpencodeStatus(): Promise<OpencodeStatusData> {
  const r = await getJson<{ data: OpencodeStatusData }>('/api/opencode/status');
  return r.data;
}

export interface OpencodeCandidate {
  bin: string;
  version: string;
  /** 版本低于最低要求 */
  tooLow?: boolean;
}

/** 扫描 opencode 安装位置；save=true 时把 path 保存为手动指定的可执行文件/安装目录 */
export async function detectOpencode(path?: string, save = false): Promise<{
  ok: boolean;
  bin?: string;
  error?: string;
  status: OpencodeStatusData;
  candidates: OpencodeCandidate[];
}> {
  const res = await apiFetch('/api/opencode/detect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path, save }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { ok?: boolean; bin?: string; error?: string; status?: OpencodeStatusData; candidates?: OpencodeCandidate[] };
    error?: string;
  };
  const d = body.data;
  if (!d) throw new Error(body.error ?? `检测失败（${res.status}）`);
  return {
    ok: d.ok !== false,
    bin: d.bin,
    error: d.error,
    status: d.status ?? (await fetchOpencodeStatus()),
    candidates: d.candidates ?? [],
  };
}

export async function openOpencodeDataDir(): Promise<{ ok: boolean; path: string; error?: string }> {
  const res = await apiFetch('/api/opencode/open-data', { method: 'POST' });
  return (await res.json().catch(() => ({ ok: false, path: '', error: '打开失败' }))) as {
    ok: boolean;
    path: string;
    error?: string;
  };
}

export interface OpencodeSkill {
  id: string;
  name: string;
  description?: string;
  autoinvoke?: boolean;
  path: string;
  content: string;
}

export async function importSkillFile(input: { id?: string; content: string; overwrite?: boolean }): Promise<{ id: string; path: string; duplicate?: boolean }> {
  const res = await apiFetch('/api/skills/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { id: string; path: string; duplicate?: boolean }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '导入失败');
  return body.data;
}

export async function fetchOpencodeSkills(): Promise<OpencodeSkill[]> {
  const res = await apiFetch('/api/skills');
  const body = (await res.json().catch(() => ({}))) as { data?: OpencodeSkill[]; error?: string };
  if (!res.ok) throw new Error(body.error ?? `读取技能失败（${res.status}）`);
  return body.data ?? [];
}

export interface SkillDraft {
  id: string;
  name: string;
  description: string;
  content: string;
  scope: 'global' | 'project';
}

export interface SkillCoachReply {
  reply: string;
  verification: {
    ok: boolean;
    host: string;
    port: number;
    ms: number;
    error?: string;
  } | null;
}

export async function coachSkill(messages: { role: 'user' | 'assistant'; content: string }[]): Promise<SkillCoachReply> {
  const res = await apiFetch('/api/skills/coach', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: SkillCoachReply; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? `技能教练不可用（${res.status}）`);
  return body.data;
}

export async function verifySkillEndpoint(input: { host?: string; port?: number; address?: string }): Promise<{
  ok: boolean;
  host: string;
  port: number;
  ms: number;
  error?: string;
}> {
  const res = await apiFetch('/api/skills/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json().catch(() => ({ ok: false, host: input.host ?? '', port: input.port ?? 0, ms: 0, error: '返回解析失败' }))) as {
    ok: boolean;
    host: string;
    port: number;
    ms: number;
    error?: string;
  };
}

export async function createSkill(input: SkillDraft & { overwrite?: boolean }): Promise<{ id: string; path: string; scope: 'global' | 'project' }> {
  const res = await apiFetch('/api/skills', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { id: string; path: string; scope: 'global' | 'project' }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? '保存技能失败');
  return body.data;
}

export async function syncModelsToOpencode(): Promise<{ count: number; path: string }> {
  const res = await apiFetch('/api/models/sync', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; count?: number; path?: string; error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? '同步失败');
  return { count: body.count ?? 0, path: body.path ?? '' };
}

export interface ModelSchedulerActiveTask {
  id: string;
  modelId: string;
  modelName: string;
  kind: string;
  label: string;
  conversationId: string;
  agentId: string;
  queuedAt: number;
  startedAt: number;
  waitMs: number;
}

export interface ModelSchedulerWaitingTask {
  id: string;
  modelId: string;
  modelName: string;
  kind: string;
  label: string;
  queuedAt: number;
  waitedMs: number;
}

export interface ModelRouteRecord {
  at: number;
  kind: 'pick' | 'fallback';
  agentId: string;
  agentName: string;
  conversationId: string;
  modelId: string;
  modelName: string;
  reason: string;
  candidates: string[];
}

export interface ModelCoolingInfo {
  modelId: string;
  modelName: string;
  until: number;
  remainingMs: number;
}

export interface ModelServiceStatus {
  limits: { maxConcurrency: number; perModelConcurrency: number };
  running: number;
  queued: number;
  completed: number;
  timedOut: number;
  active: ModelSchedulerActiveTask[];
  waiting: ModelSchedulerWaitingTask[];
  byModel: Array<{ modelId: string; modelName: string; running: number; queued: number; limit: number }>;
  cooling: ModelCoolingInfo[];
  routes: ModelRouteRecord[];
  lastRoute: ModelRouteRecord | null;
  generatedAt: number;
}

export async function fetchModelServiceStatus(): Promise<ModelServiceStatus> {
  const r = await getJson<{ data: ModelServiceStatus }>('/api/models/status');
  return r.data;
}

/* ---------- 效能中心 ---------- */

export type EfficiencyScores = Record<'understanding' | 'coding' | 'context' | 'exception' | 'testing' | 'tools', number>;

export interface EfficiencyProcessStep {
  name: string;
  time: string;
  dur: string;
  status: string;
  detail: string;
  tool?: string[];
}

export interface EfficiencyAgentSummary {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  avatar?: string;
  owner: string;
  desc: string;
  tasks: number;
  avgDurationMs: number;
  avgDurationText: string;
  savedHours: number;
  scores: EfficiencyScores;
  composite: number;
  status: string;
  statusKey: 'excellent' | 'good' | 'optimize';
  analyzed: boolean;
  analyzer: string;
  suggestionCount: number;
  appliedCount: number;
}

export interface EfficiencySuggestion {
  id: string;
  dimension: string;
  title: string;
  detail: string;
  delta: Record<string, number>;
  applied?: boolean;
}

export interface EfficiencyAgentDetail extends EfficiencyAgentSummary {
  range: { key: string; from: number; to: number; label: string };
  version?: string;
  process: { title: string; type: string; total: string; id: string; steps: EfficiencyProcessStep[] };
  suggestions: EfficiencySuggestion[];
  analyzedAt: number;
  /** 采纳优化时是否真的生成了新版本（内容未变化时为 false） */
  versionPublished?: boolean;
  versionId?: string;
}

export interface EfficiencyOverview {
  generatedAt: number;
  range: { key: string; from: number; to: number; label: string };
  kpis: {
    agents: { value: number; active: number; shared: number };
    skills: { value: number; enabled: number; shared: number };
    knowledgeBases: { value: number; docs: number; boundAgents: number };
    tasks: { value: number; completed: number; doing: number; todo: number; completionRate: number; avgDurationMs: number; avgDurationText: string };
  };
  pie: Array<{ label: string; count: number }>;
  ranking: EfficiencyAgentSummary[];
  insight: { savedTotalHours: number; needOptimize: number; worstAgentId: string | null; worstAgentName: string };
}

export async function fetchEfficiencyOverview(range = '30d'): Promise<EfficiencyOverview> {
  const r = await getJson<{ data: EfficiencyOverview }>(`/api/efficiency/overview?range=${encodeURIComponent(range)}`);
  return r.data;
}

export async function fetchEfficiencyAgent(id: string, range = '30d'): Promise<EfficiencyAgentDetail> {
  const r = await getJson<{ data: EfficiencyAgentDetail }>(`/api/efficiency/agents/${encodeURIComponent(id)}?range=${encodeURIComponent(range)}`);
  return r.data;
}

export async function analyzeEfficiencyAgent(id: string, range = '30d'): Promise<EfficiencyAgentDetail> {
  const res = await apiFetch(`/api/efficiency/agents/${encodeURIComponent(id)}/analyze?range=${encodeURIComponent(range)}`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: EfficiencyAgentDetail; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || 'AI 检测失败');
  return body.data;
}

export async function applyEfficiencySuggestion(id: string, suggestionId: string, range = '30d'): Promise<EfficiencyAgentDetail> {
  const res = await apiFetch(`/api/efficiency/agents/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ suggestionId, range }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: EfficiencyAgentDetail; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '应用优化失败');
  return body.data;
}

export async function applyAllEfficiencySuggestions(id: string, range = '30d'): Promise<EfficiencyAgentDetail> {
  const res = await apiFetch(`/api/efficiency/agents/${encodeURIComponent(id)}/apply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ all: true, range }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: EfficiencyAgentDetail; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '应用优化失败');
  return body.data;
}

export async function fetchHumans(): Promise<HumanInfo[]> {
  const r = await getJson<{ data: HumanInfo[] }>('/api/humans');
  return r.data;
}

export async function inviteLanPeer(
  conversationId: string,
  peer: { id: string; name: string; host: string; port: number },
): Promise<{ groupId: string; summary: string }> {
  const res = await apiFetch('/api/p2p/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId, peer }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; groupId?: string; summary?: string; error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? `邀请失败（${res.status}）`);
  return { groupId: body.groupId ?? '', summary: body.summary ?? '' };
}

export async function acceptP2PInvite(
  inviteId: string,
  profile: { name: string; role: string; color: string; initial: string; includeAgents?: boolean },
): Promise<Conversation> {
  const res = await apiFetch(`/api/p2p/invites/${encodeURIComponent(inviteId)}/accept`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: Conversation; ok?: boolean; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? `接受邀请失败（${res.status}）`);
  return body.data;
}

export async function declineP2PInvite(inviteId: string): Promise<void> {
  await apiFetch(`/api/p2p/invites/${encodeURIComponent(inviteId)}/decline`, { method: 'POST' });
}

/** 登录后每 30 秒打一次心跳，其他客户端就能看到你在线 */
export async function heartbeatPresence(): Promise<void> {
  await apiFetch('/api/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
}

/** 手动切换在线状态（离线后别人看不到我在线） */
export async function setPresenceOffline(offline: boolean): Promise<{ offline: boolean; online: boolean }> {
  const res = await apiFetch('/api/presence/status', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ offline }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { offline: boolean; online: boolean }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '切换状态失败');
  return body.data;
}

export interface LanPeer {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  host: string;
  port: number;
  lastSeen: number;
}

/** 内网发现：返回局域网里其他 S-BOT 客户端 */
export async function fetchLanPeers(): Promise<LanPeer[]> {
  const r = await getJson<{ data: LanPeer[] }>('/api/lan/peers');
  return r.data;
}

export interface LanSelf {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  port: number;
  addrs: string[];
}

/** 本机身份与局域网地址（用于展示「本机地址」给同事手动互通） */
export async function fetchLanSelf(): Promise<LanSelf> {
  const r = await getJson<{ data: LanPeer[]; self: LanSelf }>('/api/lan/peers');
  return r.self;
}

/** 手动添加内网同事（广播/组播被屏蔽时输入对方 IP 即可，端口默认 17070） */
export async function addLanPeer(host: string, port = 17070): Promise<LanPeer> {
  const res = await apiFetch('/api/lan/peers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ host, port }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: LanPeer; error?: string };
  if (!res.ok) throw new Error(body.error ?? `添加失败 ${res.status}`);
  if (!body.data) throw new Error('添加失败');
  return body.data;
}

/** 把自己的名字/角色广播到局域网 */
export async function setLanIdentity(input: { name?: string; role?: string; color?: string; initial?: string }): Promise<void> {
  await apiFetch('/api/lan/identity', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
}

/** 打开和远端真人的 P2P 单聊（局域网直连） */
export async function openLanDm(peer: {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  host: string;
  port: number;
}): Promise<Conversation> {
  const res = await apiFetch('/api/p2p/dm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ peer }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? '打开单聊失败');
  }
  const r = (await res.json()) as { data: Conversation };
  return r.data;
}

/** 使用手册内容 */
export async function fetchManual(): Promise<{ title: string; content: string }> {
  const r = await getJson<{ data: { title: string; content: string } }>('/api/manual');
  return r.data;
}

export interface Colleague {
  source: 'local' | 'mattermost';
  id: string;
  name: string;
  role: string;
  online: boolean;
  status: string;
  simulated?: boolean;
  username?: string | null;
  color?: string | null;
  initial?: string;
}

export interface MattermostMeta {
  configured: boolean;
  ok: boolean;
  mock?: boolean;
  url?: string;
  bot?: { id: string; username: string; name: string };
  via?: 'sso' | 'bot' | 'mock';
  error?: string;
}

/** 服务端找同事：S-BOT 本地真人 + Mattermost 用户 */
export async function fetchColleagues(query: string): Promise<{ data: Colleague[]; mattermost: MattermostMeta }> {
  const res = await apiFetch(`/api/colleagues?q=${encodeURIComponent(query)}`);
  const body = (await res.json().catch(() => ({}))) as {
    data?: Colleague[];
    meta?: { mattermost?: MattermostMeta };
    error?: string;
  };
  if (!res.ok) throw new Error(body.error ?? `搜索失败（${res.status}）`);
  return {
    data: body.data ?? [],
    mattermost: body.meta?.mattermost ?? { configured: false, ok: false },
  };
}

export async function fetchMattermostStatus(): Promise<MattermostMeta> {
  const r = await getJson<{ data: MattermostMeta }>('/api/mattermost/status');
  return r.data;
}

export interface MattermostChannel {
  id: string;
  name: string;
  displayName: string;
  teamId: string;
  teamName: string;
  type: string;
  url?: string;
}

/** 机器人可发消息的频道（未配置时是模拟频道） */
export async function fetchMattermostChannels(): Promise<MattermostChannel[]> {
  const r = await getJson<{ data: MattermostChannel[] }>('/api/mattermost/channels');
  return r.data;
}

export interface MattermostDirectoryUser {
  id: string;
  username: string;
  name: string;
  role: string;
  status: string;
  online: boolean;
  initial: string;
  humanId: string | null;
}

/** 侧边栏「同事」目录：Mattermost 团队用户 */
export async function fetchMattermostDirectoryUsers(query = ''): Promise<{ data: MattermostDirectoryUser[]; mattermost?: MattermostMeta; error?: string }> {
  const res = await apiFetch(`/api/mattermost/users${query ? `?q=${encodeURIComponent(query)}` : ''}`);
  const body = (await res.json().catch(() => ({}))) as { data?: MattermostDirectoryUser[]; meta?: { mattermost?: MattermostMeta }; error?: string };
  if (!res.ok) throw new Error(body.error ?? `读取 Mattermost 同事失败（${res.status}）`);
  return { data: body.data ?? [], mattermost: body.meta?.mattermost, error: body.error };
}

/** 点击 Mattermost 同事：打开/创建绑定的 S-BOT 私聊会话 */
export async function openMattermostDm(userId: string): Promise<{ conversation: Conversation; human: { id: string; name: string; role: string; color: string; initial: string } }> {
  const res = await apiFetch('/api/mattermost/dm', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { conversation: Conversation; human: { id: string; name: string; role: string; color: string; initial: string } }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `打开 Mattermost 私聊失败（${res.status}）`);
  return body.data;
}

/** 读取 Mattermost 频道列表，并给出该 S-BOT 群已绑定的默认频道 */
export async function fetchMattermostChannelsForInvite(conversationId: string): Promise<{ channels: MattermostChannel[]; defaultChannelId: string | null }> {
  const r = await getJson<{ data: MattermostChannel[]; meta?: { defaultChannelId?: string | null } }>(
    `/api/mattermost/channels?conversationId=${encodeURIComponent(conversationId)}`,
  );
  return { channels: r.data, defaultChannelId: r.meta?.defaultChannelId ?? null };
}

/** 生成 7 天有效的 S-BOT 群邀请链接（仅群主） */
export async function createP2PInviteLink(conversationId: string): Promise<{
  ok: boolean;
  url?: string;
  deepLink?: string;
  inviteToken?: string;
  host?: string;
  port?: number;
  expiresAt?: number;
  error?: string;
}> {
  const res = await apiFetch('/api/p2p/invite-link', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ conversationId }),
  });
  return (await res.json().catch(() => ({ ok: false, error: `生成邀请链接失败（${res.status}）` }))) as {
    ok: boolean;
    url?: string;
    deepLink?: string;
    inviteToken?: string;
    host?: string;
    port?: number;
    expiresAt?: number;
    error?: string;
  };
}

/** 把 S-BOT 群邀请卡片发送到 Mattermost 频道（含加入链接） */
export async function sendMattermostGroupInvite(input: {
  conversationId: string;
  channelId: string;
  message?: string;
}): Promise<{
  ok: boolean;
  mock?: boolean;
  postId?: string;
  channel?: MattermostChannel;
  url?: string;
  deepLink?: string;
  inviteToken?: string;
  expiresAt?: number;
  error?: string;
}> {
  const res = await apiFetch('/api/mattermost/group-invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  return (await res.json().catch(() => ({ ok: false, error: '返回解析失败' }))) as {
    ok: boolean;
    mock?: boolean;
    postId?: string;
    channel?: MattermostChannel;
    url?: string;
    deepLink?: string;
    inviteToken?: string;
    expiresAt?: number;
    error?: string;
  };
}

export interface P2PLinkInviteInfo {
  title: string;
  hostName: string;
  summary: string;
  memberCount: number;
  expiresAt: number | null;
  host: string;
  port: number;
  invite: string;
}

/** 接收方 S-BOT 按链接读取邀请信息（用于入群确认框） */
export async function fetchP2PLinkInviteInfo(input: { host: string; port: number; invite: string }): Promise<P2PLinkInviteInfo> {
  const res = await apiFetch('/api/p2p/link-invite-info', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: P2PLinkInviteInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? `读取邀请信息失败（${res.status}）`);
  return body.data;
}

/** 接收方 S-BOT 按链接接受群邀请 */
export async function acceptP2PLinkInvite(input: {
  host: string;
  port: number;
  invite: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  includeAgents?: boolean;
}): Promise<{ conversation: Conversation; already: boolean }> {
  const res = await apiFetch('/api/p2p/link-invites/accept', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: Conversation; already?: boolean; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? `加入群聊失败（${res.status}）`);
  return { conversation: body.data, already: !!body.already };
}

/** 把一段 Markdown 转发到指定频道 */
export async function forwardToMattermost(channelId: string, message: string): Promise<{
  ok: boolean;
  mock?: boolean;
  postId?: string;
  channel?: MattermostChannel;
  error?: string;
}> {
  const res = await apiFetch('/api/mattermost/forward', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channelId, message }),
  });
  return (await res.json().catch(() => ({ ok: false, error: '返回解析失败' }))) as {
    ok: boolean;
    mock?: boolean;
    postId?: string;
    channel?: MattermostChannel;
    error?: string;
  };
}

export async function inviteMattermostUser(username: string, message: string): Promise<{
  ok: boolean;
  mock?: boolean;
  postId?: string;
  user?: { id: string; username: string; name: string; online: boolean };
  error?: string;
}> {
  const res = await apiFetch('/api/mattermost/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, message }),
  });
  return (await res.json().catch(() => ({ ok: false, error: '返回解析失败' }))) as {
    ok: boolean;
    mock?: boolean;
    postId?: string;
    user?: { id: string; username: string; name: string; online: boolean };
    error?: string;
  };
}

export async function resumeHumanWait(runId: string, action: 'continue' | 'skip'): Promise<void> {
  const res = await apiFetch(`/api/runs/${runId}/resume`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  if (!res.ok) throw new Error(`继续失败（${res.status}）`);
}

/** 软等待时以被 @ 真人的身份直接回复，随后原来的智能体发言继续 */
export async function replyHumanWait(runId: string, text: string): Promise<Message> {
  const res = await apiFetch(`/api/runs/${runId}/reply`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: Message; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? `回复失败（${res.status}）`);
  return body.data;
}

/* ---------- 设置 / 运行时 / 知识库 ---------- */

export interface AppSettingsData {
  baseUrl: string;
  apiKey: string;
  model: string;
  opencodeUrl: string;
  opencodeExternalUrl: string;
  opencodeBin: string;
  ragflowBaseUrl: string;
  ragflowApiKey: string;
  ragflowEnabledKbs: string[];
  mattermostUrl: string;
  mattermostToken: string;
  mattermostClientId: string;
  mattermostClientSecret: string;
  mattermostBridgeEnabled: boolean;
  mattermostAutoReplyPolicy: 'off' | 'all' | 'allowlist' | 'keywords';
  mattermostAutoReplyPersona: string;
  mattermostAutoReplyAllowList: string;
  mattermostAutoReplyKeywords: string;
  seafileUrl: string;
  seafileUsername: string;
  seafilePassword: string;
  seafileMappings: SeafileMapping[];
  seafileSyncEnabled: boolean;
  seafileSyncMinutes: number;
  seafileIncludeExts: string;
  seafileMaxFileMb: number;
  seafileDedupByHash: boolean;
  mattermostChannelId: string;
  mattermostChannelName: string;
  gitCredentialUsername: string;
  gitCredentialToken: string;
  sbotCenterUrl: string;
  sbotSharedSkills: string[];
  browserEnabled: boolean;
  browserMcpCommand: string;
  browserMcpDir: string;
  browserPath: string;
  gitlabBaseUrl: string;
  gitlabToken: string;
  jmeterEnabled: boolean;
  jmeterPath: string;
  jmeterJavaHome: string;
  /** 插件市场地址 */
  pluginMarketUrl?: string;
  /** Penpot 设计 MCP */
  penpotEnabled: boolean;
  penpotUrl: string;
  /** 后端不回显明文；保存后由 penpotMcpKeySet 表示是否已有 Key */
  penpotMcpKey: string;
  penpotMcpKeySet?: boolean;
  /** HTTPS 证书信任例外站点（设置面板自定义） */
  tlsExceptions?: TlsException[];
  /** 模型服务全局最大并发数 */
  modelMaxConcurrency: number;
  /** 单模型最大并发数 */
  modelPerModelConcurrency: number;
  presenceOffline: boolean;
}

export interface JmeterCheckResult {
  ok: boolean;
  bin?: string;
  version?: string;
  error?: string;
}

export interface PenpotTestResult {
  ok: boolean;
  toolCount?: number;
  tools?: string[];
  protocolVersion?: string;
  serverInfo?: { name?: string; version?: string };
  /** 是否检测到已连接的 Penpot 设计文件会话 */
  sessionConnected?: boolean;
  sessionError?: string;
  warning?: string;
  error?: string;
}

export interface PenpotStatusSnapshot {
  enabled: boolean;
  configured: boolean;
  keySet: boolean;
  url: string;
  testedAt: number;
  serviceOk?: boolean;
  sessionConnected?: boolean;
  toolCount: number;
  tools: string[];
  error: string;
  sessionError: string;
  warning: string;
}

/** 最近一次 Penpot 连接检测快照 */
export async function fetchPenpotStatus(): Promise<PenpotStatusSnapshot> {
  const r = await getJson<{ data: PenpotStatusSnapshot }>('/api/penpot/status');
  return r.data;
}

/** 测试 Penpot MCP 远程连接（验证 MCP 服务、工具列表与设计文件会话，不改设计文件） */
export async function testPenpotConfig(url: string, key = ''): Promise<PenpotTestResult> {
  const res = await apiFetch('/api/penpot/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, key }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: PenpotTestResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `测试 Penpot MCP 失败（${res.status}）`);
  return body.data;
}

/** 检测 JMeter 地址是否可用（调用 jmeter --version） */
export async function checkJmeterConfig(path: string, javaHome = ''): Promise<JmeterCheckResult> {
  const res = await apiFetch('/api/jmeter/check', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path, javaHome }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: JmeterCheckResult; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `检测 JMeter 失败（${res.status}）`);
  return body.data;
}

export async function fetchSettings(): Promise<AppSettingsData> {
  const r = await getJson<{ data: AppSettingsData }>('/api/settings');
  return r.data;
}

export async function patchSettings(patch: Partial<AppSettingsData>): Promise<AppSettingsData> {
  const res = await apiFetch('/api/settings', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('保存设置失败');
  const r = (await res.json()) as { data: AppSettingsData };
  return r.data;
}

/* ---------- 插件模式（声明式插件包） ---------- */

export type PluginFieldType = 'text' | 'textarea' | 'password' | 'url' | 'number' | 'switch' | 'select';

export interface PluginFieldOption {
  label: string;
  value: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginFieldType;
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  default?: string | boolean;
  help?: string;
  options?: PluginFieldOption[];
}

export interface PluginSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  minSbotVersion: string;
  builtin?: boolean;
  tags?: string[];
  features?: string[];
  configGuide?: string;
  readme?: string;
  homepage?: string;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  fields: PluginConfigField[];
  values: Record<string, string | boolean>;
  secretsSet: Record<string, boolean>;
  configured: boolean;
  missingFields: string[];
  agents: Array<{ id: string; name: string; role: string; description: string; skills: string[] }>;
  skills: string[];
  prompts: number;
  mcpServers: Array<{ key: string; type: 'remote' | 'local' }>;
}

export async function fetchPlugins(): Promise<PluginSummary[]> {
  const r = await getJson<{ data: PluginSummary[] }>('/api/plugins');
  return r.data;
}

export async function installPluginFile(file: File): Promise<PluginSummary> {
  const fd = new FormData();
  fd.append('file', file, file.name);
  const res = await apiFetch('/api/plugins/install', { method: 'POST', body: fd });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok || !body?.data) throw new Error(body?.error || `安装失败（HTTP ${res.status}）`);
  return body.data as PluginSummary;
}

export async function savePluginConfig(
  id: string,
  patch: { enabled?: boolean; values?: Record<string, string | boolean> },
): Promise<PluginSummary> {
  const res = await apiFetch(`/api/plugins/${encodeURIComponent(id)}/config`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok || !body?.data) throw new Error(body?.error || `保存插件配置失败（HTTP ${res.status}）`);
  return body.data as PluginSummary;
}

export async function uninstallPlugin(id: string): Promise<void> {
  const res = await apiFetch(`/api/plugins/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) {
    const body = await res.json().catch(() => ({} as any));
    throw new Error(body?.error || `卸载插件失败（HTTP ${res.status}）`);
  }
}

export interface PluginShareResult {
  ok: boolean;
  error?: string;
  pluginId?: string;
  version?: string;
  publishedAt?: number;
  centerUrl?: string;
  marketUrl?: string;
  notified?: boolean;
  noticeTitle?: string;
}

export async function sharePluginToCenter(id: string): Promise<PluginShareResult> {
  const res = await apiFetch(`/api/plugins/${encodeURIComponent(id)}/share`, { method: 'POST' });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok) throw new Error(body?.error || `共享插件失败（HTTP ${res.status}）`);
  return (body?.data ?? { ok: false, error: '共享插件失败' }) as PluginShareResult;
}

export async function testPlugin(id: string): Promise<{ ok: boolean; detail?: string; error?: string }> {
  const res = await apiFetch(`/api/plugins/${encodeURIComponent(id)}/test`, { method: 'POST' });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok || !body?.data) throw new Error(body?.error || `测试失败（HTTP ${res.status}）`);
  return body.data as { ok: boolean; detail?: string; error?: string };
}

export async function downloadSamplePluginZip(): Promise<Blob> {
  const res = await apiFetch('/api/plugins/sample');
  if (!res.ok) throw new Error(`下载示例插件失败（HTTP ${res.status}）`);
  return res.blob();
}

export interface MarketPluginItem {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  tags: string[];
  publishedAt: number | string | null;
  updatedAt: number | string | null;
  homepage: string;
  readme: string;
  configGuide: string;
  features: string[];
  minSbotVersion: string;
  downloadUrl: string;
  size: number;
  sha256: string;
}

export interface PluginMarketIndex {
  configured: boolean;
  url: string;
  indexUrl: string;
  name: string;
  urlError?: string;
  error?: string;
  plugins: MarketPluginItem[];
}

export async function fetchPluginMarket(): Promise<PluginMarketIndex> {
  const r = await getJson<{ data: PluginMarketIndex }>('/api/plugin-market/list');
  return r.data;
}

export async function installPluginFromMarket(id: string): Promise<PluginSummary> {
  const res = await apiFetch('/api/plugin-market/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id }),
  });
  const body = await res.json().catch(() => ({} as any));
  if (!res.ok || !body?.data) throw new Error(body?.error || `从插件市场加载失败（HTTP ${res.status}）`);
  return body.data as PluginSummary;
}

/* ---------- 技术组件中心上报 ---------- */

export interface SbotReportStatus {
  configured: boolean;
  lastReportAt: number;
  lastError: string;
  /** 实际上报到哪个服务端（不配置时是默认地址） */
  target?: string;
}

export async function reportToCenterNow(): Promise<{ ok: boolean; error?: string } & SbotReportStatus> {
  const res = await apiFetch('/api/sbot/report-now', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: { ok: boolean; error?: string } & SbotReportStatus };
  if (!body.data) throw new Error(`上报失败 ${res.status}`);
  return body.data;
}

export async function fetchSbotReportStatus(): Promise<SbotReportStatus> {
  const r = await getJson<{ data: SbotReportStatus }>('/api/sbot/report-status');
  return r.data;
}

/* ---------- 会话工作区（代码面板） ---------- */

export interface WorkspaceChangeFile {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
  mtime?: number;
}

export interface WorkspaceChanges {
  git: boolean;
  files: WorkspaceChangeFile[];
  added: number;
  removed: number;
  notice?: string;
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  type: 'file' | 'dir';
  size?: number;
  mtime?: number;
}

export interface WorkspaceTree {
  dir: string;
  root: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
  changes: WorkspaceChanges;
}

export interface WorkspaceFile {
  path: string;
  text: string;
  truncated: boolean;
  binary: boolean;
  size: number;
  original: string;
  originalExists: boolean;
}

export async function fetchWorkspaceTree(conversationId: string): Promise<WorkspaceTree> {
  const r = await getJson<{ data: WorkspaceTree }>(`/api/workspace/${encodeURIComponent(conversationId)}/tree`);
  return r.data;
}

export interface WorkspaceDir {
  dir: string;
  root: string;
  entries: WorkspaceEntry[];
  truncated: boolean;
}

/** 只取一层目录（懒加载文件树） */
export async function fetchWorkspaceDir(conversationId: string, dir = ''): Promise<WorkspaceDir> {
  const r = await getJson<{ data: WorkspaceDir }>(
    `/api/workspace/${encodeURIComponent(conversationId)}/ls?dir=${encodeURIComponent(dir)}`,
  );
  return r.data;
}

export async function fetchWorkspaceSearch(conversationId: string, q: string): Promise<{ entries: WorkspaceEntry[]; truncated: boolean }> {
  const r = await getJson<{ data: { entries: WorkspaceEntry[]; truncated: boolean } }>(
    `/api/workspace/${encodeURIComponent(conversationId)}/search?q=${encodeURIComponent(q)}`,
  );
  return r.data;
}

export async function fetchWorkspaceChanges(conversationId: string): Promise<WorkspaceChanges> {
  const r = await getJson<{ data: { changes: WorkspaceChanges } }>(`/api/workspace/${encodeURIComponent(conversationId)}/changes`);
  return r.data.changes;
}

export async function fetchWorkspaceFile(conversationId: string, path: string): Promise<WorkspaceFile> {
  const r = await getJson<{ data: WorkspaceFile }>(
    `/api/workspace/${encodeURIComponent(conversationId)}/file?path=${encodeURIComponent(path)}`,
  );
  return r.data;
}

export interface ConversationWorkspace {
  dir: string;
  external: boolean;
  resetSessions?: number;
}

export async function fetchConversationWorkspace(conversationId: string): Promise<ConversationWorkspace> {
  const r = await getJson<{ data: ConversationWorkspace }>(`/api/conversations/${encodeURIComponent(conversationId)}/workspace`);
  return r.data;
}

export async function bindConversationWorkspace(conversationId: string, path: string): Promise<ConversationWorkspace> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/workspace`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: ConversationWorkspace; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '绑定目录失败');
  return body.data;
}

export async function unbindConversationWorkspace(conversationId: string): Promise<ConversationWorkspace> {
  const res = await apiFetch(`/api/conversations/${encodeURIComponent(conversationId)}/workspace`, { method: 'DELETE' });
  const body = (await res.json().catch(() => ({}))) as { data?: ConversationWorkspace; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '解绑失败');
  return body.data;
}

/* ---------- 本地 Git（代码目录） ---------- */

export interface GitFileStatus {
  path: string;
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
  merging: boolean;
  mergeInProgress: boolean;
  conflicts: string[];
  stashCount: number;
  files: GitFileStatus[];
  error?: string;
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

export interface GitActionResult {
  ok: boolean;
  output: string;
  error?: string;
  code?: string;
  conflicts?: string[];
  status?: GitStatus;
}

export async function fetchGitStatus(conversationId: string): Promise<GitStatus> {
  const r = await getJson<{ data: GitStatus }>(`/api/git/${encodeURIComponent(conversationId)}/status`);
  return r.data;
}

export async function fetchGitLog(conversationId: string, limit = 30): Promise<{ isGit: boolean; commits: GitCommitSummary[]; error?: string }> {
  const r = await getJson<{ data: { isGit: boolean; commits: GitCommitSummary[]; error?: string } }>(
    `/api/git/${encodeURIComponent(conversationId)}/log?limit=${limit}`,
  );
  return r.data;
}

export async function fetchGitCommitDetail(conversationId: string, hash: string): Promise<GitCommitDetail> {
  const r = await getJson<{ data: GitCommitDetail }>(`/api/git/${encodeURIComponent(conversationId)}/commit/${encodeURIComponent(hash)}`);
  return r.data;
}

async function gitPost<T>(conversationId: string, action: string, body: Record<string, unknown> = {}): Promise<T> {
  const res = await apiFetch(`/api/git/${encodeURIComponent(conversationId)}/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as { data?: T; error?: string };
  if (!res.ok || !data.data) throw new Error(data.error || 'Git 操作失败');
  return data.data;
}

export function gitStageFile(conversationId: string, file: string, stage: boolean): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stage', { file, stage });
}

export function gitCommitChanges(conversationId: string, message: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'commit', { message });
}

export function gitPullRepo(conversationId: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'pull');
}

export function gitPushRepo(conversationId: string, setUpstream = false): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'push', { setUpstream });
}

export function gitResolveConflict(conversationId: string, file: string, strategy: 'ours' | 'theirs'): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'conflict/resolve', { file, strategy });
}

export function gitMergeContinue(conversationId: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'merge/continue');
}

export function gitMergeAbort(conversationId: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'merge/abort');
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

export async function fetchGitConflictFile(conversationId: string, file: string): Promise<GitConflictContent> {
  const r = await getJson<{ data: GitConflictContent }>(
    `/api/git/${encodeURIComponent(conversationId)}/conflict/file?file=${encodeURIComponent(file)}`,
  );
  return r.data;
}

export function gitMarkConflictResolved(conversationId: string, file: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'conflict/mark-resolved', { file });
}

/** 用系统默认程序打开本地文件 */
export async function openLocalFile(path: string): Promise<void> {
  const res = await apiFetch('/api/files/open', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  if (!res.ok || body.ok === false) throw new Error(body.error || '打开文件失败');
}

export interface GitDiffLine {
  type: 'add' | 'del' | 'ctx' | 'meta';
  text: string;
}

export interface GitDiffHunk {
  index: number;
  header: string;
  lines: GitDiffLine[];
}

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

export interface GitBranch {
  name: string;
  current: boolean;
  upstream: string;
}

export function gitFetchRepo(conversationId: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'fetch');
}

export async function fetchGitFileDiff(conversationId: string, file: string, scope: 'unstaged' | 'cached'): Promise<GitFileDiff> {
  const r = await getJson<{ data: GitFileDiff }>(
    `/api/git/${encodeURIComponent(conversationId)}/diff?file=${encodeURIComponent(file)}&scope=${scope}`,
  );
  return r.data;
}

export function gitStageHunks(conversationId: string, file: string, scope: 'unstaged' | 'cached', hunks: number[]): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stage-hunks', { file, scope, hunks });
}

export async function fetchGitCachedDiff(conversationId: string): Promise<{ isGit: boolean; patch: string; empty: boolean; error?: string }> {
  const r = await getJson<{ data: { isGit: boolean; patch: string; empty: boolean; error?: string } }>(
    `/api/git/${encodeURIComponent(conversationId)}/cached-diff`,
  );
  return r.data;
}

export function gitDiscardFile(conversationId: string, file: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'discard', { file });
}

export function gitUndoLastCommit(conversationId: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'undo-commit');
}

export function gitStashSave(conversationId: string, message?: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stash', { message });
}

export function gitStashPop(conversationId: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stash/pop');
}

export async function fetchGitBranches(conversationId: string): Promise<{ isGit: boolean; branches: GitBranch[]; error?: string }> {
  const r = await getJson<{ data: { isGit: boolean; branches: GitBranch[]; error?: string } }>(
    `/api/git/${encodeURIComponent(conversationId)}/branches`,
  );
  return r.data;
}

export function gitSwitchBranch(conversationId: string, name: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'branch/switch', { name });
}

export function gitCreateBranch(conversationId: string, name: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'branch/create', { name });
}

export async function fetchGitStashList(conversationId: string): Promise<{ isGit: boolean; stashes: Array<{ ref: string; message: string }>; error?: string }> {
  const r = await getJson<{ data: { isGit: boolean; stashes: Array<{ ref: string; message: string }>; error?: string } }>(
    `/api/git/${encodeURIComponent(conversationId)}/stash/list`,
  );
  return r.data;
}

export function gitStashPopRef(conversationId: string, ref?: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stash/pop', ref ? { ref } : {});
}

export function gitStashDrop(conversationId: string, ref: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stash/drop', { ref });
}

export function gitStashFinish(conversationId: string, ref?: string): Promise<GitActionResult> {
  return gitPost<GitActionResult>(conversationId, 'stash/finish', ref ? { ref } : {});
}

export async function cancelGitOperation(conversationId: string): Promise<{ ok: boolean; cancelled: number }> {
  const res = await apiFetch(`/api/git/${encodeURIComponent(conversationId)}/cancel`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: { ok: boolean; cancelled: number } };
  return body.data ?? { ok: true, cancelled: 0 };
}

/** 弹系统文件夹选择框（桌面端），返回绝对路径；取消返回空串 */export async function pickFolder(): Promise<string> {
  const res = await apiFetch('/api/dialog/pick-folder', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: { path?: string }; error?: string };
  if (!res.ok) throw new Error(body.error || '打开文件夹选择框失败');
  return String(body.data?.path ?? '');
}

export interface PathStat {
  path: string;
  exists: boolean;
  isDir: boolean;
  isFile: boolean;
  size?: number;
}

export async function statPath(path: string): Promise<PathStat> {
  const r = await getJson<{ data: PathStat }>(`/api/fs/stat?path=${encodeURIComponent(path)}`);
  return r.data;
}

/* ---------- 浏览器离线包 / SSH ---------- */

export interface BrowserToolkitInfo {
  dir: string;
  node: string;
  cli: string;
  browsers: string;
  kitReady: boolean;
  candidates: Array<{ name: string; path: string }>;
}

export async function fetchBrowserInfo(): Promise<BrowserToolkitInfo> {
  const r = await getJson<{ data: BrowserToolkitInfo }>('/api/browser/info');
  return r.data;
}

export async function openBrowserDir(): Promise<boolean> {
  const res = await apiFetch('/api/browser/open-dir', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: { ok: boolean } };
  return body.data?.ok === true;
}

export interface BrowserKitStep {  key: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
}

export interface BrowserKitStatus {
  dir: string;
  zipPath: string;
  zipReady: boolean;
  kitReady: boolean;
  enabled: boolean;
  installing: boolean;
  steps: BrowserKitStep[];
  error?: string;
}

export interface BrowserKitInstallState {
  running: boolean;
  done: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  steps: BrowserKitStep[];
  log: string[];
}

export async function fetchBrowserKitStatus(): Promise<BrowserKitStatus> {
  const r = await getJson<{ data: BrowserKitStatus }>('/api/browser/kit/status');
  return r.data;
}

export async function fetchBrowserKitInstallState(): Promise<BrowserKitInstallState | null> {
  const r = await getJson<{ data: BrowserKitInstallState | null }>('/api/browser/kit/install/status');
  return r.data;
}

export async function installBrowserKit(): Promise<{ status?: BrowserKitStatus; install?: BrowserKitInstallState | null }> {
  const res = await apiFetch('/api/browser/kit/install', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { status?: BrowserKitStatus; install?: BrowserKitInstallState | null };
    error?: string;
  };
  if (!res.ok) throw new Error(body.error || '安装失败');
  return body.data ?? {};
}

export interface SshStatus {
  available: boolean;
  version: string;
  keys: string[];
}

export async function fetchSshStatus(): Promise<SshStatus> {
  const r = await getJson<{ data: SshStatus }>('/api/ssh/status');
  return r.data;
}

export async function testServerConnection(input: {
  serverId?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  passphrase?: string;
  keyPath?: string;
  keyContent?: string;
}): Promise<{ ok: boolean; error?: string }> {  const res = await apiFetch('/api/ssh/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { ok: boolean; error?: string }; error?: string };
  if (!res.ok) throw new Error(body.data?.error || body.error || '连接失败');
  return body.data ?? { ok: false, error: '连接失败' };
}

/* ---------- 服务器维护 ---------- */

export interface ServerInfo {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  keyPath: string;
  keyName: string;
  /** 私钥是否由智能体配置密钥流程自动生成 */
  keyGenerated: boolean;
  hasPassword: boolean;
  hasPassphrase: boolean;
  /** 关联智能体：该服务器产生的任务默认指派给它 */
  agentId: string;
  agentName: string;
  note: string;
  createdAt: number;
  updatedAt: number;
}

export async function fetchServers(): Promise<ServerInfo[]> {
  const r = await getJson<{ data: ServerInfo[] }>('/api/servers');
  return r.data ?? [];
}

export async function createServer(input: {
  name: string;
  host: string;
  port: number;
  username: string;
  note?: string;
  keyName?: string;
  keyContent?: string;
  password?: string;
  passphrase?: string;
  agentId?: string;
}): Promise<ServerInfo> {
  const res = await apiFetch('/api/servers', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: ServerInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '保存失败');
  return body.data;
}

export async function updateServer(
  id: string,
  patch: {
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    note?: string;
    keyName?: string;
    keyContent?: string;
    clearKey?: boolean;
    password?: string;
    passphrase?: string;
    clearPassword?: boolean;
    clearPassphrase?: boolean;
    agentId?: string;
  },
): Promise<ServerInfo> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: ServerInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '保存失败');
  return body.data;
}

export async function deleteServer(id: string): Promise<void> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || '删除失败');
  }
}

/** 用保存的密码登录一次，给智能体生成并安装密钥 */
export async function installAgentKey(serverId: string): Promise<ServerInfo> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/agent-key`, { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: ServerInfo; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '配置密钥失败');
  return body.data;
}

/* ---------- 服务器维护：内嵌 SSH 终端 ---------- */

export interface ServerTerminalSession {
  sessionId: string;
  serverId: string;
  host: string;
  port: number;
  username: string;
}

export type ServerTerminalEvent =
  | { type: 'ready'; info: ServerTerminalSession }
  | { type: 'data'; b64: string }
  | { type: 'close'; reason: string }
  | { type: 'error'; message: string };

export interface ServerTerminalAiPlan {
  command: string;
  explanation: string;
  riskLevel: 'low' | 'medium' | 'high';
  warning?: string;
}

export type ServerConnectionStatus = 'connecting' | 'connected' | 'closed' | 'error';

export interface ServerConnectionInfo {
  id: string;
  serverId: string;
  host: string;
  port: number;
  username: string;
  operator: string;
  source: string;
  status: ServerConnectionStatus;
  closeReason: string;
  startedAt: number;
  connectedAt: number | null;
  endedAt: number | null;
  commandCount: number;
}

export interface ServerConnectionCommand {
  id: string;
  connectionId: string;
  command: string;
  source: string;
  executedAt: number;
}

export interface ServerConnectionDetail {
  connection: ServerConnectionInfo;
  commands: ServerConnectionCommand[];
}

export async function fetchServerConnections(serverId: string, limit = 100): Promise<ServerConnectionInfo[]> {
  const r = await getJson<{ data: ServerConnectionInfo[] }>(`/api/servers/${encodeURIComponent(serverId)}/connections?limit=${limit}`);
  return r.data ?? [];
}

export async function fetchServerConnectionDetail(serverId: string, connectionId: string): Promise<ServerConnectionDetail> {
  const r = await getJson<{ data: ServerConnectionDetail }>(
    `/api/servers/${encodeURIComponent(serverId)}/connections/${encodeURIComponent(connectionId)}`,
  );
  return r.data;
}

export async function openServerTerminal(serverId: string, cols: number, rows: number): Promise<ServerTerminalSession> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/terminal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cols, rows }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: ServerTerminalSession; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `打开终端失败（${res.status}）`);
  return body.data;
}

export async function writeServerTerminal(
  serverId: string,
  sessionId: string,
  data: string,
  source: 'keyboard' | 'ai' = 'keyboard',
): Promise<void> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/terminal/${encodeURIComponent(sessionId)}/input`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ data, source }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `写入终端失败（${res.status}）`);
  }
}

export async function resizeServerTerminal(serverId: string, sessionId: string, cols: number, rows: number): Promise<void> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/terminal/${encodeURIComponent(sessionId)}/resize`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cols, rows }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `调整终端大小失败（${res.status}）`);
  }
}

export async function closeServerTerminal(serverId: string, sessionId: string): Promise<void> {
  const res = await apiFetch(`/api/servers/${encodeURIComponent(serverId)}/terminal/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `关闭终端失败（${res.status}）`);
  }
}

export async function streamServerTerminal(
  serverId: string,
  sessionId: string,
  onEvent: (e: ServerTerminalEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await apiFetch(
    `/api/servers/${encodeURIComponent(serverId)}/terminal/${encodeURIComponent(sessionId)}/stream`,
    { signal },
  );
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error || `连接终端输出流失败（${res.status}）`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let closed = false;
  const dispatch = (block: string) => {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
    }
    if (!data.length) return;
    let payload: any = null;
    try { payload = JSON.parse(data.join('\n')); } catch { return; }
    if (event === 'ready') onEvent({ type: 'ready', info: payload as ServerTerminalSession });
    else if (event === 'data' && typeof payload?.b64 === 'string') onEvent({ type: 'data', b64: payload.b64 });
    else if (event === 'close') {
      closed = true;
      onEvent({ type: 'close', reason: String(payload?.reason || '终端已断开') });
    } else if (event === 'error') onEvent({ type: 'error', message: String(payload?.message || '终端连接出错') });
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      dispatch(block);
    }
  }
  const tail = buf.trim();
  if (tail) dispatch(tail);
  if (!closed) onEvent({ type: 'close', reason: '终端连接已结束' });
}

export async function generateServerTerminalCommand(serverId: string, sessionId: string, instruction: string): Promise<ServerTerminalAiPlan> {
  const res = await apiFetch(
    `/api/servers/${encodeURIComponent(serverId)}/terminal/${encodeURIComponent(sessionId)}/ai-command`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instruction }),
    },
  );
  const body = (await res.json().catch(() => ({}))) as { data?: ServerTerminalAiPlan; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `生成命令失败（${res.status}）`);
  return body.data;
}

/* ---------- Office 工具 ---------- */

export interface OfficeStatus {
  enabled: boolean;
  officeDir: string;
  pluginPath: string;
  pluginReady: boolean;
  pythonReady: boolean;
  venvReady: boolean;
  skillReady: boolean;
  zipReady?: boolean;
  error?: string;
}

export interface OfficeInstallStep {
  key: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
}

export interface OfficeInstallState {
  running: boolean;
  done: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  steps: OfficeInstallStep[];
  log: string[];
}

export async function fetchOfficeInstallState(): Promise<OfficeInstallState | null> {
  const r = await getJson<{ data: OfficeInstallState | null }>('/api/office/install/status');
  return r.data;
}

export async function fetchOfficeStatus(): Promise<OfficeStatus> {
  const r = await getJson<{ data: OfficeStatus }>('/api/office/status');
  return r.data;
}

export async function installOfficeTool(): Promise<{ status?: OfficeStatus; install?: OfficeInstallState | null }> {
  const res = await apiFetch('/api/office/install', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { status?: OfficeStatus; install?: OfficeInstallState | null };
    error?: string;
  };
  if (!res.ok) throw new Error(body.error || '安装失败');
  return body.data ?? { status: await fetchOfficeStatus(), install: null };
}

export async function disableOfficeTool(): Promise<OfficeStatus> {
  const res = await apiFetch('/api/office/disable', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: OfficeStatus; error?: string };
  if (!res.ok) throw new Error(body.error || '停用失败');
  return body.data ?? (await fetchOfficeStatus());
}

/* ---------- 网络监控 ---------- */

export interface NetStatus {
  capturing: boolean;
  packets: number;
  cycles: number;
  startedAt?: number;
  lastError?: string;
  helperPid?: number;
  admin: boolean;
  workDir: string;
}

export interface NetPacket {
  id: number;
  ts: number;
  len: number;
  capLen: number;
  proto: string;
  src: string;
  dst: string;
  sport?: number;
  dport?: number;
  pid?: number;
  process?: string;
  summary: string;
}

export interface NetPacketDetail {
  packet: Omit<NetPacket, 'frame'>;
  ethernet?: { dstMac: string; srcMac: string; etherType: string };
  ip?: { version: 4 | 6; src: string; dst: string; ttl?: number; protocol?: string; totalLength?: number; identification?: number; fragment?: string };
  transport?: Record<string, string | number | string[]>;
  arp?: Record<string, string>;
  payload: { offset: number; length: number; hex: string; ascii: string; lines: string[] };
  hexdump: string[];
}

export async function fetchNetworkStatus(): Promise<NetStatus> {
  const r = await getJson<{ data: NetStatus }>('/api/network/status');
  return r.data;
}

export async function startNetworkCapture(): Promise<NetStatus> {
  const res = await apiFetch('/api/network/start', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: NetStatus; error?: string };
  if (!res.ok) throw new Error(body.error || '抓包启动失败');
  return body.data ?? (await fetchNetworkStatus());
}

export async function stopNetworkCapture(): Promise<NetStatus> {
  const res = await apiFetch('/api/network/stop', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: NetStatus; error?: string };
  if (!res.ok) throw new Error(body.error || '停止抓包失败');
  return body.data ?? (await fetchNetworkStatus());
}

export async function clearNetworkPackets(): Promise<NetStatus> {
  const res = await apiFetch('/api/network/clear', { method: 'POST' });
  const body = (await res.json().catch(() => ({}))) as { data?: NetStatus; error?: string };
  if (!res.ok) throw new Error(body.error || '清空失败');
  return body.data ?? (await fetchNetworkStatus());
}

export async function fetchNetworkPackets(after: number, limit = 200): Promise<{ packets: NetPacket[]; total: number; lastId: number }> {
  const r = await getJson<{ data: { packets: NetPacket[]; total: number; lastId: number } }>(
    `/api/network/packets?after=${after}&limit=${limit}`,
  );
  return r.data;
}

export async function fetchNetworkPacketDetail(id: number): Promise<NetPacketDetail> {
  const r = await getJson<{ data: NetPacketDetail }>(`/api/network/packets/${id}`);
  return r.data;
}

export async function acceptHandoff(input: {
  targetId?: string;
  candidate?: { id?: string; name: string; role?: string; prompt?: string };
  summary?: string;
  /** 源消息正文：对方看到的交接内容，避免只转一句摘要 */
  detail?: string;
  /** 需要随转交带过去的工作区文件（绝对路径） */
  files?: string[];
  /** 源消息里上传的附件 id，服务端会复制一份带原文件名的副本 */
  fileIds?: string[];
  /** 源会话：服务端会把用户最后一条需求一起带过去 */
  sourceConversationId?: string;
  reason?: string;
  fromAgentId?: string | null;
}): Promise<{ conversationId: string; agent: Agent }> {
  const res = await apiFetch('/api/handoff/accept', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { conversationId: string; agent: Agent }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '转交失败');
  return body.data;
}

/* ---------- 云端终端（技术组件中心） ---------- */

export interface CloudTerminal {
  id: number;
  instanceId?: string;
  name: string;
  ip?: string;
  port?: number;
  version?: string;
  os?: string;
  status?: string;
  role?: string;
  color?: string;
  initial?: string;
  agentCount?: number;
  skillCount?: number;
  taskCount?: number;
  lastSeen?: number;
  reportedAt?: number;
  online?: boolean;
}

export interface CloudSharedAgent {
  id: string;
  name: string;
  role?: string;
  description?: string;
  systemPrompt?: string;
  model?: string;
  /** 分享方是否允许同步私聊记忆；false 时只能拉取智能体本体 */
  shareMemory?: boolean;
  skills?: string[];
  tags?: string[];
  /** 对方终端随上报同步到技术组件中心的效能摘要 */
  efficiency?: EfficiencyAgentSummary | null;
}

export interface CloudSharedSkill {
  id: string;
  name: string;
  description?: string;
  content?: string;
}

export interface CloudTerminalView {
  terminal: CloudTerminal;
  agents: CloudSharedAgent[];
  skills: CloudSharedSkill[];
  tasks: Array<Record<string, unknown>>;
}

export async function fetchCloudTerminals(): Promise<{ center: string; terminals: CloudTerminal[] }> {
  const r = await getJson<{ data: { center: string; terminals: CloudTerminal[] } }>('/api/cloud/terminals');
  return r.data;
}

export async function fetchCloudTerminal(id: number): Promise<CloudTerminalView> {
  const r = await getJson<{ data: CloudTerminalView }>(`/api/cloud/terminals/${id}`);
  return r.data;
}

export async function syncCloudSkill(terminalId: number, skillId: string, overwrite = false): Promise<{ id: string; path: string; duplicate?: boolean }> {
  const res = await apiFetch('/api/cloud/sync/skill', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ terminalId, skillId, overwrite }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { id: string; path: string; duplicate?: boolean }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '同步技能失败');
  return body.data;
}

export async function syncCloudAgent(terminalId: number, agentId: string, withMemory = true): Promise<{ messages: number; warning?: string; duplicate?: boolean }> {
  const res = await apiFetch('/api/cloud/sync/agent', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ terminalId, agentId, withMemory }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { messages: number; warning?: string; duplicate?: boolean }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || '同步智能体失败');
  return body.data;
}

export async function installOpencodeRuntime(url: string): Promise<{
  ok: boolean;
  version?: string;
  error?: string;
  status?: { available: boolean; running: boolean; version?: string; bin?: string };
}> {
  const res = await apiFetch('/api/opencode/install', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  return (await res.json()) as {
    ok: boolean;
    version?: string;
    error?: string;
    status?: { available: boolean; running: boolean; version?: string; bin?: string };
  };
}

export interface ImportableModel {
  provider: string;
  providerName: string;
  model: string;
  name: string;
  baseUrl: string;
  isDefault?: boolean;
}

export async function fetchImportableModels(): Promise<ImportableModel[]> {
  const r = await getJson<{ data: ImportableModel[] }>('/api/opencode/importable');
  return r.data;
}

export interface OpencodeModel {
  providerID: string;
  modelID: string;
  name: string;
  free: boolean;
  limit: number;
  status: string;
}

/** opencode 内置模型目录（含免费模型，如 zen） */
export async function fetchOpencodeModels(): Promise<OpencodeModel[]> {
  const r = await getJson<{ data: OpencodeModel[] }>('/api/opencode/models');
  return r.data;
}

export interface KbDataset {
  id: string;
  name: string;
  description: string;
  documentCount: number;
  chunkCount: number;
  enabled: boolean;
}

export async function fetchKbStatus(): Promise<{
  ok: boolean;
  configured: boolean;
  baseUrl: string;
  error?: string;
  datasets?: number;
}> {
  const r = await getJson<{ data: { ok: boolean; configured: boolean; baseUrl: string; error?: string; datasets?: number } }>(
    '/api/kb/status',
  );
  return r.data;
}

export async function fetchKbDatasets(): Promise<KbDataset[]> {
  const res = await apiFetch('/api/kb/datasets');
  const body = (await res.json().catch(() => ({}))) as { data?: KbDataset[]; error?: string };
  if (!res.ok) throw new Error(body.error ?? '读取知识库失败');
  return body.data ?? [];
}

export async function createKbDataset(name: string, description = ''): Promise<{ id: string; name: string }> {
  const res = await apiFetch('/api/kb/datasets', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, description }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { id: string; name: string }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? '新建知识库失败');
  return body.data;
}

export async function deleteKbDataset(id: string): Promise<void> {
  const res = await apiFetch(`/api/kb/datasets/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? '删除知识库失败');
  }
}

export interface RagflowDocument {
  id: string;
  name: string;
  size: number;
  /** RAGFlow run 状态：0 未解析 / 1 解析中 / 2 已取消 / 3 完成 / 4 失败 */
  status: number;
  progress: number;
  chunks: number;
  createdAt: number;
  error?: string;
}

export async function fetchRagflowDocuments(datasetId: string): Promise<RagflowDocument[]> {
  const res = await apiFetch(`/api/kb/datasets/${encodeURIComponent(datasetId)}/documents`);
  const body = (await res.json().catch(() => ({}))) as { data?: RagflowDocument[]; error?: string };
  if (!res.ok) throw new Error(body.error ?? '读取文件列表失败');
  return body.data ?? [];
}

export async function uploadRagflowDocuments(
  datasetId: string,
  files: File[],
): Promise<{ uploaded: RagflowDocument[]; parsed: number }> {
  const form = new FormData();
  for (const f of files) form.append('file', f);
  const res = await apiFetch(`/api/kb/datasets/${encodeURIComponent(datasetId)}/documents`, {
    method: 'POST',
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { uploaded: RagflowDocument[]; parsed: number }; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error ?? '上传失败');
  return body.data;
}

export async function deleteRagflowDocuments(datasetId: string, ids: string[]): Promise<void> {
  const res = await apiFetch(`/api/kb/datasets/${encodeURIComponent(datasetId)}/documents`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? '删除失败');
  }
}

/* ---------- Seafile → RAGFlow 同步 ---------- */

export interface SeafileMapping {
  id: string;
  repo: string;
  path: string;
  dataset: string;
}

export interface TlsException {
  id: string;
  origin: string;
  mode: 'ca' | 'insecure';
  ca: string;
}

export interface SeafileRepoInfo {
  id: string;
  name: string;
  encrypted?: boolean;
  permission?: string;
  size?: number;
}

export interface SeafileSyncSummary {
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  reason: string;
  added: number;
  updated: number;
  deleted: number;
  deduped: number;
  recovered: number;
  failed: number;
  skipped: number;
  locked?: number;
  parsed: number;
  createdDatasets: number;
  errors: string[];
}

export interface SeafileLockedFile {
  key: string;
  repoName: string;
  path: string;
  name: string;
  size: number;
  datasetName: string;
  encryptionKind: 'pdf' | 'office' | '';
  encryptionLabel: string;
  realFormat: string;
  lockedAt: number;
  lastUnlockError?: string;
}

export interface SeafileUnlockResult {
  key: string;
  repoName: string;
  path: string;
  name: string;
  ok: boolean;
  error?: string;
  code?: string;
  docId?: string;
  docName?: string;
  realFormat?: string;
  correctedExt?: boolean;
}

export interface SeafileStatusData {
  configured: boolean;
  enabled: boolean;
  running: boolean;
  intervalMinutes: number;
  nextRunAt: number | null;
  lastRun: SeafileSyncSummary | null;
  lastReconcileAt: number | null;
  stats: {
    files: number;
    done: number;
    parsing: number;
    failed: number;
    locked: number;
    managedDocs: number;
    pendingDeletes: number;
  };
  lockedFiles?: SeafileLockedFile[];
  logs: string[];
  stateFile: string;
  logFile: string;
  error?: string;
  missing: string[];
}

export async function fetchSeafileStatus(): Promise<SeafileStatusData> {
  const r = await getJson<{ data: SeafileStatusData }>('/api/seafile/status');
  return r.data;
}

export async function testSeafileConnection(): Promise<{ ok: boolean; repos?: SeafileRepoInfo[]; error?: string }> {
  const res = await apiFetch('/api/seafile/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const body = (await res.json().catch(() => ({}))) as { data?: { ok: boolean; repos?: SeafileRepoInfo[]; error?: string }; error?: string };
  return body.data ?? { ok: false, error: body.error ?? `连接失败（${res.status}）` };
}

export async function fetchSeafileRepos(): Promise<SeafileRepoInfo[]> {
  const res = await apiFetch('/api/seafile/repos');
  const body = (await res.json().catch(() => ({}))) as { data?: SeafileRepoInfo[]; error?: string };
  if (!res.ok) throw new Error(body.error ?? '获取 Seafile 资料库失败');
  return body.data ?? [];
}

export async function triggerSeafileSync(): Promise<{ started: boolean; status: SeafileStatusData }> {
  const res = await apiFetch('/api/seafile/sync-now', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  const body = (await res.json().catch(() => ({}))) as { data?: { started: boolean; status: SeafileStatusData }; error?: string };
  if (!body.data) throw new Error(body.error ?? `触发同步失败（${res.status}）`);
  return body.data;
}

/** 解除一个或多个待解锁 Seafile 文件的密码并上传 RAGFlow（密码仅随本次请求发送，不保存） */
export async function unlockSeafileFiles(keys: string[], password: string): Promise<{ results: SeafileUnlockResult[]; status: SeafileStatusData }> {
  const res = await apiFetch('/api/seafile/unlock', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keys, password }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { results: SeafileUnlockResult[]; status: SeafileStatusData };
    error?: string;
  };
  if (!res.ok || !body.data) throw new Error(body.error ?? `解除密码失败（${res.status}）`);
  return body.data;
}

/** 从待解除密码列表删除文件（不解密、不上传；文件未变化时后续同步不再提示） */
export async function dismissSeafileLockedFiles(keys: string[]): Promise<{ removed: number; keys: string[]; status: SeafileStatusData }> {
  const res = await apiFetch('/api/seafile/locked/delete', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ keys }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    data?: { removed: number; keys: string[]; status: SeafileStatusData };
    error?: string;
  };
  if (!res.ok || !body.data) throw new Error(body.error ?? `删除失败（${res.status}）`);
  return body.data;
}

export interface RagflowChunk {
  id: string;
  content: string;
  keywords: string[];
  tokens: number;
  available: boolean;
}

export async function fetchRagflowChunks(datasetId: string, documentId: string): Promise<RagflowChunk[]> {
  const res = await apiFetch(
    `/api/kb/datasets/${encodeURIComponent(datasetId)}/documents/${encodeURIComponent(documentId)}/chunks`,
  );
  const body = (await res.json().catch(() => ({}))) as { data?: RagflowChunk[]; error?: string };
  if (!res.ok) throw new Error(body.error ?? '读取分块失败');
  return body.data ?? [];
}

export async function updateRagflowChunk(
  datasetId: string,
  documentId: string,
  chunkId: string,
  input: { content: string; keywords: string[] },
): Promise<void> {
  const res = await apiFetch(
    `/api/kb/datasets/${encodeURIComponent(datasetId)}/documents/${encodeURIComponent(documentId)}/chunks/${encodeURIComponent(chunkId)}`,
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? '保存分块失败');
  }
}

export async function saveEnabledKbs(ids: string[]): Promise<void> {
  const res = await apiFetch('/api/kb/enabled', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!res.ok) throw new Error('保存知识库失败');
}

export interface SettingsInfo {
  baseUrl: string;
  model: string;
  configured: boolean;
  apiKeyMasked: string;
}

export async function getSettings(): Promise<SettingsInfo> {
  const r = await getJson<{ data: SettingsInfo }>('/api/settings');
  return r.data;
}

export async function saveSettings(patch: { baseUrl?: string; model?: string; apiKey?: string }): Promise<void> {
  const res = await apiFetch('/api/settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('保存设置失败');
}

export async function testSettings(): Promise<{ ok: boolean; error?: string; ms?: number; status?: number }> {
  const res = await apiFetch('/api/settings/test', { method: 'POST' });
  return (await res.json()) as { ok: boolean; error?: string; ms?: number; status?: number };
}

export type ChatEvent =
  | { type: 'human.wait'; runId: string; conversationId: string; humanId: string; name: string; role: string; color: string; initial: string; seconds: number; remaining: number }
  | { type: 'human.resume'; runId: string; conversationId: string; humanId: string; name: string; decision: 'continue' | 'skip' | 'reply' | 'timeout' }
  | { type: 'run.start'; runId: string; userMessageId: string; conversationId: string; targets: string[] }
  | {
      type: 'message.start';
      id: string;
      agentId: string;
      name: string;
      role: string;
      color: string;
      initial: string;
      avatar?: string;
      model?: string;
    }
  | { type: 'message.delta'; id: string; delta: string }
  | { type: 'message.error'; id: string; error: string }
  | { type: 'message.end'; id: string; agentId: string; savedId: string; text: string; createdAt: number; status: string; parts?: unknown[] }
  | { type: 'tool'; id: string; toolId: string; name?: string; detail?: string; file?: string | null; status: 'running' | 'ok' | 'failed'; output?: string; durationMs?: number }
  | { type: 'retrieval.start'; agentId: string }
  | { type: 'retrieval.done'; agentId: string; count: number }
  | { type: 'permission.ask'; agentId: string; messageId: string; requestID: string; action: string; resources: string[] }
  | { type: 'compacting'; id: string; agentId: string; on: boolean }
  | { type: 'form.ask'; agentId: string; messageId: string; formID: string; title: string; fields: FormField[] }
  | { type: 'workflow.start'; runId: string; conversationId: string; graph: GroupWorkflow }
  | { type: 'workflow.node'; runId: string; node: { id: string; type: string; label: string; agentId: string | null } }
  | { type: 'workflow.node.end'; runId: string; nodeId: string; status: string; verdict: string | null }
  | { type: 'workflow.approval'; runId: string; nodeId: string; title: string }
  | { type: 'workflow.done'; runId: string; interrupted: boolean }
  | { type: 'task.confirm'; message: Message; task: Task }
  | { type: 'task.bound'; task: Task }
  | { type: 'execution.plan'; message: Message }
  | { type: 'queued'; queued: true; steered: boolean; message?: Message }
  | { type: 'run.end' };

export async function sendMessage(
  conversationId: string,
  payload: { text: string; parts?: unknown[] },
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await apiFetch(`/api/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`send failed: ${res.status}`);

  // 这一轮还在跑：服务端直接返回 JSON（已插进执行队列），不走 SSE
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const body = (await res.json().catch(() => ({}))) as { data?: { queued?: boolean; steered?: boolean; message?: Message } };
    onEvent({ type: 'queued', queued: true, steered: !!body.data?.steered, message: body.data?.message });
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });

    let idx: number;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, idx);
      buf = buf.slice(idx + 2);

      let event = 'message';
      const data: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      if (!data.length) continue;
      try {
        onEvent({ type: event, ...JSON.parse(data.join('\n')) } as ChatEvent);
      } catch {
        // 忽略无法解析的帧
      }
    }
  }
}

/* ---------- 文件（真人互传） ---------- */

export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  mime: string;
  createdAt: number;
}

/** 把文件内容传到本机文件中心，消息里只留 fileId */
export async function uploadFile(file: File): Promise<UploadedFile> {
  const res = await apiFetch('/api/files', {
    method: 'POST',
    headers: {
      'x-file-name': encodeURIComponent(file.name || 'file'),
      'x-file-mime': file.type || 'application/octet-stream',
    },
    body: file,
  });
  const body = (await res.json().catch(() => ({}))) as { data?: UploadedFile; error?: string };
  if (!res.ok || !body.data) throw new Error(body.error || `上传失败 ${res.status}`);
  return body.data;
}

/** 远端文件：让本机去对方机器拉一份回来（异步任务，进度走事件总线 file.progress / file.done / file.failed） */
export async function startPullFile(input: {
  fileId: string;
  name?: string;
  size?: number;
  mime?: string;
  host?: string;
  port?: number;
  token?: string;
  /** 回源地址缺失时，由服务端按会话里保存的 P2P 对端地址兜底 */
  conversationId?: string;
}): Promise<{ jobId: string }> {
  const res = await apiFetch('/api/p2p/pull-file', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { jobId: string }; error?: string };
  if (!res.ok || !body.data?.jobId) throw new Error(body.error || `接收失败 ${res.status}`);
  return body.data;
}

/** 本机文件的落盘路径（保存时直接复制，不把大文件读进渲染进程） */
export async function fileLocalPath(id: string): Promise<{ path: string; name: string }> {
  const r = await getJson<{ data: { path: string; name: string } }>(`/api/files/${id}/local-path`);
  return r.data;
}

export function fileUrl(id: string): string {
  return apiUrl(`/api/files/${id}`);
}
