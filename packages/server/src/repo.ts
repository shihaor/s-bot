import { createHash } from 'node:crypto';
import { db } from './db.js';
import { broadcast } from './events.js';
import { decryptSecret, encryptSecret } from './secrets.js';
import {
  manifestFromAgent,
  normalizeAgentActivity,
  normalizeAgentIntervalSecs,
  normalizeAgentOwner,
  normalizeAgentReplyLength,
  normalizeAgentManifest,
  normalizeAgentSpeakingStyle,
  normalizeAgentTone,
  normalizeAgentVersion,
  normalizeGreeting,
  normalizeModelParams,
  normalizeStarterQuestions,
  type AgentManifest,
} from './agentSchema.js';
import { normalizeTaskCategory } from './taskCategory.js';
import type {
  Agent, AgentActivity, AgentModelParams, AgentReplyLength, AgentSpeakingStyle, AgentTone,
  Conversation, GroupWorkflow, Member, Message, ModelInfo, Task,
} from '@sbot/shared';

const mapAgent = (r: any): Agent => ({
  id: r.id,
  name: r.name,
  role: r.role,
  color: r.color,
  initial: r.initial,
  avatar: r.avatar ?? '',
  modelId: r.model_id ?? null,
  routeMode: r.route_mode === 'auto' ? 'auto' : 'bound',
  systemPrompt: r.system_prompt ?? '',
  description: r.description ?? '',
  greeting: normalizeGreeting(r.greeting),
  starterQuestions: (() => {
    try { return normalizeStarterQuestions(JSON.parse(r.starter_questions || '[]')); } catch { return []; }
  })(),
  speakingStyle: normalizeAgentSpeakingStyle(r.speaking_style),
  replyLength: normalizeAgentReplyLength(r.reply_length),
  tone: normalizeAgentTone(r.tone),
  defaultActivity: normalizeAgentActivity(r.default_activity),
  defaultIntervalSecs: normalizeAgentIntervalSecs(r.default_interval_secs),
  subagents: r.subagents !== 0,
  modelParams: (() => {
    try { return normalizeModelParams(JSON.parse(r.model_params || '{}')); } catch { return {}; }
  })(),
  visibility: r.visibility ?? 'team',
  ownerId: r.owner_id ?? null,
  tools: JSON.parse(r.tools || '{}'),
  skills: JSON.parse(r.skills || '[]'),
  kbIds: JSON.parse(r.kb_ids || '[]'),
  group: r.agent_group ?? '',
  tags: JSON.parse(r.tags || '[]'),
  shared: !!r.shared,
  shareMemory: r.share_memory !== 0,
  version: r.agent_version ?? '1.0.0',
  owner: r.owner ?? '',
  manifest: (() => {
    try { return r.manifest ? JSON.parse(r.manifest) : null; } catch { return null; }
  })(),
  originAgentId: r.origin_agent_id ?? '',
  originInstanceId: r.origin_instance_id ?? '',
  originOwner: r.origin_owner ?? '',
  createdAt: r.created_at,
});

const mapMessage = (r: any): Message => ({
  id: r.id,
  conversationId: r.conversation_id,
  authorType: r.author_type,
  authorId: r.author_id ?? null,
  authorName: r.author_name ?? null,
  authorColor: r.author_color ?? null,
  authorInitial: r.author_initial ?? null,
  role: r.role,
  text: r.text,
  parts: JSON.parse(r.parts || '[]'),
  modelId: r.model_id ?? null,
  status: r.status,
  createdAt: r.created_at,
});

export function listAgents(): Agent[] {
  return db.prepare('SELECT * FROM agents ORDER BY created_at ASC').all().map(mapAgent);
}

export function getAgent(id: string): Agent | null {
  const row = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as any;
  return row ? mapAgent(row) : null;
}

function membersOf(conversationId: string): Member[] {
  const rows = db
    .prepare(
      `SELECT m.conversation_id, m.member_type, m.member_id, m.muted, m.activity, m.interval_secs,
              COALESCE(a.name, NULLIF(h.remark, ''), h.name, m.member_id) AS name,
              COALESCE(a.role, h.role, '') AS role,
              COALESCE(a.color, h.color, '#6B7385') AS color,
              COALESCE(a.initial, h.initial, '人') AS initial,
              COALESCE(NULLIF(a.avatar, ''), NULLIF(h.avatar, ''), '') AS avatar
         FROM conversation_members m
         LEFT JOIN agents a ON a.id = m.member_id
         LEFT JOIN humans h ON h.id = m.member_id
        WHERE m.conversation_id = ?
        ORDER BY m.rowid ASC`,
    )
    .all(conversationId) as any[];

  return rows.map((r) => ({
    conversationId: r.conversation_id,
    memberId: r.member_id,
    memberType: r.member_type,
    name: r.name,
    role: r.role,
    color: r.color,
    initial: r.initial,
    avatar: r.avatar || '',
    muted: !!r.muted,
    activity: r.activity === 'mention' || r.activity === 'interval' ? r.activity : 'realtime',
    intervalSecs: Number(r.interval_secs) || 30,
    online: true,
  }));
}

function lastMessageOf(conversationId: string) {
  const r = db
    .prepare(
      'SELECT text, author_type, author_id, author_name, created_at FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 1',
    )
    .get(conversationId) as any;
  if (!r || !r.text) return null;
  let authorName = '未知';
  if (r.author_type === 'agent' && r.author_id) authorName = getAgent(r.author_id)?.name ?? '智能体';
  else if (r.author_type === 'human') authorName = r.author_name ?? getHuman(r.author_id ?? '')?.name ?? '同事';
  else if (r.author_type === 'system') authorName = '系统';
  return { text: r.text, authorName, at: r.created_at };
}

const mapConversation = (r: any, withMembers = true): Conversation => ({
  id: r.id,
  type: r.type,
  title: r.title,
  modelId: r.model_id ?? null,
  pinned: !!r.pinned,
  muted: !!r.muted,
  autoReply: r.auto_reply === undefined ? true : !!r.auto_reply,
  supModel: r.sup_model ?? null,
  maxTurns: r.max_turns ?? 0,
  permissionMode: r.permission_mode === 'auto-edit' || r.permission_mode === 'full' ? r.permission_mode : 'supervised',
  maxHumans: r.max_humans === undefined || r.max_humans === null ? 10 : Math.max(0, Number(r.max_humans) || 0),
  discussionMode: r.discussion_mode === 'free' ? 'free' : 'workflow',
  workflowDone: !!r.workflow_done,
  p2pGroupId: r.p2p_group_id ?? null,
  p2pHostId: r.p2p_host_id ?? null,
  p2pPeerCount: (() => {
    try {
      const peers = JSON.parse(r.p2p_peers ?? '[]');
      return Array.isArray(peers) ? peers.length : 0;
    } catch {
      return 0;
    }
  })(),
  workspaceDir: r.workspace_dir ?? '',
  cloneOfAgentId: r.clone_of_agent_id ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  members: withMembers ? membersOf(r.id) : [],
  lastMessage: lastMessageOf(r.id),
});

export function listConversations(): Conversation[] {
  const rows = db
    .prepare('SELECT * FROM conversations ORDER BY pinned DESC, updated_at DESC')
    .all() as any[];
  return rows.map((r) => mapConversation(r));
}

export function getConversation(id: string): Conversation | null {
  const row = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as any;
  return row ? mapConversation(row) : null;
}

/** 会话绑定的外部代码目录（空 = 用默认工作区） */
export function conversationWorkspaceDir(id: string): string {
  const row = db.prepare('SELECT workspace_dir FROM conversations WHERE id = ?').get(id) as { workspace_dir?: string } | undefined;
  return String(row?.workspace_dir ?? '').trim();
}

/** 绑定/解绑外部代码目录；解绑传空串 */
export function setConversationWorkspaceDir(id: string, dir: string): void {
  db.prepare('UPDATE conversations SET workspace_dir = ?, updated_at = ? WHERE id = ?').run(dir, Date.now(), id);
}

/** 换工作区后要让执行引擎重新开会话：清掉这个会话里所有智能体的引擎会话记录 */
export function resetAgentSessions(conversationId: string): number {
  const r = db.prepare('DELETE FROM agent_sessions WHERE conversation_id = ?').run(conversationId);
  return Number(r.changes ?? 0);
}

export function listMessages(conversationId: string, limit = 200): Message[] {
  const rows = db
    .prepare(
      'SELECT * FROM (SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?) ORDER BY created_at ASC',
    )
    .all(conversationId, limit) as any[];
  return rows.map(mapMessage);
}

/** 智能体记忆统计：有效私聊消息总数 + 跨会话会带入的最近消息 ID */
export function agentMemoryMeta(conversationId: string, crossLimit = 6): { total: number; crossIds: string[] } {
  const totalRow = db
    .prepare(
      "SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ? AND status = 'done' AND role IN ('user','assistant') AND author_type != 'system'",
    )
    .get(conversationId) as { n?: number } | undefined;
  const crossRows = db
    .prepare(
      "SELECT id FROM messages WHERE conversation_id = ? AND status = 'done' AND role IN ('user','assistant') AND author_type != 'system' ORDER BY created_at DESC, rowid DESC LIMIT ?",
    )
    .all(conversationId, crossLimit) as Array<{ id: string }>;
  return { total: Number(totalRow?.n ?? 0), crossIds: crossRows.map((r) => r.id).reverse() };
}

/** 智能体记忆检索：按关键词搜索私聊里保存的用户/智能体消息（空格分隔多个关键词，需全部命中） */
export function searchAgentMemoryMessages(conversationId: string, q: string, limit = 500): Message[] {
  const terms = String(q ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 6);
  if (!terms.length) return [];
  const where = terms.map(() => "(text LIKE ? ESCAPE '\\')").join(' AND ');
  const params = terms.map((t) => `%${t.replace(/[\\%_]/g, (s) => '\\' + s)}%`);
  const rows = db
    .prepare(
      `SELECT * FROM messages WHERE conversation_id = ? AND status = 'done' AND role IN ('user','assistant') AND author_type != 'system' AND ${where} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    )
    .all(conversationId, ...params, limit) as any[];
  return rows.reverse().map(mapMessage);
}

/** 对话回退：保留 messageId 及之前的消息，删除之后的全部消息 */
export function rewindMessages(conversationId: string, messageId: string): { deleted: number; kept: number } | null {
  const rows = db
    .prepare('SELECT id FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC')
    .all(conversationId) as Array<{ id: string }>;
  const idx = rows.findIndex((r) => r.id === messageId);
  if (idx < 0) return null;
  const keep = new Set(rows.slice(0, idx + 1).map((r) => r.id));
  const toDelete = rows.slice(idx + 1).map((r) => r.id);
  const del = db.prepare('DELETE FROM messages WHERE conversation_id = ? AND id = ?');
  for (const id of toDelete) {
    if (!keep.has(id)) del.run(conversationId, id);
  }
  return { deleted: toDelete.length, kept: keep.size };
}

/* ---------- 全局搜索（会话标题 + 消息正文） ---------- */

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
  lastMessage: { text: string; authorName: string; at: number } | null;
}

export interface GlobalSearchResult {
  conversations: GlobalSearchConversation[];
  messages: GlobalSearchMessage[];
}

function searchSnippet(text: string, query: string, radius = 70): string {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  const idx = flat.toLowerCase().indexOf(query.toLowerCase());
  if (idx < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, idx - radius);
  const end = Math.min(flat.length, idx + query.length + radius);
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`;
}

export function searchAll(query: string, opts?: { conversationId?: string | null; limit?: number }): GlobalSearchResult {
  const q = String(query ?? '').trim();
  if (!q) return { conversations: [], messages: [] };
  const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  const limit = Math.min(100, Math.max(1, opts?.limit ?? 40));
  const scopeConv = String(opts?.conversationId ?? '').trim();

  const msgRows = (scopeConv
    ? db.prepare(
        `SELECT m.*, c.title AS conversation_title
         FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE m.conversation_id = ? AND m.text LIKE ? ESCAPE '\\'
         ORDER BY m.created_at DESC LIMIT ?`,
      ).all(scopeConv, like, limit)
    : db.prepare(
        `SELECT m.*, c.title AS conversation_title
         FROM messages m JOIN conversations c ON c.id = m.conversation_id
         WHERE m.text LIKE ? ESCAPE '\\'
         ORDER BY m.created_at DESC LIMIT ?`,
      ).all(like, limit)) as any[];

  const messages: GlobalSearchMessage[] = msgRows.map((r) => ({
    id: String(r.id),
    conversationId: String(r.conversation_id),
    conversationTitle: String(r.conversation_title ?? ''),
    authorType: String(r.author_type ?? ''),
    authorName: r.author_name ? String(r.author_name) : null,
    authorColor: r.author_color ? String(r.author_color) : null,
    authorInitial: r.author_initial ? String(r.author_initial) : null,
    role: String(r.role ?? ''),
    snippet: searchSnippet(String(r.text ?? ''), q),
    createdAt: Number(r.created_at ?? 0),
  }));

  let conversations: GlobalSearchConversation[] = [];
  if (!scopeConv) {
    const convRows = db.prepare(
      `SELECT c.id, c.title, c.type, c.updated_at FROM conversations c
       WHERE c.title LIKE ? ESCAPE '\\'
          OR EXISTS (SELECT 1 FROM messages m WHERE m.conversation_id = c.id AND m.text LIKE ? ESCAPE '\\')
       ORDER BY c.updated_at DESC LIMIT 20`,
    ).all(like, like) as any[];
    conversations = convRows.map((r) => {
      const title = String(r.title ?? '');
      let snippet = '';
      if (!title.toLowerCase().includes(q.toLowerCase())) {
        const hit = db.prepare(
          `SELECT text FROM messages WHERE conversation_id = ? AND text LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 1`,
        ).get(String(r.id), like) as { text?: string } | undefined;
        snippet = searchSnippet(String(hit?.text ?? ''), q);
      }
      return {
        id: String(r.id),
        title,
        type: String(r.type ?? ''),
        updatedAt: Number(r.updated_at ?? 0),
        snippet,
        lastMessage: lastMessageOf(String(r.id)),
      };
    });
  }
  return { conversations, messages };
}

/** 智能体的跨会话记忆：取它在私聊（或最近一个其它会话）里的最近发言 */
export function agentCrossMemory(agentId: string, excludeConvId: string, limit = 6): Message[] {
  const dm = db
    .prepare(
      `SELECT c.id FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id
       WHERE c.type = 'dm' AND cm.member_type = 'agent' AND cm.member_id = ? AND c.id != ?
         AND (c.clone_of_agent_id IS NULL OR c.clone_of_agent_id = '')
       ORDER BY c.updated_at DESC LIMIT 1`,
    )
    .get(agentId, excludeConvId) as { id: string } | undefined;
  if (!dm) return [];
  return listMessages(dm.id, 20)
    .filter((m) => m.status === 'done' && (m.role === 'user' || m.role === 'assistant'))
    .slice(-limit);
}

/** 智能体在某个会话里最后一次发言的时间戳（0 表示没发过），用于「间隔」活跃度的冷却判断 */
export function lastAgentMessageAt(conversationId: string, agentId: string): number {
  const row = db
    .prepare("SELECT MAX(created_at) AS at FROM messages WHERE conversation_id = ? AND author_id = ? AND author_type = 'agent'")
    .get(conversationId, agentId) as { at: number | null } | undefined;
  return Number(row?.at ?? 0);
}

let seq = 0;
export function addMessage(input: {
  id?: string;
  conversationId: string;
  authorType: Message['authorType'];
  authorId: string | null;
  authorName?: string | null;
  authorColor?: string | null;
  authorInitial?: string | null;
  role: Message['role'];
  text: string;
  modelId?: string | null;
  status?: Message['status'];
  parts?: unknown[];
  createdAt?: number;
}): Message {
  const id = input.id ?? `msg_${Date.now().toString(36)}_${(seq++).toString(36)}`;
  const createdAt = input.createdAt ?? Date.now();
  db.prepare(
    `INSERT INTO messages (id, conversation_id, author_type, author_id, author_name, author_color, author_initial, role, text, parts, model_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.conversationId,
    input.authorType,
    input.authorId,
    input.authorName ?? null,
    input.authorColor ?? null,
    input.authorInitial ?? null,
    input.role,
    input.text,
    JSON.stringify(input.parts ?? []),
    input.modelId ?? null,
    input.status ?? 'done',
    createdAt,
  );
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Math.max(createdAt, Date.now()), input.conversationId);
  broadcast(
    'message',
    {
      id,
      conversationId: input.conversationId,
      authorType: input.authorType,
      authorId: input.authorId,
      authorName: input.authorName ?? null,
      authorColor: input.authorColor ?? null,
      authorInitial: input.authorInitial ?? null,
      role: input.role,
      text: input.text,
      parts: input.parts ?? [],
      modelId: input.modelId ?? null,
      status: input.status ?? 'done',
      createdAt,
    },
    input.conversationId,
  );
  return {
    id,
    conversationId: input.conversationId,
    authorType: input.authorType,
    authorId: input.authorId,
    authorName: input.authorName ?? null,
    authorColor: input.authorColor ?? null,
    authorInitial: input.authorInitial ?? null,
    role: input.role,
    text: input.text,
    parts: input.parts ?? [],
    modelId: input.modelId ?? null,
    status: input.status ?? 'done',
    createdAt,
  };
}

/** P2P 消息可能重复到达，落库前先查一下 */
export function messageExists(id: string): boolean {
  return !!db.prepare('SELECT 1 FROM messages WHERE id = ?').get(id);
}

export function createAgent(input: {
  name: string;
  role: string;
  color: string;
  initial: string;
  avatar?: string;
  systemPrompt: string;
  description?: string;
  greeting?: string;
  starterQuestions?: string[];
  speakingStyle?: AgentSpeakingStyle;
  replyLength?: AgentReplyLength;
  tone?: AgentTone;
  defaultActivity?: AgentActivity;
  defaultIntervalSecs?: number;
  subagents?: boolean;
  modelParams?: AgentModelParams;
  visibility?: 'team' | 'private';
  tools?: { read?: boolean; web?: boolean; shell?: boolean };
  modelId?: string | null;
  skills: string[];
  kbIds?: string[];
  ownerId?: string | null;
  group?: string;
  tags?: string[];
  shared?: boolean;
  shareMemory?: boolean;
  version?: string;
  owner?: string;
  manifest?: Record<string, unknown> | null;
  originAgentId?: string;
  originInstanceId?: string;
  originOwner?: string;
}): Agent {
  // 加随机后缀，避免同一毫秒批量创建（例如插件自带多个智能体模板）时 ID 冲突
  const id = `ag_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO agents (id, name, role, color, initial, avatar, model_id, system_prompt, description, visibility, tools, skills, kb_ids, owner_id, agent_group, tags, shared, share_memory, created_at, route_mode, agent_version, owner, manifest, origin_agent_id, origin_instance_id, origin_owner, greeting, starter_questions, speaking_style, reply_length, tone, default_activity, default_interval_secs, subagents, model_params) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.name,
    input.role,
    input.color,
    input.initial,
    input.avatar ?? '',
    input.modelId ?? null,
    input.systemPrompt,
    input.description ?? '',
    input.visibility ?? 'team',
    JSON.stringify(input.tools ?? {}),
    JSON.stringify(input.skills),
    JSON.stringify(input.kbIds ?? []),
    input.ownerId ?? null,
    input.group ?? '',
    JSON.stringify(input.tags ?? []),
    input.shared ? 1 : 0,
    input.shareMemory === false ? 0 : 1,
    createdAt,
    input.manifest ? ((input.manifest as any).capabilities?.model?.mode === 'auto' ? 'auto' : 'bound') : 'bound',
    normalizeAgentVersion(input.version),
    normalizeAgentOwner(input.owner),
    input.manifest ? JSON.stringify(input.manifest) : '',
    input.originAgentId ?? '',
    input.originInstanceId ?? '',
    input.originOwner ?? '',
    normalizeGreeting(input.greeting),
    JSON.stringify(normalizeStarterQuestions(input.starterQuestions)),
    normalizeAgentSpeakingStyle(input.speakingStyle),
    normalizeAgentReplyLength(input.replyLength),
    normalizeAgentTone(input.tone),
    normalizeAgentActivity(input.defaultActivity),
    normalizeAgentIntervalSecs(input.defaultIntervalSecs),
    input.subagents === false ? 0 : 1,
    JSON.stringify(normalizeModelParams(input.modelParams)),
  );
  return getAgent(id)!;
}

export function updateAgent(
  id: string,
  patch: {
    name?: string;
    role?: string;
    color?: string;
    initial?: string;
    avatar?: string;
    systemPrompt?: string;
    description?: string;
    greeting?: string;
    starterQuestions?: string[];
    speakingStyle?: AgentSpeakingStyle;
    replyLength?: AgentReplyLength;
    tone?: AgentTone;
    defaultActivity?: AgentActivity;
    defaultIntervalSecs?: number;
    subagents?: boolean;
    modelParams?: AgentModelParams;
    visibility?: 'team' | 'private';
    tools?: { read?: boolean; web?: boolean; shell?: boolean };
    modelId?: string | null;
    routeMode?: 'bound' | 'auto';
    skills?: string[];
    kbIds?: string[];
    group?: string;
    tags?: string[];
    shared?: boolean;
    shareMemory?: boolean;
    version?: string;
    owner?: string;
    manifest?: Record<string, unknown> | null;
  },
): void {
  const map: Record<string, unknown> = {
    name: patch.name,
    role: patch.role,
    color: patch.color,
    initial: patch.initial,
    avatar: patch.avatar,
    system_prompt: patch.systemPrompt,
    description: patch.description,
    greeting: patch.greeting === undefined ? undefined : normalizeGreeting(patch.greeting),
    starter_questions: patch.starterQuestions === undefined ? undefined : JSON.stringify(normalizeStarterQuestions(patch.starterQuestions)),
    speaking_style: patch.speakingStyle === undefined ? undefined : normalizeAgentSpeakingStyle(patch.speakingStyle),
    reply_length: patch.replyLength === undefined ? undefined : normalizeAgentReplyLength(patch.replyLength),
    tone: patch.tone === undefined ? undefined : normalizeAgentTone(patch.tone),
    default_activity: patch.defaultActivity === undefined ? undefined : normalizeAgentActivity(patch.defaultActivity),
    default_interval_secs: patch.defaultIntervalSecs === undefined ? undefined : normalizeAgentIntervalSecs(patch.defaultIntervalSecs),
    subagents: patch.subagents === undefined ? undefined : (patch.subagents ? 1 : 0),
    model_params: patch.modelParams === undefined ? undefined : JSON.stringify(normalizeModelParams(patch.modelParams)),
    visibility: patch.visibility,
    tools: patch.tools === undefined ? undefined : JSON.stringify(patch.tools),
    model_id: patch.modelId,
    route_mode: patch.routeMode,
    agent_version: patch.version === undefined ? undefined : normalizeAgentVersion(patch.version),
    owner: patch.owner === undefined ? undefined : normalizeAgentOwner(patch.owner),
    manifest: patch.manifest === undefined ? undefined : (patch.manifest ? JSON.stringify(patch.manifest) : ''),
    skills: patch.skills === undefined ? undefined : JSON.stringify(patch.skills),
    kb_ids: patch.kbIds === undefined ? undefined : JSON.stringify(patch.kbIds),
    agent_group: patch.group,
    tags: patch.tags === undefined ? undefined : JSON.stringify(patch.tags),
    shared: patch.shared === undefined ? undefined : (patch.shared ? 1 : 0),
    share_memory: patch.shareMemory === undefined ? undefined : (patch.shareMemory ? 1 : 0),
  };
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [col, val] of Object.entries(map)) {
    if (val !== undefined) {
      fields.push(`${col} = ?`);
      values.push(val as string | number | null);
    }
  }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE agents SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteAgent(id: string): void {
  const clones = db.prepare('SELECT id FROM conversations WHERE clone_of_agent_id = ?').all(id) as Array<{ id: string }>;
  for (const c of clones) {
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(c.id);
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(c.id);
    db.prepare('DELETE FROM agent_sessions WHERE conversation_id = ?').run(c.id);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(c.id);
  }
  db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  db.prepare('DELETE FROM conversation_members WHERE member_id = ?').run(id);
}

/* ---------- 智能体结构化定义版本 ---------- */

export interface AgentVersion {
  id: string;
  agentId: string;
  version: string;
  manifest: Record<string, unknown>;
  configHash: string;
  config: Record<string, unknown>;
  parentVersionId: string;
  status: string;
  source: string;
  note: string;
  author: string;
  createdAt: number;
}

export function addAgentVersion(input: {
  agentId: string;
  version: string;
  manifest: Record<string, unknown>;
  configHash?: string;
  config?: Record<string, unknown>;
  parentVersionId?: string;
  status?: string;
  source?: string;
  note?: string;
  author?: string;
}): AgentVersion {
  const id = `agv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT INTO agent_versions
      (id, agent_id, version, manifest, config_hash, config_json, parent_version_id, status, source, note, author, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.agentId,
    input.version,
    JSON.stringify(input.manifest),
    input.configHash ?? '',
    input.config ? JSON.stringify(input.config) : '',
    input.parentVersionId ?? '',
    input.status ?? 'released',
    input.source ?? 'manual',
    input.note ?? '',
    input.author ?? '',
    Date.now(),
  );
  return getAgentVersion(id)!;
}

export function getAgentVersion(id: string): AgentVersion | null {
  const r = db.prepare('SELECT * FROM agent_versions WHERE id = ?').get(id) as any;
  if (!r) return null;
  return {
    id: r.id,
    agentId: r.agent_id,
    version: r.version,
    manifest: (() => { try { return JSON.parse(r.manifest || '{}'); } catch { return {}; } })(),
    configHash: r.config_hash ?? '',
    config: (() => { try { return r.config_json ? JSON.parse(r.config_json) : {}; } catch { return {}; } })(),
    parentVersionId: r.parent_version_id ?? '',
    status: r.status ?? 'released',
    source: r.source ?? 'manual',
    note: r.note ?? '',
    author: r.author ?? '',
    createdAt: r.created_at,
  };
}

export function listAgentVersions(agentId: string): AgentVersion[] {
  return (db.prepare('SELECT id FROM agent_versions WHERE agent_id = ? ORDER BY created_at DESC').all(agentId) as Array<{ id: string }>)
    .map((r) => getAgentVersion(r.id)!)
    .filter(Boolean);
}

export function setAgentVersionStatus(id: string, status: string): void {
  db.prepare('UPDATE agent_versions SET status = ? WHERE id = ?').run(status, id);
}

/** 稳定序列化（对象 key 排序），用于计算配置指纹 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** 生成智能体完整配置快照：结构化定义 + systemPrompt + 模型配置 + 技能版本 + 工具/知识库/约束 */
export function buildAgentSnapshot(agent: Agent): { manifest: AgentManifest; config: Record<string, unknown>; hash: string } {
  const manifest = manifestFromAgent(agent as unknown as Parameters<typeof manifestFromAgent>[0]);
  const model = agent.modelId ? getModel(agent.modelId) : null;
  const skillIds = manifest.capabilities.skills ?? [];
  const skills = skillIds.map((id) => {
    const latest = listSkillVersions(id)[0];
    return { id, version: latest?.version ?? '' };
  });
  const config: Record<string, unknown> = {
    manifest,
    systemPrompt: manifest.prompt.system,
    model: model
      ? { id: model.id, name: model.name, model: model.model, baseUrl: model.baseUrl, tools: model.tools, inputPrice: model.inputPrice ?? 0, outputPrice: model.outputPrice ?? 0 }
      : null,
    routeMode: agent.routeMode === 'auto' ? 'auto' : 'bound',
    skills,
    tools: agent.tools ?? {},
    kbIds: agent.kbIds ?? [],
    greeting: agent.greeting ?? '',
    starterQuestions: agent.starterQuestions ?? [],
    speakingStyle: agent.speakingStyle ?? 'balanced',
    replyLength: agent.replyLength ?? 'medium',
    tone: agent.tone ?? 'neutral',
    defaultActivity: agent.defaultActivity ?? 'realtime',
    defaultIntervalSecs: agent.defaultIntervalSecs ?? 30,
    subagents: agent.subagents !== false,
    modelParams: normalizeModelParams(agent.modelParams),
    version: agent.version ?? '1.0.0',
    owner: agent.owner ?? '',
    visibility: agent.visibility,
    group: agent.group ?? '',
    tags: agent.tags ?? [],
  };
  const hash = createHash('sha256').update(stableStringify(config)).digest('hex');
  return { manifest, config, hash };
}

export interface AgentRelease {
  id: string;
  agentId: string;
  versionId: string;
  fromVersionId: string;
  action: string;
  actor: string;
  reason: string;
  createdAt: number;
}

export function addAgentRelease(input: {
  agentId: string;
  versionId: string;
  fromVersionId?: string;
  action?: string;
  actor?: string;
  reason?: string;
}): AgentRelease {
  const id = `agr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO agent_releases (id, agent_id, version_id, from_version_id, action, actor, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, input.agentId, input.versionId, input.fromVersionId ?? '', input.action ?? 'release', input.actor ?? '', input.reason ?? '', createdAt);
  return { id, agentId: input.agentId, versionId: input.versionId, fromVersionId: input.fromVersionId ?? '', action: input.action ?? 'release', actor: input.actor ?? '', reason: input.reason ?? '', createdAt };
}

export function listAgentReleases(agentId: string, limit = 30): AgentRelease[] {
  return (db.prepare('SELECT * FROM agent_releases WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?').all(agentId, limit) as any[]).map((r) => ({
    id: r.id,
    agentId: r.agent_id,
    versionId: r.version_id,
    fromVersionId: r.from_version_id ?? '',
    action: r.action,
    actor: r.actor ?? '',
    reason: r.reason ?? '',
    createdAt: r.created_at,
  }));
}

/**
 * 在每次「生效」的变更后记录版本：
 * - 配置指纹相同的重复保存不生成新版本
 * - 新版本为 released 时，旧 released 版本自动归档
 * - 同时写入发布/回滚审计事件
 */
export function recordAgentVersion(agentId: string, opts: {
  note?: string;
  author?: string;
  source?: string;
  status?: string;
  parentVersionId?: string;
  action?: string;
  fromVersionId?: string;
  reason?: string;
  actor?: string;
  manifestOverride?: AgentManifest;
  configOverride?: Record<string, unknown>;
  hashOverride?: string;
} = {}): AgentVersion | null {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const snap = buildAgentSnapshot(agent);
  const manifest = opts.manifestOverride ?? snap.manifest;
  const config = opts.configOverride ?? snap.config;
  const hash = opts.hashOverride ?? snap.hash;
  const status = opts.status ?? 'released';
  const all = listAgentVersions(agentId);
  const latestReleased = all.find((v) => v.status === 'released') ?? null;
  const latestAny = all[0] ?? null;
  if (status === 'released' && latestReleased && latestReleased.configHash === hash) {
    return latestReleased;
  }
  const parentVersionId = opts.parentVersionId ?? (status === 'candidate' || status === 'draft' ? latestReleased?.id ?? latestAny?.id ?? '' : latestReleased?.id ?? '');
  if (status === 'released') {
    db.prepare("UPDATE agent_versions SET status = 'archived' WHERE agent_id = ? AND status = 'released'").run(agentId);
  }
  const version = addAgentVersion({
    agentId,
    version: manifest.basic.version || '1.0.0',
    manifest: manifest as unknown as Record<string, unknown>,
    configHash: hash,
    config,
    parentVersionId,
    status,
    source: opts.source ?? 'manual',
    note: opts.note ?? '',
    author: opts.author ?? '',
  });
  if (status === 'released') {
    addAgentRelease({
      agentId,
      versionId: version.id,
      fromVersionId: opts.fromVersionId ?? latestReleased?.id ?? '',
      action: opts.action ?? 'release',
      actor: opts.actor ?? opts.author ?? '',
      reason: opts.reason ?? opts.note ?? '',
    });
  }
  return version;
}

/** 应用某个历史/候选版本到线上并生成新的 released 版本（回滚 / 发布候选版本共用） */
export function applyAgentManifestVersion(agentId: string, versionId: string, opts: {
  action: 'release' | 'rollback';
  actor?: string;
  reason?: string;
  note?: string;
}): { agent: Agent; version: AgentVersion } | null {
  const agent = getAgent(agentId);
  const v = getAgentVersion(versionId);
  if (!agent || !v || v.agentId !== agentId) return null;
  const m = normalizeAgentManifest(v.manifest);
  const prev = listAgentVersions(agentId).find((x) => x.status === 'released') ?? null;
  // 把快照里的 prompt.system 回写到 agents.manifest 和 system_prompt
  updateAgent(agentId, {
    name: m.basic.name,
    role: m.basic.role,
    description: m.basic.description ?? '',
    color: m.basic.color,
    initial: m.basic.initial ?? m.basic.name.slice(0, 1),
    systemPrompt: m.prompt.system,
    skills: m.capabilities.skills ?? [],
    tools: m.capabilities.tools ?? { read: true, web: false, shell: true },
    kbIds: m.capabilities.kbIds ?? [],
    modelId: m.capabilities.model?.modelId ?? null,
    routeMode: m.capabilities.model?.mode === 'auto' ? 'auto' : 'bound',
    greeting: m.presentation.greeting,
    starterQuestions: m.presentation.starterQuestions,
    speakingStyle: m.behavior.speakingStyle,
    replyLength: m.behavior.replyLength,
    tone: m.behavior.tone,
    defaultActivity: m.behavior.defaultActivity,
    defaultIntervalSecs: m.behavior.defaultIntervalSecs,
    subagents: m.behavior.subagents,
    modelParams: m.behavior.modelParams,
    version: m.basic.version,
    owner: agent.owner || m.basic.owner || '',
    manifest: m as unknown as Record<string, unknown>,
  });
  const next = getAgent(agentId)!;
  const snap = buildAgentSnapshot(next);
  // 候选版本直接沿用原版本行并标为 released；回滚/发布历史版本生成新的 released 版本行
  if (v.status === 'candidate' || v.status === 'draft') {
    db.prepare("UPDATE agent_versions SET status = 'archived' WHERE agent_id = ? AND status = 'released'").run(agentId);
    db.prepare("UPDATE agent_versions SET status = 'released', manifest = ?, config_hash = ?, config_json = ?, note = CASE WHEN note = '' THEN ? ELSE note END WHERE id = ?")
      .run(JSON.stringify(snap.manifest), snap.hash, JSON.stringify(snap.config), opts.note ?? '', v.id);
    addAgentRelease({
      agentId,
      versionId: v.id,
      fromVersionId: prev?.id ?? '',
      action: opts.action,
      actor: opts.actor ?? '',
      reason: opts.reason ?? opts.note ?? '',
    });
    return { agent: next, version: getAgentVersion(v.id)! };
  }
  const saved = recordAgentVersion(agentId, {
    note: opts.note ?? (opts.action === 'rollback' ? `回滚到 ${v.version}` : `发布 ${v.version}`),
    author: opts.actor ?? (opts.action === 'rollback' ? 'rollback' : 'release'),
    source: opts.action === 'rollback' ? 'rollback' : 'manual',
    status: 'released',
    action: opts.action,
    fromVersionId: prev?.id ?? '',
    reason: opts.reason ?? opts.note ?? '',
    actor: opts.actor ?? '',
    parentVersionId: prev?.id ?? '',
  })!;
  return { agent: next, version: saved };
}

/** 直接为 AI 优化方案创建候选版本（不改动线上智能体配置） */
export function createCandidateAgentVersion(agentId: string, candidateManifest: AgentManifest, opts: {
  note?: string;
  author?: string;
  source?: string;
  originalVersionId: string;
}): AgentVersion | null {
  const agent = getAgent(agentId);
  if (!agent) return null;
  // 用候选 manifest 合成快照配置（不写 agents 表）
  const fakeAgent: Agent = {
    ...agent,
    name: candidateManifest.basic.name,
    role: candidateManifest.basic.role,
    description: candidateManifest.basic.description ?? '',
    systemPrompt: candidateManifest.prompt.system,
    skills: candidateManifest.capabilities.skills ?? [],
    tools: candidateManifest.capabilities.tools ?? agent.tools,
    kbIds: candidateManifest.capabilities.kbIds ?? [],
    modelId: candidateManifest.capabilities.model?.modelId ?? null,
    routeMode: candidateManifest.capabilities.model?.mode === 'auto' ? 'auto' : 'bound',
    greeting: candidateManifest.presentation.greeting,
    starterQuestions: candidateManifest.presentation.starterQuestions,
    speakingStyle: candidateManifest.behavior.speakingStyle,
    replyLength: candidateManifest.behavior.replyLength,
    tone: candidateManifest.behavior.tone,
    defaultActivity: candidateManifest.behavior.defaultActivity,
    defaultIntervalSecs: candidateManifest.behavior.defaultIntervalSecs,
    subagents: candidateManifest.behavior.subagents,
    modelParams: candidateManifest.behavior.modelParams,
    version: candidateManifest.basic.version,
    owner: candidateManifest.basic.owner ?? '',
    manifest: candidateManifest as unknown as Record<string, unknown>,
  };
  const snap = buildAgentSnapshot(fakeAgent);
  const candidate = addAgentVersion({
    agentId,
    version: candidateManifest.basic.version || '1.0.0',
    manifest: candidateManifest as unknown as Record<string, unknown>,
    configHash: snap.hash,
    config: snap.config,
    parentVersionId: opts.originalVersionId,
    status: 'candidate',
    source: opts.source ?? 'ai',
    note: opts.note ?? '',
    author: opts.author ?? 'ai',
  });
  return candidate;
}

/* ---------- 智能体反馈（人工采纳 / 打回 / 返工信号） ---------- */

export interface AgentFeedback {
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

export function addAgentFeedback(input: {
  agentId: string;
  rating: 'adopt' | 'reject' | 'rework';
  note?: string;
  source?: string;
  conversationId?: string;
  messageId?: string;
  taskId?: string;
}): AgentFeedback | null {
  if (!input.agentId || !getAgent(input.agentId)) return null;
  const rating = input.rating === 'reject' ? 'reject' : input.rating === 'rework' ? 'rework' : 'adopt';
  const id = `agf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO agent_feedback (id, agent_id, rating, note, source, conversation_id, message_id, task_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(id, input.agentId, rating, input.note ?? '', input.source ?? 'user', input.conversationId ?? '', input.messageId ?? '', input.taskId ?? '', createdAt);
  return {
    id,
    agentId: input.agentId,
    rating,
    note: input.note ?? '',
    source: input.source ?? 'user',
    conversationId: input.conversationId ?? '',
    messageId: input.messageId ?? '',
    taskId: input.taskId ?? '',
    createdAt,
  };
}

export function listAgentFeedback(agentId: string, limit = 50): AgentFeedback[] {
  return (db.prepare('SELECT * FROM agent_feedback WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?').all(agentId, limit) as any[]).map((r) => ({
    id: r.id,
    agentId: r.agent_id,
    rating: r.rating,
    note: r.note ?? '',
    source: r.source ?? 'user',
    conversationId: r.conversation_id ?? '',
    messageId: r.message_id ?? '',
    taskId: r.task_id ?? '',
    createdAt: r.created_at,
  }));
}

/* ---------- 技能结构化定义版本 ---------- */

export interface SkillVersion {
  id: string;
  skillId: string;
  version: string;
  manifest: Record<string, unknown>;
  note: string;
  author: string;
  createdAt: number;
}

export function addSkillVersion(input: {
  skillId: string;
  version: string;
  manifest: Record<string, unknown>;
  note?: string;
  author?: string;
}): SkillVersion {
  const id = `skv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    'INSERT INTO skill_versions (id, skill_id, version, manifest, note, author, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, input.skillId, input.version, JSON.stringify(input.manifest), input.note ?? '', input.author ?? '', Date.now());
  return getSkillVersion(id)!;
}

export function getSkillVersion(id: string): SkillVersion | null {
  const r = db.prepare('SELECT * FROM skill_versions WHERE id = ?').get(id) as any;
  if (!r) return null;
  return {
    id: r.id,
    skillId: r.skill_id,
    version: r.version,
    manifest: (() => { try { return JSON.parse(r.manifest || '{}'); } catch { return {}; } })(),
    note: r.note ?? '',
    author: r.author ?? '',
    createdAt: r.created_at,
  };
}

export function listSkillVersions(skillId: string): SkillVersion[] {
  return (db.prepare('SELECT id FROM skill_versions WHERE skill_id = ? ORDER BY created_at DESC').all(skillId) as Array<{ id: string }>)
    .map((r) => getSkillVersion(r.id)!)
    .filter(Boolean);
}

/* ---------- 模型 ---------- */

const mapModel = (r: any): ModelInfo => ({
  id: r.id,
  name: r.name,
  model: r.model,
  baseUrl: r.base_url,
  apiKey: r.api_key ?? '',
  tools: !!r.tools,
  stream: !!r.stream,
  isDefault: !!r.is_default,
  createdAt: r.created_at,
  meta: (() => {
    try { return JSON.parse(r.meta || '{}'); } catch { return {}; }
  })(),
  inputPrice: Number(r.input_price ?? 0),
  outputPrice: Number(r.output_price ?? 0),
});

export function listModels(): ModelInfo[] {
  return db.prepare('SELECT * FROM models ORDER BY is_default DESC, created_at ASC').all().map(mapModel);
}

export function getModel(id: string): ModelInfo | null {
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(id) as any;
  return row ? mapModel(row) : null;
}

export function getDefaultModel(): ModelInfo | null {
  const row = db.prepare('SELECT * FROM models ORDER BY is_default DESC, created_at ASC LIMIT 1').get() as any;
  return row ? mapModel(row) : null;
}

export function createModel(input: {
  name: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  tools?: boolean;
  stream?: boolean;
  meta?: Record<string, unknown>;
  inputPrice?: number;
  outputPrice?: number;
}): ModelInfo {
  const id = `m_${Date.now().toString(36)}`;
  const isFirst = (db.prepare('SELECT count(*) AS c FROM models').get() as { c: number }).c === 0;
  db.prepare(
    'INSERT INTO models (id, name, model, base_url, api_key, tools, stream, is_default, created_at, meta, input_price, output_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.name,
    input.model,
    input.baseUrl,
    input.apiKey ?? '',
    input.tools === false ? 0 : 1,
    input.stream === false ? 0 : 1,
    isFirst ? 1 : 0,
    Date.now(),
    JSON.stringify(input.meta ?? {}),
    input.inputPrice ?? 0,
    input.outputPrice ?? 0,
  );
  return getModel(id)!;
}

export function updateModel(
  id: string,
  patch: {
    name?: string; model?: string; baseUrl?: string; apiKey?: string; tools?: boolean; stream?: boolean;
    meta?: Record<string, unknown>; inputPrice?: number; outputPrice?: number;
  },
): void {
  const map: Record<string, unknown> = {
    name: patch.name,
    model: patch.model,
    base_url: patch.baseUrl,
    api_key: patch.apiKey,
    tools: patch.tools === undefined ? undefined : patch.tools ? 1 : 0,
    stream: patch.stream === undefined ? undefined : patch.stream ? 1 : 0,
    meta: patch.meta === undefined ? undefined : JSON.stringify(patch.meta),
    input_price: patch.inputPrice,
    output_price: patch.outputPrice,
  };
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [col, val] of Object.entries(map)) {
    if (val !== undefined) {
      fields.push(`${col} = ?`);
      values.push(val as string | number | null);
    }
  }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE models SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

/* ---------- 用量统计（直连路径；引擎用量从 session.stats 读） ---------- */

export function addUsageEvent(input: {
  modelId?: string;
  model?: string;
  conversationId?: string;
  agentId?: string;
  tokensIn?: number;
  tokensOut?: number;
  cost?: number;
  source?: string;
}): void {
  try {
    db.prepare(
      'INSERT INTO usage_events (model_id, model, conversation_id, agent_id, tokens_in, tokens_out, cost, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(
      input.modelId ?? '',
      input.model ?? '',
      input.conversationId ?? '',
      input.agentId ?? '',
      Math.max(0, Math.round(input.tokensIn ?? 0)),
      Math.max(0, Math.round(input.tokensOut ?? 0)),
      Number(input.cost ?? 0),
      input.source ?? 'plain',
      Date.now(),
    );
  } catch { /* 统计失败不影响对话 */ }
}

export function usageTotals(since: number): Array<{ modelId: string; model: string; tokensIn: number; tokensOut: number; cost: number }> {
  try {
    const rows = db.prepare(
      `SELECT model_id AS modelId, model, SUM(tokens_in) AS tokensIn, SUM(tokens_out) AS tokensOut, SUM(cost) AS cost
       FROM usage_events WHERE created_at >= ? GROUP BY model_id, model`,
    ).all(since) as Array<{ modelId: string; model: string; tokensIn: number; tokensOut: number; cost: number }>;
    return rows;
  } catch {
    return [];
  }
}

/* ---------- GitLab：仓库绑定 / 通知 ---------- */

export interface GitlabLink {
  conversationId: string;
  projectId: string;
  projectPath: string;
  projectName: string;
  branch: string;
  createdAt: number;
}

export function getGitlabLink(conversationId: string): GitlabLink | null {
  const r = db.prepare('SELECT * FROM gitlab_links WHERE conversation_id = ?').get(conversationId) as any;
  if (!r) return null;
  return {
    conversationId: r.conversation_id,
    projectId: r.project_id,
    projectPath: r.project_path,
    projectName: r.project_name ?? '',
    branch: r.branch ?? '',
    createdAt: r.created_at,
  };
}

export function listGitlabLinks(): GitlabLink[] {
  return (db.prepare('SELECT * FROM gitlab_links ORDER BY created_at DESC').all() as any[]).map((r) => ({
    conversationId: r.conversation_id,
    projectId: r.project_id,
    projectPath: r.project_path,
    projectName: r.project_name ?? '',
    branch: r.branch ?? '',
    createdAt: r.created_at,
  }));
}

export function saveGitlabLink(input: { conversationId: string; projectId: string; projectPath: string; projectName?: string; branch?: string }): void {
  db.prepare(
    `INSERT INTO gitlab_links (conversation_id, project_id, project_path, project_name, branch, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET project_id = excluded.project_id, project_path = excluded.project_path,
       project_name = excluded.project_name, branch = excluded.branch`,
  ).run(input.conversationId, input.projectId, input.projectPath, input.projectName ?? '', input.branch ?? '', Date.now());
}

export function removeGitlabLink(conversationId: string): void {
  db.prepare('DELETE FROM gitlab_links WHERE conversation_id = ?').run(conversationId);
}

export interface GitlabMessage {
  id: string;
  kind: string;
  title: string;
  body: string;
  url: string;
  projectId: string;
  projectName: string;
  mrIid: number | null;
  unread: boolean;
  createdAt: number;
  externalId?: string;
  result?: string;
  meta?: Record<string, unknown>;
}

function mapGitlabMessage(r: any): GitlabMessage {
  return {
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body ?? '',
    url: r.url ?? '',
    projectId: r.project_id ?? '',
    projectName: r.project_name ?? '',
    mrIid: r.mr_iid ?? null,
    unread: !!r.unread,
    createdAt: r.created_at,
    externalId: r.external_id ?? '',
    result: r.result ?? '',
    meta: (() => { try { return JSON.parse(r.meta || '{}'); } catch { return {}; } })(),
  };
}

export function addGitlabMessage(input: {
  id?: string;
  kind: string;
  title: string;
  body?: string;
  url?: string;
  projectId?: string;
  projectName?: string;
  mrIid?: number | null;
  externalId?: string;
  result?: string;
  meta?: Record<string, unknown>;
}): GitlabMessage {
  const id = input.id ?? `glm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    'INSERT OR REPLACE INTO gitlab_messages (id, kind, title, body, url, project_id, project_name, mr_iid, unread, created_at, external_id, result, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)',
  ).run(
    id,
    input.kind,
    input.title,
    input.body ?? '',
    input.url ?? '',
    input.projectId ?? '',
    input.projectName ?? '',
    input.mrIid ?? null,
    Date.now(),
    input.externalId ?? '',
    input.result ?? '',
    JSON.stringify(input.meta ?? {}),
  );
  return mapGitlabMessage(db.prepare('SELECT * FROM gitlab_messages WHERE id = ?').get(id));
}

export function getGitlabMessage(id: string): GitlabMessage | null {
  const r = db.prepare('SELECT * FROM gitlab_messages WHERE id = ?').get(id) as any;
  return r ? mapGitlabMessage(r) : null;
}

/** 更新一条通知的元信息（比如记录已生成的任务 ID），不重置未读 */
export function patchGitlabMessageMeta(id: string, meta: Record<string, unknown>): void {
  const row = db.prepare('SELECT meta, external_id, result FROM gitlab_messages WHERE id = ?').get(id) as any;
  if (!row) return;
  let prev: Record<string, unknown> = {};
  try { prev = JSON.parse(row.meta || '{}'); } catch { prev = {}; }
  db.prepare('UPDATE gitlab_messages SET meta = ? WHERE id = ?').run(JSON.stringify({ ...prev, ...meta }), id);
}

/**
 * AI 审查报告：每个 MR 只保留一条（id 固定），内容变了才更新并重新标未读。
 * 返回 'created' | 'updated' | null（没变化）。
 */
export function upsertGitlabReview(input: {
  id: string;
  title: string;
  body: string;
  url: string;
  projectId: string;
  projectName?: string;
  mrIid: number;
  externalId: string;
  result: string;
  meta: Record<string, unknown>;
}): 'created' | 'updated' | null {
  const existing = getGitlabMessage(input.id);
  if (!existing) {
    addGitlabMessage({
      id: input.id,
      kind: 'ai-review',
      title: input.title,
      body: input.body,
      url: input.url,
      projectId: input.projectId,
      projectName: input.projectName ?? '',
      mrIid: input.mrIid,
      externalId: input.externalId,
      result: input.result,
      meta: input.meta,
    });
    return 'created';
  }
  const unchanged = existing.body === input.body
    && (existing.meta?.noteUpdatedAt ?? '') === (input.meta.noteUpdatedAt ?? '')
    && existing.result === input.result;
  if (unchanged) return null;
  db.prepare(
    'UPDATE gitlab_messages SET title = ?, body = ?, url = ?, result = ?, external_id = ?, meta = ?, unread = 1, created_at = ? WHERE id = ?',
  ).run(
    input.title,
    input.body,
    input.url,
    input.result,
    input.externalId,
    JSON.stringify(input.meta),
    Date.now(),
    input.id,
  );
  return 'updated';
}

export function listGitlabMessages(limit = 100): GitlabMessage[] {
  return (db.prepare('SELECT * FROM gitlab_messages ORDER BY created_at DESC LIMIT ?').all(limit) as any[]).map(mapGitlabMessage);
}

export function gitlabUnreadCount(): number {
  const r = db.prepare('SELECT count(*) AS c FROM gitlab_messages WHERE unread = 1').get() as { c: number };
  return r.c;
}

export function markGitlabMessageRead(id: string): void {
  db.prepare('UPDATE gitlab_messages SET unread = 0 WHERE id = ?').run(id);
}

export function markAllGitlabMessagesRead(): void {
  db.prepare('UPDATE gitlab_messages SET unread = 0').run();
}

export function hasGitlabMessage(id: string): boolean {
  return !!db.prepare('SELECT 1 FROM gitlab_messages WHERE id = ?').get(id);
}

/* ---------- 技术组件中心：通知公告 ---------- */

export interface CenterNotice {
  id: string;
  externalId: string;
  title: string;
  body: string;
  author: string;
  publishTime: number;
  createTime: number;
  top: number;
  viewNums: number;
  batterNums: number;
  unread: boolean;
  hidden: boolean;
  firstSeenAt: number;
  updatedAt: number;
  meta?: Record<string, unknown>;
}

export interface CenterNoticeInput {
  externalId: string;
  title: string;
  body: string;
  author: string;
  publishTime: number;
  createTime: number;
  top: number;
  viewNums: number;
  batterNums: number;
}

function mapCenterNotice(r: any): CenterNotice {
  return {
    id: r.id,
    externalId: r.external_id ?? '',
    title: r.title ?? '',
    body: r.body ?? '',
    author: r.author ?? '',
    publishTime: Number(r.publish_time) || 0,
    createTime: Number(r.create_time) || 0,
    top: Number(r.top) || 0,
    viewNums: Number(r.view_nums) || 0,
    batterNums: Number(r.batter_nums) || 0,
    unread: !!r.unread,
    hidden: !!r.hidden,
    firstSeenAt: Number(r.first_seen_at) || 0,
    updatedAt: Number(r.updated_at) || 0,
    meta: (() => { try { return JSON.parse(r.meta || '{}'); } catch { return {}; } })(),
  };
}

export function centerNoticeCountAll(): number {
  const r = db.prepare('SELECT count(*) AS c FROM center_notices').get() as { c: number };
  return r.c;
}

export function listCenterNotices(limit = 200): CenterNotice[] {
  return (db
    .prepare(
      `SELECT * FROM center_notices
        WHERE hidden = 0
        ORDER BY CASE WHEN top > 0 THEN 0 ELSE 1 END, top DESC, publish_time DESC, create_time DESC
        LIMIT ?`,
    )
    .all(limit) as any[]).map(mapCenterNotice);
}

export function getCenterNotice(id: string): CenterNotice | null {
  const r = db.prepare('SELECT * FROM center_notices WHERE id = ?').get(id) as any;
  return r ? mapCenterNotice(r) : null;
}

export function centerNoticesUnreadCount(): number {
  const r = db.prepare('SELECT count(*) AS c FROM center_notices WHERE hidden = 0 AND unread = 1').get() as { c: number };
  return r.c;
}

export function markCenterNoticeRead(id: string): void {
  db.prepare('UPDATE center_notices SET unread = 0 WHERE id = ?').run(id);
}

export function markAllCenterNoticesRead(): void {
  db.prepare('UPDATE center_notices SET unread = 0 WHERE hidden = 0').run();
}

export function patchCenterNoticeMeta(id: string, meta: Record<string, unknown>): void {
  const row = db.prepare('SELECT meta FROM center_notices WHERE id = ?').get(id) as any;
  if (!row) return;
  let prev: Record<string, unknown> = {};
  try { prev = JSON.parse(row.meta || '{}'); } catch { prev = {}; }
  db.prepare('UPDATE center_notices SET meta = ? WHERE id = ?').run(JSON.stringify({ ...prev, ...meta }), id);
}

/**
 * 用中心返回的已发布公告快照更新本地缓存：
 * - 首次同步：最近 7 天内发布的公告标未读，更早的作为已读历史导入；
 * - 之后新公告标未读；标题/正文/发布时间变化视为重新发布，重新标未读；
 * - 快照里不存在的公告隐藏（不再展示、不计未读）。
 */
export function applyCenterNoticesSnapshot(
  items: CenterNoticeInput[],
  opts: { firstSync: boolean; now: number },
): { added: number; updated: number; removed: number } {
  const existingRows = db.prepare('SELECT * FROM center_notices').all() as any[];
  const existing = new Map<string, CenterNotice>(existingRows.map((r) => [r.id, mapCenterNotice(r)]));
  const seen = new Set<string>();
  const cutoff = opts.now - 7 * 24 * 60 * 60 * 1000;
  let added = 0;
  let updated = 0;
  let removed = 0;

  const insertStmt = db.prepare(
    `INSERT INTO center_notices
       (id, external_id, title, body, author, publish_time, create_time, top, view_nums, batter_nums,
        unread, hidden, first_seen_at, updated_at, meta)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, '{}')`,
  );
  const updateStmt = db.prepare(
    `UPDATE center_notices
        SET title = ?, body = ?, author = ?, publish_time = ?, create_time = ?, top = ?,
            view_nums = ?, batter_nums = ?, unread = ?, hidden = 0, updated_at = ?
      WHERE id = ?`,
  );
  const hideStmt = db.prepare('UPDATE center_notices SET hidden = 1, unread = 0, updated_at = ? WHERE id = ?');

  for (const item of items) {
    const id = `notice_${item.externalId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const old = existing.get(id);
    if (!old) {
      const unread = opts.firstSync ? (item.publishTime >= cutoff ? 1 : 0) : 1;
      insertStmt.run(
        id, item.externalId, item.title, item.body, item.author, item.publishTime, item.createTime,
        item.top, item.viewNums, item.batterNums, unread, opts.now, opts.now,
      );
      added += 1;
      continue;
    }
    const contentChanged = old.title !== item.title || old.body !== item.body
      || old.author !== item.author || old.publishTime !== item.publishTime;
    const restored = old.hidden;
    const metaChanged = old.top !== item.top || old.viewNums !== item.viewNums
      || old.batterNums !== item.batterNums || old.createTime !== item.createTime;
    if (!contentChanged && !restored && !metaChanged) continue;
    const unread = contentChanged || restored ? 1 : (old.unread ? 1 : 0);
    updateStmt.run(
      item.title, item.body, item.author, item.publishTime, item.createTime, item.top,
      item.viewNums, item.batterNums, unread, opts.now, id,
    );
    if (contentChanged || restored) updated += 1;
  }

  for (const [id, old] of existing) {
    if (seen.has(id) || old.hidden) continue;
    hideStmt.run(opts.now, id);
    removed += 1;
  }
  return { added, updated, removed };
}

/** settings 表的通用键值读写（用于保存公告同步时间等内部状态） */
export function getSettingValue(key: string): string {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row?.value ?? '';
}

export function setSettingValue(key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

/**
 * 一次性迁移：旧版本创建智能体时默认 shell=false 并写入数据库，
 * 导致升级后已有智能体仍然无法执行命令。这里统一把历史智能体的 shell 打开，
 * 仅执行一次，之后用户手动关闭的智能体不会被再次覆盖。
 */
export function migrateLegacyAgentShellDefault(): void {
  const flag = 'migration.agent_shell_default_v1';
  if (getSettingValue(flag) === '1') return;
  const rows = db.prepare('SELECT id, tools FROM agents').all() as Array<{ id: string; tools: string }>;
  const update = db.prepare('UPDATE agents SET tools = ? WHERE id = ?');
  for (const row of rows) {
    let tools: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.tools || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) tools = parsed as Record<string, unknown>;
    } catch { /* ignore */ }
    if (tools.shell === true) continue;
    const next = {
      read: tools.read !== false,
      web: tools.web === true,
      shell: true,
    };
    update.run(JSON.stringify(next), row.id);
  }
  setSettingValue(flag, '1');
}

export function setTaskMr(id: string, url: string, title: string): void {
  db.prepare('UPDATE tasks SET mr_url = ?, mr_title = ? WHERE id = ?').run(url, title, id);
}

export function deleteModel(id: string): void {
  db.prepare('DELETE FROM models WHERE id = ?').run(id);
  db.prepare('UPDATE agents SET model_id = NULL WHERE model_id = ?').run(id);
  db.prepare('UPDATE conversations SET model_id = NULL WHERE model_id = ?').run(id);
  const remaining = db.prepare('SELECT count(*) AS c FROM models WHERE is_default = 1').get() as { c: number };
  if (remaining.c === 0) {
    const first = db.prepare('SELECT id FROM models ORDER BY created_at ASC LIMIT 1').get() as { id: string } | undefined;
    if (first) db.prepare('UPDATE models SET is_default = 1 WHERE id = ?').run(first.id);
  }
}

export function setDefaultModel(id: string): void {
  db.prepare('UPDATE models SET is_default = 0').run();
  db.prepare('UPDATE models SET is_default = 1 WHERE id = ?').run(id);
}

/* ---------- 成员 ---------- */

export function updateMember(
  conversationId: string,
  agentId: string,
  patch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime'; intervalSecs?: number },
): void {
  if (patch.muted !== undefined) {
    db.prepare('UPDATE conversation_members SET muted = ? WHERE conversation_id = ? AND member_id = ?').run(
      patch.muted ? 1 : 0,
      conversationId,
      agentId,
    );
  }
  if (patch.activity !== undefined) {
    db.prepare('UPDATE conversation_members SET activity = ? WHERE conversation_id = ? AND member_id = ?').run(
      patch.activity,
      conversationId,
      agentId,
    );
  }
  if (patch.intervalSecs !== undefined) {
    db.prepare('UPDATE conversation_members SET interval_secs = ? WHERE conversation_id = ? AND member_id = ?').run(
      patch.intervalSecs,
      conversationId,
      agentId,
    );
  }
}

export function createGroup(title: string, memberIds: string[], discussionMode: 'workflow' | 'free' = 'workflow'): Conversation {
  const id = `cv_g_${Date.now().toString(36)}`;
  const at = Date.now();
  db.prepare(
    'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, discussion_mode, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?, ?)',
  ).run(id, 'group', title, discussionMode, at, at);
  for (const agentId of memberIds) addMember(id, agentId);
  const names = memberIds.map((m) => getAgent(m)?.name).filter(Boolean).join('、');
  addMessage({
    conversationId: id,
    authorType: 'system',
    authorId: null,
    role: 'system',
    text: `群聊已创建 · ${names} 已加入`,
  });
  return getConversation(id)!;
}

/* ---------- 任务 ---------- */

const mapTask = (r: any): Task => ({
  id: r.id,
  title: r.title,
  description: r.description ?? '',
  conversationId: r.conversation_id ?? null,
  creatorName: r.creator_name ?? '未知',
  status: r.status,
  priority: r.priority,
  assigneeId: r.assignee_id ?? null,
  dueDate: r.due_date ?? null,
  projectId: r.project_id ?? null,
  projectTitle: r.project_title ?? '',
  centerTaskId: r.center_task_id ?? null,
  centerTaskUrl: r.center_task_url ?? '',
  source: r.source ?? 'manual',
  category: r.category || normalizeTaskCategory('', r.title, r.description, r.source),
  mrUrl: r.mr_url ?? '',
  mrTitle: r.mr_title ?? '',
  pinned: !!r.pinned,
  snoozedUntil: r.snoozed_until ?? null,
  archivedAt: r.archived_at ?? null,
  parentTaskId: r.parent_task_id ?? null,
  checklist: (() => {
    try {
      const parsed = JSON.parse(r.checklist_json ?? '[]');
      return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x.text === 'string').map((x) => ({ id: String(x.id ?? ''), text: String(x.text), done: !!x.done })) : [];
    } catch {
      return [];
    }
  })(),
  workspaceMode: r.workspace_mode === 'worktree' ? 'worktree' : 'shared',
  repoDir: r.repo_dir ?? '',
  worktreePath: r.worktree_path ?? '',
  baseBranch: r.base_branch ?? '',
  branchName: r.branch_name ?? '',
  baseCommit: r.base_commit ?? '',
  createdAt: r.created_at,
  completedAt: r.completed_at ?? null,
});

export function listTasks(): Task[] {
  return db
    .prepare("SELECT * FROM tasks ORDER BY pinned DESC, CASE status WHEN 'done' THEN 1 WHEN 'canceled' THEN 2 ELSE 0 END, created_at DESC")
    .all()
    .map(mapTask);
}

export function getTask(id: string): Task | null {
  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as any;
  return row ? mapTask(row) : null;
}

export function createTask(input: {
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
  category?: string;
  pinned?: boolean;
  snoozedUntil?: number | null;
  archivedAt?: number | null;
  parentTaskId?: string | null;
  checklist?: Task['checklist'];
}): Task {
  const id = `task_${Date.now().toString(36)}_${(seq++).toString(36)}`;
  const category = normalizeTaskCategory(input.category, input.title, input.description ?? '', input.source ?? 'manual');
  db.prepare(
    `INSERT INTO tasks (id, title, description, conversation_id, creator_name, status, priority, assignee_id, due_date, project_id, project_title, center_task_id, center_task_url, source, category, pinned, snoozed_until, archived_at, parent_task_id, checklist_json, created_at, completed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    id,
    input.title,
    input.description ?? '',
    input.conversationId ?? null,
    input.creatorName ?? '未知',
    'todo',
    input.priority ?? 'mid',
    input.assigneeId ?? null,
    input.dueDate ?? null,
    input.projectId ?? null,
    input.projectTitle ?? '',
    input.centerTaskId ?? null,
    input.centerTaskUrl ?? '',
    input.source ?? 'manual',
    category,
    input.pinned ? 1 : 0,
    input.snoozedUntil ?? null,
    input.archivedAt ?? null,
    input.parentTaskId ?? null,
    JSON.stringify(input.checklist ?? []),
    Date.now(),
  );
  return getTask(id)!;
}

export function updateTask(
  id: string,
  patch: {
    title?: string;
    description?: string;
    conversationId?: string | null;
    priority?: string;
    assigneeId?: string | null;
    status?: Task['status'];
    dueDate?: number | null;
    projectId?: string | null;
    projectTitle?: string;
    centerTaskId?: string | null;
    centerTaskUrl?: string;
    source?: Task['source'];
    category?: string;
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
): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.title !== undefined) { fields.push('title = ?'); values.push(patch.title); }
  if (patch.description !== undefined) { fields.push('description = ?'); values.push(patch.description); }
  if (patch.conversationId !== undefined) { fields.push('conversation_id = ?'); values.push(patch.conversationId); }
  if (patch.priority !== undefined) { fields.push('priority = ?'); values.push(patch.priority); }
  if (patch.assigneeId !== undefined) { fields.push('assignee_id = ?'); values.push(patch.assigneeId); }
  if (patch.dueDate !== undefined) { fields.push('due_date = ?'); values.push(patch.dueDate); }
  if (patch.projectId !== undefined) { fields.push('project_id = ?'); values.push(patch.projectId); }
  if (patch.projectTitle !== undefined) { fields.push('project_title = ?'); values.push(patch.projectTitle); }
  if (patch.centerTaskId !== undefined) { fields.push('center_task_id = ?'); values.push(patch.centerTaskId); }
  if (patch.centerTaskUrl !== undefined) { fields.push('center_task_url = ?'); values.push(patch.centerTaskUrl); }
  if (patch.source !== undefined) { fields.push('source = ?'); values.push(patch.source); }
  if (patch.category !== undefined) { fields.push('category = ?'); values.push(normalizeTaskCategory(patch.category, patch.title ?? '', patch.description ?? '', patch.source ?? '')); }
  if (patch.pinned !== undefined) { fields.push('pinned = ?'); values.push(patch.pinned ? 1 : 0); }
  if (patch.snoozedUntil !== undefined) { fields.push('snoozed_until = ?'); values.push(patch.snoozedUntil); }
  if (patch.archivedAt !== undefined) { fields.push('archived_at = ?'); values.push(patch.archivedAt); }
  if (patch.parentTaskId !== undefined) { fields.push('parent_task_id = ?'); values.push(patch.parentTaskId); }
  if (patch.checklist !== undefined) { fields.push('checklist_json = ?'); values.push(JSON.stringify(patch.checklist)); }
  if (patch.workspaceMode !== undefined) { fields.push('workspace_mode = ?'); values.push(patch.workspaceMode); }
  if (patch.repoDir !== undefined) { fields.push('repo_dir = ?'); values.push(patch.repoDir); }
  if (patch.worktreePath !== undefined) { fields.push('worktree_path = ?'); values.push(patch.worktreePath); }
  if (patch.baseBranch !== undefined) { fields.push('base_branch = ?'); values.push(patch.baseBranch); }
  if (patch.branchName !== undefined) { fields.push('branch_name = ?'); values.push(patch.branchName); }
  if (patch.baseCommit !== undefined) { fields.push('base_commit = ?'); values.push(patch.baseCommit); }
  if (patch.status !== undefined) {
    fields.push('status = ?');
    values.push(patch.status);
    fields.push('completed_at = ?');
    values.push(patch.status === 'done' ? Date.now() : null);
  }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function deleteTask(id: string): void {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
}

/* ---------- 首页任务链持久化 ---------- */

export function listTaskChains(): Array<Record<string, unknown>> {
  const rows = db.prepare('SELECT data, updated_at FROM task_chains ORDER BY updated_at DESC LIMIT 100').all() as Array<{ data: string; updated_at: number }>;
  const out: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    try {
      const parsed = JSON.parse(row.data) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') continue;
      out.push({ ...parsed, updatedAt: row.updated_at });
    } catch { /* 单条损坏不影响其他任务链 */ }
  }
  return out;
}

export function getTaskChain(id: string): Record<string, unknown> | null {
  const row = db.prepare('SELECT data, updated_at FROM task_chains WHERE id = ?').get(id) as { data: string; updated_at: number } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.data) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' ? { ...parsed, updatedAt: row.updated_at } : null;
  } catch {
    return null;
  }
}

export function upsertTaskChain(chain: Record<string, unknown>): Record<string, unknown> {
  const id = String(chain?.id ?? '').trim();
  if (!id) throw new Error('task chain id required');
  const now = Date.now();
  const createdAt = Number(chain?.createdAt) || now;
  const clean: Record<string, unknown> = { ...chain, id, createdAt };
  delete clean.updatedAt;
  const data = JSON.stringify(clean);
  db.prepare(
    `INSERT INTO task_chains (id, title, summary, prompt, status, data, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       summary = excluded.summary,
       prompt = excluded.prompt,
       status = excluded.status,
       data = excluded.data,
       updated_at = excluded.updated_at`,
  ).run(
    id,
    String(clean.title ?? '').slice(0, 200),
    String(clean.summary ?? '').slice(0, 600),
    String(clean.prompt ?? '').slice(0, 4000),
    String(clean.status ?? 'running').slice(0, 40),
    data,
    createdAt,
    now,
  );
  return { ...clean, updatedAt: now };
}

export function deleteTaskChain(id: string): void {
  db.prepare('DELETE FROM task_chains WHERE id = ?').run(id);
}

export function tasksForConversation(conversationId: string, status?: Task['status']): Task[] {
  const rows = status
    ? (db.prepare('SELECT * FROM tasks WHERE conversation_id = ? AND status = ? ORDER BY created_at DESC').all(conversationId, status) as any[])
    : (db.prepare('SELECT * FROM tasks WHERE conversation_id = ? ORDER BY created_at DESC').all(conversationId) as any[]);
  return rows.map(mapTask);
}

/* ---------- opencode 会话映射 ---------- */

export interface AgentSession {
  conversationId: string;
  agentId: string;
  sessionId: string;
  workspace: string;
  lastMessageAt: number;
  createdAt: number;
}

const mapAgentSession = (r: any): AgentSession => ({
  conversationId: r.conversation_id,
  agentId: r.agent_id,
  sessionId: r.session_id,
  workspace: r.workspace,
  lastMessageAt: r.last_message_at ?? 0,
  createdAt: r.created_at,
});

export function getAgentSession(conversationId: string, agentId: string): AgentSession | null {
  const row = db
    .prepare('SELECT * FROM agent_sessions WHERE conversation_id = ? AND agent_id = ?')
    .get(conversationId, agentId) as any;
  return row ? mapAgentSession(row) : null;
}

export function saveAgentSession(input: {
  conversationId: string;
  agentId: string;
  sessionId: string;
  workspace: string;
  lastMessageAt?: number;
}): void {
  db.prepare(
    `INSERT INTO agent_sessions (conversation_id, agent_id, session_id, workspace, last_message_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(conversation_id, agent_id) DO UPDATE SET
       session_id = excluded.session_id,
       workspace = excluded.workspace,
       last_message_at = excluded.last_message_at`,
  ).run(
    input.conversationId,
    input.agentId,
    input.sessionId,
    input.workspace,
    input.lastMessageAt ?? Date.now(),
    Date.now(),
  );
}

export function touchAgentSession(conversationId: string, agentId: string, lastMessageAt: number): void {
  db.prepare('UPDATE agent_sessions SET last_message_at = ? WHERE conversation_id = ? AND agent_id = ?')
    .run(lastMessageAt, conversationId, agentId);
}

export function clearAgentSessions(conversationId: string): void {
  db.prepare('DELETE FROM agent_sessions WHERE conversation_id = ?').run(conversationId);
}

export function ensureDm(agentId: string): Conversation {
  // 固定 ID 的默认私聊优先；分身会话虽然也是 dm，但不能被当成默认私聊
  const canonical = getConversation(`cv_dm_${agentId}`);
  if (canonical && canonical.type === 'dm' && !canonical.cloneOfAgentId) return canonical;
  const existing = listConversations().find(
    (c) => c.type === 'dm' && !c.cloneOfAgentId && c.members.some((m) => m.memberId === agentId),
  );
  if (existing) return existing;

  const agent = getAgent(agentId);
  if (!agent) throw new Error('agent not found');

  const id = `cv_dm_${agentId}`;
  const at = Date.now();
  db.prepare(
    'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?)',
  ).run(id, 'dm', agent.name, at, at);
  db.prepare(
    "INSERT INTO conversation_members (conversation_id, member_type, member_id, muted, talk) VALUES (?, 'agent', ?, 0, 'normal')",
  ).run(id, agentId);

  return getConversation(id)!;
}

/** 智能体分身：同一智能体的多个独立会话（各自独立引擎 session 与工作区），用于并发处理任务 */
export function createAgentClone(agentId: string, title?: string): Conversation {
  const agent = getAgent(agentId);
  if (!agent) throw new Error('agent not found');
  const row = db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE clone_of_agent_id = ?').get(agentId) as { n?: number } | undefined;
  const index = Number(row?.n ?? 0) + 1;
  const id = `cv_dm_${agentId}_clone_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const at = Date.now();
  db.prepare(
    'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, clone_of_agent_id, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?, ?)',
  ).run(id, 'dm', (title && title.trim()) || `${agent.name} · 分身 ${index}`, agentId, at, at);
  db.prepare(
    "INSERT INTO conversation_members (conversation_id, member_type, member_id, muted, talk) VALUES (?, 'agent', ?, 0, 'normal')",
  ).run(id, agentId);
  return getConversation(id)!;
}

export function listAgentClones(agentId: string): Conversation[] {
  const rows = db
    .prepare('SELECT * FROM conversations WHERE clone_of_agent_id = ? ORDER BY created_at DESC')
    .all(agentId) as any[];
  return rows.map((r) => mapConversation(r));
}

/** 和真人的单聊（模拟真人也能聊） */
/** Mattermost 频道 @ 提及同步用：按固定 id 创建/复用 S-BOT 群聊会话（不预置成员） */
export function ensureExternalGroupConversation(id: string, title: string): Conversation {
  const existing = getConversation(id);
  if (existing) {
    if (title && existing.title !== title) {
      db.prepare('UPDATE conversations SET title = ? WHERE id = ?').run(title, id);
      return getConversation(id)!;
    }
    return existing;
  }
  const at = Date.now();
  db.prepare(
    'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, discussion_mode, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?, ?)',
  ).run(id, 'group', title, 'free', at, at);
  return getConversation(id)!;
}

export function ensureHumanDm(humanId: string): Conversation {  const existing = listConversations().find(
    (c) => c.type === 'dm' && !c.cloneOfAgentId && c.members.some((m) => m.memberId === humanId),
  );
  if (existing) return existing;

  const human = getHuman(humanId);
  if (!human) throw new Error('human not found');

  const id = `cv_dm_${humanId}`;
  const at = Date.now();
  db.prepare(
    'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?)',
  ).run(id, 'dm', human.name, at, at);
  db.prepare(
    "INSERT INTO conversation_members (conversation_id, member_type, member_id, muted, talk) VALUES (?, 'human', ?, 0, 'normal')",
  ).run(id, humanId);

  return getConversation(id)!;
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
  /** 私钥是否由「为智能体配置密钥」自动生成（区分本地上传的私钥） */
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

const mapServer = (r: any): ServerInfo => {
  const agent = r.agent_id ? getAgent(r.agent_id) : null;
  return {
    id: r.id,
    name: r.name ?? '',
    host: r.host ?? '',
    port: Number(r.port ?? 22),
    username: r.username ?? '',
    keyPath: r.key_path ?? '',
    keyName: r.key_name ?? '',
    keyGenerated: !!r.key_generated,
    hasPassword: !!r.password_enc,
    hasPassphrase: !!r.passphrase_enc,
    agentId: agent ? r.agent_id : '',
    agentName: agent?.name ?? '',
    note: r.note ?? '',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
};

export function listServers(): ServerInfo[] {
  return (db.prepare('SELECT * FROM servers ORDER BY updated_at DESC').all() as any[]).map(mapServer);
}

export function getServer(id: string): ServerInfo | null {
  const row = db.prepare('SELECT * FROM servers WHERE id = ?').get(id) as any;
  return row ? mapServer(row) : null;
}

export function createServer(input: {
  name: string;
  host: string;
  port: number;
  username: string;
  keyPath?: string;
  keyName?: string;
  keyGenerated?: boolean;
  password?: string;
  passphrase?: string;
  agentId?: string;
  note?: string;
}): ServerInfo {
  const id = `srv_${Date.now().toString(36)}`;
  const now = Date.now();
  db.prepare(
    'INSERT INTO servers (id, name, host, port, username, key_path, key_name, key_generated, password_enc, passphrase_enc, agent_id, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.name,
    input.host,
    input.port,
    input.username,
    input.keyPath ?? '',
    input.keyName ?? '',
    input.keyGenerated ? 1 : 0,
    encryptSecret(input.password ?? ''),
    encryptSecret(input.passphrase ?? ''),
    input.agentId ?? '',
    input.note ?? '',
    now,
    now,
  );
  return getServer(id)!;
}

export function updateServer(
  id: string,
  patch: {
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    keyPath?: string;
    keyName?: string;
    keyGenerated?: boolean;
    password?: string;
    passphrase?: string;
    agentId?: string;
    note?: string;
  },
): void {
  const map: Record<string, unknown> = {
    name: patch.name,
    host: patch.host,
    port: patch.port,
    username: patch.username,
    key_path: patch.keyPath,
    key_name: patch.keyName,
    key_generated: patch.keyGenerated === undefined ? undefined : (patch.keyGenerated ? 1 : 0),
    password_enc: patch.password === undefined ? undefined : encryptSecret(patch.password),
    passphrase_enc: patch.passphrase === undefined ? undefined : encryptSecret(patch.passphrase),
    agent_id: patch.agentId,
    note: patch.note,
    updated_at: Date.now(),
  };
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  for (const [k, v] of Object.entries(map)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    values.push(v as string | number | null);
  }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE servers SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

/** 取解密后的密码 / 私钥口令（只在服务端使用，不返回给接口） */
export function getServerCredentials(id: string): { password: string; passphrase: string } {
  const row = db.prepare('SELECT password_enc, passphrase_enc FROM servers WHERE id = ?').get(id) as any;
  return {
    password: decryptSecret(row?.password_enc ?? ''),
    passphrase: decryptSecret(row?.passphrase_enc ?? ''),
  };
}

export function deleteServer(id: string): void {
  db.prepare('DELETE FROM servers WHERE id = ?').run(id);
  db.prepare('DELETE FROM server_connection_commands WHERE server_id = ?').run(id);
  db.prepare('DELETE FROM server_connections WHERE server_id = ?').run(id);
}

/* ---------- 服务器连接记录与命令历史 ---------- */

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

const mapServerConnection = (r: any): ServerConnectionInfo => ({
  id: r.id,
  serverId: r.server_id,
  host: r.host ?? '',
  port: Number(r.port ?? 22),
  username: r.username ?? '',
  operator: r.operator ?? '',
  source: r.source ?? 'terminal',
  status: (['connecting', 'connected', 'closed', 'error'].includes(String(r.status)) ? r.status : 'closed') as ServerConnectionStatus,
  closeReason: r.close_reason ?? '',
  startedAt: Number(r.started_at) || 0,
  connectedAt: r.connected_at ?? null,
  endedAt: r.ended_at ?? null,
  commandCount: Number(r.command_count ?? 0) || 0,
});

export function createServerConnection(input: {
  serverId: string;
  host: string;
  port: number;
  username: string;
  operator?: string;
  source?: string;
}): string {
  const id = `conn_${Date.now().toString(36)}_${(seq++).toString(36)}`;
  db.prepare(
    'INSERT INTO server_connections (id, server_id, host, port, username, operator, source, status, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.serverId,
    input.host,
    input.port,
    input.username,
    input.operator ?? '',
    input.source ?? 'terminal',
    'connecting',
    Date.now(),
  );
  return id;
}

export function markServerConnectionConnected(id: string): void {
  db.prepare("UPDATE server_connections SET status = 'connected', connected_at = ? WHERE id = ? AND ended_at IS NULL").run(Date.now(), id);
}

export function finishServerConnection(id: string, status: 'closed' | 'error', reason = ''): void {
  db.prepare(
    "UPDATE server_connections SET status = ?, close_reason = ?, ended_at = ? WHERE id = ? AND ended_at IS NULL",
  ).run(status, reason, Date.now(), id);
}

export function addServerConnectionCommand(connectionId: string, serverId: string, command: string, source = 'keyboard'): void {
  const text = String(command ?? '').trim();
  if (!text) return;
  const id = `scmd_${Date.now().toString(36)}_${(seq++).toString(36)}`;
  db.prepare(
    'INSERT INTO server_connection_commands (id, connection_id, server_id, command, source, executed_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, connectionId, serverId, text.slice(0, 16_000), source === 'ai' ? 'ai' : 'keyboard', Date.now());
}

export function listServerConnections(serverId: string, limit = 100): ServerConnectionInfo[] {
  const safeLimit = Math.max(1, Math.min(500, Math.floor(Number(limit) || 100)));
  const rows = db.prepare(
    `SELECT c.*,
       (SELECT COUNT(*) FROM server_connection_commands cmd WHERE cmd.connection_id = c.id) AS command_count
     FROM server_connections c
     WHERE c.server_id = ?
     ORDER BY c.started_at DESC
     LIMIT ?`,
  ).all(serverId, safeLimit) as any[];
  return rows.map(mapServerConnection);
}

export function getServerConnectionDetail(serverId: string, connectionId: string): {
  connection: ServerConnectionInfo;
  commands: ServerConnectionCommand[];
} | null {
  const row = db.prepare(
    `SELECT c.*,
       (SELECT COUNT(*) FROM server_connection_commands cmd WHERE cmd.connection_id = c.id) AS command_count
     FROM server_connections c
     WHERE c.id = ? AND c.server_id = ?`,
  ).get(connectionId, serverId) as any;
  if (!row) return null;
  const commands = (db.prepare(
    'SELECT * FROM server_connection_commands WHERE connection_id = ? AND server_id = ? ORDER BY executed_at ASC, id ASC',
  ).all(connectionId, serverId) as any[]).map((c) => ({
    id: c.id,
    connectionId: c.connection_id,
    command: c.command ?? '',
    source: c.source === 'ai' ? 'ai' : 'keyboard',
    executedAt: Number(c.executed_at) || 0,
  }));
  return { connection: mapServerConnection(row), commands };
}

/* ---------- 设置 ---------- */

export interface SeafileMapping {
  id: string;
  /** Seafile 资料库：repo_id 或资料库名称 */
  repo: string;
  /** Seafile 目录路径，空或 / 表示整个资料库 */
  path: string;
  /** RAGFlow 数据集名称 */
  dataset: string;
}

/** HTTPS 证书信任例外站点（用于内网自签证书，从设置面板自定义添加） */
export interface TlsException {
  id: string;
  /** 站点来源，例如 https://10.200.26.183:9443 */
  origin: string;
  /** ca=信任自定义 CA 证书；insecure=忽略证书校验（仅内网自签） */
  mode: 'ca' | 'insecure';
  /** PEM 格式自定义 CA 证书（mode=ca 时使用） */
  ca: string;
}

export interface AppSettings {
  baseUrl: string;
  apiKey: string;
  model: string;
  opencodeUrl: string;
  opencodeBin: string;
  ragflowBaseUrl: string;
  ragflowApiKey: string;
  ragflowEnabledKbs: string[];
  mattermostUrl: string;
  mattermostToken: string;
  /** Mattermost 单点登录 OAuth 应用（Mattermost 控制台 → 集成 → OAuth 2.0 应用） */
  mattermostClientId: string;
  mattermostClientSecret: string;
  /** 是否把 Mattermost 私聊同步到 S-BOT 消息列表 */
  mattermostBridgeEnabled: boolean;
  /** Mattermost 私聊自动回复策略：关闭 / 全部 / 白名单 / 关键词 */
  mattermostAutoReplyPolicy: 'off' | 'all' | 'allowlist' | 'keywords';
  /** 自动回复时模拟"我"的语气说明 */
  mattermostAutoReplyPersona: string;
  /** 白名单 Mattermost 用户名（逗号/换行分隔） */
  mattermostAutoReplyAllowList: string;
  /** 触发自动回复的关键词（逗号/换行分隔） */
  mattermostAutoReplyKeywords: string;
  /** Seafile 同步到 RAGFlow 的配置 */
  seafileUrl: string;
  seafileUsername: string;
  seafilePassword: string;
  seafileMappings: SeafileMapping[];
  seafileSyncEnabled: boolean;
  seafileSyncMinutes: number;
  seafileIncludeExts: string;
  seafileMaxFileMb: number;
  seafileDedupByHash: boolean;
  /** 默认转发频道（Mattermost channel id / 名称，方便下次直接发送） */
  mattermostChannelId: string;
  mattermostChannelName: string;
  /** 本地 Git HTTPS 凭据（可选：替代系统凭据管理器，通过 GIT_ASKPASS 提供给 git） */
  gitCredentialUsername: string;
  gitCredentialToken: string;
  /** 技术组件中心地址（S-BOT 终端上报用，形如 http://10.201.2.38:8090/item） */
  sbotCenterUrl: string;
  /** 共享到技术组件中心的技能 id 列表 */
  sbotSharedSkills: string[];
  /** 是否给执行引擎挂浏览器 MCP（默认开启） */
  browserEnabled: boolean;
  /** 浏览器 MCP 启动命令（留空则用离线包目录下的 import.ps1） */
  browserMcpCommand: string;
  /** 离线包目录（默认 C:\Users\Public\offline-kit） */
  browserMcpDir: string;
  /** 浏览器可执行文件路径（留空用离线包自带浏览器 / 系统 Edge） */
  browserPath: string;
  /** 是否启用 Office 工具（docx/pptx） */
  officeEnabled: boolean;
  /** GitLab 地址（如 http://gitlab.local） */
  gitlabBaseUrl: string;
  /** GitLab Access Token（PRIVATE-TOKEN） */
  gitlabToken: string;
  /** 手动离线：为 true 时不发心跳、不广播在线状态 */
  presenceOffline: boolean;
  /** 是否启用 JMeter 压测 MCP 工具 */
  jmeterEnabled: boolean;
  /** JMeter 地址：jmeter.bat 完整路径或 JMETER_HOME 目录（也支持 PATH 里的 jmeter 命令） */
  jmeterPath: string;
  /** 可选 JAVA_HOME（JMeter 找不到 Java 时使用） */
  jmeterJavaHome: string;
  /** 是否启用 Penpot 设计 MCP */
  penpotEnabled: boolean;
  /** Penpot 站点地址（默认公司内网 Penpot） */
  penpotUrl: string;
  /** Penpot MCP Key（AES 加密存储，接口不回显） */
  penpotMcpKey: string;
  /** HTTPS 证书信任例外站点列表（设置面板可自定义添加） */
  tlsExceptions: TlsException[];
  /** 插件市场地址（插件面板从该地址加载插件列表；可为 index.json 或站点根地址） */
  pluginMarketUrl: string;
  /** 模型服务全局最大并发请求数（跨所有模型） */
  modelMaxConcurrency: number;
  /** 单个模型最大并发请求数（默认上限，单模型未单独设置时使用） */
  modelPerModelConcurrency: number;
}

export const DEFAULT_OPENCODE_URL = 'http://10.201.1.19:80/artifactory/installer/opencode/OpenCode.zip';
/** 技术组件中心默认插件市场地址（插件市场地址留空时使用） */
export const DEFAULT_PLUGIN_MARKET_URL = 'http://10.201.2.38:8085/item/sbot/plugin/market';
/** Penpot 默认站点地址（设置里未填时使用） */
export const DEFAULT_PENPOT_URL = 'http://10.200.26.183:9001/';
/** Mattermost 默认配置（设置面板未填写时使用） */
export const DEFAULT_MATTERMOST_URL = 'http://10.201.1.70:8065';
export const DEFAULT_MATTERMOST_CLIENT_ID = 'u6xiq5wikjgcifsi9smbkoac6o';
export const DEFAULT_MATTERMOST_CLIENT_SECRET = '9w6dx5bsn7fn9yb8xnnhiegdha';

function pickNonEmpty(...vals: Array<string | undefined>): string {
  for (const v of vals) {
    const s = String(v ?? '').trim();
    if (s) return s;
  }
  return '';
}
/** 官方源地址（仅在显式配置时使用，默认不对外发起请求） */
export const DEFAULT_OPENCODE_EXTERNAL_URL = '';
export const DEFAULT_RAGFLOW_URL = 'http://10.200.25.16:8080';

/** 修正 P2P 群的群主：老版本实例 ID 每次重启都变，导致本地创建的群「群主失联」被转发走。
 *  判定：本机不在群的 peers 里 → 本机就是群主，把 host 修成当前实例 ID。 */
let p2pHostFixed = false;
function fixStaleP2PHosts(localId: string): void {
  const rows = db
    .prepare("SELECT id, p2p_host_id, p2p_peers FROM conversations WHERE p2p_group_id IS NOT NULL AND type = 'group'")
    .all() as Array<{ id: string; p2p_host_id: string | null; p2p_peers: string | null }>;
  for (const r of rows) {
    let peers: Array<{ id?: string }> = [];
    try { peers = JSON.parse(r.p2p_peers ?? '[]'); } catch { peers = []; }
    const localIsPeer = Array.isArray(peers) && peers.some((p) => p && p.id === localId);
    if (!localIsPeer && r.p2p_host_id !== localId) {
      db.prepare('UPDATE conversations SET p2p_host_id = ? WHERE id = ?').run(localId, r.id);
    }
  }
}

/** 本机 LAN 实例 ID：持久化到 settings，重启后不变（否则 P2P 群的群主会「失联」） */
export function getOrCreateInstanceId(): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'lan_instance_id'").get() as { value: string } | undefined;
  let id = row?.value;
  if (!id) {
    id = `sbot_${Math.random().toString(36).slice(2, 10)}`;
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('lan_instance_id', ?)").run(id);
  }
  if (!p2pHostFixed) {
    p2pHostFixed = true;
    fixStaleP2PHosts(id);
  }
  return id;
}

export function getSettings(): AppSettings {
  const rows = db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  let enabled: string[] = [];
  try {
    const parsed = JSON.parse(map.ragflow_enabled_kbs ?? '[]');
    if (Array.isArray(parsed)) enabled = parsed.map(String);
  } catch { /* ignore */ }
  let sharedSkills: string[] = [];
  try {
    const parsed = JSON.parse(map.sbot_shared_skills ?? '[]');
    if (Array.isArray(parsed)) sharedSkills = parsed.map(String);
  } catch { /* ignore */ }
  let seafileMappings: SeafileMapping[] = [];
  try {
    const parsed = JSON.parse(map.seafile_mappings ?? '[]');
    if (Array.isArray(parsed)) {
      seafileMappings = parsed
        .filter((x) => x && typeof x === 'object')
        .map((x) => ({
          id: String((x as any).id ?? ''),
          repo: String((x as any).repo ?? ''),
          path: String((x as any).path ?? ''),
          dataset: String((x as any).dataset ?? ''),
        }))
        .filter((x) => x.repo && x.dataset);
    }
  } catch { /* ignore */ }
  let tlsExceptions: TlsException[] = [];
  try {
    const parsed = JSON.parse(map.tls_exceptions ?? '[]');
    if (Array.isArray(parsed)) {
      tlsExceptions = parsed
        .filter((x) => x && typeof x === 'object')
        .map((x) => ({
          id: String((x as any).id ?? ''),
          origin: String((x as any).origin ?? '').trim(),
          mode: (x as any).mode === 'ca' ? ('ca' as const) : ('insecure' as const),
          ca: String((x as any).ca ?? ''),
        }))
        .filter((x) => x.origin && (x.mode !== 'ca' || x.ca.trim()));
    }
  } catch { /* ignore */ }
  const seafileMinutesRaw = Number(map.seafile_sync_minutes ?? '30');
  return {
    baseUrl: map.llm_base_url ?? process.env.LLM_BASE_URL ?? '',
    apiKey: map.llm_api_key ?? process.env.LLM_API_KEY ?? '',
    model: map.llm_model ?? process.env.LLM_MODEL ?? 'deepseek-chat',
    opencodeUrl: map.opencode_url ?? DEFAULT_OPENCODE_URL,
    opencodeBin: map.opencode_bin ?? '',
    ragflowBaseUrl: map.ragflow_base_url ?? DEFAULT_RAGFLOW_URL,
    ragflowApiKey: map.ragflow_api_key ?? process.env.RAGFLOW_API_KEY ?? '',
    ragflowEnabledKbs: enabled,
    mattermostUrl: pickNonEmpty(map.mattermost_url, process.env.MATTERMOST_URL, DEFAULT_MATTERMOST_URL),
    mattermostToken: (map.mattermost_token ?? process.env.MATTERMOST_TOKEN ?? '').trim(),
    mattermostClientId: pickNonEmpty(map.mattermost_client_id, process.env.MATTERMOST_CLIENT_ID, DEFAULT_MATTERMOST_CLIENT_ID),
    mattermostClientSecret: pickNonEmpty(map.mattermost_client_secret, process.env.MATTERMOST_SECRET, DEFAULT_MATTERMOST_CLIENT_SECRET),
    mattermostBridgeEnabled: map.mattermost_bridge_enabled === undefined
      ? true
      : (map.mattermost_bridge_enabled === '1' || map.mattermost_bridge_enabled === 'true'),
    mattermostAutoReplyPolicy: (['off', 'all', 'allowlist', 'keywords'].includes(map.mattermost_auto_reply_policy ?? '')
      ? map.mattermost_auto_reply_policy
      : 'off') as AppSettings['mattermostAutoReplyPolicy'],
    mattermostAutoReplyPersona: map.mattermost_auto_reply_persona ?? '',
    mattermostAutoReplyAllowList: map.mattermost_auto_reply_allowlist ?? '',
    mattermostAutoReplyKeywords: map.mattermost_auto_reply_keywords ?? '',
    seafileUrl: map.seafile_url ?? process.env.SEAFILE_URL ?? '',
    seafileUsername: map.seafile_username ?? process.env.SEAFILE_USERNAME ?? '',
    seafilePassword: map.seafile_password ?? process.env.SEAFILE_PASSWORD ?? '',
    seafileMappings,
    seafileSyncEnabled: map.seafile_sync_enabled === '1' || map.seafile_sync_enabled === 'true',
    seafileSyncMinutes: Number.isFinite(seafileMinutesRaw) && seafileMinutesRaw >= 1 ? Math.min(1440, Math.round(seafileMinutesRaw)) : 30,
    seafileIncludeExts: map.seafile_include_exts ?? 'pdf,docx,doc,xlsx,xls,pptx,ppt,md,txt,html,htm',
    seafileMaxFileMb: Math.max(1, Number(map.seafile_max_file_mb ?? '100') || 100),
    seafileDedupByHash: map.seafile_dedup_by_hash === undefined
      ? true
      : (map.seafile_dedup_by_hash === '1' || map.seafile_dedup_by_hash === 'true'),
    mattermostChannelId: map.mattermost_channel_id ?? '',
    mattermostChannelName: map.mattermost_channel_name ?? '',
    gitCredentialUsername: map.git_credential_username ?? '',
    gitCredentialToken: map.git_credential_token ?? '',
    sbotCenterUrl: map.sbot_center_url ?? '',
    sbotSharedSkills: sharedSkills,
    browserEnabled: map.browser_enabled === undefined
      ? true
      : (map.browser_enabled === '1' || map.browser_enabled === 'true'),
    browserMcpCommand: map.browser_mcp_command ?? '',
    browserMcpDir: map.browser_mcp_dir ?? '',
    browserPath: map.browser_path ?? '',
    officeEnabled: map.office_enabled === '1' || map.office_enabled === 'true',
    gitlabBaseUrl: map.gitlab_base_url ?? '',
    gitlabToken: map.gitlab_token ?? '',
    jmeterEnabled: map.jmeter_enabled === '1' || map.jmeter_enabled === 'true',
    jmeterPath: map.jmeter_path ?? '',
    jmeterJavaHome: map.jmeter_java_home ?? '',
    penpotEnabled: map.penpot_enabled === '1' || map.penpot_enabled === 'true',
    penpotUrl: pickNonEmpty(map.penpot_url, DEFAULT_PENPOT_URL),
    penpotMcpKey: decryptSecret(map.penpot_mcp_key_enc ?? ''),
    tlsExceptions,
    pluginMarketUrl: pickNonEmpty(map.plugin_market_url, DEFAULT_PLUGIN_MARKET_URL),
    modelMaxConcurrency: clampInt(map.model_max_concurrency, 4, 1, 32),
    modelPerModelConcurrency: clampInt(map.model_per_model_concurrency, 2, 1, 16),
    presenceOffline: map.presence_offline === '1',
  };
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function saveSettings(next: Partial<AppSettings>): void {
  const stmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  if (next.baseUrl !== undefined) stmt.run('llm_base_url', next.baseUrl);
  if (next.apiKey !== undefined) stmt.run('llm_api_key', next.apiKey);
  if (next.model !== undefined) stmt.run('llm_model', next.model);
  if (next.opencodeUrl !== undefined) stmt.run('opencode_url', next.opencodeUrl);
  if (next.opencodeBin !== undefined) stmt.run('opencode_bin', next.opencodeBin);
  if (next.ragflowBaseUrl !== undefined) stmt.run('ragflow_base_url', next.ragflowBaseUrl);
  if (next.ragflowApiKey !== undefined) stmt.run('ragflow_api_key', next.ragflowApiKey);
  if (next.ragflowEnabledKbs !== undefined) stmt.run('ragflow_enabled_kbs', JSON.stringify(next.ragflowEnabledKbs));
  if (next.mattermostUrl !== undefined) stmt.run('mattermost_url', next.mattermostUrl);
  if (next.mattermostToken !== undefined) stmt.run('mattermost_token', next.mattermostToken);
  if (next.mattermostClientId !== undefined) stmt.run('mattermost_client_id', next.mattermostClientId);
  if (next.mattermostClientSecret !== undefined) stmt.run('mattermost_client_secret', next.mattermostClientSecret);
  if (next.mattermostBridgeEnabled !== undefined) stmt.run('mattermost_bridge_enabled', next.mattermostBridgeEnabled ? '1' : '0');
  if (next.mattermostAutoReplyPolicy !== undefined) stmt.run('mattermost_auto_reply_policy', next.mattermostAutoReplyPolicy);
  if (next.mattermostAutoReplyPersona !== undefined) stmt.run('mattermost_auto_reply_persona', next.mattermostAutoReplyPersona);
  if (next.mattermostAutoReplyAllowList !== undefined) stmt.run('mattermost_auto_reply_allowlist', next.mattermostAutoReplyAllowList);
  if (next.mattermostAutoReplyKeywords !== undefined) stmt.run('mattermost_auto_reply_keywords', next.mattermostAutoReplyKeywords);
  if (next.seafileUrl !== undefined) stmt.run('seafile_url', next.seafileUrl);
  if (next.seafileUsername !== undefined) stmt.run('seafile_username', next.seafileUsername);
  if (next.seafilePassword !== undefined) stmt.run('seafile_password', next.seafilePassword);
  if (next.seafileMappings !== undefined) stmt.run('seafile_mappings', JSON.stringify(next.seafileMappings));
  if (next.seafileSyncEnabled !== undefined) stmt.run('seafile_sync_enabled', next.seafileSyncEnabled ? '1' : '0');
  if (next.seafileSyncMinutes !== undefined) stmt.run('seafile_sync_minutes', String(next.seafileSyncMinutes));
  if (next.seafileIncludeExts !== undefined) stmt.run('seafile_include_exts', next.seafileIncludeExts);
  if (next.seafileMaxFileMb !== undefined) stmt.run('seafile_max_file_mb', String(next.seafileMaxFileMb));
  if (next.seafileDedupByHash !== undefined) stmt.run('seafile_dedup_by_hash', next.seafileDedupByHash ? '1' : '0');
  if (next.mattermostChannelId !== undefined) stmt.run('mattermost_channel_id', next.mattermostChannelId);
  if (next.mattermostChannelName !== undefined) stmt.run('mattermost_channel_name', next.mattermostChannelName);
  if (next.gitCredentialUsername !== undefined) stmt.run('git_credential_username', next.gitCredentialUsername);
  if (next.gitCredentialToken !== undefined) stmt.run('git_credential_token', next.gitCredentialToken);
  if (next.sbotCenterUrl !== undefined) stmt.run('sbot_center_url', next.sbotCenterUrl);
  if (next.sbotSharedSkills !== undefined) stmt.run('sbot_shared_skills', JSON.stringify(next.sbotSharedSkills));
  if (next.browserEnabled !== undefined) stmt.run('browser_enabled', next.browserEnabled ? '1' : '0');
  if (next.browserMcpCommand !== undefined) stmt.run('browser_mcp_command', next.browserMcpCommand);
  if (next.browserMcpDir !== undefined) stmt.run('browser_mcp_dir', next.browserMcpDir);
  if (next.browserPath !== undefined) stmt.run('browser_path', next.browserPath);
  if (next.officeEnabled !== undefined) stmt.run('office_enabled', next.officeEnabled ? '1' : '0');
  if (next.gitlabBaseUrl !== undefined) stmt.run('gitlab_base_url', next.gitlabBaseUrl);
  if (next.gitlabToken !== undefined) stmt.run('gitlab_token', next.gitlabToken);
  if (next.jmeterEnabled !== undefined) stmt.run('jmeter_enabled', next.jmeterEnabled ? '1' : '0');
  if (next.jmeterPath !== undefined) stmt.run('jmeter_path', next.jmeterPath);
  if (next.jmeterJavaHome !== undefined) stmt.run('jmeter_java_home', next.jmeterJavaHome);
  if (next.penpotEnabled !== undefined) stmt.run('penpot_enabled', next.penpotEnabled ? '1' : '0');
  if (next.penpotUrl !== undefined) stmt.run('penpot_url', next.penpotUrl);
  if (next.penpotMcpKey !== undefined) stmt.run('penpot_mcp_key_enc', encryptSecret(next.penpotMcpKey));
  if (next.tlsExceptions !== undefined) stmt.run('tls_exceptions', JSON.stringify(next.tlsExceptions));
  if (next.pluginMarketUrl !== undefined) stmt.run('plugin_market_url', next.pluginMarketUrl);
  if (next.modelMaxConcurrency !== undefined) stmt.run('model_max_concurrency', String(clampInt(next.modelMaxConcurrency, 4, 1, 32)));
  if (next.modelPerModelConcurrency !== undefined) stmt.run('model_per_model_concurrency', String(clampInt(next.modelPerModelConcurrency, 2, 1, 16)));
  if (next.presenceOffline !== undefined) stmt.run('presence_offline', next.presenceOffline ? '1' : '0');
}

/* ---------- 会话维护 ---------- */

export function updateConversation(
  id: string,
  patch: {
    title?: string;
    pinned?: boolean;
    muted?: boolean;
    modelId?: string | null;
    autoReply?: boolean;
    supModel?: string | null;
    maxTurns?: number;
    discussionMode?: 'workflow' | 'free';
    permissionMode?: 'supervised' | 'auto-edit' | 'full';
    maxHumans?: number;
  },
): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.title !== undefined) {
    fields.push('title = ?');
    values.push(patch.title);
  }
  if (patch.permissionMode !== undefined) {
    fields.push('permission_mode = ?');
    values.push(patch.permissionMode);
  }
  if (patch.maxHumans !== undefined) {
    fields.push('max_humans = ?');
    values.push(Math.max(0, Math.min(200, Math.round(Number(patch.maxHumans) || 0))));
  }
  if (patch.pinned !== undefined) {
    fields.push('pinned = ?');
    values.push(patch.pinned ? 1 : 0);
  }
  if (patch.muted !== undefined) {
    fields.push('muted = ?');
    values.push(patch.muted ? 1 : 0);
  }
  if (patch.modelId !== undefined) {
    fields.push('model_id = ?');
    values.push(patch.modelId);
  }
  if (patch.autoReply !== undefined) {
    fields.push('auto_reply = ?');
    values.push(patch.autoReply ? 1 : 0);
  }
  if (patch.supModel !== undefined) {
    fields.push('sup_model = ?');
    values.push(patch.supModel);
  }
  if (patch.maxTurns !== undefined) {
    fields.push('max_turns = ?');
    values.push(patch.maxTurns);
  }
  if (patch.discussionMode !== undefined) {
    fields.push('discussion_mode = ?');
    values.push(patch.discussionMode);
  }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE conversations SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export interface P2PPeer {
  id: string;
  name: string;
  host: string;
  port: number;
  token?: string;
}

export interface P2PState {
  groupId: string;
  hostId: string;
  token: string;
  peers: P2PPeer[];
}

export function getP2PState(conversationId: string): P2PState | null {
  const row = db.prepare(
    'SELECT p2p_group_id, p2p_host_id, p2p_token, p2p_peers FROM conversations WHERE id = ?',
  ).get(conversationId) as any;
  if (!row?.p2p_group_id) return null;
  let peers: P2PPeer[] = [];
  try {
    const parsed = JSON.parse(row.p2p_peers ?? '[]');
    if (Array.isArray(parsed)) peers = parsed;
  } catch { /* ignore */ }
  return {
    groupId: String(row.p2p_group_id),
    hostId: String(row.p2p_host_id ?? ''),
    token: String(row.p2p_token ?? ''),
    peers,
  };
}

export function setP2PState(conversationId: string, patch: Partial<P2PState>): void {
  const fields: string[] = [];
  const values: Array<string | null> = [];
  if (patch.groupId !== undefined) { fields.push('p2p_group_id = ?'); values.push(patch.groupId); }
  if (patch.hostId !== undefined) { fields.push('p2p_host_id = ?'); values.push(patch.hostId); }
  if (patch.token !== undefined) { fields.push('p2p_token = ?'); values.push(patch.token); }
  if (patch.peers !== undefined) { fields.push('p2p_peers = ?'); values.push(JSON.stringify(patch.peers)); }
  if (!fields.length) return;
  values.push(conversationId);
  db.prepare(`UPDATE conversations SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function findConversationByP2PGroup(groupId: string): Conversation | null {
  const row = db.prepare('SELECT * FROM conversations WHERE p2p_group_id = ?').get(groupId) as any;
  return row ? mapConversation(row) : null;
}

/** 给 P2P 群创建远端真人的本地影子记录 */
export function upsertP2PHuman(input: { id: string; name: string; role?: string; color?: string; initial?: string }): Human {
  const existing = getHuman(input.id);
  if (existing) return existing;
  const name = input.name.trim() || '内网同事';
  const fallbackName = `${name}（内网）`;
  try {
    db.prepare('INSERT INTO humans (id, name, role, color, initial, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      input.id,
      name,
      input.role ?? '',
      input.color ?? '#5B8CFF',
      input.initial ?? name.slice(0, 1),
      Date.now(),
    );
  } catch {
    db.prepare('INSERT OR IGNORE INTO humans (id, name, role, color, initial, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      input.id,
      fallbackName,
      input.role ?? '',
      input.color ?? '#5B8CFF',
      input.initial ?? name.slice(0, 1),
      Date.now(),
    );
  }
  return getHuman(input.id)!;
}

/** 打开一个和远端真人的 P2P 单聊：本地建影子真人 + 单聊会话，记录对方连接信息 */
export function ensureP2PDm(peer: {
  id: string;
  name: string;
  role?: string;
  color?: string;
  initial?: string;
  host: string;
  port: number;
}): Conversation {
  const human = upsertP2PHuman({
    id: peer.id,
    name: peer.name,
    role: peer.role,
    color: peer.color,
    initial: peer.initial,
  });
  const dmId = `cv_dm_${peer.id}`;
  let conv = getConversation(dmId);
  const at = Date.now();
  if (conv) {
    // 对方 IP/端口可能变化，刷新一下
    setP2PState(dmId, { peers: [{ id: peer.id, name: peer.name, host: peer.host, port: peer.port, token: '' }] });
    return conv;
  }
  db.prepare(
    'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, p2p_group_id, p2p_host_id, p2p_token, p2p_peers, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?, ?, ?, ?, ?)',
  ).run(
    dmId,
    'dm',
    peer.name || '内网同事',
    `pdm_${peer.id}`,
    peer.id,
    '',
    JSON.stringify([{ id: peer.id, name: peer.name, host: peer.host, port: peer.port, token: '' }]),
    at,
    at,
  );
  addMember(dmId, human.id, 'human');
  return getConversation(dmId)!;
}

/** 所有 P2P 会话里登记过的对端 IP（用于校验文件回源来源是否可信） */
export function p2pPeerHosts(): string[] {
  const rows = db
    .prepare("SELECT p2p_peers FROM conversations WHERE p2p_peers IS NOT NULL AND p2p_peers <> ''")
    .all() as Array<{ p2p_peers: string }>;
  const hosts = new Set<string>();
  for (const row of rows) {
    try {
      const arr = JSON.parse(row.p2p_peers ?? '[]');
      if (!Array.isArray(arr)) continue;
      for (const p of arr) {
        const host = String((p as { host?: string })?.host ?? '').trim();
        if (host) hosts.add(host);
      }
    } catch {
      /* ignore */
    }
  }
  return [...hosts];
}

/** 读 P2P 单聊的远端连接信息；不是 P2P 单聊返回 null */
export function getP2PDmPeer(conversationId: string): P2PPeer | null {
  const conv = getConversation(conversationId);
  if (!conv || conv.type !== 'dm' || !conv.p2pHostId) return null;
  const peer = getP2PState(conversationId)?.peers?.[0];
  if (!peer?.host || !peer.port) return null;
  return peer;
}

/** 给 P2P 群创建远端智能体的本地影子（不包含模型/系统提示，执行在创建者机器） */
export function upsertP2PAgent(input: {
  id: string;
  name: string;
  role?: string;
  color?: string;
  initial?: string;
  skills?: string[];
}): Agent {
  const existing = getAgent(input.id);
  if (existing) return existing;
  const name = input.name.trim() || '内网智能体';
  try {
    db.prepare(`
      INSERT INTO agents (id, name, role, color, initial, model_id, system_prompt, skills, kb_ids, created_at, description, visibility, tools, owner_id)
      VALUES (?, ?, ?, ?, ?, NULL, '', ?, '[]', ?, '', 'team', '{}', NULL)
    `).run(
      input.id,
      name,
      input.role ?? '',
      input.color ?? '#5B8CFF',
      input.initial ?? name.slice(0, 1),
      JSON.stringify(input.skills ?? []),
      Date.now(),
    );
  } catch {
    /* 影子已存在 */
  }
  return getAgent(input.id)!;
}

export function deleteConversation(id: string): void {
  db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(id);
  db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
}

export function addMember(conversationId: string, agentId: string, memberType: 'agent' | 'human' = 'agent'): void {
  // 本地智能体加入群聊时套用它的默认活跃度设置；真人与远端影子成员保持原有默认值
  const agent = memberType === 'agent' ? getAgent(agentId) : null;
  const activity = agent ? normalizeAgentActivity(agent.defaultActivity) : 'realtime';
  const intervalSecs = agent ? normalizeAgentIntervalSecs(agent.defaultIntervalSecs) : 30;
  db.prepare(
    "INSERT OR IGNORE INTO conversation_members (conversation_id, member_type, member_id, muted, talk, activity, interval_secs) VALUES (?, ?, ?, 0, 'normal', ?, ?)",
  ).run(conversationId, memberType, agentId, activity, intervalSecs);
}

export function removeMember(conversationId: string, agentId: string): void {
  db.prepare('DELETE FROM conversation_members WHERE conversation_id = ? AND member_id = ?').run(
    conversationId,
    agentId,
  );
}

/* ---------- 真人 ---------- */

export interface Human {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  /** 自定义头像（data URL 或图片地址） */
  avatar?: string;
  simulated?: boolean;
  /** 备注：本机给这个人起的别名（留空表示用原名） */
  remark?: string;
  /** 最后一次报在线心跳的时间（毫秒），0 表示从没登录过 */
  lastSeen?: number;
  createdAt: number;
}

const HUMAN_COLORS = ['#5B8CFF', '#3DDC97', '#F5A524', '#C77DFF', '#FF7A9C', '#37C3D6', '#A0E85C', '#FF9F5A'];

const mapHuman = (r: any): Human => ({
  id: r.id,
  name: r.name,
  role: r.role ?? '',
  color: r.color ?? '#5B8CFF',
  initial: r.initial ?? '人',
  avatar: r.avatar ?? '',
  simulated: !!r.simulated,
  remark: r.remark ?? '',
  lastSeen: Number(r.last_seen ?? 0),
  createdAt: r.created_at,
});

export function getHuman(id: string): Human | null {
  const row = db.prepare('SELECT * FROM humans WHERE id = ?').get(id) as any;
  return row ? mapHuman(row) : null;
}

export function listHumans(): Human[] {
  return (db.prepare('SELECT * FROM humans ORDER BY created_at ASC').all() as any[]).map(mapHuman);
}

/** 记一次在线心跳（持久化，服务重启后仍能判断最近在线） */
export function touchHumanSeen(id: string, ts = Date.now()): void {
  db.prepare('UPDATE humans SET last_seen = ? WHERE id = ?').run(ts, id);
}

/** 按名字找或建一个真人（登录时调用） */export function upsertHuman(input: { name: string; role?: string; color?: string; initial?: string; avatar?: string }): Human {
  const name = input.name.trim();
  const existing = db.prepare('SELECT * FROM humans WHERE name = ?').get(name) as any;
  if (existing) {
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (input.role !== undefined) { sets.push('role = ?'); vals.push(input.role); }
    if (input.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(input.color)) { sets.push('color = ?'); vals.push(input.color); }
    if (input.initial !== undefined && input.initial.trim()) { sets.push('initial = ?'); vals.push(input.initial.trim().slice(0, 2)); }
    if (input.avatar !== undefined) { sets.push('avatar = ?'); vals.push(input.avatar); }
    if (sets.length) {
      vals.push(existing.id);
      db.prepare(`UPDATE humans SET ${sets.join(', ')} WHERE id = ?`).run(...vals as any[]);
    }
    return getHuman(existing.id)!;
  }
  const id = `hu_${Date.now().toString(36)}`;
  const color = input.color && /^#[0-9a-fA-F]{6}$/.test(input.color)
    ? input.color
    : HUMAN_COLORS[Math.abs([...name].reduce((n, ch) => n + ch.charCodeAt(0), 0)) % HUMAN_COLORS.length]!;
  db.prepare('INSERT INTO humans (id, name, role, color, initial, avatar, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    id,
    name,
    input.role ?? '',
    color,
    input.initial?.trim().slice(0, 2) || name.slice(0, 1) || '人',
    input.avatar ?? '',
    Date.now(),
  );
  return getHuman(id)!;
}

/** 更新真人自己的资料（名字、职位、头像颜色/自定义头像） */
export function updateHumanProfile(id: string, patch: { name?: string; role?: string; color?: string; initial?: string; avatar?: string }): Human | null {
  const existing = getHuman(id);
  if (!existing) return null;
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (patch.name !== undefined && patch.name.trim()) { sets.push('name = ?'); vals.push(patch.name.trim()); }
  if (patch.role !== undefined) { sets.push('role = ?'); vals.push(patch.role.trim()); }
  if (patch.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(patch.color)) { sets.push('color = ?'); vals.push(patch.color); }
  if (patch.initial !== undefined && patch.initial.trim()) { sets.push('initial = ?'); vals.push(patch.initial.trim().slice(0, 2)); }
  if (patch.avatar !== undefined) { sets.push('avatar = ?'); vals.push(String(patch.avatar)); }
  if (sets.length) {
    vals.push(id);
    db.prepare(`UPDATE humans SET ${sets.join(', ')} WHERE id = ?`).run(...vals as any[]);
  }
  return getHuman(id);
}

/**
 * 设置真人备注（本机显示用）。
 * 会话成员名也跟着改，这样聊天里、@ 列表里看到的都是备注；清空则恢复原名。
 */
export function setHumanRemark(id: string, remark: string, name?: string): Human | null {
  if (!id) return null;
  let human = getHuman(id);
  if (!human) {
    // 还没聊过的内网同事：先补一条影子真人，备注才有地方存。
    // humans.name 是 UNIQUE：同名记录已存在时 INSERT OR IGNORE 会被静默丢弃，
    // 所以要在冲突时退回到「带后缀的名字」，否则备注永远存不进去（表现为点了没反应）。
    const display = (name ?? '').trim() || '同事';
    const candidates = [display, `${display}（内网）`, `${display}（${id.slice(-4)}）`];
    for (const candidate of candidates) {
      db.prepare('INSERT OR IGNORE INTO humans (id, name, role, color, initial, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
        id,
        candidate,
        '',
        '#5B8CFF',
        display.slice(0, 1) || '人',
        Date.now(),
      );
      human = getHuman(id);
      if (human) break;
    }
    if (!human) return null;
  }
  const value = remark.trim().slice(0, 40);
  db.prepare('UPDATE humans SET remark = ? WHERE id = ?').run(value, id);
  // 历史消息里的显示名也一起改，聊天记录看着才一致；清空备注则恢复原名
  db.prepare("UPDATE messages SET author_name = ? WHERE author_id = ? AND author_type = 'human'").run(
    value || human.name,
    id,
  );
  return getHuman(id);
}

/* ---------- 聊天逻辑图 ---------- */

export function getWorkflow(conversationId: string): GroupWorkflow | null {
  const row = db.prepare('SELECT * FROM group_workflows WHERE conversation_id = ?').get(conversationId) as any;
  if (!row) return null;
  try {
    const graph = JSON.parse(row.graph) as GroupWorkflow;
    return { ...graph, version: row.version, updatedAt: row.updated_at };
  } catch {
    return null;
  }
}

export function saveWorkflow(conversationId: string, graph: GroupWorkflow): GroupWorkflow {
  const prev = db.prepare('SELECT version FROM group_workflows WHERE conversation_id = ?').get(conversationId) as any;
  const version = (prev?.version ?? 0) + 1;
  const updatedAt = Date.now();
  const next: GroupWorkflow = { ...graph, version, updatedAt };
  db.prepare(
    `INSERT INTO group_workflows (conversation_id, graph, version, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(conversation_id) DO UPDATE SET graph = excluded.graph, version = excluded.version, updated_at = excluded.updated_at`,
  ).run(conversationId, JSON.stringify(next), version, updatedAt);
  // 改了流程就重新启用：下次发消息会再走一遍
  setWorkflowDone(conversationId, false);
  broadcast('workflow', { conversationId, version }, conversationId);
  return next;
}

/** 标记流程是否已出结论：done=true 表示已跑完，后续消息走自由对话 */
export function setWorkflowDone(conversationId: string, done: boolean): void {
  db.prepare('UPDATE conversations SET workflow_done = ? WHERE id = ?').run(done ? 1 : 0, conversationId);
}

export function deleteWorkflow(conversationId: string): void {
  db.prepare('DELETE FROM group_workflows WHERE conversation_id = ?').run(conversationId);
  db.prepare('DELETE FROM workflow_runs WHERE conversation_id = ?').run(conversationId);
}

export function createWorkflowRun(input: {
  conversationId: string;
  graphVersion: number;
  inputMessageId?: string | null;
}): string {
  const id = `wfr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    'INSERT INTO workflow_runs (id, conversation_id, graph_version, input_message_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, input.conversationId, input.graphVersion, input.inputMessageId ?? null, 'running', Date.now());
  return id;
}

export function updateWorkflowRun(
  id: string,
  patch: { status?: string; currentNode?: string | null; endedAt?: number | null },
): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.status !== undefined) { fields.push('status = ?'); values.push(patch.status); }
  if (patch.currentNode !== undefined) { fields.push('current_node = ?'); values.push(patch.currentNode); }
  if (patch.endedAt !== undefined) { fields.push('ended_at = ?'); values.push(patch.endedAt); }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE workflow_runs SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function addWorkflowStep(input: {
  runId: string;
  nodeId: string;
  agentId?: string | null;
  status: string;
  verdict?: string | null;
  text?: string | null;
}): string {
  const id = `wfs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    'INSERT INTO workflow_steps (id, run_id, node_id, agent_id, status, verdict, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    id,
    input.runId,
    input.nodeId,
    input.agentId ?? null,
    input.status,
    input.verdict ?? null,
    input.text ?? null,
    Date.now(),
  );
  return id;
}

/* ---------- 效能中心：智能体执行记录与评分 ---------- */

export interface AgentRunStep {
  name: string;
  detail?: string;
  status?: 'ok' | 'warn' | 'fail' | 'running';
  tool?: string[];
  at?: number;
  durMs?: number;
  toolId?: string;
}

export interface AgentRun {
  id: string;
  conversationId: string;
  agentId: string;
  agentName: string;
  taskId: string | null;
  category: string;
  modelId: string;
  status: string;
  startedAt: number;
  endedAt: number;
  durationMs: number;
  steps: AgentRunStep[];
  tools: string[];
  error: string;
  createdAt: number;
}

function mapAgentRun(r: any): AgentRun {
  const parse = <T>(raw: string, fallback: T): T => {
    try { return JSON.parse(raw) as T; } catch { return fallback; }
  };
  return {
    id: r.id,
    conversationId: r.conversation_id ?? '',
    agentId: r.agent_id ?? '',
    agentName: r.agent_name ?? '',
    taskId: r.task_id ?? null,
    category: r.category ?? '',
    modelId: r.model_id ?? '',
    status: r.status ?? 'done',
    startedAt: Number(r.started_at) || 0,
    endedAt: Number(r.ended_at) || 0,
    durationMs: Number(r.duration_ms) || 0,
    steps: parse<AgentRunStep[]>(r.steps || '[]', []),
    tools: parse<string[]>(r.tools || '[]', []),
    error: r.error ?? '',
    createdAt: Number(r.created_at) || 0,
  };
}

export function addAgentRun(input: {
  id?: string;
  conversationId?: string;
  agentId: string;
  agentName?: string;
  taskId?: string | null;
  category?: string;
  modelId?: string;
  status?: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  steps?: AgentRunStep[];
  tools?: string[];
  error?: string;
}): AgentRun {
  const id = input.id ?? `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const endedAt = input.endedAt ?? Date.now();
  const durationMs = Math.max(0, input.durationMs ?? (endedAt - input.startedAt));
  db.prepare(
    `INSERT OR REPLACE INTO agent_runs
       (id, conversation_id, agent_id, agent_name, task_id, category, model_id, status, started_at, ended_at, duration_ms, steps, tools, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.conversationId ?? '',
    input.agentId,
    input.agentName ?? '',
    input.taskId ?? null,
    input.category ?? '',
    input.modelId ?? '',
    input.status ?? 'done',
    input.startedAt,
    endedAt,
    durationMs,
    JSON.stringify(input.steps ?? []),
    JSON.stringify(input.tools ?? []),
    input.error ?? '',
    Date.now(),
  );
  return mapAgentRun(db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id));
}

export function listAgentRuns(agentId?: string, since = 0, limit = 300): AgentRun[] {
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (agentId) { where.push('agent_id = ?'); args.push(agentId); }
  if (since > 0) { where.push('started_at >= ?'); args.push(since); }
  const sql = `SELECT * FROM agent_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC LIMIT ?`;
  args.push(Math.max(1, Math.min(2000, limit)));
  return (db.prepare(sql).all(...args as any[]) as any[]).map(mapAgentRun);
}

export function getLatestAgentRun(agentId: string): AgentRun | null {
  const r = db.prepare('SELECT * FROM agent_runs WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1').get(agentId) as any;
  return r ? mapAgentRun(r) : null;
}

export interface AgentEvaluation {
  agentId: string;
  scores: Record<string, number>;
  composite: number;
  status: string;
  suggestions: Array<{
    id: string;
    dimension: string;
    title: string;
    detail: string;
    delta: Record<string, number>;
    applied?: boolean;
  }>;
  analyzedAt: number;
  analyzer: string;
  updatedAt: number;
}

function mapAgentEvaluation(r: any): AgentEvaluation {
  const parse = <T>(raw: string, fallback: T): T => {
    try { return JSON.parse(raw) as T; } catch { return fallback; }
  };
  const scores = parse<Record<string, number>>(r.scores || '{}', {});
  return {
    agentId: r.agent_id,
    scores,
    composite: Number(r.composite) || 0,
    status: r.status ?? '',
    suggestions: parse<AgentEvaluation['suggestions']>(r.suggestions || '[]', []),
    analyzedAt: Number(r.analyzed_at) || 0,
    analyzer: r.analyzer ?? '',
    updatedAt: Number(r.updated_at) || 0,
  };
}

export function getAgentEvaluation(agentId: string): AgentEvaluation | null {
  const r = db.prepare('SELECT * FROM agent_evaluations WHERE agent_id = ?').get(agentId) as any;
  return r ? mapAgentEvaluation(r) : null;
}

export function listAgentEvaluations(): AgentEvaluation[] {
  return (db.prepare('SELECT * FROM agent_evaluations').all() as any[]).map(mapAgentEvaluation);
}

export function saveAgentEvaluation(input: {
  agentId: string;
  scores: Record<string, number>;
  composite: number;
  status: string;
  suggestions: AgentEvaluation['suggestions'];
  analyzedAt?: number;
  analyzer?: string;
}): AgentEvaluation {
  const now = Date.now();
  db.prepare(
    `INSERT INTO agent_evaluations (agent_id, scores, composite, status, suggestions, analyzed_at, analyzer, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       scores = excluded.scores, composite = excluded.composite, status = excluded.status,
       suggestions = excluded.suggestions, analyzed_at = excluded.analyzed_at,
       analyzer = excluded.analyzer, updated_at = excluded.updated_at`,
  ).run(
    input.agentId,
    JSON.stringify(input.scores),
    input.composite,
    input.status,
    JSON.stringify(input.suggestions),
    input.analyzedAt ?? now,
    input.analyzer ?? 'heuristic',
    now,
  );
  return getAgentEvaluation(input.agentId)!;
}
