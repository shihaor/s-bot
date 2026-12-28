import { db } from './db.js';
import { getAgent, getHuman, listTasks } from './repo.js';
import { getLanIdentity } from './lan.js';

export interface AgentUsageUser {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  isLocal: boolean;
  /** 该用户向该智能体发起的提问/任务请求数 */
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
  /** 使用人数（基于本机记录：在当前终端对话/群聊中实际发过言的真人 + 当前账号） */
  users: {
    total: number;
    local: number;
    colleagues: number;
    list: AgentUsageUser[];
  };
  /** 处理问题数：包含该智能体的会话中，真人发出的提问/任务请求消息数 */
  questions: number;
  /** 智能体自己的回复消息数 */
  replies: number;
  errorReplies: number;
  /** 所选周期内有互动的会话数 */
  conversations: number;
  tasks: {
    total: number;
    done: number;
    canceled: number;
    open: number;
    overdue: number;
    completionRate: number | null;
  };
  /** 最近一次使用时间（不限于所选周期） */
  lastUsedAt: number;
  trend: AgentUsageTrendPoint[];
  recent: AgentUsageRecentItem[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function clip(text: string, max = 120): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

export function buildAgentUsage(agentId: string, days = 30, selfUserId = ''): AgentUsageReport | null {
  const agent = getAgent(agentId);
  if (!agent) return null;

  const now = Date.now();
  const rangeDays = Math.min(365, Math.max(1, Math.round(days) || 30));
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (rangeDays - 1));
  const since = start.getTime();

  // 当前本机账号信息：优先使用已登录真人资料，其次使用本地个人资料（LAN identity）
  const selfHuman = selfUserId ? getHuman(selfUserId) : null;
  const lan = getLanIdentity();
  const lanName = String(lan.name ?? '').trim();
  const usableLanName = lanName && lanName !== '未知' && lanName !== 'S-BOT 用户' ? lanName : '';
  const localName = selfHuman?.remark || selfHuman?.name || usableLanName || '我';
  const localRole = usableLanName ? String(lan.role ?? '') : '';
  const localUser: AgentUsageUser = {
    id: selfUserId || selfHuman?.id || '__local__',
    name: localName,
    role: selfHuman?.role || localRole,
    color: selfHuman?.color || lan.color || '#5B8CFF',
    initial: (selfHuman?.initial || (usableLanName ? lan.initial : '') || localName.slice(0, 1)).slice(0, 2),
    isLocal: true,
    messages: 0,
    lastAt: 0,
  };

  // 包含该智能体的会话
  const convRows = db.prepare(
    `SELECT c.id, c.title, c.type
       FROM conversations c
       JOIN conversation_members cm ON cm.conversation_id = c.id
      WHERE cm.member_type = 'agent' AND cm.member_id = ?`,
  ).all(agentId) as Array<{ id: string; title: string; type: string }>;
  const convById = new Map(convRows.map((c) => [c.id, c]));

  const msgRows = db.prepare(
    `SELECT m.id, m.conversation_id, m.author_type, m.author_id, m.author_name, m.text, m.status, m.created_at
       FROM messages m
       JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
      WHERE cm.member_type = 'agent' AND cm.member_id = ?
        AND m.created_at >= ? AND m.created_at <= ?
      ORDER BY m.created_at ASC`,
  ).all(agentId, since, now) as Array<{
    id: string;
    conversation_id: string;
    author_type: string;
    author_id: string | null;
    author_name: string | null;
    text: string;
    status: string;
    created_at: number;
  }>;

  const userMap = new Map<string, AgentUsageUser>();
  const ensureLocal = (): AgentUsageUser => {
    const cur = userMap.get(localUser.id) ?? { ...localUser };
    userMap.set(cur.id, cur);
    return cur;
  };

  function resolveHumanUser(row: { author_id: string | null; author_name: string | null }): AgentUsageUser {
    const id = row.author_id || `name:${row.author_name || '同事'}`;
    if (selfUserId && id === selfUserId) return ensureLocal();
    const existing = userMap.get(id);
    if (existing) return existing;
    const h = row.author_id ? getHuman(row.author_id) : null;
    const name = h?.remark || h?.name || row.author_name || '同事';
    const user: AgentUsageUser = {
      id,
      name,
      role: h?.role || '',
      color: h?.color || '#5B8CFF',
      initial: (h?.initial || name.slice(0, 1)).slice(0, 2),
      isLocal: false,
      messages: 0,
      lastAt: 0,
    };
    userMap.set(id, user);
    return user;
  }

  const convStats = new Map<string, {
    questions: number;
    replies: number;
    lastAt: number;
    lastQuestion?: { text: string; actorName: string; at: number };
  }>();
  const ensureConvStat = (id: string) => {
    const cur = convStats.get(id) ?? { questions: 0, replies: 0, lastAt: 0 };
    convStats.set(id, cur);
    return cur;
  };

  const trendMap = new Map<string, AgentUsageTrendPoint>();
  for (let i = 0; i < rangeDays; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const key = dayKey(d.getTime());
    trendMap.set(key, { date: key, label: `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`, questions: 0, replies: 0, tasks: 0 });
  }

  let questions = 0;
  let replies = 0;
  let errorReplies = 0;

  for (const row of msgRows) {
    const stat = ensureConvStat(row.conversation_id);
    const trend = trendMap.get(dayKey(row.created_at));
    if (row.author_type === 'agent') {
      if (row.author_id !== agentId) continue;
      replies += 1;
      stat.replies += 1;
      if (row.status === 'error' || row.status === 'interrupted') errorReplies += 1;
      if (row.created_at > stat.lastAt) stat.lastAt = row.created_at;
      if (trend) trend.replies += 1;
      continue;
    }
    if (row.author_type !== 'user' && row.author_type !== 'human') continue;
    const user = row.author_type === 'user' ? ensureLocal() : resolveHumanUser(row);
    user.messages += 1;
    if (row.created_at > user.lastAt) user.lastAt = row.created_at;
    questions += 1;
    stat.questions += 1;
    if (row.created_at > stat.lastAt) stat.lastAt = row.created_at;
    if (!stat.lastQuestion || row.created_at >= stat.lastQuestion.at) {
      stat.lastQuestion = { text: row.text, actorName: user.name, at: row.created_at };
    }
    if (trend) trend.questions += 1;
  }

  // 任务统计（与效能诊断保持一致：周期内创建或完成的、指派给该智能体的任务）
  const allAgentTasks = listTasks().filter((t) => t.assigneeId === agentId);
  const tasks = allAgentTasks.filter((t) => (
    (t.createdAt >= since && t.createdAt <= now) ||
    ((t.completedAt ?? 0) >= since && (t.completedAt ?? 0) <= now)
  ));
  const tasksDone = tasks.filter((t) => t.status === 'done').length;
  const tasksCanceled = tasks.filter((t) => t.status === 'canceled').length;
  const tasksOpen = tasks.filter((t) => t.status !== 'done' && t.status !== 'canceled').length;
  const tasksOverdue = tasks.filter((t) => t.status !== 'done' && t.status !== 'canceled' && (t.dueDate ?? 0) > 0 && (t.dueDate ?? 0) < now).length;
  const taskBase = tasks.filter((t) => t.status !== 'canceled').length;
  const completionRate = taskBase ? Math.round((tasksDone / taskBase) * 1000) / 1000 : null;

  for (const t of tasks) {
    const at = t.completedAt && t.completedAt >= since && t.completedAt <= now ? t.completedAt : t.createdAt;
    const trend = trendMap.get(dayKey(at));
    if (trend) trend.tasks += 1;
  }
  // 只有指派任务、没有对话消息时，至少把当前账号算作使用过
  if (tasks.length > 0 && !userMap.has(localUser.id)) {
    const cur = ensureLocal();
    const lastTaskAt = Math.max(...tasks.map((t) => t.completedAt || t.createdAt));
    cur.lastAt = Math.max(cur.lastAt, lastTaskAt);
  }

  // 最近一次使用时间：跨周期取全部历史
  const lastMsgRow = db.prepare(
    `SELECT MAX(m.created_at) AS lastAt
       FROM messages m
       JOIN conversation_members cm ON cm.conversation_id = m.conversation_id
      WHERE cm.member_type = 'agent' AND cm.member_id = ?
        AND (m.author_type IN ('user', 'human') OR (m.author_type = 'agent' AND m.author_id = ?))`,
  ).get(agentId, agentId) as { lastAt: number | null } | undefined;
  const lastTaskAt = allAgentTasks.reduce((max, t) => Math.max(max, t.completedAt || t.createdAt), 0);
  const lastUsedAt = Math.max(Number(lastMsgRow?.lastAt ?? 0), lastTaskAt);

  const activeConvIds = new Set<string>();
  for (const [cid, st] of convStats) {
    if (st.questions > 0 || st.replies > 0) activeConvIds.add(cid);
  }

  const userList = [...userMap.values()].sort((a, b) => {
    if (a.isLocal !== b.isLocal) return a.isLocal ? -1 : 1;
    return b.messages - a.messages || b.lastAt - a.lastAt;
  });
  const colleagues = userList.filter((u) => !u.isLocal).length;

  const recent: AgentUsageRecentItem[] = [];
  for (const [cid, st] of convStats) {
    const conv = convById.get(cid);
    if (!conv || !st.lastQuestion) continue;
    recent.push({
      id: `conv:${cid}`,
      kind: 'conversation',
      title: conv.title || (conv.type === 'group' ? '群聊' : '私聊'),
      conversationId: cid,
      conversationType: conv.type,
      actorName: st.lastQuestion.actorName,
      summary: clip(st.lastQuestion.text),
      at: st.lastAt || st.lastQuestion.at,
    });
  }
  for (const t of tasks) {
    recent.push({
      id: `task:${t.id}`,
      kind: 'task',
      title: t.title,
      actorName: t.creatorName || '',
      summary: t.status === 'done' ? '已完成' : t.status === 'canceled' ? '已取消' : '进行中',
      status: t.status,
      at: t.completedAt || t.createdAt,
    });
  }
  recent.sort((a, b) => b.at - a.at);

  return {
    agentId,
    rangeDays,
    since,
    generatedAt: now,
    users: {
      total: userList.length,
      local: userList.some((u) => u.isLocal) ? 1 : 0,
      colleagues,
      list: userList,
    },
    questions,
    replies,
    errorReplies,
    conversations: activeConvIds.size,
    tasks: {
      total: tasks.length,
      done: tasksDone,
      canceled: tasksCanceled,
      open: tasksOpen,
      overdue: tasksOverdue,
      completionRate,
    },
    lastUsedAt,
    trend: [...trendMap.values()],
    recent: recent.slice(0, 8),
  };
}
