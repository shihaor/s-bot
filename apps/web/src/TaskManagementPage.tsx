import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Conversation, Task, TaskStatus } from '@sbot/shared';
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

const STATUS_META: Record<TaskStatus, { label: string; cls: string }> = {
  todo: { label: '待处理', cls: 'todo' },
  doing: { label: '进行中', cls: 'doing' },
  awaiting: { label: '待确认', cls: 'awaiting' },
  done: { label: '已完成', cls: 'done' },
  canceled: { label: '已取消', cls: 'canceled' },
};

const STATUS_ORDER: TaskStatus[] = ['todo', 'doing', 'awaiting', 'done', 'canceled'];

const PRIORITY_META: Record<Task['priority'], { label: string; cls: string; rank: number }> = {
  high: { label: '高', cls: 'high', rank: 3 },
  mid: { label: '中', cls: 'mid', rank: 2 },
  low: { label: '低', cls: 'low', rank: 1 },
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

export function TaskManagementPage({ agents, conversations, onToast, onOpenConversation, onDispatchTask, creatorName }: Props) {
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

  const removeTask = useCallback(async (task: Task) => {
    if (!window.confirm(`确认删除任务「${task.title}」？删除后无法恢复。`)) return;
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
    }
  }, [onToast]);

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

  const batchDelete = useCallback(async () => {
    if (!selected.size) return;
    if (!window.confirm(`确认删除选中的 ${selected.size} 个任务？删除后无法恢复。`)) return;
    setBusy(true);
    try {
      const ids = [...selected];
      await Promise.all(ids.map((id) => deleteTaskApi(id)));
      setSelected(new Set());
      await loadLocal(true);
      onToast(`已删除 ${ids.length} 个任务`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy(false);
    }
  }, [selected, loadLocal, onToast]);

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

  const toggleSelectAll = useCallback(() => {
    setSelected((prev) => {
      if (visibleAllSelected(prev, filtered)) return new Set();
      return new Set(filtered.map((t) => t.id));
    });
  }, [filtered]);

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

  const removeWorktreeFor = async (task: Task) => {
    let force = false;
    if (!window.confirm(`确认移除任务「${task.title}」的独立工作区？分支会保留。`)) return;
    try {
      await removeTaskWorktree(task.id, force);
    } catch (e) {
      const err = e as Error & { code?: string };
      if (err.code === 'dirty' && window.confirm('独立工作区还有未提交改动，仍要强制移除吗？')) {
        force = true;
        try {
          await removeTaskWorktree(task.id, true);
        } catch (e2) {
          onToast(String((e2 as Error)?.message ?? e2));
          return;
        }
      } else {
        onToast(String(err?.message ?? err));
        return;
      }
    }
    setTasks((prev) => prev.map((t) => (t.id === task.id ? { ...t, workspaceMode: 'shared', worktreePath: '', branchName: '', baseBranch: '', baseCommit: '' } : t)));
    onToast('已移除独立工作区');
  };

  const rewindCodeFor = async (task: Task) => {
    if (!window.confirm(`确认把任务「${task.title}」的独立工作区代码回退到创建时的基准提交？已跟踪文件会丢失后续改动（未跟踪文件保留），操作不可撤销。`)) return;
    setGitBusy(true);
    try {
      await rewindTaskCode(task.id);
      await refreshTaskGit(task.id);
      onToast('代码已回退到基准提交');
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setGitBusy(false);
    }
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

  const renderCard = (t: Task, board = false) => {
    const due = dueStateOf(t);
    const overdue = due === 'overdue';
    return (
      <div
        key={t.id}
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
          <input
            type="checkbox"
            checked={selected.has(t.id)}
            onClick={(e) => e.stopPropagation()}
            onChange={() => toggleSelected(t.id)}
            title="选择任务"
          />
          <span className={`tprio ${PRIORITY_META[t.priority].cls}`}>{PRIORITY_META[t.priority].label}</span>
          <span className={`tstatus taskm-st ${STATUS_META[t.status].cls}`}>{STATUS_META[t.status].label}</span>
          {t.pinned && <span className="taskm-pin" title="已置顶">置顶</span>}
          <span className="taskm-card-title">{t.title}</span>
        </div>
        {t.description && <div className="taskm-card-desc">{t.description}</div>}
        <div className="taskm-card-meta">
          <span className={`taskm-due ${overdue ? 'overdue' : due === 'today' || due === 'soon' ? 'warn' : ''}`} title={t.dueDate ? fmtDateTime(t.dueDate) : '未设置截止时间'}>
            截止：{dueText(t)}
          </span>
          {t.assigneeId && <span>指派：{agentName(t.assigneeId)}</span>}
          {t.projectTitle && <span className="taskm-proj">{t.projectTitle}{t.centerTaskId ? ' · 已登记中心' : ''}</span>}
          {t.source && t.source !== 'manual' && <span className="taskm-src">{SOURCE_LABEL[t.source]}</span>}
          {t.worktreePath && <span className="taskm-tag wt">独立工作区</span>}
          {t.snoozedUntil && t.snoozedUntil > Date.now() && <span className="taskm-tag">稍后至 {fmtDateTime(t.snoozedUntil)}</span>}
          {(t.checklist?.length ?? 0) > 0 && <span className="taskm-tag">清单 {t.checklist!.filter((c) => c.done).length}/{t.checklist!.length}</span>}
          <span>创建：{fmtDateTime(t.createdAt)}</span>
        </div>
        <div className="taskm-card-actions" onClick={(e) => e.stopPropagation()}>
          <button className="btn taskm-mini" onClick={() => void toggleDone(t)}>
            {t.status === 'done' ? '重新打开' : '完成'}
          </button>
          <button className="btn taskm-mini" onClick={() => setDialog({ task: t })}>编辑</button>
          <button className="btn taskm-mini danger" onClick={() => void removeTask(t)}>删除</button>
        </div>
      </div>
    );
  };

  const boardColumns: Array<{ status: TaskStatus; label: string }> = [
    { status: 'todo', label: '待处理' },
    { status: 'doing', label: '进行中' },
    { status: 'awaiting', label: '待确认' },
    { status: 'done', label: '已完成' },
    { status: 'canceled', label: '已取消' },
  ];

  return (
    <div className="page work-page taskm-page">
      <div className="page-head work-head">
        <div>
          <h2>任务管理</h2>
          <p>管理本地任务（待处理 / 进行中 / 待确认 / 已完成 / 已取消），支持截止时间、优先级、指派智能体、关联会话、登记技术组件中心，并可切换到技术组件中心查看分配给我的项目任务。</p>
        </div>
        <div className="taskm-head-actions">
          <button className="btn primary" onClick={() => setDialog({ task: null })}>新建任务</button>
          <button
            className="btn"
            disabled={tab === 'local' ? loading : centerLoading}
            onClick={() => { if (tab === 'local') void loadLocal(); else void loadCenter(); }}
          >
            刷新
          </button>
        </div>
      </div>

      <div className="taskm-tabs">
        <button className={`work-period-tab ${tab === 'local' ? 'on' : ''}`} onClick={() => setTab('local')}>
          本地任务 <span>{tasks.length}</span>
        </button>
        <button className={`work-period-tab ${tab === 'center' ? 'on' : ''}`} onClick={() => setTab('center')}>
          技术组件中心任务 <span>{centerLoaded ? centerTasks.length : '…'}</span>
        </button>
      </div>

      {tab === 'local' ? (
        <>
          <div className="taskm-stats">
            <button className={`taskm-stat ${statusFilter === 'all' && dueFilter === 'all' ? 'on' : ''}`} onClick={() => { setStatusFilter('all'); setDueFilter('all'); }}>
              <span>全部</span><b>{stats.all}</b>
            </button>
            <button className={`taskm-stat ${statusFilter === 'todo' ? 'on' : ''}`} onClick={() => { setStatusFilter('todo'); setDueFilter('all'); }}>
              <span>待处理</span><b>{stats.todo}</b>
            </button>
            <button className={`taskm-stat ${statusFilter === 'doing' ? 'on' : ''}`} onClick={() => { setStatusFilter('doing'); setDueFilter('all'); }}>
              <span>进行中</span><b>{stats.doing}</b>
            </button>
            <button className={`taskm-stat ${statusFilter === 'awaiting' ? 'on' : ''}`} onClick={() => { setStatusFilter('awaiting'); setDueFilter('all'); }}>
              <span>待确认</span><b>{stats.awaiting}</b>
            </button>
            <button className={`taskm-stat ${statusFilter === 'done' ? 'on' : ''}`} onClick={() => { setStatusFilter('done'); setDueFilter('all'); }}>
              <span>已完成</span><b>{stats.done}</b>
            </button>
            <button className={`taskm-stat danger ${dueFilter === 'overdue' ? 'on' : ''}`} onClick={() => { setDueFilter('overdue'); setStatusFilter('all'); }}>
              <span>已逾期</span><b>{stats.overdue}</b>
            </button>
          </div>

          <div className="work-toolbar">
            <div className="taskm-filter-bar">
              <div
                ref={filterRowRef}
                className={`work-tool-row taskm-filter-row ${filtersExpanded ? 'expanded' : 'collapsed'}`}
              >
              <input
                className="input taskm-search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索标题、描述、创建人、项目…"
              />
              <select className="input" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}>
                <option value="all">全部状态</option>
                {STATUS_ORDER.map((s) => <option key={s} value={s}>{STATUS_META[s].label}</option>)}
              </select>
              <select className="input" value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value as typeof priorityFilter)}>
                <option value="all">全部优先级</option>
                <option value="high">高优先级</option>
                <option value="mid">中优先级</option>
                <option value="low">低优先级</option>
              </select>
              <select className="input" value={assigneeFilter} onChange={(e) => setAssigneeFilter(e.target.value)}>
                <option value="all">全部指派</option>
                <option value="unassigned">未指派</option>
                {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <select className="input" value={dueFilter} onChange={(e) => setDueFilter(e.target.value as typeof dueFilter)}>
                <option value="all">全部截止</option>
                <option value="overdue">已逾期</option>
                <option value="today">今天到期</option>
                <option value="week">7 天内到期</option>
                <option value="none">无截止时间</option>
              </select>
              <select className="input" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value as typeof sourceFilter)}>
                <option value="all">全部来源</option>
                {Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select className="input" value={sortBy} onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
                <option value="created">按创建时间</option>
                <option value="due">按截止时间</option>
                <option value="priority">按优先级</option>
                <option value="completed">按完成时间</option>
              </select>
              <button
                className={`btn taskm-mini ${inboxMode && !showArchived ? 'primary' : ''}`}
                title="只显示需要处理的未归档任务，隐藏稍后提醒的任务"
                onClick={() => { setInboxMode((v) => !v); setShowArchived(false); }}
              >
                收件箱
              </button>
              <button
                className={`btn taskm-mini ${showArchived ? 'primary' : ''}`}
                title="查看已归档任务"
                onClick={() => { setShowArchived((v) => !v); setInboxMode(false); }}
              >
                已归档 {stats.archived || ''}
              </button>
              <div className="seg work-seg taskm-layout-seg">
                <button className={layout === 'list' ? 'on' : ''} onClick={() => setLayout('list')}>列表</button>
                <button className={layout === 'board' ? 'on' : ''} onClick={() => setLayout('board')}>看板</button>
              </div>
              </div>
              <div className="taskm-filter-toggle-wrap">
                {(filtersOverflow || filtersExpanded) && (
                  <button
                    className="btn taskm-mini taskm-filter-toggle"
                    title={filtersExpanded ? '收起搜索条件' : '展开全部搜索条件'}
                    onClick={() => setFiltersExpanded((v) => !v)}
                  >
                    {filtersExpanded ? '收起筛选' : '展开筛选'}
                  </button>
                )}
              </div>
            </div>
            {selected.size > 0 && (
              <div className="work-tool-row taskm-batch">
                <span className="taskm-batch-count">已选 {selected.size} 项</span>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchStatus('done')}>批量完成</button>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchStatus('todo')}>设为待处理</button>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchStatus('doing')}>设为进行中</button>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchPriority('high')}>高优先级</button>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchPriority('mid')}>中优先级</button>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchPriority('low')}>低优先级</button>
                <button className="btn taskm-mini" disabled={busy} onClick={() => void batchSnooze(24)}>稍后到明天</button>
                {showArchived
                  ? <button className="btn taskm-mini" disabled={busy} onClick={() => void batchArchive(false)}>批量恢复</button>
                  : <button className="btn taskm-mini" disabled={busy} onClick={() => void batchArchive(true)}>批量归档</button>}
                <button className="btn taskm-mini danger" disabled={busy} onClick={() => void batchDelete()}>批量删除</button>
                <button className="btn taskm-mini" onClick={() => setSelected(new Set())}>取消选择</button>
              </div>
            )}
          </div>

          {error && <div className="work-error">{error}</div>}

          {loading ? (
            <div className="mt-empty">正在加载任务…</div>
          ) : filtered.length === 0 ? (
            <div className="work-empty">
              <b>{tasks.length === 0 ? '还没有任务' : '没有符合条件的任务'}</b>
              <p>{tasks.length === 0 ? '点击右上角「新建任务」创建第一个任务，或在对话结束后通过任务建议卡片生成任务。' : '可以调整筛选条件或搜索关键字。'}</p>
            </div>
          ) : layout === 'list' ? (
            <div className="taskm-list-scroll">
            <div className="taskm-list">
              <div className="taskm-list-head">
                <input
                  type="checkbox"
                  checked={visibleAllSelected(selected, filtered)}
                  onChange={toggleSelectAll}
                  title="全选当前筛选结果"
                />
                <span className="taskm-card-title">任务</span>
                <span>状态</span>
                <span>优先级</span>
                <span>指派智能体</span>
                <span>截止时间</span>
                <span>项目 / 来源</span>
                <span>创建时间</span>
                <span>操作</span>
              </div>
              {filtered.map((t) => {
                const due = dueStateOf(t);
                const overdue = due === 'overdue';
                return (
                  <div
                    key={t.id}
                    className={`taskm-row ${t.status === 'done' || t.status === 'canceled' ? 'is-closed' : ''} ${overdue ? 'is-overdue' : ''}`}
                    onClick={() => setDetailId(t.id)}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(t.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={() => toggleSelected(t.id)}
                    />
                    <div className="taskm-row-main">
                      <div className="taskm-row-title">
                        {t.pinned && <span className="taskm-pin" title="已置顶">置顶</span>}
                        {t.title}
                      </div>
                      <div className="taskm-row-tags">
                        {t.snoozedUntil && t.snoozedUntil > Date.now() && <span className="taskm-tag">稍后至 {fmtDateTime(t.snoozedUntil)}</span>}
                        {t.worktreePath && <span className="taskm-tag wt" title={t.worktreePath}>独立工作区{t.branchName ? ` · ${t.branchName}` : ''}</span>}
                        {t.parentTaskId && <span className="taskm-tag">子任务</span>}
                        {t.archivedAt && <span className="taskm-tag">已归档</span>}
                        {(t.checklist?.length ?? 0) > 0 && (
                          <span className="taskm-tag">清单 {t.checklist!.filter((c) => c.done).length}/{t.checklist!.length}</span>
                        )}
                      </div>
                      {t.description && <div className="taskm-row-desc">{t.description}</div>}
                    </div>
                    <span><span className={`tstatus taskm-st ${STATUS_META[t.status].cls}`}>{STATUS_META[t.status].label}</span></span>
                    <span><span className={`tprio ${PRIORITY_META[t.priority].cls}`}>{PRIORITY_META[t.priority].label}</span></span>
                    <span className="taskm-ellipsis">{t.assigneeId ? agentName(t.assigneeId) : '-'}</span>
                    <span className={`taskm-due ${overdue ? 'overdue' : due === 'today' || due === 'soon' ? 'warn' : ''}`} title={t.dueDate ? fmtDateTime(t.dueDate) : ''}>
                      {dueText(t)}
                    </span>
                    <span className="taskm-row-proj">
                      {t.projectTitle && <span className="taskm-proj">{t.projectTitle}{t.centerTaskId ? ' · 中心' : ''}</span>}
                      {t.source && t.source !== 'manual' && <span className="taskm-src">{SOURCE_LABEL[t.source]}</span>}
                      {!t.projectTitle && (!t.source || t.source === 'manual') && '-'}
                    </span>
                    <span className="taskm-ellipsis">{fmtDateTime(t.createdAt)}</span>
                    <div className="taskm-card-actions" onClick={(e) => e.stopPropagation()}>
                      <button className="btn taskm-mini" onClick={() => void toggleDone(t)}>
                        {t.status === 'done' ? '重开' : '完成'}
                      </button>
                      <button className="btn taskm-mini" onClick={() => setDialog({ task: t })}>编辑</button>
                      <button className="btn taskm-mini danger" onClick={() => void removeTask(t)}>删除</button>
                    </div>
                  </div>
                );
              })}
            </div>
            </div>
          ) : (
            <div className="taskm-board">
              {boardColumns.map((col) => {
                const list = filtered.filter((t) => t.status === col.status);
                return (
                  <div
                    key={col.status}
                    className="taskm-col"
                    onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = dragIdRef.current || e.dataTransfer.getData('text/plain');
                      dragIdRef.current = null;
                      if (id) void moveTaskToStatus(id, col.status);
                    }}
                  >
                    <div className="taskm-col-head">
                      <span className={`tdot ${STATUS_META[col.status].cls}`} />
                      <b>{col.label}</b>
                      <span className="taskm-col-count">{list.length}</span>
                    </div>
                    <div className="taskm-col-body">
                      {list.length === 0 && <div className="taskm-col-empty">拖拽任务到此列</div>}
                      {list.map((t) => renderCard(t, true))}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      ) : (
        <>
          {centerDetail ? (
            <div className="taskm-center-detail">
              <div className="taskm-center-detail-head">
                <button className="btn taskm-mini" onClick={() => { setCenterDetail(null); setCenterDetailError(''); }}>← 返回任务列表</button>
                <div className="spacer" />
                <button
                  className="btn taskm-mini"
                  disabled={centerDetailLoading}
                  onClick={() => void openCenterTask(centerDetail)}
                >
                  刷新详情
                </button>
              </div>
              <div className="work-card">
                <div className="work-card-head">
                  <h3 className="taskm-center-detail-title">{centerDetail.taskName || '（无标题）'}</h3>
                  <span className="tstatus taskm-st todo">{CENTER_STATUS_LABEL[centerDetail.status] ?? (centerDetail.status || '未知状态')}</span>
                  <span className="tprio high">{CENTER_LEVEL_LABEL[centerDetail.level] ?? (centerDetail.level || '优先级未知')}</span>
                  {centerDetail.projectTitle && <span className="taskm-proj">{centerDetail.projectTitle}</span>}
                </div>
                {centerDetailLoading && <div className="sub" style={{ margin: 0 }}>正在读取完整详情…</div>}
                {centerDetailError && <div className="work-error" style={{ marginTop: 8 }}>读取完整详情失败，当前显示列表信息：{centerDetailError}</div>}
                <div className="taskm-center-detail-grid">
                  <div><span>所属项目</span><b>{centerDetail.projectTitle || '-'}</b></div>
                  <div><span>状态</span><b>{CENTER_STATUS_LABEL[centerDetail.status] ?? (centerDetail.status || '-')}</b></div>
                  <div><span>级别</span><b>{CENTER_LEVEL_LABEL[centerDetail.level] ?? (centerDetail.level || '-')}</b></div>
                  <div><span>负责人</span><b>{centerDetail.dutyUserId || '-'}</b></div>
                  <div><span>创建人</span><b>{centerDetail.userId || '-'}</b></div>
                  <div><span>完成人</span><b>{centerDetail.completeUser || '-'}</b></div>
                  <div><span>测试人</span><b>{centerDetail.testUser || '-'}</b></div>
                  <div><span>开始时间</span><b>{centerTime(centerDetail.startTime)}</b></div>
                  <div><span>截止时间</span><b className={centerDetail.deadLine && centerDetail.deadLine < Date.now() && centerDetail.status !== 'FINISHED' ? 'taskm-due overdue' : 'taskm-due'}>{centerTime(centerDetail.deadLine)}</b></div>
                  <div><span>创建时间</span><b>{centerTime(centerDetail.createTime)}</b></div>
                  <div><span>完成时间</span><b>{centerTime(centerDetail.finishTime)}</b></div>
                  <div><span>任务 ID</span><b className="mono">{centerDetail.id}</b></div>
                  <div><span>项目 ID</span><b className="mono">{centerDetail.businessId || '-'}</b></div>
                </div>
              </div>
              <div className="work-card">
                <div className="taskm-section-title" style={{ marginTop: 0 }}>任务描述</div>
                <div className="taskm-center-detail-desc">{centerDetail.describe?.trim() || '（没有填写描述）'}</div>
              </div>
            </div>
          ) : (
          <>
          <div className="work-toolbar">
            <div className="work-tool-row">
              <input
                className="input taskm-search"
                value={centerSearch}
                onChange={(e) => setCenterSearch(e.target.value)}
                placeholder="搜索中心任务标题、描述、项目…"
              />
              <select className="input" value={centerStatus} onChange={(e) => setCenterStatus(e.target.value)}>
                <option value="all">全部状态</option>
                {centerStatuses.map((s) => <option key={s} value={s}>{CENTER_STATUS_LABEL[s] ?? s}</option>)}
              </select>
              {centerLoading && <span className="sub" style={{ margin: 0 }}>正在拉取技术组件中心任务…</span>}
              {centerLoaded && !centerError && <span className="sub" style={{ margin: 0 }}>共 {centerTasks.length} 个分配给我的项目任务</span>}
            </div>
          </div>
          {centerError ? (
            <div className="work-empty">
              <b>读取技术组件中心任务失败</b>
              <p>{centerError}</p>
              <p>需要先在设置里完成 Mattermost 单点登录，才能用你的中心身份读取分配给你的任务。</p>
              <button className="btn" onClick={() => void loadCenter()}>重新检测</button>
            </div>
          ) : centerLoading && centerTasks.length === 0 ? (
            <div className="mt-empty">正在加载技术组件中心任务…</div>
          ) : filteredCenter.length === 0 ? (
            <div className="work-empty">
              <b>没有分配给你的项目任务</b>
              <p>技术组件中心里 dutyUserId 为当前账号的任务会显示在这里。</p>
            </div>
          ) : (
            <div className="taskm-center-list">
              {filteredCenter.map((t) => {
                const overdue = t.deadLine != null && t.deadLine < Date.now() && t.status !== 'FINISHED';
                return (
                  <div
                    key={t.id}
                    role="button"
                    tabIndex={0}
                    className={`work-card taskm-center-card clickable ${overdue ? 'is-overdue' : ''}`}
                    title="点击查看任务详情"
                    onClick={() => void openCenterTask(t)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void openCenterTask(t); } }}
                  >
                    <div className="work-card-head">
                      <b>{t.taskName || '（无标题）'}</b>
                      <span className="tstatus taskm-st todo">{CENTER_STATUS_LABEL[t.status] ?? (t.status || '未知状态')}</span>
                      <span className="tprio high">{CENTER_LEVEL_LABEL[t.level] ?? (t.level || '优先级未知')}</span>
                      {t.projectTitle && <span className="taskm-proj">{t.projectTitle}</span>}
                      <span className="work-meta">任务 #{t.id}</span>
                      <span className="taskm-center-open-hint">查看详情 →</span>
                    </div>
                    {t.describe && <div className="taskm-center-desc">{t.describe}</div>}
                    <div className="work-meta taskm-center-meta">
                      <span className={overdue ? 'taskm-due overdue' : 'taskm-due'}>
                        截止：{centerTime(t.deadLine)}{overdue ? '（已逾期）' : ''}
                      </span>
                      <span>创建：{centerTime(t.createTime)}</span>
                      {t.finishTime ? <span>完成：{centerTime(t.finishTime)}</span> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          </>
          )}
        </>
      )}

      {detail && (
        <div className="overlay taskm-drawer-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setDetailId(null); }}>
          <div className="taskm-drawer">
            <div className="taskm-drawer-head">
              <div>
                <div className="taskm-drawer-kicker">任务详情</div>
                <h3>{detail.title}</h3>
              </div>
              <button className="icon-btn" onClick={() => setDetailId(null)} title="关闭">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </div>
            <div className="taskm-drawer-body">
              <div className="taskm-drawer-tags">
                <span className={`tstatus taskm-st ${STATUS_META[detail.status].cls}`}>{STATUS_META[detail.status].label}</span>
                <span className={`tprio ${PRIORITY_META[detail.priority].cls}`}>{PRIORITY_META[detail.priority].label}优先级</span>
                {detail.source && <span className="taskm-src">{SOURCE_LABEL[detail.source]}</span>}
              </div>
              <dl className="task-meta">
                <dt>截止时间</dt>
                <dd className={dueStateOf(detail) === 'overdue' ? 'taskm-due overdue' : 'taskm-due'}>
                  {detail.dueDate ? `${fmtDateTime(detail.dueDate)} · ${dueText(detail)}` : '未设置'}
                </dd>
                <dt>指派智能体</dt>
                <dd>{detail.assigneeId ? agentName(detail.assigneeId) : '未指派'}</dd>
                <dt>关联会话</dt>
                <dd>
                  {detail.conversationId ? (
                    <button className="dlink" onClick={() => { onOpenConversation(detail.conversationId!); setDetailId(null); }}>
                      {convTitle(detail.conversationId)}
                    </button>
                  ) : '未关联'}
                </dd>
                <dt>所属项目</dt>
                <dd>{detail.projectTitle || '未登记技术组件中心'}</dd>
                {detail.centerTaskId && (
                  <>
                    <dt>中心任务</dt>
                    <dd>已登记 · 任务 #{detail.centerTaskId}</dd>
                  </>
                )}
                <dt>创建人</dt>
                <dd>{detail.creatorName || '-'}</dd>
                <dt>创建时间</dt>
                <dd>{fmtDateTime(detail.createdAt)}</dd>
                <dt>完成时间</dt>
                <dd>{detail.completedAt ? fmtDateTime(detail.completedAt) : '-'}</dd>
                {detail.mrUrl && (
                  <>
                    <dt>GitLab MR</dt>
                    <dd><a href={detail.mrUrl} target="_blank" rel="noreferrer">{detail.mrTitle || detail.mrUrl}</a></dd>
                  </>
                )}
                <dt>任务 ID</dt>
                <dd className="mono">{detail.id}</dd>
              </dl>
              <div className="task-desc">
                <h5>任务描述</h5>
                <p>{detail.description?.trim() || '（没有填写描述）'}</p>
              </div>

              {/* 任务整理：置顶 / 稍后提醒 / 归档 */}
              <div className="taskm-section">
                <div className="taskm-section-title">任务整理</div>
                <div className="taskm-section-actions">
                  <button className="btn taskm-mini" onClick={() => void patchTask(detail.id, { pinned: !detail.pinned }).catch((e) => onToast(String((e as Error)?.message ?? e)))}>
                    {detail.pinned ? '取消置顶' : '置顶'}
                  </button>
                  <button className="btn taskm-mini" onClick={() => void patchTask(detail.id, { snoozedUntil: Date.now() + 3600000 }).then(() => onToast('已设为 1 小时后提醒')).catch((e) => onToast(String((e as Error)?.message ?? e)))}>1 小时后</button>
                  <button className="btn taskm-mini" onClick={() => void patchTask(detail.id, { snoozedUntil: Date.now() + 86400000 }).then(() => onToast('已设为明天提醒')).catch((e) => onToast(String((e as Error)?.message ?? e)))}>明天</button>
                  {detail.snoozedUntil && (
                    <button className="btn taskm-mini" onClick={() => void patchTask(detail.id, { snoozedUntil: null }).then(() => onToast('已取消稍后提醒')).catch((e) => onToast(String((e as Error)?.message ?? e)))}>取消稍后</button>
                  )}
                  {detail.archivedAt ? (
                    <button className="btn taskm-mini" onClick={() => void patchTask(detail.id, { archivedAt: null }).then(() => onToast('已恢复任务')).catch((e) => onToast(String((e as Error)?.message ?? e)))}>恢复归档</button>
                  ) : (
                    <button className="btn taskm-mini" onClick={() => void patchTask(detail.id, { archivedAt: Date.now() }).then(() => onToast('已归档')).catch((e) => onToast(String((e as Error)?.message ?? e)))}>归档</button>
                  )}
                </div>
                {detail.snoozedUntil && detail.snoozedUntil > Date.now() && (
                  <div className="sub" style={{ margin: '6px 0 0' }}>稍后提醒至 {fmtDateTime(detail.snoozedUntil)}（收件箱中暂时隐藏）</div>
                )}
                {detail.parentTaskId && (
                  <div className="sub" style={{ margin: '6px 0 0' }}>
                    所属父任务：
                    <button className="dlink" onClick={() => { const p = tasks.find((t) => t.id === detail.parentTaskId); if (p) setDetailId(p.id); }}>{tasks.find((t) => t.id === detail.parentTaskId)?.title ?? detail.parentTaskId}</button>
                  </div>
                )}
              </div>

              {/* 检查清单 */}
              <div className="taskm-section">
                <div className="taskm-section-title">检查清单 {detail.checklist?.length ? `(${detail.checklist.filter((c) => c.done).length}/${detail.checklist.length})` : ''}</div>
                <div className="taskm-checklist">
                  {(detail.checklist ?? []).map((item) => (
                    <div key={item.id} className={`taskm-check-item ${item.done ? 'done' : ''}`}>
                      <input type="checkbox" checked={item.done} onChange={() => void toggleChecklistItem(detail, item.id)} />
                      <span>{item.text}</span>
                      <button className="taskm-x" title="删除" onClick={() => void removeChecklistItem(detail, item.id)}>×</button>
                    </div>
                  ))}
                  <div className="taskm-inline-add">
                    <input className="input" value={newCheck} onChange={(e) => setNewCheck(e.target.value)} placeholder="添加检查项…" onKeyDown={(e) => { if (e.key === 'Enter') void addChecklistItem(detail); }} />
                    <button className="btn taskm-mini" disabled={!newCheck.trim()} onClick={() => void addChecklistItem(detail)}>添加</button>
                  </div>
                </div>
              </div>

              {/* 子任务 / 智能体委派 */}
              <div className="taskm-section">
                <div className="taskm-section-title">子任务（需人工确认创建后再派发）</div>
                {tasks.filter((t) => t.parentTaskId === detail.id).map((sub) => (
                  <div key={sub.id} className="taskm-subtask-row">
                    <button className="dlink" onClick={() => setDetailId(sub.id)}>{sub.title}</button>
                    <span className={`tstatus taskm-st ${STATUS_META[sub.status].cls}`}>{STATUS_META[sub.status].label}</span>
                    {sub.assigneeId && <span className="sub">{agentName(sub.assigneeId)}</span>}
                  </div>
                ))}
                <div className="taskm-inline-add">
                  <input className="input" value={subtaskTitle} onChange={(e) => setSubtaskTitle(e.target.value)} placeholder="子任务标题…" onKeyDown={(e) => { if (e.key === 'Enter') void createSubtaskFor(detail); }} />
                  <select className="input taskm-subtask-assignee" value={subtaskAssignee} onChange={(e) => setSubtaskAssignee(e.target.value)}>
                    <option value="">暂不指派</option>
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <button className="btn taskm-mini" disabled={!subtaskTitle.trim()} onClick={() => void createSubtaskFor(detail)}>添加子任务</button>
                </div>
              </div>

              {/* 独立工作区 + Diff 审查 / 提交 / MR */}
              <div className="taskm-section">
                <div className="taskm-section-title">代码工作区与交付</div>
                {detail.worktreePath ? (
                  <div className="taskm-worktree-box">
                    <div><b>独立 Worktree</b> · 分支 <code>{detail.branchName || '-'}</code> · 基准 <code>{detail.baseBranch || '-'}</code></div>
                    <div className="sub" style={{ wordBreak: 'break-all' }}>{detail.worktreePath}</div>
                    <div className="taskm-section-actions" style={{ marginTop: 8 }}>
                      <button className="btn taskm-mini" disabled={gitBusy} onClick={() => void removeWorktreeFor(detail)}>移除独立工作区</button>
                      {detail.baseCommit && (
                        <button className="btn taskm-mini danger" disabled={gitBusy} onClick={() => void rewindCodeFor(detail)}>代码回退到基准</button>
                      )}
                      <button className="btn taskm-mini" disabled={gitStatusLoading} onClick={() => void refreshTaskGit(detail.id)}>刷新 Git 状态</button>
                    </div>
                  </div>
                ) : (
                  <div className="taskm-worktree-box">
                    <div className="sub" style={{ margin: 0 }}>
                      {detail.repoDir
                        ? `关联仓库：${detail.repoDir}`
                        : detail.conversationId
                          ? `关联会话工作区：${conversations.find((c) => c.id === detail.conversationId)?.workspaceDir || '未绑定（将弹出目录选择）'}`
                          : '还没有关联代码目录'}
                    </div>
                    <div className="taskm-section-actions" style={{ marginTop: 8 }}>
                      <button className="btn taskm-mini primary" disabled={gitBusy} onClick={() => void createWorktreeFor(detail)}>创建独立 Worktree / 分支</button>
                    </div>
                  </div>
                )}

                {gitStatusLoading && <div className="sub" style={{ marginTop: 8 }}>正在读取 Git 状态…</div>}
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
                      <div className="sub" style={{ margin: '6px 0 0' }}>工作区干净，没有可审查的改动。</div>
                    ) : (
                      <>
                        <div className="taskm-git-files">
                          {gitStatusData.files.map((f) => (
                            <div key={f.path} className="taskm-git-file">
                              <input
                                type="checkbox"
                                checked={selectedFiles.has(f.path)}
                                onChange={() => setSelectedFiles((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(f.path)) next.delete(f.path);
                                  else next.add(f.path);
                                  return next;
                                })}
                              />
                              <span className={`taskm-git-st ${f.status}`}>{f.status}</span>
                              <button className="dlink taskm-git-file-path" onClick={() => void openTaskDiff(detail.id, f.path)}>{f.path}</button>
                            </div>
                          ))}
                        </div>
                        {diffFile && (
                          <div className="taskm-diff-box">
                            <div className="taskm-diff-head">
                              <b>{diffFile.file}</b>
                              <button className="taskm-x" onClick={() => setDiffFile(null)}>×</button>
                            </div>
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
                          </div>
                        )}
                        <div className="taskm-git-commit-row">
                          <input className="input" value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} placeholder="提交信息，例如 feat: 完成任务 xxx" />
                          <button className="btn taskm-mini" disabled={gitBusy} onClick={() => void (async () => {
                            try { setCommitMsg(await suggestTaskCommitMessage(detail.id)); } catch (e) { onToast(String((e as Error)?.message ?? e)); }
                          })()}>AI 生成</button>
                        </div>
                        <div className="taskm-section-actions" style={{ marginTop: 8 }}>
                          <button
                            className="btn taskm-mini primary"
                            disabled={gitBusy || !commitMsg.trim() || selectedFiles.size === 0}
                            onClick={() => void (async () => {
                              setGitBusy(true);
                              try {
                                const r = await commitTaskGit(detail.id, commitMsg.trim(), [...selectedFiles]);
                                if (!r.ok) { onToast(r.error || '提交失败'); return; }
                                onToast('已提交'); setCommitMsg('');
                                await refreshTaskGit(detail.id);
                              } catch (e) { onToast(String((e as Error)?.message ?? e)); } finally { setGitBusy(false); }
                            })()}
                          >
                            提交选中文件
                          </button>
                          <button
                            className="btn taskm-mini"
                            disabled={gitBusy}
                            onClick={() => void (async () => {
                              setGitBusy(true);
                              try {
                                const r = await pushTaskGit(detail.id);
                                onToast(r.ok ? (r.output || '已推送分支') : (r.error || '推送失败'));
                                await refreshTaskGit(detail.id);
                              } catch (e) { onToast(String((e as Error)?.message ?? e)); } finally { setGitBusy(false); }
                            })()}
                          >
                            推送分支
                          </button>
                        </div>
                        <div className="taskm-git-commit-row" style={{ marginTop: 8 }}>
                          <input className="input" value={mrProjectId} onChange={(e) => setMrProjectId(e.target.value)} placeholder="GitLab 项目 ID（可选）" title="默认使用关联会话绑定的 GitLab 仓库；未绑定时可填项目 ID" />
                          <input className="input" value={mrTargetBranch} onChange={(e) => setMrTargetBranch(e.target.value)} placeholder="目标分支，如 main" title="Merge Request 目标分支" />
                          <button
                            className="btn taskm-mini primary"
                            disabled={gitBusy || !mrTargetBranch.trim()}
                            onClick={() => void (async () => {
                              setGitBusy(true);
                              try {
                                const r = await createTaskGitMr(detail.id, {
                                  projectId: mrProjectId.trim() || undefined,
                                  targetBranch: mrTargetBranch.trim(),
                                });
                                setTasks((prev) => prev.map((t) => (t.id === detail.id ? r.task : t)));
                                onToast(`已创建 MR：${r.mr.title}`);
                              } catch (e) { onToast(String((e as Error)?.message ?? e)); } finally { setGitBusy(false); }
                            })()}
                          >
                            推送并创建 GitLab MR
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                )}
                {!gitStatusLoading && detail.worktreePath && gitStatusData && !gitStatusData.isGit && (
                  <div className="sub" style={{ marginTop: 6 }}>Worktree 目录当前不可用。</div>
                )}
              </div>
            </div>
            <div className="taskm-drawer-actions">
              <button className="btn primary" onClick={() => void toggleDone(detail)}>
                {detail.status === 'done' ? '重新打开' : '标记完成'}
              </button>
              <button className="btn" onClick={() => { void dispatch(detail); setDetailId(null); }}>派发执行</button>
              <button className="btn" onClick={() => setDialog({ task: detail })}>编辑</button>
              {detail.status !== 'canceled' && detail.status !== 'done' && (
                <button className="btn" onClick={() => void patchTask(detail.id, { status: 'canceled' }).catch((e) => onToast(String((e as Error)?.message ?? e)))}>
                  取消任务
                </button>
              )}
              <button className="btn danger" onClick={() => void removeTask(detail)}>删除</button>
            </div>
          </div>
        </div>
      )}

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

function visibleAllSelected(selected: Set<string>, list: Task[]): boolean {
  return list.length > 0 && list.every((t) => selected.has(t.id));
}
