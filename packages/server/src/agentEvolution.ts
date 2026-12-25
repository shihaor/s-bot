import { db } from './db.js';
import { getAgent, listAgentFeedback, listAgentVersions, listTasks } from './repo.js';

export type DiagnosisSeverity = 'high' | 'mid' | 'low';

export interface DiagnosisIssue {
  key: string;
  title: string;
  dimension: string;
  severity: DiagnosisSeverity;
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
  issues: DiagnosisIssue[];
  evidence: {
    failedTasks: Array<{ id: string; title: string; status: string; note: string; at: number }>;
    changeVerdicts: Array<{ stepId: string; runId: string; nodeId: string; snippet: string; at: number }>;
    negativeFeedback: Array<{ id: string; rating: string; note: string; source: string; taskId: string; at: number }>;
    toolErrorSamples: Array<{ messageId: string; toolName: string; detail: string; at: number }>;
  };
  recentFeedback: ReturnType<typeof listAgentFeedback>;
  versions: Array<{ id: string; version: string; status: string; note: string; createdAt: number }>;
}

function rate(a: number, b: number): number | null {
  if (!b) return null;
  return Math.round((a / b) * 1000) / 1000;
}

function clip(text: string, max = 220): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

/** 按现有数据表聚合单个智能体的效能诊断报告 */
export function buildAgentDiagnosis(agentId: string, days = 30): AgentDiagnosisReport | null {
  const agent = getAgent(agentId);
  if (!agent) return null;
  const now = Date.now();
  const rangeDays = Math.min(365, Math.max(1, Math.round(days) || 30));
  const since = now - rangeDays * 24 * 3600 * 1000;

  const versions = listAgentVersions(agentId);
  const current = versions.find((v) => v.status === 'released') ?? versions[0] ?? null;

  // 消息与工具调用轨迹
  const msgRows = db.prepare(
    `SELECT id, parts, status, created_at FROM messages
      WHERE author_type = 'agent' AND author_id = ? AND created_at >= ?`,
  ).all(agentId, since) as Array<{ id: string; parts: string; status: string; created_at: number }>;
  let toolCalls = 0;
  let toolErrors = 0;
  let errorMessages = 0;
  const toolErrorSamples: AgentDiagnosisReport['evidence']['toolErrorSamples'] = [];
  for (const row of msgRows) {
    if (row.status === 'error' || row.status === 'interrupted') errorMessages++;
    let parts: unknown[] = [];
    try { parts = JSON.parse(row.parts || '[]'); } catch { parts = []; }
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const p = part as { type?: string; name?: string; detail?: string; status?: string };
      if (p.type !== 'tool') continue;
      toolCalls++;
      if (p.status === 'failed' || p.status === 'error') {
        toolErrors++;
        if (toolErrorSamples.length < 8) {
          toolErrorSamples.push({
            messageId: row.id,
            toolName: p.name || 'tool',
            detail: clip(p.detail || '工具调用失败', 180),
            at: row.created_at,
          });
        }
      }
    }
  }

  // Token / 成本
  const usage = db.prepare(
    `SELECT COALESCE(SUM(tokens_in), 0) AS tokensIn, COALESCE(SUM(tokens_out), 0) AS tokensOut, COALESCE(SUM(cost), 0) AS cost
       FROM usage_events WHERE agent_id = ? AND created_at >= ?`,
  ).get(agentId, since) as { tokensIn: number; tokensOut: number; cost: number } | undefined;

  // 任务
  const tasks = listTasks().filter((t) => t.assigneeId === agentId && (t.createdAt >= since || (t.completedAt ?? 0) >= since));
  const tasksDone = tasks.filter((t) => t.status === 'done').length;
  const tasksCanceled = tasks.filter((t) => t.status === 'canceled').length;
  const tasksOpen = tasks.filter((t) => t.status !== 'done' && t.status !== 'canceled').length;
  const tasksOverdue = tasks.filter((t) => t.status !== 'done' && t.status !== 'canceled' && (t.dueDate ?? 0) > 0 && (t.dueDate ?? 0) < now).length;
  const failedTasks = [
    ...tasks.filter((t) => t.status === 'canceled').map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      note: '任务被取消',
      at: t.completedAt ?? t.createdAt,
    })),
    ...tasks.filter((t) => t.status !== 'done' && t.status !== 'canceled' && (t.dueDate ?? 0) > 0 && (t.dueDate ?? 0) < now).map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      note: '已超过截止时间仍未完成',
      at: t.dueDate ?? t.createdAt,
    })),
  ].slice(0, 10);

  // 工作流评审 / 验收结论
  const stepRows = db.prepare(
    `SELECT id, run_id, node_id, status, verdict, text, created_at FROM workflow_steps
      WHERE agent_id = ? AND created_at >= ? ORDER BY created_at DESC`,
  ).all(agentId, since) as Array<{ id: string; run_id: string; node_id: string; status: string; verdict: string | null; text: string | null; created_at: number }>;
  let verdictPass = 0;
  let verdictChanges = 0;
  let workflowErrors = 0;
  const changeVerdicts: AgentDiagnosisReport['evidence']['changeVerdicts'] = [];
  for (const row of stepRows) {
    if (row.status === 'error') workflowErrors++;
    if (row.verdict === 'pass') verdictPass++;
    if (row.verdict === 'changes') {
      verdictChanges++;
      if (changeVerdicts.length < 8) {
        changeVerdicts.push({
          stepId: row.id,
          runId: row.run_id,
          nodeId: row.node_id,
          snippet: clip(row.text || '评审/验收打回，需要修订'),
          at: row.created_at,
        });
      }
    }
  }

  // 人工反馈
  const allFeedback = listAgentFeedback(agentId, 500).filter((f) => f.createdAt >= since);
  const feedbackAdopt = allFeedback.filter((f) => f.rating === 'adopt').length;
  const feedbackReject = allFeedback.filter((f) => f.rating === 'reject').length;
  const feedbackRework = allFeedback.filter((f) => f.rating === 'rework').length;
  const negativeFeedback = allFeedback.filter((f) => f.rating !== 'adopt').slice(0, 10).map((f) => ({
    id: f.id,
    rating: f.rating,
    note: f.note,
    source: f.source,
    taskId: f.taskId,
    at: f.createdAt,
  }));

  const totals: AgentDiagnosisReport['totals'] = {
    messages: msgRows.length,
    errorMessages,
    toolCalls,
    toolErrors,
    toolErrorRate: rate(toolErrors, toolCalls),
    tokensIn: Number(usage?.tokensIn ?? 0),
    tokensOut: Number(usage?.tokensOut ?? 0),
    cost: Math.round(Number(usage?.cost ?? 0) * 1e6) / 1e6,
    tasksTotal: tasks.length,
    tasksDone,
    tasksCanceled,
    tasksOpen,
    tasksOverdue,
    taskCompletionRate: rate(tasksDone, tasks.filter((t) => t.status !== 'canceled').length),
    workflowSteps: stepRows.length,
    workflowErrors,
    verdictPass,
    verdictChanges,
    verdictChangeRate: rate(verdictChanges, verdictPass + verdictChanges),
    feedbackAdopt,
    feedbackReject,
    feedbackRework,
    adoptionRate: rate(feedbackAdopt, feedbackAdopt + feedbackReject + feedbackRework),
    reworkRate: rate(feedbackRework, feedbackAdopt + feedbackReject + feedbackRework),
  };

  const issues: DiagnosisIssue[] = [];

  if (tasksCanceled > 0 || tasksOverdue > 0) {
    const count = tasksCanceled + tasksOverdue;
    const ratio = tasks.length ? count / tasks.length : 0;
    issues.push({
      key: 'task_delivery',
      title: tasksCanceled > 0 ? '任务取消/逾期偏多，交付稳定性不足' : '存在逾期未完成的任务',
      dimension: '任务交付',
      severity: ratio >= 0.35 || count >= 3 ? 'high' : 'mid',
      count,
      total: tasks.length,
      detail: `统计窗口内共 ${tasks.length} 个指派任务：完成 ${tasksDone}，取消 ${tasksCanceled}，逾期未完成 ${tasksOverdue}，进行中 ${tasksOpen}。`,
      evidence: failedTasks.slice(0, 5).map((t) => `「${t.title}」— ${t.note}`),
      suggestions: [
        '在输入规范（input.acceptance）里写清可验收的完成标准，减少理解偏差',
        '要求交付前自检并列出「已完成 / 未完成 / 风险」清单',
        '检查任务是否过大，必要时要求先拆解再执行',
      ],
    });
  }

  if (verdictChanges > 0) {
    const ratio = verdictChanges / Math.max(1, verdictPass + verdictChanges);
    issues.push({
      key: 'review_changes',
      title: '评审/验收打回率高，产出一致性需要加强',
      dimension: '评审质量',
      severity: ratio >= 0.4 || verdictChanges >= 3 ? 'high' : 'mid',
      count: verdictChanges,
      total: verdictPass + verdictChanges,
      detail: `有结论的评审/验收共 ${verdictPass + verdictChanges} 次，其中被打回要求修改 ${verdictChanges} 次（${Math.round(ratio * 100)}%）。`,
      evidence: changeVerdicts.slice(0, 5).map((c) => `节点 ${c.nodeId}：${c.snippet}`),
      suggestions: [
        '把评审节点最常打回的问题写入 constraints.allowed / denied 或 input.acceptance',
        '在输出规范里要求附带自检清单和依据',
        '检查是否是上下文不足（context 字段 / 绑定知识库 / 技能）导致',
      ],
    });
  }

  if (feedbackReject + feedbackRework > 0) {
    const neg = feedbackReject + feedbackRework;
    const totalFb = feedbackAdopt + neg;
    issues.push({
      key: 'human_feedback',
      title: '人工采纳率偏低，回复/产出需要优化',
      dimension: '人工反馈',
      severity: neg / Math.max(1, totalFb) >= 0.4 ? 'high' : 'mid',
      count: neg,
      total: totalFb,
      detail: `人工反馈 ${totalFb} 条：采纳 ${feedbackAdopt}，未采纳 ${feedbackReject}，返工 ${feedbackRework}。`,
      evidence: negativeFeedback.slice(0, 5).map((f) => `${f.rating === 'reject' ? '未采纳' : '返工'}（${f.source}）：${f.note || '无备注'}`),
      suggestions: [
        '对照未采纳/返工的案例补充角色职责和禁止项',
        '在输出模板中明确必须包含的内容与格式',
        '检查是否绑定了合适的技能与模型',
      ],
    });
  }

  if (toolErrors > 0) {
    issues.push({
      key: 'tool_usage',
      title: '工具调用存在失败，可能影响任务执行',
      dimension: '工具使用',
      severity: (totals.toolErrorRate ?? 0) >= 0.2 || toolErrors >= 3 ? 'mid' : 'low',
      count: toolErrors,
      total: toolCalls,
      detail: `共记录 ${toolCalls} 次工具调用，失败 ${toolErrors} 次（${Math.round((totals.toolErrorRate ?? 0) * 100)}%）。`,
      evidence: toolErrorSamples.slice(0, 5).map((t) => `${t.toolName}：${t.detail}`),
      suggestions: [
        '检查工具配置与权限（shell / web / 浏览器 / Office / JMeter 等）是否完整',
        '在提示词中约束工具调用方式与失败重试策略',
        '确认执行环境（工作区目录、依赖、网络）是否可用',
      ],
    });
  }

  if (totals.messages > 0 && totals.tokensIn + totals.tokensOut > 0) {
    const tokens = totals.tokensIn + totals.tokensOut;
    issues.push({
      key: 'cost_efficiency',
      title: 'Token / 成本消耗观测',
      dimension: '成本效率',
      severity: 'low',
      count: Math.round(tokens),
      total: totals.messages,
      detail: `统计窗口内 ${totals.messages} 条回复，输入 ${totals.tokensIn.toLocaleString()} / 输出 ${totals.tokensOut.toLocaleString()} tokens，估算成本 $${totals.cost.toFixed(4)}（仅直连调用有记录）。`,
      evidence: [`平均每条回复约 ${Math.round(tokens / Math.max(1, totals.messages))} tokens`],
      suggestions: [
        '若 Token 持续偏高，考虑精简 systemPrompt 与上下文注入，或调整绑定模型',
      ],
    });
  }

  if (!issues.length) {
    issues.push({
      key: 'insufficient_data',
      title: '数据不足，暂无法定位明显短板',
      dimension: '数据覆盖',
      severity: 'low',
      count: 0,
      total: 0,
      detail: '统计窗口内没有可用的任务、评审或反馈证据。可以给它的回复点「采纳/未采纳」，或给它指派任务后再诊断。',
      evidence: [],
      suggestions: ['先在任务和群聊评审里积累一些执行记录', '让它在带验收节点的流程里跑几轮'],
    });
  }

  const order: Record<DiagnosisSeverity, number> = { high: 0, mid: 1, low: 2 };
  issues.sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count);

  return {
    agentId,
    agentName: agent.name,
    rangeDays,
    since,
    generatedAt: now,
    currentVersion: current ? { id: current.id, version: current.version, configHash: current.configHash, createdAt: current.createdAt } : null,
    totals,
    issues,
    evidence: {
      failedTasks,
      changeVerdicts,
      negativeFeedback,
      toolErrorSamples,
    },
    recentFeedback: allFeedback.slice(0, 20),
    versions: versions.slice(0, 20).map((v) => ({ id: v.id, version: v.version, status: v.status, note: v.note, createdAt: v.createdAt })),
  };
}

/* ---------- AI 优化任务 / 提案存储 ---------- */

export interface OptimizationTask {
  id: string;
  agentId: string;
  baseVersionId: string;
  diagnosis: Record<string, unknown>;
  objective: Record<string, unknown>;
  status: string;
  error: string;
  createdAt: number;
  finishedAt: number | null;
}

export interface OptimizationProposal {
  id: string;
  taskId: string;
  agentId: string;
  candidateVersionId: string;
  summary: string;
  diagnosis: Record<string, unknown>;
  changes: unknown[];
  reasoning: string;
  expectedEffect: Record<string, unknown>;
  riskAssessment: Record<string, unknown>;
  testCases: string[];
  status: string;
  createdAt: number;
  candidateYaml?: string;
  candidateVersion?: string;
}

function mapTask(r: any): OptimizationTask {
  return {
    id: r.id,
    agentId: r.agent_id,
    baseVersionId: r.base_version_id ?? '',
    diagnosis: (() => { try { return JSON.parse(r.diagnosis || '{}'); } catch { return {}; } })(),
    objective: (() => { try { return JSON.parse(r.objective || '{}'); } catch { return {}; } })(),
    status: r.status,
    error: r.error ?? '',
    createdAt: r.created_at,
    finishedAt: r.finished_at ?? null,
  };
}

function mapProposal(r: any): OptimizationProposal {
  return {
    id: r.id,
    taskId: r.task_id,
    agentId: r.agent_id,
    candidateVersionId: r.candidate_version_id ?? '',
    summary: r.summary ?? '',
    diagnosis: (() => { try { return JSON.parse(r.diagnosis || '{}'); } catch { return {}; } })(),
    changes: (() => { try { const x = JSON.parse(r.changes || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } })(),
    reasoning: r.reasoning ?? '',
    expectedEffect: (() => { try { return JSON.parse(r.expected_effect || '{}'); } catch { return {}; } })(),
    riskAssessment: (() => { try { return JSON.parse(r.risk_assessment || '{}'); } catch { return {}; } })(),
    testCases: (() => { try { const x = JSON.parse(r.test_cases || '[]'); return Array.isArray(x) ? x.map(String) : []; } catch { return []; } })(),
    status: r.status,
    createdAt: r.created_at,
  };
}

export function createOptimizationTask(input: { agentId: string; baseVersionId?: string; diagnosis: Record<string, unknown>; objective?: Record<string, unknown> }): OptimizationTask {
  const id = `opt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = Date.now();
  db.prepare(
    'INSERT INTO optimization_tasks (id, agent_id, base_version_id, diagnosis, objective, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).run(id, input.agentId, input.baseVersionId ?? '', JSON.stringify(input.diagnosis ?? {}), JSON.stringify(input.objective ?? {}), 'running', createdAt);
  return getOptimizationTask(id)!;
}

export function updateOptimizationTask(id: string, patch: { status?: string; error?: string; finishedAt?: number | null }): void {
  const fields: string[] = [];
  const values: Array<string | number | null> = [];
  if (patch.status !== undefined) { fields.push('status = ?'); values.push(patch.status); }
  if (patch.error !== undefined) { fields.push('error = ?'); values.push(patch.error); }
  if (patch.finishedAt !== undefined) { fields.push('finished_at = ?'); values.push(patch.finishedAt); }
  if (!fields.length) return;
  values.push(id);
  db.prepare(`UPDATE optimization_tasks SET ${fields.join(', ')} WHERE id = ?`).run(...values);
}

export function getOptimizationTask(id: string): OptimizationTask | null {
  const r = db.prepare('SELECT * FROM optimization_tasks WHERE id = ?').get(id) as any;
  return r ? mapTask(r) : null;
}

export function listOptimizationTasks(agentId: string, limit = 20): OptimizationTask[] {
  return (db.prepare('SELECT * FROM optimization_tasks WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?').all(agentId, limit) as any[]).map(mapTask);
}

export function addOptimizationProposal(input: {
  taskId: string;
  agentId: string;
  candidateVersionId?: string;
  summary?: string;
  diagnosis?: Record<string, unknown>;
  changes?: unknown[];
  reasoning?: string;
  expectedEffect?: Record<string, unknown>;
  riskAssessment?: Record<string, unknown>;
  testCases?: string[];
}): OptimizationProposal {
  const id = `opp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  db.prepare(
    `INSERT INTO optimization_proposals
      (id, task_id, agent_id, candidate_version_id, summary, diagnosis, changes, reasoning, expected_effect, risk_assessment, test_cases, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    input.taskId,
    input.agentId,
    input.candidateVersionId ?? '',
    input.summary ?? '',
    JSON.stringify(input.diagnosis ?? {}),
    JSON.stringify(input.changes ?? []),
    input.reasoning ?? '',
    JSON.stringify(input.expectedEffect ?? {}),
    JSON.stringify(input.riskAssessment ?? {}),
    JSON.stringify(input.testCases ?? []),
    'pending',
    Date.now(),
  );
  return getOptimizationProposal(id)!;
}

export function getOptimizationProposal(id: string): OptimizationProposal | null {
  const r = db.prepare('SELECT * FROM optimization_proposals WHERE id = ?').get(id) as any;
  return r ? mapProposal(r) : null;
}

export function listOptimizationProposals(input: { agentId?: string; taskId?: string; limit?: number } = {}): OptimizationProposal[] {
  const limit = Math.min(100, Math.max(1, input.limit ?? 20));
  if (input.taskId) {
    return (db.prepare('SELECT * FROM optimization_proposals WHERE task_id = ? ORDER BY created_at DESC LIMIT ?').all(input.taskId, limit) as any[]).map(mapProposal);
  }
  if (input.agentId) {
    return (db.prepare('SELECT * FROM optimization_proposals WHERE agent_id = ? ORDER BY created_at DESC LIMIT ?').all(input.agentId, limit) as any[]).map(mapProposal);
  }
  return (db.prepare('SELECT * FROM optimization_proposals ORDER BY created_at DESC LIMIT ?').all(limit) as any[]).map(mapProposal);
}

export function setOptimizationProposalStatus(id: string, status: string): void {
  db.prepare('UPDATE optimization_proposals SET status = ? WHERE id = ?').run(status, id);
}
