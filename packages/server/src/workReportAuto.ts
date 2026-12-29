import { listTasks } from './repo.js';
import type { Task } from '@sbot/shared';

/**
 * 根据本地任务自动生成工作内容（日报 / 周报 / 月报 / 年报素材）：
 * - 已完成任务（completedAt 落在所选范围）→ 本期完成
 * - 待处理 / 进行中 / 待确认任务（创建或截止时间落在所选范围）→ 下一步计划 / 进行中
 * - 已取消、高优先级未完成、已逾期任务 → 问题与风险
 */

export type AutoWorkPeriod = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';

export interface AutoWorkReport {
  id: string;
  type: AutoWorkPeriod;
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
  /** 各时间粒度的分桶数量（前端用于 tab 计数） */
  counts?: Partial<Record<AutoWorkPeriod, number>>;
  ai?: boolean;
  aiModel?: string;
  aiError?: string;
}

const PERIODS: AutoWorkPeriod[] = ['DAY', 'WEEK', 'MONTH', 'YEAR'];

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function mondayOf(ts: number): Date {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  const day = d.getDay(); // 0 周日
  const offset = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + offset);
  return d;
}

function weekKey(ts: number): string {
  return dayKey(mondayOf(ts).getTime());
}

function monthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function yearKey(ts: number): string {
  return String(new Date(ts).getFullYear());
}

function keyOf(ts: number, period: AutoWorkPeriod): string {
  if (period === 'DAY') return dayKey(ts);
  if (period === 'WEEK') return weekKey(ts);
  if (period === 'MONTH') return monthKey(ts);
  return yearKey(ts);
}

function timeOfKey(key: string, period: AutoWorkPeriod): number {
  if (period === 'DAY') {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0).getTime();
  }
  if (period === 'WEEK') {
    const [y, m, d] = key.split('-').map(Number);
    return new Date(y, (m || 1) - 1, d || 1, 12, 0, 0).getTime();
  }
  if (period === 'MONTH') {
    const [y, m] = key.split('-').map(Number);
    return new Date(y, (m || 1) - 1, 1, 12, 0, 0).getTime();
  }
  return new Date(Number(key), 0, 1, 12, 0, 0).getTime();
}

function labelOf(key: string, period: AutoWorkPeriod): string {
  if (period === 'DAY') return key;
  if (period === 'WEEK') {
    const start = timeOfKey(key, period);
    const end = start + 6 * 86400000;
    return `${key} ~ ${dayKey(end)}`;
  }
  if (period === 'MONTH') {
    const [y, m] = key.split('-');
    return `${y} 年 ${Number(m)} 月`;
  }
  return `${key} 年`;
}

function statusLabel(status: string): string {
  if (status === 'doing') return '进行中';
  if (status === 'awaiting') return '待确认';
  if (status === 'todo') return '待处理';
  if (status === 'canceled') return '已取消';
  if (status === 'done') return '已完成';
  return status;
}

function shortTitle(t: Task): string {
  const title = String(t.title || '').trim() || '未命名任务';
  return title.length > 80 ? `${title.slice(0, 80)}…` : title;
}

function taskLine(t: Task, i: number, withProject: boolean): string {
  const proj = withProject && t.projectTitle ? `（${String(t.projectTitle).trim()}）` : '';
  return `${i + 1}. ${shortTitle(t)}${proj}`;
}

function dateText(ts?: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function priorityRank(p: string): number {
  return p === 'high' ? 0 : p === 'mid' ? 1 : 2;
}

function buildReport(period: AutoWorkPeriod, key: string, bucket: {
  done: Task[];
  open: Task[];
  canceled: Task[];
}, now: number): AutoWorkReport {
  const done = [...bucket.done]
    .sort((a, b) => (b.completedAt ?? b.createdAt) - (a.completedAt ?? a.createdAt))
    .slice(0, 20);
  const open = [...bucket.open]
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.createdAt - b.createdAt)
    .slice(0, 20);
  const canceled = [...bucket.canceled]
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 10);

  const workLines = done.map((t, i) => taskLine(t, i, true));
  const nextLines = open.map((t, i) => {
    const due = t.dueDate ? `，截止 ${dateText(t.dueDate)}` : '';
    return `${taskLine(t, i, true)}（${statusLabel(t.status)}${due}）`;
  });
  const issueLines: string[] = [];
  for (const t of canceled) issueLines.push(`已取消：${shortTitle(t)}`);
  for (const t of open) {
    if (t.priority === 'high') issueLines.push(`高优先级待处理：${shortTitle(t)}`);
    if (t.dueDate && t.dueDate < now) issueLines.push(`已逾期：${shortTitle(t)}（截止 ${dateText(t.dueDate)}）`);
  }
  const issueUnique = [...new Set(issueLines)].slice(0, 15);

  return {
    id: `auto_${period.toLowerCase()}_${key}`,
    type: period,
    bucketKey: key,
    label: labelOf(key, period),
    createTime: timeOfKey(key, period),
    workContent: workLines.join('\n'),
    nextWorkContent: nextLines.join('\n'),
    issue: issueUnique.join('\n'),
    taskCount: done.length + open.length + canceled.length,
    completedCount: done.length,
    openCount: open.length,
    canceledCount: canceled.length,
  };
}

export function generateAutoWorkReports(input: {
  dimension: 'personal' | 'project';
  projectId?: string;
  projectTitle?: string;
  start: number;
  end: number;
}): AutoWorkReports {
  const start = Number(input.start) || 0;
  const end = Number(input.end) || Date.now();
  const now = Date.now();
  const empty: AutoWorkReports = { day: [], week: [], month: [], year: [] };
  if (!start || end <= 0 || end < start) return empty;

  const projectId = String(input.projectId ?? '').trim();
  const projectTitle = String(input.projectTitle ?? '').trim();
  const tasks = listTasks().filter((t) => {
    if (input.dimension === 'project') {
      if (!projectId && !projectTitle) return false;
      const matchId = !!projectId && String(t.projectId ?? '').trim() === projectId;
      const matchTitle = !!projectTitle && String(t.projectTitle ?? '').trim() === projectTitle;
      return matchId || matchTitle;
    }
    return true;
  });

  const buckets: Record<AutoWorkPeriod, Map<string, { done: Task[]; open: Task[]; canceled: Task[] }>> = {
    DAY: new Map(), WEEK: new Map(), MONTH: new Map(), YEAR: new Map(),
  };
  const getBucket = (period: AutoWorkPeriod, key: string) => {
    let b = buckets[period].get(key);
    if (!b) {
      b = { done: [], open: [], canceled: [] };
      buckets[period].set(key, b);
    }
    return b;
  };

  const inRange = (ts: number | null | undefined) => !!ts && ts >= start && ts <= end;

  for (const t of tasks) {
    if (t.status === 'done') {
      const ts = inRange(t.completedAt) ? t.completedAt! : (inRange(t.createdAt) ? t.createdAt : 0);
      if (!ts) continue;
      for (const period of PERIODS) getBucket(period, keyOf(ts, period)).done.push(t);
    } else if (t.status === 'canceled') {
      const ts = inRange(t.completedAt) ? t.completedAt! : (inRange(t.createdAt) ? t.createdAt : 0);
      if (!ts) continue;
      for (const period of PERIODS) getBucket(period, keyOf(ts, period)).canceled.push(t);
    } else {
      const ts = inRange(t.createdAt) ? t.createdAt : (inRange(t.dueDate) ? t.dueDate! : 0);
      if (!ts) continue;
      for (const period of PERIODS) getBucket(period, keyOf(ts, period)).open.push(t);
    }
  }

  const build = (period: AutoWorkPeriod): AutoWorkReport[] =>
    [...buckets[period].entries()]
      .map(([key, bucket]) => buildReport(period, key, bucket, now))
      .sort((a, b) => b.createTime - a.createTime);

  return {
    day: build('DAY'),
    week: build('WEEK'),
    month: build('MONTH'),
    year: build('YEAR'),
  };
}

export interface AutoWorkTaskDetail {
  title: string;
  description: string;
  priority: string;
  status: string;
  projectTitle: string;
  dueDate?: number;
  completedAt?: number;
}

export interface AutoWorkPeriodBucket {
  key: string;
  label: string;
  createTime: number;
  done: AutoWorkTaskDetail[];
  open: AutoWorkTaskDetail[];
  canceled: AutoWorkTaskDetail[];
}

function filterAutoTasks(input: {
  dimension: 'personal' | 'project';
  projectId?: string;
  projectTitle?: string;
}): Task[] {
  const projectId = String(input.projectId ?? '').trim();
  const projectTitle = String(input.projectTitle ?? '').trim();
  return listTasks().filter((t) => {
    if (input.dimension === 'project') {
      if (!projectId && !projectTitle) return false;
      const matchId = !!projectId && String(t.projectId ?? '').trim() === projectId;
      const matchTitle = !!projectTitle && String(t.projectTitle ?? '').trim() === projectTitle;
      return matchId || matchTitle;
    }
    return true;
  });
}

function toAutoTaskDetail(t: Task): AutoWorkTaskDetail {
  return {
    title: shortTitle(t),
    description: String(t.description ?? '').replace(/\s+/g, ' ').trim().slice(0, 240),
    priority: String(t.priority ?? 'mid'),
    status: String(t.status ?? 'todo'),
    projectTitle: String(t.projectTitle ?? '').trim().slice(0, 80),
    dueDate: t.dueDate ?? undefined,
    completedAt: t.completedAt ?? undefined,
  };
}

/** 给 AI 总结准备某个时间粒度下每个分桶的任务明细（仅包含所选时间范围内的任务） */
export function buildAutoWorkPeriodDetails(input: {
  dimension: 'personal' | 'project';
  projectId?: string;
  projectTitle?: string;
  start: number;
  end: number;
}, period: AutoWorkPeriod): AutoWorkPeriodBucket[] {
  const start = Number(input.start) || 0;
  const end = Number(input.end) || Date.now();
  if (!start || end <= 0 || end < start) return [];
  const tasks = filterAutoTasks(input);
  const buckets = new Map<string, { done: Task[]; open: Task[]; canceled: Task[] }>();
  const inRange = (ts: number | null | undefined) => !!ts && ts >= start && ts <= end;
  const getBucket = (key: string) => {
    let b = buckets.get(key);
    if (!b) { b = { done: [], open: [], canceled: [] }; buckets.set(key, b); }
    return b;
  };
  for (const t of tasks) {
    if (t.status === 'done') {
      const ts = inRange(t.completedAt) ? t.completedAt! : (inRange(t.createdAt) ? t.createdAt : 0);
      if (ts) getBucket(keyOf(ts, period)).done.push(t);
    } else if (t.status === 'canceled') {
      const ts = inRange(t.completedAt) ? t.completedAt! : (inRange(t.createdAt) ? t.createdAt : 0);
      if (ts) getBucket(keyOf(ts, period)).canceled.push(t);
    } else {
      const ts = inRange(t.createdAt) ? t.createdAt : (inRange(t.dueDate) ? t.dueDate! : 0);
      if (ts) getBucket(keyOf(ts, period)).open.push(t);
    }
  }
  return [...buckets.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, b]) => {
      const done = [...b.done]
        .sort((a, c) => (c.completedAt ?? c.createdAt) - (a.completedAt ?? a.createdAt))
        .slice(0, 20);
      const open = [...b.open]
        .sort((a, c) => priorityRank(a.priority) - priorityRank(c.priority) || a.createdAt - c.createdAt)
        .slice(0, 20);
      const canceled = [...b.canceled]
        .sort((a, c) => c.createdAt - a.createdAt)
        .slice(0, 10);
      return {
        key,
        label: labelOf(key, period),
        createTime: timeOfKey(key, period),
        done: done.map(toAutoTaskDetail),
        open: open.map(toAutoTaskDetail),
        canceled: canceled.map(toAutoTaskDetail),
      };
    });
}

/** 构造 AI 总结工作内容的提示词：一次总结所选时间粒度下的所有分桶 */
export function buildAutoWorkAiPrompt(details: AutoWorkPeriodBucket[], period: AutoWorkPeriod): { system: string; user: string } {
  const periodName = period === 'DAY' ? '日报' : period === 'WEEK' ? '周报' : period === 'MONTH' ? '月报' : '年报';
  const system = [
    '你是 S-BOT 的工作内容总结助手。请根据用户本机任务记录，客观、简洁地总结成可直接用于工作汇报的素材。',
    '硬性要求：',
    '1. 只能使用输入中真实存在的任务信息（标题、描述、状态、优先级、项目等），禁止编造未出现的工作、数据、成果或结论。',
    '2. 对每个时间分桶分别生成三段内容：',
    '   - workContent：本期已完成工作/工作内容（把相似任务归并成简洁的工作项，突出完成结果；没有已完成任务时返回空字符串）；',
    '   - nextWorkContent：进行中/待处理任务及下一步计划（说明当前进展和下一步动作；没有时返回空字符串）；',
    '   - issue：问题、阻塞与风险（只写取消、高优未完成、逾期或描述中明确的阻塞/风险；没有时返回空字符串）。',
    '3. 每条内容单独一行，尽量简洁，每条不超过 80 个汉字；不要使用 Markdown 标记、不要输出序号前缀。',
    '4. 必须覆盖输入中的每一个分桶 key，key 必须原样返回，不能遗漏或改动。',
    '5. 只输出合法 JSON，不要输出解释文字或其他内容，格式如下：',
    '{"reports":[{"key":"分桶key","workContent":"第一行\\n第二行","nextWorkContent":"...","issue":"..."}]}',
  ].join('\n');
  const payload = details.map((d) => ({
    key: d.key,
    label: d.label,
    done: d.done.map((t) => ({ ...t, dueDate: t.dueDate ? dateText(t.dueDate) : undefined, completedAt: t.completedAt ? dateText(t.completedAt) : undefined })),
    open: d.open.map((t) => ({ ...t, dueDate: t.dueDate ? dateText(t.dueDate) : undefined })),
    canceled: d.canceled.map((t) => ({ title: t.title, description: t.description, projectTitle: t.projectTitle })),
  }));
  const user = [
    `请生成以下 ${periodName} 分桶的 AI 总结：`,
    JSON.stringify({ period, buckets: payload }, null, 2),
  ].join('\n\n');
  return { system, user };
}

/** 解析 AI 返回的 JSON 并合并到分桶报告；解析失败时抛出错误，由调用方回退规则汇总 */
export function mergeAutoWorkAiSummary(base: AutoWorkReport[], rawText: string): AutoWorkReport[] {
  const m = String(rawText ?? '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('AI 返回内容不是合法 JSON');
  let parsed: any;
  try { parsed = JSON.parse(m[0]); } catch { throw new Error('AI 返回 JSON 解析失败'); }
  const list: any[] = Array.isArray(parsed?.reports) ? parsed.reports : Array.isArray(parsed) ? parsed : [];
  if (!list.length) throw new Error('AI 返回结果缺少 reports');
  const map = new Map<string, any>();
  for (const item of list) {
    const key = String(item?.key ?? item?.bucketKey ?? '').trim();
    if (key) map.set(key, item);
  }
  if (!map.size) throw new Error('AI 未返回任何分桶总结');
  const textField = (hit: any, field: string, fallback: string): string => {
    if (!hit || !Object.prototype.hasOwnProperty.call(hit, field)) return fallback;
    const v = hit[field];
    return typeof v === 'string' ? v.trim() : fallback;
  };
  return base.map((r) => {
    const hit = map.get(r.bucketKey);
    if (!hit) return r;
    return {
      ...r,
      workContent: textField(hit, 'workContent', r.workContent),
      nextWorkContent: textField(hit, 'nextWorkContent', r.nextWorkContent),
      issue: textField(hit, 'issue', r.issue),
      ai: true,
    };
  });
}
