import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Input,
  List,
  Modal,
  Segmented,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import type { TableColumnsType } from 'antd';
import {
  ArrowLeftOutlined,
  AppstoreOutlined,
  CloseOutlined,
  DeleteOutlined,
  EditOutlined,
  PlusOutlined,
  ReloadOutlined,
  SearchOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import type { Agent, Conversation, Task, TaskStatus } from '@sbot/shared';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading } from './LogoLoading';
import { TaskDialog } from './Panels';
import {
  commitTaskGit,
  createTask as createTaskApi,
  createTaskGitMr,
  createTaskWorktree,
  deleteTask as deleteTaskApi,
  fetchCenterMyTasks,
  fetchCenterTaskDetail,
  fetchTaskGitDiff,
  fetchTaskGitStatus,
  fetchTasks,
  pickFolder,
  pushTaskGit,
  registerCenterTask,
  removeTaskWorktree,
  rewindTaskCode,
  suggestTaskCommitMessage,
  updateTask as updateTaskApi,
  type CenterProjectTask,
  type GitFileDiff,
  type GitStatus,
} from './api';

interface Props {
  agents: Agent[];
  conversations: Conversation[];
  onToast: (msg: string) => void;
  onOpenConversation: (convId: string) => void;
  onDispatchTask: (task: Task) => void;
  creatorName?: string;
}

const STATUS_META: Record<TaskStatus, { label: string; cls: string; color: string }> = {
  todo: { label: '待处理', cls: 'todo', color: 'blue' },
  doing: { label: '进行中', cls: 'doing', color: 'purple' },
  awaiting: { label: '待确认', cls: 'awaiting', color: 'warning' },
  done: { label: '已完成', cls: 'done', color: 'success' },
  canceled: { label: '已取消', cls: 'canceled', color: 'default' },
};

const STATUS_ORDER: TaskStatus[] = ['todo', 'doing', 'awaiting', 'done', 'canceled'];

const PRIORITY_META: Record<Task['priority'], { label: string; cls: string; rank: number; color: string }> = {
  high: { label: '高', cls: 'high', rank: 3, color: 'error' },
  mid: { label: '中', cls: 'mid', rank: 2, color: 'warning' },
  low: { label: '低', cls: 'low', rank: 1, color: 'blue' },
};

const SOURCE_LABEL: Record<NonNullable<Task['source']>, string> = {
  manual: '手动创建',
  suggestion: '对话建议',
  gitlab: 'GitLab',
  center: '技术组件中心',
  import: '导入',
};

const CENTER_STATUS_LABEL: Record<string, string> = {
  UN_HANDLE: '未处理',
  HANDLER: '处理中',
  TEST: '测试中',
  FINISHED: '已完成',
};

const CENTER_LEVEL_LABEL: Record<string, string> = {
  LEVEL_URGENT: '紧急',
  IMPORTANT: '高',
  NORMAL: '中',
  LOWER: '低',
};

const CENTER_STATUS_COLOR: Record<string, string> = {
  UN_HANDLE: 'blue',
  HANDLER: 'purple',
  TEST: 'warning',
  FINISHED: 'success',
};

const CENTER_LEVEL_COLOR: Record<string, string> = {
  LEVEL_URGENT: 'error',
  IMPORTANT: 'warning',
  NORMAL: 'blue',
  LOWER: 'default',
};

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtDate(ts?: number | null): string {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function fmtDateTime(ts?: number | null): string {
  if (!ts) return '-';
  const d = new Date(ts);
  return `${fmtDate(ts)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

type DueState = 'none' | 'overdue' | 'today' | 'soon' | 'normal';

function dueStateOf(task: Task): DueState {
  if (!task.dueDate) return 'none';
  if (task.status === 'done' || task.status === 'canceled') return 'normal';
  const now = Date.now();
  const todayStart = startOfDay(now);
  if (task.dueDate < now) return 'overdue';
  if (task.dueDate < todayStart + 86400000) return 'today';
  if (task.dueDate <= now + 7 * 86400000) return 'soon';
  return 'normal';
}

function dueText(task: Task): string {
  if (!task.dueDate) return '无截止';
  const state = dueStateOf(task);
  if (state === 'overdue') {
    const days = Math.max(1, Math.ceil((Date.now() - task.dueDate) / 86400000));
    return `已逾期 ${days} 天`;
  }
  if (state === 'today') return '今天到期';
  if (state === 'soon') {
    const days = Math.max(1, Math.ceil((task.dueDate - Date.now()) / 86400000));
    return `${fmtDate(task.dueDate)}（剩 ${days} 天）`;
  }
  return fmtDate(task.dueDate);
}

export function TaskManagementPage(props: Props) {
  return (
    <AntdThemeProvider>
      <TaskManagementPageContent {...props} />
    </AntdThemeProvider>
  );
}

function TaskManagementPageContent({ agents, conversations, onToast, onOpenConversation, onDispatchTask, creatorName }: Props) {
  const [modal, modalContextHolder] = Modal.useModal();
  const [tab, setTab] = useState<'local' | 'center'>('local');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState<{ task: Task | null } | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | TaskStatus>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | 'high' | 'mid' | 'low'>('all');
  const [assigneeFilter, setAssigneeFilter] = useState<'all' | 'unassigned' | string>('all');
  const [dueFilter, setDueFilter] = useState<'all' | 'overdue' | 'today' | 'week' | 'none'>('all');
  const [sourceFilter, setSourceFilter] = useState<'all' | NonNullable<Task['source']>>('all');
  const [sortBy, setSortBy] = useState<'created' | 'due' | 'priority' | 'completed'>('created');
  const [layout, setLayout] = useState<'list' | 'board'>('list');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const dragIdRef = useRef<string | null>(null);
  const [inboxMode, setInboxMode] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const [filtersOverflow, setFiltersOverflow] = useState(false);
  const filterRowRef = useRef<HTMLDivElement | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [gitStatusData, setGitStatusData] = useState<GitStatus | null>(null);
  const [gitStatusLoading, setGitStatusLoading] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [diffFile, setDiffFile] = useState<{ file: string; data: GitFileDiff } | null>(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [mrProjectId, setMrProjectId] = useState('');
  const [mrTargetBranch, setMrTargetBranch] = useState('main');
  const [subtaskTitle, setSubtaskTitle] = useState('');
  const [subtaskAssignee, setSubtaskAssignee] = useState('');
  const [newCheck, setNewCheck] = useState('');

  const [centerTasks, setCenterTasks] = useState<CenterProjectTask[]>([]);
  const [centerLoading, setCenterLoading] = useState(false);
  const [centerError, setCenterError] = useState('');
  const [centerSearch, setCenterSearch] = useState('');
  const [centerStatus, setCenterStatus] = useState<string>('all');
  const [centerLoaded, setCenterLoaded] = useState(false);
  const [centerDetail, setCenterDetail] = useState<CenterProjectTask | null>(null);
  const [centerDetailLoading, setCenterDetailLoading] = useState(false);
  const [centerDetailError, setCenterDetailError] = useState('');

  const loadLocal = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const list = await fetchTasks();
      setTasks(list);
      setSelected((prev) => {
        const ids = new Set(list.map((t) => t.id));
        const next = new Set<string>();
        for (const id of prev) if (ids.has(id)) next.add(id);
        return next;
      });
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadLocal();
    const onFocus = () => { void loadLocal(true); };
    window.addEventListener('focus', onFocus);
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void loadLocal(true);
    }, 20000);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [loadLocal]);

  const centerTime = (v?: number | null): string => {
    if (v === undefined || v === null || !Number.isFinite(Number(v)) || !v) return '-';
    const n = Number(v);
    return fmtDateTime(n < 1e12 ? n * 1000 : n);
  };

  const openCenterTask = async (t: CenterProjectTask) => {
    setCenterDetail(t);
    setCenterDetailError('');
    setCenterDetailLoading(true);
    try {
      const full = await fetchCenterTaskDetail(t.id);
      setCenterDetail(full);
    } catch (e) {
      setCenterDetailError(String((e as Error)?.message ?? e));
    } finally {
      setCenterDetailLoading(false);
    }
  };

  const loadCenter = useCallback(async () => {
    setCenterLoading(true);
    setCenterError('');
    try {
      const list = await fetchCenterMyTasks();
      setCenterTasks(list);
      setCenterLoaded(true);
    } catch (e) {
      setCenterError(String((e as Error)?.message ?? e));
      setCenterTasks([]);
    } finally {
      setCenterLoading(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'center' && !centerLoaded) void loadCenter();
  }, [tab, centerLoaded, loadCenter]);

  // 任务搜索条件默认单行显示，放不下时提供「展开筛选/收起筛选」
  useEffect(() => {
    if (tab !== 'local') return;
    const el = filterRowRef.current;
    if (!el) return;
    const measure = () => {
      if (filtersExpanded) return;
      setFiltersOverflow(el.scrollWidth > el.clientWidth + 2);
    };
    measure();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
    }
    window.addEventListener('resize', measure);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [tab, filtersExpanded, inboxMode, showArchived, layout, agents.length]);

  const agentName = useCallback((id?: string | null) => {
    if (!id) return '';
    return agents.find((a) => a.id === id)?.name ?? '未知智能体';
  }, [agents]);

  const convTitle = useCallback((id?: string | null) => {
    if (!id) return '';
    const c = conversations.find((x) => x.id === id);
    if (!c) return '未知会话';
    return c.title || (c.type === 'dm' ? '私聊' : '群聊');
  }, [conversations]);

  const stats = useMemo(() => {
    const active = tasks.filter((t) => !t.archivedAt);
    const count = (s: TaskStatus) => active.filter((t) => t.status === s).length;
    const overdue = active.filter((t) => dueStateOf(t) === 'overdue').length;
    return {
      all: active.length,
      todo: count('todo'),
      doing: count('doing'),
      awaiting: count('awaiting'),
      done: count('done'),
      canceled: count('canceled'),
      overdue,
      archived: tasks.filter((t) => !!t.archivedAt).length,
    };
  }, [tasks]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const now = Date.now();
    const todayStart = startOfDay(now);
    const weekEnd = now + 7 * 86400000;
    const list = tasks.filter((t) => {
      if (showArchived ? !t.archivedAt : !!t.archivedAt) return false;
      if (inboxMode && !showArchived) {
        if (t.status === 'done' || t.status === 'canceled') return false;
        if (t.snoozedUntil && t.snoozedUntil > now) return false;
      }
      if (statusFilter !== 'all' && t.status !== statusFilter) return false;
      if (priorityFilter !== 'all' && t.priority !== priorityFilter) return false;
      if (assigneeFilter === 'unassigned' && t.assigneeId) return false;
      if (assigneeFilter !== 'all' && assigneeFilter !== 'unassigned' && t.assigneeId !== assigneeFilter) return false;
      if (sourceFilter !== 'all' && (t.source ?? 'manual') !== sourceFilter) return false;
      if (dueFilter !== 'all') {
        if (dueFilter === 'none' && t.dueDate) return false;
        if (dueFilter === 'overdue' && dueStateOf(t) !== 'overdue') return false;
        if (dueFilter === 'today' && !(t.dueDate && t.dueDate >= todayStart && t.dueDate < todayStart + 86400000)) return false;
        if (dueFilter === 'week' && !(t.dueDate && t.dueDate >= now && t.dueDate <= weekEnd)) return false;
      }
      if (q) {
        const hay = `${t.title} ${t.description} ${t.creatorName} ${t.projectTitle ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (!!b.pinned !== !!a.pinned) return b.pinned ? 1 : -1;
      if (inboxMode && !showArchived) {
        const attn = (t: Task) => (dueStateOf(t) === 'overdue' ? 0 : t.status === 'awaiting' ? 1 : 2);
        const d = attn(a) - attn(b);
        if (d !== 0) return d;
      }
      if (sortBy === 'due') {
        const ad = a.dueDate ?? Number.MAX_SAFE_INTEGER;
        const bd = b.dueDate ?? Number.MAX_SAFE_INTEGER;
        if (ad !== bd) return ad - bd;
        return b.createdAt - a.createdAt;
      }
      if (sortBy === 'priority') {
        const diff = PRIORITY_META[b.priority].rank - PRIORITY_META[a.priority].rank;
        if (diff !== 0) return diff;
        return b.createdAt - a.createdAt;
      }
      if (sortBy === 'completed') {
        return (b.completedAt ?? 0) - (a.completedAt ?? 0) || b.createdAt - a.createdAt;
      }
      return b.createdAt - a.createdAt;
    });
  }, [tasks, search, statusFilter, priorityFilter, assigneeFilter, sourceFilter, dueFilter, sortBy, inboxMode, showArchived]);

  const detail = useMemo(
    () => (detailId ? tasks.find((t) => t.id === detailId) ?? null : null),
    [detailId, tasks],
  );
  // Drawer 关闭动画期间保留上一次的任务内容，避免抽屉内容闪烁为空
  const lastDetailRef = useRef<Task | null>(null);
  if (detail) lastDetailRef.current = detail;
  const detailView = detail ?? lastDetailRef.current;

  useEffect(() => {
    let cancelled = false;
    setDiffFile(null);
    setCommitMsg('');
    if (!detail || detailId !== detail.id) {
      setGitStatusData(null);
      setSelectedFiles(new Set());
      return;
    }
    setMrTargetBranch(detail.baseBranch || 'main');
    setGitStatusLoading(true);
    void fetchTaskGitStatus(detail.id)
      .then((st) => {
        if (cancelled) return;
        setGitStatusData(st);
        setSelectedFiles(new Set(st.files.map((f) => f.path)));
      })
      .catch(() => { if (!cancelled) setGitStatusData(null); })
      .finally(() => { if (!cancelled) setGitStatusLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail?.id, detail?.worktreePath, detail?.repoDir, detail?.conversationId]);

  const patchTask = useCallback(async (id: string, patch: Parameters<typeof updateTaskApi>[1]) => {
    const updated = await updateTaskApi(id, patch);
    setTasks((prev) => prev.map((t) => (t.id === id ? updated : t)));
    return updated;
  }, []);

  const toggleDone = useCallback(async (task: Task) => {
    try {
      await patchTask(task.id, { status: task.status === 'done' ? 'todo' : 'done' });
      onToast(task.status === 'done' ? '任务已重新打开' : '任务已完成');
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  }, [patchTask, onToast]);

  const removeTask = useCallback((task: Task) => {
    modal.confirm({
      title: '删除任务',
      content: `确认删除任务「${task.title}」？删除后无法恢复。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await deleteTaskApi(task.id);
          setTasks((prev) => prev.filter((t) => t.id !== task.id));
          setDetailId((cur) => (cur === task.id ? null : cur));
          setSelected((prev) => {
            const next = new Set(prev);
            next.delete(task.id);
            return next;
          });
          onToast('任务已删除');
        } catch (e) {
          onToast(String((e as Error)?.message ?? e));
          throw e;
        }
      },
    });
  }, [modal, onToast]);

  const dispatch = useCallback(async (task: Task) => {
    if (!task.assigneeId) {
      onToast('请先编辑任务并指派一个智能体');
      return;
    }
    try {
      if (task.status === 'todo' || task.status === 'awaiting') {
        await patchTask(task.id, { status: 'doing' });
      }
      onDispatchTask({ ...task, status: task.status === 'done' ? task.status : 'doing' });
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  }, [onToast, onOpenConversation, onDispatchTask, patchTask]);

  const saveTask = useCallback(async (input: {
    title: string;
    description: string;
    conversationId: string | null;
    priority: 'high' | 'mid' | 'low';
    assigneeId: string | null;
    dueDate?: number | null;
    projectId?: string | null;
    projectTitle?: string;
    registerCenter?: boolean;
  }) => {
    const editing = dialog?.task ?? null;
    try {
      let saved: Task;
      if (editing) {
        saved = await updateTaskApi(editing.id, {
          title: input.title,
          description: input.description,
          conversationId: input.conversationId,
          priority: input.priority,
          assigneeId: input.assigneeId,
          dueDate: input.dueDate ?? null,
        });
      } else {
        saved = await createTaskApi({
          title: input.title,
          description: input.description,
          conversationId: input.conversationId,
          creatorName: creatorName || '未知',
          priority: input.priority,
          assigneeId: input.assigneeId,
          dueDate: input.dueDate ?? null,
          source: 'manual',
        });
      }
      let note = '';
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
          note = `，已登记技术组件中心项目「${r.projectTitle}」`;
        } catch (e) {
          note = `；登记技术组件中心失败：${String((e as Error)?.message ?? e)}`;
        }
      }
      setDialog(null);
      await loadLocal(true);
      onToast(`${editing ? '任务已更新' : '任务已创建'}${note}`);
      if (!editing && input.assigneeId) {
        onDispatchTask({ ...saved, assigneeId: input.assigneeId });
      }
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  }, [dialog, creatorName, loadLocal, onToast, onDispatchTask]);

  const batchStatus = useCallback(async (status: TaskStatus) => {
    if (!selected.size) return;
    setBusy(true);
    try {
      const ids = [...selected];
      await Promise.all(ids.map((id) => updateTaskApi(id, { status })));
      await loadLocal(true);
      onToast(`已将 ${ids.length} 个任务设为「${STATUS_META[status].label}」`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [selected, loadLocal, onToast]);

  const batchPriority = useCallback(async (priority: 'high' | 'mid' | 'low') => {
    if (!selected.size) return;
    setBusy(true);
    try {
      const ids = [...selected];
      await Promise.all(ids.map((id) => updateTaskApi(id, { priority })));
      await loadLocal(true);
      onToast(`已将 ${ids.length} 个任务优先级设为「${PRIORITY_META[priority].label}」`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [selected, loadLocal, onToast]);

  const batchDelete = useCallback(() => {
    if (!selected.size) return;
    const ids = [...selected];
    modal.confirm({
      title: '批量删除任务',
      content: `确认删除选中的 ${ids.length} 个任务？删除后无法恢复。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setBusy(true);
        try {
          await Promise.all(ids.map((id) => deleteTaskApi(id)));
          setSelected(new Set());
          await loadLocal(true);
          onToast(`已删除 ${ids.length} 个任务`);
        } catch (e) {
          onToast(String((e as Error)?.message ?? e));
          throw e;
        } finally {
          setBusy(false);
        }
      },
    });
  }, [selected, modal, loadLocal, onToast]);

  const batchSnooze = useCallback(async (hours: number) => {
    if (!selected.size) return;
    setBusy(true);
    try {
      const until = Date.now() + hours * 3600000;
      const ids = [...selected];
      await Promise.all(ids.map((id) => updateTaskApi(id, { snoozedUntil: until })));
      await loadLocal(true);
      onToast(`已将 ${ids.length} 个任务稍后提醒（${fmtDateTime(until)}）`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [selected, loadLocal, onToast]);

  const batchArchive = useCallback(async (archive: boolean) => {
    if (!selected.size) return;
    setBusy(true);
    try {
      const ids = [...selected];
      await Promise.all(ids.map((id) => updateTaskApi(id, { archivedAt: archive ? Date.now() : null })));
      await loadLocal(true);
      setSelected(new Set());
      onToast(archive ? `已归档 ${ids.length} 个任务` : `已恢复 ${ids.length} 个任务`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [selected, loadLocal, onToast]);

  const toggleSelected = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const moveTaskToStatus = useCallback(async (id: string, status: TaskStatus) => {
    const task = tasks.find((t) => t.id === id);
    if (!task || task.status === status) return;
    try {
      await patchTask(id, { status });
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  }, [tasks, patchTask, onToast]);

  const refreshTaskGit = useCallback(async (taskId: string) => {
    setGitStatusLoading(true);
    try {
      const st = await fetchTaskGitStatus(taskId);
      setGitStatusData(st);
      setSelectedFiles(new Set(st.files.map((f) => f.path)));
    } catch {
      setGitStatusData(null);
    } finally {
      setGitStatusLoading(false);
    }
  }, []);

  const openTaskDiff = async (taskId: string, file: string) => {
    try {
      const data = await fetchTaskGitDiff(taskId, file);
      setDiffFile({ file, data });
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  };

  const createWorktreeFor = async (task: Task) => {
    let repoDir = task.repoDir || (task.conversationId ? (conversations.find((c) => c.id === task.conversationId)?.workspaceDir ?? '') : '');
    if (!repoDir) {
      try {
        repoDir = await pickFolder();
      } catch (e) {
        onToast(String((e as Error)?.message ?? e));
        return;
      }
    }
    if (!repoDir) return;
    setGitBusy(true);
    try {
      const updated = await createTaskWorktree(task.id, { repoDir });
      setTasks((prev) => prev.map((t) => (t.id === task.id ? updated : t)));
      await refreshTaskGit(task.id);
      onToast(`已创建独立工作区：${updated.branchName || 'sbot 分支'}`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setGitBusy(false);
    }
  };

  const removeWorktreeFor = (task: Task) => {
    const applyRemoved = () => {
      setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, workspaceMode: 'shared', worktreePath: '', branchName: '', baseBranch: '', baseCommit: '' } : t)));
      onToast('已移除独立工作区');
    };
    modal.confirm({
      title: '移除独立工作区',
      content: `确认移除任务「${task.title}」的独立工作区？分支会保留。`,
      okText: '移除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        try {
          await removeTaskWorktree(task.id, false);
          applyRemoved();
        } catch (e) {
          const err = e as Error & { code?: string };
          if (err.code === 'dirty') {
            modal.confirm({
              title: '强制移除独立工作区',
              content: '独立工作区还有未提交改动，仍要强制移除吗？',
              okText: '强制移除',
              okButtonProps: { danger: true },
              cancelText: '取消',
              onOk: async () => {
                try {
                  await removeTaskWorktree(task.id, true);
                  applyRemoved();
                } catch (e2) {
                  onToast(String((e2 as Error)?.message ?? e2));
                  throw e2;
                }
              },
            });
            return;
          }
          onToast(String(err?.message ?? err));
          throw e;
        }
      },
    });
  };

  const rewindCodeFor = (task: Task) => {
    modal.confirm({
      title: '代码回退到基准提交',
      content: `确认把任务「${task.title}」的独立工作区代码回退到创建时的基准提交？已跟踪文件会丢失后续改动（未跟踪文件保留），操作不可撤销。`,
      okText: '回退代码',
      okButtonProps: { danger: true },
      cancelText: '取消',
      onOk: async () => {
        setGitBusy(true);
        try {
          await rewindTaskCode(task.id);
          await refreshTaskGit(task.id);
          onToast('代码已回退到基准提交');
        } catch (e) {
          onToast(String((e as Error)?.message ?? e));
          throw e;
        } finally {
          setGitBusy(false);
        }
      },
    });
  };

  const addChecklistItem = async (task: Task) => {
    const text = newCheck.trim();
    if (!text) return;
    try {
      await patchTask(task.id, { checklist: [...(task.checklist ?? []), { id: `ci_${Date.now().toString(36)}`, text, done: false }] });
      setNewCheck('');
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  };

  const toggleChecklistItem = async (task: Task, itemId: string) => {
    try {
      await patchTask(task.id, { checklist: (task.checklist ?? []).map((x) => (x.id === itemId ? { ...x, done: !x.done } : x)) });
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  };

  const removeChecklistItem = async (task: Task, itemId: string) => {
    try {
      await patchTask(task.id, { checklist: (task.checklist ?? []).filter((x) => x.id !== itemId) });
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  };

  const createSubtaskFor = async (task: Task) => {
    const title = subtaskTitle.trim();
    if (!title) return;
    try {
      const created = await createTaskApi({
        title,
        description: `由任务「${task.title}」委派的子任务（已人工确认创建）`,
        creatorName: creatorName || '未知',
        priority: task.priority,
        assigneeId: subtaskAssignee || null,
        conversationId: task.conversationId,
        parentTaskId: task.id,
        source: 'manual',
      });
      setTasks((prev) => [created, ...prev]);
      setSubtaskTitle('');
      onToast(`已创建子任务「${created.title}」${created.assigneeId ? '，点击派发执行' : ''}`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  };

  const filteredCenter = useMemo(() => {
    const q = centerSearch.trim().toLowerCase();
    return centerTasks.filter((t) => {
      if (centerStatus !== 'all' && t.status !== centerStatus) return false;
      if (!q) return true;
      return `${t.taskName} ${t.describe} ${t.projectTitle}`.toLowerCase().includes(q);
    });
  }, [centerTasks, centerSearch, centerStatus]);

  const centerStatuses = useMemo(() => {
    const set = new Set<string>();
    for (const t of centerTasks) if (t.status) set.add(t.status);
    return [...set];
  }, [centerTasks]);

  const prioTag = (p: Task['priority']) => (
    <Tag color={PRIORITY_META[p].color} className="taskm-prio-tag">{PRIORITY_META[p].label}</Tag>
  );

  const statusTag = (s: TaskStatus) => (
    <Tag color={STATUS_META[s].color} className="taskm-st-tag">{STATUS_META[s].label}</Tag>
  );

  const renderCard = (t: Task, board = false) => {
    const due = dueStateOf(t);
    const overdue = due === 'overdue';
    return (
      <Card
        key={t.id}
        size="small"
        className={`taskm-card ${t.status === 'done' || t.status === 'canceled' ? 'is-closed' : ''} ${overdue ? 'is-overdue' : ''}`}
        draggable={board}
        onDragStart={(e) => {
          dragIdRef.current = t.id;
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', t.id);
        }}
        onDragEnd={() => { dragIdRef.current = null; }}
        onClick={() => setDetailId(t.id)}
      >
        <div className="taskm-card-top">
          <span onClick={(e) => e.stopPropagation()}>
            <Checkbox
              checked={selected.has(t.id)}
              onChange={() => toggleSelected(t.id)}
              title="选择任务"
            />
          </span>
          {prioTag(t.priority)}
          {statusTag(t.status)}
          {t.pinned && <Tag className="taskm-tag taskm-pin-tag">置顶</Tag>}
        </div>
        <Typography.Text strong className="taskm-card-title">{t.title}</Typography.Text>
        {t.description && (
          <Typography.Paragraph type="secondary" className="taskm-card-desc" ellipsis={{ rows: 3 }}>
            {t.description}
          </Typography.Paragraph>
        )}
        <div className="taskm-card-meta">
          <span className={`taskm-due ${overdue ? 'overdue' : due === 'today' || due === 'soon' ? 'warn' : ''}`} title={t.dueDate ? fmtDateTime(t.dueDate) : '未设置截止时间'}>
            截止：{dueText(t)}
          </span>
          {t.assigneeId && <span>指派：{agentName(t.assigneeId)}</span>}
          {t.projectTitle && <Tag color="blue" className="taskm-proj-tag" title={t.projectTitle}>{t.projectTitle}{t.centerTaskId ? ' · 已登记中心' : ''}</Tag>}
          {t.source && t.source !== 'manual' && <Tag color="purple" className="taskm-src-tag">{SOURCE_LABEL[t.source]}</Tag>}
          {t.worktreePath && <Tag className="taskm-tag wt">独立工作区</Tag>}
          {t.snoozedUntil && t.snoozedUntil > Date.now() && <Tag className="taskm-tag">稍后至 {fmtDateTime(t.snoozedUntil)}</Tag>}
          {(t.checklist?.length ?? 0) > 0 && <Tag className="taskm-tag">清单 {t.checklist!.filter((c) => c.done).length}/{t.checklist!.length}</Tag>}
          <span>创建：{fmtDateTime(t.createdAt)}</span>
        </div>
        <Space size={2} wrap className="taskm-card-actions" onClick={(e) => e.stopPropagation()}>
          <Button type="text" size="small" onClick={() => { void toggleDone(t); }}>
            {t.status === 'done' ? '重新打开' : '完成'}
          </Button>
          <Button type="text" size="small" onClick={() => setDialog({ task: t })}>编辑</Button>
          <Button type="text" size="small" danger onClick={() => removeTask(t)}>删除</Button>
        </Space>
      </Card>
    );
  };

  const boardColumns: Array<{ status: TaskStatus; label: string }> = [
    { status: 'todo', label: '待处理' },
    { status: 'doing', label: '进行中' },
    { status: 'awaiting', label: '待确认' },
    { status: 'done', label: '已完成' },
    { status: 'canceled', label: '已取消' },
  ];

  const columns: TableColumnsType<Task> = [
    {
      title: '任务',
      key: 'title',
      width: 280,
      render: (_, t) => {
        const hasTags = !!(t.snoozedUntil && t.snoozedUntil > Date.now())
          || !!t.worktreePath
          || !!t.parentTaskId
          || !!t.archivedAt
          || (t.checklist?.length ?? 0) > 0;
        return (
          <div className="taskm-cell-main">
            <div className="taskm-row-title" title={t.title}>
              {t.pinned && <Tag className="taskm-tag taskm-pin-tag">置顶</Tag>}
              <span className="taskm-row-title-text">{t.title}</span>
            </div>
            {t.description && (
              <Typography.Text type="secondary" className="taskm-row-desc" ellipsis={{ tooltip: t.description }}>
                {t.description}
              </Typography.Text>
            )}
            {hasTags && (
              <div className="taskm-row-tags">
                {t.snoozedUntil && t.snoozedUntil > Date.now() && <Tag className="taskm-tag">稍后至 {fmtDateTime(t.snoozedUntil)}</Tag>}
                {t.worktreePath && <Tag className="taskm-tag wt" title={t.worktreePath}>独立工作区{t.branchName ? ` · ${t.branchName}` : ''}</Tag>}
                {t.parentTaskId && <Tag className="taskm-tag">子任务</Tag>}
                {t.archivedAt && <Tag className="taskm-tag">已归档</Tag>}
                {(t.checklist?.length ?? 0) > 0 && (
                  <Tag className="taskm-tag">清单 {t.checklist!.filter((c) => c.done).length}/{t.checklist!.length}</Tag>
                )}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: '状态',
      key: 'status',
      width: 88,
      render: (_, t) => statusTag(t.status),
    },
    {
      title: '优先级',
      key: 'priority',
      width: 78,
      render: (_, t) => prioTag(t.priority),
    },
    {
      title: '指派智能体',
      key: 'assignee',
      width: 112,
      render: (_, t) => (
        <span className="taskm-ellipsis" title={t.assigneeId ? agentName(t.assigneeId) : ''}>
          {t.assigneeId ? agentName(t.assigneeId) : '-'}
        </span>
      ),
    },
    {
      title: '截止时间',
      key: 'dueDate',
      width: 120,
      render: (_, t) => {
        const due = dueStateOf(t);
        const overdue = due === 'overdue';
        return (
          <span className={`taskm-due ${overdue ? 'overdue' : due === 'today' || due === 'soon' ? 'warn' : ''}`} title={t.dueDate ? fmtDateTime(t.dueDate) : ''}>
            {dueText(t)}
          </span>
        );
      },
    },
    {
      title: '项目 / 来源',
      key: 'project',
      width: 140,
      render: (_, t) => {
        const showProj = !!t.projectTitle;
        const showSrc = !!t.source && t.source !== 'manual';
        if (!showProj && !showSrc) return <span>-</span>;
        return (
          <Flex vertical gap={3} align="flex-start" className="taskm-row-proj">
            {showProj && (
              <Tag color="blue" className="taskm-proj-tag" title={t.projectTitle}>
                {t.projectTitle}{t.centerTaskId ? ' · 中心' : ''}
              </Tag>
            )}
            {showSrc && <Tag color="purple" className="taskm-src-tag">{SOURCE_LABEL[t.source!]}</Tag>}
          </Flex>
        );
      },
    },
    {
      title: '创建时间',
      key: 'createdAt',
      width: 138,
      render: (_, t) => <span className="taskm-ellipsis">{fmtDateTime(t.createdAt)}</span>,
    },
    {
      title: '操作',
      key: 'actions',
      width: 160,
      render: (_, t) => (
        <Space size={0} className="taskm-actions" onClick={(e) => e.stopPropagation()}>
          <Button type="text" size="small" onClick={() => { void toggleDone(t); }}>
            {t.status === 'done' ? '重开' : '完成'}
          </Button>
          <Button type="text" size="small" onClick={() => setDialog({ task: t })}>编辑</Button>
          <Button type="text" size="small" danger onClick={() => removeTask(t)}>删除</Button>
        </Space>
      ),
    },
  ];

  const centerDetailItems = centerDetail ? [
    { key: 'project', label: '所属项目', children: centerDetail.projectTitle || '-' },
    { key: 'status', label: '状态', children: CENTER_STATUS_LABEL[centerDetail.status] ?? (centerDetail.status || '-') },
    { key: 'level', label: '级别', children: CENTER_LEVEL_LABEL[centerDetail.level] ?? (centerDetail.level || '-') },
    { key: 'duty', label: '负责人', children: centerDetail.dutyUserId || '-' },
    { key: 'creator', label: '创建人', children: centerDetail.userId || '-' },
    { key: 'completer', label: '完成人', children: centerDetail.completeUser || '-' },
    { key: 'tester', label: '测试人', children: centerDetail.testUser || '-' },
    { key: 'start', label: '开始时间', children: centerTime(centerDetail.startTime) },
    {
      key: 'deadline',
      label: '截止时间',
      children: (
        <span className={centerDetail.deadLine && centerDetail.deadLine < Date.now() && centerDetail.status !== 'FINISHED' ? 'taskm-due overdue' : 'taskm-due'}>
          {centerTime(centerDetail.deadLine)}
        </span>
      ),
    },
    { key: 'created', label: '创建时间', children: centerTime(centerDetail.createTime) },
    { key: 'finished', label: '完成时间', children: centerTime(centerDetail.finishTime) },
    { key: 'id', label: '任务 ID', children: <span className="mono">{centerDetail.id}</span> },
    { key: 'businessId', label: '项目 ID', children: <span className="mono">{centerDetail.businessId || '-'}</span> },
  ] : [];

  const detailDescItems = detailView ? [
    {
      key: 'due',
      label: '截止时间',
      children: (
        <span className={dueStateOf(detailView) === 'overdue' ? 'taskm-due overdue' : 'taskm-due'}>
          {detailView.dueDate ? `${fmtDateTime(detailView.dueDate)} · ${dueText(detailView)}` : '未设置'}
        </span>
      ),
    },
    { key: 'assignee', label: '指派智能体', children: detailView.assigneeId ? agentName(detailView.assigneeId) : '未指派' },
    {
      key: 'conversation',
      label: '关联会话',
      children: detailView.conversationId ? (
        <Typography.Link onClick={() => { onOpenConversation(detailView.conversationId!); setDetailId(null); }}>
          {convTitle(detailView.conversationId)}
        </Typography.Link>
      ) : '未关联',
    },
    { key: 'project', label: '所属项目', children: detailView.projectTitle || '未登记技术组件中心' },
    ...(detailView.centerTaskId ? [{ key: 'center', label: '中心任务', children: `已登记 · 任务 #${detailView.centerTaskId}` }] : []),
    { key: 'creator', label: '创建人', children: detailView.creatorName || '-' },
    { key: 'created', label: '创建时间', children: fmtDateTime(detailView.createdAt) },
    { key: 'completed', label: '完成时间', children: detailView.completedAt ? fmtDateTime(detailView.completedAt) : '-' },
    ...(detailView.mrUrl ? [{
      key: 'mr',
      label: 'GitLab MR',
      children: (
        <Typography.Link href={detailView.mrUrl} target="_blank" rel="noreferrer">
          {detailView.mrTitle || detailView.mrUrl}
        </Typography.Link>
      ),
    }] : []),
    { key: 'id', label: '任务 ID', children: <span className="mono">{detailView.id}</span> },
  ] : [];

  const detailSubtasks = detailView ? tasks.filter((t) => t.parentTaskId === detailView.id) : [];
  const detailChecklist = detailView?.checklist ?? [];

  const statCards: Array<{ key: string; label: string; value: number; active: boolean; danger?: boolean; onClick: () => void }> = [
    { key: 'all', label: '全部', value: stats.all, active: statusFilter === 'all' && dueFilter === 'all', onClick: () => { setStatusFilter('all'); setDueFilter('all'); } },
    { key: 'todo', label: '待处理', value: stats.todo, active: statusFilter === 'todo', onClick: () => { setStatusFilter('todo'); setDueFilter('all'); } },
    { key: 'doing', label: '进行中', value: stats.doing, active: statusFilter === 'doing', onClick: () => { setStatusFilter('doing'); setDueFilter('all'); } },
    { key: 'awaiting', label: '待确认', value: stats.awaiting, active: statusFilter === 'awaiting', onClick: () => { setStatusFilter('awaiting'); setDueFilter('all'); } },
    { key: 'done', label: '已完成', value: stats.done, active: statusFilter === 'done', onClick: () => { setStatusFilter('done'); setDueFilter('all'); } },
    { key: 'overdue', label: '已逾期', value: stats.overdue, active: dueFilter === 'overdue', danger: true, onClick: () => { setDueFilter('overdue'); setStatusFilter('all'); } },
  ];

  return (
    <div className="page work-page taskm-page">
      {modalContextHolder}
      <Flex className="taskm-head" align="center" justify="space-between" gap={16} wrap>
        <div>
          <Typography.Title level={4}>任务管理</Typography.Title>
          <Typography.Paragraph type="secondary" className="taskm-head-desc">
            管理本地任务（待处理 / 进行中 / 待确认 / 已完成 / 已取消），支持截止时间、优先级、指派智能体、关联会话、登记技术组件中心，并可切换到技术组件中心查看分配给我的项目任务。
          </Typography.Paragraph>
        </div>
        <Space className="taskm-head-actions" wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setDialog({ task: null })}>新建任务</Button>
          <Button
            icon={<ReloadOutlined />}
            loading={tab === 'local' ? loading : centerLoading}
            onClick={() => { if (tab === 'local') void loadLocal(); else void loadCenter(); }}
          >
            刷新
          </Button>
        </Space>
      </Flex>

      <Tabs
        className="taskm-tabs"
        activeKey={tab}
        onChange={(k) => setTab(k as 'local' | 'center')}
        items={[
          {
            key: 'local',
            label: (
              <Space size={6}>
                <span>本地任务</span>
                <Tag className="taskm-tab-count" color={tab === 'local' ? 'processing' : 'default'}>{tasks.length}</Tag>
              </Space>
            ),
            children: (
              <>
                <div className="taskm-stats">
                  {statCards.map((s) => (
                    <Card
                      key={s.key}
                      size="small"
                      hoverable
                      role="button"
                      tabIndex={0}
                      className={`taskm-stat-card ${s.active ? 'on' : ''} ${s.danger ? 'danger' : ''}`}
                      onClick={s.onClick}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); s.onClick(); } }}
                    >
                      <Statistic title={s.label} value={s.value} />
                    </Card>
                  ))}
                </div>

                <Card size="small" className="taskm-toolbar">
                  <div className="taskm-filter-bar">
                    <div
                      ref={filterRowRef}
                      className={`work-tool-row taskm-filter-row ${filtersExpanded ? 'expanded' : 'collapsed'}`}
                    >
                      <Input
                        className="taskm-search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="搜索标题、描述、创建人、项目…"
                        prefix={<SearchOutlined />}
                        allowClear
                      />
                      <Select
                        className="taskm-select taskm-select-status"
                        value={statusFilter}
                        onChange={(v) => setStatusFilter(v)}
                        options={[
                          { value: 'all', label: '全部状态' },
                          ...STATUS_ORDER.map((s) => ({ value: s, label: STATUS_META[s].label })),
                        ]}
                      />
                      <Select
                        className="taskm-select taskm-select-priority"
                        value={priorityFilter}
                        onChange={(v) => setPriorityFilter(v)}
                        options={[
                          { value: 'all', label: '全部优先级' },
                          { value: 'high', label: '高优先级' },
                          { value: 'mid', label: '中优先级' },
                          { value: 'low', label: '低优先级' },
                        ]}
                      />
                      <Select
                        className="taskm-select taskm-select-assignee"
                        value={assigneeFilter}
                        onChange={(v) => setAssigneeFilter(v)}
                        options={[
                          { value: 'all', label: '全部指派' },
                          { value: 'unassigned', label: '未指派' },
                          ...agents.map((a) => ({ value: a.id, label: a.name })),
                        ]}
                      />
                      <Select
                        className="taskm-select taskm-select-due"
                        value={dueFilter}
                        onChange={(v) => setDueFilter(v)}
                        options={[
                          { value: 'all', label: '全部截止' },
                          { value: 'overdue', label: '已逾期' },
                          { value: 'today', label: '今天到期' },
                          { value: 'week', label: '7 天内到期' },
                          { value: 'none', label: '无截止时间' },
                        ]}
                      />
                      <Select
                        className="taskm-select taskm-select-source"
                        value={sourceFilter}
                        onChange={(v) => setSourceFilter(v)}
                        options={[
                          { value: 'all', label: '全部来源' },
                          ...Object.entries(SOURCE_LABEL).map(([k, v]) => ({ value: k, label: v })),
                        ]}
                      />
                      <Select
                        className="taskm-select taskm-select-sort"
                        value={sortBy}
                        onChange={(v) => setSortBy(v)}
                        options={[
                          { value: 'created', label: '按创建时间' },
                          { value: 'due', label: '按截止时间' },
                          { value: 'priority', label: '按优先级' },
                          { value: 'completed', label: '按完成时间' },
                        ]}
                      />
                      <Button
                        size="small"
                        type={inboxMode && !showArchived ? 'primary' : 'default'}
                        title="只显示需要处理的未归档任务，隐藏稍后提醒的任务"
                        onClick={() => { setInboxMode((v) => !v); setShowArchived(false); }}
                      >
                        收件箱
                      </Button>
                      <Button
                        size="small"
                        type={showArchived ? 'primary' : 'default'}
                        title="查看已归档任务"
                        onClick={() => { setShowArchived((v) => !v); setInboxMode(false); }}
                      >
                        已归档 {stats.archived || ''}
                      </Button>
                      <Segmented
                        size="small"
                        className="taskm-layout-seg"
                        value={layout}
                        onChange={(v) => setLayout(v as 'list' | 'board')}
                        options={[
                          { value: 'list', label: '列表', icon: <UnorderedListOutlined /> },
                          { value: 'board', label: '看板', icon: <AppstoreOutlined /> },
                        ]}
                      />
                    </div>
                    <div className="taskm-filter-toggle-wrap">
                      {(filtersOverflow || filtersExpanded) && (
                        <Button
                          size="small"
                          className="taskm-filter-toggle"
                          title={filtersExpanded ? '收起搜索条件' : '展开全部搜索条件'}
                          onClick={() => setFiltersExpanded((v) => !v)}
                        >
                          {filtersExpanded ? '收起筛选' : '展开筛选'}
                        </Button>
                      )}
                    </div>
                  </div>
                  {selected.size > 0 && (
                    <Flex className="work-tool-row taskm-batch" align="center" wrap gap={8}>
                      <Typography.Text className="taskm-batch-count">已选 {selected.size} 项</Typography.Text>
                      <Button size="small" disabled={busy} onClick={() => { void batchStatus('done'); }}>批量完成</Button>
                      <Button size="small" disabled={busy} onClick={() => { void batchStatus('todo'); }}>设为待处理</Button>
                      <Button size="small" disabled={busy} onClick={() => { void batchStatus('doing'); }}>设为进行中</Button>
                      <Button size="small" disabled={busy} onClick={() => { void batchPriority('high'); }}>高优先级</Button>
                      <Button size="small" disabled={busy} onClick={() => { void batchPriority('mid'); }}>中优先级</Button>
                      <Button size="small" disabled={busy} onClick={() => { void batchPriority('low'); }}>低优先级</Button>
                      <Button size="small" disabled={busy} onClick={() => { void batchSnooze(24); }}>稍后到明天</Button>
                      {showArchived
                        ? <Button size="small" disabled={busy} onClick={() => { void batchArchive(false); }}>批量恢复</Button>
                        : <Button size="small" disabled={busy} onClick={() => { void batchArchive(true); }}>批量归档</Button>}
                      <Button size="small" danger disabled={busy} onClick={() => batchDelete()}>批量删除</Button>
                      <Button size="small" type="text" onClick={() => setSelected(new Set())}>取消选择</Button>
                    </Flex>
                  )}
                </Card>

                {error && <Alert className="taskm-alert" type="error" showIcon title={error} />}

                {loading ? (
                  <LogoLoading className="work-empty taskm-state" text="正在加载任务…" />
                ) : filtered.length === 0 ? (
                  <div className="work-empty taskm-state">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={(
                        <div className="taskm-empty-copy">
                          <Typography.Text strong>{tasks.length === 0 ? '还没有任务' : '没有符合条件的任务'}</Typography.Text>
                          <Typography.Paragraph type="secondary">
                            {tasks.length === 0
                              ? '点击右上角「新建任务」创建第一个任务，或在对话结束后通过任务建议卡片生成任务。'
                              : '可以调整筛选条件或搜索关键字。'}
                          </Typography.Paragraph>
                        </div>
                      )}
                    >
                      {tasks.length === 0 && (
                        <Button type="primary" icon={<PlusOutlined />} onClick={() => setDialog({ task: null })}>新建任务</Button>
                      )}
                    </Empty>
                  </div>
                ) : layout === 'list' ? (
                  <div className="taskm-table-wrap">
                    <Table<Task>
                      className="taskm-table"
                      rowKey="id"
                      columns={columns}
                      dataSource={filtered}
                      pagination={false}
                      scroll={{ x: 1160, y: 'calc(100vh - 360px)' }}
                      rowSelection={{
                        columnWidth: 42,
                        selectedRowKeys: [...selected],
                        onChange: (keys) => setSelected(new Set(keys.map((k) => String(k)))),
                      }}
                      rowClassName={(t) => `taskm-table-row ${t.status === 'done' || t.status === 'canceled' ? 'is-closed' : ''} ${dueStateOf(t) === 'overdue' ? 'is-overdue' : ''}`}
                      onRow={(t) => ({ onClick: () => setDetailId(t.id) })}
                    />
                  </div>
                ) : (
                  <div className="taskm-board">
                    {boardColumns.map((col) => {
                      const list = filtered.filter((t) => t.status === col.status);
                      return (
                        <Card
                          key={col.status}
                          size="small"
                          className="taskm-col-card"
                          onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                          onDrop={(e) => {
                            e.preventDefault();
                            const id = dragIdRef.current || e.dataTransfer.getData('text/plain');
                            dragIdRef.current = null;
                            if (id) void moveTaskToStatus(id, col.status);
                          }}
                          title={(
                            <Flex align="center" gap={6} className="taskm-col-head">
                              <span className={`tdot ${STATUS_META[col.status].cls}`} />
                              <span>{col.label}</span>
                            </Flex>
                          )}
                          extra={<Tag className="taskm-col-count">{list.length}</Tag>}
                        >
                          {list.length === 0 ? (
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="拖拽任务到此列" className="taskm-col-empty" />
                          ) : (
                            <List
                              split={false}
                              dataSource={list}
                              renderItem={(t) => <List.Item key={t.id} className="taskm-col-item">{renderCard(t, true)}</List.Item>}
                            />
                          )}
                        </Card>
                      );
                    })}
                  </div>
                )}
              </>
            ),
          },
          {
            key: 'center',
            label: (
              <Space size={6}>
                <span>技术组件中心任务</span>
                <Tag className="taskm-tab-count" color={tab === 'center' ? 'processing' : 'default'}>{centerLoaded ? centerTasks.length : '…'}</Tag>
              </Space>
            ),
            children: centerDetail ? (
              <div className="taskm-center-detail">
                <Flex align="center" gap={8} wrap>
                  <Button size="small" icon={<ArrowLeftOutlined />} onClick={() => { setCenterDetail(null); setCenterDetailError(''); }}>返回任务列表</Button>
                  <Button size="small" icon={<ReloadOutlined />} loading={centerDetailLoading} onClick={() => void openCenterTask(centerDetail)}>刷新详情</Button>
                </Flex>
                <Card size="small" className="work-card taskm-center-detail-card">
                  <Flex align="center" wrap gap={8} className="work-card-head">
                    <Typography.Title level={5} className="taskm-center-detail-title">{centerDetail.taskName || '（无标题）'}</Typography.Title>
                    <Tag color={CENTER_STATUS_COLOR[centerDetail.status] ?? 'default'} className="taskm-st-tag">
                      {CENTER_STATUS_LABEL[centerDetail.status] ?? (centerDetail.status || '未知状态')}
                    </Tag>
                    <Tag color={CENTER_LEVEL_COLOR[centerDetail.level] ?? 'default'} className="taskm-prio-tag">
                      {CENTER_LEVEL_LABEL[centerDetail.level] ?? (centerDetail.level || '优先级未知')}
                    </Tag>
                    {centerDetail.projectTitle && <Tag color="blue" className="taskm-proj-tag">{centerDetail.projectTitle}</Tag>}
                  </Flex>
                  {centerDetailLoading && <LogoLoading inline size="xs" text="正在读取完整详情…" />}
                  {centerDetailError && (
                    <Alert
                      className="taskm-alert"
                      type="warning"
                      showIcon
                      title="读取完整详情失败，当前显示列表信息"
                      description={centerDetailError}
                    />
                  )}
                  <Descriptions
                    className="taskm-center-desc"
                    layout="vertical"
                    size="small"
                    column={{ xs: 1, sm: 2, md: 3, xl: 4 }}
                    items={centerDetailItems}
                  />
                </Card>
                <Card size="small" className="work-card taskm-center-detail-card">
                  <Typography.Title level={5} className="taskm-section-title taskm-center-desc-title">任务描述</Typography.Title>
                  <Typography.Paragraph className="taskm-center-detail-desc">
                    {centerDetail.describe?.trim() || '（没有填写描述）'}
                  </Typography.Paragraph>
                </Card>
              </div>
            ) : (
              <>
                <Card size="small" className="taskm-toolbar">
                  <Flex className="work-tool-row" align="center" wrap gap={8}>
                    <Input
                      className="taskm-search"
                      value={centerSearch}
                      onChange={(e) => setCenterSearch(e.target.value)}
                      placeholder="搜索中心任务标题、描述、项目…"
                      prefix={<SearchOutlined />}
                      allowClear
                    />
                    <Select
                      className="taskm-select taskm-select-status"
                      value={centerStatus}
                      onChange={(v) => setCenterStatus(v)}
                      options={[
                        { value: 'all', label: '全部状态' },
                        ...centerStatuses.map((s) => ({ value: s, label: CENTER_STATUS_LABEL[s] ?? s })),
                      ]}
                    />
                    {centerLoading && (
                      <LogoLoading inline size="xs" text="正在拉取技术组件中心任务…" />
                    )}
                    {centerLoaded && !centerError && (
                      <Typography.Text type="secondary">共 {centerTasks.length} 个分配给我的项目任务</Typography.Text>
                    )}
                  </Flex>
                </Card>
                {centerError ? (
                  <div className="work-empty taskm-state">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={(
                        <div className="taskm-empty-copy">
                          <Typography.Text strong>读取技术组件中心任务失败</Typography.Text>
                          <Typography.Paragraph type="secondary">{centerError}</Typography.Paragraph>
                          <Typography.Paragraph type="secondary">
                            需要先在设置里完成 Mattermost 单点登录，才能用你的中心身份读取分配给你的任务。
                          </Typography.Paragraph>
                        </div>
                      )}
                    >
                      <Button icon={<ReloadOutlined />} onClick={() => void loadCenter()}>重新检测</Button>
                    </Empty>
                  </div>
                ) : centerLoading && centerTasks.length === 0 ? (
                  <LogoLoading className="work-empty taskm-state" text="正在加载技术组件中心任务…" />
                ) : filteredCenter.length === 0 ? (
                  <div className="work-empty taskm-state">
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={(
                        <div className="taskm-empty-copy">
                          <Typography.Text strong>没有分配给你的项目任务</Typography.Text>
                          <Typography.Paragraph type="secondary">技术组件中心里 dutyUserId 为当前账号的任务会显示在这里。</Typography.Paragraph>
                        </div>
                      )}
                    />
                  </div>
                ) : (
                  <List
                    className="taskm-center-list"
                    split={false}
                    dataSource={filteredCenter}
                    renderItem={(t) => {
                      const overdue = t.deadLine != null && t.deadLine < Date.now() && t.status !== 'FINISHED';
                      return (
                        <List.Item key={t.id} className="taskm-center-list-item">
                          <Card
                            hoverable
                            role="button"
                            tabIndex={0}
                            aria-label="查看任务详情"
                            className={`work-card taskm-center-card clickable ${overdue ? 'is-overdue' : ''}`}
                            onClick={() => void openCenterTask(t)}
                            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openCenterTask(t); } }}
                          >
                            <div className="work-card-head">
                              <Typography.Text strong>{t.taskName || '（无标题）'}</Typography.Text>
                              <Tag color={CENTER_STATUS_COLOR[t.status] ?? 'default'} className="taskm-st-tag">
                                {CENTER_STATUS_LABEL[t.status] ?? (t.status || '未知状态')}
                              </Tag>
                              <Tag color={CENTER_LEVEL_COLOR[t.level] ?? 'default'} className="taskm-prio-tag">
                                {CENTER_LEVEL_LABEL[t.level] ?? (t.level || '优先级未知')}
                              </Tag>
                              {t.projectTitle && <Tag color="blue" className="taskm-proj-tag">{t.projectTitle}</Tag>}
                              <Typography.Text type="secondary" className="work-meta taskm-center-id">任务 #{t.id}</Typography.Text>
                              <Typography.Link className="taskm-center-open-hint">查看详情 →</Typography.Link>
                            </div>
                            {t.describe && (
                              <Typography.Paragraph type="secondary" className="taskm-center-desc">{t.describe}</Typography.Paragraph>
                            )}
                            <div className="work-meta taskm-center-meta">
                              <span className={overdue ? 'taskm-due overdue' : 'taskm-due'}>
                                截止：{centerTime(t.deadLine)}{overdue ? '（已逾期）' : ''}
                              </span>
                              <span>创建：{centerTime(t.createTime)}</span>
                              {t.finishTime ? <span>完成：{centerTime(t.finishTime)}</span> : null}
                            </div>
                          </Card>
                        </List.Item>
                      );
                    }}
                  />
                )}
              </>
            ),
          },
        ]}
      />

      <Drawer
        classNames={{ root: 'taskm-drawer-ant' }}
        open={!!detail}
        onClose={() => setDetailId(null)}
        size="min(480px, 100vw)"
        styles={{
          root: { top: 'var(--titlebar-h)' },
          header: { padding: '14px 18px', borderBottom: '1px solid var(--border-soft)' },
          body: { padding: '14px 18px' },
          footer: { padding: '12px 18px', borderTop: '1px solid var(--border-soft)', background: 'var(--bg-soft)' },
        }}
        title={detailView ? (
          <div className="taskm-drawer-title">
            <Typography.Text type="secondary" className="taskm-drawer-kicker">任务详情</Typography.Text>
            <Typography.Title level={5}>{detailView.title}</Typography.Title>
          </div>
        ) : null}
        footer={detailView ? (
          <Flex className="taskm-drawer-actions" wrap gap={8}>
            <Button type="primary" onClick={() => { void toggleDone(detailView); }}>
              {detailView.status === 'done' ? '重新打开' : '标记完成'}
            </Button>
            <Button onClick={() => { void dispatch(detailView); setDetailId(null); }}>派发执行</Button>
            <Button icon={<EditOutlined />} onClick={() => setDialog({ task: detailView })}>编辑</Button>
            {detailView.status !== 'canceled' && detailView.status !== 'done' && (
              <Button onClick={() => void patchTask(detailView.id, { status: 'canceled' }).catch((e) => onToast(String((e as Error)?.message ?? e)))}>
                取消任务
              </Button>
            )}
            <Button danger icon={<DeleteOutlined />} onClick={() => removeTask(detailView)}>删除</Button>
          </Flex>
        ) : null}
      >
        {detailView && (
          <>
            <Flex className="taskm-drawer-tags" align="center" wrap gap={6}>
              {statusTag(detailView.status)}
              <Tag color={PRIORITY_META[detailView.priority].color} className="taskm-prio-tag">
                {PRIORITY_META[detailView.priority].label}优先级
              </Tag>
              {detailView.source && <Tag color="purple" className="taskm-src-tag">{SOURCE_LABEL[detailView.source]}</Tag>}
            </Flex>

            <Descriptions className="taskm-detail-desc" size="small" column={1} items={detailDescItems} />

            <div className="task-desc taskm-desc">
              <Typography.Title level={5} className="taskm-desc-title">任务描述</Typography.Title>
              <Typography.Paragraph className="taskm-desc-text">
                {detailView.description?.trim() || '（没有填写描述）'}
              </Typography.Paragraph>
            </div>

            {/* 任务整理：置顶 / 稍后提醒 / 归档 */}
            <div className="taskm-section">
              <Typography.Text strong className="taskm-section-title">任务整理</Typography.Text>
              <Flex className="taskm-section-actions" wrap gap={6}>
                <Button
                  size="small"
                  onClick={() => void patchTask(detailView.id, { pinned: !detailView.pinned }).catch((e) => onToast(String((e as Error)?.message ?? e)))}
                >
                  {detailView.pinned ? '取消置顶' : '置顶'}
                </Button>
                <Button
                  size="small"
                  onClick={() => void patchTask(detailView.id, { snoozedUntil: Date.now() + 3600000 }).then(() => onToast('已设为 1 小时后提醒')).catch((e) => onToast(String((e as Error)?.message ?? e)))}
                >
                  1 小时后
                </Button>
                <Button
                  size="small"
                  onClick={() => void patchTask(detailView.id, { snoozedUntil: Date.now() + 86400000 }).then(() => onToast('已设为明天提醒')).catch((e) => onToast(String((e as Error)?.message ?? e)))}
                >
                  明天
                </Button>
                {detailView.snoozedUntil && (
                  <Button
                    size="small"
                    onClick={() => void patchTask(detailView.id, { snoozedUntil: null }).then(() => onToast('已取消稍后提醒')).catch((e) => onToast(String((e as Error)?.message ?? e)))}
                  >
                    取消稍后
                  </Button>
                )}
                {detailView.archivedAt ? (
                  <Button
                    size="small"
                    onClick={() => void patchTask(detailView.id, { archivedAt: null }).then(() => onToast('已恢复任务')).catch((e) => onToast(String((e as Error)?.message ?? e)))}
                  >
                    恢复归档
                  </Button>
                ) : (
                  <Button
                    size="small"
                    onClick={() => void patchTask(detailView.id, { archivedAt: Date.now() }).then(() => onToast('已归档')).catch((e) => onToast(String((e as Error)?.message ?? e)))}
                  >
                    归档
                  </Button>
                )}
              </Flex>
              {detailView.snoozedUntil && detailView.snoozedUntil > Date.now() && (
                <Typography.Text type="secondary" className="taskm-hint">
                  稍后提醒至 {fmtDateTime(detailView.snoozedUntil)}（收件箱中暂时隐藏）
                </Typography.Text>
              )}
              {detailView.parentTaskId && (
                <Flex className="taskm-hint" align="center" wrap gap={4}>
                  <Typography.Text type="secondary">所属父任务：</Typography.Text>
                  <Typography.Link
                    onClick={() => {
                      const p = tasks.find((t) => t.id === detailView.parentTaskId);
                      if (p) setDetailId(p.id);
                    }}
                  >
                    {tasks.find((t) => t.id === detailView.parentTaskId)?.title ?? detailView.parentTaskId}
                  </Typography.Link>
                </Flex>
              )}
            </div>

            {/* 检查清单 */}
            <div className="taskm-section">
              <Typography.Text strong className="taskm-section-title">
                检查清单 {detailView.checklist?.length ? `(${detailView.checklist.filter((c) => c.done).length}/${detailView.checklist.length})` : ''}
              </Typography.Text>
              {detailChecklist.length > 0 && (
                <List
                  className="taskm-checklist"
                  split={false}
                  dataSource={detailChecklist}
                  renderItem={(item) => (
                    <List.Item key={item.id} className={`taskm-check-row ${item.done ? 'done' : ''}`}>
                      <Checkbox checked={item.done} onChange={() => void toggleChecklistItem(detailView, item.id)}>
                        {item.text}
                      </Checkbox>
                      <Button
                        type="text"
                        size="small"
                        className="taskm-x-btn"
                        icon={<CloseOutlined />}
                        title="删除"
                        aria-label="删除检查项"
                        onClick={() => void removeChecklistItem(detailView, item.id)}
                      />
                    </List.Item>
                  )}
                />
              )}
              <Flex className="taskm-inline-add" gap={6}>
                <Input
                  size="small"
                  value={newCheck}
                  onChange={(e) => setNewCheck(e.target.value)}
                  placeholder="添加检查项…"
                  onKeyDown={(e) => { if (e.key === 'Enter') void addChecklistItem(detailView); }}
                />
                <Button size="small" disabled={!newCheck.trim()} onClick={() => void addChecklistItem(detailView)}>添加</Button>
              </Flex>
            </div>

            {/* 子任务 / 智能体委派 */}
            <div className="taskm-section">
              <Typography.Text strong className="taskm-section-title">子任务（需人工确认创建后再派发）</Typography.Text>
              {detailSubtasks.length > 0 && (
                <List
                  className="taskm-subtask-list"
                  split={false}
                  dataSource={detailSubtasks}
                  renderItem={(sub) => (
                    <List.Item key={sub.id} className="taskm-subtask-item">
                      <Flex className="taskm-subtask-row" align="center" wrap gap={6}>
                        <Typography.Link onClick={() => setDetailId(sub.id)}>{sub.title}</Typography.Link>
                        {statusTag(sub.status)}
                        {sub.assigneeId && <Typography.Text type="secondary" className="taskm-subtask-assignee-text">{agentName(sub.assigneeId)}</Typography.Text>}
                      </Flex>
                    </List.Item>
                  )}
                />
              )}
              <Flex className="taskm-inline-add" gap={6} wrap>
                <Input
                  className="taskm-subtask-title"
                  value={subtaskTitle}
                  onChange={(e) => setSubtaskTitle(e.target.value)}
                  placeholder="子任务标题…"
                  onKeyDown={(e) => { if (e.key === 'Enter') void createSubtaskFor(detailView); }}
                />
                <Select
                  className="taskm-subtask-select"
                  value={subtaskAssignee}
                  onChange={(v) => setSubtaskAssignee(v)}
                  options={[
                    { value: '', label: '暂不指派' },
                    ...agents.map((a) => ({ value: a.id, label: a.name })),
                  ]}
                />
                <Button size="small" disabled={!subtaskTitle.trim()} onClick={() => void createSubtaskFor(detailView)}>添加子任务</Button>
              </Flex>
            </div>

            {/* 独立工作区 + Diff 审查 / 提交 / MR */}
            <div className="taskm-section">
              <Typography.Text strong className="taskm-section-title">代码工作区与交付</Typography.Text>
              {detailView.worktreePath ? (
                <Card size="small" className="taskm-worktree-card">
                  <Typography.Text>
                    <strong>独立 Worktree</strong> · 分支 <Typography.Text code>{detailView.branchName || '-'}</Typography.Text> · 基准 <Typography.Text code>{detailView.baseBranch || '-'}</Typography.Text>
                  </Typography.Text>
                  <Typography.Paragraph type="secondary" className="taskm-worktree-path">
                    {detailView.worktreePath}
                  </Typography.Paragraph>
                  <Flex className="taskm-section-actions" wrap gap={6}>
                    <Button size="small" disabled={gitBusy} onClick={() => removeWorktreeFor(detailView)}>移除独立工作区</Button>
                    {detailView.baseCommit && (
                      <Button size="small" danger disabled={gitBusy} onClick={() => rewindCodeFor(detailView)}>代码回退到基准</Button>
                    )}
                    <Button size="small" disabled={gitStatusLoading} onClick={() => void refreshTaskGit(detailView.id)}>刷新 Git 状态</Button>
                  </Flex>
                </Card>
              ) : (
                <Card size="small" className="taskm-worktree-card">
                  <Typography.Paragraph type="secondary" className="taskm-worktree-path">
                    {detailView.repoDir
                      ? `关联仓库：${detailView.repoDir}`
                      : detailView.conversationId
                        ? `关联会话工作区：${conversations.find((c) => c.id === detailView.conversationId)?.workspaceDir || '未绑定（将弹出目录选择）'}`
                        : '还没有关联代码目录'}
                  </Typography.Paragraph>
                  <Flex className="taskm-section-actions" wrap gap={6}>
                    <Button size="small" type="primary" disabled={gitBusy} onClick={() => void createWorktreeFor(detailView)}>创建独立 Worktree / 分支</Button>
                  </Flex>
                </Card>
              )}

              {gitStatusLoading && (
                <Flex className="taskm-hint taskm-git-loading" align="center" gap={6}>
                  <LogoLoading inline size="xs" text="正在读取 Git 状态…" />
                </Flex>
              )}
              {!gitStatusLoading && gitStatusData?.isGit && (
                <div className="taskm-git-panel">
                  <div className="taskm-git-meta">
                    <span>分支 <b>{gitStatusData.branch || '(detached)'}</b></span>
                    <span>改动 {gitStatusData.files.length} 个文件</span>
                    {gitStatusData.ahead > 0 && <span>领先 {gitStatusData.ahead}</span>}
                    {gitStatusData.behind > 0 && <span>落后 {gitStatusData.behind}</span>}
                    {gitStatusData.upstream && <span>上游 {gitStatusData.upstream}</span>}
                  </div>
                  {gitStatusData.files.length === 0 ? (
                    <Typography.Text type="secondary" className="taskm-hint">工作区干净，没有可审查的改动。</Typography.Text>
                  ) : (
                    <>
                      <List
                        className="taskm-git-files"
                        split={false}
                        dataSource={gitStatusData.files}
                        renderItem={(f) => (
                          <List.Item key={f.path} className="taskm-git-file-item">
                            <Flex className="taskm-git-file" align="center" gap={6}>
                              <Checkbox
                                checked={selectedFiles.has(f.path)}
                                onChange={() => setSelectedFiles((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(f.path)) next.delete(f.path);
                                  else next.add(f.path);
                                  return next;
                                })}
                              />
                              <Tag className={`taskm-git-st ${f.status}`}>{f.status}</Tag>
                              <Typography.Link className="taskm-git-file-path" title={f.path} onClick={() => void openTaskDiff(detailView.id, f.path)}>
                                {f.path}
                              </Typography.Link>
                            </Flex>
                          </List.Item>
                        )}
                      />
                      {diffFile && (
                        <Card
                          size="small"
                          className="taskm-diff-card"
                          title={<Typography.Text className="taskm-diff-title">{diffFile.file}</Typography.Text>}
                          extra={(
                            <Button
                              type="text"
                              size="small"
                              className="taskm-x-btn"
                              icon={<CloseOutlined />}
                              title="关闭 Diff"
                              aria-label="关闭 Diff"
                              onClick={() => setDiffFile(null)}
                            />
                          )}
                        >
                          <pre className="taskm-diff-pre">
                            {diffFile.data.hunks.map((h) => (
                              <span key={h.index}>
                                {'\n'}{h.header}{'\n'}
                                {h.lines.map((ln, i) => (
                                  <span key={i} className={`diff-line ${ln.type}`}>{ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '}{ln.text}{'\n'}</span>
                                ))}
                              </span>
                            ))}
                          </pre>
                        </Card>
                      )}
                      <Flex className="taskm-git-commit-row" align="center" gap={6} wrap>
                        <Input
                          value={commitMsg}
                          onChange={(e) => setCommitMsg(e.target.value)}
                          placeholder="提交信息，例如 feat: 完成任务 xxx"
                        />
                        <Button
                          size="small"
                          disabled={gitBusy}
                          onClick={() => void (async () => {
                            try { setCommitMsg(await suggestTaskCommitMessage(detailView.id)); } catch (e) { onToast(String((e as Error)?.message ?? e)); }
                          })()}
                        >
                          AI 生成
                        </Button>
                      </Flex>
                      <Flex className="taskm-section-actions taskm-git-actions" wrap gap={6}>
                        <Button
                          size="small"
                          type="primary"
                          disabled={gitBusy || !commitMsg.trim() || selectedFiles.size === 0}
                          onClick={() => void (async () => {
                            setGitBusy(true);
                            try {
                              const r = await commitTaskGit(detailView.id, commitMsg.trim(), [...selectedFiles]);
                              if (!r.ok) { onToast(r.error || '提交失败'); return; }
                              onToast('已提交'); setCommitMsg('');
                              await refreshTaskGit(detailView.id);
                            } catch (e) { onToast(String((e as Error)?.message ?? e)); } finally { setGitBusy(false); }
                          })()}
                        >
                          提交选中文件
                        </Button>
                        <Button
                          size="small"
                          disabled={gitBusy}
                          onClick={() => void (async () => {
                            setGitBusy(true);
                            try {
                              const r = await pushTaskGit(detailView.id);
                              onToast(r.ok ? (r.output || '已推送分支') : (r.error || '推送失败'));
                              await refreshTaskGit(detailView.id);
                            } catch (e) { onToast(String((e as Error)?.message ?? e)); } finally { setGitBusy(false); }
                          })()}
                        >
                          推送分支
                        </Button>
                      </Flex>
                      <Flex className="taskm-git-commit-row" align="center" gap={6} wrap>
                        <Input
                          value={mrProjectId}
                          onChange={(e) => setMrProjectId(e.target.value)}
                          placeholder="GitLab 项目 ID（可选）"
                          title="默认使用关联会话绑定的 GitLab 仓库；未绑定时可填项目 ID"
                        />
                        <Input
                          value={mrTargetBranch}
                          onChange={(e) => setMrTargetBranch(e.target.value)}
                          placeholder="目标分支，如 main"
                          title="Merge Request 目标分支"
                        />
                        <Button
                          size="small"
                          type="primary"
                          disabled={gitBusy || !mrTargetBranch.trim()}
                          onClick={() => void (async () => {
                            setGitBusy(true);
                            try {
                              const r = await createTaskGitMr(detailView.id, {
                                projectId: mrProjectId.trim() || undefined,
                                targetBranch: mrTargetBranch.trim(),
                              });
                              setTasks((prev) => prev.map((t) => (t.id === detailView.id ? r.task : t)));
                              onToast(`已创建 MR：${r.mr.title}`);
                            } catch (e) { onToast(String((e as Error)?.message ?? e)); } finally { setGitBusy(false); }
                          })()}
                        >
                          推送并创建 GitLab MR
                        </Button>
                      </Flex>
                    </>
                  )}
                </div>
              )}
              {!gitStatusLoading && detailView.worktreePath && gitStatusData && !gitStatusData.isGit && (
                <Typography.Text type="secondary" className="taskm-hint">Worktree 目录当前不可用。</Typography.Text>
              )}
            </div>
          </>
        )}
      </Drawer>

      {dialog && (
        <TaskDialog
          task={dialog.task}
          conversations={conversations}
          agents={agents}
          defaultConversationId={null}
          onCancel={() => setDialog(null)}
          onSave={(input) => void saveTask(input)}
        />
      )}
    </div>
  );
}
