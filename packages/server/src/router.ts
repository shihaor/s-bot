import type { Agent, Conversation, ModelInfo } from '@sbot/shared';
import { getModel, listModels } from './repo.js';
import { normalizeAgentTools } from './agentSchema.js';

/**
 * 模型路由：
 * - 智能体强绑定 modelId → 永远用它；
 * - 会话指定模型 → 用它；
 * - 智能体开了「自动路由」→ 按任务类型和模型标签打分挑一个；
 * - 其余情况用默认模型。
 * 另外维护一个短时熔断表：刚失败过的模型先不选。
 */

const CODE_HINTS = /(代码|实现|重构|bug|报错|异常|接口|函数|类|sql|java|typescript|javascript|python|golang|rust|前端|后端|数据库|性能|单元测试|编译|hibernate|mybatis|spring)/i;

const cooling = new Map<string, number>();

export interface RouteRecord {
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

const routeLog: RouteRecord[] = [];
const MAX_ROUTE_LOG = 120;

export function markModelFailure(modelId: string, ms = 5 * 60 * 1000): void {
  if (!modelId) return;
  cooling.set(modelId, Date.now() + ms);
}

export function isCooling(modelId: string): boolean {
  const until = cooling.get(modelId);
  if (!until) return false;
  if (until <= Date.now()) {
    cooling.delete(modelId);
    return false;
  }
  return true;
}

export function recordRouteEvent(input: Omit<RouteRecord, 'at'>): void {
  routeLog.push({ ...input, at: Date.now() });
  if (routeLog.length > MAX_ROUTE_LOG) routeLog.splice(0, routeLog.length - MAX_ROUTE_LOG);
}

/** 最近的模型路由记录（新的在前） */
export function listRouteLog(limit = 30): RouteRecord[] {
  return routeLog.slice(-Math.max(1, Math.min(MAX_ROUTE_LOG, limit))).reverse();
}

/** 当前处于失败冷却期的模型（供状态接口/设置页展示） */
export function listCoolingModels(): Array<{ modelId: string; modelName: string; until: number; remainingMs: number }> {
  const now = Date.now();
  const out: Array<{ modelId: string; modelName: string; until: number; remainingMs: number }> = [];
  for (const [modelId, until] of [...cooling.entries()]) {
    if (until <= now) {
      cooling.delete(modelId);
      continue;
    }
    const m = getModel(modelId);
    out.push({ modelId, modelName: m?.name ?? modelId, until, remainingMs: until - now });
  }
  return out.sort((a, b) => b.remainingMs - a.remainingMs);
}

export interface RouteResult {
  model: ModelInfo | null;
  reason: string;
  /** 故障切换候选（按优先级） */
  candidates: ModelInfo[];
}

function pickModelForRaw(agent: Agent, conv: Conversation | null, text: string): RouteResult {
  const models = listModels();
  if (!models.length) return { model: null, reason: '还没有配置模型', candidates: [] };

  const bound = agent.modelId ? getModel(agent.modelId) : null;
  if (bound) {
    return {
      model: bound,
      reason: `强绑定：${bound.name}`,
      candidates: [bound, ...models.filter((m) => m.id !== bound.id && !isCooling(m.id))],
    };
  }

  const forConv = conv?.modelId ? getModel(conv.modelId) : null;
  if (forConv) {
    return {
      model: forConv,
      reason: `会话指定：${forConv.name}`,
      candidates: [forConv, ...models.filter((m) => m.id !== forConv.id && !isCooling(m.id))],
    };
  }

  const def = models.find((m) => m.isDefault) ?? models[0]!;
  if (agent.routeMode !== 'auto') {
    return { model: def, reason: '默认模型', candidates: [def, ...models.filter((m) => m.id !== def.id && !isCooling(m.id))] };
  }

  const wantsCode = CODE_HINTS.test(text);
  const longText = text.length > 2500 || /(全文|整篇|整份|长文|文档|规范)/.test(text);
  const agentTools = normalizeAgentTools(agent.tools);
  const needsTools = agentTools.shell || agentTools.read;

  const scored = models
    .filter((m) => !isCooling(m.id))
    .map((m) => {
      const tags = m.meta?.tags ?? [];
      let score = 0;
      if (wantsCode && tags.includes('code')) score += 6;
      if (needsTools && tags.includes('tools')) score += 2;
      if (longText && (m.meta?.contextWindow ?? 0) >= 100_000) score += 3;
      if (!wantsCode && !longText && tags.includes('fast')) score += 2;
      if (m.isDefault) score += 1;
      return { m, score };
    })
    .sort((a, b) => b.score - a.score);

  if (!scored.length) {
    return { model: def, reason: '模型都在冷却，用默认模型兜底', candidates: [def] };
  }
  const best = scored[0]!;
  return {
    model: best.m,
    reason: `自动路由（${best.m.name}，得分 ${best.score}）`,
    candidates: scored.map((s) => s.m),
  };
}

/** 路由入口：选择模型并记录本次路由原因，便于设置页/状态接口观测 */
export function pickModelFor(agent: Agent, conv: Conversation | null, text: string): RouteResult {
  const r = pickModelForRaw(agent, conv, text);
  recordRouteEvent({
    kind: 'pick',
    agentId: agent.id,
    agentName: agent.name,
    conversationId: conv?.id ?? '',
    modelId: r.model?.id ?? '',
    modelName: r.model?.name ?? '',
    reason: r.reason,
    candidates: r.candidates.map((m) => m.id),
  });
  return r;
}
