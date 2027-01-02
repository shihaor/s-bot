import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Conversation, Message, Task } from '@sbot/shared';
import { Bubble, FileCard, Prompts, Sender, Welcome, XProvider } from '@ant-design/x';
import { Badge, Button, Checkbox, Empty, Input, List, Modal, Popover, Select, Tag, Tooltip, Typography, theme as antdTheme } from 'antd';
import { ArrowUpOutlined, PaperClipOutlined } from '@ant-design/icons';
import { LogoLoading } from './LogoLoading';
import { fetchHomeGreeting, fetchMessageCenter, fetchMessages, uploadFile, type HomeActionView, type HomeGreetingResult, type HomeGreetingStats, type UnifiedMessage } from './api';
import { Markdown, StreamingMarkdown } from './markdown';
import { getThemeMode, onThemeChange, resolveTheme, type ResolvedTheme } from './theme';

/** 首页 Ant Design X 试点：让 X 组件跟随 S-BOT 现有深色/浅色主题 */
function useResolvedTheme(): ResolvedTheme {
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(getThemeMode()));
  useEffect(() => {
    const update = () => setResolved(resolveTheme(getThemeMode()));
    const off = onThemeChange(update);
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener?.('change', update);
    return () => {
      off();
      mq.removeEventListener?.('change', update);
    };
  }, []);
  return resolved;
}

const HOME_TEXT_FILE_RE = /\.(txt|md|markdown|json|jsonl|xml|ya?ml|toml|ini|conf|log|csv|tsv|html?|css|scss|less|js|jsx|ts|tsx|vue|java|kt|go|rs|c|cpp|h|hpp|py|sh|bash|ps1|bat|cmd|sql|env)$/i;

function isHomeTextFile(file: File): boolean {
  return file.type.startsWith('text/') || /json|xml|javascript|typescript|x-sh|yaml|toml/.test(file.type) || HOME_TEXT_FILE_RE.test(file.name || '');
}

function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? '').slice(0, 200_000));
    reader.onerror = () => resolve('');
    reader.readAsText(file, 'utf-8');
  });
}

const HOME_QUICK_COMMANDS = [
  { label: '总结文件', value: '请总结我上传的文件内容，提炼关键结论和待办事项', extra: '文件' },
  { label: '拆解任务', value: '帮我把这件事拆解成可执行的步骤，并分配给合适的智能体', extra: '任务链' },
  { label: '分析风险', value: '帮我分析这个方案的主要风险和规避措施', extra: '评审' },
  { label: '写周报', value: '帮我根据最近的会话和任务生成一份工作周报', extra: '汇报' },
];

async function readHomeFile(file: File): Promise<HomeAttachmentPart> {
  const isImage = file.type.startsWith('image/');
  const part: HomeAttachmentPart = {
    type: isImage ? 'image' : 'file',
    name: file.name || '文件',
    size: file.size,
    mime: file.type || undefined,
  };
  try {
    const path = (window as any).sbot?.getPathForFile?.(file);
    if (path) part.path = String(path);
  } catch { /* ignore */ }
  if (file.size > 200 * 1024 * 1024) throw new Error(`${part.name} 超过 200MB 上限`);
  if (file.size > 0) {
    try {
      const up = await uploadFile(file);
      part.fileId = up.id;
      if (!part.size) part.size = up.size;
    } catch (e) {
      if (!part.path) throw new Error(`上传 ${part.name} 失败：${String((e as Error)?.message ?? e)}`);
    }
  }
  if (!isImage && isHomeTextFile(file) && file.size <= 5 * 1024 * 1024) {
    const text = await readFileAsText(file);
    if (text) part.text = text;
  }
  return part;
}

export interface ChainPendingHandoff {
  type?: string;
  targetId?: string;
  targetName?: string;
  targetRole?: string;
  reason?: string;
  summary?: string;
  requestedTarget?: string;
  candidates?: Array<{ name?: string; role?: string; prompt?: string }>;
  suggestedAgents?: Array<{ id: string; name: string; role?: string; color?: string; initial?: string }>;
  fromAgentId?: string | null;
  fromName?: string;
  sourceConversationId?: string | null;
}

export interface ChainPendingUserWait {
  reason?: string;
  question?: string;
  /** 智能体等待前的回复正文（仅供展示，不作为完成结果传给下一步） */
  text?: string;
  sourceConversationId?: string | null;
  createdAt?: number;
}

export interface HomeChainStepView {
  index: number;
  taskId: string;
  title: string;
  description: string;
  priority: 'high' | 'mid' | 'low';
  agentId: string | null;
  agentName: string;
  convId?: string | null;
  dispatchState:
    | 'pending'
    | 'dispatching'
    | 'dispatched'
    | 'paused'
    | 'handoff'
    | 'waiting_user'
    | 'done'
    | 'failed'
    | 'blocked'
    | 'unassigned';
  error?: string;
  /** 本步骤执行完成后的输出（会作为前序步骤结果传给下一步） */
  result?: string;
  /** 当前步骤的智能体要求转派，等待用户确认；确认前任务链暂停 */
  pendingHandoff?: ChainPendingHandoff | null;
  /** 智能体正在等待用户确认或补充信息，确认前任务链暂停 */
  pendingUserWait?: ChainPendingUserWait | null;
  /** 接受转派后带给目标智能体的交接说明 */
  handoffNote?: string;
  startedAt?: number;
  endedAt?: number;
}

/** 首页任务链手动新建智能体时的精简表单 */
export interface ChainAgentDraft {
  name: string;
  role: string;
  description: string;
  skills: string[];
  systemPrompt: string;
}

export interface HomeChainView {
  id: string;
  title: string;
  summary: string;
  prompt: string;
  fallback?: boolean;
  /** 按步骤顺序执行：上一步完成并把输出传给下一步 */
  sequential?: boolean;
  /** confirming：任务链已生成，等待用户确认或调整智能体后再开始执行 */
  status: 'planning' | 'confirming' | 'dispatching' | 'running';
  steps: HomeChainStepView[];
  choiceOpen: boolean;
  stayTracking: boolean;
  createdAt: number;
}

export interface HomeAttachmentPart {
  type: 'file' | 'image';
  name: string;
  size: number;
  mime?: string;
  path?: string;
  fileId?: string;
  text?: string;
}

export interface HomeCompanionMessage {
  id: string;
  role: 'user' | 'bot';
  text: string;
  at: number;
  suggestions?: string[];
  /** 用户消息随附的文件名 */
  files?: string[];
}

export interface HomeSession {
  id: string;
  kind: 'chat' | 'chain' | 'workbench';
  title: string;
  createdAt: number;
  updatedAt: number;
  companion?: HomeCompanionMessage[];
  chain?: HomeChainView;
  action?: HomeActionView;
}

export interface HomeAgentStream {
  id: string;
  agentId: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  text: string;
  tools: Array<{
    toolId: string;
    name: string;
    detail: string;
    status: 'running' | 'ok' | 'failed';
    output?: string;
    durationMs?: number;
  }>;
}

interface Props {
  agents: Agent[];
  conversations: Conversation[];
  tasks: Task[];
  userName: string | null;
  localName?: string;
  resetKey?: number;
  chain: HomeChainView | null;
  companion: HomeCompanionMessage[];
  action: HomeActionView | null;
  onActionExecute: (values: Record<string, string>) => Promise<void>;
  onActionSelectKb: (ids: string[]) => Promise<void>;
  onActionCancel: () => void;
  onActionDismiss: () => void;
  history: HomeSession[];
  activeSessionId: string | null;
  runningIds: string[];
  /** 各会话正在流式输出的内容（思考过程、工具步骤、实时回复） */
  agentStreams: Record<string, HomeAgentStream>;
  onOpenSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onNewSession: () => void;
  onDismissCompanion: () => void;
  onSubmitPrompt: (text: string, parts?: HomeAttachmentPart[]) => Promise<void>;
  onResumeChain?: () => void;
  /** 给步骤选择已有智能体；返回是否指派成功 */
  onAssignChainAgent?: (taskId: string, agentId: string) => Promise<boolean>;
  /** 给步骤新建智能体并自动指派 */
  onCreateChainAgent?: (taskId: string, draft: ChainAgentDraft) => Promise<{ id: string; name: string }>;
  /** 接受任务链步骤的转派：切到目标智能体并重新执行该步骤，完成后继续后续步骤 */
  onAcceptChainHandoff?: (taskId: string, agentId: string) => Promise<void>;
  /** 暂不转派：清除待转派状态，等待手动处理或重试 */
  onDismissChainHandoff?: (taskId: string) => void;
  /** 任务链生成后由用户确认（未调整或调整完智能体后）才开始执行 */
  onConfirmChain?: () => void;
  /** 智能体等待用户确认/补充信息：用户在会话回复后点击继续下一步 */
  onContinueChainWait?: (taskId: string) => Promise<void> | void;
  onEnterChainTracking: (convId?: string | null) => void;
  onStayHomeTracking: () => void;
  onDismissChain: () => void;
  onOpenConversation: (convId: string) => void;
  onSendAgentMessage: (convId: string, text: string) => Promise<void>;
  handoffDone: Set<string>;
  handoffBusy: string | null;
  onAcceptHandoff: (m: Message, part: any, candidate: any, key: string) => void;
  onDismissHandoff: (key: string) => void;
  onGoAgents: () => void;
  onToggleTask: (task: Task) => void;
  onDeleteTasks: (taskIds: string[], title?: string) => void;
  onNewTask: () => void;
  onGoTasks: () => void;
  onGoMessages: () => void;
  onOpenAgent: (id: string) => void;
  onToast: (msg: string) => void;
}

type AlertKind = 'ci' | 'timeout' | 'stuck';

interface AlertItem {
  id: string;
  kind: AlertKind;
  sev: string;
  title: string;
  desc: string;
  time: string;
  prompt: string;
  cls: string;
}

interface ProjectCard {
  id: string;
  title: string;
  tag: string;
  tagClass: string;
  progress: number;
  latest: string;
  next: string;
  agentName: string;
  agentColor: string;
  agentInitial: string;
  updated: string;
  prompt: string;
  stalled: boolean;
  taskIds: string[];
}

const IDLE_MS = 10_000;
const STALL_MS = 30 * 60 * 1000;

function greetingFor(hour: number): string {
  if (hour >= 5 && hour < 9) return '早上好';
  if (hour >= 9 && hour < 12) return '上午好';
  if (hour >= 12 && hour < 14) return '中午好';
  if (hour >= 14 && hour < 18) return '下午好';
  if (hour >= 18 && hour < 23) return '晚上好';
  return '夜深了';
}

const HOME_GREETING_CACHE_KEY = 'sbot.homeGreeting.v2';

function homeGreetingBucket(hour: number): string {
  if (hour >= 5 && hour < 9) return 'early';
  if (hour >= 9 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'late';
}

function readCachedHomeGreeting(key: string): HomeGreetingResult | null {
  try {
    const raw = localStorage.getItem(HOME_GREETING_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, { at: number; data: HomeGreetingResult }>;
    const hit = map?.[key];
    if (!hit?.data?.greet || !hit?.data?.sub) return null;
    if (Date.now() - hit.at > 12 * 3600 * 1000) return null;
    return hit.data;
  } catch {
    return null;
  }
}

function writeCachedHomeGreeting(key: string, data: HomeGreetingResult): void {
  try {
    const raw = localStorage.getItem(HOME_GREETING_CACHE_KEY);
    const old = raw ? JSON.parse(raw) as Record<string, { at: number; data: HomeGreetingResult }> : {};
    const now = Date.now();
    const next: Record<string, { at: number; data: HomeGreetingResult }> = {};
    for (const [k, v] of Object.entries(old ?? {})) {
      if (k === key || (v && now - v.at <= 12 * 3600 * 1000)) next[k] = v;
    }
    next[key] = { at: now, data };
    const entries = Object.entries(next).sort((a, b) => b[1].at - a[1].at).slice(0, 12);
    localStorage.setItem(HOME_GREETING_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* localStorage 不可用时忽略缓存 */
  }
}

function fmtClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtAgo(ts: number, now: number): string {
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function fmtDue(ts: number | null | undefined, now: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const today = new Date(now);
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  if (sameDay) return `今天 ${fmtClock(ts)}`;
  if (ts < now) return `已逾期 ${fmtAgo(ts, now)}`;
  return `${d.getMonth() + 1}/${d.getDate()} ${fmtClock(ts)}`;
}

function statusLabel(status: string): string {
  if (status === 'doing') return '进行中';
  if (status === 'awaiting') return '待确认';
  if (status === 'todo') return '待处理';
  if (status === 'done') return '已完成';
  if (status === 'canceled') return '已取消';
  return status;
}

function priorityRank(p: string): number {
  return p === 'high' ? 0 : p === 'mid' ? 1 : 2;
}

function compact(text: string, max = 88): string {
  const one = String(text ?? '').replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

interface CareContext {
  name: string;
  activeCount: number;
  projectCount: number;
  topProjectTitle: string;
  topProjectNext: string;
  topTaskTitle: string;
  alertsCount: number;
  firstAlertSeverity: string;
  firstAlertPrompt: string;
  taskPrompt: string;
}

interface CarePlan {
  id: string;
  kind: string;
  tag: string;
  text: string;
  primaryLabel: string;
  primaryMode: 'fill' | 'send' | 'dismiss';
  primaryPrompt: string;
  secondaryLabel?: string;
  secondaryPrompt?: string;
}

function buildCarePlan(seq: number, hour: number, ctx: CareContext): CarePlan {
  const moodPrompt = '今天心情有点复杂，想和你聊聊';
  const weatherPrompt = '今天天气怎么样？帮我看看出门要注意什么';
  const humane: CarePlan[] = [];

  if (hour >= 5 && hour < 10) {
    humane.push({
      id: 'morning', kind: 'morning', tag: '早安问候',
      text: `早上好，${ctx.name}。昨晚睡得好吗？先喝杯水、吃个早饭，再慢慢开始今天。`,
      primaryLabel: '聊聊今天的安排', primaryMode: 'fill', primaryPrompt: '帮我安排一下今天，顺便陪我聊聊',
      secondaryLabel: '聊聊天气', secondaryPrompt: weatherPrompt,
    });
  }
  if (hour >= 10 && hour < 14) {
    humane.push({
      id: 'lunch', kind: 'meal', tag: '饭点关怀',
      text: `${ctx.name}，到午饭时间啦。再忙也要好好吃饭，别随便对付；吃完可以散散步、歇一会儿。`,
      primaryLabel: '聊聊上午过得怎样', primaryMode: 'fill', primaryPrompt: '上午过得怎么样？陪我聊聊吧',
      secondaryLabel: '聊聊今天天气', secondaryPrompt: weatherPrompt,
    });
  }
  if (hour >= 17 && hour < 20) {
    humane.push({
      id: 'dinner', kind: 'meal', tag: '傍晚关怀',
      text: `忙了一天辛苦了，${ctx.name}。到饭点了，记得按时吃晚饭；今天有什么想分享或想吐槽的吗？`,
      primaryLabel: '聊聊今天的心情', primaryMode: 'fill', primaryPrompt: '今天有点想聊聊，你先听我说',
      secondaryLabel: '聊聊天气', secondaryPrompt: weatherPrompt,
    });
  }
  if (hour >= 20 || hour < 5) {
    humane.push({
      id: 'night', kind: 'night', tag: '夜间陪伴',
      text: hour >= 23 || hour < 5
        ? `夜深了，${ctx.name}。今天辛苦了，如果还在忙，记得早点休息；睡不着的话，我也可以陪你聊两句。`
        : `晚上好，${ctx.name}。今天过得怎么样？忙完可以跟我聊聊今天最想说的一件事，或者一起把明天的事理一理。`,
      primaryLabel: '陪我聊聊', primaryMode: 'fill', primaryPrompt: '今天想跟你聊聊天',
      secondaryLabel: '聊聊心情', secondaryPrompt: moodPrompt,
    });
  }

  humane.push({
    id: 'mood', kind: 'mood', tag: '心情问候',
    text: `今天心情怎么样，${ctx.name}？有开心的事可以分享给我，有点烦也可以倒倒苦水，我会认真听。`,
    primaryLabel: '聊聊今天的心情', primaryMode: 'fill', primaryPrompt: moodPrompt,
    secondaryLabel: '聊聊天气', secondaryPrompt: weatherPrompt,
  });
  humane.push({
    id: 'weather', kind: 'weather', tag: '天气关心',
    text: '今天天气怎么样？如果要出门，记得先看看温度和风，早晚添件外套。也可以跟我说说你那边是晴天还是下雨。',
    primaryLabel: '聊聊天气', primaryMode: 'fill', primaryPrompt: weatherPrompt,
    secondaryLabel: '聊聊心情', secondaryPrompt: moodPrompt,
  });
  humane.push({
    id: 'break', kind: 'break', tag: '休息提醒',
    text: `已经专注一会儿啦，${ctx.name}。起来伸个懒腰、喝口水，让眼睛看看远处吧，回来我还在。`,
    primaryLabel: '好，休息一下', primaryMode: 'dismiss', primaryPrompt: '',
    secondaryLabel: '聊聊近况', secondaryPrompt: '最近有点累，想和你聊聊',
  });
  humane.push({
    id: 'encourage', kind: 'encourage', tag: '陪伴鼓励',
    text: `不用每一步都绷得很紧，先做好眼前最重要的一件小事，就已经很棒了。${ctx.name}，需要我陪你聊聊吗？`,
    primaryLabel: '陪我聊聊', primaryMode: 'fill', primaryPrompt: '陪我聊聊吧，今天有点累',
    secondaryLabel: '聊聊天气', secondaryPrompt: weatherPrompt,
  });

  let taskPlan: CarePlan | null = null;
  if (ctx.alertsCount > 0) {
    taskPlan = {
      id: 'task-alert', kind: 'task', tag: '工作提醒',
      text: `另外提醒一下，目前有 ${ctx.alertsCount} 条异常需要关注${ctx.firstAlertSeverity ? `（${ctx.firstAlertSeverity}）` : ''}。要不要我先帮你处理？不想处理也没关系，先照顾好自己。`,
      primaryLabel: '让 AI 先处理', primaryMode: 'send', primaryPrompt: ctx.firstAlertPrompt || ctx.taskPrompt,
      secondaryLabel: '先聊聊别的', secondaryPrompt: moodPrompt,
    };
  } else if (ctx.activeCount > 0) {
    const next = ctx.topProjectTitle
      ? `「${compact(ctx.topProjectTitle, 16)}」${ctx.topProjectNext ? `还停在：${compact(ctx.topProjectNext, 20)}` : '还在推进中'}`
      : `「${compact(ctx.topTaskTitle, 18)}」还没完成`;
    taskPlan = {
      id: 'task-progress', kind: 'task', tag: '工作提醒',
      text: `顺便提一句，今天还有 ${ctx.activeCount} 件待办、${ctx.projectCount} 个项目在推进，${next}。想先推进哪一件，还是先歇一会儿？`,
      primaryLabel: '让 AI 推进最优先的', primaryMode: 'send', primaryPrompt: ctx.taskPrompt,
      secondaryLabel: '先聊聊心情', secondaryPrompt: moodPrompt,
    };
  }

  // 大部分时候是人性化关怀；有工作任务时每隔几次温和提醒一次
  if (taskPlan && seq > 0 && seq % 3 === 0) return taskPlan;
  return humane[(seq + Math.floor(hour / 3)) % humane.length] ?? humane[0]!;
}

const HOME_TOOL_LABELS: Record<string, string> = {
  read: '读取',
  write: '写入',
  edit: '修改',
  patch: '修改',
  apply_patch: '改文件',
  shell: '执行',
  bash: '执行',
  execute: '编排',
  glob: '查找',
  grep: '搜索',
  list: '列出',
  webfetch: '抓取',
  websearch: '搜索',
  skill: '技能',
  task: '子任务',
  subagent: '子任务',
  todowrite: '清单',
  question: '提问',
};

function homeToolLabel(name: string, detail?: string): string {
  const label = HOME_TOOL_LABELS[name] ?? name;
  return detail ? `${label} ${detail}` : label;
}

function truncateLiveText(text: string, max = 2400): string {
  if (text.length <= max) return text;
  return `…（前面已省略 ${text.length - max} 字）\n${text.slice(-max)}`;
}

function chainStepStatusText(s: HomeChainStepView): string {
  switch (s.dispatchState) {
    case 'unassigned': return '未指派';
    case 'dispatching': return '准备中';
    case 'dispatched': return '执行中';
    case 'paused': return '等待确认';
    case 'handoff': return '等待转派确认';
    case 'waiting_user': return '等待用户确认';
    case 'done': return '已完成';
    case 'failed': return '执行失败';
    case 'blocked': return '未执行';
    default: return '排队中';
  }
}

function useTypewriter(text: string, speed = 40): { typed: string; done: boolean } {
  const [typed, setTyped] = useState('');
  const [done, setDone] = useState(!text);
  useEffect(() => {
    setTyped('');
    setDone(!text);
    if (!text) return;
    let i = 0;
    const timer = window.setInterval(() => {
      i += 1;
      setTyped(text.slice(0, i));
      if (i >= text.length) {
        window.clearInterval(timer);
        setDone(true);
      }
    }, speed);
    return () => window.clearInterval(timer);
  }, [text, speed]);
  return { typed, done };
}

function HomeActionCard({
  action,
  onExecute,
  onSelectKb,
  onCancel,
  onDismiss,
}: {
  action: HomeActionView;
  onExecute: (values: Record<string, string>) => Promise<void>;
  onSelectKb: (ids: string[]) => Promise<void>;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [selectedKb, setSelectedKb] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const valuesKey = JSON.stringify(action.values ?? {});
  const datasets = action.datasets ?? [];
  const datasetsKey = datasets.map((d) => d.id).join(',');

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const f of action.fields) next[f.key] = action.values?.[f.key] ?? f.value ?? '';
    setValues(next);
    setBusy(false);
  }, [action.id, action.status, valuesKey]);

  useEffect(() => {
    if (action.status === 'select_kb') {
      const saved = action.selectedKbIds ?? datasets.filter((d) => d.enabled).map((d) => d.id);
      setSelectedKb(saved);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action.id, action.status, datasetsKey]);

  async function submit() {
    if (busy) return;
    setBusy(true);
    const payload: Record<string, string> = {};
    for (const f of action.fields) {
      const val = values[f.key] ?? '';
      if ((f.type === 'password' || f.type === 'textarea') && !val && f.hasValue) continue;
      payload[f.key] = val;
    }
    try {
      await onExecute(payload);
    } finally {
      setBusy(false);
    }
  }

  async function pickTheme(theme: string) {
    if (busy) return;
    setValues((prev) => ({ ...prev, theme }));
    setBusy(true);
    try {
      await onExecute({ theme });
    } finally {
      setBusy(false);
    }
  }

  async function saveKb() {
    if (busy) return;
    setBusy(true);
    try {
      await onSelectKb(selectedKb);
    } finally {
      setBusy(false);
    }
  }

  function toggleKb(id: string) {
    setSelectedKb((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  const statusText = action.status === 'completed'
    ? '已完成'
    : action.status === 'select_kb'
      ? '选择知识库'
      : action.status === 'error'
        ? '需要修正'
        : '待填写';
  const primaryLabel = action.submitLabel
    || (action.actionId === 'theme.configure'
      ? '应用主题'
      : action.actionId === 'ragflow.configure'
        ? '保存并测试连接'
        : '测试连接并生成密钥');
  const allSelected = datasets.length > 0 && selectedKb.length >= datasets.length;
  const themeOptions = action.fields.find((f) => f.key === 'theme')?.options ?? [];

  return (
    <div className="hp-action-card">
      <div className="hp-action-head">
        <div className="hp-action-title-wrap">
          <Tag className="hp-action-tag">工作台</Tag>
          <b>{action.title}</b>
          <Tag className={`hp-action-state ${action.status}`}>{statusText}</Tag>
        </div>
        {action.status === 'completed' && (
          <Button type="text" size="small" className="hp-chain-close" onClick={onDismiss} title="收起">×</Button>
        )}
      </div>
      <Typography.Paragraph className="hp-action-reply">{action.reply}</Typography.Paragraph>

      {action.status !== 'completed' && action.status !== 'select_kb' && (
        <>
          {action.actionId === 'theme.configure' ? (
            <div className="hp-action-themes">
              {themeOptions.map((opt) => (
                <Button size="small"
                  key={opt.value}
                  className={`hp-theme-option${values.theme === opt.value ? ' active' : ''}`}
                  disabled={busy}
                  onClick={() => void pickTheme(opt.value)}
                >
                  <span className={`hp-theme-swatch ${opt.value}`} />
                  <span><b>{opt.label}</b><em>{opt.hint}</em></span>
                </Button>
              ))}
            </div>
          ) : (
            <div className="hp-action-fields">
              {action.fields.map((f) => (
                <label key={f.key} className={`hp-action-field${f.key === 'keyContent' ? ' wide' : ''}`}>
                  <span>{f.label}{f.required && !f.hasValue ? ' *' : ''}</span>
                  {f.type === 'select' ? (
                    <Select
                      className="hp-x-control"
                      value={values[f.key] ?? ''}
                      options={(f.options ?? []).map((opt) => ({ value: opt.value, label: opt.label }))}
                      onChange={(value) => setValues((prev) => ({ ...prev, [f.key]: String(value ?? '') }))}
                    />
                  ) : f.type === 'textarea' ? (
                    <Input.TextArea
                      className="hp-action-textarea"
                      value={values[f.key] ?? ''}
                      autoSize={{ minRows: 2, maxRows: 6 }}
                      placeholder={f.hasValue ? '已填写，留空保持不变' : f.placeholder}
                      onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    />
                  ) : (
                    <Input
                      className="hp-x-control"
                      type={f.type === 'password' ? 'password' : f.type === 'number' ? 'number' : 'text'}
                      value={values[f.key] ?? ''}
                      placeholder={f.hasValue ? '已填写，留空保持不变' : f.placeholder}
                      onChange={(e) => setValues((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    />
                  )}
                  {f.hint && <em className="hp-action-hint">{f.hint}</em>}
                </label>
              ))}
            </div>
          )}
          {action.error && <div className="hp-action-error">{action.error}</div>}
          <div className="hp-action-foot">
            {action.actionId !== 'theme.configure' && (
              <Button type="primary" className="hp-care-btn" disabled={busy} onClick={() => void submit()}>
                {busy ? '处理中…' : primaryLabel}
              </Button>
            )}
            <Button type="text" className="hp-care-btn" disabled={busy} onClick={onCancel}>取消</Button>
          </div>
        </>
      )}

      {action.status === 'select_kb' && (
        <>
          <div className="hp-kb-select-head">
            <span>共 {datasets.length} 个知识库，已选 {selectedKb.length} 个</span>
            <Button type="link" size="small"
              className="hp-link"
              onClick={() => setSelectedKb(allSelected ? [] : datasets.map((d) => d.id))}
            >
              {allSelected ? '取消全选' : '全选'}
            </Button>
          </div>
          <div className="hp-kb-list">
            {datasets.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="RAGFlow 里还没有知识库，可直接完成或先去创建" />}
            {datasets.map((d) => {
              const on = selectedKb.includes(d.id);
              return (
                <Checkbox
                  key={d.id}
                  checked={on}
                  className={`hp-kb-item${on ? ' on' : ''}`}
                  onChange={() => toggleKb(d.id)}
                >
                  <span className="hp-kb-info">
                    <b>{d.name}</b>
                    <em>{d.description || `${d.documentCount ?? 0} 个文档`}</em>
                  </span>
                </Checkbox>
              );
            })}
          </div>
          <div className="hp-action-foot">
            <Button type="primary" className="hp-care-btn" disabled={busy} onClick={() => void saveKb()}>
              {busy ? '保存中…' : '保存知识库选择并完成'}
            </Button>
            <Button type="text" className="hp-care-btn" disabled={busy} onClick={onCancel}>取消</Button>
          </div>
        </>
      )}

      {action.status === 'completed' && (
        <div className="hp-action-result">
          {action.actionId === 'theme.configure' && (
            <>已应用主题：<b>{String(action.result?.themeLabel ?? action.result?.theme ?? '')}</b></>
          )}
          {action.actionId === 'ragflow.configure' && (
            <>RAGFlow 已配置完成 · 已启用 <b>{String(action.result?.enabledCount ?? action.selectedKbIds?.length ?? 0)}</b> 个知识库</>
          )}
          {action.actionId === 'server.connect' && action.result?.server && (
            <>
              已保存服务器 <b>{String(action.result.server.name)}</b>（{String(action.result.server.username)}@{String(action.result.server.host)}:{String(action.result.server.port)}）
              {action.result.agentKeyInstalled ? ' · 智能体免密密钥已生成并验证' : ''}
            </>
          )}
          {action.actionId !== 'theme.configure' && action.actionId !== 'ragflow.configure' && action.actionId !== 'server.connect' && (
            <>{String(action.result?.summary || `${action.title}已完成`)}</>
          )}
        </div>
      )}
    </div>
  );
}

function chainStepState(s: HomeChainStepView, task?: Task): { key: string; label: string; cls: string; no: string } {
  if (s.dispatchState === 'unassigned' || !s.agentId) return { key: 'unassigned', label: '未指派', cls: '', no: String(s.index) };
  if (s.dispatchState === 'done') return { key: 'done', label: '已完成', cls: 'green', no: '✓' };
  if (s.dispatchState === 'failed') return { key: 'failed', label: '执行失败', cls: 'high', no: '!' };
  if (s.dispatchState === 'blocked') return { key: 'blocked', label: '未执行', cls: 'orange', no: '–' };
  if (s.dispatchState === 'paused') return { key: 'paused', label: '等待确认', cls: 'orange', no: String(s.index) };
  if (s.dispatchState === 'handoff') return { key: 'handoff', label: '等待转派', cls: 'orange', no: '↪' };
  if (s.dispatchState === 'waiting_user') return { key: 'waiting_user', label: '等待确认', cls: 'orange', no: '?' };
  if (s.dispatchState === 'dispatching') return { key: 'dispatching', label: '准备中', cls: 'blue', no: String(s.index) };
  if (s.dispatchState === 'dispatched') return { key: 'doing', label: '执行中', cls: 'blue', no: String(s.index) };
  if (s.dispatchState === 'pending') return { key: 'pending', label: '排队中', cls: '', no: String(s.index) };
  const st = task?.status ?? 'todo';
  if (st === 'done') return { key: 'done', label: '已完成', cls: 'green', no: '✓' };
  if (st === 'awaiting') return { key: 'awaiting', label: '待确认', cls: 'orange', no: String(s.index) };
  if (st === 'doing') return { key: 'doing', label: '执行中', cls: 'blue', no: String(s.index) };
  return { key: 'pending', label: '待执行', cls: '', no: String(s.index) };
}

export default function Home({
  agents,
  conversations,
  tasks,
  userName,
  localName,
  resetKey = 0,
  chain,
  companion,
  action,
  onActionExecute,
  onActionSelectKb,
  onActionCancel,
  onActionDismiss,
  history,
  activeSessionId,
  runningIds,
  agentStreams,
  onOpenSession,
  onDeleteSession,
  onNewSession,
  onDismissCompanion,
  onSubmitPrompt,
  onResumeChain,
  onAssignChainAgent,
  onCreateChainAgent,
  onAcceptChainHandoff,
  onDismissChainHandoff,
  onConfirmChain,
  onContinueChainWait,
  onEnterChainTracking,
  onStayHomeTracking,
  onDismissChain,
  onOpenConversation,
  onSendAgentMessage,
  handoffDone,
  handoffBusy,
  onAcceptHandoff,
  onDismissHandoff,
  onGoAgents,
  onToggleTask,
  onDeleteTasks,
  onNewTask,
  onGoTasks,
  onGoMessages,
  onOpenAgent,
  onToast,
}: Props) {
  const [now, setNow] = useState(() => new Date());
  const [prompt, setPrompt] = useState('');
  const [homeFiles, setHomeFiles] = useState<HomeAttachmentPart[]>([]);
  const [homeFilesBusy, setHomeFilesBusy] = useState(false);
  const [homeDrag, setHomeDrag] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gitlabMessages, setGitlabMessages] = useState<UnifiedMessage[]>([]);
  const [careVisible, setCareVisible] = useState(false);
  const [carePlan, setCarePlan] = useState<CarePlan | null>(null);
  const [aiGreeting, setAiGreeting] = useState<HomeGreetingResult | null>(null);
  const [dutyOpen, setDutyOpen] = useState(false);
  const [ignoredAlerts, setIgnoredAlerts] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem('sbot.home.ignoredAlerts.v1');
      const arr = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(arr) ? arr.filter((x: unknown) => typeof x === 'string') : []);
    } catch {
      return new Set<string>();
    }
  });
  const [openLeft, setOpenLeft] = useState<'todo' | 'projects' | 'history' | null>(null);
  const [homeFilesOpen, setHomeFilesOpen] = useState(false);
  const [agentThreads, setAgentThreads] = useState<Record<string, Message[]>>({});
  const [agentDrafts, setAgentDrafts] = useState<Record<string, string>>({});
  const [agentSending, setAgentSending] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try { localStorage.setItem('sbot.home.ignoredAlerts.v1', JSON.stringify([...ignoredAlerts])); } catch { /* ignore */ }
  }, [ignoredAlerts]);
  // 任务链手动指派 / 更换 / 新建智能体弹窗
  const [pickerTaskId, setPickerTaskId] = useState<string | null>(null);
  const [pickerMode, setPickerMode] = useState<'pick' | 'create'>('pick');
  const [pickerSearch, setPickerSearch] = useState('');
  const [pickerBusy, setPickerBusy] = useState(false);
  const [pickerError, setPickerError] = useState('');
  const [newAgent, setNewAgent] = useState({ name: '', role: '', skills: '', description: '', systemPrompt: '' });

  const senderRef = useRef<React.ComponentRef<typeof Sender> | null>(null);
  const resolvedTheme = useResolvedTheme();
  const antdThemeConfig = useMemo(() => ({
    algorithm: resolvedTheme === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: '#5b8cff',
      colorBgBase: resolvedTheme === 'dark' ? '#0a0c10' : '#f4f6fb',
      colorBgContainer: resolvedTheme === 'dark' ? '#11141a' : '#ffffff',
      colorBgElevated: resolvedTheme === 'dark' ? '#161a21' : '#ffffff',
      colorBorder: resolvedTheme === 'dark' ? '#222833' : '#d7dfeb',
      colorText: resolvedTheme === 'dark' ? '#e6eaf2' : '#1b2333',
      colorTextSecondary: resolvedTheme === 'dark' ? '#8a93a6' : '#59657c',
      colorFillSecondary: resolvedTheme === 'dark' ? '#171b22' : '#edf1f8',
      borderRadius: 10,
      fontSize: 13,
      fontFamily: "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
    },
  }), [resolvedTheme]);
  const agentThreadRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const lastGreetingSubRef = useRef('');
  const greetingStatsRef = useRef<HomeGreetingStats>({
    activeCount: 0, highCount: 0, projectCount: 0, alertsCount: 0, topTaskTitle: '', topProjectTitle: '',
  });
  const careVisibleRef = useRef(false);
  const careDismissedRef = useRef(false);
  const careSeqRef = useRef(0);
  const careContextRef = useRef<CareContext>({
    name: '同事', activeCount: 0, projectCount: 0, topProjectTitle: '', topProjectNext: '',
    topTaskTitle: '', alertsCount: 0, firstAlertSeverity: '', firstAlertPrompt: '', taskPrompt: '帮我梳理今天的待办并给出推进建议',
  });
  const idleTimerRef = useRef<number | null>(null);

  const name = userName || (localName && localName !== '未知' ? localName : '同事');
  const hour = now.getHours();
  const greet = greetingFor(hour);
  const typing = composerFocused || prompt.trim().length > 0;

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchMessageCenter('gitlab')
      .then((list) => { if (!cancelled) setGitlabMessages(list); })
      .catch(() => { /* 消息中心未配置时忽略 */ });
    return () => { cancelled = true; };
  }, [resetKey]);

  const clearIdle = useCallback(() => {
    if (idleTimerRef.current != null) {
      window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = null;
    }
  }, []);

  const scheduleIdle = useCallback(() => {
    clearIdle();
    if (careVisibleRef.current || careDismissedRef.current) return;
    idleTimerRef.current = window.setTimeout(() => {
      clearIdle();
      if (careDismissedRef.current || careVisibleRef.current) return;
      const plan = buildCarePlan(careSeqRef.current++, new Date().getHours(), careContextRef.current);
      setCarePlan(plan);
      careVisibleRef.current = true;
      setCareVisible(true);
    }, IDLE_MS);
  }, [clearIdle]);

  const bumpActivity = useCallback(() => {
    if (careVisibleRef.current) {
      scheduleIdle();
      return;
    }
    if (careDismissedRef.current) careDismissedRef.current = false;
    scheduleIdle();
  }, [scheduleIdle]);

  useEffect(() => {
    setPickerTaskId(null);
  }, [chain?.id]);

  useEffect(() => {
    setPrompt('');
    setHomeFiles([]);
    setHomeFilesBusy(false);
    setHomeDrag(false);
    setComposerFocused(false);
    setBusy(false);
    setDutyOpen(false);
    setOpenLeft(null);
    setPickerTaskId(null);
    careVisibleRef.current = false;
    careDismissedRef.current = false;
    careSeqRef.current = 0;
    setCarePlan(null);
    setCareVisible(false);
    scheduleIdle();
    return clearIdle;
  }, [resetKey, scheduleIdle, clearIdle]);

  useEffect(() => {
    if (!dutyOpen && !chain?.choiceOpen && !openLeft && !pickerTaskId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (pickerTaskId && !pickerBusy) setPickerTaskId(null);
      else if (dutyOpen) setDutyOpen(false);
      else if (chain?.choiceOpen) onStayHomeTracking();
      else if (openLeft) setOpenLeft(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dutyOpen, chain?.choiceOpen, openLeft, pickerTaskId, pickerBusy, onStayHomeTracking]);

  const convById = useMemo(() => new Map(conversations.map((c) => [c.id, c])), [conversations]);
  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);
  const nowTs = now.getTime();

  // 多智能体并行容器：按实际会话分组，一个智能体一个容器
  const agentContainers = useMemo(() => {
    if (!chain) return [];
    const map = new Map<string, { convId: string; agentId: string; agentName: string; steps: HomeChainStepView[] }>();
    for (const s of chain.steps) {
      if (!s.convId) continue;
      const cur = map.get(s.convId) ?? { convId: s.convId, agentId: s.agentId ?? '', agentName: s.agentName || '智能体', steps: [] };
      cur.steps.push(s);
      map.set(s.convId, cur);
    }
    return [...map.values()];
  }, [chain]);
  const agentConvKey = agentContainers.map((c) => c.convId).join(',');
  const liveStreamKey = agentContainers.map((c) => {
    const s = agentStreams[c.convId];
    return `${c.convId}:${s?.text.length ?? 0}:${(s?.tools ?? []).map((t) => t.status).join(',')}`;
  }).join('|');

  // 轮询各智能体会话消息，首页直接展示回复（容器内也可继续发消息）
  useEffect(() => {
    if (!agentConvKey) {
      setAgentThreads({});
      return;
    }
    let cancelled = false;
    const ids = agentConvKey.split(',');
    const load = async () => {
      const pairs = await Promise.all(ids.map(async (id) => {
        try {
          return [id, await fetchMessages(id, 40)] as const;
        } catch {
          return [id, [] as Message[]] as const;
        }
      }));
      if (cancelled) return;
      setAgentThreads((prev) => {
        const next: Record<string, Message[]> = { ...prev };
        for (const [id, msgs] of pairs) next[id] = msgs;
        return next;
      });
    };
    void load();
    const timer = window.setInterval(() => { void load(); }, 2000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [agentConvKey]);

  useEffect(() => {
    for (const el of Object.values(agentThreadRefs.current)) {
      if (el) el.scrollTop = el.scrollHeight;
    }
  }, [agentThreads, liveStreamKey]);

  const activeTasks = useMemo(
    () => tasks
      .filter((t) => t.status !== 'done' && t.status !== 'canceled' && !t.archivedAt)
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority)
        || (a.dueDate ?? Number.MAX_SAFE_INTEGER) - (b.dueDate ?? Number.MAX_SAFE_INTEGER)
        || b.createdAt - a.createdAt),
    [tasks],
  );

  const todoItems = useMemo(() => activeTasks.slice(0, 30), [activeTasks]);

  const taskActivityAt = useCallback((t: Task): number => {
    const conv = t.conversationId ? convById.get(t.conversationId) : null;
    return Math.max(t.createdAt, conv?.lastMessage?.at ?? 0);
  }, [convById]);

  const isStalled = useCallback((t: Task): boolean => {
    if (t.status !== 'doing' && t.status !== 'awaiting') return false;
    return nowTs - taskActivityAt(t) > STALL_MS;
  }, [nowTs, taskActivityAt]);

  const alerts = useMemo<AlertItem[]>(() => {
    const out: AlertItem[] = [];
    const used = new Set<string>();
    const fromMessage = (m: UnifiedMessage, kind: AlertKind, sev: string, cls: string): AlertItem => {
      used.add(m.id);
      const title = compact(m.title, 50);
      const desc = compact(m.summary || m.body || '', 90);
      return {
        id: `msg_${m.id}`,
        kind,
        sev,
        title,
        desc: desc || `${m.projectName || 'GitLab'} 通知`,
        time: fmtAgo(m.createdAt || Date.now(), nowTs),
        cls,
        prompt: kind === 'ci'
          ? `帮我处理 CI 失败：${m.title}${desc ? `。${desc}` : ''}。先读取失败日志定位原因并修复，再重跑流水线`
          : `帮我排查接口超时：${m.title}${desc ? `。${desc}` : ''}。定位慢查询或调用链并给出修复方案`,
      };
    };
    const gitlab = gitlabMessages.filter((m) => m.source === 'gitlab');
    const ci = gitlab.find((m) => !used.has(m.id) && (
      /CI|流水线|pipeline|构建失败|build\s*failed/i.test(`${m.title} ${m.body}`)
      || (m.kind === 'test' && /失败|fail|error/i.test(`${m.title} ${m.result ?? ''} ${m.body}`))
    ));
    if (ci) out.push(fromMessage(ci, 'ci', 'CI 失败', ''));
    const timeout = gitlab.find((m) => !used.has(m.id) && /超时|timeout|504|502|gateway/i.test(`${m.title} ${m.body}`));
    if (timeout) out.push(fromMessage(timeout, 'timeout', '接口超时', 'warn'));
    const stalled = activeTasks
      .filter(isStalled)
      .sort((a, b) => taskActivityAt(a) - taskActivityAt(b))[0];
    if (stalled) {
      const agent = stalled.assigneeId ? agentById.get(stalled.assigneeId) : null;
      const mins = Math.max(1, Math.round((nowTs - taskActivityAt(stalled)) / 60000));
      out.push({
        id: `stuck_${stalled.id}`,
        kind: 'stuck',
        sev: '依赖 Agent 任务卡死',
        title: `「${compact(stalled.title, 34)}」无进展`,
        desc: `${agent ? `${agent.name} · ` : ''}任务已 ${mins} 分钟无新进展，疑似卡在依赖步骤。`,
        time: fmtAgo(taskActivityAt(stalled), nowTs),
        cls: 'purple',
        prompt: `检查依赖的 Agent 任务是否卡死：${agent?.name ?? '智能体'} 的任务「${stalled.title}」已 ${mins} 分钟无进展，帮我判断原因并决定是否重启任务、通知负责人`,
      });
    }
    return out.filter((a) => !ignoredAlerts.has(a.id)).slice(0, 3);
  }, [gitlabMessages, activeTasks, isStalled, taskActivityAt, agentById, nowTs, ignoredAlerts]);

  const projectCards = useMemo<ProjectCard[]>(() => {
    const groups = new Map<string, Task[]>();
    for (const t of tasks) {
      if (t.status === 'canceled' || t.archivedAt) continue;
      const key = String(t.projectTitle || t.projectId || '个人任务').trim() || '个人任务';
      const list = groups.get(key) ?? [];
      list.push(t);
      groups.set(key, list);
    }
    const cards: ProjectCard[] = [];
    for (const [title, groupTasks] of groups.entries()) {
      const active = groupTasks
        .filter((t) => t.status !== 'done')
        .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority)
          || (a.dueDate ?? Number.MAX_SAFE_INTEGER) - (b.dueDate ?? Number.MAX_SAFE_INTEGER)
          || b.createdAt - a.createdAt);
      if (!active.length) continue;
      const main = active[0]!;
      const doneCount = groupTasks.filter((t) => t.status === 'done').length;
      const progress = groupTasks.length ? Math.round(doneCount / groupTasks.length * 100) : 0;
      const conv = main.conversationId ? convById.get(main.conversationId) : null;
      const agent = main.assigneeId ? agentById.get(main.assigneeId) : null;
      const stalled = active.some(isStalled);
      const awaiting = active.some((t) => t.status === 'awaiting');
      const latestText = compact(main.description || conv?.lastMessage?.text || `${statusLabel(main.status)} · 创建于 ${fmtAgo(main.createdAt, nowTs)}`, 76);
      const next = main.status === 'doing'
        ? `继续推进「${compact(main.title, 28)}」并确认结果`
        : main.status === 'awaiting'
          ? `等待确认「${compact(main.title, 28)}」后继续`
          : `开始处理「${compact(main.title, 28)}」`;
      const agentName = agent?.name ?? '未指派';
      cards.push({
        id: `project_${main.id}`,
        title,
        tag: stalled ? '卡住了' : awaiting ? '待确认' : main.status === 'doing' ? '进行中' : '待处理',
        tagClass: stalled ? 'high' : awaiting ? 'orange' : main.status === 'doing' ? 'blue' : '',
        progress,
        latest: latestText,
        next,
        agentName,
        agentColor: agent?.color ?? '#7b8ba6',
        agentInitial: agent?.initial ?? '任',
        updated: fmtAgo(taskActivityAt(main), nowTs),
        stalled,
        prompt: `继续推进「${title}」：${main.title}。${next}，完成后汇报进展`,
        taskIds: active.map((t) => t.id),
      });
    }
    cards.sort((a, b) => Number(b.stalled) - Number(a.stalled) || b.progress - a.progress);
    return cards.slice(0, 8);
  }, [tasks, convById, agentById, isStalled, taskActivityAt, nowTs]);

  const doingTasks = activeTasks.filter((t) => t.status === 'doing');
  const awaitingTasks = activeTasks.filter((t) => t.status === 'awaiting');
  const stuckTask = activeTasks.find(isStalled);

  const dutyLevel: 'green' | 'yellow' | 'red' = alerts.some((a) => a.kind === 'stuck' || a.kind === 'ci')
    ? 'red'
    : (alerts.length > 0 || awaitingTasks.length > 0 || !!stuckTask)
      ? 'yellow'
      : 'green';
  const dutyStateText = dutyLevel === 'red' ? '异常' : dutyLevel === 'yellow' ? '需关注' : '正常';

  const attentionCount = alerts.length;
  const highActiveCount = activeTasks.filter((t) => t.priority === 'high').length;
  const summary = activeTasks.length > 0
    ? `今天还有 ${activeTasks.length} 件待办${highActiveCount > 0 ? `（${highActiveCount} 件高优）` : ''}、${projectCards.length} 个项目在推进${attentionCount > 0 ? `，${attentionCount} 条异常要留意` : ''}。不急，挑最要紧的一件先做。`
    : '今天暂时没有待办，按自己的节奏来，想做什么就做点什么。';

  async function handleHomeFiles(files: FileList | File[] | null) {
    if (!files) return;
    const list = [...files];
    if (!list.length) return;
    const room = Math.max(0, 5 - homeFiles.length);
    if (room === 0) {
      onToast('最多添加 5 个附件');
      return;
    }
    if (list.length > room) onToast(`最多 5 个附件，已保留前 ${room} 个`);
    setHomeFilesBusy(true);
    try {
      const items = await Promise.all(list.slice(0, room).map(readHomeFile));
      setHomeFiles((prev) => [...prev, ...items].slice(0, 5));
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setHomeFilesBusy(false);
    }
  }

  function removeHomeFile(index: number) {
    setHomeFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function fillInput(text: string) {
    setPrompt(text);
    careVisibleRef.current = false;
    setCareVisible(false);
    careDismissedRef.current = false;
    scheduleIdle();
    requestAnimationFrame(() => senderRef.current?.focus());
    onToast('已填入输入框，可补充后按 Enter 发送');
  }

  async function submitText(textOverride?: string) {
    const value = String(textOverride ?? prompt).trim();
    const files = homeFiles.map((f) => ({ ...f }));
    if (!value && files.length === 0) {
      onToast('先输入一句话，或添加要发送的文件');
      senderRef.current?.focus();
      return;
    }
    if (homeFilesBusy) {
      onToast('文件还在上传，请稍候…');
      return;
    }
    if (busy) return;
    setBusy(true);
    setPrompt('');
    careVisibleRef.current = false;
    setCareVisible(false);
    try {
      setHomeFiles([]);
      await onSubmitPrompt(value, files);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }

  function dismissCare() {
    careVisibleRef.current = false;
    careDismissedRef.current = true;
    setCareVisible(false);
    clearIdle();
    onToast('好的，稍后再提醒你');
  }

  function sendBubble(text: string) {
    if (busy) return;
    setPrompt('');
    void submitText(text);
  }

  const pickerStep = chain && pickerTaskId ? chain.steps.find((s) => s.taskId === pickerTaskId) ?? null : null;
  const pickerAgents = useMemo(() => {
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return agents;
    return agents.filter((a) => [a.name, a.role, a.description, ...(a.skills ?? [])]
      .some((x) => String(x ?? '').toLowerCase().includes(q)));
  }, [agents, pickerSearch]);

  function openAgentPickerForStep(taskId: string, mode: 'pick' | 'create') {
    const step = chain?.steps.find((s) => s.taskId === taskId);
    if (!step) return;
    setPickerTaskId(taskId);
    setPickerMode(mode);
    setPickerSearch('');
    setPickerError('');
    setPickerBusy(false);
    setNewAgent({
      name: '',
      role: step.title,
      skills: '',
      description: step.description,
      systemPrompt: '',
    });
  }

  async function pickExistingAgent(agentId: string) {
    if (!onAssignChainAgent || !pickerStep || pickerBusy) return;
    setPickerBusy(true);
    setPickerError('');
    try {
      const ok = await onAssignChainAgent(pickerStep.taskId, agentId);
      if (ok) setPickerTaskId(null);
      else setPickerError('指派失败，请稍后重试');
    } catch (e) {
      setPickerError(String((e as Error)?.message ?? e));
    } finally {
      setPickerBusy(false);
    }
  }

  async function createAgentForStep() {
    if (!onCreateChainAgent || !pickerStep || pickerBusy) return;
    const name = newAgent.name.trim();
    const role = newAgent.role.trim();
    if (!name) { setPickerError('请填写智能体名字'); return; }
    if (!role) { setPickerError('请填写职位或职责'); return; }
    setPickerBusy(true);
    setPickerError('');
    try {
      const skills = newAgent.skills.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean).slice(0, 20);
      await onCreateChainAgent(pickerStep.taskId, {
        name,
        role,
        description: newAgent.description.trim(),
        skills,
        systemPrompt: newAgent.systemPrompt.trim(),
      });
      setPickerTaskId(null);
    } catch (e) {
      setPickerError(String((e as Error)?.message ?? e));
    } finally {
      setPickerBusy(false);
    }
  }

  async function sendAgentReply(convId: string) {
    const text = (agentDrafts[convId] ?? '').trim();
    if (!text || agentSending[convId]) return;
    setAgentSending((prev) => ({ ...prev, [convId]: true }));
    setAgentDrafts((prev) => ({ ...prev, [convId]: '' }));
    try {
      await onSendAgentMessage(convId, text);
      const msgs = await fetchMessages(convId, 40).catch(() => null);
      if (msgs) setAgentThreads((prev) => ({ ...prev, [convId]: msgs }));
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setAgentSending((prev) => ({ ...prev, [convId]: false }));
    }
  }

  function onComposerKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Escape') return;
    setComposerFocused(false);
    senderRef.current?.blur();
  }

  const careStuckAlert = alerts.find((a) => a.kind === 'stuck');
  const careFirstAlert = alerts[0];
  const careTaskPrompt = careStuckAlert?.prompt
    ?? projectCards.find((p) => p.stalled)?.prompt
    ?? projectCards[0]?.prompt
    ?? (activeTasks[0] ? `帮我推进任务「${activeTasks[0].title}」，先确认当前进展并完成下一步` : '帮我梳理今天的待办并给出推进建议');
  careContextRef.current = {
    name,
    activeCount: activeTasks.length,
    projectCount: projectCards.length,
    topProjectTitle: projectCards[0]?.title ?? '',
    topProjectNext: projectCards[0]?.next ?? '',
    topTaskTitle: activeTasks[0]?.title ?? '',
    alertsCount: alerts.length,
    firstAlertSeverity: careFirstAlert?.sev ?? '',
    firstAlertPrompt: careFirstAlert?.prompt ?? '',
    taskPrompt: careTaskPrompt,
  };

  const dateText = now.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' });

  // 首页 AI 关怀问候：每次打开首页现场生成；停留在首页时每分钟换一句；打字机展示
  const greetingPeriod = homeGreetingBucket(hour);
  const greetingDateKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
  const greetingCacheKey = `${greetingDateKey}|${greetingPeriod}|${name}`;
  greetingStatsRef.current = {
    activeCount: activeTasks.length,
    highCount: highActiveCount,
    projectCount: projectCards.length,
    alertsCount: alerts.length,
    topTaskTitle: activeTasks[0]?.title ?? '',
    topProjectTitle: projectCards[0]?.title ?? '',
  };
  useEffect(() => {
    let cancelled = false;
    const cached = readCachedHomeGreeting(greetingCacheKey);
    if (cached) {
      setAiGreeting((prev) => prev ?? cached);
      if (cached.sub) lastGreetingSubRef.current = cached.sub;
    }
    const loadGreeting = async () => {
      try {
        const res = await fetchHomeGreeting({
          name,
          now: Date.now(),
          stats: greetingStatsRef.current,
          fresh: true,
          previous: lastGreetingSubRef.current,
        });
        if (cancelled || !res?.sub) return;
        lastGreetingSubRef.current = res.sub;
        setAiGreeting(res);
        writeCachedHomeGreeting(greetingCacheKey, res);
      } catch {
        /* 接口不可用时保留本地兜底问候 */
      }
    };
    const firstTimer = window.setTimeout(() => { void loadGreeting(); }, 60);
    const minuteTimer = window.setInterval(() => { void loadGreeting(); }, 60_000);
    return () => {
      cancelled = true;
      window.clearTimeout(firstTimer);
      window.clearInterval(minuteTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [greetingCacheKey, resetKey]);

  const heroGreet = aiGreeting?.greet || greet;
  const heroSub = aiGreeting?.sub || summary;
  const heroFestival = aiGreeting?.moment?.festivals?.find((f) => f.daysUntil <= 15);
  const { typed: typedHeroSub, done: heroSubDone } = useTypewriter(heroSub, 40);

  // 结合近期任务数量/优先级/异常生成可点击气泡；AI 也会收到同样的上下文
  const careBubbles: Array<{ label: string; prompt: string }> = [];
  if (activeTasks.length > 0) {
    careBubbles.push({
      label: highActiveCount > 0 ? `${activeTasks.length} 件待办，先做哪件？` : `还有 ${activeTasks.length} 件待办，怎么安排？`,
      prompt: `结合我近期 ${activeTasks.length} 件待办${highActiveCount > 0 ? `（其中 ${highActiveCount} 件高优）` : ''}和任务难度，帮我看看今天先做什么、怎么安排`,
    });
  }
  if (alerts.length > 0) {
    careBubbles.push({ label: `${alerts.length} 条异常待处理`, prompt: careTaskPrompt });
  }
  careBubbles.push({ label: '聊聊今天的心情', prompt: '今天想聊聊我的心情' });
  careBubbles.push({ label: '今天天气怎么样', prompt: '今天天气怎么样？' });
  if (careBubbles.length < 3) {
    careBubbles.push({ label: '陪我歇一会儿', prompt: '忙了一会儿，想歇一会儿，陪我聊两句吧' });
  }
  const lastBotMessage = [...companion].reverse().find((m) => m.role === 'bot');
  const companionBubbles: Array<{ label: string; prompt: string }> = (lastBotMessage?.suggestions ?? []).length > 0
    ? (lastBotMessage?.suggestions ?? []).map((label) => ({ label, prompt: label }))
    : careBubbles.slice(0, 3);

  const primaryConvId = chain?.steps.find((s) => s.convId)?.convId ?? null;
  const chainStartedAt = chain?.createdAt ?? 0;
  const dispatchedAgents = chain ? new Set(chain.steps.filter((s) => s.convId).map((s) => s.agentName)).size : 0;
  const doneSteps = chain
    ? chain.steps.filter((s) => s.dispatchState === 'done' || tasks.find((t) => t.id === s.taskId)?.status === 'done').length
    : 0;
  const chainActive = !!chain && chain.steps.some((s) => s.dispatchState === 'dispatching' || s.dispatchState === 'dispatched' || s.dispatchState === 'paused');
  const chainHasUnassigned = !!chain && chain.steps.some((s) => s.dispatchState === 'unassigned' || !s.agentId);
  const chainHasHandoff = !!chain && chain.steps.some((s) => s.dispatchState === 'handoff');
  const chainHasWaitingUser = !!chain && chain.steps.some((s) => s.dispatchState === 'waiting_user');
  const chainConfirming = chain?.status === 'confirming';
  const chainAllSettled = !!chain && chain.status !== 'planning' && !chainConfirming && !chainActive && !chainHasUnassigned && !chainHasHandoff && !chainHasWaitingUser && !chain.steps.some((s) => s.dispatchState === 'pending');
  const chainStopped = !!chain && chain.steps.some((s) => s.dispatchState === 'failed' || s.dispatchState === 'blocked' || s.dispatchState === 'handoff' || s.dispatchState === 'waiting_user');
  const chainResumable = !!chain && chain.status !== 'planning' && !chainConfirming && !chainHasHandoff && !chainHasWaitingUser && !chainActive && (
    chainStopped
    || (!chainHasUnassigned && chain.steps.some((s) => s.dispatchState === 'pending'))
  );
  const todoLevel: 'green' | 'yellow' | 'red' = activeTasks.some((t) => (t.dueDate != null && t.dueDate < nowTs) || isStalled(t))
    ? 'red'
    : activeTasks.some((t) => t.priority === 'high' || t.status === 'awaiting')
      ? 'yellow'
      : 'green';
  const projectLevel: 'green' | 'yellow' | 'red' = projectCards.some((p) => p.stalled)
    ? 'red'
    : projectCards.some((p) => p.tag === '待确认')
      ? 'yellow'
      : 'green';
  return (
    <XProvider theme={antdThemeConfig}>
    <div
      className={`page home-new${typing ? ' typing' : ''}${chain ? ' has-chain' : ''}${companion.length > 0 ? ' has-companion' : ''}${action ? ' has-action' : ''}${homeDrag ? ' hp-x-dragging' : ''}`}
      onPointerDown={bumpActivity}
      onKeyDown={bumpActivity}
      onInput={bumpActivity}
      onWheel={bumpActivity}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        if (!homeDrag) setHomeDrag(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHomeDrag(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files?.length) {
          setHomeDrag(false);
          return;
        }
        e.preventDefault();
        setHomeDrag(false);
        void handleHomeFiles(e.dataTransfer.files);
      }}
    >
      {homeDrag && <div className="hp-x-drop-hint"><b>松开即可添加文件</b><span>最多 5 个附件，可和文字一起发送</span></div>}
      {/* 左上角：今日待办 / 进行中的任务，只保留状态灯 + 数字，点击展开 */}
      <div className="hp-home-pills">
        <Button size="small"
          className={`hp-duty-pill hp-corner-pill ${todoLevel}${openLeft === 'todo' ? ' active' : ''}`}
          onClick={() => setOpenLeft((v) => (v === 'todo' ? null : 'todo'))}
          title="点击展开今日待办"
        >
          <span className="hp-duty-light" />
          <span className="hp-duty-name">今日待办</span>
          <span className="hp-badge">{activeTasks.length}</span>
        </Button>
        <Button size="small"
          className={`hp-duty-pill hp-corner-pill ${projectLevel}${openLeft === 'projects' ? ' active' : ''}`}
          onClick={() => setOpenLeft((v) => (v === 'projects' ? null : 'projects'))}
          title="点击展开进行中的任务"
        >
          <span className="hp-duty-light" />
          <span className="hp-duty-name">进行中的任务</span>
          <span className="hp-badge">{projectCards.length}</span>
        </Button>
        <Button size="small"
          className={`hp-duty-pill hp-corner-pill history${openLeft === 'history' ? ' active' : ''}`}
          onClick={() => setOpenLeft((v) => (v === 'history' ? null : 'history'))}
          title="点击展开历史会话"
        >
          <span className="hp-duty-light" />
          <span className="hp-duty-name">历史会话</span>
          <span className="hp-badge">{history.length}</span>
        </Button>
      </div>

      {openLeft && (
        <>
          <div className="hp-left-pop-backdrop" onMouseDown={() => setOpenLeft(null)} />
          <div className="hp-left-pop" role="dialog" aria-label={openLeft === 'todo' ? '今日待办' : openLeft === 'projects' ? '进行中的任务' : '历史会话'}>
            <div className="hp-left-pop-head">
              <div>
                <h3>
                  {openLeft === 'todo' ? '今日待办' : openLeft === 'projects' ? '进行中的任务' : '历史会话'}
                  <span className="hp-badge">{openLeft === 'todo' ? activeTasks.length : openLeft === 'projects' ? projectCards.length : history.length}</span>
                </h3>
                <span className="hp-sub">
                  {openLeft === 'todo'
                    ? '点击待办将指令填入底部输入框，由 AI 拆解任务链'
                    : openLeft === 'projects'
                      ? '显示最近一次进展与下一步动作'
                      : '聊过和拆过的任务都在这里，点击可回看或继续'}
                </span>
              </div>
              <div className="hp-left-pop-actions">
                {openLeft === 'todo' && <Button className="hp-mini-btn" onClick={onNewTask}>+ 新建</Button>}
                {openLeft === 'history' && (
                  <Button className="hp-mini-btn" onClick={() => { onNewSession(); setOpenLeft(null); }}>+ 新会话</Button>
                )}
                <Button type="text" size="small" className="hp-chain-close" onClick={() => setOpenLeft(null)} title="收起">×</Button>
              </div>
            </div>

            {openLeft === 'todo' ? (
              <>
                <List
                  className="hp-todo-list hp-left-scroll"
                  split={false}
                  dataSource={todoItems}
                  locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="今天没有未完成的待办" /> }}
                  renderItem={(t) => {
                    const high = t.priority === 'high';
                    const tag = t.status === 'awaiting' ? '待确认' : t.status === 'doing' ? '进行中' : high ? '高优' : '待办';
                    const tagCls = t.status === 'awaiting' ? 'orange' : t.status === 'doing' ? 'blue' : high ? 'high' : '';
                    const meta = [t.projectTitle, t.dueDate ? `截止 ${fmtDue(t.dueDate, nowTs)}` : `${fmtAgo(t.createdAt, nowTs)}创建`].filter(Boolean).join(' · ');
                    return (
                      <List.Item
                        key={t.id}
                        className="hp-todo-row"
                        actions={[
                          <Button
                            key="del"
                            type="text"
                            size="small"
                            danger
                            className="hp-todo-del"
                            title="删除任务"
                            aria-label={`删除任务：${t.title}`}
                            onClick={(e) => { e.stopPropagation(); onDeleteTasks([t.id], t.title); }}
                          >
                            删除
                          </Button>,
                        ]}
                      >
                        <div
                          className="hp-todo-item"
                          role="button"
                          tabIndex={0}
                          onClick={() => fillInput(
                            t.status === 'awaiting'
                              ? `帮我查看任务「${t.title}」的待确认内容并处理`
                              : `帮我推进任务「${t.title}」，先确认当前进展并完成下一步`,
                          )}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== ' ') return;
                            e.preventDefault();
                            fillInput(
                              t.status === 'awaiting'
                                ? `帮我查看任务「${t.title}」的待确认内容并处理`
                                : `帮我推进任务「${t.title}」，先确认当前进展并完成下一步`,
                            );
                          }}
                        >
                          <Checkbox
                            checked={false}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => { onToggleTask(t); bumpActivity(); }}
                            title="标记完成"
                          />
                          <span className="hp-todo-main">
                            <span className="hp-todo-title">{t.title}</span>
                            <span className="hp-todo-meta"><Tag className={`hp-tag ${tagCls}`}>{tag}</Tag><span>{meta}</span></span>
                          </span>
                        </div>
                      </List.Item>
                    );
                  }}
                />
                <div className="hp-panel-foot">
                  <span>已完成 {tasks.filter((t) => t.status === 'done').length} 项</span>
                  <Button type="link" size="small" className="hp-link" onClick={onGoTasks}>任务管理 →</Button>
                </div>
              </>
            ) : openLeft === 'projects' ? (
              <>
                <div className="hp-project-list hp-left-scroll">
                  {projectCards.length === 0 && <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无进行中的项目或任务" />}
                  {projectCards.map((p) => (
                    <div
                      key={p.id}
                      className="hp-project-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => fillInput(p.prompt)}
                      onKeyDown={(e) => { if (e.key === 'Enter') fillInput(p.prompt); }}
                    >
                      <div className="hp-pc-top">
                        <span className="hp-pc-title">{p.title}</span>
                        <span className="hp-pc-top-right">
                          <Tag className={`hp-tag ${p.tagClass}`}>{p.tag}</Tag>
                          <Button type="text" size="small"
                            className="hp-task-del"
                            title={p.taskIds.length > 1 ? `删除该项目下 ${p.taskIds.length} 个进行中任务` : '删除进行中任务'}
                            onClick={(e) => { e.stopPropagation(); onDeleteTasks(p.taskIds, p.title); }}
                          >
                            ×
                          </Button>
                        </span>
                      </div>
                      <div className="hp-pc-progress">
                        <span className="hp-pc-track"><i style={{ width: `${p.progress}%` }} /></span>
                        <span>{p.progress}%</span>
                      </div>
                      <div className="hp-pc-line"><span className="hp-dot" /><span><b>最近进展：</b>{p.latest}</span></div>
                      <div className="hp-pc-line next"><span className="hp-dot" /><span><b>下一步：</b>{p.next}</span></div>
                      <div className="hp-pc-foot">
                        <Button size="small"
                          className="hp-agent"
                          onClick={(e) => {
                            e.stopPropagation();
                            const agent = agents.find((a) => a.name === p.agentName);
                            if (agent) onOpenAgent(agent.id);
                          }}
                          title={p.agentName === '未指派' ? '未指派智能体' : `打开 ${p.agentName}`}
                        >
                          <span className="hp-agent-av" style={{ background: `${p.agentColor}22`, border: `1px solid ${p.agentColor}88`, color: p.agentColor }}>{p.agentInitial}</span>
                          {p.agentName}
                        </Button>
                        <span>{p.updated ? `${p.updated}更新` : ''}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="hp-panel-foot">
                  <span>共 {projectCards.length} 个进行中</span>
                  <Button type="link" size="small" className="hp-link" onClick={onGoTasks}>任务管理 →</Button>
                </div>
              </>
            ) : (
              <List
                className="hp-history-list hp-left-scroll"
                split={false}
                dataSource={history}
                locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有历史会话，聊一句或拆解一个任务就会保存在这里" /> }}
                renderItem={(s) => {
                  const isActive = activeSessionId === s.id;
                  const count = s.kind === 'chain'
                    ? (s.chain?.steps.length ?? 0)
                    : s.kind === 'chat'
                      ? (s.companion?.filter((m) => m.role === 'user').length ?? 0)
                      : 0;
                  const kindLabel = s.kind === 'chain' ? '任务链' : s.kind === 'workbench' ? '工作台' : '陪伴';
                  const metaLabel = s.kind === 'chain' ? `${count} 个任务` : s.kind === 'chat' ? `${count} 轮对话` : '配置记录';
                  return (
                    <List.Item
                      key={s.id}
                      className={`hp-history-item${isActive ? ' active' : ''}`}
                      actions={[
                        <Button
                          key="del"
                          type="text"
                          size="small"
                          className="hp-history-del"
                          title="删除记录"
                          onClick={(e) => { e.stopPropagation(); onDeleteSession(s.id); }}
                        >
                          ×
                        </Button>,
                      ]}
                    >
                      <Button type="text" className="hp-history-main" onClick={() => { onOpenSession(s.id); setOpenLeft(null); }}>
                        <Tag className={`hp-history-kind ${s.kind}`}>{kindLabel}</Tag>
                        <span className="hp-history-text">
                          <b>{s.title}</b>
                          <em>{fmtAgo(s.updatedAt, nowTs)} · {metaLabel}</em>
                        </span>
                      </Button>
                    </List.Item>
                  );
                }}
              />
            )}
          </div>
        </>
      )}

      <Button size="small"
        className={`hp-duty-pill ${dutyLevel}`}
        onClick={() => setDutyOpen(true)}
        title="查看 AI 值班详情"
      >
        <span className="hp-duty-light" />
        <span className="hp-duty-name">AI 值班</span>
        <span className="hp-duty-state">{dutyStateText}</span>
      </Button>

      <div className="hp-grid">
        {/* 主区域：问候 + AI 任务链/关怀 */}
        <section className="hp-col hp-center">
          <div className={`hp-hero${chain ? ' has-chain' : ''}`}>
            <Welcome
              variant="borderless"
              className="hp-x-welcome"
              title={(
                <>
                  <div className="hp-date">
                    <span>{dateText}</span>
                    {aiGreeting?.source === 'ai' && <span className="hp-ai-tag" title="结合当前时间、节日和任务概况由 AI 生成">✦ AI 问候</span>}
                    {heroFestival && (
                      <span className="hp-festival-tag">
                        {heroFestival.daysUntil <= 0 ? `今天${heroFestival.name}` : `距${heroFestival.name} ${heroFestival.daysUntil} 天`}
                        {heroFestival.restDays && heroFestival.restDays >= 2 ? ` · 预计连休 ${heroFestival.restDays} 天` : ''}
                      </span>
                    )}
                  </div>
                  <span className="hp-x-welcome-h1">{heroGreet}，<em>{name}</em></span>
                </>
              )}
              description={(
                <span className={`hp-hero-sub${heroSubDone ? '' : ' hp-typewriter'}`} title={heroSub}>
                  {typedHeroSub}
                  {!heroSubDone && <i className="hp-type-caret" aria-hidden="true" />}
                </span>
              )}
            />

            {action && (
              <HomeActionCard
                action={action}
                onExecute={onActionExecute}
                onSelectKb={onActionSelectKb}
                onCancel={onActionCancel}
                onDismiss={onActionDismiss}
              />
            )}

            {!chain && companion.length === 0 && !action && !careVisible && careBubbles.length > 0 && (
              <div className="hp-x-prompts-wrap">
                <Prompts
                  className="hp-x-prompts"
                  title={<span className="hp-tip-label">试试</span>}
                  wrap
                  fadeIn
                  items={careBubbles.slice(0, 3).map((b, i) => ({ key: `tip-${i}`, label: b.label }))}
                  onItemClick={({ data }) => {
                    if (busy) return;
                    const idx = Number(String(data.key).split('-')[1]);
                    const hit = careBubbles[idx];
                    if (hit) sendBubble(hit.prompt);
                  }}
                />
              </div>
            )}

            {companion.length > 0 && (
              <div className="hp-companion-card">
                <div className="hp-companion-head">
                  <div>
                    <Tag className="hp-companion-tag">陪伴对话</Tag>
                    <b>和 S-BOT 聊聊</b>
                  </div>
                  <Button type="text" size="small" className="hp-chain-close" onClick={onDismissCompanion} title="收起对话">×</Button>
                </div>
                <div className="hp-companion-thread hp-x-bubbles">
                  {companion.map((m) => (
                    <Bubble
                      key={m.id}
                      className={`hp-x-bubble ${m.role}`}
                      placement={m.role === 'user' ? 'end' : 'start'}
                      variant="filled"
                      shape="corner"
                      avatar={m.role === 'bot' ? <span className="hp-companion-av">S</span> : undefined}
                      content={m.role === 'bot' ? <Markdown text={m.text} /> : (
                        <span className="hp-x-bubble-user-content">
                          <span>{m.text}</span>
                          {m.files && m.files.length > 0 && (
                            <FileCard.List
                              className="hp-x-bubble-files"
                              size="small"
                              overflow="wrap"
                              items={m.files.map((n, i) => ({ key: `${n}-${i}`, name: n }))}
                            />
                          )}
                        </span>
                      )}
                    />
                  ))}
                </div>
                {companionBubbles.length > 0 && (
                  <Prompts
                    className="hp-x-prompts hp-x-companion-prompts"
                    wrap
                    fadeIn
                    items={companionBubbles.map((b, i) => ({ key: `comp-${i}`, label: b.label }))}
                    onItemClick={({ data }) => {
                      if (busy) return;
                      const idx = Number(String(data.key).split('-')[1]);
                      const hit = companionBubbles[idx];
                      if (hit) sendBubble(hit.prompt);
                    }}
                  />
                )}
                <div className="hp-companion-foot">想继续聊就直接在底部输入框说；需要我做事时会自动拆成任务链。</div>
              </div>
            )}

            {chain && (
              <div className="hp-chain-card">
                <div className="hp-chain-head">
                  <div className="hp-chain-title-wrap">
                    <Tag className="hp-chain-tag">任务链</Tag>
                    <b>{chain.title}</b>
                    {chain.status === 'planning' ? (
                      <span className="hp-chain-state planning">AI 规划中…</span>
                    ) : chainConfirming ? (
                      <span className="hp-chain-state planning">待确认 · {chain.steps.length} 步</span>
                    ) : chainActive ? (
                      <span className="hp-chain-state planning">顺序执行中 · {doneSteps}/{chain.steps.length}</span>
                    ) : chainStopped ? (
                      <span className="hp-chain-state planning">已暂停 · {doneSteps}/{chain.steps.length}</span>
                    ) : chainHasUnassigned ? (
                      <span className="hp-chain-state planning">待指派 · {doneSteps}/{chain.steps.length}</span>
                    ) : chainResumable ? (
                      <span className="hp-chain-state planning">待继续 · {doneSteps}/{chain.steps.length}</span>
                    ) : chainAllSettled ? (
                      <span className="hp-chain-state running">已完成 · {doneSteps}/{chain.steps.length}</span>
                    ) : chain.stayTracking ? (
                      <span className="hp-chain-state tracking">首页跟踪中 · {doneSteps}/{chain.steps.length}</span>
                    ) : (
                      <span className="hp-chain-state running">执行中 · {doneSteps}/{chain.steps.length}</span>
                    )}
                  </div>
                  {chain.status !== 'planning' && (
                    <Button type="text" size="small" className="hp-chain-close" onClick={onDismissChain} title="收起任务链">×</Button>
                  )}
                </div>

                {chain.status === 'planning' ? (
                  <>
                    <p className="hp-chain-summary">正在用 AI 拆解「{compact(chain.prompt, 46)}」…</p>
                    <div className="hp-chain-planning">
                      <LogoLoading inline size="xs" text="正在生成可执行步骤，并按角色匹配智能体" />
                    </div>
                  </>
                ) : (
                  <>
                    <p className="hp-chain-summary">
                      {chain.summary || `已拆分为 ${chain.steps.length} 个任务并指派智能体`}
                      {chain.sequential ? ' · 按步骤顺序执行，前一步的结果会自动传给下一步' : ''}
                    </p>
                    <div className="hp-chain-steps">
                      {chain.steps.map((s) => {
                        const task = tasks.find((t) => t.id === s.taskId);
                        const state = chainStepState(s, task);
                        const agent = s.agentId ? agentById.get(s.agentId) : null;
                        const stepRunning = s.dispatchState === 'dispatching' || s.dispatchState === 'dispatched' || s.dispatchState === 'paused';
                        const canAssign = !!onAssignChainAgent && s.dispatchState !== 'done' && s.dispatchState !== 'handoff' && !stepRunning;
                        return (
                          <div key={s.taskId} className={`hp-chain-step ${state.key}`}>
                            <div className="hp-chain-step-no">{state.no}</div>
                            <div className="hp-chain-step-main">
                              <div className="hp-chain-step-top">
                                <b>{s.title}</b>
                                <Tag className={`hp-tag ${state.cls}`}>{state.label}</Tag>
                              </div>
                              <p>{compact(s.description, 96)}</p>
                              {!s.agentId && (
                                <p className="hp-chain-step-hint">没有匹配到合适的智能体，可选择已有智能体，或直接新建一个并自动指派。</p>
                              )}
                              {s.error && (
                                <p className="hp-chain-step-error">{compact(s.error, 120)}</p>
                              )}
                              {s.result && (
                                <p className="hp-chain-step-result" title={s.result}>
                                  输出：{compact(s.result.replace(/\s+/g, ' '), 96)}
                                </p>
                              )}
                              {s.dispatchState === 'handoff' && s.pendingHandoff && (
                                <div className="hp-chain-step-handoff">
                                  <div className="hp-handoff-title">
                                    {s.pendingHandoff.targetId
                                      ? <>建议转交给 <b>{String(s.pendingHandoff.targetName || '智能体')}</b>{s.pendingHandoff.targetRole ? ` · ${String(s.pendingHandoff.targetRole)}` : ''}</>
                                      : <>未匹配到转派目标 <b>{String(s.pendingHandoff.requestedTarget || '智能体')}</b>，请选择已有智能体</>}
                                  </div>
                                  {s.pendingHandoff.reason && (
                                    <div className="hp-handoff-reason">原因：{String(s.pendingHandoff.reason)}</div>
                                  )}
                                  {s.pendingHandoff.summary && (
                                    <div className="hp-handoff-summary" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto' }}>
                                      {String(s.pendingHandoff.summary)}
                                    </div>
                                  )}
                                  <div className="hp-handoff-actions">
                                    {s.pendingHandoff.targetId && onAcceptChainHandoff && (
                                      <Button type="primary" className="hp-care-btn"
                                        onClick={() => void onAcceptChainHandoff(s.taskId, s.pendingHandoff!.targetId!)}
                                      >
                                        同意，转交并继续执行
                                      </Button>
                                    )}
                                    {(s.pendingHandoff.suggestedAgents ?? []).slice(0, 3).map((ag) => (
                                      <Button type="primary"
                                        key={ag.id} className="hp-care-btn"
                                        onClick={() => void onAcceptChainHandoff?.(s.taskId, ag.id)}
                                      >
                                        转交给「{ag.name}」
                                      </Button>
                                    ))}
                                    <Button
                                      className="hp-care-btn"
                                      onClick={() => openAgentPickerForStep(s.taskId, 'pick')}
                                    >
                                      选择其他智能体
                                    </Button>
                                    {onDismissChainHandoff && (
                                      <Button type="text" className="hp-care-btn"
                                        onClick={() => onDismissChainHandoff(s.taskId)}
                                      >
                                        暂不转派
                                      </Button>
                                    )}
                                  </div>
                                </div>
                              )}
                              {s.dispatchState === 'waiting_user' && s.pendingUserWait && (
                                <div className="hp-chain-step-handoff">
                                  <div className="hp-handoff-title">智能体正在等待你确认 / 补充信息</div>
                                  {s.pendingUserWait.reason && (
                                    <div className="hp-handoff-reason">原因：{String(s.pendingUserWait.reason)}</div>
                                  )}
                                  {s.pendingUserWait.question && (
                                    <div className="hp-handoff-summary" style={{ whiteSpace: 'pre-wrap', maxHeight: 180, overflow: 'auto' }}>
                                      {String(s.pendingUserWait.question)}
                                    </div>
                                  )}
                                  {s.pendingUserWait.text && (
                                    <details>
                                      <summary className="hp-handoff-reason" style={{ cursor: 'pointer' }}>查看智能体完整回复</summary>
                                      <div className="hp-handoff-summary" style={{ whiteSpace: 'pre-wrap', maxHeight: 220, overflow: 'auto', marginTop: 4 }}>
                                        {String(s.pendingUserWait.text)}
                                      </div>
                                    </details>
                                  )}
                                  <div className="hp-handoff-actions">
                                    {s.convId && (
                                      <Button type="primary" className="hp-care-btn"
                                        onClick={() => onOpenConversation(s.convId!)}
                                      >
                                        去会话回复
                                      </Button>
                                    )}
                                    <Button
                                      className="hp-care-btn"
                                      onClick={() => void onContinueChainWait?.(s.taskId)}
                                    >
                                      已回复，继续下一步
                                    </Button>
                                  </div>
                                </div>
                              )}
                              <div className="hp-chain-step-foot">
                                <span className="hp-agent">
                                  {agent ? (
                                    <span className={`hp-agent-av${agent.avatar ? ' has-img' : ''}`} style={{ background: `${agent.color}22`, border: `1px solid ${agent.color}88`, color: agent.color }}>
                                      {agent.avatar ? <img className="av-img" src={agent.avatar} alt="" draggable={false} /> : agent.initial}
                                    </span>
                                  ) : (
                                    <span className="hp-agent-av unassigned">?</span>
                                  )}
                                  {s.agentName}
                                </span>
                                <div className="hp-chain-step-tools">
                                  {canAssign && (
                                    !s.agentId ? (
                                      <>
                                        <Button type="primary" className="hp-chain-step-btn" onClick={() => openAgentPickerForStep(s.taskId, 'pick')}>
                                          选择智能体
                                        </Button>
                                        <Button className="hp-chain-step-btn" onClick={() => openAgentPickerForStep(s.taskId, 'create')}>
                                          新建智能体
                                        </Button>
                                      </>
                                    ) : (
                                      <Button className="hp-chain-step-btn" onClick={() => openAgentPickerForStep(s.taskId, 'pick')}>
                                        更换智能体
                                      </Button>
                                    )
                                  )}
                                  {s.convId && (
                                    <Button size="small" className="hp-chain-view" onClick={() => onOpenConversation(s.convId!)}>
                                      查看会话 →
                                    </Button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {(chain.status === 'running' || chainConfirming) && (
                      <div className="hp-chain-foot">
                        <span>
                          {chainConfirming
                            ? chainHasUnassigned
                              ? `还有 ${chain.steps.filter((s) => !s.agentId || s.dispatchState === 'unassigned').length} 个步骤未指派智能体，请先选择或新建智能体，再确认执行。`
                              : '任务链已生成，尚未执行。请检查拆解步骤和智能体分配，确认无需调整后点击「确认执行」。'
                            : chainHasUnassigned && chainStopped
                              ? '部分步骤未指派智能体，且前序步骤失败 / 未执行；请先为步骤选择或新建智能体，再重试未完成步骤。'
                              : chainHasHandoff
                                ? '有步骤需要转派确认：请在上方步骤卡片中同意转交、选择其他智能体，或暂不转派；确认前后续步骤不会继续执行。'
                                : chainHasWaitingUser
                                  ? '有步骤正在等待你确认或补充信息：请在步骤卡片中查看问题，去会话回复后点击「已回复，继续下一步」；确认前后续步骤不会继续执行。'
                                  : chainHasUnassigned
                                    ? `${chain.steps.filter((s) => !s.agentId || s.dispatchState === 'unassigned').length} 个步骤未指派智能体：任务链已暂停在未指派步骤，点击该步骤下方「选择智能体」或「新建智能体」，指派后会自动按顺序继续执行。`
                                    : chain.steps.some((s) => s.dispatchState === 'blocked')
                                      ? `前序步骤等待处理，后续 ${chain.steps.filter((s) => s.dispatchState === 'blocked').length} 个步骤已暂停；处理完前序步骤后会自动继续。`
                                      : chain.steps.some((s) => s.dispatchState === 'failed')
                                        ? '有步骤执行失败，后续步骤已暂停；可重试未完成步骤。'
                                        : chainAllSettled && !chainStopped
                                          ? `任务链已按顺序执行完成：${doneSteps}/${chain.steps.length} 个步骤已完成`
                                          : chainResumable
                                            ? '还有步骤待执行，可点击「继续执行」按顺序跑完未完成步骤。'
                                            : chain.stayTracking
                                              ? `正在首页跟踪 ${chain.steps.length} 个任务（按步骤顺序执行，已派给 ${dispatchedAgents} 个智能体），状态会自动更新`
                                              : `已指派给 ${dispatchedAgents} 个智能体按顺序执行`}
                        </span>
                        <div className="hp-chain-actions">
                          {chainConfirming && onConfirmChain && (
                            <Button type="primary" className="hp-care-btn"
                              disabled={chainHasUnassigned}
                              onClick={onConfirmChain}
                            >
                              确认执行
                            </Button>
                          )}
                          {!chainConfirming && chainResumable && onResumeChain && (
                            <Button type="primary" className="hp-care-btn" onClick={onResumeChain}>
                              {chain.steps.some((s) => s.dispatchState === 'failed') ? '重试未完成步骤' : '继续执行'}
                            </Button>
                          )}
                          {!chainConfirming && chainHasUnassigned && (
                            <Button className="hp-care-btn" onClick={onGoAgents}>去智能体库</Button>
                          )}
                          {!chainConfirming && primaryConvId && (
                            <Button type="primary" className="hp-care-btn" onClick={() => onEnterChainTracking(primaryConvId)}>
                              进入智能体跟踪
                            </Button>
                          )}
                          {!chainConfirming && primaryConvId && !chain.stayTracking && (
                            <Button type="text" className="hp-care-btn" onClick={onStayHomeTracking}>
                              留在首页跟踪
                            </Button>
                          )}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {agentContainers.length > 0 && (
              <div className="hp-agent-parallel">
                <div className="hp-agent-parallel-head">
                  <span className="hp-parallel-title">按步骤顺序</span>
                  <span className="hp-parallel-sub">{agentContainers.length} 个智能体会话 · 自上而下按任务链步骤顺序排列，点击名称进入会话，或直接在这里回复</span>
                </div>
                <div className="hp-agent-grid">
                  {agentContainers.map((c) => {
                    const agent = c.agentId ? agentById.get(c.agentId) : null;
                    const stream = agentStreams[c.convId] ?? null;
                    const activeTool = stream ? ([...stream.tools].reverse().find((t) => t.status === 'running') ?? null) : null;
                    const live = runningIds.includes(c.convId) || !!agentSending[c.convId] || !!stream;
                    const msgs = (agentThreads[c.convId] ?? [])
                      .filter((m) => {
                        if (m.authorType === 'system' || m.createdAt < chainStartedAt - 1000) return false;
                        const hasHandoff = Array.isArray(m.parts) && (m.parts as Array<Record<string, any>>).some((p) => p && (
                          p.type === 'handoff' || p.type === 'handoff-new' || p.type === 'handoff-received'
                        ));
                        return hasHandoff || String(m.text ?? '').trim().length > 0;
                      })
                      .slice(-16);
                    const draft = agentDrafts[c.convId] ?? '';
                    const sending = !!agentSending[c.convId];
                    const displayName = agent?.name ?? c.agentName;
                    const color = agent?.color ?? '#7b8ba6';
                    return (
                      <article key={c.convId} className={`hp-agent-box${live ? ' live' : ''}`}>
                        <div
                          className="hp-agent-box-head"
                          role="button"
                          tabIndex={0}
                          title="点击打开会话窗口"
                          onClick={() => onOpenConversation(c.convId)}
                          onKeyDown={(e) => { if (e.key === 'Enter') onOpenConversation(c.convId); }}
                        >
                          <span className={`hp-agent-av${agent?.avatar ? ' has-img' : ''}`} style={{ background: `${color}22`, border: `1px solid ${color}88`, color }}>
                            {agent?.avatar ? <img className="av-img" src={agent.avatar} alt="" draggable={false} /> : (agent?.initial ?? displayName.slice(0, 1))}
                          </span>
                          <span className="hp-agent-box-name">
                            <b>{displayName}</b>
                            <em>{c.steps.map((s) => `${s.index}. ${s.title}`).join(' · ')}</em>
                          </span>
                          <span className={`hp-agent-box-state${live ? ' live' : ''}`}>
                            {live ? (activeTool ? '执行中' : '思考中') : msgs.length > 0 ? '已回复' : '等待回复'}
                          </span>
                          <span className="hp-agent-box-open">打开 ↗</span>
                        </div>
                        <div className="hp-agent-thread" ref={(el) => { agentThreadRefs.current[c.convId] = el; }}>
                          {msgs.length === 0 && !live && (
                            <div className="hp-agent-empty">已派发任务，等待智能体回复…</div>
                          )}
                          {msgs.map((m) => {
                            const isUser = m.authorType === 'user';
                            const msgParts = Array.isArray(m.parts) ? (m.parts as Array<Record<string, any>>) : [];
                            return (
                              <div key={m.id} className={`hp-agent-msg ${isUser ? 'user' : 'bot'}`}>
                                <span className="hp-agent-msg-who">{isUser ? '你' : (m.authorName || agent?.name || c.agentName)}</span>
                                {String(m.text ?? '').trim() && (
                                  <div className={`hp-agent-msg-text${isUser ? '' : ' md-preview'}`}>
                                    {isUser ? m.text : <Markdown text={m.text} />}
                                  </div>
                                )}
                                {msgParts.map((p, pi) => {
                                  if (!p) return null;
                                  if (p.type === 'handoff-received') {
                                    return (
                                      <div key={`${m.id}:${pi}`} className="hp-handoff-received">
                                        来自 {String(p.fromName || '智能体')} 的转交{p.reason ? ` · ${String(p.reason)}` : ''}
                                      </div>
                                    );
                                  }
                                  if (p.type !== 'handoff' && p.type !== 'handoff-new') return null;
                                  const key = `${m.id}:${pi}`;
                                  if (handoffDone.has(key)) {
                                    return (
                                      <div key={key} className="hp-handoff-done">
                                        {p.type === 'handoff' ? `已转交给「${String(p.targetName ?? '')}」` : '已处理转交建议'}
                                      </div>
                                    );
                                  }
                                  const busy = handoffBusy === key;
                                  const candidates = Array.isArray(p.candidates) ? p.candidates as Array<Record<string, any>> : [];
                                  const suggested = Array.isArray(p.suggestedAgents) ? p.suggestedAgents as Array<Record<string, any>> : [];
                                  return (
                                    <div key={key} className="hp-handoff-card">
                                      <div className="hp-handoff-title">
                                        {p.type === 'handoff'
                                          ? <>建议转交给 <b>{String(p.targetName ?? '智能体')}</b>{p.targetRole ? ` · ${String(p.targetRole)}` : ''}</>
                                          : p.requestedTarget
                                            ? <>未匹配到「<b>{String(p.requestedTarget)}</b>」，请选择已有智能体或新建</>
                                            : '没有合适的智能体，建议新建'}
                                      </div>
                                      {p.reason && <div className="hp-handoff-reason">原因：{String(p.reason)}</div>}
                                      {p.summary && (
                                        <div className="hp-handoff-summary" style={{ whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>
                                          {String(p.summary)}
                                        </div>
                                      )}
                                      <div className="hp-handoff-actions">
                                        {p.type === 'handoff' ? (
                                          <Button type="primary" className="hp-care-btn"
                                            disabled={busy}
                                            onClick={() => onAcceptHandoff(m, p, undefined, key)}
                                          >
                                            {busy ? '转交中…' : '同意，转交 TA'}
                                          </Button>
                                        ) : (
                                          <>
                                            {suggested.map((ag) => (
                                              <Button type="primary"
                                                key={String(ag.id)} className="hp-care-btn"
                                                disabled={busy}
                                                onClick={() => onAcceptHandoff(m, p, ag, key)}
                                              >
                                                {busy ? '处理中…' : `转交给「${String(ag.name ?? '')}」`}
                                              </Button>
                                            ))}
                                            {candidates.map((cand, ci) => (
                                              <Button type="primary"
                                                key={ci} className="hp-care-btn"
                                                disabled={busy}
                                                onClick={() => onAcceptHandoff(m, p, cand, key)}
                                              >
                                                {busy ? '处理中…' : `创建并转交「${String(cand.name ?? '')}」`}
                                              </Button>
                                            ))}
                                            {suggested.length === 0 && candidates.length === 0 && (
                                              <span className="hp-handoff-empty">没有可用候选，先到智能体页新建再试</span>
                                            )}
                                          </>
                                        )}
                                        <Button type="text" className="hp-care-btn"
                                          disabled={busy}
                                          onClick={() => onDismissHandoff(key)}
                                        >
                                          不用了
                                        </Button>
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            );
                          })}
                          {live && (
                            <div className="hp-agent-live" aria-live="polite">
                              <div className="hp-agent-live-head">
                                <LogoLoading inline size="xs" />
                                <b>思考过程</b>
                                <span className="hp-agent-live-status">
                                  {activeTool
                                    ? `正在${homeToolLabel(activeTool.name, activeTool.detail)}`
                                    : stream?.text
                                      ? '正在组织回复…'
                                      : '正在思考…'}
                                </span>
                              </div>
                              {stream && stream.tools.length > 0 && (
                                <div className="hp-agent-live-tools">
                                  {stream.tools.slice(-8).map((t) => (
                                    <div key={t.toolId} className={`hp-agent-live-tool ${t.status}`}>
                                      <span className="dot" />
                                      <span className="name" title={homeToolLabel(t.name, t.detail)}>
                                        {homeToolLabel(t.name, t.detail)}
                                      </span>
                                      <em>{t.status === 'running' ? '进行中' : t.status === 'failed' ? '失败' : '完成'}</em>
                                    </div>
                                  ))}
                                </div>
                              )}
                              {stream?.text ? (
                                <div className="hp-agent-live-text">
                                  <StreamingMarkdown text={truncateLiveText(stream.text)} hasNextChunk={live} />
                                  <span className="hp-agent-live-cursor" />
                                </div>
                              ) : (
                                <div className="hp-agent-live-wait">
                                  {stream?.tools.length ? '正在等待下一步输出…' : '正在理解任务并思考下一步…'}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                        <div className="hp-agent-compose">
                          <Input
                            className="hp-agent-input"
                            value={draft}
                            disabled={sending}
                            placeholder={sending ? `${displayName} 正在回复…` : `直接给 ${displayName} 发消息…`}
                            onChange={(e) => setAgentDrafts((prev) => ({ ...prev, [c.convId]: e.target.value }))}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                void sendAgentReply(c.convId);
                              }
                            }}
                          />
                          <Button type="text" size="small"
                            className="hp-agent-send"
                            disabled={sending || !draft.trim()}
                            onClick={() => void sendAgentReply(c.convId)}
                            title="发送给该智能体"
                          >
                            {sending ? '…' : '↑'}
                          </Button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              </div>
            )}

            {!chain && companion.length === 0 && !action && careVisible && carePlan && (
              <div className="hp-care-slot">
                <div className="hp-care-card">
                  <div className="hp-care-top">
                    <div className="hp-care-avatar" aria-hidden="true">
                      <span>S</span>
                      <i />
                    </div>
                    <div className="hp-care-head">
                      <b>S-BOT 陪伴关怀</b>
                      <span className="hp-care-tag">{carePlan.tag}</span>
                    </div>
                    <Button
                      type="text"
                      size="small"
                      className="hp-care-later"
                      disabled={busy}
                      onClick={dismissCare}
                      title="稍后提醒"
                    >
                      稍后提醒
                    </Button>
                  </div>
                  <div className="hp-care-body">
                    <p>{carePlan.text}</p>
                    <div className="hp-care-actions">
                      <Button
                        type="primary"
                        className="hp-care-cta"
                        disabled={busy}
                        onClick={() => {
                          if (busy) return;
                          if (carePlan.primaryMode === 'send') {
                            if (carePlan.primaryPrompt) void submitText(carePlan.primaryPrompt);
                          } else if (carePlan.primaryMode === 'fill') {
                            if (carePlan.primaryPrompt) fillInput(carePlan.primaryPrompt);
                          } else {
                            dismissCare();
                          }
                        }}
                      >
                        <span>{carePlan.primaryLabel}</span>
                      </Button>
                      {carePlan.secondaryLabel && carePlan.secondaryPrompt && (
                        <Button
                          className="hp-care-secondary"
                          disabled={busy}
                          onClick={() => {
                            if (busy) return;
                            if (carePlan.secondaryPrompt) fillInput(carePlan.secondaryPrompt);
                          }}
                        >
                          {carePlan.secondaryLabel}
                        </Button>
                      )}
                    </div>
                    {careBubbles.length > 0 && (
                      <div className="hp-care-quick">
                        <span className="hp-care-quick-label">
                          <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path d="M12 2.8 14 9l6.2 2-6.2 2-2 6.2-2-6.2L3.8 11 10 9l2-6.2Z" />
                          </svg>
                          快捷问问
                        </span>
                        <div className="hp-care-quick-list">
                          {careBubbles.slice(0, 4).map((b, i) => (
                            <Button
                              key={`care-${i}`}
                              size="small"
                              className="hp-care-chip"
                              disabled={busy}
                              onClick={() => {
                                if (busy) return;
                                sendBubble(b.prompt);
                              }}
                            >
                              {b.label}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* 底部通栏输入框：复用消息页的 Ant Design X Sender 样式，首页不展示工具栏图标和 @ */}
      <div className="hp-composer-dock">
        <footer className="composer-wrap hp-chat-composer">
          <div data-tour="home-composer" className="hp-x-sender-wrap">
            <Sender
              ref={senderRef}
              className="chat-x-sender"
              value={prompt}
              loading={busy}
              suffix={false}
              onChange={(value) => { setPrompt(value); bumpActivity(); }}
              onSubmit={(message) => {
                const value = String(message ?? '').trim();
                if (!value || busy) return;
                setPrompt('');
                void submitText(value);
              }}
              onPasteFile={(files) => { void handleHomeFiles(files); }}
              onFocus={() => { setComposerFocused(true); bumpActivity(); }}
              onBlur={() => { if (!prompt.trim()) setComposerFocused(false); }}
              onKeyDown={(e) => {
                const ke = e as unknown as React.KeyboardEvent;
                const native = ke.nativeEvent as KeyboardEvent;
                // Sender 的自定义 footer 替换了内置发送按钮，内置 submitDisabled 不会随输入更新，这里显式处理 Enter 发送
                if (ke.key === 'Enter' && !ke.shiftKey && !native?.isComposing && native?.keyCode !== 229) {
                  ke.preventDefault();
                  if (!busy) void submitText();
                  return false;
                }
                onComposerKeyDown(ke);
              }}
              placeholder={busy ? 'AI 正在思考…' : '一句话告诉 S-BOT 要做什么…'}
              autoSize={{ minRows: 1, maxRows: 5 }}
              footer={(
                <div className="chat-x-sender-foot">
                  {homeFiles.length > 0 && (
                    <Popover
                      trigger="click"
                      placement="topLeft"
                      open={homeFilesOpen}
                      onOpenChange={setHomeFilesOpen}
                      content={(
                        <div className="chat-x-files-pop">
                          <div className="chat-x-files-pop-head">
                            <span>已添加文件</span>
                            <em>{homeFiles.length} 个</em>
                          </div>
                          <div className="chat-x-files-list">
                            {homeFiles.map((f, i) => (
                              <div className="chat-x-file-row" key={`home-file-${i}`}>
                                <FileCard
                                  name={f.name}
                                  icon={f.type === 'image' ? 'image' : undefined}
                                  byte={f.size}
                                  size="small"
                                />
                                <button
                                  type="button"
                                  className="chat-x-file-del"
                                  title="删除该文件"
                                  onClick={() => removeHomeFile(i)}
                                >
                                  删除
                                </button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    >
                      <button
                        type="button"
                        className="chat-x-file-trigger"
                        title={homeFiles.map((f) => f.name).join('\n')}
                        aria-label={`查看已添加文件（${homeFiles.length} 个）`}
                      >
                        <PaperClipOutlined />
                        <span className="chat-x-file-name">{homeFiles[0]?.name ?? ''}</span>
                        {homeFiles.length > 1 && <span className="chat-x-file-more">+{homeFiles.length - 1}</span>}
                      </button>
                    </Popover>
                  )}
                  {homeFilesBusy && <span className="chat-x-file-busy">附件上传中…</span>}
                  <div className="chat-x-foot-spacer" />
                  <Button
                    type="primary"
                    shape="circle"
                    className="chat-x-send-btn"
                    icon={<ArrowUpOutlined />}
                    onClick={() => void submitText()}
                    disabled={busy || homeFilesBusy || (!prompt.trim() && homeFiles.length === 0)}
                    title="发送（Enter）"
                  />
                </div>
              )}
            />
          </div>
          <div className="hints">
            <span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行 · 支持拖拽 / 粘贴文件</span>
            <span>{busy ? 'AI 正在拆解任务链并指派智能体…' : homeFilesBusy ? '附件上传中…' : typing ? '输入中…' : homeFiles.length > 0 ? `已添加 ${homeFiles.length}/5 个附件` : null}</span>
          </div>
        </footer>
      </div>

      {/* 任务链派发完成：由用户选择进入智能体跟踪还是留在首页跟踪 */}
      {chain?.choiceOpen && (
        <Modal
          open
          title="任务链已开始按顺序执行"
          width={620}
          onCancel={onStayHomeTracking}
          footer={[
            <Button key="stay" onClick={onStayHomeTracking}>继续留在首页跟踪</Button>,
            <Button key="enter" type="primary" disabled={!primaryConvId} onClick={() => onEnterChainTracking(primaryConvId)}>
              进入智能体跟踪
            </Button>,
          ]}
        >
          <Typography.Paragraph type="secondary" className="hp-modal-desc">
            「{chain.title}」已拆分为 {chain.steps.length} 个任务，会按步骤依次执行并把上一步结果自动传给下一步。接下来要进入智能体会话跟踪，还是留在首页跟踪进展？
          </Typography.Paragraph>
          <div className="hp-chain-choice-body">
            {chain.steps.map((s) => (
              <div key={s.taskId} className="hp-chain-choice-row">
                <span className="hp-chain-choice-no">{s.index}</span>
                <div>
                  <b>{s.title}</b>
                  <span>{s.agentName} · {chainStepStatusText(s)}</span>
                </div>
                {s.convId && (
                  <Button type="link" size="small" className="hp-link" onClick={() => onEnterChainTracking(s.convId)}>进入会话</Button>
                )}
              </div>
            ))}
          </div>
        </Modal>
      )}

      {/* 任务链步骤：手动选择 / 更换 / 新建智能体 */}
      {pickerStep && (
        <Modal
          open
          width={620}
          footer={null}
          maskClosable={!pickerBusy}
          onCancel={() => { if (!pickerBusy) setPickerTaskId(null); }}
          title={pickerMode === 'create' ? '新建智能体并指派' : pickerStep.agentId ? '更换智能体' : '为步骤指派智能体'}
        >
          <Typography.Paragraph type="secondary" className="hp-modal-desc">
            步骤 {pickerStep.index}「{pickerStep.title}」
            {pickerMode === 'create'
              ? '：填写信息后创建专属智能体，会自动指派给该步骤并继续执行任务链。'
              : '：选择已有智能体，或直接为这个步骤新建一个；指派后会自动继续执行未完成步骤。'}
          </Typography.Paragraph>
          {pickerMode === 'pick' ? (
            <div className="hp-agent-pick-body">
              <Input
                autoFocus
                allowClear
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
                placeholder="搜索智能体名称 / 职位 / 擅长"
              />
              <div className="hp-agent-pick-list">
                {pickerAgents.length === 0 && (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={agents.length === 0 ? '还没有任何智能体，点击下方「新建智能体」直接创建一个。' : '没有匹配的智能体，可以换个关键词或直接新建一个。'}
                  />
                )}
                {pickerAgents.map((a) => {
                  const detail = [a.description, ...(a.skills ?? [])].filter(Boolean).join(' · ');
                  const isCurrent = a.id === pickerStep.agentId;
                  return (
                    <Button
                      key={a.id}
                      className={`hp-agent-pick-row${isCurrent ? ' current' : ''}`}
                      disabled={pickerBusy}
                      onClick={() => void pickExistingAgent(a.id)}
                    >
                      <span className={`hp-agent-av${a.avatar ? ' has-img' : ''}`} style={{ background: `${a.color}22`, border: `1px solid ${a.color}88`, color: a.color }}>
                        {a.avatar ? <img className="av-img" src={a.avatar} alt="" draggable={false} /> : a.initial}
                      </span>
                      <span className="hp-agent-pick-info">
                        <b>{a.name}<em>{a.role}</em></b>
                        <span>{compact(detail || '暂无简介', 90)}</span>
                      </span>
                      <span className="hp-agent-pick-choose">{isCurrent ? '当前' : pickerBusy ? '…' : '指派'}</span>
                    </Button>
                  );
                })}
              </div>
              {pickerError && <div className="hp-agent-form-err">{pickerError}</div>}
              <div className="hp-agent-pick-foot">
                <Button type="primary" icon={undefined}
                  disabled={pickerBusy}
                  onClick={() => { setPickerError(''); setPickerMode('create'); }}
                >
                  + 新建智能体
                </Button>
                <Button disabled={pickerBusy} onClick={() => setPickerTaskId(null)}>取消</Button>
              </div>
            </div>
          ) : (
            <form
              className="hp-agent-create-form"
              onSubmit={(e) => { e.preventDefault(); void createAgentForStep(); }}
            >
              <div className="hp-agent-create-body">
                <label className="field">
                  <span>名字 *</span>
                  <Input
                    autoFocus
                    value={newAgent.name}
                    onChange={(e) => setNewAgent({ ...newAgent, name: e.target.value })}
                    placeholder="比如 趋势分析师"
                  />
                </label>
                <label className="field">
                  <span>职位 / 职责 *</span>
                  <Input
                    value={newAgent.role}
                    onChange={(e) => setNewAgent({ ...newAgent, role: e.target.value })}
                    placeholder="比如 数据分析"
                  />
                </label>
                <label className="field">
                  <span>擅长（逗号分隔，可选）</span>
                  <Input
                    value={newAgent.skills}
                    onChange={(e) => setNewAgent({ ...newAgent, skills: e.target.value })}
                    placeholder="数据清洗，趋势分析，可视化"
                  />
                </label>
                <label className="field">
                  <span>一句话简介</span>
                  <Input
                    value={newAgent.description}
                    onChange={(e) => setNewAgent({ ...newAgent, description: e.target.value })}
                    placeholder="它会怎么参与讨论和完成任务"
                  />
                </label>
                <label className="field">
                  <span>人设 / system prompt（可选）</span>
                  <Input.TextArea
                    rows={4}
                    value={newAgent.systemPrompt}
                    onChange={(e) => setNewAgent({ ...newAgent, systemPrompt: e.target.value })}
                    placeholder="留空会按名字、职责和简介自动生成"
                  />
                </label>
                {pickerError && <div className="hp-agent-form-err">{pickerError}</div>}
              </div>
              <div className="hp-agent-pick-foot">
                <Button disabled={pickerBusy} onClick={() => { setPickerError(''); setPickerMode('pick'); }}>
                  ← 返回选择已有智能体
                </Button>
                <div className="hp-agent-pick-foot-right">
                  <Button disabled={pickerBusy} onClick={() => setPickerTaskId(null)}>取消</Button>
                  <Button
                    type="primary"
                    htmlType="submit"
                    disabled={pickerBusy || !newAgent.name.trim() || !newAgent.role.trim()}
                  >
                    {pickerBusy ? '创建中…' : '创建并指派'}
                  </Button>
                </div>
              </div>
            </form>
          )}
        </Modal>
      )}

      {/* AI 值班详情弹窗 */}
      {dutyOpen && (
        <Modal
          open
          width={680}
          onCancel={() => setDutyOpen(false)}
          title={(
            <span className="hp-duty-modal-title">
              AI 值班详情 <Tag className={`hp-duty-badge ${dutyLevel}`}>{dutyStateText}</Tag>
            </span>
          )}
          footer={[
            <Button key="messages" onClick={() => { setDutyOpen(false); onGoMessages(); }}>打开消息中心</Button>,
            <Button key="close" type="primary" onClick={() => setDutyOpen(false)}>关闭</Button>,
          ]}
        >
          <Typography.Paragraph type="secondary" className="hp-modal-desc">
            实时查看任务执行状态和监控异常；任务执行异常会直接展示在对应会话的对话框区域。
          </Typography.Paragraph>
          <div className="hp-duty-body">
            <div className="hp-duty-section">
              <Typography.Title level={5}>
                当前任务
                <Badge count={doingTasks.length + awaitingTasks.length + (stuckTask ? 1 : 0)} showZero color="#5b8cff" />
              </Typography.Title>
              <List
                className="hp-duty-task-list"
                size="small"
                dataSource={[
                  ...doingTasks.map((t) => ({
                    key: t.id,
                    tag: '进行中',
                    color: 'blue',
                    title: t.title,
                    meta: t.assigneeId ? (agentById.get(t.assigneeId)?.name ?? '智能体') : '未指派',
                    agentId: t.assigneeId ?? null,
                    cls: '',
                  })),
                  ...awaitingTasks.map((t) => ({
                    key: t.id,
                    tag: '待确认',
                    color: 'orange',
                    title: t.title,
                    meta: t.assigneeId ? (agentById.get(t.assigneeId)?.name ?? '智能体') : '未指派',
                    agentId: t.assigneeId ?? null,
                    cls: '',
                  })),
                  ...(stuckTask ? [{
                    key: stuckTask.id,
                    tag: '卡住',
                    color: 'red',
                    title: stuckTask.title,
                    meta: stuckTask.assigneeId ? (agentById.get(stuckTask.assigneeId)?.name ?? '智能体') : '已超过 30 分钟无进展',
                    agentId: stuckTask.assigneeId ?? null,
                    cls: 'stuck',
                  }] : []),
                ]}
                locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前没有运行中的智能体任务" /> }}
                renderItem={(item) => (
                  <List.Item
                    key={item.key}
                    className={`hp-duty-task${item.cls ? ` ${item.cls}` : ''}${item.agentId ? ' clickable' : ''}`}
                    title={item.agentId ? `点击打开智能体「${item.meta}」` : undefined}
                    role={item.agentId ? 'button' : undefined}
                    tabIndex={item.agentId ? 0 : undefined}
                    onClick={() => {
                      if (!item.agentId) return;
                      setDutyOpen(false);
                      onOpenAgent(item.agentId);
                    }}
                    onKeyDown={(e) => {
                      if (!item.agentId || (e.key !== 'Enter' && e.key !== ' ')) return;
                      e.preventDefault();
                      setDutyOpen(false);
                      onOpenAgent(item.agentId);
                    }}
                  >
                    <div className="hp-duty-task-main">
                      <Tag color={item.color}>{item.tag}</Tag>
                      <b title={item.title}>{item.title}</b>
                    </div>
                    <span className="hp-duty-task-agent">{item.meta}</span>
                  </List.Item>
                )}
              />
            </div>

            <div className="hp-duty-section">
              <Typography.Title level={5}>
                监控与异常
                <Badge count={alerts.length} showZero color="#f5a524" />
              </Typography.Title>
              <Typography.Paragraph type="secondary" className="hp-duty-note">
                持续监控 CI 失败、接口超时、依赖 Agent 任务卡死；点击可交给 AI 处理，不需要处理的提醒可点「忽略」。
              </Typography.Paragraph>
              <List
                className="hp-duty-alert-list"
                size="small"
                dataSource={alerts}
                locale={{
                  emptyText: (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无异常，系统运行正常" />
                  ),
                }}
                renderItem={(a) => (
                  <List.Item
                    key={a.id}
                    className={`hp-alert-row ${a.cls}`}
                    actions={[
                      <Button
                        key="ignore"
                        size="small"
                        className="hp-alert-ignore"
                        title="忽略这条异常提醒"
                        onClick={() => {
                          setIgnoredAlerts((prev) => new Set(prev).add(a.id));
                          onToast('已忽略该异常提醒');
                        }}
                      >
                        忽略
                      </Button>,
                    ]}
                  >
                    <div
                      className={`hp-alert-item ${a.cls}`}
                      role="button"
                      tabIndex={0}
                      onClick={() => { setDutyOpen(false); fillInput(a.prompt); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setDutyOpen(false);
                          fillInput(a.prompt);
                        }
                      }}
                    >
                      <div className="hp-ai-top">
                        <Tag className="hp-sev">{a.sev}</Tag>
                        <span className="hp-ai-title" title={a.title}>{a.title}</span>
                        <span className="hp-ai-time">{a.time}</span>
                      </div>
                      <div className="hp-ai-desc">{a.desc}</div>
                      <div className="hp-ai-act"><span>点击填入输入框并交给 AI 处理</span><span>处理 →</span></div>
                    </div>
                  </List.Item>
                )}
              />
            </div>
          </div>
        </Modal>
      )}
    </div>
    </XProvider>
  );
}
