import {
  addAgentRun,
  getAgent,
  getAgentEvaluation,
  getDefaultModel,
  getLatestAgentRun,
  getSettings,
  listAgentRuns,
  listAgentVersions,
  listAgents,
  listConversations,
  listMessages,
  listTasks,
  recordAgentVersion,
  saveAgentEvaluation,
  updateAgent,
  type AgentEvaluation,
  type AgentRun,
  type AgentRunStep,
} from './repo.js';
import { manifestFromAgent } from './agentSchema.js';
import { CATEGORY_BASELINE_HOURS, TASK_CATEGORIES, TaskCategory, normalizeTaskCategory } from './taskCategory.js';
import { completeChat, type ModelConfig } from './runtime.js';
import { readLocalSkills } from './opencode.js';
import { listDatasets } from './ragflow.js';
import type { Agent, Conversation, Task } from '@sbot/shared';

export const EFF_DIMS = [
  { key: 'understanding', label: '需求理解', weight: 20 },
  { key: 'coding', label: '代码实现', weight: 25 },
  { key: 'context', label: '上下文理解', weight: 15 },
  { key: 'exception', label: '异常处理', weight: 15 },
  { key: 'testing', label: '测试执行', weight: 15 },
  { key: 'tools', label: '工具使用', weight: 10 },
] as const;
export type EffDimKey = (typeof EFF_DIMS)[number]['key'];
export type EffScores = Record<EffDimKey, number>;

export type EfficiencyRangeKey = '7d' | '30d' | 'quarter';

export function rangeInfo(keyRaw: string): { key: EfficiencyRangeKey; from: number; to: number; label: string } {
  const now = Date.now();
  const key: EfficiencyRangeKey = keyRaw === '7d' || keyRaw === 'quarter' ? keyRaw : '30d';
  let from: number;
  if (key === '7d') from = now - 7 * 24 * 3600 * 1000;
  else if (key === 'quarter') {
    const d = new Date(now);
    from = new Date(d.getFullYear(), Math.floor(d.getMonth() / 3) * 3, 1, 0, 0, 0, 0).getTime();
  } else from = now - 30 * 24 * 3600 * 1000;
  return { key, from, to: now, label: key === '7d' ? '近 7 天' : key === 'quarter' ? '本季度' : '近 30 天' };
}

function round1(n: number): number { return Math.round(n * 10) / 10; }
function clamp(n: number, min = 0, max = 100): number { return Math.max(min, Math.min(max, n)); }

export function computeComposite(scores: Partial<EffScores>): number {
  return round1(EFF_DIMS.reduce((sum, d) => sum + (Number(scores[d.key]) || 0) * d.weight / 100, 0));
}

export function statusOf(composite: number, scores: Partial<EffScores>): { key: 'excellent' | 'good' | 'optimize'; label: string } {
  const low = EFF_DIMS.some((d) => Number(scores[d.key] ?? 100) < 60);
  if (low || composite < 80) return { key: 'optimize', label: '需要优化' };
  if (composite >= 88) return { key: 'excellent', label: '优秀' };
  return { key: 'good', label: '良好' };
}

function normalizeScores(raw: Record<string, unknown> | undefined, fallback: EffScores): EffScores {
  const out = { ...fallback };
  for (const d of EFF_DIMS) {
    const n = Number(raw?.[d.key]);
    if (Number.isFinite(n)) out[d.key] = Math.round(clamp(n, 0, 100));
  }
  return out;
}

function fmtDuration(ms: number): string {
  if (!ms || ms <= 0) return '—';
  const sec = Math.round(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

function fmtClock(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function taskCategory(t: Task): TaskCategory {
  return t.category && (TASK_CATEGORIES as readonly string[]).includes(t.category)
    ? (t.category as TaskCategory)
    : normalizeTaskCategory(t.category, t.title, t.description, t.source ?? '');
}

function taskActualHours(t: Task, runsForTask: AgentRun[]): number | null {
  const linked = runsForTask.filter((r) => r.taskId === t.id && r.durationMs > 0);
  if (linked.length) return linked.reduce((s, r) => s + r.durationMs, 0) / 3600_000 / linked.length;
  if (t.completedAt && t.createdAt && t.completedAt > t.createdAt) return (t.completedAt - t.createdAt) / 3600_000;
  const anyRun = runsForTask.find((r) => r.conversationId === t.conversationId && r.durationMs > 0);
  if (anyRun) return anyRun.durationMs / 3600_000;
  return null;
}

function savedHoursForTask(t: Task, runsForTask: AgentRun[]): number {
  if (t.status !== 'done' && !runsForTask.some((r) => r.taskId === t.id)) return 0;
  const cat = taskCategory(t);
  const actual = taskActualHours(t, runsForTask);
  const baseline = CATEGORY_BASELINE_HOURS[cat] ?? 1.0;
  return Math.max(0, baseline - (actual ?? 0));
}

function buildBaselineScores(agent: Agent, tasks: Task[], runs: AgentRun[]): EffScores {
  if (!tasks.length && !runs.length) {
    return { understanding: 82, coding: 82, context: 82, exception: 82, testing: 82, tools: 82 };
  }
  const runCount = runs.length;
  const doneRuns = runs.filter((r) => r.status === 'done').length;
  const failedRuns = runs.filter((r) => r.status === 'error').length;
  const successRate = runCount ? doneRuns / runCount : (tasks.length ? tasks.filter((t) => t.status === 'done').length / tasks.length : 0.75);
  const completionRate = tasks.length ? tasks.filter((t) => t.status === 'done').length / tasks.length : successRate;
  const tools = [...new Set(runs.flatMap((r) => r.tools))];
  const lower = tools.map((t) => t.toLowerCase());
  const hasWrite = lower.some((t) => /(write|edit|patch|create|apply)/.test(t)) || tasks.some((t) => taskCategory(t) === '代码开发');
  const testRuns = runs.filter((r) => r.tools.some((t) => /(test|shell|curl|http|jmeter|playwright)/i.test(t)) || r.steps.some((s) => /测试|校验|验证|test/i.test(s.name))).length;
  const testRatio = runCount ? testRuns / runCount : (tasks.some((t) => taskCategory(t) === '测试验证') ? 1 : 0.45);
  const hasContext = (agent.kbIds?.length ?? 0) > 0 || (agent.skills?.length ?? 0) > 0 || runCount > 0;
  return {
    understanding: clamp(Math.round(66 + completionRate * 20 + (tasks.length ? 6 : 0))),
    coding: clamp(Math.round(64 + successRate * 22 + (hasWrite ? 8 : 0))),
    context: clamp(Math.round(68 + ((agent.kbIds?.length ?? 0) ? 6 : 0) + ((agent.skills?.length ?? 0) ? 4 : 0) + Math.min(8, runCount * 2) + (hasContext ? 2 : 0))),
    exception: clamp(Math.round(62 + successRate * 24 + (failedRuns === 0 && runCount > 0 ? 6 : 0))),
    testing: clamp(Math.round(58 + testRatio * 30 + successRate * 8)),
    tools: clamp(Math.round(66 + Math.min(18, tools.length * 4) + (runCount ? 4 : 0))),
  };
}

/** 基于本地指标生成可解释的启发式优化建议（无可用模型时的保底方案） */
function heuristicSuggestions(scores: EffScores): AgentEvaluation['suggestions'] {
  const templates: Record<EffDimKey, { title: string; detail: string; extra?: Partial<Record<EffDimKey, number>> }> = {
    understanding: { title: '先确认验收标准与边界再开始执行', detail: '任务开始时先用 1~2 句话复述目标、约束和验收标准，确认口径后再动手，减少返工。' },
    coding: { title: '补齐实现后的自检与边界处理', detail: '修改完成后按输入为空、权限不足、重复提交、历史数据兼容四类场景自检，并补充必要的容错分支。' },
    context: { title: '先检索上下文与历史口径', detail: '先读取相关文件、表结构、知识库与近期任务记录，避免遗漏上游依赖或重复已有实现。' },
    exception: { title: '补齐异常分支与失败回退校验', detail: '针对超时、下游失败、空数据等异常路径给出明确处理和回退方式，并在交付前验证。' },
    testing: { title: '自动运行测试并覆盖关键异常路径', detail: '任务收尾前主动运行单测/接口校验，至少覆盖正常、空数据、边界、异常 4 类场景；结果写入任务说明。' },
    tools: { title: '复用已有工具与脚本，减少重复调用', detail: '优先复用团队脚本、SQL 模板和已有工具，减少重复读写同一文件或重复手写逻辑。' },
  };
  const weak = EFF_DIMS
    .map((d) => ({ key: d.key, score: scores[d.key] }))
    .filter((x) => x.score < 88)
    .sort((a, b) => a.score - b.score)
    .slice(0, 3);
  return weak.map(({ key, score }) => {
    const t = templates[key];
    const delta = Math.max(6, Math.min(16, Math.round(88 - score)));
    return {
      id: `sug_${key}`,
      dimension: EFF_DIMS.find((d) => d.key === key)?.label ?? key,
      title: t.title,
      detail: t.detail,
      delta: { [key]: delta } as Partial<Record<EffDimKey, number>>,
      applied: false,
    };
  });
}

interface EffContext {
  range: ReturnType<typeof rangeInfo>;
  agents: Agent[];
  conversations: Conversation[];
  tasks: Task[];
  runs: AgentRun[];
  runsByAgent: Map<string, AgentRun[]>;
  runsByConversation: Map<string, AgentRun[]>;
  tasksByAgent: Map<string, Task[]>;
  convIdsByAgent: Map<string, Set<string>>;
}

function buildContext(rangeKey: string, includeAllRuns = false): EffContext {
  const range = rangeInfo(rangeKey);
  const agents = listAgents();
  const conversations = listConversations();
  const tasks = listTasks().filter((t) => t.createdAt >= range.from);
  const allRuns = includeAllRuns ? listAgentRuns(undefined, 0, 2000) : listAgentRuns(undefined, range.from, 2000);
  const runs = allRuns.filter((r) => r.startedAt >= range.from);
  const convIdsByAgent = new Map<string, Set<string>>();
  for (const c of conversations) {
    for (const m of c.members) {
      if (m.memberType !== 'agent') continue;
      if (!convIdsByAgent.has(m.memberId)) convIdsByAgent.set(m.memberId, new Set());
      convIdsByAgent.get(m.memberId)!.add(c.id);
    }
  }
  const runsByAgent = new Map<string, AgentRun[]>();
  for (const r of runs) {
    if (!runsByAgent.has(r.agentId)) runsByAgent.set(r.agentId, []);
    runsByAgent.get(r.agentId)!.push(r);
  }
  const runsByConversation = new Map<string, AgentRun[]>();
  for (const r of runs) {
    if (!r.conversationId) continue;
    if (!runsByConversation.has(r.conversationId)) runsByConversation.set(r.conversationId, []);
    runsByConversation.get(r.conversationId)!.push(r);
  }
  const tasksByAgent = new Map<string, Task[]>();
  for (const a of agents) {
    const convs = convIdsByAgent.get(a.id) ?? new Set<string>();
    const list = tasks.filter((t) => t.assigneeId === a.id || (t.conversationId && convs.has(t.conversationId)));
    tasksByAgent.set(a.id, list);
  }
  return { range, agents, conversations, tasks, runs, runsByAgent, runsByConversation, tasksByAgent, convIdsByAgent };
}

interface AgentComputed {
  agent: Agent;
  tasks: Task[];
  runs: AgentRun[];
  tasksProcessed: number;
  avgDurationMs: number;
  savedHours: number;
  scores: EffScores;
  composite: number;
  statusKey: 'excellent' | 'good' | 'optimize';
  statusLabel: string;
  evaluation: AgentEvaluation | null;
  analyzed: boolean;
  suggestionCount: number;
  appliedCount: number;
  distribution: Record<string, number>;
}

function computeAgent(agent: Agent, ctx: EffContext): AgentComputed {
  const agentTasks = ctx.tasksByAgent.get(agent.id) ?? [];
  const runs = ctx.runsByAgent.get(agent.id) ?? [];
  const ev = getAgentEvaluation(agent.id);
  const base = buildBaselineScores(agent, agentTasks, runs);
  const scores = ev ? normalizeScores(ev.scores, base) : base;
  const composite = computeComposite(scores);
  const status = statusOf(composite, scores);
  const completed = agentTasks.filter((t) => t.status === 'done' && t.completedAt && t.completedAt > t.createdAt);
  const runDurations = runs.filter((r) => r.durationMs > 0).map((r) => r.durationMs);
  const taskDurations = completed.map((t) => (t.completedAt as number) - t.createdAt);
  const avgDurationMs = runDurations.length
    ? runDurations.reduce((a, b) => a + b, 0) / runDurations.length
    : taskDurations.length
      ? taskDurations.reduce((a, b) => a + b, 0) / taskDurations.length
      : 0;
  let saved = 0;
  if (agentTasks.length) {
    saved = agentTasks.reduce((sum, t) => sum + savedHoursForTask(t, runs), 0);
  } else if (runs.length) {
    saved = runs.reduce((sum, r) => {
      const cat = (r.category && (TASK_CATEGORIES as readonly string[]).includes(r.category) ? r.category : '运维与其他') as TaskCategory;
      return sum + Math.max(0, CATEGORY_BASELINE_HOURS[cat] - r.durationMs / 3600_000);
    }, 0);
  }
  const distribution: Record<string, number> = {};
  const source = agentTasks.length ? agentTasks.map(taskCategory) : runs.map((r) => (TASK_CATEGORIES as readonly string[]).includes(r.category) ? r.category : '运维与其他');
  for (const cat of source) distribution[cat] = (distribution[cat] ?? 0) + 1;
  const appliedCount = ev ? ev.suggestions.filter((s) => s.applied).length : 0;
  return {
    agent,
    tasks: agentTasks,
    runs,
    tasksProcessed: agentTasks.length || runs.length,
    avgDurationMs,
    savedHours: round1(saved),
    scores,
    composite,
    statusKey: status.key,
    statusLabel: status.label,
    evaluation: ev,
    analyzed: !!ev,
    suggestionCount: ev ? ev.suggestions.length : 0,
    appliedCount,
    distribution,
  };
}

function agentViewBrief(c: AgentComputed) {
  return {
    id: c.agent.id,
    name: c.agent.name,
    role: c.agent.role,
    color: c.agent.color,
    initial: c.agent.initial,
    avatar: c.agent.avatar || '',
    owner: c.agent.owner ?? c.agent.group ?? '',
    desc: c.agent.description || '',
    tasks: c.tasksProcessed,
    avgDurationMs: Math.round(c.avgDurationMs),
    avgDurationText: fmtDuration(c.avgDurationMs),
    savedHours: c.savedHours,
    scores: c.scores,
    composite: c.composite,
    status: c.statusLabel,
    statusKey: c.statusKey,
    analyzed: c.analyzed,
    analyzer: c.evaluation?.analyzer ?? '',
    suggestionCount: c.suggestionCount,
    appliedCount: c.appliedCount,
  };
}

function processFromRun(run: AgentRun, ctx: EffContext): {
  title: string; type: string; total: string; id: string; steps: Array<{ name: string; time: string; dur: string; status: string; detail: string; tool?: string[] }>;
} {
  const task = run.taskId ? ctx.tasks.find((t) => t.id === run.taskId) : null;
  const conv = ctx.conversations.find((c) => c.id === run.conversationId);
  const title = task?.title || (run.category ? `${run.category}任务` : `会话处理：${conv?.title ?? '未命名会话'}`);
  const category = run.category || (task ? taskCategory(task) : '运维与其他');
  const steps: AgentRunStep[] = run.steps.length ? run.steps : [
    { name: '需求理解', status: 'ok', detail: '接收任务并明确目标与边界。' },
    { name: '执行输出', status: 'ok', detail: '完成处理并返回结果。' },
  ];
  return {
    title,
    type: category,
    total: fmtDuration(run.durationMs),
    id: task?.id ?? run.id,
    steps: steps.map((s) => ({
      name: s.name,
      time: fmtClock(s.at || run.startedAt),
      dur: fmtDuration(s.durMs ?? 0),
      status: s.status || 'ok',
      detail: s.detail || '',
      tool: s.tool,
    })),
  };
}

function fallbackProcess(agent: Agent, ctx: EffContext) {
  const convIds = ctx.convIdsByAgent.get(agent.id) ?? new Set<string>();
  let latest: { conv: Conversation; msg: any } | null = null;
  for (const cid of convIds) {
    const conv = ctx.conversations.find((c) => c.id === cid);
    if (!conv) continue;
    const msgs = listMessages(cid, 60).filter((m) => m.authorType === 'agent' && m.authorId === agent.id && m.role === 'assistant');
    for (const m of msgs) {
      if (!latest || m.createdAt > latest.msg.createdAt) latest = { conv, msg: m };
    }
  }
  const task = (ctx.tasksByAgent.get(agent.id) ?? []).slice().sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!latest && !task) {
    return { title: '暂无任务执行记录', type: '运维与其他', total: '—', id: '', steps: [{ name: '等待任务', time: '', dur: '—', status: 'warn', detail: '还没有可展示的执行过程，指派任务后再查看。' }] };
  }
  const parts = Array.isArray(latest?.msg?.parts) ? latest!.msg.parts : [];
  const toolNames = parts.filter((p: any) => p && p.type === 'tool').map((p: any) => String(p.name ?? 'tool'));
  const text = String(latest?.msg?.text ?? task?.description ?? '');
  const steps: Array<{ name: string; time: string; dur: string; status: string; detail: string; tool?: string[] }> = [];
  steps.push({ name: '需求理解', time: fmtClock(task?.createdAt ?? latest?.msg?.createdAt ?? 0), dur: '—', status: 'ok', detail: `处理会话「${latest?.conv?.title ?? '任务'}」中的需求：${(task?.description || text || task?.title || '').slice(0, 90)}` });
  steps.push({ name: '读取上下文与工具执行', time: fmtClock(latest?.msg?.createdAt ?? 0), dur: '—', status: toolNames.length ? 'ok' : 'warn', detail: toolNames.length ? `调用了 ${toolNames.length} 次工具，完成上下文读取与执行。` : '未记录到工具调用明细，建议补充自动校验与工具复用。', tool: toolNames.slice(0, 6) });
  steps.push({ name: '输出结论', time: fmtClock(latest?.msg?.createdAt ?? task?.completedAt ?? 0), dur: '—', status: 'ok', detail: (text || task?.title || '已输出处理结果').slice(0, 120) });
  return {
    title: task?.title || (latest ? `会话处理：${latest.conv.title}` : '历史任务'),
    type: task ? taskCategory(task) : '运维与其他',
    total: '—',
    id: task?.id ?? latest?.msg?.id ?? '',
    steps,
  };
}

function buildDetail(agent: Agent, ctx: EffContext, rangeKey: string) {
  const c = computeAgent(agent, ctx);
  const latestRun = ctx.runsByAgent.get(agent.id)?.slice().sort((a, b) => b.startedAt - a.startedAt)[0] ?? getLatestAgentRun(agent.id);
  const process = latestRun ? processFromRun(latestRun, ctx) : fallbackProcess(agent, ctx);
  return {
    ...agentViewBrief(c),
    range: ctx.range,
    version: agent.version || '1.0.0',
    process,
    suggestions: c.evaluation?.suggestions ?? [],
    appliedCount: c.appliedCount,
    analyzed: c.analyzed,
    analyzer: c.evaluation?.analyzer ?? '',
    analyzedAt: c.evaluation?.analyzedAt ?? 0,
  };
}

/** 个人效能中心总览 */
export async function getEfficiencyOverview(rangeKey: string) {
  const ctx = buildContext(rangeKey);
  const computed = ctx.agents.map((a) => computeAgent(a, ctx));
  const ranking = computed.map(agentViewBrief).sort((a, b) => b.composite - a.composite);

  // 个人资源类指标
  const skills = readLocalSkills();
  const boundSkillIds = new Set(ctx.agents.flatMap((a) => a.skills ?? []));
  const enabledSkills = skills.filter((s) => boundSkillIds.has(s.id) || boundSkillIds.has(s.name)).length;
  const sharedSkillIds = new Set(getSettings().sbotSharedSkills ?? []);
  const sharedSkills = skills.filter((s) => sharedSkillIds.has(s.id)).length;

  const kbIds = new Set<string>([...(getSettings().ragflowEnabledKbs ?? []), ...ctx.agents.flatMap((a) => a.kbIds ?? [])]);
  const boundAgents = ctx.agents.filter((a) => (a.kbIds?.length ?? 0) > 0).length;
  let docCount = 0;
  if (kbIds.size > 0 && getSettings().ragflowBaseUrl && getSettings().ragflowApiKey) {
    try {
      const datasets = await Promise.race([
        listDatasets(),
        new Promise<[]>((resolve) => setTimeout(() => resolve([]), 1500)),
      ]);
      const ids = new Set(kbIds);
      docCount = (datasets as Array<{ id: string; documentCount?: number; enabled?: boolean }>)
        .filter((d) => ids.has(d.id) || d.enabled !== false)
        .reduce((sum, d) => sum + (Number(d.documentCount) || 0), 0);
    } catch { /* RAGFlow 不可用不影响其他指标 */ }
  }

  // 任务指标
  const activeTasks = ctx.tasks.filter((t) => t.status !== 'canceled');
  const completedTasks = ctx.tasks.filter((t) => t.status === 'done');
  const doingTasks = ctx.tasks.filter((t) => t.status === 'doing' || t.status === 'awaiting');
  const todoTasks = ctx.tasks.filter((t) => t.status === 'todo');
  const completionRate = activeTasks.length ? round1(completedTasks.length / activeTasks.length * 100) : 0;
  const runDurations = ctx.runs.filter((r) => r.durationMs > 0).map((r) => r.durationMs);
  const completedDurations = completedTasks
    .filter((t) => t.completedAt && t.completedAt > t.createdAt)
    .map((t) => (t.completedAt as number) - t.createdAt);
  const avgDurationMs = runDurations.length
    ? runDurations.reduce((a, b) => a + b, 0) / runDurations.length
    : completedDurations.length
      ? completedDurations.reduce((a, b) => a + b, 0) / completedDurations.length
      : 0;

  const pieSource = ctx.tasks.length ? ctx.tasks.map(taskCategory) : ctx.runs.map((r) => ((TASK_CATEGORIES as readonly string[]).includes(r.category) ? r.category : '运维与其他'));
  const pieCounts: Record<string, number> = {};
  for (const c of pieSource) pieCounts[c] = (pieCounts[c] ?? 0) + 1;
  const pie = TASK_CATEGORIES.map((label) => ({ label, count: pieCounts[label] ?? 0 }));

  const activeAgents = computed.filter((c) => c.tasksProcessed > 0).length;
  const sharedAgents = ctx.agents.filter((a) => a.shared === true).length;
  const savedTotal = round1(computed.reduce((sum, c) => sum + c.savedHours, 0));
  const needOptimize = ranking.filter((a) => a.statusKey === 'optimize').length;
  const worst = ranking.length ? ranking[ranking.length - 1] : null;

  return {
    generatedAt: Date.now(),
    range: ctx.range,
    kpis: {
      agents: { value: ctx.agents.length, active: activeAgents, shared: sharedAgents },
      skills: { value: skills.length, enabled: enabledSkills, shared: sharedSkills },
      knowledgeBases: { value: kbIds.size, docs: docCount, boundAgents },
      tasks: {
        value: ctx.tasks.length,
        completed: completedTasks.length,
        doing: doingTasks.length,
        todo: todoTasks.length,
        completionRate,
        avgDurationMs: Math.round(avgDurationMs),
        avgDurationText: fmtDuration(avgDurationMs),
      },
    },
    pie,
    ranking,
    insight: {
      savedTotalHours: savedTotal,
      needOptimize,
      worstAgentId: worst?.id ?? null,
      worstAgentName: worst?.name ?? '',
    },
  };
}

export function getEfficiencyAgentDetail(agentId: string, rangeKey = '30d') {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const ctx = buildContext(rangeKey);
  return buildDetail(agent, ctx, rangeKey);
}

function extractJson(raw: string): any | null {
  const text = String(raw ?? '').replace(/```json|```/gi, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}

function normalizeSuggestions(raw: any, scores: EffScores): AgentEvaluation['suggestions'] {
  const list: AgentEvaluation['suggestions'] = [];
  if (Array.isArray(raw)) {
    for (const item of raw.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const dimension = String(item.dimension ?? '').trim();
      const dim = EFF_DIMS.find((d) => d.label === dimension || d.key === dimension);
      if (!dim) continue;
      const deltaRaw = item.delta && typeof item.delta === 'object' ? item.delta : { [dim.key]: 8 };
      const delta: Record<string, number> = {};
      for (const [k, v] of Object.entries(deltaRaw)) {
        const key = EFF_DIMS.find((d) => d.key === k || d.label === k)?.key;
        const n = Math.round(Number(v));
        if (key && Number.isFinite(n) && n > 0) delta[key] = Math.min(20, Math.max(1, n));
      }
      if (!Object.keys(delta).length) delta[dim.key] = 8;
      list.push({
        id: `sug_${dim.key}_${list.length}`,
        dimension: dim.label,
        title: String(item.title ?? '').trim().slice(0, 80) || `优化${dim.label}`,
        detail: String(item.detail ?? '').trim().slice(0, 500) || '建议在后续任务中按该维度持续改进。',
        delta,
        applied: false,
      });
    }
  }
  if (!list.length) return heuristicSuggestions(scores);
  return list;
}

async function aiEvaluate(agent: Agent, computed: AgentComputed, ctx: EffContext): Promise<{ scores: EffScores; suggestions: AgentEvaluation['suggestions']; analyzer: string } | null> {
  const model = getDefaultModel();
  if (!model || !model.baseUrl || model.baseUrl.startsWith('opencode://') || !model.apiKey) return null;
  const cfg: ModelConfig = { baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model, modelId: model.id, modelName: model.name };
  const latestRun = ctx.runsByAgent.get(agent.id)?.slice().sort((a, b) => b.startedAt - a.startedAt)[0] ?? getLatestAgentRun(agent.id);
  const context = {
    agent: { name: agent.name, role: agent.role, description: agent.description, skills: agent.skills, kbIds: agent.kbIds, tools: agent.tools },
    stats: {
      tasks: computed.tasksProcessed,
      avgDurationMs: computed.avgDurationMs,
      savedHours: computed.savedHours,
      completed: computed.tasks.filter((t) => t.status === 'done').length,
      failedRuns: computed.runs.filter((r) => r.status === 'error').length,
      runCount: computed.runs.length,
      toolNames: [...new Set(computed.runs.flatMap((r) => r.tools))].slice(0, 30),
    },
    recentProcess: latestRun ? { title: latestRun.category, steps: latestRun.steps.slice(0, 14), tools: latestRun.tools.slice(0, 20), error: latestRun.error } : null,
    currentScores: computed.scores,
  };
  const system = [
    '你是 S-BOT 效能评估器。根据智能体的任务数据、执行步骤和工具使用情况，给出六维评分与优化建议。',
    '只输出一个 JSON 对象，不要 markdown 代码块，不要解释。格式：',
    '{"scores":{"understanding":0-100,"coding":0-100,"context":0-100,"exception":0-100,"testing":0-100,"tools":0-100},',
    '"suggestions":[{"dimension":"需求理解|代码实现|上下文理解|异常处理|测试执行|工具使用","title":"简短标题","detail":"具体可执行的建议","delta":{"understanding":0-20}}]}',
    '评分要严格基于给出的执行证据：没有测试记录时 testing 不应过高，没有工具调用时 tools 不应过高；最多 3 条建议，delta 为采纳后预计提升的分数（1~20）。',
  ].join('\n');
  try {
    const raw = await Promise.race([
      completeChat(cfg, [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify(context) },
      ], { temperature: 0.2, maxTokens: 1200, label: '效能分析' }),
      new Promise<string>((_, reject) => setTimeout(() => reject(new Error('AI 效能分析超时')), 20_000)),
    ]);
    const parsed = extractJson(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const scores = normalizeScores(parsed.scores, computed.scores);
    const suggestions = normalizeSuggestions(parsed.suggestions, scores);
    return { scores, suggestions, analyzer: 'ai' };
  } catch {
    return null;
  }
}

/** AI 检测执行过程：优先调用默认模型，失败/未配置时回退到本地启发式分析并落库 */
export async function analyzeEfficiencyAgent(agentId: string, rangeKey = '30d') {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const ctx = buildContext(rangeKey);
  const computed = computeAgent(agent, ctx);
  const ai = await aiEvaluate(agent, computed, ctx);
  const scores = ai?.scores ?? buildBaselineScores(agent, computed.tasks, computed.runs);
  const suggestions = ai?.suggestions ?? heuristicSuggestions(scores);
  const composite = computeComposite(scores);
  const status = statusOf(composite, scores);
  saveAgentEvaluation({
    agentId,
    scores,
    composite,
    status: status.label,
    suggestions,
    analyzedAt: Date.now(),
    analyzer: ai?.analyzer ?? 'heuristic',
  });
  return buildDetail(agent, ctx, rangeKey);
}

const EFF_BLOCK_START = '<!-- sbot:efficiency-optimizations:start -->';
const EFF_BLOCK_END = '<!-- sbot:efficiency-optimizations:end -->';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 生成写入智能体 systemPrompt 的优化约束块（带标记，重复采纳/取消时整体替换） */
function buildOptimizationBlock(suggestions: AgentEvaluation['suggestions']): string {
  const applied = suggestions.filter((s) => s.applied);
  if (!applied.length) return '';
  const lines = applied.map((s, i) => `${i + 1}. 【${s.dimension}】${s.title}：${s.detail}`);
  return [
    EFF_BLOCK_START,
    '## 效能优化约束（来自效能中心）',
    '以下约束由效能中心 AI 检测后采纳，请在后续任务中持续遵守：',
    ...lines,
    EFF_BLOCK_END,
  ].join('\n');
}

export function mergePromptWithOptimizations(prompt: string, suggestions: AgentEvaluation['suggestions']): string {
  const block = buildOptimizationBlock(suggestions);
  const re = new RegExp(`${escapeRegExp(EFF_BLOCK_START)}[\\s\\S]*?${escapeRegExp(EFF_BLOCK_END)}`, 'm');
  const cleaned = String(prompt ?? '').replace(re, '').trim();
  if (!block) return cleaned;
  return cleaned ? `${cleaned}\n\n${block}` : block;
}

function bumpAgentPatchVersion(v: string): string {
  const m = String(v || '1.0.0').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return '1.0.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

/**
 * 把已采纳的优化建议真正写入智能体信息并发布新版本：
 * - 更新 systemPrompt、结构化定义 manifest（prompt.system + basic.version）
 * - 补丁版本号 +1（如 1.0.0 → 1.0.1）
 * - 写入一条已发布版本记录（旧 released 版本自动归档）
 * 返回本次发布的新版本信息；没有新的采纳内容时返回 null。
 */
function syncOptimizationsToAgent(agent: Agent, ev: AgentEvaluation, note: string): { version: string; versionId: string } | null {
  const newPrompt = mergePromptWithOptimizations(agent.systemPrompt ?? '', ev.suggestions);
  if (newPrompt === (agent.systemPrompt ?? '')) return null;
  const nextVersion = bumpAgentPatchVersion(agent.version || '1.0.0');
  const nextAgent: Agent = { ...agent, systemPrompt: newPrompt, version: nextVersion };
  const manifest = manifestFromAgent(nextAgent as unknown as Parameters<typeof manifestFromAgent>[0]);
  updateAgent(agent.id, {
    systemPrompt: newPrompt,
    version: nextVersion,
    manifest: manifest as unknown as Record<string, unknown>,
  });
  const releaseNote = note.slice(0, 300);
  const version = recordAgentVersion(agent.id, {
    note: releaseNote,
    author: 'efficiency',
    source: 'efficiency',
    status: 'released',
    action: 'release',
    actor: 'efficiency',
    reason: releaseNote,
  });
  return { version: nextVersion, versionId: version?.id ?? '' };
}

/**
 * 历史数据修复：部分智能体的 systemPrompt 已写入效能优化约束，但当时未同步版本号 / manifest / 版本记录。
 * 启动时检测这种不一致，补齐为补丁版本并生成一条 released 版本快照，保证智能体库与版本历史一致。
 */
export function repairEfficiencyVersions(): { repaired: number } {
  let repaired = 0;
  for (const agent of listAgents()) {
    const prompt = String(agent.systemPrompt ?? '');
    if (!prompt.includes(EFF_BLOCK_START)) continue;
    const versions = listAgentVersions(agent.id);
    const released = versions.find((v) => v.status === 'released');
    const currentVersion = agent.version || '1.0.0';
    const releasedPrompt = String((released?.manifest as { prompt?: { system?: string } } | undefined)?.prompt?.system ?? '');
    if (released && released.version === currentVersion && releasedPrompt === prompt) continue;
    const nextVersion = bumpAgentPatchVersion(currentVersion);
    const nextAgent: Agent = { ...agent, version: nextVersion };
    const manifest = manifestFromAgent(nextAgent as unknown as Parameters<typeof manifestFromAgent>[0]);
    updateAgent(agent.id, {
      version: nextVersion,
      manifest: manifest as unknown as Record<string, unknown>,
    });
    const note = '同步已采纳的效能优化建议（自动补齐版本记录）';
    recordAgentVersion(agent.id, {
      note,
      author: 'efficiency',
      source: 'efficiency',
      status: 'released',
      action: 'release',
      actor: 'efficiency',
      reason: note,
    });
    repaired += 1;
  }
  return { repaired };
}

function withPublishInfo<T extends ReturnType<typeof buildDetail> | null>(
  detail: T,
  published: { version: string; versionId: string } | null,
): T {
  if (!detail) return detail;
  return { ...detail, versionPublished: !!published, versionId: published?.versionId ?? '' } as T;
}

function applyDeltas(ev: AgentEvaluation, indices: number[]): AgentEvaluation {
  const scores = normalizeScores(ev.scores, { understanding: 82, coding: 82, context: 82, exception: 82, testing: 82, tools: 82 });
  const suggestions = ev.suggestions.map((s) => ({ ...s }));
  for (const idx of indices) {
    const s = suggestions[idx];
    if (!s || s.applied) continue;
    for (const [k, v] of Object.entries(s.delta ?? {})) {
      const key = EFF_DIMS.find((d) => d.key === k || d.label === k)?.key;
      if (!key) continue;
      scores[key] = clamp((scores[key] ?? 0) + Number(v), 0, 100);
    }
    s.applied = true;
  }
  const composite = computeComposite(scores);
  const status = statusOf(composite, scores);
  return saveAgentEvaluation({
    agentId: ev.agentId,
    scores,
    composite,
    status: status.label,
    suggestions,
    analyzedAt: ev.analyzedAt,
    analyzer: ev.analyzer,
  });
}

export function applyEfficiencySuggestion(agentId: string, suggestionId: string, rangeKey = '30d') {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const ev = getAgentEvaluation(agentId);
  if (!ev) throw new Error('请先让 AI 检测执行过程');
  const idx = ev.suggestions.findIndex((s) => s.id === suggestionId);
  if (idx < 0) throw new Error('优化建议不存在');
  const updated = applyDeltas(ev, [idx]);
  const fresh = getAgent(agentId) ?? agent;
  const suggestion = updated.suggestions.find((s) => s.id === suggestionId);
  const published = syncOptimizationsToAgent(fresh, updated, `采纳效能中心优化建议：${suggestion?.title ?? suggestionId}`);
  const ctx = buildContext(rangeKey);
  return withPublishInfo(buildDetail(getAgent(agentId) ?? fresh, ctx, rangeKey), published);
}

export function applyAllEfficiencySuggestions(agentId: string, rangeKey = '30d') {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const ev = getAgentEvaluation(agentId);
  if (!ev) throw new Error('请先让 AI 检测执行过程');
  const newlyApplied = ev.suggestions.filter((s) => !s.applied).length;
  const updated = applyDeltas(ev, ev.suggestions.map((_, i) => i));
  const fresh = getAgent(agentId) ?? agent;
  const published = syncOptimizationsToAgent(fresh, updated, `采纳效能中心优化建议（${newlyApplied} 条）`);
  const ctx = buildContext(rangeKey);
  return withPublishInfo(buildDetail(getAgent(agentId) ?? fresh, ctx, rangeKey), published);
}

/** 供上报技术组件中心：返回智能体效能摘要 + 任务关联字段 */
export function getEfficiencyReportData(rangeKey = '30d') {
  const ctx = buildContext(rangeKey);
  const briefs = ctx.agents.map((agent) => {
    const c = computeAgent(agent, ctx);
    const latestRun = ctx.runsByAgent.get(agent.id)?.slice().sort((a, b) => b.startedAt - a.startedAt)[0] ?? getLatestAgentRun(agent.id);
    const process = latestRun ? processFromRun(latestRun, ctx) : fallbackProcess(agent, ctx);
    return {
      ...agentViewBrief(c),
      suggestions: c.evaluation?.suggestions ?? [],
      process,
    };
  });
  const convById = new Map(ctx.conversations.map((c) => [c.id, c]));
  const allTasks = listTasks();
  const tasks = allTasks.map((t) => {
    const category = taskCategory(t);
    const conv = t.conversationId ? convById.get(t.conversationId) : null;
    const hasAgentInConv = !!conv?.members.some((m) => m.memberType === 'agent');
    const agentRuns = ctx.runsByConversation.get(t.conversationId ?? '') ?? [];
    const actual = taskActualHours(t, agentRuns);
    const savedHours = t.status === 'done' || actual != null
      ? Math.max(0, (CATEGORY_BASELINE_HOURS[category] ?? 1) - (actual ?? 0))
      : 0;
    return {
      id: t.id,
      title: t.title,
      category,
      status: t.status,
      priority: t.priority,
      projectId: t.projectId ?? '',
      centerTaskId: t.centerTaskId ?? '',
      projectTitle: t.projectTitle ?? '',
      aiInvolved: !!(t.assigneeId || hasAgentInConv),
      assigneeId: t.assigneeId ?? '',
      assignee: t.assigneeId ? getAgent(t.assigneeId)?.name ?? '' : '',
      conversationId: t.conversationId ?? '',
      conversation: conv?.title ?? '',
      durationMs: actual != null ? Math.round(actual * 3600_000) : (t.completedAt && t.completedAt > t.createdAt ? t.completedAt - t.createdAt : 0),
      savedHours: round1(savedHours),
      createdAt: t.createdAt,
      completedAt: t.completedAt,
    };
  });
  return { briefs, tasks };
}
