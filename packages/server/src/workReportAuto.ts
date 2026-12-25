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
}

export interface AutoWorkReports {
  day: AutoWorkReport[];
  week: AutoWorkReport[];
  month: AutoWorkReport[];
  year: AutoWorkReport[];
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
