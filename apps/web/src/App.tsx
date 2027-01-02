import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Agent, ChatIntro, Conversation, GroupWorkflow, Member, Message, ModelInfo, Task } from '@sbot/shared';
import { Alert, Badge, Button, Checkbox, Empty, Flex, Input, List, Menu, Modal, Popover, Segmented, Select, Tag, Tooltip, Typography } from 'antd';
import { Bubble, CodeHighlighter, FileCard, Folder, Prompts, Sender, ThoughtChain, type FolderTreeData } from '@ant-design/x';
import { ArrowUpOutlined, AudioMutedOutlined, CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, CodeOutlined, CompressOutlined, ExpandOutlined, ExportOutlined, LoadingOutlined, MenuFoldOutlined, MenuOutlined, MenuUnfoldOutlined, PaperClipOutlined, PlusOutlined, RightOutlined, SearchOutlined, SettingOutlined, SmileOutlined, StopOutlined, SyncOutlined } from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import MessageGalaxy from './MessageGalaxy';
import confetti from 'canvas-confetti';
import {
  addHumanMember,
  acceptP2PInvite,
  acceptP2PLinkInvite,
  fetchP2PLinkInviteInfo,
  addMember as addMemberApi,
  bindConversationWorkspace,
  unbindConversationWorkspace,
  pickFolder,
  statPath,
  createAgent as createAgentApi,
  importAgentPack,
  createGroup as createGroupApi,
  createTask as createTaskApi,
  createTaskChain,
  fetchTaskChains,
  saveTaskChain,
  deleteTaskChain,
  deleteAgent as deleteAgentApi,
  deleteConversation as deleteConversationApi,
  deleteTask as deleteTaskApi,
  declineP2PInvite,
  ensureDm as ensureDmApi,
  ensureHumanDm,
  exportConversation as exportConversationApi,
  fetchAgents,
  fetchConversations,
  createAgentClones,
  fetchHumans,
  fetchMessageStatus,
  fetchGitStatus,
  fetchGitlabLinks,
  fetchWorkspaceTree,
  fetchWorkspaceDir,
  fetchWorkspaceSearch,
  fetchWorkspaceFile,
  type WorkspaceEntry,
  searchAll as searchAllApi,
  fetchTaskSuggestion,
  registerCenterTask,
  replyHomeAction,
  executeHomeAction,
  selectHomeActionKb,
  cancelHomeAction,
  type HomeActionView,
  type TaskSuggestion,
  parseGitRemotePath,
  fetchLanPeers,
  fetchMessages,
  fetchMattermostMe,
  fetchMattermostDirectoryUsers,
  openMattermostDm,
  pollMattermostSso,
  startMattermostSso,
  fetchLiveRun,
  stopConversationRun,
  fetchModels,
  fetchKbDatasets,
  fetchGroupWorkflow,
  fetchOpencodeStatus,
  fetchSettings,
  installOpencodeRuntime,
  fetchIntro,
  fetchRuntime,
  fetchTasks,
  generateGroupWorkflow,
  importConversation as importConversationApi,
  heartbeatPresence,
  setPresenceOffline as setPresenceOfflineApi,
  inviteLanPeer,
  openLanDm,
  apiUrl,
  approveWorkflow,
  removeMember as removeMemberApi,
  rewindConversation,
  replyHumanWait,
  replyPermission,
  replyForm,
  submitAgentFeedback,
  acceptHandoff as acceptHandoffApi,
  fetchPendingInteractions,
  previewFile,
  revealFile,
  startPullFile,
  fileLocalPath,
  uploadFile,
  resumeHumanWait,
  saveGroupWorkflow,
  restartGroupWorkflow,
  sendMessage,
  setLanIdentity,
  startExecution,
  updateAgent as updateAgentApi,
  updateConversation,
  updateMember as updateMemberApi,
  updateTask as updateTaskApi,
  updateHumanRemark,
  updateHumanProfile,
  loginHuman,
  type ExecutionPlan,
  type KbDataset,
  type FormField,
  type HumanInfo,
  type LanPeer,
  type MattermostDirectoryUser,
  type PendingInteraction,
  type AgentCoachDraft,
} from './api';
import { droppedPath, hasFileDrag, hasMemberDrag, isDirectoryDrag, readFileDrag, readMemberDrag, setFileDrag, setMemberDrag, type MemberPayload } from './drag';
import { matchCopied } from './clip';
import { LogoLoading } from './LogoLoading';
import Home, { type ChainAgentDraft, type ChainPendingHandoff, type ChainPendingUserWait, type HomeAttachmentPart, type HomeChainStepView, type HomeChainView, type HomeCompanionMessage, type HomeSession } from './Home';
import { getThemeMode, onThemeChange, setThemeMode, type ThemeMode } from './theme';
import Intro from './Intro';
import AgentsPage from './AgentsPage';
import SkillsPage from './SkillsPage';
import AgentCoach from './AgentCoach';
import { OnboardingTour, ONBOARDING_STORAGE_KEY, type TourAction } from './OnboardingTour';
import { EmojiPicker } from './EmojiPicker';
import { IdleHockey, type IdlePhase } from './IdleHockey';

/** 实验室只在进入时才加载（里面是一整套 3D 大屏，别拖慢首屏） */
const LabPage = lazy(() => import('./LabPage'));
/** 代码面板带着 Monaco，按需加载，别拖慢首屏 */
const CodePanel = lazy(() => import('./CodePanel').then((m) => ({ default: m.CodePanel })));
const ModelTopology = lazy(() => import('./ModelTopology').then((m) => ({ default: m.ModelTopology })));
const GitLabPage = lazy(() => import('./GitLabPage').then((m) => ({ default: m.GitLabPage })));
const WorkReportPage = lazy(() => import('./WorkReportPage').then((m) => ({ default: m.WorkReportPage })));
const TaskManagementPage = lazy(() => import('./TaskManagementPage').then((m) => ({ default: m.TaskManagementPage })));
const EfficiencyCenterPage = lazy(() => import('./EfficiencyCenterPage'));

/* ---------- 左侧菜单：默认顺序（实验室最后）+ 可拖拽自定义顺序 ---------- */

type RailItemId = 'chat' | 'agents' | 'skills' | 'models' | 'plugins' | 'servers' | 'network' | 'cloud' | 'gitlab' | 'work' | 'tasks' | 'efficiency' | 'lab';
const RAIL_ORDER_KEY = 'sbot.rail.order.v2';
const HOME_SESSIONS_KEY = 'sbot.home.sessions.v1';
const CHAIN_STEP_RESULT_MAX = 8000;
const CHAIN_CONTEXT_MAX = 16000;

/** 给任务链里某个智能体的派发结果（顺序执行时用来判断是否继续下一步、以及把输出传给下一步） */
interface DispatchTaskOutcome {
  convId: string | null;
  status: 'done' | 'error' | 'interrupted' | 'failed';
  output: string;
  error?: string;
  /** 本轮回复带出的转派建议：任务链不能把它当 done，需要暂停等用户确认 */
  handoff?: Record<string, any> | null;
  /** 本轮回复表示智能体正在等待用户确认/补充信息：任务链不能继续下一步 */
  waitUser?: { reason?: string; question?: string } | null;
}

/** 兜底识别智能体回复中“等待用户确认/补充信息”的表述（优先使用服务端解析的 wait-user part） */
function detectWaitUserText(text: string): { reason: string; question: string } | null {
  const t = String(text ?? '').trim();
  if (!t) return null;
  const tail = t.slice(-1400);
  const re = /(?:^|[\n。！？!?；;])\s*([^\n]{0,260}?(?:请(?:你|您)?(?:确认|告诉我|提供|补充|选择|回复|授权|决定|拍板|明确|指定|说明)|需要(?:你|您)?(?:确认|提供|补充|授权|决定|选择|回复)|等待(?:你|您)|等你(?:确认|回复)|是否(?:继续|可以|需要|同意)|请告诉我|告诉我[^\n]{0,40}[?？])[^\n]{0,220})/;
  const m = tail.match(re);
  if (!m) return null;
  const matched = m[1]!.trim();
  const question = tail.slice(m.index ?? 0).trim().slice(0, 800);
  // 已完成步骤的客套收尾（如“如有问题请告诉我”）不暂停任务链
  const onlyCourtesy = /如[何有需还][^。\n]{0,30}(?:问题|需要|其他)?[^。\n]{0,30}(?:请告诉我|请联系我|随时告诉我)|(?:有问题|如有问题)[^。\n]{0,20}(?:请告诉我|随时告诉我|联系我)|随时(?:告诉我|联系我)/.test(question);
  const strongWait = /请(?:你|您)?(?:确认|提供|补充|选择|授权|决定|拍板|明确|指定|说明)|需要(?:你|您)?(?:确认|提供|补充|授权|决定|选择|回复)|等待(?:你|您)|等你(?:确认|回复)|是否(?:继续|可以|需要|同意)|请告诉我[^。\n]{0,30}(?:目标|选择|信息|需求|方案|参数|服务|范围|地址|要求)/.test(question);
  if (onlyCourtesy && !strongWait && !/需要确认|请确认/.test(matched)) return null;
  return { reason: '智能体回复中在等待用户确认或补充信息', question };
}

function toPendingUserWait(
  wait: { reason?: string; question?: string },
  text: string,
  sourceConvId?: string | null,
): ChainPendingUserWait {
  return {
    reason: String(wait.reason ?? '智能体正在等待用户确认或补充信息').slice(0, 300),
    question: String(wait.question ?? '').slice(0, 2000),
    text: String(text ?? '').slice(0, 4000),
    sourceConversationId: sourceConvId ?? null,
    createdAt: Date.now(),
  };
}

function toPendingHandoff(part: Record<string, any>, step: HomeChainStepView, sourceConvId?: string | null): ChainPendingHandoff {
  return {
    type: String(part?.type ?? ''),
    targetId: part?.targetId ? String(part.targetId) : undefined,
    targetName: part?.targetName ? String(part.targetName) : undefined,
    targetRole: part?.targetRole ? String(part.targetRole) : undefined,
    reason: part?.reason ? String(part.reason) : undefined,
    summary: part?.summary ? String(part.summary) : undefined,
    requestedTarget: part?.requestedTarget ? String(part.requestedTarget) : undefined,
    candidates: Array.isArray(part?.candidates) ? part.candidates : [],
    suggestedAgents: Array.isArray(part?.suggestedAgents) ? part.suggestedAgents : [],
    fromAgentId: step.agentId ?? null,
    sourceConversationId: sourceConvId ?? step.convId ?? null,
  };
}

function truncateChainText(text: string, max: number): string {
  const t = String(text ?? '').trim();
  if (t.length <= max) return t;
  return `${t.slice(0, max)}\n…（内容过长已截断，原文共 ${t.length} 字）`;
}

/** 把当前步骤之前所有已完成步骤的输出拼成前序上下文 */
function buildChainContext(steps: HomeChainStepView[], beforeIndex: number): string {
  const parts: string[] = [];
  for (let i = 0; i < beforeIndex; i++) {
    const s = steps[i];
    if (!s || s.dispatchState !== 'done') continue;
    const out = String(s.result ?? '').trim();
    if (!out) continue;
    parts.push(`【步骤 ${s.index} · ${s.title} · ${s.agentName}】\n${out}`);
  }
  return truncateChainText(parts.join('\n\n'), CHAIN_CONTEXT_MAX);
}

async function waitForConversationIdle(convId: string, maxMs = 10 * 60 * 1000): Promise<boolean> {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const lr = await fetchLiveRun(convId).catch(() => ({ running: false }));
    if (!lr.running) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((r) => window.setTimeout(r, 2000));
  }
}

/** 消息被服务端排队/插入正在跑的会话时，等会话空闲后从消息记录里取本轮回复 */
async function waitForQueuedReply(convId: string, sinceAt: number): Promise<{ text: string; status: 'done' | 'error' | 'none'; handoff?: Record<string, any> | null; waitUser?: { reason?: string; question?: string } | null }> {
  const idle = await waitForConversationIdle(convId);
  const msgs = await fetchMessages(convId, 30).catch(() => []);
  const hits = msgs.filter((m) => m.authorType === 'agent'
    && m.role === 'assistant'
    && m.createdAt >= sinceAt - 2000
    && String(m.text ?? '').trim());
  const last = hits[hits.length - 1];
  if (!idle || !last) return { text: last?.text ?? '', status: 'none' };
  const parts = Array.isArray(last.parts) ? (last.parts as Array<Record<string, any>>) : [];
  const handoff = parts.find((p) => p && (p.type === 'handoff' || p.type === 'handoff-new')) ?? null;
  const waitPart = parts.find((p) => p && p.type === 'wait-user') ?? null;
  const waitUser = waitPart
    ? { reason: String(waitPart.reason ?? ''), question: String(waitPart.question ?? '') }
    : detectWaitUserText(last.text);
  return { text: last.text, status: last.status === 'error' ? 'error' : 'done', handoff, waitUser: handoff ? null : waitUser };
}

const DEFAULT_RAIL_ORDER: RailItemId[] = ['chat', 'agents', 'skills', 'models', 'plugins', 'servers', 'network', 'cloud', 'gitlab', 'work', 'tasks', 'efficiency', 'lab'];

const RAIL_ITEMS: Record<RailItemId, { title: string; icon: ReactNode }> = {
  chat: {
    title: '消息',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.8-.8L3 20l1-4.3A8.4 8.4 0 0 1 12 3a8.4 8.4 0 0 1 9 8.5z" /></svg>,
  },
  agents: {
    title: '智能体',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><circle cx="9" cy="8" r="3.2" /><path d="M2.8 20a6.2 6.2 0 0 1 12.4 0" /><path d="M16.5 5.5a3 3 0 0 1 0 5.6" /><path d="M18 20a5.4 5.4 0 0 0-2.2-4.3" /></svg>,
  },
  skills: {
    title: '技能',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M13 2 4.5 13.5H11l-1 8.5 8.5-11.5H12z" /></svg>,
  },
  models: {
    title: '连接拓扑',
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="5" cy="6" r="2.2" /><circle cx="5" cy="18" r="2.2" /><circle cx="19" cy="12" r="2.4" />
        <path d="M7.2 6h5.2a2 2 0 0 1 2 2v1.6M7.2 18h5.2a2 2 0 0 0 2-2v-1.6" />
      </svg>
    ),
  },
  plugins: {
    title: '插件',
    icon: (
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 3.5a2 2 0 0 1 4 0V5h3.2a1.3 1.3 0 0 1 1.3 1.3V9h1.2a2 2 0 1 1 0 4h-1.2v3.2a1.3 1.3 0 0 1-1.3 1.3H13v1.5a2 2 0 1 1-4 0V17.5H6.3A1.3 1.3 0 0 1 5 16.2V13h1.2a2 2 0 1 0 0-4H5V6.3A1.3 1.3 0 0 1 6.3 5H9z" />
      </svg>
    ),
  },
  servers: {
    title: '服务器维护',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3.5" width="18" height="7" rx="1.6" /><rect x="3" y="13.5" width="18" height="7" rx="1.6" /><circle cx="7" cy="7" r="0.9" fill="currentColor" /><circle cx="7" cy="17" r="0.9" fill="currentColor" /></svg>,
  },
  network: {
    title: '网络监控',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h4l2.6-6 4 12L16 9l2 3h3" /></svg>,
  },
  cloud: {
    title: '云端终端',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 9.5 4.5 4.5 0 0 0 7 18z" /><path d="M12 11v5M9.8 13.2 12 11l2.2 2.2" /></svg>,
  },
  gitlab: {
    title: '消息中心',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7" /><path d="M10.3 20a2 2 0 0 0 3.4 0" /></svg>,
  },
  work: {
    title: '工作内容',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></svg>,
  },
  tasks: {
    title: '任务管理',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="4" width="17" height="16" rx="2" /><path d="M7.5 9.5l2 2 4-4M7.5 16h9" /></svg>,
  },
  efficiency: {
    title: '效能中心',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19V9m5 10V5m5 14v-7m5 7V3" /><path d="M3 19h18" opacity=".5" /></svg>,
  },
  lab: {
    title: '实验室',
    icon: <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M9.5 2.8h5" /><path d="M10.6 2.8v6.4L5.2 18.4A2 2 0 0 0 6.9 21.4h10.2a2 2 0 0 0 1.7-3L13.4 9.2V2.8" /><path d="M7.6 15.4h8.8" /></svg>,
  },
};

function loadRailOrder(): RailItemId[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RAIL_ORDER_KEY) ?? '[]');
    if (Array.isArray(raw)) {
      const seen = new Set<string>();
      const out: RailItemId[] = [];
      for (const id of raw) {
        if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(RAIL_ITEMS, id) && !seen.has(id)) {
          seen.add(id);
          out.push(id as RailItemId);
        }
      }
      for (const id of DEFAULT_RAIL_ORDER) {
        if (!seen.has(id)) out.push(id);
      }
      return out;
    }
  } catch { /* ignore */ }
  return [...DEFAULT_RAIL_ORDER];
}

function reorderRail(order: RailItemId[], dragId: RailItemId, targetId: RailItemId, after: boolean): RailItemId[] {
  if (dragId === targetId) return order;
  const next = order.filter((id) => id !== dragId);
  const idx = next.indexOf(targetId);
  if (idx < 0) return [...next, dragId];
  next.splice(after ? idx + 1 : idx, 0, dragId);
  return next;
}

/** 根据鼠标 Y 坐标计算菜单拖拽的目标位置（排除正在拖动的菜单项） */
function railDropTargetFromY(container: HTMLElement, dragId: RailItemId | null, clientY: number): { id: RailItemId; after: boolean } | null {
  const handles = Array.from(container.querySelectorAll<HTMLElement>('.rail-drag-handle[data-rail-id]'))
    .filter((el) => el.dataset.railId !== dragId);
  if (!handles.length) return null;
  let target: HTMLElement | null = null;
  let after = false;
  for (const handle of handles) {
    const item = handle.closest('.ant-menu-item') as HTMLElement | null;
    if (!item) continue;
    const box = item.getBoundingClientRect();
    if (clientY < box.top + box.height / 2) {
      target = handle;
      after = false;
      break;
    }
    target = handle;
    after = true;
  }
  if (!target) return null;
  return { id: target.dataset.railId as RailItemId, after };
}
import SettingsPage from './SettingsPage';
import PluginMarketPage from './PluginMarketPage';
import WorkflowEditor from './WorkflowEditor';
import WorkflowCoach from './WorkflowCoach';
import ManualDialog from './ManualDialog';
import ServersPage from './ServersPage';
import NetworkPage from './NetworkPage';
import CloudPage from './CloudPage';
import ChatTasksDialog from './ChatTasksDialog';
import { Markdown, StreamingMarkdown } from './markdown';
import { StatusPet, type PetState } from './StatusPet';
import { ColleagueSearchDialog, MattermostInviteDialog } from './Colleagues';
import { MattermostForwardDialog } from './MattermostForward';
import { GroupInviteDialog } from './GroupInviteDialog';
import { animateDrawer, animateIntro, animateOverlay, animatePanel, animateToast } from './anim';
import {
  ConfirmDialog,
  ContextMenu,
  FormDialog,
  GroupDrawer,
  LoginDialog,
  type LocalProfile,
  NewGroupDialog,
  PermissionDialog,
  RenameDialog,
  GlobalSearchDialog,
  ShareDialog,
  TaskDialog,
  TaskSuggestionDialog,
  UpdateDialog,
  WorkflowApprovalDialog,
  type MenuItem,
  type UpdateInfo,
} from './Panels';
import './styles.css';

interface Streaming {
  /** 这一轮属于哪个会话：切到别的会话时不显示，避免看起来「没切过去」 */
  conversationId: string;
  id: string;
  agentId: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  avatar?: string;
  text: string;
  tools: Array<{ toolId: string; name: string; detail: string; status: 'running' | 'ok' | 'failed'; output?: string; durationMs?: number }>;
}

type QueuedMessage = { id: string; text: string; parts: unknown[]; createdAt: number };

type Attachment = { type: 'image' | 'file'; name: string; size: number; mime?: string; dataUrl?: string; text?: string; path?: string; fileId?: string };

const TEXT_FILE_EXT = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|xml|html?|css|js|jsx|ts|tsx|py|go|java|kt|rs|c|cpp|h|hpp|sh|bash|zsh|ps1|sql|log|toml|ini|conf|env)$/i;

function isTextFile(file: File): boolean {
  if (file.size > 512 * 1024) return false;
  if (TEXT_FILE_EXT.test(file.name)) return true;
  return /^text\//.test(file.type) || /application\/(json|xml|javascript|x-yaml|x-sh)/.test(file.type);
}

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fmtTime(ts: number) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtTaskTime(ts: number) {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 根据回复内容给几个下一步快捷操作 */
function quickRepliesFor(text: string): string[] {
  const t = String(text || '');
  const hasPlan = /方案|计划|步骤|实施|落地|排期|设计/.test(t) || /(^|\n)\s*(1[.、]|一、)/.test(t);
  const hasCode = /```/.test(t);
  const asks = /[？?]\s*$/.test(t.trim());
  const out: string[] = [];
  if (hasPlan) out.push('按这个方案开始执行', '再细化一下步骤', '把方案整理成 Word 文档');
  else if (hasCode) out.push('运行一下看看', '解释一下这段代码');
  else if (asks) out.push('是的，继续', '不是，换个方向');
  else out.push('继续', '再详细说说', '换个思路');
  return out.slice(0, 3);
}

function celebrate() {  try {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) return;
    confetti({ particleCount: 120, spread: 70, startVelocity: 42, origin: { x: 0.5, y: 0.7 } });
    window.setTimeout(() => {
      confetti({ particleCount: 60, angle: 60, spread: 60, origin: { x: 0.15, y: 0.75 } });
      confetti({ particleCount: 60, angle: 120, spread: 60, origin: { x: 0.85, y: 0.75 } });
    }, 180);
  } catch {
    /* 动画失败不能影响任务状态 */
  }
}

function matchQuery(c: Conversation, q: string) {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;  return (
    c.title.toLowerCase().includes(needle) ||
    c.members.some((m) => m.name.toLowerCase().includes(needle) || m.role.toLowerCase().includes(needle)) ||
    (c.lastMessage?.text.toLowerCase().includes(needle) ?? false)
  );
}

/** 消息列表时间：今天显示 HH:mm，昨天显示“昨天”，同年显示 M/D，跨年显示 Y/M/D */
function fmtSidebarTime(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(d, now)) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}/${d.getDate()}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/** 清洗消息摘要：去掉 Markdown 标记、代码块和换行，避免列表预览脏乱 */
function cleanSidebarPreview(text: string): string {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' [图片] ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_~>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function sidebarPreview(c: Conversation, opts: { isGroup?: boolean; running?: boolean; fallback?: string } = {}): string {
  const body = c.lastMessage ? cleanSidebarPreview(c.lastMessage.text) : '';
  let text = opts.fallback ?? '';
  if (c.lastMessage) {
    if (opts.isGroup) text = body ? `${c.lastMessage.authorName}：${body}` : (opts.fallback ?? '');
    else text = body || (opts.fallback ?? '');
  }
  if (opts.running) return text ? `正在执行 · ${text}` : '正在执行…';
  return text;
}

function highlightText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q || !text) return text;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let pos = 0;
  let key = 0;
  while (pos < text.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx < 0) {
      parts.push(text.slice(pos));
      break;
    }
    if (idx > pos) parts.push(text.slice(pos, idx));
    parts.push(<mark key={`hl-${key++}`}>{text.slice(idx, idx + q.length)}</mark>);
    pos = idx + q.length;
  }
  return parts.length ? <>{parts}</> : text;
}

function convKeyActivate(e: React.KeyboardEvent, action: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    action();
  }
}

function SideSectionHead({
  label,
  count,
  unreadCount,
  runningCount,
  open,
  onToggle,
  extra,
}: {
  label: string;
  count?: number;
  unreadCount: number;
  runningCount: number;
  open: boolean;
  onToggle: () => void;
  extra?: string;
}) {
  return (
    <button
      type="button"
      className={`sec sec-toggle ${open ? 'open' : ''}`}
      aria-expanded={open}
      title={open ? `收起${label}` : `展开${label}`}
      onClick={onToggle}
    >
      <span className="sec-left">
        <i className="sec-caret">▸</i>
        {label}
        {typeof count === 'number' && <span className="sec-count">{count}</span>}
        {extra && <span className="sec-extra">{extra}</span>}
      </span>
      <span className="sec-right">
        {runningCount > 0 && (
          <span className="side-running-count" title={`${runningCount} 个会话正在执行`}>
            <SyncOutlined spin />
            {runningCount}
          </span>
        )}
        {unreadCount > 0 && <Badge count={unreadCount} size="small" overflowCount={99} className="side-unread-badge" />}
      </span>
    </button>
  );
}

const TOOL_LABELS: Record<string, string> = {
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

function toolLabel(name: string, detail?: string) {
  const label = TOOL_LABELS[name] ?? name;
  return detail ? `${label} ${detail}` : label;
}

type ToolChip = { toolId: string; name: string; detail?: string; file?: string | null; status: 'running' | 'ok' | 'failed'; output?: string; durationMs?: number };

function fmtToolDuration(ms?: number): string {
  if (!ms || ms < 0) return '';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

function FileToolChip({ tool }: { tool: ToolChip }) {
  const [preview, setPreview] = useState<{ name: string; path: string; content?: string; truncated?: boolean; binary?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = tool.file!;
  const fileName = file.replace(/\\/g, '/').split('/').pop() || file;

  async function doPreview() {
    setBusy(true);
    setError('');
    try {
      setPreview(await previewFile(file));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doReveal() {
    setError('');
    try {
      await revealFile(file);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <>
      <span className={`tool-chip file ${tool.status}`} title={file}>
        <span className="dot" />
        <span className="tc-name">📄 {fileName}</span>
        <button className="tc-act" disabled={busy} onClick={(e) => { e.stopPropagation(); void doPreview(); }}>预览</button>
        <button className="tc-act" onClick={(e) => { e.stopPropagation(); void doReveal(); }}>打开目录</button>
      </span>
      {error && <span className="tool-error">{error}</span>}
      {preview && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setPreview(null); }}>
          <div className="sheet file-preview-sheet">
            <div className="sheet-head">
              <h3>{preview.name}</h3>
              <p>{preview.path}</p>
            </div>
            <div className="sheet-body">
              {preview.binary
                ? <div className="perm-hint">二进制文件，无法预览内容。</div>
                : <pre className="file-preview">{preview.content}{preview.truncated ? '\n\n…（内容已截断）' : ''}</pre>}
            </div>
            <div className="sheet-foot">
              <button className="btn" onClick={() => void doReveal()}>打开所在目录</button>
              <button className="btn primary" onClick={() => setPreview(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function FileToolActions({ tool }: { tool: ToolChip }) {
  const [preview, setPreview] = useState<{ name: string; path: string; content?: string; truncated?: boolean; binary?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const file = tool.file!;

  async function doPreview() {
    setBusy(true);
    setError('');
    try {
      setPreview(await previewFile(file));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function doReveal() {
    setError('');
    try {
      await revealFile(file);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <>
      <div className="tool-chain-file-actions">
        <Button size="small" loading={busy} onClick={() => void doPreview()}>预览</Button>
        <Button size="small" onClick={() => void doReveal()}>打开目录</Button>
      </div>
      {error && <span className="tool-error">{error}</span>}
      {preview && (
        <Modal
          open
          width={760}
          title={preview.name}
          onCancel={() => setPreview(null)}
          footer={[
            <Button key="reveal" onClick={() => void doReveal()}>打开所在目录</Button>,
            <Button key="close" type="primary" onClick={() => setPreview(null)}>关闭</Button>,
          ]}
        >
          <div className="tool-file-preview-path">{preview.path}</div>
          {preview.binary
            ? <div className="perm-hint">二进制文件，无法预览内容。</div>
            : <pre className="file-preview">{preview.content}{preview.truncated ? '\n\n…（内容已截断）' : ''}</pre>}
        </Modal>
      )}
    </>
  );
}

const TOOL_CODE_STYLE: Record<string, React.CSSProperties> = {
  'code[class*="language-"]': {
    color: 'var(--text)', background: 'transparent', textShadow: 'none',
    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace',
    fontSize: '10.5px', lineHeight: '1.55', whiteSpace: 'pre', direction: 'ltr', textAlign: 'left',
  },
  'pre[class*="language-"]': {
    color: 'var(--text)', background: 'transparent', textShadow: 'none',
    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", monospace',
    fontSize: '10.5px', lineHeight: '1.55', whiteSpace: 'pre', direction: 'ltr', textAlign: 'left',
    margin: 0, padding: 0, overflow: 'auto',
  },
  comment: { color: 'var(--code-comment)', fontStyle: 'italic' },
  prolog: { color: 'var(--code-comment)' },
  doctype: { color: 'var(--code-comment)' },
  cdata: { color: 'var(--code-comment)' },
  punctuation: { color: 'var(--code-punct)' },
  namespace: { opacity: 0.72 },
  property: { color: 'var(--code-keyword)' },
  tag: { color: 'var(--code-keyword)' },
  boolean: { color: 'var(--code-number)' },
  number: { color: 'var(--code-number)' },
  constant: { color: 'var(--code-number)' },
  symbol: { color: 'var(--code-number)' },
  deleted: { color: 'var(--code-deleted)' },
  selector: { color: 'var(--code-string)' },
  'attr-name': { color: 'var(--code-keyword)' },
  string: { color: 'var(--code-string)' },
  char: { color: 'var(--code-string)' },
  builtin: { color: 'var(--code-fn)' },
  inserted: { color: 'var(--code-string)' },
  operator: { color: 'var(--code-punct)' },
  entity: { color: 'var(--code-fn)' },
  url: { color: 'var(--code-fn)' },
  variable: { color: 'var(--text)' },
  atrule: { color: 'var(--code-keyword)' },
  'attr-value': { color: 'var(--code-string)' },
  keyword: { color: 'var(--code-keyword)' },
  'class-name': { color: 'var(--code-fn)' },
  function: { color: 'var(--code-fn)' },
  regex: { color: 'var(--code-number)' },
  important: { color: 'var(--code-number)', fontWeight: 'bold' },
  bold: { fontWeight: 'bold' },
  italic: { fontStyle: 'italic' },
};

function ToolRow({ tools, collapsible = true }: { tools: ToolChip[]; collapsible?: boolean }) {
  const [expanded, setExpanded] = useState(!collapsible);
  const runningIds = tools.filter((t) => t.status === 'running').map((t) => t.toolId);
  const runningKey = runningIds.join(',');
  const [openKeys, setOpenKeys] = useState<string[]>(runningIds);

  useEffect(() => {
    if (!runningIds.length) return;
    setOpenKeys((prev) => Array.from(new Set([...prev, ...runningIds])).slice(-12));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runningKey]);

  if (!tools.length) return null;

  const failed = tools.some((t) => t.status === 'failed');
  const running = tools.some((t) => t.status === 'running');
  const runningTool = [...tools].reverse().find((t) => t.status === 'running');
  const lastShell = [...tools].reverse().find((t) => /^(shell|bash|execute|terminal)$/i.test(t.name));
  const shellHint = runningTool || lastShell;
  const toggleHint = shellHint
    ? ` · ${toolLabel(shellHint.name, shellHint.detail).replace(/\s+/g, ' ').slice(0, 68)}`
    : '';
  const items = tools.map((t) => {
    const status = (t.status === 'running' ? 'loading' : t.status === 'failed' ? 'error' : 'success') as 'loading' | 'error' | 'success';
    const file = t.file || '';
    const fileName = file ? (file.replace(/\\/g, '/').split('/').pop() || file) : '';
    const arg = t.detail ? t.detail.replace(/\s+/g, ' ').trim() : '';
    const lang = /^(shell|bash|execute|terminal)$/i.test(t.name) ? 'bash' : 'text';
    const content = (t.detail || t.output || t.file) ? (
      <div className="tool-chain-content">
        {t.detail && (
          <div className="tool-chain-block">
            <div className="tool-detail-label">执行命令 / 参数</div>
            <CodeHighlighter lang={lang} header={false} className="tool-code" highlightProps={{ style: TOOL_CODE_STYLE as any }}>{t.detail}</CodeHighlighter>
          </div>
        )}
        {t.output && (
          <div className="tool-chain-block">
            <div className="tool-detail-label">执行输出 / 结果</div>
            <CodeHighlighter lang="text" header={false} className="tool-code tool-code-output" highlightProps={{ style: TOOL_CODE_STYLE as any }}>{t.output}</CodeHighlighter>
          </div>
        )}
        {t.file && <FileToolActions tool={t} />}
        {!t.output && !t.file && t.status !== 'running' && (
          <div className="tool-detail-empty">该工具没有返回文本输出</div>
        )}
        <div className="tool-chain-copy-row">
          <Button
            size="small"
            type="text"
            onClick={() => {
              const text = [t.detail ? `$ ${t.detail}` : '', t.output ?? ''].filter(Boolean).join('\n\n');
              void navigator.clipboard?.writeText(text);
            }}
          >
            复制全部
          </Button>
        </div>
      </div>
    ) : undefined;
    const desc = [
      file,
      t.durationMs ? `用时 ${fmtToolDuration(t.durationMs)}` : '',
      t.status === 'running' ? '执行中…' : t.status === 'failed' ? '执行失败' : '',
    ].filter(Boolean).join(' · ');
    return {
      key: t.toolId,
      status,
      blink: t.status === 'running',
      title: (
        <span className="tool-chain-title">
          <span className="tool-chain-name">{toolLabel(t.name)}</span>
          {fileName ? <span className="tool-chain-arg">{fileName}</span> : arg ? <span className="tool-chain-arg">{arg.slice(0, 80)}</span> : null}
        </span>
      ),
      description: desc ? <span className="tool-chain-desc">{desc}</span> : undefined,
      content,
      collapsible: Boolean(content),
    };
  });

  return (
    <div className={`tool-chain-card${expanded ? ' open' : ''}`}>
      {collapsible && (
        <Button
          type="text"
          className={`tool-chain-summary${expanded ? ' open' : ''}`}
          onClick={() => setExpanded((v) => !v)}
          title={expanded ? '收起执行过程' : '展开执行过程（点击步骤查看执行命令与输出）'}
        >
          <span className={`tool-chain-summary-icon ${running ? 'running' : failed ? 'failed' : 'done'}`}>
            {running ? <LoadingOutlined spin /> : failed ? <CloseCircleOutlined /> : <CheckCircleOutlined />}
          </span>
          <span className="tool-chain-summary-title">执行过程 · {tools.length} 步{toggleHint}</span>
          <Tag
            className={`tool-chain-state ${running ? 'running' : failed ? 'failed' : 'done'}`}
            color={running ? 'blue' : failed ? 'red' : 'green'}
          >
            {running ? '进行中' : failed ? '有失败' : '完成'}
          </Tag>
          <span className="tool-chain-chev">{expanded ? '▴' : '▾'}</span>
        </Button>
      )}
      {expanded && (
        <div className="tool-chain-body">
          <ThoughtChain
            className="tool-chain"
            line="dashed"
            items={items}
            expandedKeys={openKeys}
            onExpand={(keys) => setOpenKeys((keys as string[]).map(String))}
          />
        </div>
      )}
    </div>
  );
}

/** Bubble 的 contentRender 保持稳定引用，按 Ant Design X 推荐方式把原始 Markdown 字符串交给 XMarkdown 渲染 */
const renderMarkdownContent = (content: string) => <Markdown text={content} />;

/** 超长流式文本保护：只保留首尾片段，避免超大回复每 60ms 全量解析拖慢界面；结束后渲染完整消息 */
const STREAM_TEXT_LIMIT = 120_000;
function streamDisplayText(text: string): string {
  return text.length > STREAM_TEXT_LIMIT
    ? `${text.slice(0, 4000)}\n\n…（中间已省略 ${text.length - 24000} 字，结束后显示完整内容）…\n\n${text.slice(-20000)}`
    : text;
}

/**
 * 流式气泡：按 Ant Design X 推荐链路实现
 * Bubble(content=原始字符串, contentRender -> XMarkdown streaming, streaming 状态)；
 * 不再限制气泡高度，由外层消息列表统一滚动并自动贴底。
 */
function StreamingMessageBubble({ text, active, compacting, activeToolLabel }: {
  text: string;
  active: boolean;
  compacting: boolean;
  activeToolLabel: string;
}) {
  const content = useMemo(() => streamDisplayText(text), [text]);
  const renderContent = useCallback((raw: string) => (
    <>
      <StreamingMarkdown text={raw} hasNextChunk={active} />
      {compacting && (
        <div className="streaming-step">
          <span className="step-dot" />
          <span className="step-text">正在整理记忆…</span>
        </div>
      )}
      {!compacting && activeToolLabel && (
        <div className="streaming-step">
          <span className="step-dot" />
          <span className="step-text">{activeToolLabel}</span>
        </div>
      )}
      {active && <span className="cursor" />}
    </>
  ), [active, activeToolLabel, compacting]);
  return (
    <Bubble
      className="bubble chat-x-bubble agent streaming"
      placement="start"
      variant="filled"
      shape="corner"
      streaming={active}
      content={content}
      contentRender={renderContent}
    />
  );
}

function ExecutionCard({ plan }: { plan: ExecutionPlan }) {
  const [allow, setAllow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');

  async function start() {
    if (busy || done) return;
    setBusy(true);
    setError('');
    try {
      await startExecution(plan, allow);
      setDone(true);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="exec-card">
      <div className="exec-head">
        <div
          className="av"
          style={{ width: 30, height: 30, flexBasis: 30, fontSize: 11, background: `${plan.agentColor}22`, border: `2px solid ${plan.agentColor}`, color: plan.agentColor }}
        >
          {plan.agentName.slice(0, 1)}
        </div>
        <div className="exec-title">
          <b>交给 {plan.agentName} 实现</b>
          <span>{plan.agentRole} · {plan.title}</span>
        </div>
        <span className={`exec-status ${done ? 'done' : ''}`}>{done ? '已开始' : '待确认'}</span>
      </div>

      <Checkbox className="exec-check" checked={allow} disabled={busy || done} onChange={(e) => setAllow(e.target.checked)}>
        <span>
          <b>本次任务始终允许工具操作</b>
          <em>只对这次实现生效，结束后自动失效；不放心就保持不勾，逐次审批</em>
        </span>
      </Checkbox>

      {error && <div className="exec-error">{error}</div>}

      <div className="exec-actions">
        <button className="btn primary" disabled={busy || done} onClick={() => void start()}>
          {busy ? '启动中…' : done ? '已开始实现' : '开始实现'}
        </button>
      </div>
    </div>
  );
}

function FileChangesCard({ files }: { files: Array<{ name: string; path: string; size: number; content?: string; truncated?: boolean }> }) {
  const normalize = (p: string) => String(p ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^\/+/, '');
  const fileMap = useMemo(() => {
    const map = new Map<string, typeof files[number]>();
    for (const f of files) map.set(normalize(f.path || f.name), f);
    return map;
  }, [files]);
  const treeData = useMemo<FolderTreeData[]>(() => {
    const roots: FolderTreeData[] = [];
    for (const file of files) {
      const full = normalize(file.path || file.name);
      const segs = full.split('/').filter(Boolean);
      if (!segs.length) continue;
      let level = roots;
      segs.forEach((seg, idx) => {
        const isFile = idx === segs.length - 1;
        let node = level.find((n) => n.path === seg && (isFile ? !n.children : !!n.children));
        if (!node) {
          node = isFile ? { title: seg, path: seg } : { title: seg, path: seg, children: [] };
          level.push(node);
        }
        if (!isFile) level = node.children ?? (node.children = []);
      });
    }
    return roots;
  }, [files]);
  const fileContentService = useMemo(() => ({
    loadFileContent: async (filePath: string) => {
      const f = fileMap.get(normalize(filePath));
      if (!f) return '// 无法读取文件内容';
      if (!f.content) return '// 二进制文件，无法预览内容';
      return `${f.content}${f.truncated ? '\n\n…（内容已截断）' : ''}`;
    },
  }), [fileMap]);
  if (!files.length) return null;
  const first = normalize(files[0].path || files[0].name).split('/').filter(Boolean);

  return (
    <div className="file-changes file-changes-folder-card">
      <div className="fc-head">
        <b>文件改动</b>
        <span>{files.length} 个文件 · 左侧目录树，右侧代码预览</span>
      </div>
      <div className="file-changes-folder">
        <Folder
          treeData={treeData}
          defaultExpandAll
          defaultSelectedFile={first}
          directoryTreeWith={230}
          fileContentService={fileContentService}
          previewRender={(file) => {
            const lang = file.language === 'tsx' || file.language === 'jsx' ? file.language : (file.language || 'text');
            return (
              <CodeHighlighter
                lang={lang}
                header={false}
                className="tool-code file-changes-code"
                highlightProps={{ style: TOOL_CODE_STYLE as any }}
              >
                {String(file.content ?? '').replace(/\n$/, '')}
              </CodeHighlighter>
            );
          }}
        />
      </div>
    </div>
  );
}

function renderParts(
  m: Message,
  onTaskAction: (id: string, status: Task['status']) => void,
  decisions: Record<string, 'done' | 'todo'>,
  onCitation: (c: { n: number; kb: string; doc: string; score: number; text: string }) => void,
  onSaveFile: (part: any) => void,
  handoffCtl?: {
    done: Set<string>;
    busy: string | null;
    onAccept: (m: Message, part: any, candidate: any, key: string) => void;
    onDismiss: (key: string) => void;
  },
) {
  if (!Array.isArray(m.parts) || m.parts.length === 0) return null;

  const files: any[] = [];
  const cards: any[] = [];
  const refs: Array<{ name: string; path: string }> = [];
  const handoffs: Array<{ part: any; key: string }> = [];
  const tools: Array<{ toolId: string; name: string; detail?: string; file?: string | null; status: 'running' | 'ok' | 'failed'; output?: string; durationMs?: number }> = [];
  const citations: Array<{ n: number; kb: string; doc: string; score: number; text: string }> = [];

  m.parts.forEach((p, i) => {
    const part = p as {
      type?: string;
      name?: string;
      size?: number;
      dataUrl?: string;
      taskId?: string;
      title?: string;
      toolId?: string;
      detail?: string;
      file?: string | null;
      status?: 'running' | 'ok' | 'failed';
      output?: string;
      durationMs?: number;
      url?: string;
      files?: Array<{ name: string; path: string; size: number; content?: string; truncated?: boolean }>;
      n?: number;
      kb?: string;
      doc?: string;
      score?: number;
      path?: string;
      start?: number;
      end?: number;
      text?: string;
    };
    if (part.type === 'file-lines' && part.path) {
      const start = Number(part.start) || 0;
      const end = Number(part.end) || start;
      refs.push({
        name: `${part.name || part.path.split(/[\\/]/).pop() || part.path} ${start}${end > start ? `-${end}` : ''}行`,
        path: part.path,
      });
      return;
    }
    if (part.type === 'file-ref' && part.path) {
      refs.push({ name: part.name || part.path.split(/[\\/]/).pop() || part.path, path: part.path });
      return;
    }
    if (part.type === 'handoff' || part.type === 'handoff-new' || part.type === 'handoff-received') {
      handoffs.push({ part, key: `${m.id}:${i}` });
      return;
    }
    if (part.type === 'task-confirm' && part.taskId) {
      const decided = decisions[part.taskId];
      cards.push(
        <div className="task-confirm-card" key={`t${i}`}>
          <div className="tc-head">任务确认</div>
          <div className="tc-title">{part.title}</div>
          <div className="tc-actions">
            <button className="btn" disabled={!!decided} onClick={() => onTaskAction(part.taskId!, 'todo')}>还没完</button>
            <button className="btn primary" disabled={!!decided} onClick={() => onTaskAction(part.taskId!, 'done')}>确认完成</button>
          </div>
          {decided && <div className="tc-done">{decided === 'done' ? '已确认完成' : '已标记未完成'}</div>}
        </div>,
      );
    } else if (part.type === 'tool' && part.toolId) {
      tools.push({
        toolId: part.toolId,
        name: part.name ?? 'tool',
        detail: part.detail,
        file: part.file,
        status: part.status ?? 'ok',
        output: typeof part.output === 'string' ? part.output : undefined,
        durationMs: typeof part.durationMs === 'number' ? part.durationMs : undefined,
      });
    } else if (part.type === 'citation' && part.n) {
      citations.push({
        n: part.n,
        kb: part.kb ?? '知识库',
        doc: part.doc ?? '未命名文档',
        score: part.score ?? 0,
        text: part.text ?? '',
      });
    } else if (part.type === 'image' && part.dataUrl) {
      files.push(<img key={i} className="msg-img" src={part.dataUrl} alt="" onClick={() => window.open(part.dataUrl, '_blank')} />);
    } else if (part.type === 'context-summary') {
      /* 摘要气泡的标记，正文已经渲染在 bubble 里，这里不重复出附件卡片 */
    } else if (part.type === 'execution-plan' && (part as unknown as ExecutionPlan).planId) {
      cards.push(<ExecutionCard key={`exec-${i}`} plan={part as unknown as ExecutionPlan} />);
    } else if (part.type === 'file-changes' && Array.isArray(part.files) && part.files.length) {
      cards.push(<FileChangesCard key={`files-${i}`} files={part.files} />);
    } else if (part.type === 'artifact' && part.url) {
      const url = apiUrl(part.url);
      cards.push(
        <div className="artifact-card msg-file-row" key={`art-${i}`}>
          <FileCard
            className="msg-file-card"
            name={part.name || '实现产物.html'}
            description={`HTML · ${fmtSize(Number(part.size ?? 0))}`}
            icon="javascript"
          />
          <div className="artifact-actions">
            <Button size="small" type="primary" onClick={() => window.open(url, '_blank', 'noopener')}>预览</Button>
            <Button size="small" href={url} download={part.name || 'artifact.html'}>下载</Button>
          </div>
        </div>,
      );
    } else if (part.type === 'file' || part.name) {
      const fileId = (part as any).fileId as string | undefined;
      const remote = !!(part as any).remote;
      const canSave = !!fileId;
      files.push(
        <div key={i} className="msg-file-row">
          <FileCard
            className="msg-file-card"
            name={part.name || '文件'}
            byte={Number(part.size ?? 0)}
            description={remote ? '远端文件' : '文件'}
          />
          {canSave && (
            <Button size="small" onClick={() => onSaveFile(part)}>
              {remote ? '接收并保存' : '保存'}
            </Button>
          )}
        </div>,
      );
    }
  });

  return (
    <>
      {refs.length > 0 && (
        <div className="msg-refs msg-filecards">
          <FileCard.List
            size="small"
            overflow="wrap"
            items={refs.map((r, i) => ({
              key: `${r.path}_${i}`,
              name: r.name,
              description: r.path,
              icon: /\.(tsx?|jsx?)$/i.test(r.name) ? 'javascript' : undefined,
            })) as any}
          />
        </div>
      )}
      {files.length > 0 && <div className="msg-files">{files}</div>}
      <ToolRow tools={tools} collapsible />
      {citations.length > 0 && (
        <div className="cites">
          {citations.map((c) => (
            <button key={c.n} className="cite" onClick={() => onCitation(c)}>
              <span className="n">{c.n}</span>
              <span className="doc">{c.doc}</span>
            </button>
          ))}
        </div>
      )}
      {handoffs.map(({ part: hp, key }) => {
        if (handoffCtl?.done.has(key)) return null;
        if (hp.type === 'handoff-received') {
          return (
            <div key={key} className="handoff-card received">
              <div className="handoff-head">来自 <b>{hp.fromName || '智能体'}</b> 的转交摘要</div>
              <div className="handoff-summary">{hp.summary || '（无摘要）'}</div>
              {hp.reason && <div className="handoff-reason">原因：{hp.reason}</div>}
            </div>
          );
        }
        if (hp.type === 'handoff') {
          return (
            <div key={key} className="handoff-card">
              <div className="handoff-head">
                建议转交给 <b>{hp.targetName}</b>{hp.targetRole ? ` · ${hp.targetRole}` : ''}
              </div>
              {hp.reason && <div className="handoff-reason">{hp.reason}</div>}
              {hp.summary && <div className="handoff-summary">{hp.summary}</div>}
              <div className="handoff-actions">
                <button
                  className="btn primary"
                  disabled={handoffCtl?.busy === key}
                  onClick={() => handoffCtl?.onAccept(m, hp, undefined, key)}
                >
                  {handoffCtl?.busy === key ? '转交中…' : '同意，转给 TA'}
                </button>
                <button className="btn" disabled={handoffCtl?.busy === key} onClick={() => handoffCtl?.onDismiss(key)}>
                  不用了
                </button>
              </div>
            </div>
          );
        }
        const candidates = Array.isArray(hp.candidates) ? hp.candidates : [];
        const suggested = Array.isArray(hp.suggestedAgents) ? hp.suggestedAgents : [];
        return (
          <div key={key} className="handoff-card">
            <div className="handoff-head">
              {hp.requestedTarget
                ? <>未匹配到「<b>{String(hp.requestedTarget)}</b>」，请选择已有智能体或新建：</>
                : '没有合适的智能体，建议新建：'}
            </div>
            {hp.reason && <div className="handoff-reason">{hp.reason}</div>}
            <div className="handoff-candidates">
              {suggested.map((ag: any) => (
                <div key={String(ag.id)} className="handoff-candidate">
                  <div className="handoff-candidate-main">
                    <b>{String(ag.name ?? '')}</b>
                    <span>{String(ag.role ?? '')}</span>
                  </div>
                  <button
                    className="btn"
                    disabled={handoffCtl?.busy === key}
                    onClick={() => handoffCtl?.onAccept(m, hp, ag, key)}
                  >
                    {handoffCtl?.busy === key ? '处理中…' : `转交给「${String(ag.name ?? '')}」`}
                  </button>
                </div>
              ))}
              {candidates.map((c: any, ci: number) => (
                <div key={ci} className="handoff-candidate">
                  <div className="handoff-candidate-main">
                    <b>{c.name}</b>
                    <span>{c.role}</span>
                    {c.prompt && <em>{String(c.prompt).slice(0, 80)}</em>}
                  </div>
                  <button
                    className="btn"
                    disabled={handoffCtl?.busy === key}
                    onClick={() => handoffCtl?.onAccept(m, hp, c, key)}
                  >
                    {handoffCtl?.busy === key ? '处理中…' : '创建并转交'}
                  </button>
                </div>
              ))}
              {suggested.length === 0 && candidates.length === 0 && (
                <div className="handoff-reason">没有可用的候选，先到「智能体」页面新建一个再试。</div>
              )}
            </div>
            <div className="handoff-actions">
              <button className="btn" disabled={handoffCtl?.busy === key} onClick={() => handoffCtl?.onDismiss(key)}>不用了</button>
            </div>
          </div>
        );
      })}
      {cards}
    </>
  );
}

function Avatar({ name, initial, color, size = 36, avatar }: { name: string; initial: string; color: string; size?: number; avatar?: string }) {
  return (
    <div
      className={`av${avatar ? ' has-img' : ''}`}
      title={name}
      style={{
        width: size,
        height: size,
        flexBasis: size,
        fontSize: size <= 24 ? 10 : size <= 30 ? 11.5 : 13,
        background: `${color}22`,
        border: `2px solid ${color}`,
        color,
      }}
    >
      {avatar
        ? <img className="av-img" src={avatar} alt="" draggable={false} />
        : (initial || name.slice(0, 1))}
    </div>
  );
}

function memberOf(conv: Conversation | null, id: string | null, agents: Agent[]): Member | Agent | null {
  if (!id) return null;
  const m = conv?.members.find((x) => x.memberId === id);
  if (m) return m;
  return agents.find((a) => a.id === id) ?? null;
}

function loadLocalProfile(): LocalProfile {
  try {
    const raw = localStorage.getItem('sbot.profile');
    if (raw) {
      const p = JSON.parse(raw) as Partial<LocalProfile>;
      if (p.name) {
        return {
          name: String(p.name),
          role: String(p.role ?? ''),
          color: String(p.color ?? '#5B8CFF'),
          initial: String(p.initial ?? String(p.name).slice(0, 1)),
          avatar: p.avatar ? String(p.avatar) : undefined,
          status: p.status === 'busy' || p.status === 'away' ? p.status : 'online',
          sso: p.sso ? String(p.sso) : undefined,
        };
      }
    }
    const savedUser = localStorage.getItem('sbot.userInfo');
    if (savedUser) {
      const u = JSON.parse(savedUser) as { name?: string; role?: string; initial?: string; avatar?: string };
      if (u.name) {
        return {
          name: u.name,
          role: u.role ?? '',
          color: '#5B8CFF',
          initial: u.initial ?? u.name.slice(0, 1),
          avatar: u.avatar ? String(u.avatar) : undefined,
          status: 'online',
        };
      }
    }
  } catch {
    /* ignore */
  }
  return { name: '未知', role: '同事', color: '#5B8CFF', initial: '未', status: 'online' };
}

/** 解析 @ 后面的文件 token：支持 `file.ts`、`file.ts:10`、`file.ts:10-25` */
function parseMentionToken(raw: string): { q: string; start: number | null; end: number | null } {
  const hit = raw.match(/^(.*?)(?::(\d+)(?:-(\d+))?)?$/);
  const q = (hit?.[1] ?? raw).trim();
  const start = hit?.[2] ? Math.max(1, Number(hit[2])) : null;
  let end = hit?.[3] ? Math.max(1, Number(hit[3])) : start;
  if (start !== null && end !== null && end < start) end = start;
  return { q, start, end };
}

function joinWorkspacePath(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  return `${root.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`;
}

const SLASH_COMMANDS: Array<{ name: string; label: string; desc: string }> = [
  { name: 'stop', label: '停止当前回复', desc: '停止正在执行的这一轮（等同点停止按钮）' },
  { name: 'flush', label: '立即发送全部待发送', desc: '把待发送队列里的消息全部立刻发出去' },
  { name: 'clear', label: '清空输入框', desc: '清空输入文字、附件和引用' },
  { name: 'code', label: '打开代码面板', desc: '打开右侧「代码」页签' },
  { name: 'help', label: '打开使用手册', desc: '查看 S-BOT 功能与快捷操作说明' },
];

export default function App() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [humans, setHumans] = useState<HumanInfo[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  /** 每个会话各自的流式回复：两个会话可以同时跑，互不覆盖 */
  const [streamingMap, setStreamingMap] = useState<Record<string, Streaming>>({});
  /** 流式输出缓冲：每 60ms 批量刷新一次，避免每个 token 都触发整页重渲染 */
  const deltaBufferRef = useRef<Record<string, string>>({});
  const deltaTimerRef = useRef<number | null>(null);
  /** 每个会话各自是否在跑：一条会话在回复，不影响去别的会话发消息 */
  const [runningIds, setRunningIds] = useState<string[]>([]);
  const [input, setInput] = useState('');
  /** 每个会话的草稿：切走再切回来不丢 */
  const draftsRef = useRef<Record<string, string>>({});
  /** 每个会话的待发送队列：正在回复时发送先入队，当前轮结束后自动发出 */
  const [queuedMap, setQueuedMap] = useState<Record<string, QueuedMessage[]>>({});
  const queuedRef = useRef<Record<string, QueuedMessage[]>>({});
  const [runtime, setRuntime] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<'chat' | 'home' | 'agents' | 'skills' | 'models' | 'plugins' | 'gitlab' | 'work' | 'tasks' | 'efficiency' | 'lab' | 'servers' | 'network' | 'cloud' | 'settings'>('home');
  /** 消息页默认星域视图；从智能体/任务等入口直接打开会话时自动切回列表视图 */
  const [chatGalaxy, setChatGalaxy] = useState(true);
  const railChatNavRef = useRef(false);
  useEffect(() => {
    if (view !== 'chat') {
      railChatNavRef.current = false;
      return;
    }
    if (railChatNavRef.current) {
      railChatNavRef.current = false;
      return;
    }
    setChatGalaxy(false);
  }, [view]);
  const [homeResetKey, setHomeResetKey] = useState(0);
  /** 首页任务链：AI 拆解 → 拆成任务 → 按步骤顺序派发给智能体 → 用户选择跟踪方式 */
  const [homeChain, setHomeChain] = useState<HomeChainView | null>(null);
  /** 正在后台顺序执行的任务链：防止同一任务链重复启动；删除历史会话时用于停止后续步骤 */
  const chainSaveTimerRef = useRef<number | null>(null);
  const chainSavePendingRef = useRef<HomeChainView | null>(null);
  const chainRunsRef = useRef<Map<string, {
    cancelled: boolean;
    /** 当前运行中的步骤副本：运行期间手动指派/更换智能体时同步修改，下一次循环即可读到 */
    steps?: HomeChainStepView[];
    activeIndex?: number;
    /** 运行期间给已跳过的步骤补指派了智能体，结束后需要再跑一轮 */
    rerun?: boolean;
  }>>(new Map());
  /** 首页陪伴对话：天气、心情等非任务闲聊的简短对话 */
  const [homeCompanion, setHomeCompanion] = useState<HomeCompanionMessage[]>([]);
  /** 首页工作台配置卡片：主题 / RAGFlow / 服务器连接 */
  const [homeAction, setHomeAction] = useState<HomeActionView | null>(null);
  /** 首页历史会话：陪伴对话与任务链都留存，拆完任务后仍可回看 */
  const [homeSessions, setHomeSessions] = useState<HomeSession[]>(() => {
    try {
      const raw = localStorage.getItem(HOME_SESSIONS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr)
        ? arr.filter((s: any) => s && typeof s.id === 'string' && (s.kind === 'chat' || s.kind === 'chain' || s.kind === 'workbench')).slice(0, 30)
        : [];
    } catch {
      return [];
    }
  });
  const [homeCurrentSessionId, setHomeCurrentSessionId] = useState<string | null>(null);
  /** 当前首页会话变化时同步到历史会话并本地持久化 */
  useEffect(() => {
    const sid = homeCurrentSessionId;
    if (!sid) return;
    setHomeSessions((prev) => {
      const existing = prev.find((s) => s.id === sid);
      let entry: HomeSession | null = null;
      if (homeChain && homeChain.id === sid) {
        entry = {
          id: sid,
          kind: 'chain',
          title: homeChain.title || '任务链',
          createdAt: existing?.createdAt ?? homeChain.createdAt,
          updatedAt: Date.now(),
          chain: homeChain,
        };
      } else if (homeCompanion.length > 0) {
        const first = homeCompanion.find((m) => m.role === 'user') ?? homeCompanion[0]!;
        entry = {
          id: sid,
          kind: 'chat',
          title: first.text.replace(/\s+/g, ' ').trim().slice(0, 26) || '陪伴对话',
          createdAt: existing?.createdAt ?? first.at,
          updatedAt: Date.now(),
          companion: homeCompanion,
        };
      }
      if (!entry) return prev;
      return [entry, ...prev.filter((s) => s.id !== sid)].slice(0, 30);
    });
  }, [homeChain, homeCompanion, homeCurrentSessionId]);
  useEffect(() => {
    try { localStorage.setItem(HOME_SESSIONS_KEY, JSON.stringify(homeSessions)); } catch { /* ignore */ }
  }, [homeSessions]);
  /** 启动时从服务端恢复任务链历史（刷新/重启/切换客户端不丢步骤和转派状态） */
  useEffect(() => {
    let cancelled = false;
    void fetchTaskChains().then((chains) => {
      if (cancelled || !Array.isArray(chains) || chains.length === 0) return;
      setHomeSessions((prev) => {
        const map = new Map(prev.map((s) => [s.id, s]));
        for (const raw of chains) {
          const id = String(raw?.id ?? '').trim();
          if (!id || !Array.isArray(raw?.steps)) continue;
          const serverUpdated = Number(raw.updatedAt) || Date.now();
          const chain = { ...(raw as Record<string, any>), id, updatedAt: serverUpdated } as unknown as HomeChainView;
          const existing = map.get(id);
          if (existing?.kind === 'chain' && (existing.updatedAt ?? 0) > serverUpdated) continue;
          map.set(id, {
            id,
            kind: 'chain',
            title: chain.title || '任务链',
            createdAt: chain.createdAt || Date.now(),
            updatedAt: serverUpdated,
            chain,
          });
        }
        return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 50);
      });
    }).catch(() => { /* 拉取失败时继续使用本地历史 */ });
    return () => { cancelled = true; };
  }, []);
  /** 任务链状态变化时防抖保存到服务端；即使紧接着收起任务链，也会把最后状态写入 */
  useEffect(() => {
    const c = homeChain;
    if (!c || c.status === 'planning' || c.id.startsWith('chain_planning_')) return;
    chainSavePendingRef.current = c;
    if (chainSaveTimerRef.current) window.clearTimeout(chainSaveTimerRef.current);
    chainSaveTimerRef.current = window.setTimeout(() => {
      const payload = chainSavePendingRef.current;
      chainSaveTimerRef.current = null;
      if (!payload) return;
      void saveTaskChain({ ...payload, updatedAt: Date.now() }).catch(() => { /* 本地仍保留，网络恢复后下次状态变化再保存 */ });
    }, 300);
  }, [homeChain]);
  /** 左侧菜单顺序（可拖拽调整，本地记忆） */
  const [railOrder, setRailOrder] = useState<RailItemId[]>(loadRailOrder);
  const [railDragId, setRailDragId] = useState<RailItemId | null>(null);
  const [railDrop, setRailDrop] = useState<{ id: RailItemId; after: boolean } | null>(null);
  const railDragMovedRef = useRef(false);
  const railMenuScrollRef = useRef<HTMLDivElement>(null);
  const railPressRef = useRef<{ id: RailItemId; timer: number; dragging: boolean; x: number; y: number } | null>(null);

  /** 菜单图标：轻点正常点击，长按约 0.45 秒后进入抓取状态，再拖动调整顺序 */
  function beginRailPress(e: React.PointerEvent<HTMLSpanElement>, id: RailItemId) {
    if (e.button !== 0) return;
    if (railPressRef.current) window.clearTimeout(railPressRef.current.timer);
    const press = { id, timer: 0, dragging: false, x: e.clientX, y: e.clientY };
    railPressRef.current = press;
    press.timer = window.setTimeout(() => {
      if (railPressRef.current !== press) return;
      press.dragging = true;
      railDragMovedRef.current = true;
      document.body.classList.add('rail-dragging');
      setRailDragId(id);
      const container = railMenuScrollRef.current;
      if (container) setRailDrop(railDropTargetFromY(container, id, press.y));
    }, 450);
    const onMove = (ev: PointerEvent) => {
      if (railPressRef.current !== press) return;
      if (!press.dragging) {
        if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > 6) {
          window.clearTimeout(press.timer);
          press.timer = 0;
        }
        return;
      }
      ev.preventDefault();
      const container = railMenuScrollRef.current;
      if (!container) return;
      const target = railDropTargetFromY(container, id, ev.clientY);
      setRailDrop((prev) => (prev && target && prev.id === target.id && prev.after === target.after ? prev : target));
    };
    const finish = (ev: PointerEvent, cancelled: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (press.timer) window.clearTimeout(press.timer);
      if (railPressRef.current === press) railPressRef.current = null;
      if (!press.dragging) return;
      document.body.classList.remove('rail-dragging');
      if (!cancelled) {
        const container = railMenuScrollRef.current;
        const target = container ? railDropTargetFromY(container, id, ev.clientY) : null;
        if (target && target.id !== id) {
          setRailOrder((prev) => reorderRail(prev, id, target.id, target.after));
        }
      }
      setRailDragId(null);
      setRailDrop(null);
      railDragMovedRef.current = true;
      window.setTimeout(() => { railDragMovedRef.current = false; }, 350);
    };
    const onUp = (ev: PointerEvent) => finish(ev, false);
    const onCancel = (ev: PointerEvent) => finish(ev, true);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }
  useEffect(() => {
    try { localStorage.setItem(RAIL_ORDER_KEY, JSON.stringify(railOrder)); } catch { /* ignore */ }
  }, [railOrder]);
  const [toast, setToast] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; conv: Conversation } | null>(null);
  /** 有新版本时右上角出现的更新入口 */
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null);
  const [updateOpen, setUpdateOpen] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [appVersion, setAppVersion] = useState('');
  const [appChangelog, setAppChangelog] = useState('');
  const [themeMode, setThemeModeState] = useState<ThemeMode>(() => getThemeMode());
  useEffect(() => onThemeChange(setThemeModeState), []);
  function cycleThemeMode() {
    const order: ThemeMode[] = ['dark', 'light', 'system'];
    const next = order[(order.indexOf(getThemeMode()) + 1) % order.length] ?? 'dark';
    setThemeMode(next);
    showToast(`已切换为${next === 'dark' ? '深色' : next === 'light' ? '浅色' : '跟随系统'}主题`);
  }
  const updateCheckAtRef = useRef(0);
  /** 消息级人工反馈（采纳/未采纳），用于智能体效能诊断 */
  const [msgFeedback, setMsgFeedback] = useState<Record<string, 'adopt' | 'reject'>>({});
  /** 哪个会话的执行引擎正在整理记忆（compaction） */
  const [compactingConv, setCompactingConv] = useState<string | null>(null);
  /** 通过服务端实时快照补出来的「正在运行」标记（刷新后用来恢复停止按钮） */
  const liveMarked = useRef<Set<string>>(new Set());
  /** 真人右键菜单（备注） */
  const [humanMenu, setHumanMenu] = useState<{ x: number; y: number; human: { id: string; name: string; remark?: string } } | null>(null);
  const [remarkTarget, setRemarkTarget] = useState<{ id: string; name: string; remark: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  /** 新手漫游式引导：首次使用自动弹出，可随时点标题栏 🧭 重播 */
  const [tourOpen, setTourOpen] = useState(false);
  useEffect(() => {
    if (loading) return;
    try {
      if (localStorage.getItem(ONBOARDING_STORAGE_KEY)) return;
    } catch {
      return;
    }
    const timer = window.setTimeout(() => setTourOpen(true), 650);
    return () => window.clearTimeout(timer);
  }, [loading]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [kbs, setKbs] = useState<KbDataset[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [taskDialog, setTaskDialog] = useState<{ task: Task | null } | null>(null);
  /** 检测到本次执行过程可以生成任务时的建议弹窗 */
  const [taskSuggestions, setTaskSuggestions] = useState<Record<string, { suggestion: TaskSuggestion; rev: number }>>({});
  const taskSuggestionRef = useRef<Record<string, { suggestion: TaskSuggestion; rev: number }>>({});
  const taskSuggestionSeenRef = useRef<Set<string>>(new Set());
  /** 用户关闭/处理过的任务建议（本会话内不再自动弹出） */
  const taskSuggestionDismissedRef = useRef<Set<string>>(new Set());
  const [chatTasksOpen, setChatTasksOpen] = useState(false);
  /** 实验室：新建任务成功后 +1，触发“进门领任务”动画 */
  const [labTaskSignal, setLabTaskSignal] = useState(0);
  /** 实验室人员管理里的“新增成员” → 对话式创建智能体 */
  const [labCoachOpen, setLabCoachOpen] = useState(false);
  const [taskDecisions, setTaskDecisions] = useState<Record<string, 'done' | 'todo'>>({});
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  /** 默认中心地址连不上、且没有单独配置服务端时，提示去设置 */
  const [centerIssue, setCenterIssue] = useState(false);
  /** 手动收起过快捷操作的回复 id */
  const [dismissedQuick, setDismissedQuick] = useState<string | null>(null);
  /** 已同意/忽略的转交卡片（key = messageId:partIndex） */
  const [handoffDone, setHandoffDone] = useState<Set<string>>(new Set());
  const [handoffBusy, setHandoffBusy] = useState<string | null>(null);
  const [p2pInvite, setP2pInvite] = useState<{
    inviteId: string;
    groupId: string;
    title: string;
    hostName: string;
    summary: string;
    memberCount: number;
    expiresAt?: number | null;
    link?: { host: string; port: number; invite: string };
  } | null>(null);
  const [p2pInviteBusy, setP2pInviteBusy] = useState(false);
  const [p2pIncludeAgents, setP2pIncludeAgents] = useState(false);
  const [groupInviteOpen, setGroupInviteOpen] = useState(false);
  const lastJoinLinkRef = useRef<{ url: string; at: number } | null>(null);
  /** 正在接收远端文件时的进度 */
  const [fileJob, setFileJob] = useState<{ jobId: string; name: string; received: number; total: number } | null>(null);
  const [findColleaguesOpen, setFindColleaguesOpen] = useState(false);
  const [inviteExternalOpen, setInviteExternalOpen] = useState(false);
  const [inviteExternalUser, setInviteExternalUser] = useState('');
  const [mmForward, setMmForward] = useState<{ text: string; source: string } | null>(null);
  const [lanPeers, setLanPeers] = useState<LanPeer[]>([]);
  const [manualOpen, setManualOpen] = useState(false);
  const [intro, setIntro] = useState<ChatIntro | null>(null);
  const [introLoading, setIntroLoading] = useState(false);
  const [permissionReq, setPermissionReq] = useState<{
    requestID: string;
    action: string;
    resources: string[];
    agentId: string;
  } | null>(null);
  const [formReq, setFormReq] = useState<{
    formID: string;
    title: string;
    fields: FormField[];
    agentId: string;
  } | null>(null);
  const [pendingInteractions, setPendingInteractions] = useState<PendingInteraction>({ forms: [], permissions: [] });
  const [retrievingAgent, setRetrievingAgent] = useState<string | null>(null);
  const [selectedCitation, setSelectedCitation] = useState<{ n: number; kb: string; doc: string; score: number; text: string } | null>(null);
  const [workflowRun, setWorkflowRun] = useState<{
    runId: string;
    conversationId: string;
    graph: GroupWorkflow;
    currentNodeId?: string;
  } | null>(null);
  const [workflowApproval, setWorkflowApproval] = useState<{ runId: string; nodeId: string; title: string; nodeLabel: string } | null>(null);
  const [workflowEditor, setWorkflowEditor] = useState<{ conversationId: string; graph: GroupWorkflow } | null>(null);
  const [workflowCoach, setWorkflowCoach] = useState<{ conversationId: string; agents: Agent[] } | null>(null);
  const [ocSetup, setOcSetup] = useState<{ url: string; busy: boolean; error?: string } | null>(null);
  const [confirmState, setConfirmState] = useState<{ title: string; message: string; danger?: boolean; onConfirm: () => void } | null>(null);
  const [unread, setUnread] = useState<Record<string, number>>({});
  const activeIdRef = useRef<string | null>(null);
  /** 正在跑的会话 id 集合（同步读，给事件回调/发送判断用） */
  const runningIdsRef = useRef<Set<string>>(new Set());
  /** 每个会话自己的中断句柄：多会话可以同时在跑 */
  const abortMap = useRef<Map<string, AbortController>>(new Map());
  const agentsRef = useRef<Agent[]>([]);
  const conversationsRef = useRef<Conversation[]>([]);
  const [draggingMember, setDraggingMember] = useState<MemberPayload | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [chatDrop, setChatDrop] = useState(false);
  /** 文件夹拖到聊天区：提示松开绑定代码目录 */
  const [dirDrop, setDirDrop] = useState(false);
  const [humanWait, setHumanWait] = useState<{
    runId: string;
    conversationId: string;
    humanId: string;
    name: string;
    role: string;
    color: string;
    seconds: number;
    deadline: number;
  } | null>(null);
  const [waitLeft, setWaitLeft] = useState(0);
  const [waitReply, setWaitReply] = useState('');
  const [waitBusy, setWaitBusy] = useState(false);
  const [user, setUser] = useState<{ id?: string; name: string; role: string; initial: string } | null>(null);
  const [profile, setProfile] = useState<LocalProfile>(loadLocalProfile);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  /** 输入框内的文件卡片弹出文件列表 */
  const [filesOpen, setFilesOpen] = useState(false);
  /** 从代码面板拖过来的文件引用（绝对路径，发给智能体让它自己读） */
  const [fileRefs, setFileRefs] = useState<Array<{ path: string; name: string; size?: number }>>([]);
  /** 从编辑器复制出来的代码行片段（粘贴到输入框时生成） */
  const [lineRefs, setLineRefs] = useState<Array<{ path: string; name: string; start: number; end: number; text: string }>>([]);
  /** 绑定目录后要求代码面板自动打开的文件（绝对路径） */
  const [openHint, setOpenHint] = useState<{ convId: string; path: string; line?: number; at?: number } | null>(null);
  const [mention, setMention] = useState<string | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  /** @ 文件搜索候选（当前会话绑定工作区） */
  const [mentionFiles, setMentionFiles] = useState<WorkspaceEntry[]>([]);
  const [mentionFilesLoading, setMentionFilesLoading] = useState(false);
  const mentionFileSeq = useRef(0);
  const workspaceRootRef = useRef<Record<string, string>>({});
  /** / 命令菜单 */
  const [slash, setSlash] = useState<string | null>(null);
  const [slashIndex, setSlashIndex] = useState(0);
  /** 队列项编辑 / 拖动排序状态 */
  const [queueEdit, setQueueEdit] = useState<{ convId: string; id: string; text: string } | null>(null);
  const [queueDrag, setQueueDrag] = useState<{ convId: string; id: string } | null>(null);
  /** 全局搜索跳转到某条消息时，等消息加载完再滚动定位 */
  const [pendingJump, setPendingJump] = useState<string | null>(null);
  const pendingJumpFetched = useRef<string | null>(null);
  /** 导出 / 分享会话弹窗 */
  const [shareTarget, setShareTarget] = useState<Conversation | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const emojiWrapRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!emojiOpen) return;
    const onDown = (e: MouseEvent) => {
      if (emojiWrapRef.current && !emojiWrapRef.current.contains(e.target as Node)) setEmojiOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setEmojiOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [emojiOpen]);

  /** 输入框空闲彩蛋：长时间无操作后结冰，小人跑出来打冰球 */
  const [idlePhase, setIdlePhase] = useState<IdlePhase>('awake');
  const canIdleHockey = view === 'chat'
    && !!activeId
    && input === ''
    && attachments.length === 0
    && fileRefs.length === 0
    && lineRefs.length === 0
    && !emojiOpen
    && mention === null
    && slash === null
    && !dragOver
    && !queueEdit
    && !queueDrag
    && !humanWait
    && (queuedMap[activeId]?.length ?? 0) === 0;
  useEffect(() => {
    if (!canIdleHockey) {
      setIdlePhase('awake');
      return;
    }
    const rawMs = Number(localStorage.getItem('sbot.idleHockeyMs'));
    const idleMs = Number.isFinite(rawMs) && rawMs >= 500 ? rawMs : 5_000;
    let phase: IdlePhase = 'awake';
    let idleTimer = 0;
    let stageTimer = 0;
    let thawTimer = 0;
    let lastActivity = Date.now();
    let moveAt = 0;
    const setPhase = (next: IdlePhase) => {
      phase = next;
      setIdlePhase(next);
    };
    const clearTimers = () => {
      window.clearTimeout(idleTimer);
      window.clearTimeout(stageTimer);
      window.clearTimeout(thawTimer);
    };
    const schedule = (delay = idleMs) => {
      window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        if (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus())) {
          lastActivity = Date.now();
          schedule();
          return;
        }
        if (document.querySelector('.overlay, .drawer-overlay, .ctx-menu')) {
          lastActivity = Date.now();
          schedule();
          return;
        }
        const remain = idleMs - (Date.now() - lastActivity);
        if (remain > 60) {
          schedule(remain);
          return;
        }
        if (phase !== 'awake') return;
        setPhase('freezing');
        stageTimer = window.setTimeout(() => {
          if (phase === 'freezing') setPhase('playing');
        }, 900);
      }, delay);
    };
    const thaw = () => {
      lastActivity = Date.now();
      if (phase === 'awake' || phase === 'thawing') return;
      window.clearTimeout(idleTimer);
      window.clearTimeout(stageTimer);
      window.clearTimeout(thawTimer);
      setPhase('thawing');
      thawTimer = window.setTimeout(() => {
        if (phase === 'thawing') {
          setPhase('awake');
          schedule();
        }
      }, 320);
    };
    const onActivity = () => {
      if (phase === 'awake') {
        lastActivity = Date.now();
        return;
      }
      thaw();
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        const now = Date.now();
        if (now - moveAt < 240) return;
        moveAt = now;
      }
      onActivity();
    };
    const onAway = () => {
      lastActivity = Date.now();
      if (phase !== 'awake') thaw();
    };

    setPhase('awake');
    lastActivity = Date.now();
    schedule();
    window.addEventListener('pointerdown', onActivity, { passive: true });
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });
    window.addEventListener('wheel', onActivity, { passive: true });
    window.addEventListener('touchstart', onActivity, { passive: true });
    window.addEventListener('focusin', onActivity, { passive: true });
    window.addEventListener('blur', onAway);
    document.addEventListener('visibilitychange', onAway);
    return () => {
      clearTimers();
      window.removeEventListener('pointerdown', onActivity);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('keydown', onActivity);
      window.removeEventListener('wheel', onActivity);
      window.removeEventListener('touchstart', onActivity);
      window.removeEventListener('focusin', onActivity);
      window.removeEventListener('blur', onAway);
      document.removeEventListener('visibilitychange', onAway);
    };
  }, [canIdleHockey]);
  const [searchQuery, setSearchQuery] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);
  const senderRef = useRef<React.ComponentRef<typeof Sender> | null>(null);
  const getComposerInput = () => senderRef.current?.inputElement as HTMLTextAreaElement | null | undefined;

  /** 文件接收任务的等待者：jobId -> resolve/reject（结果由全局 SSE 事件回来） */
  const pullWaiters = useRef(new Map<string, {
    resolve: (v: { id: string; name: string; size: number; path: string }) => void;
    reject: (e: Error) => void;
  }>());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const msgWrapRef = useRef<HTMLDivElement | null>(null);
  /** 用户是否停留在底部：是的话新消息自动跟随，否则不打扰阅读 */
  const stickBottom = useRef(true);
  /** 是否已经滚到底（控制右下角「回到底部」按钮） */
  const [atBottom, setAtBottom] = useState(true);
  /** 手动离线：不发心跳、别人看不到我在线 */
  const [presenceOffline, setPresenceOffline] = useState(false);
  /** 消息中心（GitLab + 中心公告）：tick 变化时页面重新拉取；unread 用于侧栏红点 */
  const [messageTick, setMessageTick] = useState(0);
  const [messageUnread, setMessageUnread] = useState(0);
  /** 已经定位过底部的会话（消息加载完成后再定位，避免 activeId 早就设置好但消息晚到） */
  const positionedConv = useRef<string | null>(null);
  /** 屏幕够宽时，在左侧空白处显示对话目录 */
  /** 目录里搜索 */
  const [outlineQuery, setOutlineQuery] = useState('');
  /** 目录面板是否展开（收起后右侧留一个竖条） */
  const [outlineOpen, setOutlineOpen] = useState(true);
  const [outlineActive, setOutlineActive] = useState<string | null>(null);
  /** 右侧面板页签：对话目录 / 代码 */
  const [dockTab, setDockTab] = useState<'outline' | 'code'>('outline');
  /** 只有在用户第一次切到「代码」页签后才挂载 CodePanel/Monaco，之后切回目录保持实例减少重建卡顿 */
  const [codeMounted, setCodeMounted] = useState(false);
  useEffect(() => {
    if (dockTab === 'code') setCodeMounted(true);
  }, [dockTab]);
  /** SSE 回调里读取当前面板状态：用户手动收起代码面板后本轮不再自动弹出 */
  const codeManualClosedRef = useRef(false);
  const outlineOpenRef = useRef(outlineOpen);
  const dockTabRef = useRef(dockTab);
  useEffect(() => { outlineOpenRef.current = outlineOpen; }, [outlineOpen]);
  useEffect(() => { dockTabRef.current = dockTab; }, [dockTab]);
  /** 代码面板宽度：null 表示默认占聊天区域一半，手动拖动后为固定像素宽度 */
  const [codeDockWidth, setCodeDockWidth] = useState<number | null>(null);
  /** 代码面板放大占满整个 S-BOT 窗口 */
  const [codeMax, setCodeMax] = useState(false);
  /** Mattermost 单点登录流程是否正在进行（防止重复弹浏览器） */
  const mmSsoBusyRef = useRef(false);
  /** 代码目录变化时 +1，让代码面板重新挂载 */
  const [wsVersion, setWsVersion] = useState(0);
  /** 输入框高度：右侧面板底部要跟它保持和顶部一样的间距 */
  const composerRef = useRef<HTMLElement | null>(null);
  const composerRo = useRef<ResizeObserver | null>(null);

  const active = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId],
  );
  const aiCount = active ? active.members.filter((m) => m.memberType === 'agent').length : 0;
  const humanCount = active ? active.members.length - aiCount : 0;
  /** 私聊里指派给这个智能体、还没完成的任务 */
  const dmAgent = active?.type === 'dm' ? active.members.find((m) => m.memberType === 'agent') : null;
  const dmAgentTasks = dmAgent
    ? tasks.filter((t) => t.assigneeId === dmAgent.memberId && t.status !== 'done')
    : [];
  /** 顶栏任务气泡：本会话的任务 + 私聊里指派给这个智能体的任务 */
  const headerTasks = active
    ? tasks.filter((t) => t.conversationId === active.id || (!!dmAgent && t.assigneeId === dmAgent.memberId))
    : [];
  /** 最后一条智能体回复：快捷操作只挂在它下面 */
  const lastAgentMsgId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.authorType === 'agent' && m.role === 'assistant' && m.status === 'done') return m.id;
    }
    return null;
  }, [messages]);

  const handoffCtl = {
    done: handoffDone,
    busy: handoffBusy,
    onAccept: (m: Message, part: any, candidate: any, key: string) => { void acceptHandoff(m, part, candidate, key); },
    onDismiss: (key: string) => dismissHandoff(key),
  };
  /** 当前会话是不是跨机 P2P：只有这种会话才需要把附件传到本机文件中心 */
  const p2pActive = !!(active && (active.p2pGroupId || active.p2pHostId));
  const filePercent = fileJob && fileJob.total > 0
    ? Math.min(100, Math.round((fileJob.received / fileJob.total) * 100))
    : 0;
  /** 当前会话是否正在跑（其它会话在跑不影响这里） */
  const isRunning = !!activeId && runningIds.includes(activeId);
  /** 当前会话的流式内容（别的会话在流不显示） */
  const streaming = activeId ? (streamingMap[activeId] ?? null) : null;
  /** 长会话消息窗口：默认只挂载最近 120 条，向上可分批加载更早消息 */
  const [messageLimit, setMessageLimit] = useState(120);
  const visibleMessages = useMemo(
    () => (messages.length > messageLimit ? messages.slice(-messageLimit) : messages),
    [messages, messageLimit],
  );
  useEffect(() => {
    setMessageLimit(120);
  }, [activeId]);
  useEffect(() => {
    if (!pendingJump) return;
    const idx = messages.findIndex((m) => m.id === pendingJump);
    if (idx >= 0 && idx < messages.length - messageLimit) {
      setMessageLimit(Math.min(messages.length, messages.length - idx + 20));
    }
  }, [pendingJump, messages, messageLimit]);
  function flushStreamDeltas() {
    const buf = deltaBufferRef.current;
    deltaBufferRef.current = {};
    if (!Object.keys(buf).length) return;
    setStreamingMap((m) => {
      let changed = false;
      const next = { ...m };
      for (const [cid, text] of Object.entries(buf)) {
        const cur = next[cid];
        if (!cur) continue;
        next[cid] = { ...cur, text: cur.text + text };
        changed = true;
      }
      return changed ? next : m;
    });
  }

  function queueStreamDelta(convId: string, delta: string) {
    deltaBufferRef.current[convId] = (deltaBufferRef.current[convId] ?? '') + delta;
    if (deltaTimerRef.current != null) return;
    deltaTimerRef.current = window.setTimeout(() => {
      deltaTimerRef.current = null;
      flushStreamDeltas();
    }, 60);
  }

  function clearStreamDelta(convId: string) {
    delete deltaBufferRef.current[convId];
  }

  function markRunning(id: string, on: boolean) {
    const set = runningIdsRef.current;
    if (on) set.add(id);
    else set.delete(id);
    setRunningIds([...set]);
  }
  /** 清掉某个会话的流式回复（不影响别的会话） */
  function clearStreaming(convId: string) {
    clearStreamDelta(convId);
    setStreamingMap((m) => {
      if (!m[convId]) return m;
      const next = { ...m };
      delete next[convId];
      return next;
    });
  }
  /** 用户回答/取消了提问：把「正在提问」的工具状态收起来，避免界面一直停在提问中 */
  function finishQuestionTools(convId?: string) {
    const cid = convId ?? activeIdRef.current;
    if (!cid) return;
    setStreamingMap((m) => {
      const cur = m[cid];
      if (!cur || !cur.tools.some((t) => t.status === 'running' && t.name === 'question')) return m;
      return {
        ...m,
        [cid]: {
          ...cur,
          tools: cur.tools.map((t) => (t.status === 'running' && t.name === 'question' ? { ...t, status: 'ok' as const } : t)),
        },
      };
    });
  }
  // 已确认过的任务在刷新后仍保持卡片状态（不需要本地记忆）
  const decidedTasks = useMemo(() => {
    const map: Record<string, 'done' | 'todo'> = { ...taskDecisions };
    for (const t of tasks) {
      if (t.status === 'done' && !map[t.id]) map[t.id] = 'done';
    }
    return map;
  }, [taskDecisions, tasks]);

  // 离开群聊（切页 / 换会话）时收起群设置抽屉
  useEffect(() => {
    setDrawerOpen(false);
    setSearchOpen(false);
  }, [view, activeId]);

  useEffect(() => {
    activeIdRef.current = activeId;
    if (activeId) {
      setUnread((prev) => (prev[activeId] ? { ...prev, [activeId]: 0 } : prev));
    }
  }, [activeId]);

  // 让 EventSource 回调里能拿到最新的智能体/会话列表（避免闭包拿到初始空数组）
  useEffect(() => {
    agentsRef.current = agents;
  }, [agents]);
  useEffect(() => {
    conversationsRef.current = conversations;
  }, [conversations]);

  // 服务端推送：别的客户端发消息 / 任务变化时刷新
  useEffect(() => {
    const es = new EventSource(apiUrl('/api/events'));
    // 断线重连后补拉一次，避免服务端重启期间漏掉的消息（比如 P2P 触发跑出来的回复）
    es.onopen = () => {
      void refreshConversations();
      const cid = activeIdRef.current;
      if (cid) void fetchMessages(cid).then(setMessages).catch(() => {});
    };
    const onEvent = (ev: MessageEvent) => {
      try {
        const e = JSON.parse(ev.data) as { type: string; conversationId?: string; data?: any };
        if (e.type === 'message' && e.data) {
          const p = e.data as {
            id?: string;
            conversationId: string;
            authorType: string;
            authorId?: string | null;
            authorName?: string | null;
            authorColor?: string | null;
            authorInitial?: string | null;
            role?: Message['role'];
            text?: string;
            parts?: unknown[];
            createdAt?: number;
          };
          if (p.conversationId !== activeIdRef.current && (p.authorType === 'agent' || p.authorType === 'human')) {
            setUnread((prev) => ({ ...prev, [p.conversationId]: (prev[p.conversationId] ?? 0) + 1 }));
          }
          // 收到别人（同事/其他端的智能体）的消息：弹桌面提醒。
          // 自己的 run 已在 message.end 里提醒，这里用「该会话是否在跑」排除，避免重复弹。
          const incoming = p.authorType === 'agent' || p.authorType === 'human';
          const ownHuman = p.authorType === 'human' && !!p.authorId && p.authorId === localStorage.getItem('sbot.user');
          const targetConv = conversationsRef.current.find((c) => c.id === p.conversationId);
          if (incoming && !ownHuman && !targetConv?.muted && !runningIdsRef.current.has(p.conversationId)) {
            const who = p.authorType === 'agent'
              ? (agentsRef.current.find((a) => a.id === p.authorId)?.name ?? '智能体')
              : (p.authorName ?? '同事');
            const where = targetConv?.title ?? 'S-BOT';
            notifyDesktop(`${who} · ${where}`, (p.text ?? '').slice(0, 90));
          }
          if (p.conversationId === activeIdRef.current && !runningIdsRef.current.has(p.conversationId)) {
            void fetchMessages(p.conversationId).then(setMessages).catch(() => {});
          } else if (
            p.conversationId === activeIdRef.current &&
            p.authorType === 'human' &&
            p.authorId &&
            p.authorId !== localStorage.getItem('sbot.user')
          ) {
            // 软等待/模拟真人回复：run 还在进行时也把这条消息插进来
            setMessages((prev) => {
              if (!p.id || prev.some((m) => m.id === p.id)) return prev;
              return [
                ...prev,
                {
                  id: p.id,
                  conversationId: p.conversationId,
                  authorType: 'human',
                  authorId: p.authorId,
                  authorName: p.authorName ?? null,
                  authorColor: p.authorColor ?? null,
                  authorInitial: p.authorInitial ?? null,
                  role: p.role ?? 'user',
                  text: p.text ?? '',
                  parts: Array.isArray(p.parts) ? p.parts : [],
                  modelId: null,
                  status: 'done',
                  createdAt: p.createdAt ?? Date.now(),
                } as Message,
              ];
            });
          }
          void refreshConversations();
          // 新同事（例如 Mattermost 同步过来的私聊发送人）第一次出现时，刷新同事列表
          if (p.authorType === 'human') void fetchHumans().then(setHumans).catch(() => {});
        } else if (e.type === 'task') {
          void refreshTasks();
        } else if (e.type === 'presence') {
          void fetchHumans().then(setHumans).catch(() => {});
        } else if (e.type === 'agents') {
          void fetchAgents().then(setAgents).catch(() => {});
        } else if (e.type === 'gitlab' || e.type === 'messages') {
          setMessageTick((t) => t + 1);
          void fetchMessageStatus().then((s) => setMessageUnread(s.unread)).catch(() => {});
        } else if (e.type === 'efficiency') {
          window.dispatchEvent(new Event('sbot:efficiency-refresh'));
        } else if (e.type === 'workspace.changed') {
          // 智能体改完文件：自动打开代码面板并定位到刚刚改动的文件（拖入目录时不再默认打开面板）
          const cid = e.conversationId;
          const p = (e.data ?? {}) as { file?: string; name?: string };
          if (!cid || cid !== activeIdRef.current || codeManualClosedRef.current) return;
          if (p.file) setOpenHint({ convId: cid, path: p.file, at: Date.now() });
          // AI 开始编码时，代码面板默认占聊天区域一半宽度
          setCodeDockWidth(null);
          setDockTab('code');
          setOutlineOpen(true);
        } else if (e.type === 'human.wait') {
          const p = e.data as { runId: string; conversationId: string; humanId: string; name: string; role: string; color: string; seconds: number };
          setHumanWait({
            runId: p.runId,
            conversationId: p.conversationId,
            humanId: p.humanId,
            name: p.name,
            role: p.role,
            color: p.color,
            seconds: p.seconds,
            deadline: Date.now() + p.seconds * 1000,
          });
          setWaitReply('');
        } else if (e.type === 'form.ask') {
          const p = e.data as { formID: string; title: string; fields?: FormField[]; agentId: string };
          setFormReq({ formID: p.formID, title: p.title, fields: Array.isArray(p.fields) ? p.fields : [], agentId: p.agentId });
          const who = agents.find((a) => a.id === p.agentId)?.name ?? '智能体';
          notifyDesktop(`${who} · 需要你确认`, '有表单待填写，切回 S-BOT 处理');
        } else if (e.type === 'permission.ask') {
          const p = e.data as { requestID: string; action: string; resources: string[]; agentId: string };
          setPermissionReq({ requestID: p.requestID, action: p.action, resources: p.resources, agentId: p.agentId });
          const who = agents.find((a) => a.id === p.agentId)?.name ?? '智能体';
          notifyDesktop(`${who} · 需要你确认`, '有权限申请待审批，切回 S-BOT 处理');
        } else if (e.type === 'form.resolved') {
          const p = e.data as { formID: string };
          setFormReq((cur) => (cur?.formID === p.formID ? null : cur));
        } else if (e.type === 'permission.resolved') {
          const p = e.data as { requestID: string };
          setPermissionReq((cur) => (cur?.requestID === p.requestID ? null : cur));
        } else if (e.type === 'human.resume') {
          const p = e.data as { runId: string };
          setHumanWait((cur) => (cur?.runId === p.runId ? null : cur));
        } else if (e.type === 'p2p.invite') {
          const p = e.data as { inviteId: string; groupId: string; title: string; hostName: string; summary: string; memberCount: number };
          setP2pInvite({
            inviteId: p.inviteId,
            groupId: p.groupId,
            title: p.title,
            hostName: p.hostName,
            summary: p.summary,
            memberCount: p.memberCount,
          });
          setP2pIncludeAgents(false);
          // 被拉进群时右下角弹提醒
          notifyDesktop('群聊邀请', `${p.hostName} 邀请你加入「${p.title}」`);
        } else if (e.type === 'file.progress') {
          const p = e.data as { jobId: string; name: string; received: number; total: number };
          setFileJob((cur) => (cur && cur.jobId === p.jobId
            ? { ...cur, received: p.received, total: p.total || cur.total }
            : cur));
        } else if (e.type === 'file.done') {
          const p = e.data as { jobId: string; id: string; name: string; size: number; path: string };
          const waiter = pullWaiters.current.get(p.jobId);
          pullWaiters.current.delete(p.jobId);
          waiter?.resolve({ id: p.id, name: p.name, size: p.size, path: p.path });
        } else if (e.type === 'file.failed') {
          const p = e.data as { jobId: string; error: string };
          const waiter = pullWaiters.current.get(p.jobId);
          pullWaiters.current.delete(p.jobId);
          waiter?.reject(new Error(p.error || '接收失败'));
        }
      } catch {
        /* ignore */
      }
    };
    es.addEventListener('message', onEvent);
    es.addEventListener('task', onEvent);
    es.addEventListener('presence', onEvent);
    es.addEventListener('agents', onEvent);
    es.addEventListener('gitlab', onEvent);
    es.addEventListener('messages', onEvent);
    es.addEventListener('efficiency', onEvent);
    es.addEventListener('workspace.changed', onEvent);
    es.addEventListener('human.wait', onEvent);
    es.addEventListener('human.resume', onEvent);
    es.addEventListener('form.ask', onEvent);
    es.addEventListener('permission.ask', onEvent);
    es.addEventListener('form.resolved', onEvent);
    es.addEventListener('permission.resolved', onEvent);
    es.addEventListener('p2p.invite', onEvent);
    es.addEventListener('file.progress', onEvent);
    es.addEventListener('file.done', onEvent);
    es.addEventListener('file.failed', onEvent);
    return () => es.close();
  }, []);

  // 处理 sbot:// 深链（例如 Mattermost 群邀请落地页唤起的加入链接）
  useEffect(() => {
    const sbot = (window as unknown as {
      sbot?: {
        onDeepLink?: (cb: (url: string) => void) => () => void;
        consumeDeepLink?: () => Promise<string | null>;
      };
    }).sbot;
    if (!sbot?.onDeepLink) return;
    let disposed = false;

    const handle = async (rawUrl: string) => {
      const raw = String(rawUrl ?? '').trim();
      if (!raw) return;
      let parsed: URL;
      try {
        parsed = new URL(raw);
      } catch {
        showToast('无法识别的群邀请链接');
        return;
      }
      if (parsed.protocol !== 'sbot:') return;
      const invite = parsed.searchParams.get('invite') ?? '';
      const host = parsed.searchParams.get('host') ?? '';
      const port = Number(parsed.searchParams.get('port') ?? 0);
      if (!invite || !host || !Number.isFinite(port) || port <= 0) {
        showToast('群邀请链接不完整，请重新向发起人获取');
        return;
      }
      const now = Date.now();
      if (lastJoinLinkRef.current && lastJoinLinkRef.current.url === raw && now - lastJoinLinkRef.current.at < 3000) return;
      lastJoinLinkRef.current = { url: raw, at: now };
      try {
        const info = await fetchP2PLinkInviteInfo({ host, port, invite });
        if (disposed) return;
        setP2pInvite({
          inviteId: '',
          groupId: '',
          title: info.title,
          hostName: info.hostName,
          summary: info.summary,
          memberCount: info.memberCount,
          expiresAt: info.expiresAt,
          link: { host, port, invite },
        });
        setP2pIncludeAgents(false);
        notifyDesktop('群聊邀请', `${info.hostName} 邀请你加入「${info.title}」`);
      } catch (e) {
        showToast(String((e as Error)?.message ?? e));
      }
    };

    const off = sbot.onDeepLink((url) => {
      void handle(url);
      void sbot.consumeDeepLink?.();
    });
    void sbot.consumeDeepLink?.().then((url) => {
      if (url && !disposed) void handle(url);
    });
    return () => {
      disposed = true;
      off?.();
    };
  }, []);

  // 启动时补拉还没处理的提问 / 审批；运行中定时补拉，避免错过推送后卡在"正在提问"
  useEffect(() => {
    const sync = () => {
      void fetchPendingInteractions()
        .then((p) => {
          setPendingInteractions({ forms: Array.isArray(p.forms) ? p.forms : [], permissions: Array.isArray(p.permissions) ? p.permissions : [] });
          const f = p.forms[0];
          if (f) {
            setFormReq((cur) => cur ?? { formID: f.formID, title: f.title, fields: Array.isArray(f.fields) ? f.fields : [], agentId: f.agentId });
          }
          const perm = p.permissions[0];
          if (perm) {
            setPermissionReq((cur) => cur ?? { requestID: perm.requestID, action: perm.action, resources: perm.resources, agentId: perm.agentId });
          }
        })
        .catch(() => { /* ignore */ });
    };
    sync();
    const timer = window.setInterval(sync, 4000);
    return () => window.clearInterval(timer);
  }, []);

  // 默认中心连不上且没有单独配置服务端时，侧栏提示去设置
  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const r = await fetch('/api/sbot/report-status');
        const j = (await r.json()) as { data?: { explicit?: boolean; lastError?: string } };
        if (!alive) return;
        setCenterIssue(!!j.data?.lastError && !j.data?.explicit);
      } catch { /* ignore */ }
    };
    void check();
    const timer = window.setInterval(check, 15000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  // 当前客户端版本号 + 升级后首次启动提示
  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.appInfo) return;
    let alive = true;
    void sbot.appInfo()
      .then((info: { version?: string; changelog?: string } | undefined) => {
        if (!alive || !info?.version) return;
        setAppVersion(info.version);
        if (typeof info.changelog === 'string') setAppChangelog(info.changelog);
        try {
          const seen = localStorage.getItem('sbot.app.lastVersion');
          if (seen && seen !== info.version) showToast(`已升级到 v${info.version}`);
          if (seen !== info.version) localStorage.setItem('sbot.app.lastVersion', info.version);
        } catch { /* ignore */ }
      })
      .catch(() => { /* 老版本没有这个接口 */ });
    return () => { alive = false; };
  }, []);

  // 启动检查 + 每 30 分钟复查 + 窗口重新聚焦时复查；有新版自动弹窗（同一版本每天只自动弹一次）
  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.checkUpdate) return;
    let cancelled = false;
    const todayKey = () => {
      const d = new Date();
      return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    };
    const run = async (minIntervalMs = 0) => {
      if (cancelled) return;
      if (minIntervalMs && Date.now() - updateCheckAtRef.current < minIntervalMs) return;
      updateCheckAtRef.current = Date.now();
      try {
        const r = (await sbot.checkUpdate()) as UpdateInfo | undefined;
        if (cancelled || !r || r.error) return;
        if (r.hasUpdate) {
          setUpdateInfo(r);
          let dismissed = '';
          try { dismissed = localStorage.getItem('sbot.update.dismissed') ?? ''; } catch { /* ignore */ }
          if (dismissed !== `${r.latest}@${todayKey()}`) setUpdateOpen(true);
        } else {
          setUpdateInfo((prev) => (prev?.hasUpdate ? prev : null));
        }
      } catch { /* 内网不通就静默 */ }
    };
    void run();
    const timer = window.setInterval(() => { void run(); }, 30 * 60 * 1000);
    const onFocus = () => { void run(5 * 60 * 1000); };
    window.addEventListener('focus', onFocus);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  // 设置页手动检查到新版本时，直接打开右上角的更新弹窗
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as UpdateInfo | undefined;
      if (detail?.hasUpdate) {
        setUpdateInfo(detail);
        setUpdateOpen(true);
      }
    };
    window.addEventListener('sbot:update-available', handler);
    return () => window.removeEventListener('sbot:update-available', handler);
  }, []);

  // 空会话第一次进入：拉开场白和推荐问题；有历史时同一份问题显示在输入框上方
  useEffect(() => {
    setIntro(null);
    if (loading || !activeId) {
      setIntroLoading(false);
      return;
    }
    let cancelled = false;
    setIntroLoading(true);
    fetchIntro(activeId)
      .then((d) => { if (!cancelled) setIntro(d); })
      .catch(() => {
        if (cancelled) return;
        const conv = conversations.find((c) => c.id === activeId);
        if (conv) {
          setIntro({
            kind: conv.type === 'dm' ? 'dm' : 'group',
            title: conv.title,
            greeting: conv.type === 'dm'
              ? `Hi，我是${conv.title}。有什么想让我帮你做的，直接说就行。`
              : `Hi，我们是「${conv.title}」团队。把目标丢进来，我们分头推进。`,
            suggestions: [],
          });
        }
      })
      .finally(() => { if (!cancelled) setIntroLoading(false); });
    return () => { cancelled = true; };
  }, [activeId, loading]);

  // 审批卡片 60 秒没点 → 自动关闭（服务端也会按拒绝处理）
  useEffect(() => {
    if (!permissionReq) return;
    const timer = window.setTimeout(() => {
      setPermissionReq(null);
      showToast('审批超时，已按拒绝处理');
    }, 62000);
    return () => window.clearTimeout(timer);
  }, [permissionReq]);

  // 登录后每 30 秒报一次在线，别的客户端就能看到「真人在线」；手动离线时不发
  useEffect(() => {
    if (!user?.id || presenceOffline) return;
    let alive = true;
    const tick = () => { if (alive) void heartbeatPresence().catch(() => {}); };
    tick();
    const timer = window.setInterval(tick, 30000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [user?.id, presenceOffline]);

  // 启动时恢复 Mattermost 单点登录会话；未登录但配置了 OAuth 时自动发起单点登录
  useEffect(() => {
    let alive = true;
    void (async () => {
      const token = localStorage.getItem('sbot.authToken');
      if (token) {
        const me = await fetchMattermostMe().catch(() => null);
        if (!alive) return;
        if (me) {
          applyMattermostUser(me.user, token, me.mattermost, { silent: true });
          return;
        }
        try { localStorage.removeItem('sbot.authToken'); } catch { /* ignore */ }
      }
      const s = await fetchSettings().catch(() => null);
      if (!alive || !s) return;
      const canSso = !!s.mattermostUrl?.trim() && !!s.mattermostClientId?.trim() && !!s.mattermostClientSecret?.trim();
      if (!canSso) return;
      if (sessionStorage.getItem('sbot.mmAutoTried') === '1') return;
      sessionStorage.setItem('sbot.mmAutoTried', '1');
      void startMattermostSsoLogin();
    })();
    return () => { alive = false; };
  }, []);

  // 启动时读取上次的在线状态设置
  useEffect(() => {
    void fetchSettings()
      .then((s) => setPresenceOffline(s.presenceOffline === true))
      .catch(() => { /* ignore */ });
  }, []);

  // 消息中心未读数（GitLab + 中心公告）：进页面/定时刷新（SSE 事件也会推）
  useEffect(() => {
    const tick = () => void fetchMessageStatus().then((s) => setMessageUnread(s.unread)).catch(() => {});
    tick();
    const timer = window.setInterval(tick, 30000);
    return () => window.clearInterval(timer);
  }, []);

  async function togglePresence() {
    const next = !presenceOffline;
    setPresenceOffline(next);
    try {
      await setPresenceOfflineApi(next);
      showToast(next ? '已设为离线：别人看不到你在线' : '已恢复在线');
    } catch (e) {
      setPresenceOffline(!next);
      showToast(String((e as Error).message ?? e));
    }
  }

  // 把当前本地身份广播到局域网，其他 S-BOT 客户端会自动发现
  useEffect(() => {
    void setLanIdentity({
      name: profile.name,
      role: profile.role,
      color: profile.color,
      initial: profile.initial,
    }).catch(() => {});
  }, [profile.name, profile.role, profile.color, profile.initial]);

  // 轮询局域网里自动发现的同事，显示到消息列表
  useEffect(() => {
    let alive = true;
    const load = () => {
      void fetchLanPeers()
        .then((list) => { if (alive) setLanPeers(list); })
        .catch(() => { /* 本地服务不支持时忽略 */ });
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // 软等待倒计时
  useEffect(() => {
    if (!humanWait) {
      setWaitLeft(0);
      return;
    }
    const tick = () => setWaitLeft(Math.max(0, Math.ceil((humanWait.deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [humanWait]);

  // 托盘退出时中断所有正在跑的会话
  useEffect(() => {
    const sbot = (window as any).sbot;
    if (!sbot?.onAbort) return;
    return sbot.onAbort(() => {
      for (const ctl of abortMap.current.values()) ctl.abort();
      abortMap.current.clear();
      runningIdsRef.current.clear();
      setRunningIds([]);
      setStreamingMap({});
    });
  }, []);

  // 点 X 关闭窗口时，主进程直接缩到托盘，这里收到通知后弹一个左下角提示
  useEffect(() => {
    const sbot = (window as any).sbot;
    if (!sbot?.onMinimizedToTray) return;
    return sbot.onMinimizedToTray(() => {
      notifyDesktop('已缩小到托盘', 'S-BOT 仍在后台运行，点托盘图标可重新打开');
    });
  }, []);

  // GSAP：弹窗渐显、抽屉滑入、开场白、toast
  const dialogKey = `${loginOpen}|${newGroupOpen}|${findColleaguesOpen}|${inviteExternalOpen}|${!!mmForward}|${!!taskDialog}|${chatTasksOpen}|${!!permissionReq}|${!!formReq}|${!!renameTarget}|${!!selectedCitation}|${!!ocSetup}|${manualOpen}`;
  useEffect(() => {
    const overlays = document.querySelectorAll('.overlay');
    animateOverlay((overlays[overlays.length - 1] as HTMLElement) ?? null);
    const panel = document.querySelector('.search-panel') as HTMLElement | null;
    if (panel) animatePanel(panel);
  }, [dialogKey]);

  useEffect(() => {
    animateDrawer(document.querySelector('.drawer') as HTMLElement | null);
  }, [drawerOpen]);

  useEffect(() => {
    animateIntro(document.querySelector('.intro') as HTMLElement | null);
  }, [intro]);

  useEffect(() => {
    animateToast(document.querySelector('.toast') as HTMLElement | null);
  }, [toast]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('sbot.userInfo');
      if (saved) setUser(JSON.parse(saved));
    } catch { /* ignore */ }
    (async () => {
      const bootStart = Date.now();
      try {
        const [a, c, r, ms, ts, hs] = await Promise.all([
          fetchAgents(),
          fetchConversations(),
          fetchRuntime(),
          fetchModels(),
          fetchTasks(),
          fetchHumans(),
        ]);
        setAgents(a);
        setConversations(c);
        setModels(ms);
        setTasks(ts);
        setHumans(hs);
        setRuntime(r.mode === 'mock' ? '本地模式' : r.label);
        setActiveId(c.find((x) => x.type === 'group')?.id ?? c[0]?.id ?? null);
        void loadKbs();
        // 首次启动探测 opencode：没有就提示装离线包
        void fetchOpencodeStatus()
          .then(async (oc) => {
            if (oc.available) return;
            let url = 'http://10.201.1.19:80/artifactory/installer/opencode/OpenCode.zip';
            try {
              const s = await fetchSettings();
              url = s.opencodeUrl || url;
            } catch { /* ignore */ }
            setOcSetup({ url, busy: false });
          })
          .catch(() => {});
      } catch (e) {
        setError(String(e));
      } finally {
        // 让「燃烧转动」的启动动画至少展示一小段时间，避免一闪而过
        const wait = Math.max(0, 800 - (Date.now() - bootStart));
        await new Promise((r) => setTimeout(r, wait));
        setLoading(false);
      }
    })();
  }, []);

  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    (async () => {
      try {
        const list = await fetchMessages(activeId, pendingJump ? 2000 : undefined);
        if (!cancelled) setMessages(list);
        if (!pendingJump) {
          requestAnimationFrame(() => {
            if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
          });
        }
      } catch (e) {
        if (!cancelled) setError(String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeId]);

  // 全局搜索跳到某条消息：等该会话消息加载完成后滚动并高亮（必要时补拉更大范围的消息）
  useEffect(() => {
    if (!pendingJump) {
      pendingJumpFetched.current = null;
      return;
    }
    if (messages.some((m) => m.id === pendingJump)) {
      pendingJumpFetched.current = null;
      const id = pendingJump;
      // 等待目标消息渲染期间也保持“不贴底”，否则新消息到达会自动滚到底部
      stickBottom.current = false;
      setAtBottom(false);
      const timer = window.setTimeout(() => {
        jumpToMessage(id);
        setPendingJump(null);
      }, 180);
      return () => window.clearTimeout(timer);
    }
    if (!activeId) return;
    if (pendingJumpFetched.current === `${activeId}:${pendingJump}`) return;
    pendingJumpFetched.current = `${activeId}:${pendingJump}`;
    let cancelled = false;
    void fetchMessages(activeId, 2000)
      .then((list) => {
        if (cancelled) return;
        setMessages(list);
        if (!list.some((m) => m.id === pendingJump)) {
          // 目标消息已不存在（被删除/回退）：放弃定位并恢复贴底
          setPendingJump(null);
          stickBottom.current = true;
          requestAnimationFrame(() => {
            const el = scrollRef.current;
            if (!el) return;
            el.scrollTop = el.scrollHeight;
            setAtBottom(true);
          });
        }
      })
      .catch(() => { if (!cancelled) setPendingJump(null); });
    return () => { cancelled = true; };
  }, [pendingJump, messages, activeId]);

  // 切页面 / 刷新回来时，SSE 的流式状态可能已经丢了：用服务端的“实时快照”把正在执行的步骤补回来
  useEffect(() => {
    if (!activeId) return;
    let cancelled = false;
    let timer: number | null = null;
    const tick = async () => {
      try {
        const lr = await fetchLiveRun(activeId);
        if (cancelled) return;
        if (!lr.running) {
          const wasLive = liveMarked.current.has(activeId);
          // 已经跑完了：把补回来的临时气泡收掉，并解除“正在运行”标记
          if (wasLive) {
            liveMarked.current.delete(activeId);
            markRunning(activeId, false);
          }
          setStreamingMap((m) => {
            const cur = m[activeId];
            if (!cur || !cur.id.startsWith('live_')) return m;
            const next = { ...m };
            delete next[activeId];
            return next;
          });
          if (wasLive) {
            // 后台这一轮结束后，重新拉取已落库的最终消息替换临时快照
            window.setTimeout(() => {
              if (cancelled) return;
              void fetchMessages(activeId).then((list) => {
                if (!cancelled && activeIdRef.current === activeId) setMessages(list);
              }).catch(() => { /* ignore */ });
            }, 600);
          }
          return;
        }
        // 刷新后本地 running 标记也丢了：按快照补上，停止按钮才能用
        if (!runningIdsRef.current.has(activeId)) {
          liveMarked.current.add(activeId);
          markRunning(activeId, true);
        }
        setStreamingMap((m) => {
          const cur = m[activeId];
          const nextText = String(lr.text ?? '');
          const nextTools = (lr.tools ?? []).map((t) => ({ ...t }));
          const sameTools = !!cur && JSON.stringify(cur.tools) === JSON.stringify(nextTools);
          // 本地已有更新的内容时，不要被稍旧的快照覆盖文本；工具状态变化时仍要刷新
          if (cur && cur.text.length >= nextText.length && sameTools && cur.id === `live_${activeId}`) return m;
          return {
            ...m,
            [activeId]: {
              conversationId: activeId,
              id: cur?.id.startsWith('live_') ? cur.id : `live_${activeId}`,
              agentId: lr.agentId ?? cur?.agentId ?? '',
              name: lr.agentName ?? cur?.name ?? '智能体',
              role: lr.agentRole ?? cur?.role ?? '',
              color: lr.agentColor ?? cur?.color ?? '#5B8CFF',
              initial: lr.agentInitial ?? cur?.initial ?? 'AI',
              text: cur && cur.text.length > nextText.length ? cur.text : nextText,
              tools: nextTools,
            },
          };
        });
        timer = window.setTimeout(tick, 2000);
      } catch {
        /* 服务端不支持就算了 */
      }
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [activeId]);

  /** 对话目录：只列用户自己发的问题，点一下跳到那条消息 */
  const outlineItems = useMemo(
    () => messages
      .filter((m) => m.authorType === 'user' || (m.authorType === 'human' && m.authorId === user?.id))
      .map((m) => ({
        id: m.id,
        text: ((m.text || '').replace(/\s+/g, ' ').trim() || '（附件）').slice(0, 120),
      })),
    [messages, user?.id],
  );

  const outlineShown = useMemo(() => {
    const q = outlineQuery.trim().toLowerCase();
    if (!q) return outlineItems;
    return outlineItems.filter((item) => item.text.toLowerCase().includes(q));
  }, [outlineItems, outlineQuery]);

  // 根据消息滚动位置计算当前所在的目录项
  const outlineActiveTimer = useRef(0);
  function computeOutlineActive() {
    const el = scrollRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + 120;
    let current: string | null = null;
    for (const item of outlineItems) {
      const node = document.getElementById(`m-${item.id}`);
      if (!node) continue;
      if (node.getBoundingClientRect().top <= top) current = item.id;
    }
    setOutlineActive(current);
  }

  useEffect(() => {
    const timer = window.setTimeout(computeOutlineActive, 80);
    return () => window.clearTimeout(timer);
  }, [outlineItems, activeId]);

  function scheduleOutlineActive() {
    if (outlineActiveTimer.current) return;
    outlineActiveTimer.current = window.setTimeout(() => {
      outlineActiveTimer.current = 0;
      computeOutlineActive();
    }, 60);
  }

  // 目录跟随聊天滚动：当前条目保持在目录可视范围内
  useEffect(() => {
    if (!outlineActive) return;
    const list = document.querySelector<HTMLElement>('.chat-outline-list');
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-outline-id="${outlineActive}"]`);
    if (!el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = Math.max(0, top - 6);
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight + 6;
  }, [outlineActive]);

  useEffect(() => {
    if (!stickBottom.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const jump = () => { el.scrollTop = el.scrollHeight; };
    jump();
    setAtBottom(true);
    const raf = requestAnimationFrame(() => { jump(); requestAnimationFrame(jump); });
    return () => cancelAnimationFrame(raf);
  }, [messages, streaming?.text]);

  /** 一键回到会话最新位置 */
  function jumpToBottom() {
    const el = scrollRef.current;
    if (!el) return;
    stickBottom.current = true;
    setAtBottom(true);
    try {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } catch {
      el.scrollTop = el.scrollHeight;
    }
  }

  // 切换会话时恢复该会话的输入草稿
  useEffect(() => {
    setInput(activeId ? draftsRef.current[activeId] ?? '' : '');
    setMention(null);
    setDismissedQuick(null);
    setFilesOpen(false);
  }, [activeId]);

  // 打开会话时强制回到最新消息（历史加载完后布局会变，补两帧再拉一次）
  useEffect(() => {
    if (!activeId) {
      positionedConv.current = null;
      return;
    }
    if (!messages.length) return;
    if (positionedConv.current === activeId) return;
    // 全局搜索定位到某条消息时，不要在打开会话时强制贴底，交给 jumpToMessage 定位目标消息
    if (pendingJump) {
      positionedConv.current = activeId;
      stickBottom.current = false;
      setAtBottom(false);
      return;
    }
    let raf = 0;
    let tries = 0;
    let t1 = 0;
    let t2 = 0;
    const attempt = () => {
      const el = scrollRef.current;
      if (!el) {
        if (tries++ < 90) raf = requestAnimationFrame(attempt);
        return;
      }
      positionedConv.current = activeId;
      stickBottom.current = true;
      const jump = () => { el.scrollTop = el.scrollHeight; };
      jump();
      raf = requestAnimationFrame(jump);
      t1 = window.setTimeout(jump, 80);
      t2 = window.setTimeout(jump, 260);
    };
    attempt();
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [activeId, messages.length, !!active, pendingJump]);

  /** 侧边栏「同事」来源：Mattermost 团队用户，默认折叠 */
  const [mmUsers, setMmUsers] = useState<MattermostDirectoryUser[]>([]);
  /** 消息列表侧栏是否收起（支持手动展开） */
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('sbot.sidebar.collapsed') === '1'; } catch { return false; }
  });
  useEffect(() => {
    try { localStorage.setItem('sbot.sidebar.collapsed', sidebarCollapsed ? '1' : '0'); } catch { /* ignore */ }
  }, [sidebarCollapsed]);
  /** 消息列表筛选：全部 / 只看未读 */
  const [sideFilter, setSideFilter] = useState<'all' | 'unread'>('all');
  /** 消息列表分组折叠状态（全部记住选择，同事默认折叠） */
  const [groupsOpen, setGroupsOpen] = useState(() => {
    try { return localStorage.getItem('sbot.side.groupsOpen') !== '0'; } catch { return true; }
  });
  const [colleaguesOpen, setColleaguesOpen] = useState(() => {
    try { return localStorage.getItem('sbot.side.colleaguesOpen') === '1'; } catch { return false; }
  });
  const [agentsOpen, setAgentsOpen] = useState(() => {
    try { return localStorage.getItem('sbot.side.agentsOpen') !== '0'; } catch { return true; }
  });
  const [humansOpen, setHumansOpen] = useState(() => {
    try { return localStorage.getItem('sbot.side.humansOpen') !== '0'; } catch { return true; }
  });
  function toggleSideGroup(group: 'groups' | 'agents' | 'colleagues' | 'humans') {
    const setters: Record<typeof group, [React.Dispatch<React.SetStateAction<boolean>>, string]> = {
      groups: [setGroupsOpen, 'sbot.side.groupsOpen'],
      agents: [setAgentsOpen, 'sbot.side.agentsOpen'],
      colleagues: [setColleaguesOpen, 'sbot.side.colleaguesOpen'],
      humans: [setHumansOpen, 'sbot.side.humansOpen'],
    };
    const [setter, storageKey] = setters[group];
    setter((v) => {
      const next = !v;
      try { localStorage.setItem(storageKey, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }

  const sideQuery = searchQuery.trim().toLowerCase();
  const onlyUnread = sideFilter === 'unread';
  const runningSet = useMemo(() => new Set(runningIds), [runningIds]);

  /** 每个会话的任务状态数量：进行中 / 待审批或回话 / 完成 / 失败 */
  const taskStatusByConv = useMemo(() => {
    const map = new Map<string, { running: number; awaiting: number; done: number; failed: number }>();
    for (const t of tasks) {
      if (!t.conversationId || t.archivedAt) continue;
      const cur = map.get(t.conversationId) ?? { running: 0, awaiting: 0, done: 0, failed: 0 };
      const status = String(t.status);
      if (status === 'doing' || status === 'todo') cur.running += 1;
      else if (status === 'awaiting') cur.awaiting += 1;
      else if (status === 'done') cur.done += 1;
      else if (status === 'failed' || status === 'error') cur.failed += 1;
      map.set(t.conversationId, cur);
    }
    return map;
  }, [tasks]);

  const renderTaskBadges = (convId: string) => {
    const summary = taskStatusByConv.get(convId);
    if (!summary) return null;
    return (
      <>
        {summary.running > 0 && (
          <Tooltip title={`${summary.running} 个进行中的任务`}>
            <Tag color="blue" icon={<LoadingOutlined spin />} className="side-task-tag">{summary.running}</Tag>
          </Tooltip>
        )}
        {summary.awaiting > 0 && (
          <Tooltip title={`${summary.awaiting} 个待审批 / 待回话任务`}>
            <Tag color="gold" icon={<ClockCircleOutlined />} className="side-task-tag">{summary.awaiting}</Tag>
          </Tooltip>
        )}
        {summary.failed > 0 && (
          <Tooltip title={`${summary.failed} 个失败任务`}>
            <Tag color="red" icon={<CloseCircleOutlined />} className="side-task-tag">{summary.failed}</Tag>
          </Tooltip>
        )}
      </>
    );
  };

  /** 消息列表排序：置顶 > 运行中 > 有未读 > 最后消息时间 */
  function sortSideConversations(list: Conversation[]): Conversation[] {
    return [...list].sort((a, b) => {
      const pin = Number(b.pinned) - Number(a.pinned);
      if (pin) return pin;
      const run = Number(runningSet.has(b.id)) - Number(runningSet.has(a.id));
      if (run) return run;
      const un = Number((unread[b.id] ?? 0) > 0) - Number((unread[a.id] ?? 0) > 0);
      if (un) return un;
      return (b.lastMessage?.at ?? b.updatedAt ?? 0) - (a.lastMessage?.at ?? a.updatedAt ?? 0);
    });
  }

  const groups = useMemo(
    () => sortSideConversations(
      conversations.filter((c) => c.type === 'group' && matchQuery(c, searchQuery) && (!onlyUnread || (unread[c.id] ?? 0) > 0)),
    ),
    [conversations, searchQuery, onlyUnread, unread, runningSet],
  );
  const dms = useMemo(
    () => sortSideConversations(
      conversations.filter((c) => c.type === 'dm' && c.members[0]?.memberType === 'agent' && matchQuery(c, searchQuery) && (!onlyUnread || (unread[c.id] ?? 0) > 0)),
    ),
    [conversations, searchQuery, onlyUnread, unread, runningSet],
  );

  /** 局域网自动发现的同事：按搜索词过滤（支持姓名 / 角色 / IP） */
  const filteredLanPeers = useMemo(() => lanPeers.filter((p) => {
    if (!sideQuery) return true;
    return (
      p.name.toLowerCase().includes(sideQuery) ||
      (p.role || '').toLowerCase().includes(sideQuery) ||
      p.host.toLowerCase().includes(sideQuery)
    );
  }), [lanPeers, sideQuery]);

  /** 已经聊过的 P2P 单聊（远端真人），按搜索词过滤并排序 */
  const p2pDmConvs = useMemo(
    () => sortSideConversations(
      conversations.filter((c) => c.type === 'dm' && !!c.p2pHostId && matchQuery(c, searchQuery) && (!onlyUnread || (unread[c.id] ?? 0) > 0)),
    ),
    [conversations, searchQuery, onlyUnread, unread, runningSet],
  );
  /** 在线内网真人：优先显示已聊过的会话（带最后一条消息） */
  const lanPeerRows = useMemo(() => {
    const convByHost = new Map<string, Conversation>();
    for (const c of p2pDmConvs) {
      if (c.p2pHostId && !convByHost.has(c.p2pHostId)) convByHost.set(c.p2pHostId, c);
    }
    return filteredLanPeers
      .map((p) => ({ peer: p, conv: convByHost.get(p.id) ?? null }))
      .filter(({ conv }) => !onlyUnread || (!!conv && (unread[conv.id] ?? 0) > 0))
      .sort((a, b) => {
        const run = Number(!!b.conv && runningSet.has(b.conv.id)) - Number(!!a.conv && runningSet.has(a.conv.id));
        if (run) return run;
        const un = Number(!!b.conv && (unread[b.conv.id] ?? 0) > 0) - Number(!!a.conv && (unread[a.conv.id] ?? 0) > 0);
        if (un) return un;
        return (b.conv?.lastMessage?.at ?? 0) - (a.conv?.lastMessage?.at ?? 0);
      });
  }, [filteredLanPeers, p2pDmConvs, onlyUnread, unread, runningSet]);
  /** 已聊过但当前不在线的 P2P 单聊：默认只显示有未读的，搜索时才放出来 */
  const offlineP2pDms = useMemo(() => {
    const onlineHosts = new Set(filteredLanPeers.map((p) => p.id));
    return p2pDmConvs.filter((c) => {
      if (c.p2pHostId && onlineHosts.has(c.p2pHostId)) return false;
      return !!sideQuery || (unread[c.id] ?? 0) > 0;
    });
  }, [p2pDmConvs, filteredLanPeers, sideQuery, unread]);

  /** Mattermost 同事：带上次会话、搜索过滤与未读过滤 */
  const colleagueRows = useMemo(() => {
    const convByHuman = new Map<string, Conversation>();
    for (const c of conversations) {
      if (c.type !== 'dm') continue;
      for (const m of c.members) {
        if (m.memberType === 'human' && !convByHuman.has(m.memberId)) convByHuman.set(m.memberId, c);
      }
    }
    return mmUsers
      .filter((u) => !sideQuery || `${u.name} ${u.username ?? ''} ${u.role ?? ''}`.toLowerCase().includes(sideQuery))
      .map((u) => ({ user: u, conv: u.humanId ? convByHuman.get(u.humanId) : undefined }))
      .filter(({ conv }) => !onlyUnread || (!!conv && (unread[conv.id] ?? 0) > 0))
      .sort((a, b) => {
        const un = Number(!!b.conv && (unread[b.conv.id] ?? 0) > 0) - Number(!!a.conv && (unread[a.conv.id] ?? 0) > 0);
        if (un) return un;
        const run = Number(!!b.conv && runningSet.has(b.conv.id)) - Number(!!a.conv && runningSet.has(a.conv.id));
        if (run) return run;
        const online = Number(b.user.online) - Number(a.user.online);
        if (online) return online;
        return a.user.name.localeCompare(b.user.name, 'zh-CN');
      });
  }, [mmUsers, conversations, sideQuery, onlyUnread, unread, runningSet]);

  const totalUnread = useMemo(
    () => conversations.reduce((sum, c) => sum + (unread[c.id] ?? 0), 0),
    [conversations, unread],
  );
  const groupUnread = useMemo(() => groups.reduce((n, c) => n + (unread[c.id] ?? 0), 0), [groups, unread]);
  const dmUnread = useMemo(() => dms.reduce((n, c) => n + (unread[c.id] ?? 0), 0), [dms, unread]);
  const groupRunning = useMemo(() => groups.filter((c) => runningSet.has(c.id)).length, [groups, runningSet]);
  const dmRunning = useMemo(() => dms.filter((c) => runningSet.has(c.id)).length, [dms, runningSet]);
  const colleagueUnread = useMemo(() => colleagueRows.reduce((n, r) => n + (r.conv ? (unread[r.conv.id] ?? 0) : 0), 0), [colleagueRows, unread]);
  const colleagueOnline = useMemo(() => colleagueRows.filter((r) => r.user.online).length, [colleagueRows]);
  const colleagueRunning = useMemo(() => colleagueRows.filter((r) => !!r.conv && runningSet.has(r.conv.id)).length, [colleagueRows, runningSet]);
  const humanUnread = useMemo(
    () => lanPeerRows.reduce((n, r) => n + (r.conv ? (unread[r.conv.id] ?? 0) : 0), 0)
      + offlineP2pDms.reduce((n, c) => n + (unread[c.id] ?? 0), 0),
    [lanPeerRows, offlineP2pDms, unread],
  );
  const humanRunning = useMemo(
    () => lanPeerRows.filter((r) => !!r.conv && runningSet.has(r.conv.id)).length
      + offlineP2pDms.filter((c) => runningSet.has(c.id)).length,
    [lanPeerRows, offlineP2pDms, runningSet],
  );
  const sideHasNoResults = groups.length === 0 && dms.length === 0 && colleagueRows.length === 0 && lanPeerRows.length === 0 && offlineP2pDms.length === 0;
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      void fetchMattermostDirectoryUsers('').then((r) => {
        if (!cancelled) setMmUsers(r.data);
      }).catch(() => { /* ignore */ });
    };
    if (view === 'chat') load();
    const timer = window.setInterval(load, 60000);
    window.addEventListener('focus', load);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [view]);

  async function openMattermostColleague(u: MattermostDirectoryUser) {
    try {
      const r = await openMattermostDm(u.id);
      await refreshConversations();
      setActiveId(r.conversation.id);
      setChatGalaxy(false);
      setView('chat');
      setDrawerOpen(false);
      setSearchOpen(false);
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    }
  }

  async function refreshConversations() {
    try {
      const c = await fetchConversations();
      setConversations(c);
    } catch {
      /* ignore */
    }
  }

  /** 从消息列打开和同事的单聊，没有就建一个 */
  async function openHumanDm(human: HumanInfo) {
    const existing = conversations.find(
      (c) => c.type === 'dm' && c.members.some((m) => m.memberId === human.id),
    );
    if (existing) {
      setActiveId(existing.id);
      setView('chat');
      return;
    }
    try {
      const conv = await ensureHumanDm(human.id);
      await refreshConversations();
      setActiveId(conv.id);
      setView('chat');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function openHumanDmById(id: string) {
    const human = humans.find((h) => h.id === id);
    if (human) {
      await openHumanDm(human);
      return;
    }
    try {
      const conv = await ensureHumanDm(id);
      await refreshConversations();
      setActiveId(conv.id);
      setView('chat');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function handleInviteLan(peer: LanPeer, convId?: string) {
    const targetId = convId ?? (active?.type === 'group' ? active.id : null);
    if (!targetId) {
      showToast('先打开一个群聊，再邀请真人');
      return;
    }
    try {
      await inviteLanPeer(targetId, { id: peer.id, name: peer.name, host: peer.host, port: peer.port });
      showToast(`邀请已发送给 ${peer.name}`);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function openLanPeerDm(peer: LanPeer) {
    try {
      const conv = await openLanDm({
        id: peer.id,
        name: peer.name,
        role: peer.role,
        color: peer.color,
        initial: peer.initial,
        host: peer.host,
        port: peer.port,
      });
      setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev.map((c) => (c.id === conv.id ? conv : c)) : [conv, ...prev]));
      setActiveId(conv.id);
      setChatGalaxy(false);
      setView('chat');
      setDrawerOpen(false);
      setSearchOpen(false);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function restartWorkflowNow() {
    if (!activeId) return;
    try {
      await restartGroupWorkflow(activeId);
      setConversations((prev) => prev.map((c) => (c.id === activeId ? { ...c, workflowDone: false } : c)));
      showToast('已重新启用流程，下次发消息会按流程走');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function acceptP2PInviteNow() {
    if (!p2pInvite || p2pInviteBusy) return;
    setP2pInviteBusy(true);
    try {
      let conv: Conversation;
      let already = false;
      if (p2pInvite.link) {
        const r = await acceptP2PLinkInvite({
          ...p2pInvite.link,
          name: profile.name,
          role: profile.role,
          color: profile.color,
          initial: profile.initial,
          includeAgents: p2pIncludeAgents,
        });
        conv = r.conversation;
        already = r.already;
      } else {
        conv = await acceptP2PInvite(p2pInvite.inviteId, {
          name: profile.name,
          role: profile.role,
          color: profile.color,
          initial: profile.initial,
          includeAgents: p2pIncludeAgents,
        });
      }
      await refreshConversations();
      setActiveId(conv.id);
      setView('chat');
      showToast(already ? `你已在群聊「${p2pInvite.title}」中` : `已加入「${p2pInvite.title}」`);
      setP2pInvite(null);
    } catch (e) {
      showToast(String(e));
    } finally {
      setP2pInviteBusy(false);
    }
  }

  async function declineP2PInviteNow() {
    if (!p2pInvite) return;
    if (!p2pInvite.link) {
      try {
        await declineP2PInvite(p2pInvite.inviteId);
      } catch {
        /* ignore */
      }
    }
    setP2pInvite(null);
  }

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast((t) => (t === msg ? '' : t)), 2200);
  }

  /** 关闭更新弹窗时记录「今天已提醒」，同一版本当天不再自动弹出 */
  function closeUpdateDialog() {
    if (updateInfo?.latest) {
      const d = new Date();
      try {
        localStorage.setItem('sbot.update.dismissed', `${updateInfo.latest}@${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`);
      } catch { /* ignore */ }
    }
    setUpdateOpen(false);
  }

  /** 点版本号：有新版时查看新版说明，否则查看当前版本更新信息 */
  async function openVersionInfo() {
    if (updateInfo?.hasUpdate) {
      setUpdateOpen(true);
      return;
    }
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (sbot?.appInfo) {
      try {
        const info = (await sbot.appInfo()) as { version?: string; changelog?: string } | undefined;
        if (info?.version) setAppVersion(info.version);
        if (typeof info?.changelog === 'string') setAppChangelog(info.changelog);
      } catch { /* 读取失败时沿用已缓存的说明 */ }
    }
    setVersionOpen(true);
  }

  function copyMessage(text: string) {
    navigator.clipboard.writeText(text)
      .then(() => showToast('已复制 Markdown 源码'))
      .catch(() => showToast('复制失败，请手动选中复制'));
  }

  function giveMessageFeedback(m: Message, rating: 'adopt' | 'reject') {
    if (!m.authorId) return;
    setMsgFeedback((prev) => ({ ...prev, [m.id]: rating }));
    void submitAgentFeedback(m.authorId, {
      rating,
      source: 'user',
      conversationId: m.conversationId,
      messageId: m.id,
      note: rating === 'adopt' ? '会话消息被采纳' : '会话消息未被采纳',
    })
      .then(() => showToast(rating === 'adopt' ? '已记录采纳反馈' : '已记录未采纳反馈'))
      .catch((e) => showToast(String((e as Error)?.message ?? e)));
  }

  function confirmRewind(m: Message) {
    if (!activeId) return;
    const convId = activeId;
    setConfirmState({
      title: '回退对话',
      message: `将保留这条消息及之前的内容，删除它之后的全部消息，并重置该会话的执行上下文。此操作不会回退代码文件，确认继续？`,
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            const r = await rewindConversation(convId, m.id);
            if (activeIdRef.current === convId) setMessages(r.messages);
            showToast(`已回退，删除 ${r.deleted} 条消息`);
          } catch (e) {
            showToast(String((e as Error)?.message ?? e));
          }
        })();
      },
    });
  }

  function saveLocalProfile(next: LocalProfile) {
    setProfile(next);
    try { localStorage.setItem('sbot.profile', JSON.stringify(next)); } catch { /* ignore */ }
    void setLanIdentity({
      name: next.name,
      role: next.role,
      color: next.color,
      initial: next.initial,
    }).catch(() => {});
    // 把资料/头像同步到本机 humans 表，让其他会话、成员列表和局域网看到的头像一致
    const uid = user?.id || localStorage.getItem('sbot.user') || '';
    if (uid) {
      void updateHumanProfile(uid, {
        name: next.name,
        role: next.role,
        color: next.color,
        initial: next.initial,
        avatar: next.avatar ?? '',
      }).then((h) => {
        setHumans((prev) => prev.map((x) => (x.id === h.id ? { ...x, ...h } : x)));
        try {
          localStorage.setItem('sbot.userInfo', JSON.stringify({
            id: h.id,
            name: h.name,
            role: h.role,
            initial: h.initial,
            color: h.color,
            avatar: h.avatar ?? '',
          }));
        } catch { /* ignore */ }
      }).catch(() => { /* 离线也保留本地资料 */ });
    } else {
      // 还没在服务端建立真人记录：登录时创建并带上头像
      void loginHuman(next.name, next.role).then((h) => {
        setUser(h);
        try {
          localStorage.setItem('sbot.user', h.id);
          localStorage.setItem('sbot.userInfo', JSON.stringify({
            id: h.id, name: h.name, role: h.role, initial: h.initial, color: h.color, avatar: next.avatar ?? '',
          }));
        } catch { /* ignore */ }
        return updateHumanProfile(h.id, { color: next.color, initial: next.initial, avatar: next.avatar ?? '' });
      }).then((h) => {
        if (h) setHumans((prev) => (prev.some((x) => x.id === h.id) ? prev.map((x) => (x.id === h.id ? { ...x, ...h } : x)) : [...prev, h]));
      }).catch(() => { /* ignore */ });
    }
    showToast('个人资料已保存');
  }

  /** 用系统浏览器打开 Mattermost 授权页（Electron 走主进程 shell.openExternal） */
  function openAuthUrl(url: string) {
    const sbot = (window as unknown as { sbot?: { openExternal?: (u: string) => Promise<{ ok?: boolean }> } }).sbot;
    if (sbot?.openExternal) {
      void sbot.openExternal(url)
        .then((r) => { if (r && r.ok === false) window.open(url, '_blank', 'noopener'); })
        .catch(() => { window.open(url, '_blank', 'noopener'); });
      return;
    }
    window.open(url, '_blank', 'noopener');
  }

  /** 把 Mattermost 单点登录结果落到本地身份，并立即标记在线 */
  function applyMattermostUser(
    h: { id: string; name: string; role: string; initial: string; color?: string },
    token: string,
    mm?: { username?: string } | null,
    opts?: { silent?: boolean },
  ) {
    try {
      localStorage.setItem('sbot.user', h.id);
      localStorage.setItem('sbot.userInfo', JSON.stringify({
        id: h.id,
        name: h.name,
        role: h.role,
        color: h.color ?? '#5B8CFF',
        initial: h.initial,
      }));
      if (token) localStorage.setItem('sbot.authToken', token);
    } catch { /* ignore */ }
    setUser({ id: h.id, name: h.name, role: h.role, initial: h.initial });
    setPresenceOffline(false);
    setProfile((prev) => {
      const next: LocalProfile = {
        ...prev,
        name: h.name || prev.name,
        role: h.role || prev.role,
        color: h.color || prev.color,
        initial: h.initial || h.name.slice(0, 1) || prev.initial,
        status: 'online',
        sso: mm?.username || prev.sso || h.name,
      };
      try { localStorage.setItem('sbot.profile', JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    void setLanIdentity({ name: h.name, role: h.role, color: h.color ?? '#5B8CFF', initial: h.initial }).catch(() => {});
    void heartbeatPresence().catch(() => {});
    void fetchHumans().then(setHumans).catch(() => {});
    if (!opts?.silent) showToast(`已通过 Mattermost 登录：${h.name}（在线）`);
  }

  /** 发起 Mattermost 单点登录：打开系统浏览器 → 轮询回调结果 → 写入本地身份 */
  async function startMattermostSsoLogin() {
    if (mmSsoBusyRef.current) return;
    mmSsoBusyRef.current = true;
    try {
      const { url, state } = await startMattermostSso();
      openAuthUrl(url);
      showToast('已打开 Mattermost 登录页，请在浏览器里完成登录…');
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        await new Promise((r) => window.setTimeout(r, 1200));
        const st = await pollMattermostSso(state);
        if (st.status === 'done' && st.token && st.user) {
          applyMattermostUser(st.user, st.token, st.mattermost);
          return;
        }
        if (st.status === 'error') {
          showToast(`单点登录失败：${st.error || '未知错误'}`);
          return;
        }
      }
      showToast('单点登录超时，请在设置里重新保存 Mattermost 配置');
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    } finally {
      mmSsoBusyRef.current = false;
    }
  }

  /** Electron 通知：带上当前主题，主进程用同色系自绘提醒 */
  function notifyDesktop(title: string, body: string) {
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    (window as any).sbot?.notify?.(title, body, theme);
  }

  async function openAgentDm(agentId: string) {
    try {
      const conv = await ensureDmApi(agentId);
      setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]));
      setActiveId(conv.id);
      setChatGalaxy(false);
      setView('chat');
    } catch (e) {
      showToast(String(e));
    }
  }

  /** 在智能体库发起分身对话：新建一个独立分身会话，合并进消息列表并直接打开聊天 */
  async function openAgentClone(agentId: string) {
    try {
      const clones = await createAgentClones(agentId, 1);
      const conv = clones[0];
      if (!conv) throw new Error('创建分身失败');
      setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]));
      setActiveId(conv.id);
      setChatGalaxy(false);
      setView('chat');
      showToast(`已创建${conv.title}`);
    } catch (e) {
      showToast(String((e as Error).message ?? e));
    }
  }

  async function handleCreateAgent(input: Parameters<typeof createAgentApi>[0], opts?: { openChat?: boolean }) {
    try {
      const agent = await createAgentApi(input);
      setAgents((prev) => [...prev, agent]);
      if (opts?.openChat !== false) {
        // 新建后自动开一个单聊，让消息列表立刻出现这个智能体，方便直接聊天
        const conv = await ensureDmApi(agent.id);
        setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]));
        showToast(`已创建「${agent.name}」，已为你打开单聊`);
        setActiveId(conv.id);
        setView('chat');
      } else {
        showToast(`已创建「${agent.name}」`);
      }
      return true;
    } catch (e) {
      showToast(String(e));
      return false;
    }
  }

  /** 导入服务端下载的智能体包（zip，可带私聊记忆）；已存在则跳过并提示 */
  async function handleImportPack(base64: string): Promise<{ ok: boolean; duplicate?: boolean; name?: string }> {
    try {
      const r = await importAgentPack(base64);
      const [a, c] = await Promise.all([fetchAgents(), fetchConversations()]);
      setAgents(a);
      setConversations(c);
      if (r.duplicate) {
        showToast(`智能体「${r.agent.name}」已存在于本地，已跳过重复导入`);
        return { ok: true, duplicate: true, name: r.agent.name };
      }
      setActiveId(r.conversationId);
      setView('chat');
      showToast(`已导入「${r.agent.name}」${r.messages ? `，恢复 ${r.messages} 条记忆` : ''}`);
      return { ok: true, name: r.agent.name };
    } catch (e) {
      showToast('导入失败：' + String((e as Error).message ?? e));
      return { ok: false };
    }
  }

  /** 批量创建：不逐个开单聊，只进智能体库 */
  async function handleCreateAgents(inputs: Array<Parameters<typeof handleCreateAgent>[0]>) {
    try {
      const created: Agent[] = [];
      for (const input of inputs) {
        created.push(await createAgentApi(input));
      }
      setAgents((prev) => [...prev, ...created]);
      // 批量创建后，也为每个智能体开一个单聊，让消息列表立刻出现
      const convs: Conversation[] = [];
      for (const agent of created) {
        try {
          convs.push(await ensureDmApi(agent.id));
        } catch { /* 单个开聊失败不影响其他 */ }
      }
      setConversations((prev) => {
        const ids = new Set(prev.map((c) => c.id));
        const added = convs.filter((c) => !ids.has(c.id));
        return [...added, ...prev];
      });
      showToast(`已批量创建 ${created.length} 个智能体`);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function handleUpdateAgent(id: string, input: Parameters<typeof handleCreateAgent>[0]) {
    try {
      const agent = await updateAgentApi(id, input);
      setAgents((prev) => prev.map((a) => (a.id === id ? agent : a)));
      setConversations((prev) => prev.map((c) => ({
        ...c,
        members: c.members.map((m) => (m.memberId === id && m.memberType === 'agent'
          ? { ...m, name: agent.name, role: agent.role, color: agent.color, initial: agent.initial, avatar: agent.avatar ?? '' }
          : m)),
      })));
      showToast('已保存');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function handleDeleteAgent(id: string) {
    try {
      await deleteAgentApi(id);
      setAgents((prev) => prev.filter((a) => a.id !== id));
      const list = await fetchConversations();
      setConversations(list);
      showToast('已删除');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function handleDuplicateAgent(agent: Agent) {
    try {
      const copy = await createAgentApi({
        name: `${agent.name} 2`,
        role: agent.role,
        color: agent.color,
        avatar: agent.avatar ?? '',
        description: agent.description,
        skills: agent.skills,
        systemPrompt: agent.systemPrompt,
        modelId: agent.modelId,
        visibility: agent.visibility,
        tools: agent.tools,
        kbIds: agent.kbIds,
        group: agent.group ?? '',
        tags: agent.tags ?? [],
        greeting: agent.greeting ?? '',
        starterQuestions: agent.starterQuestions ?? [],
        speakingStyle: agent.speakingStyle,
        replyLength: agent.replyLength,
        tone: agent.tone,
        defaultActivity: agent.defaultActivity,
        defaultIntervalSecs: agent.defaultIntervalSecs,
        subagents: agent.subagents !== false,
        modelParams: agent.modelParams ?? {},
        version: agent.version,
        owner: agent.owner,
      } as any);
      setAgents((prev) => [...prev, copy]);
      // 复制的智能体也自动开一个单聊，方便直接在消息列表里找到
      const conv = await ensureDmApi(copy.id);
      setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]));
      showToast(`已复制为「${copy.name}」`);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function handleCreateGroup(title: string, memberIds: string[], workflow: GroupWorkflow | null = null, discussionMode: 'workflow' | 'free' = 'workflow') {
    try {
      const conv = await createGroupApi(title, memberIds, workflow, discussionMode);
      setConversations((prev) => [conv, ...prev]);
      setActiveId(conv.id);
      setView('chat');
      setNewGroupOpen(false);
      showToast('群聊已创建');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function refreshTasks() {
    try {
      setTasks(await fetchTasks());
    } catch {
      /* ignore */
    }
  }

  async function loadKbs() {
    try {
      setKbs(await fetchKbDatasets());
    } catch {
      /* RAGFlow 不可达时不影响其他功能 */
    }
  }

  async function saveTask(input: {
    title: string;
    description: string;
    conversationId: string | null;
    priority: 'high' | 'mid' | 'low';
    assigneeId?: string | null;
    dueDate?: number | null;
    projectId?: string | null;
    projectTitle?: string;
    registerCenter?: boolean;
  }) {
    const editing = taskDialog?.task ?? null;
    try {
      const creatorName = (profile.name && profile.name !== '未知') ? profile.name : (user?.name ?? '未知');
      let saved: Task;
      if (editing) {
        saved = await updateTaskApi(editing.id, {
          title: input.title,
          description: input.description,
          conversationId: input.conversationId,
          priority: input.priority,
          assigneeId: input.assigneeId ?? null,
          dueDate: input.dueDate ?? null,
        });
      } else {
        saved = await createTaskApi({
          title: input.title,
          description: input.description,
          conversationId: input.conversationId,
          creatorName,
          priority: input.priority,
          assigneeId: input.assigneeId ?? null,
          dueDate: input.dueDate ?? null,
          source: 'manual',
        });
      }
      let centerNote = '';
      if (input.registerCenter && !editing?.centerTaskId) {
        try {
          const r = await registerCenterTask({
            projectId: input.projectId ?? null,
            projectTitle: input.projectTitle ?? '',
            taskName: input.title,
            describe: input.description,
            priority: input.priority,
            dueDate: input.dueDate ?? null,
          });
          saved = await updateTaskApi(saved.id, {
            projectId: r.projectId,
            projectTitle: r.projectTitle,
            centerTaskId: r.taskId,
          });
          centerNote = `，已登记技术组件中心项目「${r.projectTitle}」`;
        } catch (e) {
          centerNote = `；登记技术组件中心失败：${String((e as Error)?.message ?? e)}`;
        }
      }
      await refreshTasks();
      setTaskDialog(null);
      showToast(`${editing ? '任务已更新' : '任务已创建'}${centerNote}`);
      // 任务所在会话（或当前打开的会话）绑定了代码目录时，派发时一并带给智能体的执行会话
      const srcConvId = input.conversationId ?? editing?.conversationId ?? (view === 'chat' ? active?.id : null);
      const wsDir = (srcConvId ? conversations.find((c) => c.id === srcConvId)?.workspaceDir : '') ?? '';
      if (!editing) {
        setLabTaskSignal((n) => n + 1);
        if (input.assigneeId) void dispatchTaskToAgent(input.assigneeId, input.title, input.description, { workspaceDir: wsDir });
      } else if (input.assigneeId && input.assigneeId !== editing.assigneeId && editing.status !== 'done') {
        // 编辑任务时新指派了智能体：同样派发执行，并打开它的执行会话
        void dispatchTaskToAgent(input.assigneeId, input.title, input.description, { workspaceDir: wsDir });
      }
    } catch (e) {
      showToast(String(e));
    }
  }

  /** 一轮执行结束后调用后端识别是否产生了可登记任务；同一会话持续更新摘要 */
  async function maybeSuggestTask(convId: string, messageId: string) {
    if (!messageId || taskSuggestionSeenRef.current.has(messageId)) return;
    if (taskSuggestionDismissedRef.current.has(convId)) return;
    taskSuggestionSeenRef.current.add(messageId);
    try {
      const sug = await fetchTaskSuggestion(convId);
      if (!sug?.title) return;
      if (taskSuggestionDismissedRef.current.has(convId)) return;
      const current = taskSuggestionRef.current[convId];
      const next = { suggestion: sug, rev: (current?.rev ?? 0) + 1 };
      taskSuggestionRef.current = { ...taskSuggestionRef.current, [convId]: next };
      setTaskSuggestions(taskSuggestionRef.current);
    } catch { /* 识别失败忽略，不影响聊天 */ }
  }

  function closeTaskSuggestion(convId: string) {
    taskSuggestionDismissedRef.current.add(convId);
    const rest = { ...taskSuggestionRef.current };
    delete rest[convId];
    taskSuggestionRef.current = rest;
    setTaskSuggestions(rest);
  }

  /** 用户确认任务建议：生成本地任务，并按选择登记到技术组件中心 */
  async function createSuggestedTask(input: {
    title: string;
    description: string;
    priority: 'high' | 'mid' | 'low';
    dueDate: number | null;
    projectId: string | null;
    projectTitle: string;
    registerCenter: boolean;
  }) {
    const convId = activeIdRef.current;
    if (!convId) return;
    const creatorName = (profile.name && profile.name !== '未知') ? profile.name : (user?.name ?? '未知');
    let task = await createTaskApi({
      title: input.title,
      description: input.description,
      conversationId: convId,
      creatorName,
      priority: input.priority,
      assigneeId: null,
      dueDate: input.dueDate ?? null,
      source: 'suggestion',
    });
    let centerNote = '';
    if (input.registerCenter) {
      try {
        const r = await registerCenterTask({
          projectId: input.projectId,
          projectTitle: input.projectTitle,
          taskName: input.title,
          describe: input.description,
          priority: input.priority,
          dueDate: input.dueDate ?? null,
        });
        task = await updateTaskApi(task.id, {
          projectId: r.projectId,
          projectTitle: r.projectTitle,
          centerTaskId: r.taskId,
        });
        centerNote = `，已登记到技术组件中心项目「${r.projectTitle}」`;
      } catch (e) {
        centerNote = `；登记技术组件中心失败：${String((e as Error)?.message ?? e)}`;
      }
    }
    await refreshTasks();
    taskSuggestionDismissedRef.current.add(convId);
    const rest = { ...taskSuggestionRef.current };
    delete rest[convId];
    taskSuggestionRef.current = rest;
    setTaskSuggestions(rest);
    setLabTaskSignal((n) => n + 1);
    showToast(`已生成任务「${task.title}」${centerNote}`);
  }

  /** 对话式创建出来的草案 → 真正生成智能体 */
  async function createAgentFromDraft(draft: AgentCoachDraft): Promise<Agent | null> {
    try {
      const agent = await createAgentApi({
        name: (draft.name || '新智能体').slice(0, 12),
        role: (draft.role || '').slice(0, 20),
        color: /^#[0-9a-f]{6}$/i.test(draft.color) ? draft.color : '#5B8CFF',
        description: draft.description ?? '',
        skills: draft.skills ?? [],
        systemPrompt: draft.systemPrompt ?? '',
        modelId: null,
        visibility: 'team',
        tools: { read: true, web: false, shell: true },
        kbIds: [],
        group: draft.group,
        tags: draft.tags ?? [],
      });
      setAgents((prev) => [...prev, agent]);
      showToast(`已招聘新智能体「${agent.name}」`);
      return agent;
    } catch (e) {
      showToast(String(e));
      return null;
    }
  }

  /** 任务指派后：直接把任务发给这个智能体，让它马上开始（要授权时它会停下来找你） */
  async function dispatchTaskToAgent(
    agentId: string,
    title: string,
    description: string,
    opts: {
      open?: boolean;
      workspaceDir?: string;
      taskId?: string;
      quiet?: boolean;
      /** 任务链顺序执行：等待本轮完整结束并收集回复输出 */
      awaitDone?: boolean;
      /** 顺序执行时注入的前序步骤结果 */
      context?: string;
      /** 顺序执行时：拿到执行会话 id */
      onConv?: (convId: string) => void;
      /** 顺序执行时：进入/离开等待人工授权或确认阶段 */
      onPhase?: (phase: 'running' | 'waiting') => void;
      /** 任务链步骤：要求智能体在需要用户确认/补充信息时输出 WAIT_USER 标记并停下 */
      chainStep?: boolean;
    } = {},
  ): Promise<DispatchTaskOutcome> {
    const openSession = opts.open !== false;
    const failOutcome = (error: string): DispatchTaskOutcome => ({ convId: null, status: 'failed', output: '', error });
    try {
      let conv = await ensureDmApi(agentId);
      // 任务来自绑定了代码目录的会话（群聊/私聊）：把代码目录同步给智能体的执行会话，避免它在默认工作区里空跑
      const wsDir = (opts.workspaceDir ?? '').trim();
      if (wsDir) {
        const norm = (s: string) => s.replace(/[\\/]+$/, '').toLowerCase();
        if (!conv.workspaceDir || norm(conv.workspaceDir) !== norm(wsDir)) {
          try {
            const bound = await bindConversationWorkspace(conv.id, wsDir);
            conv = { ...conv, workspaceDir: bound.dir };
            showToast('已把代码目录同步到该智能体的执行会话');
          } catch (e) {
            if (!opts.quiet) showToast(`任务代码目录绑定失败：${String((e as Error).message ?? e)}`);
            return failOutcome(String((e as Error).message ?? e));
          }
        }
      }
      setConversations((prev) => {
        const exists = prev.find((c) => c.id === conv.id);
        if (!exists) return [conv, ...prev];
        return prev.map((c) => (c.id === conv.id ? { ...c, workspaceDir: conv.workspaceDir } : c));
      });
      if (opts.taskId) {
        try {
          await updateTaskApi(opts.taskId, { status: 'doing', conversationId: conv.id });
        } catch { /* 任务状态更新失败不阻断派发 */ }
      }
      const prior = String(opts.context ?? '').trim();
      const text = [
        `【任务指派】${title}`,
        description,
        prior ? `【前序步骤结果】\n${prior}` : '',
        prior
          ? '请基于以上前序步骤的结果，现在开始执行这个任务；遇到需要我授权或确认的步骤，先停下来等我。'
          : '请现在开始执行这个任务；遇到需要我授权或确认的步骤，先停下来等我。',
        ...(opts.chainStep ? [
          '【任务链执行规则（重要）】',
          '只有真正完成本步骤目标后，才能把本步骤视为完成；如果缺少必要信息、需要用户确认/授权/拍板，或需要用户补充要求，请先说明并停下来等待，不要猜测后继续执行。',
          '遇到上述等待用户的情况，请在回复正文末尾另起一行输出（必须只输出一次，合法 JSON）：',
          '[[WAIT_USER:{"reason":"一句话说明为什么需要用户","question":"需要用户确认或补充的具体问题"}]]',
          '正常完成本步骤时不要输出这个标记。',
        ] : []),
      ].filter((part) => String(part ?? '').trim()).join('\n\n');
      if (!opts.quiet) showToast(`任务已派给智能体，正在执行会话中`);
      const runConv = conv.id;
      opts.onConv?.(runConv);
      markRunning(runConv, true);
      const runState: {
        status: 'done' | 'error' | 'interrupted';
        text: string;
        error: string;
        sawEnd: boolean;
        queued: boolean;
        handoff: Record<string, any> | null;
        waitUser: { reason?: string; question?: string } | null;
      } = { status: 'done', text: '', error: '', sawEnd: false, queued: false, handoff: null, waitUser: null };
      let phasePaused = false;
      const startedAt = Date.now();
      const setPhase = (phase: 'running' | 'waiting') => {
        if (phase === 'waiting') {
          if (phasePaused) return;
          phasePaused = true;
        } else {
          if (!phasePaused) return;
          phasePaused = false;
        }
        opts.onPhase?.(phase);
      };
      // 先让服务端把消息存下来并启动 run，再切到智能体的私聊（执行会话），避免历史加载把刚发的消息冲掉
      const runPromise = sendMessage(
        runConv,
        { text },
        (e) => {
          if (e.type === 'message.start') {
            setPhase('running');
            setRetrievingAgent(null);
            clearStreamDelta(runConv);
            setStreamingMap((m) => ({
              ...m,
              [runConv]: {
                conversationId: runConv,
                id: e.id,
                agentId: e.agentId,
                name: e.name,
                role: e.role,
                color: e.color,
                initial: e.initial,
                avatar: e.avatar || '',
                text: '',
                tools: [],
              },
            }));
          } else if (e.type === 'retrieval.start') {
            setRetrievingAgent(e.agentId);
          } else if (e.type === 'retrieval.done') {
            setRetrievingAgent(null);
          } else if (e.type === 'message.delta') {
            setPhase('running');
            queueStreamDelta(runConv, e.delta);
          } else if (e.type === 'tool') {
            setPhase('running');
            setStreamingMap((m) => {
              const cur = m[runConv];
              if (!cur) return m;
              const tools = [...cur.tools];
              const idx = tools.findIndex((t) => t.toolId === e.toolId);
              if (idx >= 0) {
                tools[idx] = {
                  ...tools[idx]!,
                  name: e.name ?? tools[idx]!.name,
                  detail: e.detail ?? tools[idx]!.detail,
                  status: e.status,
                  output: e.output !== undefined ? e.output : tools[idx]!.output,
                  durationMs: e.durationMs !== undefined ? e.durationMs : tools[idx]!.durationMs,
                };
              } else {
                tools.push({ toolId: e.toolId, name: e.name ?? 'tool', detail: e.detail ?? '', status: e.status, output: e.output, durationMs: e.durationMs });
              }
              return { ...m, [runConv]: { ...cur, tools } };
            });
          } else if (e.type === 'permission.ask') {
            setPhase('waiting');
            setPermissionReq({
              requestID: e.requestID,
              action: e.action,
              resources: e.resources,
              agentId: e.agentId,
            });
          } else if (e.type === 'form.ask') {
            setPhase('waiting');
            setFormReq({
              formID: e.formID,
              title: e.title,
              fields: Array.isArray(e.fields) ? e.fields : [],
              agentId: e.agentId,
            });
          } else if (e.type === 'human.wait') {
            setPhase('waiting');
            setHumanWait({
              runId: e.runId,
              conversationId: e.conversationId,
              humanId: e.humanId,
              name: e.name,
              role: e.role,
              color: e.color,
              seconds: e.seconds,
              deadline: Date.now() + e.seconds * 1000,
            });
            setWaitReply('');
            if (!conv.muted) notifyDesktop(`${e.name} · ${conv.title}`, '智能体在等你拍板');
          } else if (e.type === 'human.resume') {
            setPhase('running');
            setHumanWait((cur) => (cur?.runId === e.runId ? null : cur));
          } else if (e.type === 'queued') {
            runState.queued = true;
          } else if (e.type === 'message.error') {
            runState.error = String(e.error ?? '未知错误').replace(/^Error:\s*/, '');
            clearStreaming(runConv);
            markRunning(runConv, false);
            if (!opts.quiet) showToast(`执行失败：${runState.error}`);
          } else if (e.type === 'message.end') {
            runState.sawEnd = true;
            if (String(e.text ?? '').trim()) runState.text = e.text;
            runState.status = e.status === 'error' ? 'error' : e.status === 'interrupted' ? 'interrupted' : 'done';
            const endParts = Array.isArray(e.parts) ? (e.parts as Array<Record<string, any>>) : [];
            const handoffPart = endParts.find((p) => p && (p.type === 'handoff' || p.type === 'handoff-new')) ?? null;
            if (handoffPart) runState.handoff = handoffPart;
            const waitPart = endParts.find((p) => p && p.type === 'wait-user') ?? null;
            if (waitPart) runState.waitUser = { reason: String(waitPart.reason ?? ''), question: String(waitPart.question ?? '') };
            setPhase('running');
            clearStreaming(runConv);
            markRunning(runConv, false);
            if (activeIdRef.current === runConv) {
              setMessages((prev) => (prev.some((m) => m.id === e.savedId) ? prev : [
                ...prev,
                {
                  id: e.savedId,
                  conversationId: runConv,
                  authorType: 'agent',
                  authorId: e.agentId,
                  role: 'assistant',
                  text: e.text,
                  parts: e.parts ?? [],
                  modelId: null,
                  status: e.status === 'error' ? 'error' : e.status === 'interrupted' ? 'interrupted' : 'done',
                  createdAt: e.createdAt,
                },
              ]));
            } else {
              setUnread((prev) => ({ ...prev, [runConv]: (prev[runConv] ?? 0) + 1 }));
            }
            void refreshTasks();
          } else if (e.type === 'task.confirm') {
            if (!conv.muted) notifyDesktop('S-BOT', '有任务等你确认');
            void refreshTasks();
            showToast('有任务等你确认');
          } else if (e.type === 'task.bound') {
            void refreshTasks();
          } else if (e.type === 'execution.plan') {
            if (activeIdRef.current === runConv) {
              setMessages((prev) => (prev.some((m) => m.id === e.message.id) ? prev : [...prev, e.message]));
            }
            showToast('技术评审结束，可以开始实现');
          }
        },
      ).catch((err) => {
        runState.error = String((err as Error)?.message ?? err);
        runState.status = 'error';
        if (!opts.quiet) showToast(`派发执行失败：${runState.error}`);
      }).finally(() => {
        clearStreaming(runConv);
        markRunning(runConv, false);
        void refreshTasks();
        void refreshConversations();
      });
      // 等消息落库后自动切到该智能体的执行会话
      if (openSession) {
        window.setTimeout(() => {
          setActiveId(runConv);
          setView('chat');
          setDrawerOpen(false);
        }, 400);
      }
      if (activeIdRef.current === runConv) {
        // 本来就在这个智能体的会话里：先把任务消息显示出来
        setMessages((prev) => [...prev, {
          id: `local_task_${Date.now()}`,
          conversationId: runConv,
          authorType: 'user',
          authorId: null,
          role: 'user',
          text,
          parts: [],
          modelId: null,
          status: 'done',
          createdAt: Date.now(),
        } as Message]);
      }
      if (!opts.awaitDone) {
        void runPromise;
        return { convId: conv.id, status: 'done', output: '' };
      }
      await runPromise;
      const output = runState.text.trim();
      if (runState.queued) {
        const rec = await waitForQueuedReply(runConv, startedAt);
        const recHandoff = rec.handoff ?? runState.handoff;
        const recWait = recHandoff ? null : (rec.waitUser ?? runState.waitUser ?? detectWaitUserText(rec.text));
        if (rec.status === 'done' && rec.text.trim()) {
          return { convId: conv.id, status: 'done', output: rec.text.trim(), handoff: recHandoff, waitUser: recWait };
        }
        return {
          convId: conv.id,
          status: 'error',
          output: rec.text.trim(),
          error: rec.status === 'error' ? (runState.error || '智能体执行失败') : '消息已进入队列，但未获取到智能体的执行结果',
          handoff: recHandoff ?? null,
          waitUser: recWait,
        };
      }
      if (runState.status === 'interrupted') {
        return { convId: conv.id, status: 'interrupted', output, error: runState.error || '执行被中断' };
      }
      if (runState.status === 'error') {
        return { convId: conv.id, status: 'error', output, error: runState.error || '智能体执行失败' };
      }
      if (!runState.sawEnd) {
        return { convId: conv.id, status: 'error', output, error: runState.error || '未收到智能体回复' };
      }
      const waitUser = runState.waitUser ?? (runState.handoff ? null : detectWaitUserText(output));
      if (!output && !runState.handoff && !waitUser) {
        return { convId: conv.id, status: 'error', output, error: runState.error || '智能体未返回内容' };
      }
      return { convId: conv.id, status: 'done', output, handoff: runState.handoff, waitUser };
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (!opts.quiet) showToast(`任务已创建，但派发给智能体失败：${msg}`);
      return { convId: null, status: 'failed', output: '', error: msg };
    }
  }

  /** 首页多智能体容器：直接在容器里给某个智能体发消息（不跳转会话窗口） */
  async function sendHomeAgentMessage(convId: string, text: string): Promise<void> {
    const trimmed = String(text ?? '').trim();
    if (!convId || !trimmed) return;
    markRunning(convId, true);
    try {
      await sendMessage(convId, { text: trimmed }, (e) => {
        if (e.type === 'message.start') {
          clearStreamDelta(convId);
          setStreamingMap((m) => ({
            ...m,
            [convId]: {
              conversationId: convId,
              id: e.id,
              agentId: e.agentId,
              name: e.name,
              role: e.role,
              color: e.color,
              initial: e.initial,
              avatar: e.avatar || '',
              text: '',
              tools: [],
            },
          }));
        } else if (e.type === 'message.delta') {
          queueStreamDelta(convId, e.delta);
        } else if (e.type === 'tool') {
          setStreamingMap((m) => {
            const cur = m[convId];
            if (!cur) return m;
            const tools = [...cur.tools];
            const idx = tools.findIndex((t) => t.toolId === e.toolId);
            if (idx >= 0) {
              tools[idx] = {
                ...tools[idx]!,
                name: e.name ?? tools[idx]!.name,
                detail: e.detail ?? tools[idx]!.detail,
                status: e.status,
                output: e.output !== undefined ? e.output : tools[idx]!.output,
                durationMs: e.durationMs !== undefined ? e.durationMs : tools[idx]!.durationMs,
              };
            } else {
              tools.push({ toolId: e.toolId, name: e.name ?? 'tool', detail: e.detail ?? '', status: e.status, output: e.output, durationMs: e.durationMs });
            }
            return { ...m, [convId]: { ...cur, tools } };
          });
        } else if (e.type === 'permission.ask') {
          setPermissionReq({ requestID: e.requestID, action: e.action, resources: e.resources, agentId: e.agentId });
        } else if (e.type === 'form.ask') {
          setFormReq({ formID: e.formID, title: e.title, fields: Array.isArray(e.fields) ? e.fields : [], agentId: e.agentId });
        } else if (e.type === 'human.wait') {
          setHumanWait({
            runId: e.runId,
            conversationId: e.conversationId,
            humanId: e.humanId,
            name: e.name,
            role: e.role,
            color: e.color,
            seconds: e.seconds,
            deadline: Date.now() + e.seconds * 1000,
          });
          setWaitReply('');
        } else if (e.type === 'human.resume') {
          setHumanWait((cur) => (cur?.runId === e.runId ? null : cur));
        } else if (e.type === 'message.error') {
          clearStreaming(convId);
          showToast(`执行失败：${String(e.error ?? '未知错误')}`);
        } else if (e.type === 'message.end') {
          clearStreaming(convId);
        }
      });
    } catch (e) {
      showToast(`发送失败：${String((e as Error)?.message ?? e)}`);
      throw e;
    } finally {
      clearStreaming(convId);
      markRunning(convId, false);
      void refreshTasks();
      void refreshConversations();
    }
  }

  async function acceptHandoff(m: Message, part: any, candidate: any, key: string) {
    setHandoffBusy(key);
    try {
      const files = new Set<string>();
      const fileIds = new Set<string>();
      // 源消息 + 最近几条消息里引用过的文件和附件，一起带过去（首页容器里转交时源会话不是当前聊天）
      const recent = m.conversationId === activeIdRef.current
        ? messages.slice(-12)
        : await fetchMessages(m.conversationId, 12).catch(() => [m]);
      for (const msg of recent) {
        for (const p of (msg.parts || []) as Array<Record<string, unknown>>) {
          if (!p) continue;
          const path = typeof p.path === 'string' ? p.path : '';
          if ((p.type === 'file-ref' || p.type === 'file-lines') && path) files.add(path);
          if (p.type === 'tool' && typeof p.file === 'string' && p.file) files.add(p.file);
          if ((p.type === 'file' || p.type === 'image') && typeof p.fileId === 'string' && p.fileId) fileIds.add(p.fileId);
        }
      }
      const candidateId = candidate && typeof candidate.id === 'string' ? candidate.id : '';
      const newCandidate = candidate && !candidateId
        ? { name: String(candidate.name ?? ''), role: candidate.role, prompt: candidate.prompt }
        : undefined;
      const r = await acceptHandoffApi({
        targetId: candidateId || (candidate ? undefined : part.targetId),
        candidate: newCandidate,
        summary: part.summary,
        detail: m.text,
        files: [...files],
        fileIds: [...fileIds],
        sourceConversationId: m.conversationId,
        reason: part.reason,
        fromAgentId: m.authorId,
      });
      setHandoffDone((prev) => new Set(prev).add(key));
      await refreshConversations();
      if (newCandidate) void fetchAgents().then(setAgents).catch(() => { /* ignore */ });

      // 如果转交来自首页任务链里的某个智能体：切到承接智能体，并把原始任务重新派发执行，而不是只切跟踪会话
      const sourceConv = m.conversationId;
      const chainStep = homeChain?.steps.find((s) => s.convId === sourceConv || s.pendingHandoff?.sourceConversationId === sourceConv);
      if (chainStep && homeChain) {
        const chain = homeChain;
        const idx = chain.steps.findIndex((s) => s.taskId === chainStep.taskId);
        const step = chain.steps[idx]!;
        const note = [
          part?.summary ? `转派说明：${String(part.summary)}` : '',
          part?.reason ? `转派原因：${String(part.reason)}` : '',
        ].filter(Boolean).join('\n');
        const nextSteps = chain.steps.map((s, i) => {
          if (i === idx) {
            return {
              ...s,
              agentId: r.agent.id,
              agentName: r.agent.name,
              convId: r.conversationId,
              dispatchState: 'pending' as const,
              error: undefined,
              result: undefined,
              startedAt: undefined,
              endedAt: undefined,
              pendingHandoff: undefined,
              pendingUserWait: undefined,
              handoffNote: note || s.handoffNote,
            };
          }
          if (i > idx && s.agentId && (s.dispatchState === 'blocked' || (s.dispatchState === 'pending' && /等待(转派|用户确认)/.test(s.error ?? '')))) {
            return { ...s, dispatchState: 'pending' as const, error: undefined, endedAt: undefined };
          }
          return s;
        });
        const next: HomeChainView = { ...chain, steps: nextSteps, status: 'running', choiceOpen: false };
        setHomeChain(next);
        try {
          await updateTaskApi(step.taskId, {
            assigneeId: r.agent.id,
            conversationId: r.conversationId,
            status: 'todo',
          });
        } catch { /* 任务更新失败不阻断任务链继续 */ }
        void refreshTasks();
        setActiveId(r.conversationId);
        showToast(`已转交给「${r.agent.name}」，正在重新执行该步骤并继续后续步骤`);
        window.setTimeout(() => {
          if (!chainRunsRef.current.has(next.id)) void runHomeChain(next, false);
        }, 80);
      } else {
        setActiveId(r.conversationId);
        showToast(newCandidate ? `已创建智能体「${r.agent.name}」并转交` : `已转交给「${r.agent.name}」`);
      }
    } catch (e) {
      showToast(String((e as Error).message ?? e));
    } finally {
      setHandoffBusy(null);
    }
  }

  function dismissHandoff(key: string) {
    setHandoffDone((prev) => new Set(prev).add(key));
  }

  async function toggleTaskDone(task: Task) {
    await handleTaskStatus(task.id, task.status === 'done' ? 'todo' : 'done');
  }

  async function handleTaskStatus(id: string, status: Task['status']) {
    // 先给反馈，再等网络：接口慢（比如后端正在跑智能体）时动画也不会被拖没
    if (status === 'done') {
      setTaskDecisions((prev) => ({ ...prev, [id]: 'done' }));
      celebrate();
      showToast('任务已完成 🎉');
    } else {
      setTaskDecisions((prev) => ({ ...prev, [id]: 'todo' }));
    }
    try {
      await updateTaskApi(id, { status });
      await refreshTasks();
    } catch (e) {
      showToast(String(e));
      // 失败了把卡片状态改回去，别让人以为已经完成
      setTaskDecisions((prev) => {
        const next = { ...prev };
        if (status === 'done') delete next[id];
        else next[id] = 'done';
        return next;
      });
      void refreshTasks();
    }
  }

  function handleDeleteTasks(ids: string[], title?: string) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return;
    setConfirmState({
      title: unique.length > 1 ? '删除进行中任务' : '删除任务',
      message: unique.length > 1
        ? `删除${title ? `「${title}」下的` : ''} ${unique.length} 个进行中任务？删除后不可恢复。`
        : title ? `删除任务「${title}」？删除后不可恢复。` : '删除这个任务？删除后不可恢复。',
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            for (const id of unique) await deleteTaskApi(id);
            await refreshTasks();
            showToast(unique.length > 1 ? `已删除 ${unique.length} 个任务` : '任务已删除');
          } catch (e) {
            showToast(String(e));
          }
        })();
      },
    });
  }

  function openTaskConv(conversationId: string) {
    if (!conversations.some((c) => c.id === conversationId)) {
      showToast('关联的群聊已不存在');
      return;
    }
    setActiveId(conversationId);
    setView('chat');
  }

  async function linkTaskToActive(taskId: string) {
    if (!active) return;
    try {
      await updateTaskApi(taskId, { conversationId: active.id });
      await refreshTasks();
      showToast('任务已关联到本群');
    } catch (e) {
      showToast(String(e));
    }
  }

  function unassignTask(taskId: string) {
    const t = tasks.find((x) => x.id === taskId);
    if (!t) return;
    setConfirmState({
      title: '取消执行',
      message: `取消执行「${t.title}」？它会回到待分配，其他群可以接手。`,
      onConfirm: () => {
        void (async () => {
          try {
            await updateTaskApi(taskId, { conversationId: null, status: 'todo' });
            await refreshTasks();
            showToast('已取消执行，任务回到待分配');
          } catch (e) {
            showToast(String(e));
          }
        })();
      },
    });
  }

  async function importIntoActive(pkg: unknown) {
    if (!active) return;
    try {
      const r = await importConversationApi(active.id, pkg);
      await refreshTasks();
      setMessages(await fetchMessages(active.id));
      setConversations(await fetchConversations());
      showToast(`已导入 ${r.importedMessages} 条记录${r.importedTasks ? `、${r.importedTasks} 个任务` : ''}`);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function reloadActive() {
    try {
      const list = await fetchConversations();
      setConversations(list);
      if (activeId) setMessages(await fetchMessages(activeId));
    } catch (e) {
      showToast(String(e));
    }
  }

  async function refreshRuntimeInfo() {
    try {
      const r = await fetchRuntime();
      setRuntime(r.mode === 'mock' ? '本地模式' : r.label);
    } catch {
      /* ignore */
    }
  }

  async function patchConv(c: Conversation, patch: { title?: string; pinned?: boolean; muted?: boolean; discussionMode?: 'workflow' | 'free'; permissionMode?: 'supervised' | 'auto-edit' | 'full'; maxHumans?: number }) {
    try {
      await updateConversation(c.id, patch);
      await reloadActive();
      showToast(
        patch.permissionMode !== undefined
          ? patch.permissionMode === 'full'
            ? '已切换为全自动权限（请谨慎使用）'
            : patch.permissionMode === 'auto-edit'
              ? '已切换为自动编辑权限'
              : '已切换为严格审批权限'
          : patch.muted === undefined
            ? '已更新'
            : patch.muted
              ? '已设为只显示数量不提醒'
              : '已恢复消息提醒',
      );
    } catch (e) {
      showToast(String(e));
    }
  }

  function removeConversation(c: Conversation) {
    setConfirmState({
      title: '删除会话',
      message: `删除「${c.title}」？聊天记录会一起删除。`,
      danger: true,
      onConfirm: () => {
        void (async () => {
          try {
            await deleteConversationApi(c.id);
            const list = await fetchConversations();
            setConversations(list);
            if (activeId === c.id) setActiveId(list[0]?.id ?? null);
            setDrawerOpen(false);
            showToast('已删除');
          } catch (e) {
            showToast(String(e));
          }
        })();
      },
    });
  }

  async function exportConversation(c: Conversation) {
    try {
      const pkg = await exportConversationApi(c.id);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const d = new Date();
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const a = document.createElement('a');
      a.href = url;
      a.download = `${c.title.replace(/[\\/:*?"<>|]/g, '_')}-交接-${stamp}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast(`已导出 ${pkg.messages.length} 条记录${pkg.tasks.length ? `、${pkg.tasks.length} 个任务` : ''}`);
    } catch (e) {
      showToast(String(e));
    }
  }

  function jumpToMessage(id: string) {
    const el = document.getElementById(`m-${id}`);
    if (!el) return;
    // 定位到历史消息时关闭“贴底自动跟随”，避免随后到达的消息/重渲染把视图拉回底部
    stickBottom.current = false;
    setAtBottom(false);
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.add('flash');
    window.setTimeout(() => el.classList.remove('flash'), 1600);
  }

  /** 全局搜索结果：切到对应会话，等消息加载后定位到指定消息 */
  function openGlobalResult(conversationId: string, messageId?: string) {
    setSearchOpen(false);
    setView('chat');
    setActiveId(conversationId);
    setPendingJump(messageId ?? null);
  }

  async function addMemberToActive(agentId: string) {
    if (!active) return;
    try {
      await addMemberApi(active.id, agentId);
      await reloadActive();
      showToast('已加入群聊');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function inviteHumanToActive(name: string, role: string) {
    if (!active) return;
    try {
      await addHumanMember(active.id, name, role);
      await reloadActive();
      showToast(`${name} 已加入群聊`);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function openWorkflowEditor(conversationId: string) {
    try {
      let graph = await fetchGroupWorkflow(conversationId);
      if (!graph) graph = await generateGroupWorkflow(conversationId);
      setWorkflowEditor({ conversationId, graph });
      setDrawerOpen(false);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function saveWorkflowGraph(conversationId: string, graph: GroupWorkflow) {
    try {
      await saveGroupWorkflow(conversationId, graph);
      setWorkflowEditor(null);
      showToast('聊天逻辑已保存，下一轮生效');
    } catch (e) {
      showToast(String(e));
    }
  }

  /** 把智能体或真人拖到群聊上（左侧列表 / 聊天详情页都走这里） */
  async function dropMemberIntoGroup(convId: string, payload: MemberPayload) {
    const conv = conversations.find((c) => c.id === convId);
    if (!conv || conv.type !== 'group') return;

    if (payload.kind === 'agent') {
      const agent = agents.find((a) => a.id === payload.id);
      if (!agent) return;
      if (conv.members.some((m) => m.memberId === agent.id)) {
        showToast(`「${agent.name}」已经在「${conv.title}」里了`);
        return;
      }
      if (conv.members.filter((m) => m.memberType === 'agent').length >= 6) {
        showToast('群聊最多 6 个智能体');
        return;
      }
      try {
        await addMemberApi(convId, agent.id);
        // 刷新会话列表 + 当前会话消息，让「XX 加入了群聊」和打招呼能立刻显示
        const list = await fetchConversations();
        setConversations(list);
        if (activeIdRef.current === convId) {
          void fetchMessages(convId).then(setMessages).catch(() => {});
        }
        showToast(`「${agent.name}」已加入「${conv.title}」`);
      } catch (e) {
        showToast(String(e));
        return;
      }
    } else {
      // 真人可能是局域网远程同事（真人列表里的 peer）：走 P2P 邀请
      const lanPeer = lanPeers.find((p) => p.id === payload.id);
      if (lanPeer) {
        await handleInviteLan(lanPeer, convId);
        return;
      }
      const human = humans.find((h) => h.id === payload.id);
      const name = human?.name ?? payload.name;
      if (!name) return;
      if (conv.members.some((m) => m.memberType === 'human' && (m.memberId === payload.id || m.name === name))) {
        showToast(`「${name}」已经在「${conv.title}」里了`);
        return;
      }
      try {
        await addHumanMember(convId, name, human?.role ?? '');
        setHumans(await fetchHumans());
        showToast(`「${name}」已加入「${conv.title}」`);
      } catch (e) {
        showToast(String(e));
        return;
      }
    }

    await refreshConversations();
    if (activeId === convId) setMessages(await fetchMessages(convId));
  }

  async function removeMemberFromActive(agentId: string) {
    if (!active) return;
    try {
      await removeMemberApi(active.id, agentId);
      await reloadActive();
      showToast('已移出群聊');
    } catch (e) {
      showToast(String(e));
    }
  }

  async function cleanupRemoteAgentsFromActive() {
    if (!active) return;
    const ids = active.members
      .filter((m) => m.memberType === 'agent' && m.memberId.startsWith('p_'))
      .map((m) => m.memberId);
    if (!ids.length) {
      showToast('没有远端带入的智能体');
      return;
    }
    if (!window.confirm(`确认从群聊「${active.title}」移除 ${ids.length} 个由远端同事带入的智能体？`)) return;
    try {
      for (const id of ids) {
        await removeMemberApi(active.id, id);
      }
      await reloadActive();
      showToast(`已移除 ${ids.length} 个远端带入的智能体`);
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    }
  }

  async function patchMember(agentId: string, patch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime'; intervalSecs?: number }) {
    if (!active) return;
    try {
      await updateMemberApi(active.id, agentId, patch);
      await reloadActive();
    } catch (e) {
      showToast(String(e));
    }
  }

  /** 真人右键：设置/修改/清除备注 */
  function openHumanMenu(e: React.MouseEvent, human: { id: string; name: string; remark?: string }) {
    e.preventDefault();
    e.stopPropagation();
    setHumanMenu({ x: e.clientX, y: e.clientY, human });
  }

  async function saveRemark(id: string, remark: string, name?: string) {
    try {
      await updateHumanRemark(id, remark, name);
      await fetchHumans().then(setHumans).catch(() => {});
      showToast(remark ? '备注已保存' : '已恢复原名');
    } catch (e) {
      showToast(String(e));
    }
  }

  function humanMenuItems(h: { id: string; name: string; remark?: string }): MenuItem[] {
    const items: MenuItem[] = [
      {
        label: h.remark ? '修改备注' : '设置备注',
        onClick: () => setRemarkTarget({ id: h.id, name: h.name, remark: h.remark ?? '' }),
      },
    ];
    if (h.remark) items.push({ label: '清除备注', onClick: () => void saveRemark(h.id, '', h.name) });
    return items;
  }

  /** 显示名：有备注用备注，否则用原名 */
  function humanDisplay(id: string, fallback: string): string {
    const h = humans.find((x) => x.id === id);
    return (h?.remark && h.remark.trim()) || fallback;
  }

  function convMenuItems(c: Conversation): MenuItem[] {
    const items: MenuItem[] = [
      { label: c.pinned ? '取消置顶' : '置顶聊天', onClick: () => void patchConv(c, { pinned: !c.pinned }) },
      { label: c.muted ? '恢复消息提醒' : '只显示数量不提醒', onClick: () => void patchConv(c, { muted: !c.muted }) },
      { label: '重命名', onClick: () => setRenameTarget(c) },
    ];
    if (c.type === 'group') {
      items.push({ label: '群聊设置', onClick: () => { setActiveId(c.id); setView('chat'); setDrawerOpen(true); } });
    }
    items.push({ label: '导出聊天记录', onClick: () => void exportConversation(c) });
    items.push({ label: '导出 / 分享…', onClick: () => setShareTarget(c) });
    items.push({
      label: c.type === 'group' ? '解散群聊' : '删除会话',
      danger: true,
      onClick: () => void removeConversation(c),
    });
    return items;
  }

  /** 保存消息里的文件：远端文件先回源拉一份到本机（带进度），再走系统保存对话框 */
  async function saveMessageFile(part: any) {
    const name = String(part?.name ?? 'file');
    try {
      let fileId = String(part?.fileId ?? '');
      if (!fileId) {
        showToast('这个文件没有可下载的内容');
        return;
      }

      let localPath = '';
      let localName = name;
      if (part?.remote) {
        const origin = part?.origin as { host?: string; port?: number; token?: string } | null;
        const { jobId } = await startPullFile({
          fileId,
          name,
          size: Number(part?.size ?? 0),
          mime: part?.mime,
          host: origin?.host,
          port: origin?.port,
          token: origin?.token,
          conversationId: activeIdRef.current ?? undefined,
        });
        setFileJob({ jobId, name, received: 0, total: Number(part?.size ?? 0) });
        // 等 file.done / file.failed 事件回来
        const done = await new Promise<{ id: string; name: string; size: number; path: string }>((resolve, reject) => {
          pullWaiters.current.set(jobId, { resolve, reject });
        });
        fileId = done.id;
        localPath = done.path;
        localName = done.name || name;
      } else {
        const local = await fileLocalPath(fileId);
        localPath = local.path;
        localName = local.name || name;
      }

      const sbot = (window as any).sbot;
      if (sbot?.saveLocalFile && localPath) {
        // 直接复制磁盘上的文件，不把 200MB 读进渲染进程
        const saved = await sbot.saveLocalFile(localPath, localName);
        if (saved) showToast('已保存');
        return;
      }

      const res = await fetch(apiUrl(`/api/files/${fileId}`));
      if (!res.ok) throw new Error(`下载失败 ${res.status}`);
      const bytes = await res.arrayBuffer();
      if (sbot?.saveFile) {
        const saved = await sbot.saveFile(localName, bytes);
        if (saved) showToast('已保存');
        return;
      }
      const url = URL.createObjectURL(new Blob([bytes]));
      const a = document.createElement('a');
      a.href = url;
      a.download = localName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) {
      showToast(String((e as Error).message ?? e));
    } finally {
      setFileJob(null);
    }
  }

  function readFile(file: File): Promise<Attachment> {
    return new Promise((resolve) => {
      const base: Attachment = { type: 'file', name: file.name, size: file.size, mime: file.type || undefined };
      // Electron 里拿到本地绝对路径：文件夹（size=0、无 type）靠它让智能体自己去读
      try {
        const p = (window as any).sbot?.getPathForFile?.(file);
        if (p) base.path = String(p);
      } catch { /* ignore */ }

      const finish = (att: Attachment) => {
        // P2P 会话里的附件必须落一份到本机文件中心，对方才有东西可拉
        if (!p2pActive || !file.size || file.size > 200 * 1024 * 1024) {
          resolve(att);
          return;
        }
        uploadFile(file)
          .then((up) => resolve({ ...att, fileId: up.id, size: up.size || att.size }))
          .catch(() => resolve(att));
      };

      if (file.type.startsWith('image/')) {
        base.type = 'image';
        const reader = new FileReader();
        reader.onload = () => finish({ ...base, dataUrl: String(reader.result) });
        reader.onerror = () => finish(base);
        reader.readAsDataURL(file);
      } else if (isTextFile(file)) {
        const reader = new FileReader();
        reader.onload = () => finish({ ...base, text: String(reader.result ?? '').slice(0, 200_000) });
        reader.onerror = () => finish(base);
        reader.readAsText(file, 'utf-8');
      } else {
        finish(base);
      }
    });
  }

  async function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const room = Math.max(0, 5 - attachments.length);
    if (room === 0) { showToast('最多 5 个附件'); return; }
    const picked = [...files].slice(0, room);
    const items = await Promise.all(picked.map(readFile));
    setAttachments((prev) => [...prev, ...items]);
  }

  function insertMention(name: string) {
    setInput((prev) => {
      const next = prev.replace(/@([^\s@]*)$/, `@${name} `);
      if (activeId) draftsRef.current[activeId] = next;
      return next;
    });
    setMention(null);
    // 选完 @ 之后光标回到输入框末尾，方便接着打字
    requestAnimationFrame(() => {
      const el = getComposerInput();
      if (!el) return;
      el.focus();
      const end = el.value.length;
      el.setSelectionRange(end, end);
    });
  }

  const mentionParsed = useMemo(() => parseMentionToken(mention ?? ''), [mention]);

  /** 在光标位置插入表情 */
  function insertEmoji(emoji: string) {
    const el = getComposerInput();
    const start = el?.selectionStart ?? input.length;
    const end = el?.selectionEnd ?? input.length;
    const next = input.slice(0, start) + emoji + input.slice(end);
    setInput(next);
    if (activeId) draftsRef.current[activeId] = next;
    setEmojiOpen(false);
    requestAnimationFrame(() => {
      const node = getComposerInput();
      if (!node) return;
      node.focus();
      const pos = start + emoji.length;
      node.setSelectionRange(pos, pos);
    });
  }

  function insertAtSign() {
    const el = getComposerInput();
    const pos = el?.selectionStart ?? input.length;
    const next = input.slice(0, pos) + '@' + input.slice(pos);
    setInput(next);
    if (activeId) draftsRef.current[activeId] = next;
    setMention('');
    setMentionIndex(0);
    setSlash(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(pos + 1, pos + 1);
    });
  }

  function insertSlash() {
    const el = getComposerInput();
    const pos = el?.selectionStart ?? input.length;
    const before = input.slice(0, pos);
    const prefix = before && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${prefix}/${input.slice(pos)}`;
    setInput(next);
    if (activeId) draftsRef.current[activeId] = next;
    setMention(null);
    setSlash('');
    setSlashIndex(0);
    requestAnimationFrame(() => {
      const node = getComposerInput();
      if (!node) return;
      node.focus();
      const caret = before.length + prefix.length + 1;
      node.setSelectionRange(caret, caret);
    });
  }

  const mentionCandidates = useMemo(() => {
    if (mention === null || !active) return [];
    const q = mentionParsed.q.toLowerCase();
    return active.members
      .filter((m) => m.memberType === 'agent')
      .filter((m) => !q || m.name.toLowerCase().includes(q) || m.role.toLowerCase().includes(q));
  }, [mention, mentionParsed.q, active]);

  const slashCandidates = useMemo(() => {
    if (slash === null) return [];
    const q = slash.toLowerCase();
    return SLASH_COMMANDS.filter((c) => !q || c.name.startsWith(q) || c.label.toLowerCase().includes(q));
  }, [slash]);

  // 输入框 @文件名 时按需搜索当前会话工作区里的文件
  useEffect(() => {
    if (mention === null || !activeId || !mentionParsed.q) {
      setMentionFiles([]);
      setMentionFilesLoading(false);
      return;
    }
    const convId = activeId;
    const seq = ++mentionFileSeq.current;
    setMentionFilesLoading(true);
    const timer = window.setTimeout(() => {
      void fetchWorkspaceSearch(convId, mentionParsed.q)
        .then((r) => {
          if (seq === mentionFileSeq.current) setMentionFiles(r.entries.filter((e) => e.type === 'file').slice(0, 8));
        })
        .catch(() => { if (seq === mentionFileSeq.current) setMentionFiles([]); })
        .finally(() => { if (seq === mentionFileSeq.current) setMentionFilesLoading(false); });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [mention, mentionParsed.q, activeId]);

  // 绑定目录变化后清掉工作区根目录缓存
  useEffect(() => { workspaceRootRef.current = {}; }, [wsVersion]);

  // Ctrl/Cmd + K 打开全局搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function ensureWorkspaceRoot(convId: string): Promise<string> {
    const cached = workspaceRootRef.current[convId];
    if (cached) return cached;
    const r = await fetchWorkspaceDir(convId, '');
    workspaceRootRef.current[convId] = r.dir;
    return r.dir;
  }

  /** 选中 @文件：普通文件加入文件引用；带 :行号 的加入代码片段引用 */
  async function selectMentionFile(entry: WorkspaceEntry, parsed: { start: number | null; end: number | null }) {
    const convId = activeId;
    if (!convId) return;
    setInput((prev) => {
      const next = prev.replace(/@([^\s@]*)$/, '');
      draftsRef.current[convId] = next;
      return next;
    });
    setMention(null);
    setMentionFiles([]);
    requestAnimationFrame(() => senderRef.current?.focus());
    try {
      if (parsed.start !== null) {
        const end = parsed.end ?? parsed.start;
        const file = await fetchWorkspaceFile(convId, entry.path);
        if (file.binary) { showToast(`${entry.name} 是二进制文件，无法引用代码片段`); return; }
        if (file.truncated) { showToast(`${entry.name} 内容太大被截断，请改用文件引用`); return; }
        const lines = file.text.split(/\r?\n/);
        const s = Math.max(1, Math.min(parsed.start, lines.length || 1));
        const e = Math.max(s, Math.min(end, lines.length || 1));
        addLineRef({
          path: entry.path,
          name: entry.name,
          start: s,
          end: e,
          text: lines.slice(s - 1, e).join('\n'),
        });
        showToast(`已引用 ${entry.name} 第 ${s}${e > s ? `-${e}` : ''} 行`);
      } else {
        const root = await ensureWorkspaceRoot(convId);
        addFileRef(joinWorkspacePath(root, entry.path), entry.name, entry.size);
        showToast(`已引用文件 ${entry.name}`);
      }
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    }
  }

  /** 执行 / 命令（先移除输入框里的 /token，再执行动作） */
  function runSlashCommand(name: string) {
    const convId = activeId;
    const el = getComposerInput();
    const pos = el?.selectionStart ?? input.length;
    const before = input.slice(0, pos).replace(/(^|\s)\/([^\s/]*)$/, '$1');
    const next = before + input.slice(pos);
    setInput(next);
    if (convId) draftsRef.current[convId] = next;
    setSlash(null);
    setSlashIndex(0);
    requestAnimationFrame(() => {
      const node = getComposerInput();
      if (!node) return;
      node.focus();
      node.setSelectionRange(before.length, before.length);
    });
    if (name === 'stop') {
      handleStop();
      showToast('已停止当前回复');
    } else if (name === 'flush') {
      if (convId) void sendAllQueuedNow(convId);
    } else if (name === 'clear') {
      setInput('');
      if (convId) delete draftsRef.current[convId];
      setAttachments([]);
      setFileRefs([]);
      setLineRefs([]);
    } else if (name === 'code') {
      codeManualClosedRef.current = false;
      setOutlineOpen(true);
      setDockTab('code');
    } else if (name === 'help') {
      setManualOpen(true);
    }
  }

  async function submitHumanWait() {
    if (!humanWait || waitBusy) return;
    const text = waitReply.trim();
    if (!text) return;
    setWaitBusy(true);
    try {
      const msg = await replyHumanWait(humanWait.runId, text);
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      setWaitReply('');
      setHumanWait(null);
    } catch (e) {
      showToast(String(e));
    } finally {
      setWaitBusy(false);
    }
  }

  async function decideHumanWait(action: 'continue' | 'skip') {
    if (!humanWait || waitBusy) return;
    setWaitBusy(true);
    try {
      await resumeHumanWait(humanWait.runId, action);
      setHumanWait(null);
    } catch (e) {
      showToast(String(e));
    } finally {
      setWaitBusy(false);
    }
  }

  async function galaxyHumanWaitReply(runId: string, text: string) {
    const msg = await replyHumanWait(runId, text);
    setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    setHumanWait((cur) => (cur?.runId === runId ? null : cur));
  }

  async function galaxyHumanWaitResume(runId: string, action: 'continue' | 'skip') {
    await resumeHumanWait(runId, action);
    setHumanWait((cur) => (cur?.runId === runId ? null : cur));
  }

  async function galaxyPermissionReply(requestID: string, decision: 'once' | 'always' | 'reject') {
    await replyPermission(requestID, decision);
    setPermissionReq((cur) => (cur?.requestID === requestID ? null : cur));
    setPendingInteractions((prev) => ({ ...prev, permissions: prev.permissions.filter((p) => p.requestID !== requestID) }));
  }

  async function galaxyFormReply(formID: string, answer: Record<string, unknown>) {
    await replyForm(formID, answer);
    finishQuestionTools();
    setFormReq((cur) => (cur?.formID === formID ? null : cur));
    setPendingInteractions((prev) => ({ ...prev, forms: prev.forms.filter((f) => f.formID !== formID) }));
  }

  async function ensureGalaxyConversation(target: {
    convId?: string | null;
    agentId?: string | null;
    peer?: LanPeer;
    colleague?: MattermostDirectoryUser;
  }): Promise<string | null> {
    if (target.convId) return target.convId;
    try {
      if (target.agentId) {
        const conv = await ensureDmApi(target.agentId);
        setConversations((prev) => (prev.some((c) => c.id === conv.id) ? prev : [conv, ...prev]));
        return conv.id;
      }
      if (target.peer) {
        const conv = await openLanDm({
          id: target.peer.id,
          name: target.peer.name,
          role: target.peer.role,
          color: target.peer.color,
          initial: target.peer.initial,
          host: target.peer.host,
          port: target.peer.port,
        });
        setConversations((prev) => (prev.some((c) => c.id === conv.id)
          ? prev.map((c) => (c.id === conv.id ? conv : c))
          : [conv, ...prev]));
        return conv.id;
      }
      if (target.colleague) {
        const r = await openMattermostDm(target.colleague.id);
        await refreshConversations();
        return r.conversation.id;
      }
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    }
    return null;
  }

  useEffect(() => () => composerRo.current?.disconnect(), []);

  /** 拖入代码仓库目录：绑定成这个会话的工作目录，并把右侧面板切到「代码」 */
  async function bindWorkspaceDir(convId: string, dir: string) {
    try {
      // 先把界面切过去；代码面板先不打开（避免拖入大目录就挂载面板读树/改动），等智能体改文件时再自动打开
      setActiveId(convId);
      setView('chat');
      setOpenHint(null);
      codeManualClosedRef.current = false;
      showToast('正在绑定代码目录…（智能体改文件时自动打开代码面板）');
      const r = await bindConversationWorkspace(convId, dir);
      setActiveId(convId);
      setView('chat');
      setWsVersion((v) => v + 1);
      await refreshConversations();
      const name = dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;
      // 如果本地目录的 remote 匹配已绑定的 GitLab 仓库，在提示里说明关联
      let extra = '';
      try {
        const gs = await fetchGitStatus(convId);
        if (gs.isGit && gs.remoteUrl) {
          const rp = parseGitRemotePath(gs.remoteUrl).toLowerCase();
          const links = await fetchGitlabLinks().catch(() => []);
          const hit = links.find((l) => l.projectPath.toLowerCase() === rp);
          if (hit) extra = ` · 已关联 GitLab 仓库 ${hit.projectPath}`;
        }
      } catch { /* ignore */ }
      showToast(`已绑定代码目录：${name}${extra}`);
      return r;
    } catch (e) {
      showToast(String((e as Error).message ?? e));
      return null;
    }
  }

  /** 拖动代码面板左边缘调整宽度（320px ~ 窗口宽度 - 260px） */
  function startCodeDockResize(e: { preventDefault: () => void; clientX: number; currentTarget: HTMLDivElement }) {
    if (dockTab !== 'code' || codeMax) return;
    e.preventDefault();
    const startX = e.clientX;
    const aside = e.currentTarget.parentElement;
    const startW = aside?.getBoundingClientRect().width ?? codeDockWidth ?? 480;
    const maxW = () => Math.max(360, Math.min(window.innerWidth - 260, Math.floor(window.innerWidth * 0.92)));
    let last = startW;
    const move = (ev: PointerEvent) => {
      last = Math.round(Math.min(maxW(), Math.max(320, startW + (startX - ev.clientX))));
      setCodeDockWidth(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      try { localStorage.setItem('sbot.codeDockWidth', String(last)); } catch { /* ignore */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** 把代码面板脱离主窗口，打开独立可缩放的代码窗口 */
  function detachCodeWindow() {
    if (!active) return;
    const sbot = (window as unknown as { sbot?: { openCodeWindow?: (p: { conversationId: string; title?: string }) => Promise<{ ok?: boolean; error?: string }> } }).sbot;
    if (sbot?.openCodeWindow) {
      void sbot.openCodeWindow({ conversationId: active.id, title: `代码 · ${active.title}` })
        .then((r) => {
          if (r?.ok) {
            setOutlineOpen(false);
            setCodeMax(false);
          } else if (r?.error) showToast(r.error);
        })
        .catch((e) => showToast(String((e as Error)?.message ?? e)));
      return;
    }
    window.open(
      `${location.origin}${location.pathname}?detached=code&conv=${encodeURIComponent(active.id)}`,
      '_blank',
      'width=1100,height=760',
    );
  }

  /** 点按钮选文件夹（拖拽拿不到路径时用） */
  async function pickFolderAndBind(convId: string) {
    try {
      const dir = await pickFolder();
      if (dir) await bindWorkspaceDir(convId, dir);
    } catch (e) {
      showToast(String((e as Error).message ?? e));
    }
  }

  async function unbindWorkspaceDir(convId: string) {    try {
      await unbindConversationWorkspace(convId);
      setWsVersion((v) => v + 1);
      await refreshConversations();
      showToast('已解绑代码目录，回到默认工作区');
    } catch (e) {
      showToast(String((e as Error).message ?? e));
    }
  }

  /** 移除输入框里的附件 / 文件引用 / 代码行引用（文件列表弹层与快捷入口共用） */
  function removeComposerItem(item: { key?: React.Key }) {
    const key = String(item.key ?? '');
    if (key.startsWith('att:')) {
      const idx = Number(key.slice(4));
      setAttachments((prev) => prev.filter((_, i) => i !== idx));
    } else if (key.startsWith('ref:')) {
      const path = key.slice(4);
      setFileRefs((prev) => prev.filter((x) => x.path !== path));
    } else if (key.startsWith('line:')) {
      const target = lineRefs.find((r) => `line:${r.path}:${r.start}:${r.end}` === key);
      if (target) {
        setLineRefs((prev) => prev.filter((x) => !(x.path === target.path && x.start === target.start && x.end === target.end)));
      }
    }
  }

  function addFileRef(path: string, name?: string, size?: number) {
    const clean = String(path ?? '').trim();
    if (!clean) return;
    setFileRefs((prev) => (
      prev.some((r) => r.path === clean)
        ? prev
        : [...prev, { path: clean, name: name || clean.split(/[\\/]/).pop() || clean, size }]
    ));
  }

  function addLineRef(ref: { path: string; name: string; start: number; end: number; text: string }) {
    setLineRefs((prev) => (
      prev.some((r) => r.path === ref.path && r.start === ref.start && r.end === ref.end)
        ? prev
        : [...prev, ref]
    ));
  }

  /** 代码面板里输入了工作区之外的路径：目录就绑定，文件就绑定它所在目录并打开 */
  async function openExternalPath(convId: string, p: string) {
    try {
      const st = await statPath(p);
      if (!st.exists) {
        showToast(`路径不存在：${p}`);
        return;
      }
      if (st.isDir) {
        await bindWorkspaceDir(convId, st.path);
        return;
      }
      const parent = st.path.replace(/[\\/][^\\/]+$/, '');
      setOpenHint({ convId, path: st.path });
      await bindWorkspaceDir(convId, parent);
    } catch (e) {
      showToast(String((e as Error).message ?? e));
    }
  }

  async function locateInConversation(
    conv: { id: string; title: string; workspaceDir?: string },
    r: { file: string; line: number; projectPath?: string },
  ) {
    if (!conv.workspaceDir) return;
    const normRoot = conv.workspaceDir.replace(/\\/g, '/').replace(/\/+$/, '');
    const relClean = String(r.file ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
    let found = '';
    if (relClean) {
      const st = await statPath(`${normRoot}/${relClean}`).catch(() => null);
      if (st?.exists && st.isFile) found = relClean;
    }
    if (!found) {
      try {
        const tree = await fetchWorkspaceTree(conv.id);
        const hits = tree.entries
          .filter((e) => e.type === 'file' && (e.path === relClean || e.path.endsWith(`/${relClean}`) || relClean.endsWith(`/${e.path}`)))
          .sort((a, b) => a.path.length - b.path.length);
        found = hits[0]?.path ?? '';
      } catch { /* ignore */ }
    }
    if (!found) {
      showToast(`本地代码目录里找不到 ${r.file}，请确认会话「${conv.title}」绑定的是 ${r.projectPath || '对应仓库'} 的本地目录`);
      return;
    }
    setActiveId(conv.id);
    setView('chat');
    setDrawerOpen(false);
    setDockTab('code');
    setOutlineOpen(true);
    setOpenHint({ convId: conv.id, path: `${normRoot}/${found}`, line: r.line || 1 });
  }

  /** GitLab 审查报告里点击「文件:行号」→ 跳到本地代码面板对应文件与行 */
  async function openCodeLocation(r: { conversationId: string | null; file: string; line: number; projectPath?: string }) {
    const cid = r.conversationId ?? active?.id ?? null;
    if (!cid) {
      showToast('先打开一个绑定了本地代码目录的会话');
      return;
    }
    const conv = conversations.find((c) => c.id === cid);
    if (!conv) {
      showToast('目标会话不存在');
      return;
    }
    if (!conv.workspaceDir) {
      // 没有绑定本地目录：提供一键选择目录并继续跳转
      const yes = window.confirm(
        `会话「${conv.title}」还没有绑定本地代码目录。\n\n是否现在选择 ${r.projectPath || '对应仓库'} 的本地目录？绑定后会直接打开 ${r.file}:${r.line}`,
      );
      if (!yes) {
        showToast(`会话「${conv.title}」还没有绑定本地代码目录；也可以把目录拖进该会话或到 GitLab 仓库绑定里选择本地目录`);
        return;
      }
      let dir = '';
      try {
        dir = await pickFolder();
      } catch (e) {
        showToast(String((e as Error).message ?? e));
        return;
      }
      if (!dir) return;
      const bound = await bindWorkspaceDir(cid, dir);
      if (!bound) return;
      await locateInConversation({ id: conv.id, title: conv.title, workspaceDir: bound.dir }, r);
      return;
    }
    await locateInConversation(conv, r);
  }

  /**
   * 取拖进来的文件夹路径。
   * Electron 里 webUtils 能拿到绝对路径；浏览器（开发时）拿不到，就退回系统选择框，
   * 否则用户会觉得"拖了没反应"。
   */
  async function resolveDroppedDir(e: { dataTransfer: DataTransfer }): Promise<string> {
    const direct = droppedPath(e);
    if (direct) return direct;
    try {
      showToast('这个环境拿不到文件夹路径，请在弹窗里选中它');
      return await pickFolder();
    } catch {
      return '';
    }
  }

  /** 把文件夹拖到会话列表项上，也能绑定 */
  function convDirDrop(convId: string) {
    return {
      onDragOver: (e: { preventDefault: () => void; dataTransfer: DataTransfer }) => {
        if (!isDirectoryDrag(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      },
      onDrop: async (e: { preventDefault: () => void; dataTransfer: DataTransfer }) => {
        if (!isDirectoryDrag(e)) return;
        e.preventDefault();
        const p = await resolveDroppedDir(e);
        if (p) await bindWorkspaceDir(convId, p);
      },
    };
  }

  /** 更新某个会话的待发送队列（同步维护 ref，异步流程里也能拿到最新值） */
  function updateQueue(convId: string, updater: (list: QueuedMessage[]) => QueuedMessage[]) {
    const next = updater(queuedRef.current[convId] ?? []);
    const all = { ...queuedRef.current };
    if (next.length) all[convId] = next;
    else delete all[convId];
    queuedRef.current = all;
    setQueuedMap(all);
  }

  /** 把队列里的一条立即发出去（正在跑就插话 steer，否则正常发送） */
  async function sendQueuedNow(convId: string, itemId: string) {
    const item = (queuedRef.current[convId] ?? []).find((q) => q.id === itemId);
    if (!item) return;
    updateQueue(convId, (list) => list.filter((q) => q.id !== itemId));
    await sendPrepared(convId, item.text, item.parts, runningIdsRef.current.has(convId));
  }

  function removeQueued(convId: string, itemId: string) {
    updateQueue(convId, (list) => list.filter((q) => q.id !== itemId));
    setQueueEdit((cur) => (cur && cur.convId === convId && cur.id === itemId ? null : cur));
  }

  /** 保存队列项编辑（保留原有附件/引用快照） */
  function saveQueuedEdit(convId: string) {
    if (!queueEdit || queueEdit.convId !== convId) return;
    const item = (queuedRef.current[convId] ?? []).find((q) => q.id === queueEdit.id);
    if (!item) { setQueueEdit(null); return; }
    const text = queueEdit.text.trim();
    if (!text && item.parts.length === 0) {
      showToast('内容不能为空');
      return;
    }
    updateQueue(convId, (list) => list.map((q) => (q.id === queueEdit.id ? { ...q, text } : q)));
    setQueueEdit(null);
  }

  /** 拖动排序：把 fromId 移到 toId 所在位置 */
  function reorderQueued(convId: string, fromId: string, toId: string) {
    if (fromId === toId) return;
    updateQueue(convId, (list) => {
      const from = list.findIndex((q) => q.id === fromId);
      const to = list.findIndex((q) => q.id === toId);
      if (from < 0 || to < 0) return list;
      const next = [...list];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved!);
      return next;
    });
  }

  /** 全部立即发送：正在回复时逐条插话；空闲时先发第一条，其余留在队列里自动依次发送 */
  async function sendAllQueuedNow(convId: string) {
    const items = [...(queuedRef.current[convId] ?? [])];
    if (!items.length) return;
    setQueueEdit(null);
    if (!runningIdsRef.current.has(convId)) {
      const first = items[0]!;
      updateQueue(convId, (list) => list.slice(1));
      await sendPrepared(convId, first.text, first.parts, false);
      return;
    }
    updateQueue(convId, () => []);
    for (const item of items) {
      await sendPrepared(convId, item.text, item.parts, true);
    }
  }

  /** 真正把一条消息发到服务端（直接发送 / 队列自动发送 / 立即发送共用） */
  async function sendPrepared(runConv: string, text: string, parts: unknown[], isSteer: boolean) {
    if (!isSteer) {
      // 新一轮开始：复位「手动收起代码面板」标记，智能体改文件时仍可自动打开
      codeManualClosedRef.current = false;
      markRunning(runConv, true);
      setError('');
    }

    const optimistic: Message = {
      id: `local_${Date.now()}`,
      conversationId: runConv,
      authorType: 'user',
      authorId: null,
      role: 'user',
      text,
      parts,
      modelId: null,
      status: 'done',
      createdAt: Date.now(),
    };
    if (activeIdRef.current === runConv) setMessages((prev) => [...prev, optimistic]);

    const controller = new AbortController();
    if (!isSteer) abortMap.current.set(runConv, controller);
    let lastFinishedId = '';

    try {
      await sendMessage(
        runConv,
        { text, parts },
        (e) => {
          if (e.type === 'queued') {
            showToast(e.steered ? '已插话，它会马上看到' : '这条没送进去，请稍后重试');
            void refreshConversations();
            return;
          }
          if (e.type === 'compacting') {
            setCompactingConv((cur) => (e.on ? runConv : (cur === runConv ? null : cur)));
            return;
          }
          if (e.type === 'message.start') {
            setRetrievingAgent(null);
            clearStreamDelta(runConv);
            setStreamingMap((m) => ({
              ...m,
              [runConv]: {
                conversationId: runConv,
                id: e.id,
                agentId: e.agentId,
                name: e.name,
                role: e.role,
                color: e.color,
                initial: e.initial,
                avatar: e.avatar || '',
                text: '',
                tools: [],
              },
            }));
          } else if (e.type === 'retrieval.start') {
            setRetrievingAgent(e.agentId);
          } else if (e.type === 'retrieval.done') {
            setRetrievingAgent(null);
          } else if (e.type === 'message.delta') {
            queueStreamDelta(runConv, e.delta);
          } else if (e.type === 'tool') {
            setStreamingMap((m) => {
              const cur = m[runConv];
              if (!cur) return m;
              const tools = [...cur.tools];
              const idx = tools.findIndex((t) => t.toolId === e.toolId);
              if (idx >= 0) {
                tools[idx] = {
                  ...tools[idx]!,
                  name: e.name ?? tools[idx]!.name,
                  detail: e.detail ?? tools[idx]!.detail,
                  status: e.status,
                  output: e.output !== undefined ? e.output : tools[idx]!.output,
                  durationMs: e.durationMs !== undefined ? e.durationMs : tools[idx]!.durationMs,
                };
              } else {
                tools.push({ toolId: e.toolId, name: e.name ?? 'tool', detail: e.detail ?? '', status: e.status, output: e.output, durationMs: e.durationMs });
              }
              return { ...m, [runConv]: { ...cur, tools } };
            });
          } else if (e.type === 'permission.ask') {
            setPermissionReq({
              requestID: e.requestID,
              action: e.action,
              resources: e.resources,
              agentId: e.agentId,
            });
          } else if (e.type === 'form.ask') {
            setFormReq({
              formID: e.formID,
              title: e.title,
              fields: Array.isArray(e.fields) ? e.fields : [],
              agentId: e.agentId,
            });
          } else if (e.type === 'human.wait') {
            setHumanWait({
              runId: e.runId,
              conversationId: e.conversationId,
              humanId: e.humanId,
              name: e.name,
              role: e.role,
              color: e.color,
              seconds: e.seconds,
              deadline: Date.now() + e.seconds * 1000,
            });
            setWaitReply('');
            const waitConv = conversations.find((c) => c.id === runConv);
            if (!waitConv?.muted) notifyDesktop(`${e.name} · ${waitConv?.title ?? 'S-BOT'}`, '智能体在等你拍板');
          } else if (e.type === 'human.resume') {
            setHumanWait((cur) => (cur?.runId === e.runId ? null : cur));
          } else if (e.type === 'workflow.start') {
            setWorkflowRun({
              runId: e.runId,
              conversationId: e.conversationId,
              graph: e.graph,
            });
          } else if (e.type === 'workflow.node') {
            setWorkflowRun((cur) => (cur && cur.runId === e.runId ? { ...cur, currentNodeId: e.node.id } : cur));
            if (e.node.type === 'human') {
              setWorkflowApproval({ runId: e.runId, nodeId: e.node.id, title: e.node.label, nodeLabel: e.node.label });
            }
          } else if (e.type === 'workflow.approval') {
            setWorkflowApproval({ runId: e.runId, nodeId: e.nodeId, title: e.title, nodeLabel: e.title });
          } else if (e.type === 'workflow.done') {
            setWorkflowRun(null);
            setWorkflowApproval(null);
          } else if (e.type === 'message.error') {
            clearStreaming(runConv);
            markRunning(runConv, false);
            showToast(`执行失败：${String(e.error ?? '未知错误')}`);
          } else if (e.type === 'message.end') {
            lastFinishedId = e.savedId;
            clearStreaming(runConv);
            const who = agents.find((a) => a.id === e.agentId)?.name ?? '智能体';
            const doneConv = conversations.find((c) => c.id === runConv);
            if (!doneConv?.muted) notifyDesktop(`${who} · ${doneConv?.title ?? 'S-BOT'}`, e.text.slice(0, 90));
            if (activeIdRef.current === runConv) {
              setMessages((prev) => [
                ...prev,
                {
                  id: e.savedId,
                  conversationId: runConv,
                  authorType: 'agent',
                  authorId: e.agentId,
                  role: 'assistant',
                  text: e.text,
                  parts: e.parts ?? [],
                  modelId: null,
                  status: 'done',
                  createdAt: e.createdAt,
                },
              ]);
            } else {
              setUnread((prev) => ({ ...prev, [runConv]: (prev[runConv] ?? 0) + 1 }));
            }
          } else if (e.type === 'task.confirm') {
            if (!conversations.find((c) => c.id === runConv)?.muted) notifyDesktop('S-BOT', '有任务等你确认');
            if (activeIdRef.current === runConv) setMessages((prev) => [...prev, e.message]);
            else setUnread((prev) => ({ ...prev, [runConv]: (prev[runConv] ?? 0) + 1 }));
            void refreshTasks();
            showToast('有任务等你确认');
          } else if (e.type === 'task.bound') {
            void refreshTasks();
            showToast(`已把这次议题绑定为任务：${e.task.title}`);
          } else if (e.type === 'execution.plan') {
            if (activeIdRef.current === runConv) {
              setMessages((prev) => (prev.some((m) => m.id === e.message.id) ? prev : [...prev, e.message]));
            }
            showToast('技术评审结束，可以开始实现');
          }
        },
        controller.signal,
      );
    } catch (e) {
      if (!controller.signal.aborted) setError(String(e));
    } finally {
      if (!isSteer) {
        markRunning(runConv, false);
        clearStreaming(runConv);
        abortMap.current.delete(runConv);
        setCompactingConv((cur) => (cur === runConv ? null : cur));
        // 当前这一轮结束：队列里还有消息就自动发下一条
        const next = queuedRef.current[runConv]?.[0];
        if (next) {
          updateQueue(runConv, (list) => list.slice(1));
          void sendPrepared(runConv, next.text, next.parts, false);
        } else if (lastFinishedId && !controller.signal.aborted) {
          // 这一轮正常结束：检测对话过程是否产生了可以登记的任务
          const finishedId = lastFinishedId;
          window.setTimeout(() => { void maybeSuggestTask(runConv, finishedId); }, 700);
        }
      }
      refreshConversations();
      // 跑完也把光标放回输入框，方便连续对话
      requestAnimationFrame(() => senderRef.current?.focus());
    }
  }

  /** 按步骤顺序执行首页任务链：等当前步骤执行完并收集输出，再把它作为前序结果交给下一步 */
  async function runHomeChain(initialChain: HomeChainView, openChoice = false): Promise<void> {
    const chainId = initialChain.id;
    if (initialChain.status === 'confirming') return;
    if (chainRunsRef.current.has(chainId)) return;
    const handle: { cancelled: boolean; steps?: HomeChainStepView[]; activeIndex?: number; rerun?: boolean } = { cancelled: false };
    const steps: HomeChainStepView[] = initialChain.steps.map((s) => ({ ...s }));
    handle.steps = steps;
    chainRunsRef.current.set(chainId, handle);
    let choiceShown = !openChoice;

    const syncChain = (patch: Partial<HomeChainView>) => {
      setHomeChain((prev) => (prev && prev.id === chainId ? { ...prev, ...patch } : prev));
      setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === chainId
        ? { ...s, updatedAt: Date.now(), chain: { ...s.chain, ...patch } }
        : s)));
    };
    const patchStep = (taskId: string, patch: Partial<HomeChainStepView>) => {
      const target = steps.find((s) => s.taskId === taskId);
      if (target) Object.assign(target, patch);
      const apply = (c: HomeChainView): HomeChainView => ({
        ...c,
        steps: c.steps.map((s) => (s.taskId === taskId ? { ...s, ...patch } : s)),
      });
      setHomeChain((prev) => (prev && prev.id === chainId ? apply(prev) : prev));
      setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === chainId
        ? { ...s, updatedAt: Date.now(), chain: apply(s.chain) }
        : s)));
    };
    const setTaskStatusSafe = async (taskId: string, status: Task['status']) => {
      try { await updateTaskApi(taskId, { status }); } catch { /* 任务状态更新失败不阻断任务链 */ }
    };
    /** 刷新/重开后恢复上一次还在执行中的步骤：等会话空闲后从消息记录里取输出；被中断的重新执行 */
    const recoverStep = async (step: HomeChainStepView): Promise<{ ok: boolean; output?: string; retry?: boolean; error?: string; handoff?: Record<string, any> | null; waitUser?: { reason?: string; question?: string } | null }> => {
      if (!step.convId) return { ok: false, retry: true };
      const deadline = Date.now() + 10 * 60 * 1000;
      for (;;) {
        if (handle.cancelled) return { ok: false, error: '已取消' };
        const lr = await fetchLiveRun(step.convId).catch(() => ({ running: false }));
        if (!lr.running) break;
        if (Date.now() >= deadline) return { ok: false, error: '等待上一步执行结束超时' };
        await new Promise((r) => window.setTimeout(r, 2000));
      }
      const msgs = await fetchMessages(step.convId, 50).catch(() => []);
      const since = (step.startedAt ?? 0) - 2000;
      const replies = msgs.filter((m) => m.authorType === 'agent'
        && m.role === 'assistant'
        && String(m.text ?? '').trim()
        && (!since || m.createdAt >= since));
      const last = replies[replies.length - 1];
      if (!last) return { ok: false, retry: true };
      if (last.status === 'error') return { ok: false, error: `上一步执行失败：${String(last.text).replace(/\s+/g, ' ').slice(0, 120)}` };
      if (last.status === 'interrupted' || last.status === 'streaming') return { ok: false, retry: true };
      const lastParts = Array.isArray(last.parts) ? (last.parts as Array<Record<string, any>>) : [];
      const handoffPart = lastParts.find((p) => p && (p.type === 'handoff' || p.type === 'handoff-new')) ?? null;
      if (handoffPart) return { ok: false, handoff: handoffPart };
      const waitPart = lastParts.find((p) => p && p.type === 'wait-user') ?? null;
      const waitUser = waitPart
        ? { reason: String(waitPart.reason ?? ''), question: String(waitPart.question ?? '') }
        : detectWaitUserText(last.text);
      if (waitUser) return { ok: false, output: last.text, waitUser };
      return { ok: true, output: last.text };
    };

    let failedStep: HomeChainStepView | null = null;
    let pausedUnassigned: HomeChainStepView | null = null;
    let handoffStep: HomeChainStepView | null = null;
    let waitingStep: HomeChainStepView | null = null;
    try {
      syncChain({ status: 'running' });
      // 先把刷新/重开时留在“执行中/等待确认”的步骤恢复或确认，再继续后面的步骤
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        if (handle.cancelled) return;
        handle.activeIndex = i;
        if (!step.agentId) {
          patchStep(step.taskId, { dispatchState: 'unassigned' });
          continue;
        }
        if (step.dispatchState === 'dispatched' || step.dispatchState === 'dispatching' || step.dispatchState === 'paused') {
          patchStep(step.taskId, { dispatchState: 'dispatched' });
          const rec = await recoverStep(step);
          if (handle.cancelled) return;
          if (rec.handoff) {
            patchStep(step.taskId, {
              convId: step.convId ?? null,
              dispatchState: 'handoff',
              pendingHandoff: toPendingHandoff(rec.handoff, step, step.convId),
              pendingUserWait: undefined,
              error: undefined,
              endedAt: Date.now(),
            });
            await setTaskStatusSafe(step.taskId, 'awaiting');
            handoffStep = step;
            break;
          } else if (rec.waitUser) {
            patchStep(step.taskId, {
              convId: step.convId ?? null,
              dispatchState: 'waiting_user',
              pendingUserWait: toPendingUserWait(rec.waitUser, rec.output ?? '', step.convId),
              pendingHandoff: undefined,
              error: undefined,
              result: undefined,
              endedAt: Date.now(),
            });
            await setTaskStatusSafe(step.taskId, 'awaiting');
            waitingStep = step;
            break;
          } else if (rec.ok && rec.output) {
            patchStep(step.taskId, {
              dispatchState: 'done',
              result: truncateChainText(rec.output, CHAIN_STEP_RESULT_MAX),
              error: undefined,
              pendingHandoff: undefined,
              pendingUserWait: undefined,
              handoffNote: undefined,
              endedAt: Date.now(),
            });
            await setTaskStatusSafe(step.taskId, 'awaiting');
          } else if (rec.retry) {
            // 上一次被刷新/断开中断：清掉状态重新执行该步骤
            patchStep(step.taskId, { dispatchState: 'pending', result: undefined, error: undefined, startedAt: undefined });
          } else {
            patchStep(step.taskId, { dispatchState: 'failed', error: rec.error || '上一步执行失败', endedAt: Date.now() });
            await setTaskStatusSafe(step.taskId, 'todo');
            failedStep = step;
            break;
          }
        }
      }
      if (!failedStep && !pausedUnassigned && !handoffStep && !waitingStep) {
        for (let i = 0; i < steps.length; i++) {
          if (handle.cancelled) return;
          handle.activeIndex = i;
          const step = steps[i]!;
          if (!step.agentId) {
            patchStep(step.taskId, { dispatchState: 'unassigned' });
            pausedUnassigned = step;
            break;
          }
          if (step.dispatchState === 'done' || step.dispatchState === 'unassigned') continue;
          if (step.dispatchState === 'handoff') {
            handoffStep = step;
            break;
          }
          if (step.dispatchState === 'waiting_user') {
            waitingStep = step;
            break;
          }
          if (step.dispatchState === 'failed' || step.dispatchState === 'blocked') {
            failedStep = step;
            break;
          }
          const basePrior = buildChainContext(steps, i);
          const prior = [basePrior, step.handoffNote ? `【转派交接说明】\n${step.handoffNote}` : '']
            .filter((part) => String(part ?? '').trim())
            .join('\n\n');
          patchStep(step.taskId, { dispatchState: 'dispatching', error: undefined, startedAt: Date.now(), endedAt: undefined });
          if (prior) {
            const prevDone = [...steps.slice(0, i)].reverse().find((s) => s.dispatchState === 'done');
            showToast(`任务链：正在把「${prevDone?.title ?? '前序步骤'}」的结果交给「${step.title}」`);
          }
          const outcome = await dispatchTaskToAgent(step.agentId, step.title, step.description, {
            open: false,
            taskId: step.taskId,
            quiet: true,
            awaitDone: true,
            context: prior,
            chainStep: true,
            onConv: (convId) => {
              patchStep(step.taskId, { convId, dispatchState: 'dispatched' });
              if (!choiceShown) {
                choiceShown = true;
                syncChain({ choiceOpen: true });
              }
            },
            onPhase: (phase) => patchStep(step.taskId, { dispatchState: phase === 'waiting' ? 'paused' : 'dispatched' }),
          });
          if (handle.cancelled) return;
          if (outcome.handoff) {
            const outcomeConv = outcome.convId ?? step.convId ?? null;
            patchStep(step.taskId, {
              convId: outcomeConv,
              dispatchState: 'handoff',
              pendingHandoff: toPendingHandoff(outcome.handoff, step, outcomeConv),
              pendingUserWait: undefined,
              error: undefined,
              result: outcome.output.trim() ? truncateChainText(outcome.output, CHAIN_STEP_RESULT_MAX) : undefined,
              endedAt: Date.now(),
            });
            await setTaskStatusSafe(step.taskId, 'awaiting');
            handoffStep = step;
            break;
          }
          if (outcome.waitUser) {
            const outcomeConv = outcome.convId ?? step.convId ?? null;
            patchStep(step.taskId, {
              convId: outcomeConv,
              dispatchState: 'waiting_user',
              pendingUserWait: toPendingUserWait(outcome.waitUser, outcome.output, outcomeConv),
              pendingHandoff: undefined,
              error: undefined,
              result: undefined,
              endedAt: Date.now(),
            });
            await setTaskStatusSafe(step.taskId, 'awaiting');
            waitingStep = step;
            break;
          }
          if (outcome.status === 'done' && outcome.output.trim()) {
            patchStep(step.taskId, {
              convId: outcome.convId ?? step.convId ?? null,
              dispatchState: 'done',
              result: truncateChainText(outcome.output, CHAIN_STEP_RESULT_MAX),
              error: undefined,
              pendingHandoff: undefined,
              pendingUserWait: undefined,
              handoffNote: undefined,
              endedAt: Date.now(),
            });
            await setTaskStatusSafe(step.taskId, 'awaiting');
            continue;
          }
          const reason = outcome.error || (outcome.status === 'interrupted' ? '执行被中断' : '智能体执行失败');
          patchStep(step.taskId, {
            convId: outcome.convId ?? step.convId ?? null,
            dispatchState: 'failed',
            error: reason,
            endedAt: Date.now(),
          });
          await setTaskStatusSafe(step.taskId, 'todo');
          failedStep = step;
          break;
        }
      }
      if (failedStep) {
        for (const s of steps) {
          if (!s.agentId) continue;
          if (s.dispatchState === 'pending' || s.dispatchState === 'dispatching' || s.dispatchState === 'dispatched' || s.dispatchState === 'paused') {
            patchStep(s.taskId, { dispatchState: 'blocked', error: `前序步骤「${failedStep.title}」失败，未执行`, endedAt: Date.now() });
          }
        }
      }
      if (handoffStep) {
        for (const s of steps) {
          if (s.index <= handoffStep.index) continue;
          if (s.dispatchState === 'pending' || s.dispatchState === 'dispatching' || s.dispatchState === 'dispatched' || s.dispatchState === 'paused') {
            patchStep(s.taskId, { dispatchState: 'blocked', error: `前序步骤「${handoffStep.title}」等待转派确认，未执行`, endedAt: Date.now() });
          }
        }
      }
      if (waitingStep) {
        for (const s of steps) {
          if (s.index <= waitingStep.index) continue;
          if (s.dispatchState === 'pending' || s.dispatchState === 'dispatching' || s.dispatchState === 'dispatched' || s.dispatchState === 'paused') {
            patchStep(s.taskId, { dispatchState: 'blocked', error: `前序步骤「${waitingStep.title}」等待用户确认，未执行`, endedAt: Date.now() });
          }
        }
      }
      if (handle.cancelled) return;
      syncChain({ status: 'running', choiceOpen: false });
      await refreshTasks().catch(() => {});
      const doneCount = steps.filter((s) => s.dispatchState === 'done').length;
      const failedCount = steps.filter((s) => s.dispatchState === 'failed' || s.dispatchState === 'blocked').length;
      if (failedStep) {
        showToast(`任务链已暂停：「${failedStep.title}」失败，${failedCount} 个步骤未完成，可重试未完成步骤`);
      } else if (handoffStep) {
        showToast(`任务链已暂停：「${handoffStep.title}」需要确认转派，确认后会自动继续执行后续步骤`);
      } else if (waitingStep) {
        showToast(`任务链已暂停：「${waitingStep.title}」正在等待你确认或补充信息，回复后再继续下一步`);
      } else if (pausedUnassigned) {
        showToast(`任务链等待指派：步骤「${pausedUnassigned.title}」没有匹配到智能体，请选择或新建智能体后继续`);
      } else if (steps.length > 0) {
        showToast(`任务链已按顺序完成 ${doneCount}/${steps.length} 个步骤`);
      }
    } finally {
      chainRunsRef.current.delete(chainId);
      const shouldRerun = !!handle.rerun && !handle.cancelled
        && steps.some((s) => s.agentId && s.dispatchState === 'pending')
        && !steps.some((s) => s.dispatchState === 'failed' || s.dispatchState === 'blocked');
      if (shouldRerun) {
        const next: HomeChainView = {
          ...initialChain,
          steps: steps.map((s) => ({ ...s })),
          status: 'running',
          choiceOpen: false,
        };
        setHomeChain((prev) => (prev && prev.id === chainId ? next : prev));
        setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.id === chainId
          ? { ...s, updatedAt: Date.now(), chain: next }
          : s)));
        window.setTimeout(() => { void runHomeChain(next, false); }, 80);
      }
    }
  }

  /** 把失败/被阻塞的步骤恢复为待执行，用于手动继续或更换智能体后的自动继续 */
  function buildResumeChain(cur: HomeChainView): HomeChainView {
    const steps = cur.steps.map((s) => {
      if (!s.agentId) return { ...s, dispatchState: 'unassigned' as const };
      if (s.dispatchState === 'failed' || s.dispatchState === 'blocked') {
        return { ...s, dispatchState: 'pending' as const, error: undefined, result: undefined, pendingHandoff: undefined, pendingUserWait: undefined, endedAt: undefined };
      }
      return s;
    });
    return { ...cur, steps, status: 'running', choiceOpen: false };
  }

  /** 手动继续/重试任务链：把失败和被中止的步骤恢复为待执行，再按顺序跑未完成的步骤 */
  function resumeHomeChain() {
    const cur = homeChain;
    if (!cur || cur.status === 'planning' || cur.status === 'confirming' || chainRunsRef.current.has(cur.id)) return;
    if (cur.steps.some((s) => s.dispatchState === 'handoff' || s.dispatchState === 'waiting_user')) {
      showToast('还有步骤等待你确认或处理，请先处理步骤卡片中的确认项');
      return;
    }
    const next = buildResumeChain(cur);
    setHomeChain(next);
    void runHomeChain(next, false);
  }

  /** 给任务链步骤指派/更换智能体：更新任务负责人，并在没有活动运行时自动继续执行 */
  async function assignChainAgentToStep(taskId: string, agent: { id: string; name: string }): Promise<boolean> {
    const cur = homeChain;
    if (!cur || cur.status === 'planning') { showToast('任务链尚未生成完成'); return false; }
    const targetIdx = cur.steps.findIndex((s) => s.taskId === taskId);
    if (targetIdx < 0) { showToast('找不到该任务链步骤'); return false; }
    const target = cur.steps[targetIdx]!;
    if (target.dispatchState === 'done') { showToast('该步骤已完成，无需更换智能体'); return false; }
    if (target.dispatchState === 'dispatching' || target.dispatchState === 'dispatched' || target.dispatchState === 'paused') {
      showToast('该步骤正在执行中，请等待完成后再更换智能体');
      return false;
    }
    const pendingNote = target.pendingHandoff
      ? [
        target.pendingHandoff.summary ? `转派说明：${target.pendingHandoff.summary}` : '',
        target.pendingHandoff.reason ? `转派原因：${target.pendingHandoff.reason}` : '',
      ].filter(Boolean).join('\n')
      : target.handoffNote;
    const confirming = cur.status === 'confirming';
    const patch: Partial<HomeChainStepView> = {
      agentId: agent.id,
      agentName: agent.name,
      convId: null,
      dispatchState: 'pending',
      error: undefined,
      result: undefined,
      pendingHandoff: undefined,
      pendingUserWait: undefined,
      handoffNote: pendingNote,
      startedAt: undefined,
      endedAt: undefined,
    };
    const wasFailed = target.dispatchState === 'failed';
    const wasHandoff = target.dispatchState === 'handoff';
    const wasWaitingUser = target.dispatchState === 'waiting_user';
    const blockedByEarlier = cur.steps.slice(0, targetIdx)
      .some((s) => s.dispatchState === 'failed' || s.dispatchState === 'blocked' || s.dispatchState === 'handoff' || s.dispatchState === 'waiting_user');
    const nextSteps = cur.steps.map((s, idx) => {
      if (idx === targetIdx) return { ...s, ...patch };
      if ((wasFailed || wasHandoff || wasWaitingUser) && idx > targetIdx && s.agentId
        && (s.dispatchState === 'blocked' || /等待(转派|用户确认)/.test(s.error ?? ''))) {
        return { ...s, dispatchState: 'pending' as const, error: undefined, endedAt: undefined };
      }
      return s;
    });

    const run = chainRunsRef.current.get(cur.id);
    let nextForRun: HomeChainView | null = null;
    if (run) {
      // 运行中的链路：同步修改运行副本；如果该步骤已经跑过（之前未指派被跳过），结束后补跑一轮
      if (run.steps) {
        const live = run.steps.find((s) => s.taskId === taskId);
        if (live) Object.assign(live, patch);
      }
      if (run.activeIndex != null && targetIdx <= run.activeIndex) run.rerun = true;
      setHomeChain((prev) => (prev && prev.id === cur.id
        ? { ...prev, steps: prev.steps.map((s) => (s.taskId === taskId ? { ...s, ...patch } : s)) }
        : prev));
      setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
        ? { ...s, updatedAt: Date.now(), chain: { ...s.chain, steps: s.chain.steps.map((x) => (x.taskId === taskId ? { ...x, ...patch } : x)) } }
        : s)));
    } else {
      nextForRun = { ...cur, steps: nextSteps, status: confirming ? 'confirming' : 'running', choiceOpen: false };
      setHomeChain(nextForRun);
      setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
        ? { ...s, updatedAt: Date.now(), chain: nextForRun! }
        : s)));
    }

    try {
      await updateTaskApi(taskId, { assigneeId: agent.id, conversationId: null, status: 'todo' });
    } catch { /* 任务同步失败不阻断任务链 */ }
    void refreshTasks();

    const changed = !!target.agentId && target.agentId !== agent.id;
    const action = target.agentId ? (changed ? `已更换智能体为「${agent.name}」` : `已重新指派「${agent.name}」`) : `已指派智能体「${agent.name}」`;
    if (confirming) {
      showToast(`${action}；确认执行后才会开始任务链`);
    } else if (!run && blockedByEarlier) {
      showToast(`${action}；请先处理前序等待处理的步骤后再继续执行`);
    } else {
      showToast(`${action}，任务链将继续执行`);
    }
    if (!confirming && !run && nextForRun && !blockedByEarlier) {
      const chainToRun = nextForRun;
      window.setTimeout(() => { void runHomeChain(chainToRun, false); }, 0);
    }
    return true;
  }

  async function handleAssignChainAgent(taskId: string, agentId: string): Promise<boolean> {
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) { showToast('找不到该智能体'); return false; }
    return assignChainAgentToStep(taskId, { id: agent.id, name: agent.name });
  }

  /** 接受任务链步骤的转派：切到目标智能体，把原始任务（含转派说明与前序结果）重新派发，完成后继续后续步骤 */
  async function acceptChainHandoff(taskId: string, agentId: string): Promise<void> {
    const cur = homeChain;
    if (!cur || cur.status === 'planning') return;
    const idx = cur.steps.findIndex((s) => s.taskId === taskId);
    if (idx < 0) return;
    const step = cur.steps[idx]!;
    if (step.dispatchState !== 'handoff') return;
    const agent = agents.find((a) => a.id === agentId);
    if (!agent) { showToast('找不到要转交的智能体'); return; }
    const pending = step.pendingHandoff;
    const note = [
      pending?.summary ? `转派说明：${pending.summary}` : '',
      pending?.reason ? `转派原因：${pending.reason}` : '',
    ].filter(Boolean).join('\n') || step.handoffNote;
    const nextSteps = cur.steps.map((s, i) => {
      if (i === idx) {
        return {
          ...s,
          agentId: agent.id,
          agentName: agent.name,
          convId: null,
          dispatchState: 'pending' as const,
          error: undefined,
          result: undefined,
          startedAt: undefined,
          endedAt: undefined,
          pendingHandoff: undefined,
          pendingUserWait: undefined,
          handoffNote: note,
        };
      }
      if (i > idx && s.agentId && (s.dispatchState === 'blocked' || /等待(转派|用户确认)/.test(s.error ?? ''))) {
        return { ...s, dispatchState: 'pending' as const, error: undefined, endedAt: undefined };
      }
      return s;
    });
    const next: HomeChainView = { ...cur, steps: nextSteps, status: 'running', choiceOpen: false };
    setHomeChain(next);
    setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
      ? { ...s, updatedAt: Date.now(), chain: next }
      : s)));
    try {
      await updateTaskApi(taskId, { assigneeId: agent.id, conversationId: null, status: 'todo' });
    } catch { /* 任务同步失败不阻断任务链继续 */ }
    void refreshTasks();
    showToast(`已同意转交给「${agent.name}」，正在重新执行该步骤并继续后续步骤`);
    window.setTimeout(() => {
      if (!chainRunsRef.current.has(next.id)) void runHomeChain(next, false);
    }, 80);
  }

  /** 智能体在等待用户确认/补充信息：用户在会话里回复并等它输出后，取最新回复作为步骤结果继续下一步 */
  async function continueChainWait(taskId: string): Promise<void> {
    const cur = homeChain;
    if (!cur) return;
    const idx = cur.steps.findIndex((s) => s.taskId === taskId);
    if (idx < 0) return;
    const step = cur.steps[idx]!;
    if (step.dispatchState !== 'waiting_user') return;
    if (!step.convId) { showToast('找不到该步骤的会话'); return; }
    const lr = await fetchLiveRun(step.convId).catch(() => ({ running: false }));
    if (lr.running) { showToast('智能体还在回复中，请等它输出完成后再继续'); return; }
    const msgs = await fetchMessages(step.convId, 50).catch(() => []);
    const waitAt = step.pendingUserWait?.createdAt ?? step.endedAt ?? step.startedAt ?? 0;
    const replies = msgs.filter((m) => m.authorType === 'agent'
      && m.role === 'assistant'
      && String(m.text ?? '').trim()
      && m.createdAt > waitAt + 100);
    const last = replies[replies.length - 1];
    if (!last) {
      showToast('还没有看到智能体的新回复，请先在会话里回复并等它处理完成，再点「已回复，继续下一步」');
      return;
    }
    const parts = Array.isArray(last.parts) ? (last.parts as Array<Record<string, any>>) : [];
    const handoffPart = parts.find((p) => p && (p.type === 'handoff' || p.type === 'handoff-new')) ?? null;
    const waitPart = parts.find((p) => p && p.type === 'wait-user') ?? null;
    const text = String(last.text ?? '').trim();

    if (handoffPart) {
      const nextSteps = cur.steps.map((s, i) => {
        if (i === idx) {
          return {
            ...s,
            dispatchState: 'handoff' as const,
            pendingHandoff: toPendingHandoff(handoffPart, s, step.convId),
            pendingUserWait: undefined,
            error: undefined,
            result: truncateChainText(text, CHAIN_STEP_RESULT_MAX),
            endedAt: Date.now(),
          };
        }
        if (i > idx && s.agentId && (s.dispatchState === 'pending' || s.dispatchState === 'blocked')) {
          return { ...s, dispatchState: 'blocked' as const, error: `前序步骤「${step.title}」等待转派确认，未执行`, endedAt: Date.now() };
        }
        return s;
      });
      const next: HomeChainView = { ...cur, steps: nextSteps, status: 'running', choiceOpen: false };
      setHomeChain(next);
      setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
        ? { ...s, updatedAt: Date.now(), chain: next }
        : s)));
      showToast('智能体建议转派，请确认转交后继续');
      return;
    }

    const waitUser = waitPart
      ? { reason: String(waitPart.reason ?? ''), question: String(waitPart.question ?? '') }
      : detectWaitUserText(text);
    if (waitUser) {
      const nextSteps = cur.steps.map((s, i) => (i === idx
        ? {
            ...s,
            pendingUserWait: toPendingUserWait(waitUser, text, step.convId),
            error: undefined,
            startedAt: step.startedAt ?? s.startedAt,
            endedAt: Date.now(),
          }
        : s));
      const next: HomeChainView = { ...cur, steps: nextSteps, status: 'running', choiceOpen: false };
      setHomeChain(next);
      setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
        ? { ...s, updatedAt: Date.now(), chain: next }
        : s)));
      showToast('智能体仍在等待你的确认或补充信息，请继续回复后再试');
      return;
    }

    const nextSteps = cur.steps.map((s, i) => {
      if (i === idx) {
        return {
          ...s,
          dispatchState: 'done' as const,
          result: truncateChainText(text, CHAIN_STEP_RESULT_MAX),
          pendingUserWait: undefined,
          pendingHandoff: undefined,
          handoffNote: undefined,
          error: undefined,
          endedAt: Date.now(),
        };
      }
      if (i > idx && s.agentId && (s.dispatchState === 'blocked' || (s.dispatchState === 'pending' && /等待(转派|用户确认)/.test(s.error ?? '')))) {
        return { ...s, dispatchState: 'pending' as const, error: undefined, endedAt: undefined };
      }
      return s;
    });
    const next: HomeChainView = { ...cur, steps: nextSteps, status: 'running', choiceOpen: false };
    setHomeChain(next);
    setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
      ? { ...s, updatedAt: Date.now(), chain: next }
      : s)));
    try { await updateTaskApi(step.taskId, { status: 'awaiting' }); } catch { /* 任务同步失败不阻断任务链 */ }
    void refreshTasks();
    showToast('已确认智能体回复，任务链继续下一步');
    window.setTimeout(() => {
      if (!chainRunsRef.current.has(next.id)) void runHomeChain(next, false);
    }, 80);
  }

  /** 暂不转派：保留原始任务，清除等待转派状态，后续可更换智能体或重试该步骤 */
  function dismissChainHandoff(taskId: string): void {
    const cur = homeChain;
    if (!cur) return;
    const next: HomeChainView = {
      ...cur,
      steps: cur.steps.map((s) => (s.taskId === taskId && s.dispatchState === 'handoff'
        ? {
            ...s,
            dispatchState: 'failed' as const,
            pendingHandoff: undefined,
            error: '已暂不转派；可更换智能体，或点击「继续执行」重新尝试该步骤',
            endedAt: Date.now(),
          }
        : s)),
    };
    setHomeChain(next);
    setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
      ? { ...s, updatedAt: Date.now(), chain: next }
      : s)));
    showToast('已暂不转派，可更换智能体或重试该步骤');
  }

  async function handleCreateChainAgent(taskId: string, draft: ChainAgentDraft): Promise<{ id: string; name: string }> {
    const name = draft.name.trim();
    const role = draft.role.trim();
    if (!name || !role) throw new Error('请填写智能体名字和职位');
    const colors = ['#5B8CFF', '#3DDC97', '#F5A524', '#C77DFF', '#FF7A9C', '#37C3D6', '#A0E85C', '#FF9F5A'];
    const color = colors[agents.length % colors.length]!;
    const description = draft.description.trim() || `负责「${role}」相关工作`;
    const agent = await createAgentApi({
      name,
      role,
      color,
      description,
      skills: draft.skills,
      systemPrompt: draft.systemPrompt.trim() || `你是${name}，${role}。${description}`,
      modelId: null,
      visibility: 'team',
      tools: { read: true, web: false, shell: true },
      kbIds: [],
    });
    setAgents((prev) => (prev.some((a) => a.id === agent.id) ? prev : [...prev, agent]));
    const ok = await assignChainAgentToStep(taskId, { id: agent.id, name: agent.name });
    if (!ok) throw new Error('智能体已创建，但指派给任务链步骤失败');
    return { id: agent.id, name: agent.name };
  }

  function applyHomeActionTheme(action: HomeActionView) {
    if (action.status !== 'completed' || action.actionId !== 'theme.configure') return;
    const theme = String(action.result?.theme ?? '');
    if (theme === 'dark' || theme === 'light' || theme === 'system') {
      setThemeMode(theme);
      showToast(`已切换为${theme === 'dark' ? '深色' : theme === 'light' ? '浅色' : '跟随系统'}主题`);
    }
  }

  /** 工作台配置完成后写入首页历史会话（只保存脱敏结果，不保存密码/Key/私钥） */
  function recordHomeActionHistory(action: HomeActionView) {
    if (action.status !== 'completed') return;
    const nowAt = Date.now();
    const summary = typeof action.result?.summary === 'string' ? action.result.summary : '';
    const title = action.actionId === 'theme.configure'
      ? `配置主题：${String(action.result?.themeLabel ?? action.result?.theme ?? '')}`
      : action.actionId === 'ragflow.configure'
        ? `配置 RAGFlow（启用 ${String(action.result?.enabledCount ?? action.selectedKbIds?.length ?? 0)} 个知识库）`
        : action.actionId === 'server.connect'
          ? action.result?.server
            ? `连接服务器 ${String(action.result.server.name)}（${String(action.result.server.host)}）`
            : '连接服务器'
          : (summary || action.title);
    const snapshot: HomeActionView = {
      kind: 'workbench',
      id: action.id,
      actionId: action.actionId,
      title: action.title,
      reply: action.reply,
      status: 'completed',
      fields: [],
      values: {},
      result: action.result,
      ...(action.selectedKbIds ? { selectedKbIds: action.selectedKbIds } : {}),
    };
    const sessionId = `hact_${action.id}`;
    setHomeSessions((prev) => {
      const existing = prev.find((s) => s.id === sessionId);
      const entry: HomeSession = {
        id: sessionId,
        kind: 'workbench',
        title,
        createdAt: existing?.createdAt ?? nowAt,
        updatedAt: nowAt,
        action: snapshot,
      };
      return [entry, ...prev.filter((s) => s.id !== sessionId)].slice(0, 30);
    });
  }

  function commitHomeAction(next: HomeActionView) {
    setHomeAction(next);
    applyHomeActionTheme(next);
    recordHomeActionHistory(next);
  }

  async function handleHomeActionExecute(values: Record<string, string>) {
    if (!homeAction) return;
    try {
      const next = await executeHomeAction(homeAction.id, { values });
      commitHomeAction(next);
      if (next.status === 'error' && next.error) showToast(next.error);
      else if (next.status === 'select_kb') showToast('RAGFlow 连接成功，请勾选要启用的知识库');
      else if (next.status === 'completed') {
        const summary = typeof next.result?.summary === 'string' ? next.result.summary : '';
        showToast(summary || (next.actionId === 'ragflow.configure'
          ? 'RAGFlow 已配置完成'
          : next.actionId === 'server.connect'
            ? '服务器已连接，智能体免密密钥已生成'
            : '配置已完成'));
      }
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    }
  }

  async function handleHomeActionSelectKb(ids: string[]) {
    if (!homeAction) return;
    try {
      const next = await selectHomeActionKb(homeAction.id, ids);
      commitHomeAction(next);
      showToast(`已保存，启用 ${ids.length} 个知识库`);
    } catch (e) {
      showToast(String((e as Error)?.message ?? e));
    }
  }

  async function handleHomeActionCancel() {
    if (!homeAction) return;
    const id = homeAction.id;
    setHomeAction(null);
    await cancelHomeAction(id);
  }

  /** 首页一句话输入：AI 拆解任务链 → 创建任务 → 按步骤顺序派发给智能体，不跳离首页，由用户决定是否进入智能体跟踪 */
  async function handleHomeChainPrompt(text: string, parts: HomeAttachmentPart[] = []): Promise<void> {
    const rawPrompt = String(text ?? '').trim();
    const promptText = rawPrompt || (parts.length ? '请查看我上传的文件并给出处理建议。' : '');
    if (!promptText) return;
    const fileNames = parts.map((p) => String(p.name ?? '').trim()).filter(Boolean);

    // 正在配置工作台：输入框里的内容作为配置回复（补全字段、选择主题等）
    if (homeAction && homeAction.status !== 'completed') {
      try {
        const next = await replyHomeAction(homeAction.id, { text: promptText });
        commitHomeAction(next);
        if (next.status === 'error' && next.error) showToast(next.error);
        else if (next.status === 'select_kb') showToast('RAGFlow 连接成功，请勾选要启用的知识库');
      } catch (e) {
        showToast(String((e as Error)?.message ?? e));
      }
      return;
    }
    if (homeAction && homeAction.status === 'completed') setHomeAction(null);

    const creatorName = (profile.name && profile.name !== '未知') ? profile.name : (user?.name ?? '未知');
    const planningId = `chain_planning_${Date.now()}`;
    setHomeChain({
      id: planningId,
      title: '正在拆解任务链…',
      summary: '',
      prompt: promptText,
      status: 'planning',
      steps: [],
      choiceOpen: false,
      stayTracking: false,
      createdAt: Date.now(),
    });

    // 首页当前对话的上文：让 AI 理解追问、指代和情绪变化（重新开新会话时为空）
    const priorHistory = homeCompanion
      .slice(-16)
      .filter((m) => m.text.trim())
      .map((m) => ({ role: (m.role === 'bot' ? 'assistant' : 'user') as 'user' | 'assistant', content: m.text.slice(0, 4000) }));

    let plan;
    try {
      plan = await createTaskChain({ prompt: promptText, creatorName, history: priorHistory, parts });
    } catch (e) {
      setHomeChain(null);
      throw e;
    }

    // 工作台配置：展示交互式配置卡片
    if (plan.kind === 'workbench') {
      setHomeChain(null);
      setHomeCompanion([]);
      setHomeAction(plan);
      applyHomeActionTheme(plan);
      return;
    }

    // 闲聊 / 心情 / 天气等：不走任务链，直接在首页陪伴对话里回复
    if (plan.kind === 'chat') {
      const nowAt = Date.now();
      const continuing = !!homeCurrentSessionId && homeCompanion.length > 0 && !homeChain;
      const sid = continuing && homeCurrentSessionId ? homeCurrentSessionId : `hchat_${nowAt.toString(36)}`;
      const base = continuing ? homeCompanion : [];
      setHomeCurrentSessionId(sid);
      setHomeChain(null);
      setHomeCompanion([
        ...base.slice(-11),
        { id: `cu_${nowAt}`, role: 'user', text: promptText, at: nowAt, ...(fileNames.length ? { files: fileNames } : {}) },
        { id: `cb_${nowAt}`, role: 'bot', text: plan.reply, at: nowAt + 1, suggestions: plan.suggestions ?? [] },
      ]);
      return;
    }

    setHomeCurrentSessionId(plan.id);
    setHomeCompanion([]);
    const steps: HomeChainStepView[] = plan.steps.map((s, i) => ({
      index: i + 1,
      taskId: s.taskId,
      title: s.title,
      description: s.description,
      priority: s.priority,
      agentId: s.agentId || null,
      agentName: s.agentName || (s.agentId ? (agents.find((a) => a.id === s.agentId)?.name ?? '智能体') : '未指派'),
      dispatchState: s.agentId ? 'pending' : 'unassigned',
      convId: null,
    }));
    const chain: HomeChainView = {
      id: plan.id,
      title: plan.title,
      summary: plan.summary,
      prompt: promptText,
      fallback: plan.fallback,
      sequential: true,
      status: 'confirming',
      steps,
      choiceOpen: false,
      stayTracking: false,
      createdAt: Date.now(),
    };
    setHomeChain(chain);
    void saveTaskChain({ ...chain, updatedAt: Date.now() }).catch(() => { /* 状态变化时仍会重试保存 */ });
    void refreshTasks();
    showToast('任务链已生成，请检查拆解步骤和智能体分配，确认无误后点击「确认执行」');
  }

  /** 用户确认任务链（未调整或调整完智能体后）才真正开始顺序执行 */
  function confirmHomeChain(): void {
    const cur = homeChain;
    if (!cur || cur.status !== 'confirming') return;
    if (cur.steps.length === 0) { showToast('任务链还没有步骤'); return; }
    if (cur.steps.some((s) => !s.agentId)) {
      showToast('还有步骤未指派智能体，请先选择或新建智能体');
      return;
    }
    const next: HomeChainView = {
      ...cur,
      status: 'running',
      choiceOpen: false,
      steps: cur.steps.map((s) => ({
        ...s,
        dispatchState: s.dispatchState === 'unassigned' ? 'pending' : s.dispatchState,
        error: undefined,
      })),
    };
    setHomeChain(next);
    setHomeSessions((prev) => prev.map((s) => (s.kind === 'chain' && s.chain && s.id === cur.id
      ? { ...s, updatedAt: Date.now(), chain: next }
      : s)));
    void saveTaskChain({ ...next, updatedAt: Date.now() }).catch(() => { /* 后续状态变化仍会重试保存 */ });
    void runHomeChain(next, true);
  }

  /** 打开/切换首页历史会话（陪伴对话或任务链） */
  function openHomeSession(id: string) {
    const s = homeSessions.find((x) => x.id === id);
    if (!s) return;
    setHomeCurrentSessionId(s.id);
    setHomeAction(null);
    if (s.kind === 'workbench' && s.action) {
      setHomeChain(null);
      setHomeCompanion([]);
      setHomeAction({ ...s.action, status: 'completed', fields: [], values: {} });
    } else if (s.kind === 'chain' && s.chain) {
      setHomeCompanion([]);
      const stored: HomeChainView = { ...s.chain, choiceOpen: false };
      setHomeChain(stored);
      const unfinished = stored.sequential
        && stored.status !== 'planning'
        && stored.status !== 'confirming'
        && !stored.steps.some((x) => !x.agentId || x.dispatchState === 'unassigned')
        && stored.steps.some((x) => x.agentId && (x.dispatchState === 'pending' || x.dispatchState === 'dispatching' || x.dispatchState === 'dispatched' || x.dispatchState === 'paused'));
      if (unfinished) void runHomeChain(stored, false);
    } else {
      setHomeChain(null);
      setHomeCompanion(s.companion ?? []);
    }
  }

  function deleteHomeSession(id: string) {
    const target = homeSessions.find((x) => x.id === id);
    const runningChain = chainRunsRef.current.get(id);
    if (runningChain) runningChain.cancelled = true;
    if (target?.kind === 'chain') void deleteTaskChain(id);
    setHomeSessions((prev) => prev.filter((s) => s.id !== id));
    if (homeCurrentSessionId === id) {
      setHomeCurrentSessionId(null);
      if (target?.kind === 'chain') setHomeChain((c) => (c && c.id === id ? null : c));
      else if (target?.kind === 'workbench') {
        if (target.action?.id && homeAction?.id === target.action.id) setHomeAction(null);
      } else setHomeCompanion([]);
    }
  }

  function startNewHomeSession() {
    setHomeChain(null);
    setHomeCompanion([]);
    setHomeAction(null);
    setHomeCurrentSessionId(null);
  }

  async function handleSend(override?: string, targetConvId?: string) {
    const text = (override ?? input).trim();
    const refParts = override ? [] : fileRefs.map((r) => ({ type: 'file-ref', name: r.name, path: r.path, size: r.size ?? 0, mime: '' }));
    const lineParts = override ? [] : lineRefs.map((r) => ({ type: 'file-lines', name: r.name, path: r.path, start: r.start, end: r.end, text: r.text }));
    const parts = override ? [] : [...attachments.map((a) => ({ ...a })), ...refParts, ...lineParts];
    const runConv = targetConvId ?? activeId;
    if ((!text && parts.length === 0) || !runConv) return;

    if (!override) {
      setInput('');
      delete draftsRef.current[runConv];
      // 发完消息后光标留在输入框，方便接着打字
      requestAnimationFrame(() => senderRef.current?.focus());
    }
    setAttachments([]);
    setFileRefs([]);
    setLineRefs([]);

    // 正在回复：先放到输入框上方的待发送队列，等这一轮结束自动发出
    if (runningIdsRef.current.has(runConv)) {
      const item: QueuedMessage = {
        id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        text,
        parts,
        createdAt: Date.now(),
      };
      updateQueue(runConv, (list) => [...list, item]);
      showToast('已加入待发送队列，当前回复结束后自动发送');
      return;
    }

    await sendPrepared(runConv, text, parts, false);
  }

  function handleStop() {
    const convId = activeId;
    if (!convId) return;
    const isLiveSnapshot = liveMarked.current.has(convId);
    if (!isLiveSnapshot && streaming?.conversationId === convId && streaming.text) {
      const s = streaming;
      setMessages((prev) => [
        ...prev,
        {
          id: `partial_${Date.now()}`,
          conversationId: convId,
          authorType: 'agent',
          authorId: s.agentId,
          role: 'assistant',
          text: s.text,
          parts: [],
          modelId: null,
          status: 'interrupted',
          createdAt: Date.now(),
        },
      ]);
    }
    clearStreaming(convId);
    const ctl = abortMap.current.get(convId);
    if (ctl) {
      ctl.abort();
    } else {
      // 刷新/切页面后本地没有 SSE 控制器：调用服务端停止接口，后台把已生成部分落库为 interrupted
      void stopConversationRun(convId).catch(() => { /* ignore */ });
    }
    // running 标记由 handleSend 的 finally 或 live 轮询统一清理
  }

  /** 实验室：真实群聊 → 工位块分组（群里的智能体坐一起） */
  const labGroups = useMemo(
    () =>
      conversations
        .filter((c) => c.type === 'group')
        .map((c) => ({
          id: c.id,
          title: c.title,
          memberIds: c.members.filter((m) => m.memberType === 'agent').map((m) => m.memberId),
        })),
    [conversations],
  );

  /** 实验室右侧动态：各会话最后一条消息（新的在前） */
  const labFeed = useMemo(
    () =>
      conversations
        .filter((c) => c.lastMessage)
        .sort((a, b) => (b.lastMessage?.at ?? 0) - (a.lastMessage?.at ?? 0))
        .slice(0, 12)
        .map((c) => {
          const lm = c.lastMessage!;
          const m = c.members.find((x) => x.name === lm.authorName);
          return {
            who: lm.authorName,
            color: m?.color ?? '#ffc46b',
            text: lm.text.replace(/\s+/g, ' ').slice(0, 64),
            at: lm.at,
          };
        }),
    [conversations],
  );

  /** 实验室里大班台后坐的就是你：优先账号名 / 本地资料名，都没有就写“我” */
  const bossName = useMemo(() => {
    const own = [user?.name, profile.name].find((n) => n && n !== '未知');
    return own || '我';
  }, [user?.name, profile.name]);

  /** 实验室底栏的任务：把 assigneeId 换成名字 */
  const labTasks = useMemo(
    () =>
      tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        priority: t.priority,
        assignee: t.assigneeId ? (agents.find((a) => a.id === t.assigneeId)?.name ?? '智能体') : '',
        conversationId: t.conversationId ?? null,
        assigneeId: t.assigneeId ?? null,
        at: new Date(t.createdAt).toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' }),
      })),
    [tasks, agents],
  );

  /** 实验室：只把「消息列表里真有的人」放进场景（群聊/DM 里的真人成员），没有会话时退回全部真人 */
  const labHumans = useMemo(() => {
    const ids = new Set<string>();
    for (const c of conversations) {
      for (const m of c.members ?? []) {
        if (m.memberType === 'human') ids.add(m.memberId);
      }
    }
    const list = humans.filter((h) => ids.has(h.id));
    return list.length ? list : humans;
  }, [conversations, humans]);

  /** 实验室：智能体 → 真实任务（同一人有多条时取未完成的那条） */
  const labAgentTasks = useMemo(() => {
    const map: Record<string, { title: string; status: string }> = {};
    for (const t of tasks) {
      if (!t.assigneeId) continue;
      const ag = agents.find((x) => x.id === t.assigneeId);
      if (!ag) continue;
      const prev = map[ag.name];
      if (!prev || (prev.status === 'done' && t.status !== 'done')) map[ag.name] = { title: t.title, status: t.status };
    }
    return map;
  }, [tasks, agents]);

  /** 实验室左上「智能组织」：真实任务 / 成员统计 */
  const labOrg = useMemo(() => {
    const total = tasks.length;
    const done = tasks.filter((t) => t.status === 'done').length;
    const review = tasks.filter((t) => t.status === 'awaiting').length;
    const doing = Math.max(0, total - done - review);
    const pct = total ? Math.round((done / total) * 100) : 0;
    const COL = { done: '#5fe3a1', review: '#ffb340', todo: '#6fdcff' };
    const seg = tasks.slice(0, 18).map((t) => (t.status === 'done' ? COL.done : t.status === 'awaiting' ? COL.review : COL.todo));
    return { pct, total, doing, review, done, agents: agents.length, groups: labGroups.length, seg };
  }, [tasks, agents.length, labGroups.length]);

  // 状态宠物：读取现有运行、审批、队列、未读、服务状态，映射成一个轻量状态快照
  const petRunningCount = runningIds.length;
  const petWaitingCount = (permissionReq ? 1 : 0) + (formReq ? 1 : 0) + (humanWait ? 1 : 0) + (workflowApproval ? 1 : 0);
  const petQueuedCount = Object.values(queuedMap).reduce((n, list) => n + list.length, 0);
  const petUnreadCount = conversations.reduce((n, c) => n + (unread[c.id] ?? 0), 0);
  const petActiveStream = activeId ? streamingMap[activeId] : undefined;
  const petActiveTool = petActiveStream ? [...petActiveStream.tools].reverse().find((t) => t.status === 'running') : undefined;
  const petState: PetState = centerIssue
    ? 'offline'
    : petWaitingCount > 0
      ? 'waiting'
      : petRunningCount > 0
        ? (petActiveStream && !petActiveStream.text && petActiveStream.tools.length === 0 ? 'thinking' : 'working')
        : petQueuedCount > 0
          ? 'queued'
          : petUnreadCount > 0
            ? 'unread'
            : 'idle';
  const petDetail = petState === 'waiting'
    ? (permissionReq
      ? '有一个操作等待你确认'
      : formReq
        ? '需要你填写确认信息'
        : humanWait
          ? `等待 ${humanWait.name} 确认`
          : workflowApproval
            ? '工作流走到真人确认步骤'
            : undefined)
    : petState === 'working' && petActiveStream
      ? (petActiveTool ? `正在执行：${toolLabel(petActiveTool.name, petActiveTool.detail)}` : `正在执行：${petActiveStream.name}`)
      : petState === 'thinking' && petActiveStream
        ? `${petActiveStream.name} 正在思考…`
        : undefined;

  // Electron 桌面端：状态同步给独立悬浮宠物窗；普通浏览器模式仍使用页面内宠物
  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.petUpdate) return;
    sbot.petUpdate({
      state: petState,
      detail: petDetail,
      runningCount: petRunningCount,
      waitingCount: petWaitingCount,
      queuedCount: petQueuedCount,
      unreadCount: petUnreadCount,
    });
  }, [petState, petDetail, petRunningCount, petWaitingCount, petQueuedCount, petUnreadCount]);

  const petActionRef = useRef<(action: string) => void>(() => { /* noop */ });
  petActionRef.current = (action: string) => {
    if (action === 'stop') {
      handleStop();
      return;
    }
    if (action === 'messages' || action === 'waiting') {
      setView('chat');
      setDrawerOpen(false);
      setSearchOpen(false);
    }
  };
  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.onPetAction) return;
    const off = sbot.onPetAction((action: string) => petActionRef.current(action));
    return () => { if (typeof off === 'function') off(); };
  }, []);

  if (loading) return (
    <LogoLoading size="large" text="正在启动 S-BOT…" className="boot-screen" />
  );

  const isElectron = /Electron/.test(navigator.userAgent);

  /** 新手引导各步骤的页面导航 */
  function handleTourNavigate(action: TourAction) {
    if (action === 'settings') {
      setView('settings');
      setDrawerOpen(false);
      return;
    }
    if (action === 'agents') {
      setView('agents');
      setDrawerOpen(false);
      return;
    }
    if (action === 'chat' || action === 'new-group') {
      setView('chat');
      setDrawerOpen(false);
      if (action === 'chat' && !activeIdRef.current && agentsRef.current[0]) {
        void openAgentDm(agentsRef.current[0].id);
      }
    }
  }

  return (
    <div className="app">
      <div className="titlebar">
        <div className="brand">
          <div className="logo"><span>S</span></div>
          <b>S-BOT</b>
          <span
            className="mode"
            title="点击去设置里配置模型"
            style={{ cursor: 'pointer' }}
            onClick={() => setView('settings')}
          >
            {runtime || '本地'}
          </span>
          {appVersion && (
            <span
              className="ver-chip"
              title={`当前版本 v${appVersion}，点击查看版本更新信息`}
              onClick={() => void openVersionInfo()}
            >
              v{appVersion}
            </span>
          )}
          <button className="help-btn" title="使用手册" onClick={() => setManualOpen(true)}>?</button>
          <button className="help-btn tour-replay-btn" title="新手引导" onClick={() => setTourOpen(true)}>🧭</button>
          <button
            className={`presence-pill ${presenceOffline ? 'off' : 'on'}`}
            title={presenceOffline ? '当前离线，点击恢复在线' : '当前在线，点击设为离线'}
            onClick={() => void togglePresence()}
          >
            <i />
            {presenceOffline ? '离线' : '在线'}
          </button>
        </div>
        <div className="title-actions" style={{ marginRight: isElectron ? 140 : 0 }}>
          <button
            className="theme-btn"
            title={`当前：${themeMode === 'dark' ? '深色主题' : themeMode === 'light' ? '浅色主题' : '跟随系统'}；点击切换（深色 → 浅色 → 跟随系统）`}
            aria-label="切换主题"
            onClick={cycleThemeMode}
          >
            <span className="theme-btn-icon">{themeMode === 'dark' ? '☾' : themeMode === 'light' ? '☀' : '◐'}</span>
            <span className="theme-btn-label">{themeMode === 'dark' ? '深色' : themeMode === 'light' ? '浅色' : '跟随'}</span>
          </button>
          {updateInfo?.hasUpdate && (
            <button
              className={`update-btn ${updateInfo.belowMin ? 'urgent' : ''}`}
              title={`发现新版本 v${updateInfo.latest}，点击查看更新内容`}
              onClick={() => setUpdateOpen(true)}
            >
              <span className="update-dot" />
              ⬆ {updateInfo.belowMin ? '必须升级' : '新版本'} v{updateInfo.latest}
            </button>
          )}
          {!isElectron && <div className="winbtns"><i>–</i><i>□</i><i>×</i></div>}
        </div>
      </div>

      {humanWait && humanWait.conversationId !== activeId && (
        <button
          className="wait-global"
          onClick={() => {
            setView('chat');
            setActiveId(humanWait.conversationId);
          }}
        >
          <span className="wait-global-dot" />
          {humanWait.name} 在「{conversations.find((c) => c.id === humanWait.conversationId)?.title ?? '会话'}」等你回复 · 点击去处理
        </button>
      )}

      <div className="body">
        <AntdThemeProvider>
          <nav className="rail">
            <div className={`rail-logo${view === 'home' ? ' active' : ''}`} title="首页（点击 LOGO 进入首页）" onClick={() => { setView('home'); setHomeResetKey((k) => k + 1); setHomeCompanion([]); }}><span>S</span></div>
            <div className="rail-menu-scroll" ref={railMenuScrollRef}>
              <Menu
                className="rail-menu"
                mode="inline"
                inlineCollapsed
                selectedKeys={[view]}
                onClick={({ key }) => {
                  if (railDragMovedRef.current) {
                    railDragMovedRef.current = false;
                    return;
                  }
                  if (key === 'chat') {
                    setChatGalaxy(true);
                    railChatNavRef.current = view !== 'chat';
                  }
                  setView(key as RailItemId);
                }}
                items={(() => {
                  const out: any[] = [];
                  const dropSlot = {
                    key: '__rail_drop_slot__',
                    className: 'rail-drop-slot',
                    disabled: true,
                    title: '',
                    label: '',
                    icon: <span className="rail-drop-slot-inner" />,
                  };
                  const targetIdx = railDrop && railDragId ? railOrder.indexOf(railDrop.id) : -1;
                  const insertAt = targetIdx >= 0 ? targetIdx + (railDrop!.after ? 1 : 0) : -1;
                  railOrder.forEach((id, index) => {
                    if (index === insertAt) out.push({ ...dropSlot });
                    const item = RAIL_ITEMS[id];
                    const dragging = railDragId === id;
                    out.push({
                      key: id,
                      className: dragging ? 'rail-item-dragging' : undefined,
                      title: `${item.title}（可拖动调整顺序）`,
                      label: item.title,
                      icon: (
                        <span
                          className={`rail-drag-handle${dragging ? ' dragging' : ''}`}
                          data-rail-id={id}
                          onPointerDown={(e) => beginRailPress(e, id)}
                          onDragStart={(e) => e.preventDefault()}
                        >
                          <Badge count={id === 'gitlab' ? messageUnread : 0} size="small" overflowCount={9} offset={[4, -4]}>
                            {item.icon}
                          </Badge>
                        </span>
                      ),
                    });
                  });
                  if (insertAt === railOrder.length) out.push({ ...dropSlot });
                  return out;
                })()}
              />
            </div>
            <div className="rail-bottom">
              <div className="rail-settings-wrap" data-tour="nav-settings">
                <Menu
                  className="rail-menu"
                  mode="inline"
                  inlineCollapsed
                  selectedKeys={view === 'settings' ? ['settings'] : []}
                  onClick={() => setView('settings')}
                  items={[{
                    key: 'settings',
                    title: !profile.name || profile.name === '未知'
                      ? '请先修改您的名称'
                      : updateInfo?.hasUpdate
                        ? `设置（有新版本 v${updateInfo.latest}）`
                        : '设置',
                    label: '设置',
                    icon: (
                      <Badge dot={!!updateInfo?.hasUpdate} color="#ff6a1f" offset={[2, -2]}>
                        <SettingOutlined />
                      </Badge>
                    ),
                  }]}
                />
              </div>
              <Tooltip
                placement="right"
                title={profile.sso
                  ? `${profile.name} · Mattermost 单点登录 @${profile.sso} · 在线`
                  : `${profile.name} · 个人资料 / 账号`}
              >
                <div className="me" onClick={() => setLoginOpen(true)}>
                  {profile.avatar
                    ? <img className="me-avatar-img" src={profile.avatar} alt="" draggable={false} />
                    : (profile.initial || profile.name.slice(0, 1))}
                  {profile.status === 'online'
                    ? <span className="online-dot" />
                    : <span className="badge">{profile.status === 'busy' ? '忙' : '离'}</span>}
                </div>
              </Tooltip>
            </div>
          </nav>
        </AntdThemeProvider>

        <AntdThemeProvider>
          <aside
            className="sidebar"
            style={{ display: view === 'home' || view === 'agents' || view === 'skills' || view === 'models' || view === 'plugins' || view === 'gitlab' || view === 'work' || view === 'tasks' || view === 'efficiency' || view === 'lab' || view === 'servers' || view === 'network' || view === 'cloud' || view === 'settings' || (view === 'chat' && (chatGalaxy || sidebarCollapsed)) ? 'none' : 'flex' }}
          >
            <div className="side-head">
              <h1>消息</h1>
              <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                <Tooltip title="收起消息列表">
                  <Button
                    type="text"
                    size="small"
                    className="side-add"
                    aria-label="收起消息列表"
                    icon={<MenuFoldOutlined />}
                    onClick={() => setSidebarCollapsed(true)}
                  />
                </Tooltip>
                <Tooltip title="发起群聊">
                  <Button
                    type="text"
                    size="small"
                    className="side-add"
                    data-tour="new-group"
                    aria-label="发起群聊"
                    icon={<PlusOutlined />}
                    onClick={() => setNewGroupOpen(true)}
                  />
                </Tooltip>
              </div>
            </div>
            <Input
              className="side-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') setSearchQuery(''); }}
              placeholder="搜索会话、联系人或消息摘要"
              aria-label="搜索消息列表"
              prefix={<SearchOutlined />}
              allowClear
            />
            <Segmented
              className="side-filter"
              block
              size="small"
              value={sideFilter}
              onChange={(v) => setSideFilter(v as 'all' | 'unread')}
              options={[
                { label: '全部', value: 'all' },
                { label: totalUnread > 0 ? `未读 ${totalUnread > 99 ? '99+' : totalUnread}` : '未读', value: 'unread' },
              ]}
            />
            <div className="side-scroll">
              {(groups.length > 0 || (!sideQuery && !onlyUnread)) && (
                <>
                  <SideSectionHead
                    label="群聊"
                    count={groups.length}
                    unreadCount={groupUnread}
                    runningCount={groupRunning}
                    open={groupsOpen || !!sideQuery}
                    onToggle={() => toggleSideGroup('groups')}
                  />
                  <div className={`side-group-body ${groupsOpen || sideQuery ? 'open' : ''}`}>
                    <div className="side-group-inner">
                      {groups.map((c) => {
                        const unreadCount = unread[c.id] ?? 0;
                        const running = runningSet.has(c.id);
                        const openConv = () => { setActiveId(c.id); setView('chat'); setDrawerOpen(false); setSearchOpen(false); };
                        const preview = sidebarPreview(c, { isGroup: true, running, fallback: '还没有消息' });
                        return (
                          <div
                            key={c.id}
                            className={`conv ${activeId === c.id ? 'active' : ''} ${dropTargetId === c.id ? 'drop-target' : ''} ${c.muted ? 'quiet' : ''} ${unreadCount > 0 ? 'unread' : ''}`}
                            role="button"
                            tabIndex={0}
                            onClick={openConv}
                            onKeyDown={(e) => convKeyActivate(e, openConv)}
                            onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, conv: c }); }}
                            {...convDirDrop(c.id)}
                            onDragOver={(e) => {
                              if (!hasMemberDrag(e)) return;
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'copy';
                              setDropTargetId(c.id);
                            }}
                            onDragLeave={(e) => {
                              if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) {
                                setDropTargetId((prev) => (prev === c.id ? null : prev));
                              }
                            }}
                            onDrop={(e) => {
                              if (!hasMemberDrag(e)) return;
                              e.preventDefault();
                              const payload = readMemberDrag(e);
                              setDropTargetId(null);
                              setDraggingMember(null);
                              if (payload) void dropMemberIntoGroup(c.id, payload);
                            }}
                          >
                            <div className={`stack ${running ? 'running' : ''}`}>
                              {c.members.slice(0, 3).map((m) => (
                                <Avatar key={m.memberId} name={m.name} initial={m.initial} color={m.color} avatar={m.avatar} size={22} />
                              ))}
                              {c.members.length > 3 && <span className="stack-more" title={`共 ${c.members.length} 位成员`}>+{c.members.length - 3}</span>}
                            </div>
                            <div className="conv-main">
                              <div className="conv-top">
                                <span className="conv-name">{highlightText(c.title, sideQuery)}</span>
                                <span className="conv-right">
                                  {c.muted && (
                                    <Tooltip title="消息免打扰"><AudioMutedOutlined className="side-muted-icon" /></Tooltip>
                                  )}
                                  {c.lastMessage && (
                                    <Tooltip title={new Date(c.lastMessage.at).toLocaleString('zh-CN')}>
                                      <span className="conv-time">{fmtSidebarTime(c.lastMessage.at)}</span>
                                    </Tooltip>
                                  )}
                                </span>
                              </div>
                              <div className="conv-bottom">
                                <div className="conv-sub" title={preview}>{highlightText(preview, sideQuery)}</div>
                                <span className="conv-badges">
                                  {renderTaskBadges(c.id)}
                                  {unreadCount > 0 && <Badge count={unreadCount} size="small" overflowCount={99} className="side-unread-badge" />}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {(dms.length > 0 || (!sideQuery && !onlyUnread)) && (
                <>
                  <SideSectionHead
                    label="智能体"
                    count={dms.length}
                    unreadCount={dmUnread}
                    runningCount={dmRunning}
                    open={agentsOpen || !!sideQuery}
                    onToggle={() => toggleSideGroup('agents')}
                  />
                  <div className={`side-group-body ${agentsOpen || sideQuery ? 'open' : ''}`}>
                    <div className="side-group-inner">
                      {dms.map((c) => {
                        const m = c.members[0];
                        const unreadCount = unread[c.id] ?? 0;
                        const running = runningSet.has(c.id);
                        const openConv = () => { setActiveId(c.id); setView('chat'); setDrawerOpen(false); setSearchOpen(false); };
                        const preview = sidebarPreview(c, { running, fallback: m?.role ?? '' });
                        return (
                          <div
                            key={c.id}
                            className={`conv ${activeId === c.id ? 'active' : ''} ${draggingMember?.id === m?.memberId ? 'dragging' : ''} ${c.muted ? 'quiet' : ''} ${unreadCount > 0 ? 'unread' : ''}`}
                            role="button"
                            tabIndex={0}
                            draggable={!!m}
                            {...convDirDrop(c.id)}
                            onDragStart={(e) => {
                              if (!m) return;
                              const payload: MemberPayload = { kind: 'agent', id: m.memberId, name: m.name };
                              setMemberDrag(e, payload);
                              setDraggingMember(payload);
                            }}
                            onDragEnd={() => { setDraggingMember(null); setDropTargetId(null); }}
                            onClick={openConv}
                            onKeyDown={(e) => convKeyActivate(e, openConv)}
                            onContextMenu={(e) => { e.preventDefault(); setCtxMenu({ x: e.clientX, y: e.clientY, conv: c }); }}
                          >
                            {m && (
                              <span className={`av-wrap ${running ? 'running' : ''}`}>
                                <Avatar name={m.name} initial={m.initial} color={m.color} avatar={m.avatar} />
                              </span>
                            )}
                            <div className="conv-main">
                              <div className="conv-top">
                                <span className="conv-name">{highlightText(c.title, sideQuery)}</span>
                                <span className="conv-right">
                                  {c.muted && (
                                    <Tooltip title="消息免打扰"><AudioMutedOutlined className="side-muted-icon" /></Tooltip>
                                  )}
                                  {c.lastMessage && (
                                    <Tooltip title={new Date(c.lastMessage.at).toLocaleString('zh-CN')}>
                                      <span className="conv-time">{fmtSidebarTime(c.lastMessage.at)}</span>
                                    </Tooltip>
                                  )}
                                </span>
                              </div>
                              <div className="conv-bottom">
                                <div className="conv-sub" title={preview}>{highlightText(preview, sideQuery)}</div>
                                <span className="conv-badges">
                                  {renderTaskBadges(c.id)}
                                  {unreadCount > 0 && <Badge count={unreadCount} size="small" overflowCount={99} className="side-unread-badge" />}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {colleagueRows.length > 0 && (
                <>
                  <SideSectionHead
                    label="同事"
                    count={colleagueRows.length}
                    extra={`${colleagueOnline} 在线`}
                    unreadCount={colleagueUnread}
                    runningCount={colleagueRunning}
                    open={colleaguesOpen || !!sideQuery}
                    onToggle={() => toggleSideGroup('colleagues')}
                  />
                  <div className={`side-group-body ${colleaguesOpen || sideQuery ? 'open' : ''}`}>
                    <div className="side-group-inner">
                      {colleagueRows.map(({ user: u, conv }) => {
                        const unreadCount = conv ? (unread[conv.id] ?? 0) : 0;
                        const running = !!conv && runningSet.has(conv.id);
                        const fallback = `${u.username ? `@${u.username}` : ''}${u.username && u.role ? ' · ' : ''}${u.role || 'Mattermost 同事'}`;
                        const preview = conv ? sidebarPreview(conv, { isGroup: true, running, fallback }) : fallback;
                        const openColleague = () => void openMattermostColleague(u);
                        return (
                          <div
                            key={u.id}
                            className={`conv human ${conv && activeId === conv.id ? 'active' : ''} ${unreadCount > 0 ? 'unread' : ''}`}
                            role="button"
                            tabIndex={0}
                            title={`${u.name}${u.username ? ` (@${u.username})` : ''} · 点击打开 Mattermost 私聊`}
                            onClick={openColleague}
                            onKeyDown={(e) => convKeyActivate(e, openColleague)}
                          >
                            <span className={`av-online-wrap ${running ? 'running' : ''}`}>
                              <Avatar name={u.name} initial={u.initial} color="#5B8CFF" avatar={u.humanId ? humans.find((h) => h.id === u.humanId)?.avatar : undefined} />
                              {u.online && <span className="human-online" />}
                            </span>
                            <div className="conv-main">
                              <div className="conv-top">
                                <span className="conv-name">{highlightText(u.name, sideQuery)}</span>
                                <span className="conv-right">
                                  <Badge status={u.online ? 'success' : 'default'} text={u.online ? '在线' : '离线'} className="side-presence" />
                                </span>
                              </div>
                              <div className="conv-bottom">
                                <div className="conv-sub" title={preview}>{highlightText(preview, sideQuery)}</div>
                                <span className="conv-badges">
                                  {unreadCount > 0 && <Badge count={unreadCount} size="small" overflowCount={99} className="side-unread-badge" />}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {(lanPeerRows.length > 0 || offlineP2pDms.length > 0) && (
                <>
                  <SideSectionHead
                    label="真人"
                    count={lanPeerRows.length + offlineP2pDms.length}
                    extra={`${lanPeerRows.length} 在线`}
                    unreadCount={humanUnread}
                    runningCount={humanRunning}
                    open={humansOpen || !!sideQuery}
                    onToggle={() => toggleSideGroup('humans')}
                  />
                  <div className={`side-group-body ${humansOpen || sideQuery ? 'open' : ''}`}>
                    <div className="side-group-inner">
                      {lanPeerRows.map(({ peer: p, conv }) => {
                        const unreadCount = conv ? (unread[conv.id] ?? 0) : 0;
                        const running = !!conv && runningSet.has(conv.id);
                        const preview = conv ? sidebarPreview(conv, { isGroup: true, running }) : (p.role || '');
                        const openRow = () => (conv ? (setActiveId(conv.id), setView('chat'), setDrawerOpen(false), setSearchOpen(false)) : openLanPeerDm(p));
                        return (
                          <div
                            key={p.id}
                            className={`conv human ${conv && activeId === conv.id ? 'active' : ''} ${unreadCount > 0 ? 'unread' : ''}`}
                            role="button"
                            tabIndex={0}
                            title={`${p.host} · 点击聊天，拖到群聊可邀请`}
                            draggable
                            onDragStart={(e) => {
                              const payload: MemberPayload = { kind: 'human', id: p.id, name: p.name };
                              setMemberDrag(e, payload);
                              setDraggingMember(payload);
                            }}
                            onDragEnd={() => { setDraggingMember(null); setDropTargetId(null); }}
                            onContextMenu={(e) => openHumanMenu(e, {
                              id: p.id,
                              name: p.name,
                              remark: humans.find((x) => x.id === p.id)?.remark,
                            })}
                            onClick={openRow}
                            onKeyDown={(e) => convKeyActivate(e, openRow)}
                          >
                            <span className={`av-online-wrap ${running ? 'running' : ''}`}>
                              <Avatar name={p.name} initial={p.initial || p.name.slice(0, 1)} color={p.color} avatar={humans.find((h) => h.id === p.id)?.avatar} />
                              <span className="human-online" />
                            </span>
                            <div className="conv-main">
                              <div className="conv-top">
                                <span className="conv-name">{highlightText(humanDisplay(p.id, p.name), sideQuery)}</span>
                                <span className="conv-right">
                                  <span className="conv-time online-text">在线</span>
                                </span>
                              </div>
                              <div className="conv-bottom">
                                <div className="conv-sub" title={p.host}>
                                  <span className="peer-ip" title={`真实 IP：${p.host}`}>{highlightText(p.host, sideQuery)}</span>
                                  {preview ? <> · {highlightText(preview, sideQuery)}</> : null}
                                </div>
                                <span className="conv-badges">
                                  {unreadCount > 0 && <Badge count={unreadCount} size="small" overflowCount={99} className="side-unread-badge" />}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                      {offlineP2pDms.map((c) => {
                        const m = c.members.find((x) => x.memberType === 'human');
                        const unreadCount = unread[c.id] ?? 0;
                        const running = runningSet.has(c.id);
                        const preview = sidebarPreview(c, { isGroup: true, running, fallback: m?.role || '同事' });
                        const openConv = () => { setActiveId(c.id); setView('chat'); setDrawerOpen(false); setSearchOpen(false); };
                        return (
                          <div
                            key={c.id}
                            className={`conv human ${activeId === c.id ? 'active' : ''} ${unreadCount > 0 ? 'unread' : ''}`}
                            role="button"
                            tabIndex={0}
                            title={`${m?.name ?? c.title} · 离线，可查看历史`}
                            onContextMenu={(e) => {
                              if (!m) return;
                              openHumanMenu(e, { id: m.memberId, name: m.name, remark: humans.find((x) => x.id === m.memberId)?.remark });
                            }}
                            onClick={openConv}
                            onKeyDown={(e) => convKeyActivate(e, openConv)}
                          >
                            <span className={`av-online-wrap ${running ? 'running' : ''}`}>
                              <Avatar name={m?.name ?? c.title} initial={m?.initial ?? ''} color={m?.color ?? '#6B7385'} avatar={m?.avatar || (m ? humans.find((h) => h.id === m.memberId)?.avatar : undefined)} />
                            </span>
                            <div className="conv-main">
                              <div className="conv-top">
                                <span className="conv-name">{highlightText(m ? humanDisplay(m.memberId, m.name) : c.title, sideQuery)}</span>
                                <span className="conv-right">
                                  <span className="conv-time">{c.lastMessage ? fmtSidebarTime(c.lastMessage.at) : '离线'}</span>
                                </span>
                              </div>
                              <div className="conv-bottom">
                                <div className="conv-sub" title={preview}>{highlightText(preview, sideQuery)}</div>
                                <span className="conv-badges">
                                  {unreadCount > 0 && <Badge count={unreadCount} size="small" overflowCount={99} className="side-unread-badge" />}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {sideHasNoResults && (
                <div className="side-empty-ant">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={sideQuery ? '没有匹配的会话或联系人' : onlyUnread ? '暂无未读消息' : '还没有会话'}
                  />
                </div>
              )}

              {centerIssue && (
                <div className="locked-row" onClick={() => setView('settings')}>
                  <div className="lk">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 9.5 4.5 4.5 0 0 0 7 18z" />
                    </svg>
                  </div>
                  <div>
                    <div className="t">请配置服务端体验更多服务</div>
                    <div className="s">默认 10.201.2.38:8085 连接不上，可在设置 → 服务端里填写内网服务端地址</div>
                  </div>
                </div>
              )}
            </div>
          </aside>
        </AntdThemeProvider>

        {view === 'chat' && !chatGalaxy && sidebarCollapsed && (
          <button
            type="button"
            className="sidebar-reopen-tab"
            title="展开消息列表"
            aria-label="展开消息列表"
            onClick={() => setSidebarCollapsed(false)}
          >
            <MenuUnfoldOutlined />
          </button>
        )}

        <AntdThemeProvider>
        <main
          className={`main ${chatDrop ? 'drop-member' : ''} ${view === 'chat' && !chatGalaxy && active && outlineOpen ? 'outline-open' : ''} ${view === 'chat' && !chatGalaxy && active && outlineOpen && dockTab === 'code' ? 'dock-code' : ''}`}
          style={{ ['--code-dock-w' as string]: codeDockWidth ? `${codeDockWidth}px` : undefined } as Record<string, string | undefined>}
          onDragOver={(e) => {
            if (view !== 'chat' || !active) return;
            if (isDirectoryDrag(e)) {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              setDirDrop(true);
              return;
            }
            if (active.type !== 'group' || !hasMemberDrag(e)) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
            setChatDrop(true);
          }}
          onDragLeave={(e) => {
            if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) {
              setChatDrop(false);
              setDirDrop(false);
            }
          }}
          onDrop={(e) => {
            if (view === 'chat' && active && isDirectoryDrag(e)) {
              e.preventDefault();
              setDirDrop(false);
              void resolveDroppedDir(e).then((p) => {
                if (p && active) void bindWorkspaceDir(active.id, p);
              });
              return;
            }
            // 某些环境（压缩包/旧文件管理器）拖文件夹时拿不到 webkitGetAsEntry：按本地路径判断是不是目录
            if (view === 'chat' && active && e.dataTransfer.files?.length) {
              const p = droppedPath(e);
              if (p) {
                e.preventDefault();
                setDirDrop(false);
                void statPath(p)
                  .then((st) => {
                    if (st.exists && st.isDir) void bindWorkspaceDir(active.id, st.path);
                  })
                  .catch(() => { /* 不是本地目录就忽略 */ });
                return;
              }
            }
            if (view !== 'chat' || !active || active.type !== 'group' || !hasMemberDrag(e)) return;
            e.preventDefault();
            const payload = readMemberDrag(e);
            setChatDrop(false);
            setDraggingMember(null);
            if (payload) void dropMemberIntoGroup(active.id, payload);
          }}
        >
          {view === 'chat' && (
            <div className="mg-seg chat-view-switch" role="group" aria-label="消息视图切换">
              <button type="button" className={chatGalaxy ? 'on' : ''} onClick={() => setChatGalaxy(true)}>星域视图</button>
              <button type="button" className={!chatGalaxy ? 'on' : ''} onClick={() => setChatGalaxy(false)}>列表视图</button>
            </div>
          )}
          {chatDrop && active?.type === 'group' && (
            <div className="chat-drop">
              <div className="chat-drop-card">
                <span>松开加入「{active.title}」</span>
                <b>{draggingMember?.name ?? '这位成员'}</b>
              </div>
            </div>
          )}
          {dirDrop && (
            <div className="chat-drop">
              <div className="chat-drop-card">
                <span>松开把这个文件夹绑定为「{active?.title}」的代码目录</span>
                <b>之后智能体就在这里改代码，右侧面板会显示文件和改动</b>
              </div>
            </div>
          )}
          {view === 'chat' && chatGalaxy ? (
            <MessageGalaxy
              agents={agents}
              conversations={conversations}
              tasks={tasks}
              humans={humans}
              mattermostUsers={mmUsers}
              lanPeers={lanPeers}
              profile={profile}
              runningIds={runningIds}
              agentStreams={streamingMap}
              unread={unread}
              humanWait={humanWait}
              pendingInteractions={pendingInteractions}
              homeSessions={homeSessions}
              onOpenConversation={(convId) => {
                setActiveId(convId);
                setView('chat');
                setChatGalaxy(false);
                setDrawerOpen(false);
                setSearchOpen(false);
              }}
              onOpenAgent={(agentId) => { void openAgentDm(agentId); }}
              onOpenColleague={(u) => { void openMattermostColleague(u); }}
              onOpenPeer={(p) => { void openLanPeerDm(p); }}
              onListMode={() => setChatGalaxy(false)}
              onHumanWaitReply={galaxyHumanWaitReply}
              onHumanWaitResume={galaxyHumanWaitResume}
              onPermissionReply={galaxyPermissionReply}
              onFormReply={galaxyFormReply}
              currentUserId={user?.id ?? null}
              currentUserName={user?.name || (profile.name && profile.name !== '未知' ? profile.name : null)}
              onEnsureConversation={ensureGalaxyConversation}
              onSendMessage={sendHomeAgentMessage}
            />
          ) : view === 'home' ? (
            <Home
              agents={agents}
              conversations={conversations}
              tasks={tasks}
              userName={user?.name ?? null}
              localName={profile.name}
              resetKey={homeResetKey}
              chain={homeChain}
              companion={homeCompanion}
              action={homeAction}
              onActionExecute={handleHomeActionExecute}
              onActionSelectKb={handleHomeActionSelectKb}
              onActionCancel={() => void handleHomeActionCancel()}
              onActionDismiss={() => setHomeAction(null)}
              history={homeSessions}
              activeSessionId={homeCurrentSessionId}
              runningIds={runningIds}
              agentStreams={streamingMap}
              onOpenSession={openHomeSession}
              onDeleteSession={deleteHomeSession}
              onNewSession={startNewHomeSession}
              onDismissCompanion={() => {
                setHomeCompanion([]);
                if (homeCurrentSessionId) setHomeCurrentSessionId(null);
              }}
              onSubmitPrompt={handleHomeChainPrompt}
              onResumeChain={resumeHomeChain}
              onAssignChainAgent={handleAssignChainAgent}
              onCreateChainAgent={handleCreateChainAgent}
              onAcceptChainHandoff={acceptChainHandoff}
              onDismissChainHandoff={dismissChainHandoff}
              onConfirmChain={confirmHomeChain}
              onContinueChainWait={continueChainWait}
              onEnterChainTracking={(convId) => {
                setHomeChain((prev) => (prev ? { ...prev, choiceOpen: false, stayTracking: false } : prev));
                if (convId) {
                  setView('chat');
                  setActiveId(convId);
                }
              }}
              onStayHomeTracking={() => setHomeChain((prev) => (prev ? { ...prev, choiceOpen: false, stayTracking: true } : prev))}
              onDismissChain={() => {
                setHomeChain(null);
                if (homeCurrentSessionId) setHomeCurrentSessionId(null);
              }}
              onOpenConversation={(convId) => { setView('chat'); setActiveId(convId); }}
              onSendAgentMessage={sendHomeAgentMessage}
              handoffDone={handoffDone}
              handoffBusy={handoffBusy}
              onAcceptHandoff={(m, part, candidate, key) => { void acceptHandoff(m, part, candidate, key); }}
              onDismissHandoff={dismissHandoff}
              onGoAgents={() => setView('agents')}
              onToggleTask={(t) => void toggleTaskDone(t)}
              onDeleteTasks={handleDeleteTasks}
              onNewTask={() => setTaskDialog({ task: null })}
              onGoTasks={() => setView('tasks')}
              onGoMessages={() => setView('gitlab')}
              onOpenAgent={openAgentDm}
              onToast={showToast}
            />
          ) : view === 'agents' ? (
            <AgentsPage
              agents={agents}
              models={models}
              kbs={kbs}
              userId={user?.id}
              creatorName={(profile.name && profile.name !== '未知') ? profile.name : (user?.name ?? '')}
              onOpen={openAgentDm}
              onCreate={handleCreateAgent}
              onImportPack={handleImportPack}
              onCreateBatch={handleCreateAgents}
              onUpdate={handleUpdateAgent}
              onDelete={handleDeleteAgent}
              onDuplicate={handleDuplicateAgent}
              onConfirm={(opts) => setConfirmState(opts)}
              onToast={showToast}
              onClone={(id) => void openAgentClone(id)}
            />
          ) : view === 'skills' ? (
            <SkillsPage />
          ) : view === 'lab' ? (
            <Suspense fallback={<div className="lab-host" />}>
              <LabPage
                userName={bossName}
                meId={user?.id}
                agents={agents}
                groups={labGroups}
                humans={labHumans}
                onNewTask={() => setTaskDialog({ task: null })}
                taskSignal={labTaskSignal}
                onOpenAgent={(name) => {
                  const a = agents.find((x) => x.name === name);
                  if (a) void openAgentDm(a.id);
                }}
                feed={labFeed}
                tasks={labTasks}
                org={labOrg}
                authAgent={permissionReq ? (agents.find((x) => x.id === permissionReq.agentId)?.name ?? null) : null}
                onNewAgent={() => setLabCoachOpen(true)}
                agentTasks={labAgentTasks}
                ragflowReady={kbs.length > 0}
                kbAgentNames={agents.filter((x) => (x.kbIds ?? []).length > 0).map((x) => x.name)}
                onOpenSettings={() => setView('settings')}
              />
            </Suspense>
          ) : view === 'servers' ? (
            <ServersPage onToast={showToast} />
          ) : view === 'network' ? (
            <NetworkPage onToast={showToast} />
          ) : view === 'models' ? (
            <Suspense fallback={<div className="page model-page"><LogoLoading className="logo-loading-page" text="正在加载模型拓扑…" /></div>}>
              <ModelTopology
                onToast={showToast}
                onOpenSettings={() => setView('settings')}
                onOpenPlugins={() => setView('plugins')}
                onOpenPeer={(p) => void openLanPeerDm({
                  id: p.id,
                  name: p.name,
                  role: p.role ?? '',
                  host: p.host,
                  port: p.port,
                  color: p.color ?? '#5B8CFF',
                  initial: p.initial ?? p.name.slice(0, 1),
                  lastSeen: Date.now(),
                })}
              />
            </Suspense>
          ) : view === 'efficiency' ? (
            <Suspense fallback={<div className="page eff-page"><LogoLoading className="logo-loading-page" text="正在加载效能中心…" /></div>}>
              <EfficiencyCenterPage onToast={showToast} />
            </Suspense>
          ) : view === 'gitlab' ? (
            <Suspense fallback={<div className="page gl-page"><LogoLoading className="logo-loading-page" text="正在加载消息中心…" /></div>}>
              <GitLabPage
                onToast={showToast}
                conversation={active ? { id: active.id, title: active.title } : null}
                conversations={conversations.map((c) => ({ id: c.id, title: c.title }))}
                workspaceDir={active?.workspaceDir ?? ''}
                onPickCodeDir={active ? () => void pickFolderAndBind(active.id) : undefined}
                onTaskCreated={(r) => {
                  if (!r.assigneeId) return;
                  const wsConv = r.conversationId ? conversations.find((c) => c.id === r.conversationId) : null;
                  void dispatchTaskToAgent(r.assigneeId, r.task.title, r.task.description, {
                    open: false,
                    workspaceDir: wsConv?.workspaceDir ?? '',
                  });
                }}
                tick={messageTick}
                onUnread={(n) => setMessageUnread(n)}
                onOpenConversation={(cid) => {
                  setActiveId(cid);
                  setView('chat');
                  setDrawerOpen(false);
                }}
                onOpenCodeLocation={(r) => void openCodeLocation(r)}
                onOpenPlugins={() => { setView('plugins'); setDrawerOpen(false); }}
              />
            </Suspense>
          ) : view === 'cloud' ? (
            <CloudPage onToast={showToast} onSynced={() => { void fetchAgents().then(setAgents).catch(() => { /* ignore */ }); }} />
          ) : view === 'work' ? (
            <Suspense fallback={<div className="page work-page"><LogoLoading className="logo-loading-page" text="正在加载工作内容…" /></div>}>
              <WorkReportPage onToast={showToast} />
            </Suspense>
          ) : view === 'tasks' ? (
            <Suspense fallback={<div className="page work-page"><LogoLoading className="logo-loading-page" text="正在加载任务管理…" /></div>}>
              <TaskManagementPage
                agents={agents}
                conversations={conversations}
                onToast={showToast}
                creatorName={(profile.name && profile.name !== '未知') ? profile.name : (user?.name ?? '未知')}
                onOpenConversation={(convId) => { setView('chat'); setActiveId(convId); }}
                onDispatchTask={(task) => {
                  if (!task.assigneeId) { showToast('请先给任务指派一个智能体'); return; }
                  const wsDir = task.worktreePath
                    || (task.conversationId ? (conversations.find((c) => c.id === task.conversationId)?.workspaceDir ?? '') : '')
                    || task.repoDir
                    || '';
                  setView('chat');
                  void dispatchTaskToAgent(task.assigneeId, task.title, task.description, { workspaceDir: wsDir });
                }}
              />
            </Suspense>
          ) : view === 'plugins' ? (
            <PluginMarketPage
              onToast={showToast}
              onInstalled={() => {
                void fetchAgents().then(setAgents).catch(() => { /* ignore */ });
              }}
              onOpenSettings={() => setView('settings')}
              onConfirm={(opts) => setConfirmState(opts)}
            />
          ) : view === 'settings' ? (
            <SettingsPage
              onToast={showToast}
              onSaved={() => {
                void refreshRuntimeInfo();
                void fetchModels().then(setModels).catch(() => { /* ignore */ });
              }}
              onKbChanged={() => void loadKbs()}
              onMattermostSaved={(canSso) => {
                if (canSso) void startMattermostSsoLogin();
              }}
              onConfirm={(opts) => setConfirmState(opts)}
            />
          ) : !active ? (
            <div className="empty">选一个会话开始</div>
          ) : (
            <>
              {outlineOpen ? (
                <aside className={`chat-outline ${dockTab === 'code' ? 'dock-code' : ''} ${dockTab === 'code' && codeMax ? 'maximized' : ''}`}>
                  {dockTab === 'code' && !codeMax && (
                    <div
                      className="chat-outline-resizer"
                      title="拖动调整代码面板宽度"
                      onPointerDown={startCodeDockResize}
                    />
                  )}
                  <div className="chat-outline-head">
                    <Segmented
                      size="small"
                      className="dock-tabs"
                      value={dockTab}
                      onChange={(v) => {
                        if (v === 'outline') { setDockTab('outline'); setCodeMax(false); }
                        else { codeManualClosedRef.current = false; setDockTab('code'); }
                      }}
                      options={[
                        {
                          value: 'outline',
                          label: (
                            <span className="dock-tab-label">
                              <MenuOutlined /> 对话目录 <span className="dock-tab-count">{outlineItems.length}</span>
                            </span>
                          ),
                        },
                        { value: 'code', label: <span className="dock-tab-label"><CodeOutlined /> 代码</span> },
                      ]}
                    />
                    <div className="chat-outline-actions">
                      {dockTab === 'code' && (
                        <>
                          <Tooltip title={codeMax ? '还原面板大小' : '放大，占满 S-BOT 窗口'}>
                            <Button
                              size="small"
                              type="text"
                              icon={codeMax ? <CompressOutlined /> : <ExpandOutlined />}
                              onClick={() => setCodeMax((v) => !v)}
                            />
                          </Tooltip>
                          <Tooltip title="脱离 S-BOT，到独立窗口打开代码面板">
                            <Button size="small" type="text" icon={<ExportOutlined />} onClick={detachCodeWindow} />
                          </Tooltip>
                        </>
                      )}
                      <Tooltip title="收起面板">
                        <Button
                          size="small"
                          type="text"
                          icon={<RightOutlined />}
                          onClick={() => { codeManualClosedRef.current = true; setOutlineOpen(false); setCodeMax(false); }}
                        />
                      </Tooltip>
                    </div>
                  </div>
                  {dockTab === 'outline' && (
                    <>
                      <div className="chat-outline-search">
                        <Input
                          size="small"
                          prefix={<SearchOutlined />}
                          allowClear
                          value={outlineQuery}
                          onChange={(e) => setOutlineQuery(e.target.value)}
                          placeholder="搜索提问"
                          aria-label="搜索对话目录"
                        />
                      </div>
                      <List
                        className="chat-outline-list"
                        split={false}
                        dataSource={outlineShown}
                        locale={{
                          emptyText: (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description={outlineQuery ? '没有匹配的提问' : '还没有你的提问'}
                            />
                          ),
                        }}
                        renderItem={(item) => (
                          <List.Item
                            key={item.id}
                            data-outline-id={item.id}
                            className={`chat-outline-item ${outlineActive === item.id ? 'on' : ''}`}
                            title={item.text}
                            onClick={() => {
                              stickBottom.current = false;
                              setAtBottom(false);
                              document.getElementById(`m-${item.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            }}
                          >
                            <span className="n">{outlineItems.findIndex((x) => x.id === item.id) + 1}</span>
                            <span className="t">{item.text}</span>
                          </List.Item>
                        )}
                      />
                    </>
                  )}
                  {codeMounted && (
                    <div style={{ display: dockTab === 'code' ? 'flex' : 'none', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                      <Suspense fallback={<div className="code-panel"><LogoLoading className="logo-loading-page" text="正在加载编辑器…" /></div>}>
                        <CodePanel
                          key={`${active.id}:${wsVersion}`}
                          conversationId={active.id}
                          messages={messages}
                          running={isRunning}
                          visible={dockTab === 'code'}
                          onRef={(p, n, s) => addFileRef(p, n, s)}
                          onRefLines={addLineRef}
                          onPickFolder={() => void pickFolderAndBind(active.id)}
                          onOpenExternal={(p) => void openExternalPath(active.id, p)}
                          hintPath={openHint?.convId === active.id ? openHint.path : undefined}
                          hintLine={openHint?.convId === active.id ? openHint.line : undefined}
                          hintAt={openHint?.convId === active.id ? openHint.at : undefined}
                          onOpenGitLab={() => { setView('gitlab'); setDrawerOpen(false); }}
                        />
                      </Suspense>
                    </div>
                  )}
                </aside>
              ) : (
                <div className="chat-outline-tabs">
                  <Tooltip title="打开对话目录" placement="left">
                    <Button
                      className="chat-outline-tab"
                      onClick={() => { setDockTab('outline'); setOutlineOpen(true); }}
                    >
                      <MenuOutlined />
                      <span>目录</span>
                    </Button>
                  </Tooltip>
                  <Tooltip title="打开代码面板" placement="left">
                    <Button
                      className="chat-outline-tab"
                      onClick={() => { codeManualClosedRef.current = false; setDockTab('code'); setOutlineOpen(true); }}
                    >
                      <CodeOutlined />
                      <span>代码</span>
                    </Button>
                  </Tooltip>
                </div>
              )}
              <header className="chat-head">
                <div>
                  <h2>{active.title}</h2>
                  <p>
                    {active.type === 'group'
                      ? `${aiCount} 个 AI · ${humanCount} 个真人${active.pinned ? ' · 已置顶' : ''}`
                      : (() => {
                          const m = active.members[0];
                          const h = m ? humans.find((x) => x.id === m.memberId) : null;
                          return h ? `${h.online ? '在线' : '离线'} · ${h.role || '同事'}` : m?.role;
                        })()}
                  </p>
                </div>
                <div className="spacer" />
                {active.type === 'group' && active.p2pGroupId && (
                  <div className="chip p2p-chip" title="联邦群聊：消息同步到其他客户端，智能体在各自创建者机器执行">
                    <i className="p2p-dot" />
                    联机 {active.p2pPeerCount ?? 0}
                  </div>
                )}
                {(() => {
                  const list = headerTasks;
                  const doing = list.filter((t) => t.status !== 'done').length;
                  return (
                    <button
                      className={`task-bubble ${doing ? 'live' : ''}`}
                      title={doing ? `${doing} 个任务进行中` : '任务列表'}
                      onClick={() => {
                        setChatTasksOpen(true);
                        void refreshTasks();
                      }}
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M9 5h9M9 12h9M9 19h9" />
                        <path d="M4 5.5 5.2 6.7 7 4.6M4 12.5l1.2 1.2L7 11.6M4 19.5l1.2 1.2L7 18.6" />
                      </svg>
                      <span>任务</span>
                      <b>{doing}</b>
                    </button>
                  );
                })()}
                {active.type === 'group' && (
                  <button className="members-pill" title="成员 / 群聊设置" onClick={() => setDrawerOpen(true)}>
                    <span className="stack">
                      {active.members.slice(0, 3).map((m) => (
                        <span
                          key={m.memberId}
                          className={`av${m.avatar ? ' has-img' : ''}`}
                          style={{ width: 20, height: 20, flexBasis: 20, fontSize: 9, background: `${m.color}22`, border: `2px solid ${m.color}`, color: m.color }}
                        >
                          {m.avatar ? <img className="av-img" src={m.avatar} alt="" draggable={false} /> : m.initial}
                        </span>
                      ))}
                    </span>
                    <span>{aiCount} AI · {humanCount} 真人</span>
                  </button>
                )}
                {active.type === 'group' && (
                  <button
                    className="chip mm-invite-chip"
                    title="邀请 Mattermost 频道里的同事加入本群"
                    onClick={() => setGroupInviteOpen(true)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                      <circle cx="9" cy="7" r="4" />
                      <path d="M19 8v6M22 11h-6" />
                    </svg>
                    邀请到 Mattermost
                  </button>
                )}
                <button className="icon-btn" title="全局搜索会话和消息 (Ctrl+K)" onClick={() => setSearchOpen(true)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
                </button>
                <button className="icon-btn" title="导出 / 分享会话" onClick={() => active && setShareTarget(active)}>
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 15V4M8 8l4-4 4 4M5 14v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4" />
                  </svg>
                </button>
                {active.type === 'group' && (
                  <button className="icon-btn" title="群聊设置" onClick={() => setDrawerOpen(true)}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                      <path d="M4 7h10M18 7h2M4 17h4M12 17h8" />
                      <circle cx="16" cy="7" r="2.2" />
                      <circle cx="8" cy="17" r="2.2" />
                    </svg>
                  </button>
                )}
              </header>

              {taskSuggestions[active.id] && (
                <TaskSuggestionDialog
                  key={active.id}
                  suggestion={taskSuggestions[active.id]!.suggestion}
                  revision={taskSuggestions[active.id]!.rev}
                  conversationTitle={active.title}
                  onClose={() => closeTaskSuggestion(active.id)}
                  onGenerate={createSuggestedTask}
                />
              )}

              {workflowRun && workflowRun.conversationId === active.id && (
                <div className="wf-strip">
                  <span className="wf-strip-title">聊天逻辑</span>
                  <div className="wf-strip-steps">
                    {workflowRun.graph.nodes
                      .filter((n) => n.type !== 'start' && n.type !== 'end')
                      .map((n) => (
                        <span key={n.id} className={`wf-step ${n.type} ${workflowRun.currentNodeId === n.id ? 'on' : ''}`}>
                          {n.label}
                        </span>
                      ))}
                  </div>
                </div>
              )}

              {dmAgentTasks.length > 0 && (
                <div className="dm-tasks">
                  {dmAgentTasks.map((t) => (
                    <div key={t.id} className="dm-task">
                      <div className="dm-task-body">
                        <div className="dm-task-title">{t.title}</div>
                        {t.description?.trim() && <div className="dm-task-desc">{t.description}</div>}
                        <div className="dm-task-time">指派时间：{fmtTaskTime(t.createdAt)}</div>
                      </div>
                      <button className="btn primary" onClick={() => void toggleTaskDone(t)}>完成</button>
                    </div>
                  ))}
                </div>
              )}

              <div
                className={`messages ${messages.length === 0 ? 'with-intro' : ''}`}
                ref={scrollRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  const near = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
                  stickBottom.current = near;
                  setAtBottom((prev) => (prev === near ? prev : near));
                  if (outlineOpen) scheduleOutlineActive();
                }}
              >
                {messages.length === 0 && !isRunning && (
                  <Intro
                    intro={intro}
                    members={active.members}
                    loading={introLoading}
                    onAsk={(text) => void handleSend(text)}
                    onStartTask={() => setTaskDialog({ task: null })}
                  />
                )}
                <div className="msg-wrap" ref={msgWrapRef}>
                  {messages.length > visibleMessages.length && (
                    <div className="msg-earlier-wrap">
                      <button
                        className="btn msg-earlier"
                        onClick={() => setMessageLimit((v) => Math.min(messages.length, v + 120))}
                      >
                        显示更早的消息（还有 {messages.length - visibleMessages.length} 条）
                      </button>
                    </div>
                  )}
                  {visibleMessages.map((m, i) => {
                    const msgIndex = messages.length - visibleMessages.length + i;
                    if (m.authorType === 'system') {
                      return <div key={m.id} id={`m-${m.id}`} className="sys-line">{m.text}</div>;
                    }
                    if (m.authorType === 'user' || (m.authorType === 'human' && m.authorId === user?.id)) {
                      return (
                        <div key={m.id} id={`m-${m.id}`} className="msg user">
                          <div className="msg-body">
                            {m.authorId === null && m.authorName && (
                              <div className="meta user-meta"><span className="name">{m.authorName}</span><span className="role">导入</span></div>
                            )}
                            <div className="bubble-wrap user">
                              <Bubble
                                className="bubble chat-x-bubble user"
                                placement="end"
                                variant="filled"
                                shape="corner"
                                avatar={(
                                  <Avatar
                                    name={profile.name || user?.name || '我'}
                                    initial={profile.initial || user?.initial || (profile.name || user?.name || '我').slice(0, 1)}
                                    color={profile.color || '#5B8CFF'}
                                    size={34}
                                    avatar={profile.avatar}
                                  />
                                )}
                                content={m.text}
                              />
                              <div className="msg-actions user-actions">
                                <span className="msg-action-btns">
                                  <Button size="small" type="text" className="msg-action-btn" title="复制消息内容" onClick={() => void copyMessage(m.text)}>复制</Button>
                                  <Button size="small" type="text" className="msg-action-btn" title="转发到 Mattermost 频道" onClick={() => setMmForward({ text: m.text, source: `会话「${active.title}」` })}>转发</Button>
                                  <Button size="small" type="text" className="msg-action-btn" title="回退到此消息（删除之后的消息）" onClick={() => confirmRewind(m)}>回退</Button>
                                </span>
                              </div>
                            </div>
                            {renderParts(m, (id, status) => void handleTaskStatus(id, status), decidedTasks, (c) => setSelectedCitation(c), (p) => void saveMessageFile(p), handoffCtl)}
                          </div>
                        </div>
                      );
                    }
                    const person = memberOf(active, m.authorId, agents) ?? (m.authorName
                      ? ({
                          conversationId: m.conversationId,
                          memberId: `imported-${m.id}`,
                          memberType: 'agent',
                          name: m.authorName,
                          role: '来自交接记录',
                          color: m.authorColor ?? '#6B7385',
                          initial: m.authorInitial ?? m.authorName.slice(0, 1),
                          muted: false,
                          activity: 'realtime',
                          intervalSecs: 30,
                          online: false,
                        } as Member)
                      : null);
                    const prev = messages[msgIndex - 1];
                    const authorKey = m.authorId ?? m.authorName ?? 'unknown';
                    const prevKey = prev ? prev.authorId ?? prev.authorName ?? 'unknown' : null;
                    const same = prev && prev.authorType === 'agent' && prevKey === authorKey;
                    const isSummary = Array.isArray(m.parts)
                      && m.parts.some((p) => (p as { type?: string } | null)?.type === 'context-summary');
                    const isConclusion = Array.isArray(m.parts)
                      && m.parts.some((p) => (p as { type?: string } | null)?.type === 'discussion-conclusion');
                    return (
                      <div key={m.id} id={`m-${m.id}`} className={`msg ${m.authorType === 'human' ? 'human' : ''} ${same ? '' : 'gap'}`}>
                        {!same && person ? (
                          <Avatar name={person.name} initial={person.initial} color={person.color} avatar={(person as { avatar?: string }).avatar} />
                        ) : (
                          <div style={{ width: 36, flex: '0 0 36px' }} />
                        )}
                        <div className="msg-body">
                          {!same && person && (
                            <div className="meta">
                              <span className="name" style={{ color: person.color }}>{person.name}</span>
                              <span className="role">{person.role}</span>
                              <span className="time">{fmtTime(m.createdAt)}</span>
                            </div>
                          )}
                          <div className="bubble-wrap">
                            <Bubble
                              className={`bubble chat-x-bubble agent${m.authorType === 'human' ? ' human' : ''} ${isSummary ? 'summary' : ''} ${isConclusion ? 'conclusion' : ''}`}
                              placement="start"
                              variant={isSummary || isConclusion ? 'outlined' : 'filled'}
                              shape="corner"
                              content={m.text}
                              contentRender={renderMarkdownContent}
                            />
                            <div className="msg-actions">
                              {m.authorType === 'agent' && m.authorId && (
                                <div className="msg-feedback">
                                  <button
                                    className={`fb-btn ${msgFeedback[m.id] === 'adopt' ? 'on adopt' : ''}`}
                                    title="采纳这条回复（计入智能体效能诊断）"
                                    onClick={() => giveMessageFeedback(m, 'adopt')}
                                  >
                                    👍 采纳
                                  </button>
                                  <button
                                    className={`fb-btn ${msgFeedback[m.id] === 'reject' ? 'on reject' : ''}`}
                                    title="未采纳这条回复（计入智能体效能诊断）"
                                    onClick={() => giveMessageFeedback(m, 'reject')}
                                  >
                                    👎 未采纳
                                  </button>
                                </div>
                              )}
                              <span className="msg-action-btns">
                                <Button size="small" type="text" className="msg-action-btn" title="复制 Markdown 源码" onClick={() => void copyMessage(m.text)}>复制</Button>
                                <Button size="small" type="text" className="msg-action-btn" title="转发到 Mattermost 频道" onClick={() => setMmForward({ text: m.text, source: `会话「${active.title}」` })}>转发</Button>
                                <Button size="small" type="text" className="msg-action-btn" title="回退到此消息（删除之后的消息，不改代码）" onClick={() => confirmRewind(m)}>回退</Button>
                              </span>
                            </div>
                          </div>
                          {renderParts(m, (id, status) => void handleTaskStatus(id, status), decidedTasks, (c) => setSelectedCitation(c), (p) => void saveMessageFile(p), handoffCtl)}
                          {active.type === 'dm' && m.id === lastAgentMsgId && !isRunning && dismissedQuick !== m.id && (
                            <div className="quick-replies">
                              {quickRepliesFor(m.text).map((q) => (
                                <button key={q} className="quick-reply" onClick={() => void handleSend(q)}>{q}</button>
                              ))}
                              <button className="quick-dismiss" title="收起快捷操作" onClick={() => setDismissedQuick(m.id)}>✕</button>
                            </div>
                          )}
                          {m.status === 'interrupted' && <div className="interrupted">■ 已中断</div>}
                        </div>
                      </div>
                    );
                  })}

                  {isRunning && !(streaming && streaming.conversationId === activeId) && (
                    <div className="msg gap">
                      <div className="typing">
                        <LogoLoading inline size="xs" />
                        {compactingConv === activeId ? '正在整理记忆…' : humanWait ? `等 ${humanWait.name} 回复…` : retrievingAgent ? '正在检索知识库…' : '正在思考…'}
                      </div>
                    </div>
                  )}

                  {streaming && streaming.conversationId === activeId && (() => {
                    const activeTool = [...streaming.tools].reverse().find((t) => t.status === 'running') ?? null;
                    return (
                      <div className="msg gap streaming">
                        <Avatar name={streaming.name} initial={streaming.initial} color={streaming.color} avatar={streaming.avatar} />
                        <div className="msg-body">
                          <div className="meta">
                            <span className="name" style={{ color: streaming.color }}>{streaming.name}</span>
                            <span className="role">{streaming.role}</span>
                          </div>
                          <StreamingMessageBubble
                            text={streaming.text}
                            active={isRunning}
                            compacting={compactingConv === activeId}
                            activeToolLabel={activeTool && compactingConv !== activeId
                              ? `正在${toolLabel(activeTool.name, activeTool.detail)}`
                              : ''}
                          />
                          <ToolRow tools={streaming.tools} />
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </div>

              {!atBottom && (
                <button className="scroll-bottom" title="回到最新" onClick={jumpToBottom}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 5v14M6 13l6 6 6-6" />
                  </svg>
                </button>
              )}

              {error && <div className="error-line">{error}</div>}

              <footer
                className="composer-wrap"
                ref={(el) => {
                  composerRef.current = el;
                  if (!el) return;
                  const apply = () => {
                    const h = Math.round(el.getBoundingClientRect().height);
                    if (h) document.documentElement.style.setProperty('--sbot-composer-h', `${h}px`);
                  };
                  apply();
                  composerRo.current?.disconnect();
                  if (typeof ResizeObserver !== 'undefined') {
                    composerRo.current = new ResizeObserver(apply);
                    composerRo.current.observe(el);
                  }
                }}
              >
                {active?.type === 'group' && active.workflowDone && (
                  <div className="wf-done-bar">
                    <span className="wf-done-text">✅ 已按流程出结论，现在是自由讨论</span>
                    <button className="btn" onClick={() => void restartWorkflowNow()}>重新按流程</button>
                  </div>
                )}
                {humanWait && humanWait.conversationId === activeId && (
                  <div className="wait-bar">
                    <div className="wait-head">
                      <span
                        className="wait-avatar"
                        style={{ background: `${humanWait.color}22`, border: `2px solid ${humanWait.color}`, color: humanWait.color }}
                      >
                        {humanWait.name.slice(0, 1)}
                      </span>
                      <div className="wait-meta">
                        <b>等 {humanWait.name} 拍板</b>
                        <span>{waitLeft > 0 ? `${waitLeft}s 后自动继续` : '正在继续…'}{humanWait.role ? ` · ${humanWait.role}` : ''}</span>
                      </div>
                      <div className="wait-actions">
                        <button className="btn" disabled={waitBusy} onClick={() => void decideHumanWait('continue')}>继续</button>
                        <button className="btn" disabled={waitBusy} onClick={() => void decideHumanWait('skip')}>跳过</button>
                      </div>
                    </div>
                    <div className="wait-reply">
                      <Input
                        value={waitReply}
                        disabled={waitBusy}
                        placeholder={`以 ${humanWait.name} 的身份回一句…`}
                        onChange={(e) => setWaitReply(e.target.value)}
                        onPressEnter={() => { void submitHumanWait(); }}
                      />
                      <Button
                        type="primary"
                        disabled={waitBusy || !waitReply.trim()}
                        onClick={() => void submitHumanWait()}
                      >
                        回复
                      </Button>
                    </div>
                  </div>
                )}
                {messages.length > 0 && intro && intro.suggestions.length > 0 && (
                  <div className="suggest-bar">
                    {/* 内容来自 /api/conversations/:id/intro 的 AI 生成推荐问题（intro.suggestions），仅展示改为 Ant Design X Prompts 提示集 */}
                    <Prompts
                      className="chat-x-prompts"
                      items={intro.suggestions.map((q, i) => ({ key: String(i), label: q, disabled: isRunning }))}
                      wrap
                      fadeIn
                      onItemClick={({ data }) => {
                        const q = intro.suggestions[Number(data.key)];
                        if (!isRunning && q) void handleSend(q);
                      }}
                    />
                  </div>
                )}
                {mention !== null && (mentionCandidates.length > 0 || mentionFiles.length > 0 || mentionFilesLoading) && (
                  <div className="mention-menu">
                    {mentionCandidates.map((m, i) => (
                      <button key={`a:${m.memberId}`} className={`mention-item ${i === mentionIndex ? 'on' : ''}`} onMouseEnter={() => setMentionIndex(i)} onClick={() => insertMention(m.name)}>
                        <span className="nm" style={{ color: m.color }}>{m.name}</span>
                        <span className="rl">{m.role}</span>
                      </button>
                    ))}
                    {mentionFiles.map((f, j) => {
                      const idx = mentionCandidates.length + j;
                      const rangeHint = mentionParsed.start
                        ? `:${mentionParsed.start}${mentionParsed.end && mentionParsed.end !== mentionParsed.start ? `-${mentionParsed.end}` : ''}`
                        : '';
                      return (
                        <button
                          key={`f:${f.path}`}
                          className={`mention-item file ${idx === mentionIndex ? 'on' : ''}`}
                          onMouseEnter={() => setMentionIndex(idx)}
                          onClick={() => void selectMentionFile(f, mentionParsed)}
                          title={f.path}
                        >
                          <span className="nm">{f.name}{rangeHint && <em className="snippet-hint">{rangeHint}</em>}</span>
                          <span className="rl">{f.path}</span>
                        </button>
                      );
                    })}
                    {mentionFilesLoading && <div className="mention-empty"><LogoLoading inline size="xs" text="正在搜索工作区文件…" /></div>}
                    {mentionCandidates.length === 0 && mentionFiles.length === 0 && !mentionFilesLoading && (
                      <div className="mention-empty">没有匹配的智能体或文件</div>
                    )}
                  </div>
                )}
                {slash !== null && slashCandidates.length > 0 && (
                  <div className="mention-menu slash-menu">
                    {slashCandidates.map((c, i) => (
                      <button key={c.name} className={`mention-item ${i === slashIndex ? 'on' : ''}`} onMouseEnter={() => setSlashIndex(i)} onClick={() => runSlashCommand(c.name)}>
                        <span className="nm">/{c.name} <em className="slash-label">{c.label}</em></span>
                        <span className="rl">{c.desc}</span>
                      </button>
                    ))}
                  </div>
                )}

                {activeId && (queuedMap[activeId]?.length ?? 0) > 0 && (
                  <div className="send-queue">
                    <div className="send-queue-head">
                      <span>待发送 <b>{queuedMap[activeId]!.length}</b></span>
                      <span className="tip">{isRunning ? '当前回复结束后自动发送' : '马上自动发送'}</span>
                      <button
                        className="send-queue-all"
                        title="不等当前回复结束，把队列里的消息全部立即发出去"
                        onClick={() => void sendAllQueuedNow(activeId)}
                      >
                        全部立即发送
                      </button>
                    </div>
                    {queuedMap[activeId]!.map((q, i) => {
                      const editing = queueEdit?.convId === activeId && queueEdit.id === q.id;
                      return (
                        <div
                          key={q.id}
                          className={`send-queue-item ${queueDrag?.convId === activeId && queueDrag.id === q.id ? 'dragging' : ''}`}
                          draggable={!editing}
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = 'move';
                            e.dataTransfer.setData('text/plain', q.id);
                            setQueueDrag({ convId: activeId, id: q.id });
                          }}
                          onDragEnd={() => setQueueDrag(null)}
                          onDragOver={(e) => {
                            if (queueDrag?.convId === activeId) {
                              e.preventDefault();
                              e.dataTransfer.dropEffect = 'move';
                            }
                          }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const fromId = queueDrag?.convId === activeId ? queueDrag.id : e.dataTransfer.getData('text/plain');
                            if (fromId) reorderQueued(activeId, fromId, q.id);
                            setQueueDrag(null);
                          }}
                        >
                          <span className="idx" title="拖动调整顺序">{i + 1}</span>
                          {editing ? (
                            <Input
                              size="small"
                              className="send-queue-input"
                              autoFocus
                              value={queueEdit.text}
                              placeholder="队列消息内容"
                              onChange={(e) => setQueueEdit({ convId: activeId, id: q.id, text: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  saveQueuedEdit(activeId);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  setQueueEdit(null);
                                }
                              }}
                            />
                          ) : (
                            <span className="txt" title={q.text || '（仅附件/引用）'}>
                              {q.text || '（仅附件/引用）'}
                              {q.parts.length > 0 && <em> · {q.parts.length} 个附件/引用</em>}
                            </span>
                          )}
                          <div className="acts">
                            {editing ? (
                              <>
                                <button className="send-queue-now" onClick={() => saveQueuedEdit(activeId)}>保存</button>
                                <button className="send-queue-del" onClick={() => setQueueEdit(null)}>取消</button>
                              </>
                            ) : (
                              <>
                                <button className="send-queue-edit" title="编辑消息内容" onClick={() => setQueueEdit({ convId: activeId, id: q.id, text: q.text || '' })}>编辑</button>
                                <button
                                  className="send-queue-now"
                                  title={isRunning ? '不等当前回复结束，立刻插话发出去' : '立刻发送'}
                                  onClick={() => void sendQueuedNow(activeId, q.id)}
                                >
                                  立即发送
                                </button>
                                <button className="send-queue-del" title="从队列删除" onClick={() => removeQueued(activeId, q.id)}>
                                  删除
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div
                  className={`composer-box chat-x-composer ${dragOver ? 'drag' : ''}${idlePhase === 'freezing' || idlePhase === 'playing' ? ' idle-icy' : ''}${idlePhase === 'playing' ? ' idle-playing' : ''}`}
                  onDragOver={(e) => {
                    if (hasMemberDrag(e)) return;
                    if (isDirectoryDrag(e)) { setDragOver(false); return; }
                    e.preventDefault();
                    setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    if (hasMemberDrag(e)) return;
                    e.preventDefault();
                    setDragOver(false);
                    // 拖进来的是文件夹：绑定成当前会话的代码目录并打开代码面板（不是当附件上传）
                    if (view === 'chat' && active && isDirectoryDrag(e)) {
                      e.stopPropagation();
                      setDirDrop(false);
                      void resolveDroppedDir(e).then((p) => {
                        if (p && active) void bindWorkspaceDir(active.id, p);
                      });
                      return;
                    }
                    if (hasFileDrag(e)) {
                      const f = readFileDrag(e);
                      if (f) {
                        addFileRef(f.path, f.name, f.size);
                        return;
                      }
                    }
                    const files = e.dataTransfer.files;
                    const localPath = files.length === 1 ? droppedPath(e) : '';
                    if (view === 'chat' && active && localPath) {
                      e.stopPropagation();
                      setDirDrop(false);
                      void statPath(localPath)
                        .then((st) => {
                          if (st.exists && st.isDir) void bindWorkspaceDir(active.id, st.path);
                          else void handleFiles(files);
                        })
                        .catch(() => void handleFiles(files));
                      return;
                    }
                    void handleFiles(files);
                  }}
                >
                  {idlePhase !== 'awake' && <IdleHockey phase={idlePhase} />}
                  {(() => {
                    const items: any[] = [
                      ...attachments.map((f, i) => ({
                        key: `att:${i}`,
                        name: f.name,
                        icon: f.type === 'image' ? 'image' : undefined,
                        description: `${f.type === 'image' ? '图片' : '附件'}${f.size ? ` · ${fmtSize(f.size)}` : ''}`,
                      })),
                      ...fileRefs.map((f) => ({
                        key: `ref:${f.path}`,
                        name: f.name,
                        byte: f.size,
                        icon: <span className="chat-x-ref-icon">TSX</span>,
                        description: '代码引用',
                      })),
                      ...lineRefs.map((r) => ({
                        key: `line:${r.path}:${r.start}:${r.end}`,
                        name: `${r.name} ${r.start}${r.end > r.start ? `-${r.end}` : ''}行`,
                        icon: <span className="chat-x-ref-icon">#</span>,
                        description: `代码引用 · ${r.path}`,
                      })),
                    ];
                    return (
                      <Sender
                        ref={senderRef}
                        className="chat-x-sender"
                        data-tour="composer-input"
                        value={input}
                        autoSize={{ minRows: 1, maxRows: 8 }}
                        suffix={false}
                        placeholder={isRunning ? '它正在回复，发送后会进入上方待发送队列，回复结束后自动发出…' : '发消息…  @ 提及或引用文件（如 @app.ts:10-20），/ 命令，文件可直接拖进来'}
                        onChange={(v, event) => {
                          setInput(v);
                          if (activeId) draftsRef.current[activeId] = v;
                          const el = (((event as any)?.target ?? getComposerInput()) as HTMLTextAreaElement | null);
                          const pos = el?.selectionStart ?? v.length;
                          const before = v.slice(0, pos);
                          const hit = before.match(/@([^\s@]*)$/);
                          setMention(hit ? hit[1]! : null);
                          setMentionIndex(0);
                          const slashHit = hit ? null : before.match(/(?:^|\s)\/([^\s/]*)$/);
                          setSlash(slashHit ? slashHit[1]! : null);
                          setSlashIndex(0);
                        }}
                        onPaste={(e) => {
                          const text = e.clipboardData.getData('text/plain');
                          const hit = matchCopied(text);
                          if (hit) {
                            e.preventDefault();
                            addLineRef({ path: hit.path, name: hit.name, start: hit.start, end: hit.end, text: hit.text });
                            showToast(`已引用 ${hit.name} 第 ${hit.start}${hit.end > hit.start ? `-${hit.end}` : ''} 行`);
                          }
                        }}
                        onPasteFile={(files) => void handleFiles(files)}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            if (emojiOpen) {
                              setEmojiOpen(false);
                              return false;
                            }
                            if (mention !== null || slash !== null) {
                              setMention(null);
                              setSlash(null);
                              return false;
                            }
                          }
                          // / 命令菜单：上下选择、回车/空格确认
                          if (slash !== null && slashCandidates.length > 0) {
                            if (e.key === 'ArrowDown') {
                              e.preventDefault();
                              setSlashIndex((i) => (i + 1) % slashCandidates.length);
                              return false;
                            }
                            if (e.key === 'ArrowUp') {
                              e.preventDefault();
                              setSlashIndex((i) => (i - 1 + slashCandidates.length) % slashCandidates.length);
                              return false;
                            }
                            if (e.key === 'Enter' || e.key === 'Tab') {
                              e.preventDefault();
                              const picked = slashCandidates[slashIndex] ?? slashCandidates[0];
                              if (picked) runSlashCommand(picked.name);
                              return false;
                            }
                          }
                          // @ 候选菜单打开时：上下选择、回车/空格确认
                          if (mention !== null) {
                            const total = mentionCandidates.length + mentionFiles.length;
                            if (total > 0) {
                              if (e.key === 'ArrowDown') {
                                e.preventDefault();
                                setMentionIndex((i) => (i + 1) % total);
                                return false;
                              }
                              if (e.key === 'ArrowUp') {
                                e.preventDefault();
                                setMentionIndex((i) => (i - 1 + total) % total);
                                return false;
                              }
                              if (e.key === 'Enter' || e.key === 'Tab') {
                                e.preventDefault();
                                const idx = Math.min(mentionIndex, total - 1);
                                if (idx < mentionCandidates.length) {
                                  const picked = mentionCandidates[idx];
                                  if (picked) insertMention(picked.name);
                                } else {
                                  const f = mentionFiles[idx - mentionCandidates.length];
                                  if (f) void selectMentionFile(f, mentionParsed);
                                }
                                return false;
                              }
                            }
                          }
                          if (e.key === 'Enter' && !e.shiftKey) {
                            const native = e.nativeEvent as KeyboardEvent;
                            if (native?.isComposing || native?.keyCode === 229) return;
                            e.preventDefault();
                            void handleSend();
                            return false;
                          }
                        }}
                        footer={(
                          <div className="chat-x-sender-foot">
                            <div className="chat-x-sender-tools">
                              <div className="emoji-anchor" ref={emojiWrapRef}>
                                <Button
                                  type="text"
                                  size="small"
                                  className={`chat-x-tool emoji-btn${emojiOpen ? ' on' : ''}`}
                                  title="表情 / 颜文字"
                                  icon={<SmileOutlined />}
                                  onClick={() => setEmojiOpen((v) => !v)}
                                />
                                {emojiOpen && <EmojiPicker onPick={insertEmoji} />}
                              </div>
                              <Button
                                type="text"
                                size="small"
                                className="chat-x-tool"
                                title="附件（最多 5 个）"
                                icon={<PaperClipOutlined />}
                                onClick={() => fileRef.current?.click()}
                              />
                              <Button type="text" size="small" className="chat-x-tool at" title="提及智能体 / 引用工作区文件" onClick={insertAtSign}>@</Button>
                              <Button type="text" size="small" className="chat-x-tool at" title="命令（/stop /flush /clear /code /help）" onClick={insertSlash}>/</Button>
                              <input ref={fileRef} type="file" multiple hidden onChange={(e) => { void handleFiles(e.target.files); e.target.value = ''; }} />
                            </div>
                            {items.length > 0 && (
                              <Popover
                                trigger="click"
                                placement="topLeft"
                                open={filesOpen}
                                onOpenChange={setFilesOpen}
                                content={(
                                  <div className="chat-x-files-pop">
                                    <div className="chat-x-files-pop-head">
                                      <span>已添加文件</span>
                                      <em>{items.length} 个</em>
                                    </div>
                                    <div className="chat-x-files-list">
                                      {items.map((item, idx) => (
                                        <div className="chat-x-file-row" key={String(item.key ?? `${item.name}-${idx}`)}>
                                          <FileCard
                                            name={String(item.name ?? '')}
                                            icon={item.icon}
                                            byte={item.byte}
                                            description={item.description}
                                            size="small"
                                          />
                                          <button
                                            type="button"
                                            className="chat-x-file-del"
                                            title="删除该文件"
                                            onClick={() => removeComposerItem(item)}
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
                                  title={items.map((x) => String(x.name ?? '')).join('\n')}
                                  aria-label={`查看已添加文件（${items.length} 个）`}
                                >
                                  <PaperClipOutlined />
                                  <span className="chat-x-file-name">{String(items[0]?.name ?? '')}</span>
                                  {items.length > 1 && <span className="chat-x-file-more">+{items.length - 1}</span>}
                                </button>
                              </Popover>
                            )}
                            <div className="chat-x-foot-spacer" />
                            {isRunning && (
                              <>
                                <span className="chat-x-running-hint"><i />正在回复，发送后进入队列</span>
                                <Button
                                  className="chat-x-stop-btn"
                                  shape="circle"
                                  danger
                                  icon={<StopOutlined />}
                                  title="停止"
                                  onClick={handleStop}
                                />
                              </>
                            )}
                            <Select
                              size="small"
                              className={`chat-x-mode-select mode-${active.permissionMode ?? 'supervised'}${(active.permissionMode ?? 'supervised') === 'full' ? ' danger' : ''}`}
                              title="执行权限模式：严格审批 / 自动编辑 / 全自动"
                              value={active.permissionMode ?? 'supervised'}
                              onChange={(v) => void patchConv(active, { permissionMode: v })}
                              popupMatchSelectWidth={false}
                              options={[
                                { value: 'supervised', label: '严格审批' },
                                { value: 'auto-edit', label: '自动编辑' },
                                { value: 'full', label: '全自动' },
                              ]}
                            />
                            {active?.workspaceDir ? (
                              <span className="chat-x-ctx-chip chat-x-ws-chip bound" title={`代码目录：${active.workspaceDir}`}>
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                                </svg>
                                <span className="chat-x-ws-name">{active.workspaceDir.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '工作区'}</span>
                                <button
                                  type="button"
                                  className="chat-x-ws-unbind"
                                  title="取消关联代码目录"
                                  aria-label="取消关联代码目录"
                                  onClick={(e) => { e.stopPropagation(); void unbindWorkspaceDir(active.id); }}
                                >
                                  ×
                                </button>
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="chat-x-ctx-chip chat-x-ws-chip unbound"
                                title="绑定本地代码目录，智能体改文件时自动打开代码面板；也可以把文件夹拖进聊天区"
                                onClick={() => void pickFolderAndBind(active.id)}
                              >
                                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                  <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
                                </svg>
                                绑定代码目录
                              </button>
                            )}
                            <Button
                              type="primary"
                              shape="circle"
                              className="chat-x-send-btn"
                              icon={<ArrowUpOutlined />}
                              onClick={() => void handleSend()}
                              disabled={!input.trim() && attachments.length === 0 && fileRefs.length === 0 && lineRefs.length === 0}
                              title={isRunning ? '加入待发送队列，当前回复结束后自动发送' : '发送'}
                            />
                          </div>
                        )}
                      />
                    );
                  })()}
                </div>
                <div className="hints">
                  <span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行 · <kbd>Esc</kbd> 中断</span>
                  <span>{attachments.length > 0 ? `${attachments.length}/5 附件` : ''}</span>
                </div>
              </footer>
            </>
          )}
        </main>
        {!(window as unknown as { sbot?: { petUpdate?: unknown } }).sbot?.petUpdate && (
          <StatusPet
            state={petState}
            detail={petDetail}
            runningCount={petRunningCount}
            waitingCount={petWaitingCount}
            queuedCount={petQueuedCount}
            unreadCount={petUnreadCount}
            onStop={isRunning ? handleStop : undefined}
            onOpenMessages={() => setView('chat')}
            onOpenWaiting={() => setView('chat')}
          />
        )}
        </AntdThemeProvider>
      </div>
      {ctxMenu && (
        <ContextMenu
          x={ctxMenu.x}
          y={ctxMenu.y}
          items={convMenuItems(ctxMenu.conv)}
          onClose={() => setCtxMenu(null)}
        />
      )}
      {updateOpen && updateInfo && (
        <UpdateDialog info={updateInfo} onClose={closeUpdateDialog} />
      )}
      {versionOpen && (
        <UpdateDialog
          info={{ current: appVersion || '—', hasUpdate: false, notes: appChangelog }}
          onClose={() => setVersionOpen(false)}
        />
      )}
      {humanMenu && (
        <ContextMenu
          x={humanMenu.x}
          y={humanMenu.y}
          items={humanMenuItems(humanMenu.human)}
          onClose={() => setHumanMenu(null)}
        />
      )}
      {remarkTarget && (
        <RenameDialog
          current={remarkTarget.remark}
          title={remarkTarget.remark ? '修改备注' : '设置备注'}
          hint={`只在本机显示，不会同步给对方。原名：${remarkTarget.name}`}
          placeholder={remarkTarget.name}
          allowEmpty
          onCancel={() => setRemarkTarget(null)}
          onSave={(v) => { const t = remarkTarget; setRemarkTarget(null); void saveRemark(t.id, v, t.name); }}
        />
      )}
      {renameTarget && (
        <RenameDialog
          current={renameTarget.title}
          onCancel={() => setRenameTarget(null)}
          onSave={(v) => { const c = renameTarget; setRenameTarget(null); void patchConv(c, { title: v }); }}
        />
      )}
      {searchOpen && (
        <GlobalSearchDialog
          conversations={conversations}
          initialConversationId={activeId}
          onOpenResult={openGlobalResult}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {shareTarget && (
        <ShareDialog
          conversation={shareTarget}
          onClose={() => setShareTarget(null)}
          onToast={showToast}
          onForward={(text, source) => {
            setShareTarget(null);
            setMmForward({ text, source });
          }}
        />
      )}
      {drawerOpen && active?.type === 'group' && (
        <>
          <div className="drawer-overlay" onClick={() => setDrawerOpen(false)} />
          <GroupDrawer
          conv={active}
          agents={agents}
          models={models}
          tasks={tasks}
          onClose={() => setDrawerOpen(false)}
          onPatch={(p) => patchConv(active, p)}
          onMemberPatch={(id, p) => patchMember(id, p)}
          onAdd={(id) => addMemberToActive(id)}
          onRemove={(id) => removeMemberFromActive(id)}
          onCleanupRemoteAgents={() => void cleanupRemoteAgentsFromActive()}
          onDissolve={() => void removeConversation(active)}
          onLinkTask={(id) => linkTaskToActive(id)}
          onUnassignTask={(id) => unassignTask(id)}
          onExport={() => void exportConversation(active)}
          onImport={(pkg) => importIntoActive(pkg)}
          onToast={showToast}
          user={user}
          lanPeers={lanPeers}
          onInviteHuman={(name, role) => inviteHumanToActive(name, role)}
          onEditWorkflow={() => void openWorkflowEditor(active.id)}
          onCoachWorkflow={() => setWorkflowCoach({
            conversationId: active.id,
            agents: agents.filter((a) => active.members.some((m) => m.memberId === a.id)),
          })}
        />
        </>
      )}
      {p2pInvite && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width={600}
            onCancel={() => setP2pInvite(null)}
            classNames={{ root: 'panel-modal p2p-invite-modal' }}
            title={(
              <div className="panel-modal-head">
                <h3>群邀请</h3>
                <p>{p2pInvite.hostName} 邀请你加入「{p2pInvite.title}」，已有 {p2pInvite.memberCount} 位成员。</p>
              </div>
            )}
            footer={(
              <Flex justify="flex-end" gap={8}>
                <Button onClick={() => void declineP2PInviteNow()}>拒绝</Button>
                <Button type="primary" loading={p2pInviteBusy} disabled={p2pInviteBusy} onClick={() => void acceptP2PInviteNow()}>
                  {p2pInviteBusy ? '加入中…' : '接受并加入'}
                </Button>
              </Flex>
            )}
          >
            <Flex vertical gap={10}>
              <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 12, lineHeight: 1.6 }}>
                加入后只同步这份摘要，之前的完整聊天记录不会拉取。
                {p2pInvite.expiresAt ? ` 邀请链接有效期至 ${new Date(p2pInvite.expiresAt).toLocaleString()}。` : ''}
              </Typography.Paragraph>
              <Checkbox
                checked={p2pIncludeAgents}
                onChange={(e) => setP2pIncludeAgents(e.target.checked)}
              >
                同时把我本机的公开智能体带入群聊（最多 4 个，默认不带入）
              </Checkbox>
              <pre className="p2p-invite-summary">{p2pInvite.summary || '📋 群聊上下文摘要\n\n（群主没有附摘要）'}</pre>
            </Flex>
          </Modal>
        </AntdThemeProvider>
      )}
      {loginOpen && (
        <LoginDialog
          profile={profile}
          onSaveProfile={saveLocalProfile}
          onClose={() => setLoginOpen(false)}
        />
      )}
      {findColleaguesOpen && (
        <ColleagueSearchDialog
          onClose={() => setFindColleaguesOpen(false)}
          onOpenLocal={(id) => {
            setFindColleaguesOpen(false);
            void openHumanDmById(id);
          }}
          onInviteMattermost={(username) => {
            setFindColleaguesOpen(false);
            setInviteExternalUser(username);
            setInviteExternalOpen(true);
          }}
          inviteConversationId={active?.type === 'group' ? active.id : undefined}
          onInviteLan={(peer) => void handleInviteLan(peer)}
          onToast={showToast}
        />
      )}
      {mmForward && (
        <MattermostForwardDialog
          text={mmForward.text}
          source={mmForward.source}
          onClose={() => setMmForward(null)}
          onToast={showToast}
        />
      )}
      {manualOpen && <ManualDialog onClose={() => setManualOpen(false)} />}
      {groupInviteOpen && active?.type === 'group' && (
        <GroupInviteDialog
          conversation={active}
          onClose={() => setGroupInviteOpen(false)}
          onToast={showToast}
        />
      )}
      {inviteExternalOpen && (
        <MattermostInviteDialog
          username={inviteExternalUser}
          message={active?.type === 'group' ? `来 S-BOT 一起协作吧，「${active.title}」的讨论需要你。` : ''}
          onClose={() => setInviteExternalOpen(false)}
          onOpenSettings={() => {
            setInviteExternalOpen(false);
            setView('settings');
          }}
          onToast={showToast}
        />
      )}
      {fileJob && (
        <div className="file-progress">
          <div className="fp-head">
            <span>正在从对方接收</span>
            <b title={fileJob.name}>{fileJob.name}</b>
          </div>
          <div className="fp-bar"><i style={{ width: `${fileJob.total > 0 ? filePercent : 12}%` }} /></div>
          <div className="fp-meta">
            {fileJob.total > 0
              ? `${filePercent}% · ${fmtSize(fileJob.received)} / ${fmtSize(fileJob.total)}`
              : `已接收 ${fmtSize(fileJob.received)}`}
          </div>
        </div>
      )}
      {newGroupOpen && (
        <NewGroupDialog
          agents={agents}
          onCancel={() => setNewGroupOpen(false)}
          onCreate={(title, ids, graph, mode) => void handleCreateGroup(title, ids, graph, mode)}
        />
      )}
      {taskDialog && (
        <TaskDialog
          task={taskDialog.task}
          conversations={conversations}
          agents={agents}
          defaultConversationId={active?.type === 'group' ? active.id : null}
          onCancel={() => setTaskDialog(null)}
          onSave={(input) => void saveTask(input)}
          onHireDraft={createAgentFromDraft}
          onOpenSession={(agentId) => { setTaskDialog(null); void openAgentDm(agentId); }}
        />
      )}
      {chatTasksOpen && active && (
        <ChatTasksDialog
          tasks={headerTasks}
          agents={agents}
          onClose={() => setChatTasksOpen(false)}
          onToggle={(t) => void toggleTaskDone(t)}
          onEdit={(t) => {
            setChatTasksOpen(false);
            setTaskDialog({ task: t });
          }}
        />
      )}
      {labCoachOpen && (
        <AgentCoach
          onClose={() => setLabCoachOpen(false)}
          onUse={(drafts) => {
            const d = drafts[0];
            if (!d) { setLabCoachOpen(false); return; }
            void createAgentFromDraft(d).then(() => setLabCoachOpen(false));
          }}
        />
      )}
      {confirmState && (
        <ConfirmDialog
          title={confirmState.title}
          message={confirmState.message}
          danger={confirmState.danger}
          onCancel={() => setConfirmState(null)}
          onConfirm={() => { const fn = confirmState.onConfirm; setConfirmState(null); fn(); }}
        />
      )}
      {permissionReq && !(view === 'chat' && chatGalaxy) && (
        <PermissionDialog
          request={permissionReq}
          agentName={agents.find((a) => a.id === permissionReq.agentId)?.name ?? '智能体'}
          onDecide={(decision) => {
            const id = permissionReq.requestID;
            setPermissionReq(null);
            replyPermission(id, decision).catch((e) => showToast(String(e)));
          }}
        />
      )}
      {formReq && !(view === 'chat' && chatGalaxy) && (
        <FormDialog
          title={formReq.title}
          fields={formReq.fields}
          agentName={agents.find((a) => a.id === formReq.agentId)?.name ?? '智能体'}
          onCancel={() => {
            setFormReq(null);
            finishQuestionTools();
            replyForm(formReq.formID, {}).catch((e) => showToast(String((e as Error).message ?? e)));
          }}
          onSubmit={(answer) => {
            const id = formReq.formID;
            setFormReq(null);
            finishQuestionTools();
            replyForm(id, answer).catch((e) => showToast(String((e as Error).message ?? e)));
          }}
        />
      )}
      {selectedCitation && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width={600}
            onCancel={() => setSelectedCitation(null)}
            classNames={{ root: 'panel-modal' }}
            title={(
              <div className="panel-modal-head">
                <h3>引用 {selectedCitation.n} · {selectedCitation.kb}</h3>
                <p>{selectedCitation.doc} · 相似度 {selectedCitation.score.toFixed(3)}</p>
              </div>
            )}
            footer={(
              <Flex justify="space-between" align="center">
                <Typography.Text type="secondary" className="panel-modal-note">来源：RAGFlow 检索分块</Typography.Text>
                <Button onClick={() => setSelectedCitation(null)}>关闭</Button>
              </Flex>
            )}
          >
            <div className="cite-body">{selectedCitation.text}</div>
          </Modal>
        </AntdThemeProvider>
      )}
      {ocSetup && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width={560}
            onCancel={() => setOcSetup(null)}
            classNames={{ root: 'panel-modal' }}
            title={(
              <div className="panel-modal-head">
                <h3>还差一个执行引擎</h3>
                <p>装上之后智能体才能读写文件、跑命令；不装也能正常聊天。</p>
              </div>
            )}
            footer={(
              <Flex justify="flex-end" gap={8} wrap>
                <Button onClick={() => { setOcSetup(null); setView('settings'); }}>去设置里指定目录</Button>
                <Button onClick={() => setOcSetup(null)}>稍后</Button>
                <Button
                  type="primary"
                  loading={ocSetup.busy}
                  disabled={ocSetup.busy}
                  onClick={async () => {
                    setOcSetup({ ...ocSetup, busy: true, error: undefined });
                    const r = await installOpencodeRuntime(ocSetup.url.trim());
                    if (r.ok) {
                      showToast(`执行引擎 ${r.version ?? ''} 安装完成`);
                      setOcSetup(null);
                    } else {
                      setOcSetup({ ...ocSetup, busy: false, error: r.error ?? '安装失败，可以在设置里手动指定安装目录' });
                    }
                  }}
                >
                  {ocSetup.busy ? '安装中…' : '下载并安装'}
                </Button>
              </Flex>
            )}
          >
            <Flex vertical gap={10}>
              <label className="field" style={{ margin: 0 }}>
                <span>离线包地址</span>
                <Input
                  value={ocSetup.url}
                  onChange={(e) => setOcSetup({ ...ocSetup, url: e.target.value, error: undefined })}
                  placeholder="http://10.201.1.19:80/artifactory/installer/opencode/OpenCode.zip"
                />
              </label>
              {ocSetup.error && <Alert type="warning" showIcon message={ocSetup.error} />}
              <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 11.5, lineHeight: 1.6 }}>
                已经装了执行引擎桌面版？去「设置 → 执行引擎」点自动扫描，或直接填它的安装目录。
                内网下载不通时，让管理员把离线包放到上面的地址。
              </Typography.Paragraph>
            </Flex>
          </Modal>
        </AntdThemeProvider>
      )}
      {workflowCoach && (
        <WorkflowCoach
          agents={workflowCoach.agents}
          memberIds={workflowCoach.agents.map((a) => a.id)}
          onClose={() => setWorkflowCoach(null)}
          onReady={(r) => {
            const cid = workflowCoach.conversationId;
            setWorkflowCoach(null);
            setWorkflowEditor({ conversationId: cid, graph: r.graph });
          }}
        />
      )}
      {workflowEditor && (
        <div className="overlay wf-editor-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setWorkflowEditor(null); }}>
          <WorkflowEditor
            graph={workflowEditor.graph}
            agents={agents.filter((a) => conversations.find((c) => c.id === workflowEditor.conversationId)?.members.some((m) => m.memberId === a.id))}
            onClose={() => setWorkflowEditor(null)}
            onSave={(g) => void saveWorkflowGraph(workflowEditor.conversationId, g)}
          />
        </div>
      )}
      {workflowApproval && (
        <WorkflowApprovalDialog
          title={workflowApproval.title}
          nodeLabel={workflowApproval.nodeLabel}
          onDecide={(decision) => {
            const { runId, nodeId } = workflowApproval;
            setWorkflowApproval(null);
            approveWorkflow(runId, nodeId, decision).catch((e) => showToast(String(e)));
          }}
        />
      )}
      {tourOpen && (
        <OnboardingTour
          onNavigate={handleTourNavigate}
          onClose={() => setTourOpen(false)}
        />
      )}
      {toast && <div className="toast">{toast}</div>}
      {draggingMember && (
        <div className="drop-hint show">
          {draggingMember.name ? `把「${draggingMember.name}」` : '把成员'}拖到左侧群聊或群聊详情页，松开即可加入
        </div>
      )}
    </div>
  );
}
