/**
 * 模型循环保护：
 * - TextLoopGuard：流式输出中检测连续重复片段 / 输出过长；
 * - ToolLoopGuard：检测智能体反复用相同参数调用同一工具 / 工具调用过多；
 * - 配合 OpenCode 执行引擎与普通模型候选链，命中后自动中断并给出明确提示。
 */

function envInt(name: string, def: number, min: number, max: number): number {
  const raw = Number(process.env[name]);
  if (!Number.isFinite(raw)) return def;
  return Math.min(max, Math.max(min, Math.floor(raw)));
}

export const LOOP_LIMITS = {
  maxOutputChars: envInt('SBOT_MAX_OUTPUT_CHARS', 120_000, 10_000, 2_000_000),
  maxToolCalls: envInt('SBOT_MAX_TOOL_CALLS', 80, 5, 1000),
  maxRunMs: envInt('SBOT_MAX_RUN_MS', 30 * 60 * 1000, 60_000, 6 * 3600 * 1000),
};

export interface LoopCheck {
  loop: boolean;
  reason?: string;
}

export function loopStopNotice(reason: string): string {
  return `\n\n> ⚠️ 系统保护：检测到${reason}，已自动停止本轮生成。你可以回复「继续」让它从中断处接着做。`;
}

export interface TextLoopOptions {
  /** 触发重复的最小片段长度（字符，折叠空白后） */
  minRepeatChars?: number;
  /** 触发重复的最大片段长度（字符） */
  maxRepeatChars?: number;
  /** 长片段连续重复次数阈值 */
  repeatTimes?: number;
  /** 单轮最大输出字符数 */
  maxOutputChars?: number;
}

function repeatedCopies(s: string, period: number, maxTimes: number): number {
  const n = s.length;
  const last = s.slice(n - period);
  let copies = 1;
  for (let k = 2; k <= maxTimes; k++) {
    const start = n - k * period;
    if (start < 0) break;
    if (s.slice(start, start + period) !== last) break;
    copies = k;
  }
  return copies;
}

function looksLikeMeaningfulText(unit: string): boolean {
  return /[\p{L}\p{N}]/u.test(unit);
}

/**
 * 检查字符串尾部是否出现周期性重复：
 * - 长片段（默认 ≥ 16 字）连续重复 3 次；
 * - 中等片段（8–15 字）重复 6 次；
 * - 短片段（2–7 字）重复 24 次；
 * 纯标点/分隔线（如 markdown 表格的 |---|---|）不触发，避免误伤正常输出。
 */
export function detectRepeatedTail(s: string, opts: TextLoopOptions = {}): string | null {
  const n = s.length;
  const minLen = Math.max(4, Math.floor(opts.minRepeatChars ?? 16));
  const maxLen = Math.max(minLen, Math.floor(opts.maxRepeatChars ?? 600));
  const times = Math.max(2, Math.floor(opts.repeatTimes ?? 3));

  const tiers: Array<{ min: number; max: number; times: number }> = [
    { min: minLen, max: maxLen, times },
    { min: 8, max: Math.max(8, minLen - 1), times: 6 },
    { min: 2, max: 7, times: 24 },
  ];

  for (const tier of tiers) {
    const maxP = Math.min(tier.max, Math.floor(n / tier.times));
    for (let p = maxP; p >= tier.min; p--) {
      // 先做首尾字符快速剪枝，避免大量 substring 比较
      if (s.charCodeAt(n - 1) !== s.charCodeAt(n - 1 - p)) continue;
      const unit = s.slice(n - p);
      if (!looksLikeMeaningfulText(unit)) continue;
      const copies = repeatedCopies(s, p, tier.times);
      if (copies >= tier.times) {
        return `模型疑似重复输出相同内容（约 ${p} 字片段连续重复 ${copies} 次）`;
      }
    }
  }
  return null;
}

export class TextLoopGuard {
  private tail = '';
  private totalChars = 0;
  private readonly minRepeatChars: number;
  private readonly maxRepeatChars: number;
  private readonly repeatTimes: number;
  private readonly maxOutputChars: number;

  constructor(opts: TextLoopOptions = {}) {
    this.minRepeatChars = Math.max(4, Math.floor(opts.minRepeatChars ?? 16));
    this.maxRepeatChars = Math.max(this.minRepeatChars, Math.floor(opts.maxRepeatChars ?? 600));
    this.repeatTimes = Math.max(2, Math.floor(opts.repeatTimes ?? 3));
    this.maxOutputChars = Math.max(1000, Math.floor(opts.maxOutputChars ?? LOOP_LIMITS.maxOutputChars));
  }

  push(delta: string): LoopCheck {
    const raw = String(delta ?? '');
    if (!raw) return { loop: false };
    this.totalChars += raw.length;
    if (this.totalChars > this.maxOutputChars) {
      return { loop: true, reason: `本轮输出超过 ${Math.round(this.maxOutputChars / 1000)}k 字上限` };
    }
    // 折叠空白后检测，能把换行/空格不同的重复段落也识别出来
    const clean = raw.replace(/\s+/g, ' ');
    const keep = Math.max(4000, this.maxRepeatChars * 4);
    this.tail = (this.tail + clean).slice(-keep);
    // 最短重复模式需要 48 字（16×3 或 2×24）；每次都检查，避免流式最后几个字刚好凑满重复时漏判
    if (this.tail.length < 48) return { loop: false };
    const hit = detectRepeatedTail(this.tail, {
      minRepeatChars: this.minRepeatChars,
      maxRepeatChars: this.maxRepeatChars,
      repeatTimes: this.repeatTimes,
    });
    return hit ? { loop: true, reason: hit } : { loop: false };
  }

  get chars(): number {
    return this.totalChars;
  }
}

export interface ToolLoopOptions {
  /** 同一工具+相同参数连续调用多少次触发保护 */
  maxIdenticalConsecutive?: number;
  /** 同一工具+相同参数在一轮里累计多少次触发保护 */
  maxIdenticalTotal?: number;
  /** 单轮最多工具调用次数 */
  maxToolCalls?: number;
}

export class ToolLoopGuard {
  private total = 0;
  private lastFingerprint = '';
  private consecutive = 1;
  private readonly counts = new Map<string, number>();
  private readonly maxIdenticalConsecutive: number;
  private readonly maxIdenticalTotal: number;
  private readonly maxToolCalls: number;

  constructor(opts: ToolLoopOptions = {}) {
    this.maxIdenticalConsecutive = Math.max(2, Math.floor(opts.maxIdenticalConsecutive ?? 3));
    this.maxIdenticalTotal = Math.max(this.maxIdenticalConsecutive, Math.floor(opts.maxIdenticalTotal ?? 6));
    this.maxToolCalls = Math.max(1, Math.floor(opts.maxToolCalls ?? LOOP_LIMITS.maxToolCalls));
  }

  record(
    name: string,
    fingerprint: string,
    opts?: {
      /** 没有拿到工具入参（事件未带 input）时只计总数，不按“相同参数”误判 */
      skipIdentical?: boolean;
      /** 可选：对浏览器操作 / Code Mode execute 等允许更多次相同调用 */
      maxIdenticalConsecutive?: number;
      maxIdenticalTotal?: number;
    },
  ): LoopCheck {
    this.total += 1;
    if (this.total > this.maxToolCalls) {
      return { loop: true, reason: `单轮工具调用超过 ${this.maxToolCalls} 次上限` };
    }
    if (opts?.skipIdentical || !fingerprint) {
      this.lastFingerprint = '';
      this.consecutive = 1;
      return { loop: false };
    }
    const consecutiveLimit = Math.max(2, Math.floor(opts?.maxIdenticalConsecutive ?? this.maxIdenticalConsecutive));
    const totalLimit = Math.max(consecutiveLimit, Math.floor(opts?.maxIdenticalTotal ?? this.maxIdenticalTotal));
    const fp = `${name || 'tool'}|${fingerprint}`;
    const count = (this.counts.get(fp) ?? 0) + 1;
    this.counts.set(fp, count);
    if (fp === this.lastFingerprint) this.consecutive += 1;
    else {
      this.lastFingerprint = fp;
      this.consecutive = 1;
    }
    if (this.consecutive >= consecutiveLimit) {
      return { loop: true, reason: `同一工具「${name || 'tool'}」以相同参数连续调用 ${this.consecutive} 次` };
    }
    if (count >= totalLimit) {
      return { loop: true, reason: `同一工具「${name || 'tool'}」以相同参数重复调用 ${count} 次` };
    }
    return { loop: false };
  }

  get toolCalls(): number {
    return this.total;
  }
}
