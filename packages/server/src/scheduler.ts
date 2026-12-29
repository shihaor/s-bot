import { db } from './db.js';
import { listMattermostChannels, sendMattermostChannel } from './mattermost.js';
import { broadcast } from './events.js';

/**
 * S-BOT 定时任务：
 * - 目前支持向 Mattermost 频道定时发送消息（kind=mattermost_channel）；
 * - 支持一次执行（once）与每天重复（daily）；
 * - 时间支持「明天 9:30」「2026-12-30 09:30」「每天 09:00」「10分钟后」等自然表达，按本机时区解析；
 * - 任务持久化在 SQLite scheduled_jobs 表，S-BOT 运行时由后台循环每 5 秒检查到期任务。
 */

export type ScheduledJobKind = 'mattermost_channel';
export type ScheduledRepeat = 'once' | 'daily';

export interface ScheduledJob {
  id: string;
  title: string;
  kind: ScheduledJobKind;
  payload: Record<string, unknown>;
  repeatType: ScheduledRepeat;
  runAt: number;
  nextRunAt: number;
  enabled: boolean;
  status: string;
  attempts: number;
  lastRunAt: number | null;
  lastResult: string;
  lastError: string;
  createdAt: number;
  updatedAt: number;
}

interface ScheduledJobRow {
  id: string;
  title: string;
  kind: string;
  payload: string;
  repeat_type: string;
  run_at: number;
  next_run_at: number;
  enabled: number;
  status: string;
  attempts: number;
  last_run_at: number | null;
  last_result: string;
  last_error: string;
  created_at: number;
  updated_at: number;
}

function parsePayload(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function mapRow(r: ScheduledJobRow): ScheduledJob {
  return {
    id: r.id,
    title: r.title || '',
    kind: (r.kind || 'mattermost_channel') as ScheduledJobKind,
    payload: parsePayload(r.payload),
    repeatType: r.repeat_type === 'daily' ? 'daily' : 'once',
    runAt: Number(r.run_at) || 0,
    nextRunAt: Number(r.next_run_at) || 0,
    enabled: Number(r.enabled) === 1,
    status: r.status || 'pending',
    attempts: Number(r.attempts) || 0,
    lastRunAt: r.last_run_at == null ? null : Number(r.last_run_at),
    lastResult: r.last_result || '',
    lastError: r.last_error || '',
    createdAt: Number(r.created_at) || 0,
    updatedAt: Number(r.updated_at) || 0,
  };
}

/* ---------- 时间解析 ---------- */

const CN_WEEKDAY: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parsePeriodAndTime(text: string): { hour: number; minute: number } | null {
  const s = String(text ?? '').trim();
  const periodMatch = s.match(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里)?\s*(\d{1,2})\s*(?:(?:[:：])\s*(\d{1,2})|(?:[点时])\s*(?:(半)|(\d{1,2})\s*分?)?)/);
  if (!periodMatch) return null;
  const period = periodMatch[1] || '';
  let hour = Number(periodMatch[2]);
  let minute = 0;
  if (periodMatch[3] !== undefined) minute = Number(periodMatch[3]);
  else if (periodMatch[4]) minute = 30;
  else if (periodMatch[5] !== undefined) minute = Number(periodMatch[5]);
  if (!Number.isFinite(hour) || !Number.isFinite(minute) || hour < 0 || hour > 24 || minute < 0 || minute > 59) return null;
  if (period === '下午' || period === '傍晚' || period === '晚上' || period === '夜里') {
    if (hour < 12) hour += 12;
  } else if (period === '中午') {
    if (hour >= 1 && hour <= 5) hour += 12;
  } else if (period === '凌晨') {
    if (hour === 12) hour = 0;
  }
  if (hour === 24) hour = 0;
  return { hour, minute };
}

function parseTimeStringDetailed(input: string): { year: number; month: number; day: number; hour: number; minute: number; second: number } | null {
  let s = String(input ?? '').trim();
  if (!s) return null;
  // 中文日期：2026年12月30日 9:30
  s = s.replace(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/g, '$1-$2-$3');
  const dtMatch = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]+(.*))?$/);
  if (dtMatch) {
    const year = Number(dtMatch[1]);
    const month = Number(dtMatch[2]);
    const day = Number(dtMatch[3]);
    const rest = (dtMatch[4] ?? '').trim();
    if (!rest) return { year, month, day, hour: 9, minute: 0, second: 0 };
    const tm = parsePeriodAndTime(rest);
    if (!tm) {
      const hm = rest.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
      if (!hm) return null;
      return { year, month, day, hour: Number(hm[1]), minute: Number(hm[2]), second: Number(hm[3] ?? 0) };
    }
    return { year, month, day, hour: tm.hour, minute: tm.minute, second: 0 };
  }
  return null;
}

/**
 * 解析定时时间：
 * - ISO 8601（带 Z 或 +08:00 时区）：Date.parse
 * - 本地日期时间：2026-12-30 09:30 / 2026年12月30日 9:30
 * - 相对：10分钟后 / 2小时后 / 30秒后
 * - 中文日期：今天/明天/后天/大后天 + 时间；周X/星期X + 时间
 * - 纯时间：09:30（今天还没到就今天，否则明天）
 * 返回毫秒时间戳；失败抛出带说明的错误。
 */
export function parseScheduleTime(input: string, now = Date.now()): number {
  let s = String(input ?? '').trim();
  if (!s) throw new Error('执行时间不能为空，例如：明天 09:30 / 2026-12-30 09:30 / 10分钟后');
  // 支持「每天 09:00」这类带重复词的时间文本
  s = s.replace(/^(每天|每日|每天|每日)\s*/g, '').trim();
  // 纯时间戳（秒或毫秒）
  if (/^\d{10,13}$/.test(s)) {
    let n = Number(s);
    if (n < 1e12) n *= 1000;
    return n;
  }
  // 带时区的 ISO 8601
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const t = Date.parse(s);
    if (Number.isFinite(t)) return t;
  }
  // 相对时间：X秒/分钟/小时/天后
  const rel = s.match(/^(\d+)\s*(秒钟?|分钟|分|小时|钟头|天)\s*(?:后|以后|之后)$/);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2];
    const ms = unit.startsWith('秒') ? 1000 : unit.startsWith('分') ? 60_000 : unit.startsWith('小时') || unit.startsWith('钟头') ? 3_600_000 : 86_400_000;
    return now + n * ms;
  }
  // 本地具体日期时间
  const detail = parseTimeStringDetailed(s);
  if (detail) {
    const d = new Date(detail.year, detail.month - 1, detail.day, detail.hour, detail.minute, detail.second, 0);
    if (detail.month < 1 || detail.month > 12 || detail.day < 1 || detail.day > 31) throw new Error(`日期不合法：${s}`);
    return d.getTime();
  }
  // 中文日期 + 时间
  const baseDate = new Date(now);
  const dayWord = s.match(/(今天|今日|明天|明日|后天|大后天)/);
  const weekWord = s.match(/(?:下)?(?:周|星期|礼拜)([一二三四五六日天])/);
  const timePart = s.replace(dayWord?.[0] ?? '', '').replace(weekWord?.[0] ?? '', '').replace(/^[,，\s]+|[，,\s]+$/g, '');
  const tm = parsePeriodAndTime(timePart || s);
  if (!tm) throw new Error(`无法识别时间「${input}」，请使用如「明天 09:30」「2026-12-30 09:30」或「10分钟后」`);
  if (dayWord) {
    const offset = dayWord[1].startsWith('今') ? 0 : dayWord[1] === '明天' || dayWord[1] === '明日' ? 1 : dayWord[1] === '后天' ? 2 : 3;
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate() + offset, tm.hour, tm.minute, 0, 0);
    return d.getTime();
  }
  if (weekWord) {
    const target = CN_WEEKDAY[weekWord[1]];
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), tm.hour, tm.minute, 0, 0);
    const cur = d.getDay();
    let diff = (target - cur + 7) % 7;
    if (diff === 0 && d.getTime() <= now) diff = 7;
    d.setDate(d.getDate() + diff);
    return d.getTime();
  }
  // 纯时间：今天未来则今天，否则明天
  const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), tm.hour, tm.minute, 0, 0);
  if (d.getTime() <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

export function formatLocalTime(ms: number): string {
  if (!ms) return '—';
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function nextDailyAfter(base: number, after: number): number {
  const b = new Date(base);
  const d = new Date(after);
  d.setHours(b.getHours(), b.getMinutes(), 0, 0);
  if (d.getTime() <= after) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/* ---------- CRUD & 调度 ---------- */

export function listScheduledJobs(): ScheduledJob[] {
  const rows = db.prepare(
    "SELECT * FROM scheduled_jobs ORDER BY CASE WHEN enabled = 1 AND status = 'pending' THEN 0 ELSE 1 END, next_run_at ASC, created_at DESC LIMIT 200",
  ).all() as unknown as ScheduledJobRow[];
  return rows.map(mapRow);
}

export function getScheduledJob(id: string): ScheduledJob | null {
  const row = db.prepare('SELECT * FROM scheduled_jobs WHERE id = ?').get(id) as unknown as ScheduledJobRow | undefined;
  return row ? mapRow(row) : null;
}

export interface CreateScheduledJobInput {
  kind?: string;
  title?: string;
  when?: string;
  repeat?: string;
  channelId?: string;
  channelName?: string;
  channel_id?: string;
  channel_name?: string;
  message?: string;
}

export async function createScheduledJob(input: CreateScheduledJobInput): Promise<ScheduledJob> {
  const kind = String(input.kind ?? 'mattermost_channel').trim() || 'mattermost_channel';
  if (kind !== 'mattermost_channel') {
    throw new Error(`暂不支持的定时任务类型：${kind}（目前支持 mattermost_channel，向 Mattermost 频道定时发送消息）`);
  }
  const message = String(input.message ?? '').trim();
  if (!message) throw new Error('消息内容 message 不能为空');
  const channelIdRaw = String(input.channelId ?? input.channel_id ?? '').trim();
  const channelNameRaw = String(input.channelName ?? input.channel_name ?? '').trim();
  if (!channelIdRaw && !channelNameRaw) throw new Error('请指定 Mattermost 频道：可传 channel_name（频道名称/显示名）或 channel_id');

  let channels;
  try {
    channels = await listMattermostChannels();
  } catch (e) {
    throw new Error(`读取 Mattermost 频道列表失败：${String((e as Error)?.message ?? e)}`);
  }
  let channel = null as (typeof channels)[number] | null;
  if (channelIdRaw) {
    channel = channels.find((c) => c.id === channelIdRaw) ?? null;
    if (!channel) {
      const hint = channels.slice(0, 12).map((c) => `#${c.displayName}(${c.id})`).join('、');
      throw new Error(`找不到频道 ID ${channelIdRaw}${hint ? `；可用频道：${hint}` : ''}`);
    }
  } else {
    const q = channelNameRaw.toLowerCase().replace(/^#/, '');
    const exact = channels.filter((c) => [c.id, c.name, c.displayName, `${c.teamName}/${c.name}`, `${c.teamName}/${c.displayName}`]
      .some((x) => String(x ?? '').toLowerCase() === q));
    const fuzzy = exact.length ? exact : channels.filter((c) => [c.id, c.name, c.displayName].some((x) => String(x ?? '').toLowerCase().includes(q)));
    if (!fuzzy.length) {
      const hint = channels.slice(0, 12).map((c) => `#${c.displayName}(${c.name})`).join('、');
      throw new Error(`找不到频道「${channelNameRaw}」${hint ? `；可用频道：${hint}` : ''}（请确认机器人已加入该频道）`);
    }
    if (fuzzy.length > 1) {
      const hint = fuzzy.slice(0, 12).map((c) => `#${c.displayName}(${c.name}) id=${c.id}`).join('、');
      throw new Error(`频道「${channelNameRaw}」匹配到多个频道：${hint}；请改用 channel_id 指定`);
    }
    channel = fuzzy[0];
  }
  if (!channel) throw new Error('未找到匹配的 Mattermost 频道');

  const when = String(input.when ?? '').trim();
  const runAt = parseScheduleTime(when);
  const now = Date.now();
  if (runAt <= now + 500) throw new Error(`执行时间必须晚于当前时间（当前 ${formatLocalTime(now)}，解析结果 ${formatLocalTime(runAt)}）`);
  const repeatRaw = String(input.repeat ?? '').trim();
  const repeat: ScheduledRepeat = /^(daily|每天|每日)$/i.test(repeatRaw) || /^(每天|每日)/.test(when) ? 'daily' : 'once';
  const id = `job_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const payload = {
    channelId: channel.id,
    channelName: channel.name,
    channelDisplayName: channel.displayName,
    teamName: channel.teamName,
    message,
  };
  const title = String(input.title ?? '').trim() || `定时发送消息到 #${channel.displayName}`;
  db.prepare(
    `INSERT INTO scheduled_jobs (id, title, kind, payload, repeat_type, run_at, next_run_at, enabled, status, attempts, last_run_at, last_result, last_error, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'pending', 0, NULL, '', '', ?, ?)`,
  ).run(id, title, kind, JSON.stringify(payload), repeat, runAt, runAt, now, now);
  const job = getScheduledJob(id);
  if (!job) throw new Error('定时任务创建失败');
  broadcast('scheduled-jobs', { action: 'create', job });
  return job;
}

export function cancelScheduledJob(id: string): ScheduledJob | null {
  const job = getScheduledJob(id);
  if (!job) return null;
  const now = Date.now();
  db.prepare("UPDATE scheduled_jobs SET enabled = 0, status = 'canceled', updated_at = ? WHERE id = ?").run(now, id);
  const updated = getScheduledJob(id);
  if (updated) broadcast('scheduled-jobs', { action: 'cancel', job: updated });
  return updated;
}

async function executeScheduledJob(job: ScheduledJob): Promise<string> {
  if (job.kind !== 'mattermost_channel') throw new Error(`不支持的定时任务类型：${job.kind}`);
  const channelId = String(job.payload.channelId ?? '').trim();
  const message = String(job.payload.message ?? '').trim();
  if (!channelId) throw new Error('定时任务缺少频道 ID');
  if (!message) throw new Error('定时任务缺少消息内容');
  const r = await sendMattermostChannel(channelId, message);
  if (!r.ok) throw new Error(r.error || 'Mattermost 发送失败');
  const name = r.channel?.displayName || r.channel?.name || String(job.payload.channelDisplayName ?? channelId);
  return `已发送到 #${name}${r.mock ? '（本地模拟 Mattermost）' : ''}${r.postId ? ` post_id=${r.postId}` : ''}`;
}

const MISSED_GRACE_MS = 5 * 60 * 1000;
let ticking = false;

export async function tickScheduler(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const now = Date.now();
    const rows = db.prepare(
      "SELECT * FROM scheduled_jobs WHERE enabled = 1 AND status = 'pending' AND next_run_at <= ? ORDER BY next_run_at ASC LIMIT 20",
    ).all(now) as unknown as ScheduledJobRow[];
    for (const row of rows) {
      const job = mapRow(row);
      const dueAt = job.nextRunAt;
      // 一次性任务如果已经错过太久（例如 S-BOT 当时未运行），标记失败而不是延迟发送
      if (job.repeatType === 'once' && now - dueAt > MISSED_GRACE_MS) {
        db.prepare(
          "UPDATE scheduled_jobs SET enabled = 0, status = 'failed', last_error = ?, updated_at = ? WHERE id = ?",
        ).run(`错过计划执行时间 ${formatLocalTime(dueAt)}（S-BOT 当时未运行）`, now, job.id);
        broadcast('scheduled-jobs', { action: 'missed', jobId: job.id });
        continue;
      }
      if (job.repeatType === 'daily' && now - dueAt > MISSED_GRACE_MS) {
        const next = nextDailyAfter(job.runAt, now);
        db.prepare(
          "UPDATE scheduled_jobs SET next_run_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
        ).run(next, `错过计划执行时间 ${formatLocalTime(dueAt)}（S-BOT 当时未运行），已顺延到 ${formatLocalTime(next)}`, now, job.id);
        continue;
      }
      try {
        const result = await executeScheduledJob(job);
        const runAtNow = Date.now();
        if (job.repeatType === 'daily') {
          const next = nextDailyAfter(job.runAt, runAtNow);
          db.prepare(
            "UPDATE scheduled_jobs SET next_run_at = ?, status = 'pending', attempts = 0, last_run_at = ?, last_result = ?, last_error = '', updated_at = ? WHERE id = ?",
          ).run(next, runAtNow, result, runAtNow, job.id);
        } else {
          db.prepare(
            "UPDATE scheduled_jobs SET enabled = 0, status = 'done', attempts = 0, last_run_at = ?, last_result = ?, last_error = '', updated_at = ? WHERE id = ?",
          ).run(runAtNow, result, runAtNow, job.id);
        }
        broadcast('scheduled-jobs', { action: 'run', jobId: job.id, ok: true });
      } catch (e) {
        const err = String((e as Error)?.message ?? e).slice(0, 400);
        const attempts = job.attempts + 1;
        const runAtNow = Date.now();
        if (job.repeatType === 'once' && attempts >= 3) {
          db.prepare(
            "UPDATE scheduled_jobs SET enabled = 0, status = 'failed', attempts = ?, last_run_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
          ).run(attempts, runAtNow, err, runAtNow, job.id);
        } else if (job.repeatType === 'daily' && attempts >= 3) {
          const next = nextDailyAfter(job.runAt, runAtNow);
          db.prepare(
            "UPDATE scheduled_jobs SET next_run_at = ?, attempts = 0, last_run_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
          ).run(next, runAtNow, `${err}（已重试 ${attempts} 次，顺延到 ${formatLocalTime(next)}）`, runAtNow, job.id);
        } else {
          db.prepare(
            "UPDATE scheduled_jobs SET attempts = ?, next_run_at = ?, last_run_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
          ).run(attempts, runAtNow + 60_000, runAtNow, err, runAtNow, job.id);
        }
        broadcast('scheduled-jobs', { action: 'run', jobId: job.id, ok: false, error: err });
      }
    }
  } catch (e) {
    console.warn(`[scheduler] tick failed: ${String((e as Error)?.message ?? e)}`);
  } finally {
    ticking = false;
  }
}

let timer: NodeJS.Timeout | null = null;

/** 启动定时任务调度（幂等）：每 5 秒检查一次到期任务 */
export function startScheduler(): void {
  if (timer) return;
  setTimeout(() => { void tickScheduler(); }, 1200).unref?.();
  timer = setInterval(() => { void tickScheduler(); }, 5000);
  timer.unref?.();
}
