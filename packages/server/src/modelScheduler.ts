import { getModel, getSettings } from './repo.js';

/**
 * 统一模型调度器：
 * - 所有模型请求（主对话、辅助调用、opencode 执行）先在这里排队；
 * - 受全局并发上限 + 单模型并发上限约束；
 * - 支持 AbortSignal 取消和排队超时；
 * - 返回运行中/排队中明细，供设置页与状态接口观测。
 */

export interface ModelSlotMeta {
  modelId?: string;
  modelName?: string;
  /** chat | complete | opencode | probe | mattermost | aux */
  kind?: string;
  label?: string;
  conversationId?: string;
  agentId?: string;
}

export interface ActiveModelTask {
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

export interface WaitingModelTask {
  id: string;
  modelId: string;
  modelName: string;
  kind: string;
  label: string;
  queuedAt: number;
  waitedMs: number;
}

interface Waiter {
  id: string;
  key: string;
  modelId: string;
  modelName: string;
  kind: string;
  label: string;
  conversationId: string;
  agentId: string;
  queuedAt: number;
  settled: boolean;
  timer?: NodeJS.Timeout;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (release: () => void) => void;
  reject: (err: Error) => void;
}

const DEFAULT_QUEUE_TIMEOUT_MS = 5 * 60 * 1000;
let seq = 0;
let completed = 0;
let timedOut = 0;
const running = new Map<string, ActiveModelTask>();
const queue: Waiter[] = [];
let pumpScheduled = false;

function limits(): { max: number; perModel: number } {
  const s = getSettings();
  return {
    max: Math.max(1, Math.min(32, Math.round(Number(s.modelMaxConcurrency) || 4))),
    perModel: Math.max(1, Math.min(16, Math.round(Number(s.modelPerModelConcurrency) || 2))),
  };
}

function modelKey(meta: ModelSlotMeta, modelId: string): string {
  return modelId || meta.modelName || 'unknown';
}

function perModelLimit(modelId: string): number {
  if (modelId) {
    try {
      const override = Number((getModel(modelId)?.meta as Record<string, unknown> | undefined)?.maxConcurrency);
      if (Number.isFinite(override) && override >= 1) return Math.min(16, Math.round(override));
    } catch { /* ignore */ }
  }
  return limits().perModel;
}

function modelRunningCount(key: string): number {
  let n = 0;
  for (const task of running.values()) if (task.modelId === key) n += 1;
  return n;
}

function modelQueuedCount(key: string): number {
  let n = 0;
  for (const w of queue) if (w.key === key) n += 1;
  return n;
}

function canStart(key: string, modelId: string): boolean {
  const lim = limits();
  return running.size < lim.max && modelRunningCount(key) < perModelLimit(modelId);
}

function startWaiter(w: Waiter): void {
  const now = Date.now();
  w.settled = true;
  if (w.timer) clearTimeout(w.timer);
  if (w.signal && w.onAbort) w.signal.removeEventListener('abort', w.onAbort);
  const task: ActiveModelTask = {
    id: w.id,
    modelId: w.key,
    modelName: w.modelName,
    kind: w.kind,
    label: w.label,
    conversationId: w.conversationId,
    agentId: w.agentId,
    queuedAt: w.queuedAt,
    startedAt: now,
    waitMs: now - w.queuedAt,
  };
  running.set(w.id, task);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (running.delete(w.id)) completed += 1;
    pump();
  };
  w.resolve(release);
}

function pump(): void {
  if (pumpScheduled) return;
  pumpScheduled = true;
  queueMicrotask(() => {
    pumpScheduled = false;
    for (let i = 0; i < queue.length;) {
      const w = queue[i]!;
      if (w.settled) {
        queue.splice(i, 1);
        continue;
      }
      if (!canStart(w.key, w.modelId)) {
        i += 1;
        continue;
      }
      queue.splice(i, 1);
      startWaiter(w);
    }
  });
}

/** 申请一个模型请求槽位；返回 release()，务必在 finally 中调用 */
export function acquireModelSlot(
  meta: ModelSlotMeta,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<() => void> {
  const modelId = String(meta.modelId ?? '').trim();
  const modelName = String(meta.modelName ?? '').trim() || modelId || '未知模型';
  const key = modelKey(meta, modelId);
  const signal = opts.signal;

  if (signal?.aborted) {
    const err = new Error('模型请求已取消');
    err.name = 'AbortError';
    return Promise.reject(err);
  }

  if (canStart(key, modelId)) {
    return new Promise((resolve) => {
      const waiter: Waiter = {
        id: `ms_${Date.now().toString(36)}_${(seq++).toString(36)}`,
        key,
        modelId: key,
        modelName,
        kind: String(meta.kind ?? 'chat'),
        label: String(meta.label ?? ''),
        conversationId: String(meta.conversationId ?? ''),
        agentId: String(meta.agentId ?? ''),
        queuedAt: Date.now(),
        settled: false,
        resolve,
        reject: () => { /* 不会 reject */ },
      };
      // 直接占用槽位，但复用同一份 startWaiter 逻辑
      const now = Date.now();
      waiter.settled = true;
      running.set(waiter.id, {
        id: waiter.id,
        modelId: key,
        modelName,
        kind: waiter.kind,
        label: waiter.label,
        conversationId: waiter.conversationId,
        agentId: waiter.agentId,
        queuedAt: waiter.queuedAt,
        startedAt: now,
        waitMs: 0,
      });
      let released = false;
      resolve(() => {
        if (released) return;
        released = true;
        if (running.delete(waiter.id)) completed += 1;
        pump();
      });
    });
  }

  return new Promise((resolve, reject) => {
    const waiter: Waiter = {
      id: `ms_${Date.now().toString(36)}_${(seq++).toString(36)}`,
      key,
      modelId: key,
      modelName,
      kind: String(meta.kind ?? 'chat'),
      label: String(meta.label ?? ''),
      conversationId: String(meta.conversationId ?? ''),
      agentId: String(meta.agentId ?? ''),
      queuedAt: Date.now(),
      settled: false,
      signal,
      resolve,
      reject,
    };
    const timeoutMs = Math.max(1000, Math.round(Number(opts.timeoutMs) || DEFAULT_QUEUE_TIMEOUT_MS));
    waiter.timer = setTimeout(() => {
      if (waiter.settled) return;
      waiter.settled = true;
      const idx = queue.indexOf(waiter);
      if (idx >= 0) queue.splice(idx, 1);
      timedOut += 1;
      if (signal && waiter.onAbort) signal.removeEventListener('abort', waiter.onAbort);
      reject(new Error(`模型服务繁忙，排队超过 ${Math.round(timeoutMs / 1000)} 秒仍未开始`));
    }, timeoutMs);
    if (signal) {
      waiter.onAbort = () => {
        if (waiter.settled) return;
        waiter.settled = true;
        if (waiter.timer) clearTimeout(waiter.timer);
        const idx = queue.indexOf(waiter);
        if (idx >= 0) queue.splice(idx, 1);
        const err = new Error('模型排队已取消');
        err.name = 'AbortError';
        reject(err);
      };
      signal.addEventListener('abort', waiter.onAbort, { once: true });
    }
    queue.push(waiter);
    pump();
  });
}

/** 在模型槽位内执行一个异步任务（适用于流式循环、opencode run 等） */
export async function withModelSlot<T>(
  meta: ModelSlotMeta,
  fn: () => Promise<T>,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<T> {
  const release = await acquireModelSlot(meta, opts);
  try {
    return await fn();
  } finally {
    release();
  }
}

/** 设置变更后调用：按新上限重新调度排队中的请求 */
export function notifyModelSchedulerChange(): void {
  pump();
}

export function modelSchedulerStatus(): {
  limits: { maxConcurrency: number; perModelConcurrency: number };
  running: number;
  queued: number;
  completed: number;
  timedOut: number;
  active: ActiveModelTask[];
  waiting: WaitingModelTask[];
  byModel: Array<{ modelId: string; modelName: string; running: number; queued: number; limit: number }>;
} {
  const lim = limits();
  const now = Date.now();
  const active = [...running.values()].sort((a, b) => a.startedAt - b.startedAt);
  const waiting = queue.filter((w) => !w.settled).map((w) => ({
    id: w.id,
    modelId: w.key,
    modelName: w.modelName,
    kind: w.kind,
    label: w.label,
    queuedAt: w.queuedAt,
    waitedMs: now - w.queuedAt,
  }));
  const map = new Map<string, { modelId: string; modelName: string; running: number; queued: number; limit: number }>();
  for (const t of active) {
    const row = map.get(t.modelId) ?? { modelId: t.modelId, modelName: t.modelName, running: 0, queued: 0, limit: perModelLimit(t.modelId) };
    row.running += 1;
    map.set(t.modelId, row);
  }
  for (const w of waiting) {
    const row = map.get(w.modelId) ?? { modelId: w.modelId, modelName: w.modelName, running: 0, queued: 0, limit: perModelLimit(w.modelId) };
    row.queued += 1;
    map.set(w.modelId, row);
  }
  return {
    limits: { maxConcurrency: lim.max, perModelConcurrency: lim.perModel },
    running: active.length,
    queued: waiting.length,
    completed,
    timedOut,
    active,
    waiting,
    byModel: [...map.values()].sort((a, b) => (b.running + b.queued) - (a.running + a.queued)),
  };
}

/** 供 runtime 根据 ModelConfig 推导调度元信息（不依赖 runtime 类型，避免循环引用） */
export function slotMetaFromConfig(
  cfg: { modelId?: string; modelName?: string; model?: string },
  kind: string,
  label?: string,
): ModelSlotMeta {
  return {
    modelId: cfg.modelId || cfg.model || '',
    modelName: cfg.modelName || cfg.model || '',
    kind,
    label,
  };
}
