import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Agent, Task } from '@sbot/shared';
import {
  Alert, Avatar, Badge, Button, Card, Descriptions, Empty, Flex, Form, Input, List, Modal, Segmented, Select, Space, Tabs, Tag, Typography,
} from 'antd';
import {
  AppstoreOutlined, BellOutlined, CheckCircleOutlined, CheckOutlined, CloudDownloadOutlined, CopyOutlined, FolderOpenOutlined, LinkOutlined, PlusOutlined, ReloadOutlined, RobotOutlined, SearchOutlined, SyncOutlined, WarningOutlined,
} from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import {
  bindGitlabRepo, createGitlabMessageTask, createNoticeTask, fetchAgents, fetchCloudTerminals, fetchGitStatus, fetchGitlabBranches, fetchGitlabCommits, fetchGitlabLink, fetchGitlabLinks,
  fetchGitlabMr, fetchGitlabMrs, fetchMessageCenter, fetchMessageStatus, fetchTasks, linkTaskMr, parseSharedAgentNotice, parseSharedPluginNotice, postGitlabMrStatus,
  readMessages, reviewGitlabMr, searchGitlabProjects, stripSharedAgentMarker, syncCloudAgent, syncGitlab, syncGitlabReviews, syncNotices, unbindGitlabRepo, parseGitRemotePath,
  type GlDiffFile, type GlLink, type GlMr, type GlProject, type MessageCenterStatus, type MessageSource, type SharedAgentNoticePayload, type SharedPluginNoticePayload, type UnifiedMessage,
} from './api';
import { Markdown } from './markdown';

type Tab = 'notify' | 'repo' | 'commits' | 'mr';
type MsgSourceFilter = 'all' | MessageSource;

const timeText = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16);
const fullTimeText = (ts: number) => (ts ? new Date(ts).toLocaleString('zh-CN', { hour12: false }) : '');

interface GitLabPageProps {
  onToast: (msg: string) => void;
  conversation: { id: string; title: string } | null;
  /** 所有会话（用来显示仓库绑定在哪个会话） */
  conversations?: Array<{ id: string; title: string }>;
  /** 当前会话绑定的本地代码目录（可选） */
  workspaceDir?: string;
  /** 选择本地代码目录绑定到当前会话 */
  onPickCodeDir?: () => void;
  /** GitLab 审查通知生成任务后：让 App 负责派发执行 */
  onTaskCreated?: (r: { task: Task; conversationId: string | null; assigneeId: string | null }) => void;
  tick?: number;
  onUnread?: (n: number) => void;
  onOpenConversation?: (conversationId: string) => void;
  /** 点击审查报告里的「文件:行号」：跳到本地代码面板对应位置 */
  onOpenCodeLocation?: (r: { conversationId: string | null; file: string; line: number; projectPath?: string }) => void;
  /** 从插件发布公告跳转到左侧「插件」面板 */
  onOpenPlugins?: () => void;
}

export function GitLabPage(props: GitLabPageProps) {
  return (
    <AntdThemeProvider>
      <GitLabPageContent {...props} />
    </AntdThemeProvider>
  );
}

function GitLabPageContent({
  onToast,
  conversation,
  conversations = [],
  workspaceDir = '',
  onPickCodeDir,
  onTaskCreated,
  tick = 0,
  onUnread,
  onOpenConversation,
  onOpenCodeLocation,
  onOpenPlugins,
}: GitLabPageProps) {
  const [tab, setTab] = useState<Tab>('notify');
  const [status, setStatus] = useState<MessageCenterStatus | null>(null);
  const [messages, setMessages] = useState<UnifiedMessage[]>([]);
  const [msgSource, setMsgSource] = useState<MsgSourceFilter>('all');
  const [activeMsg, setActiveMsg] = useState<string | null>(null);

  const [link, setLink] = useState<GlLink | null>(null);
  const [allLinks, setAllLinks] = useState<GlLink[]>([]);
  /** 当前在「分支与提交 / MR」里查看的仓库（默认当前会话绑定的仓库，也可切到其它已绑定仓库） */
  const [viewProjectId, setViewProjectId] = useState('');
  const [search, setSearch] = useState('');
  const [projects, setProjects] = useState<GlProject[]>([]);

  const [branches, setBranches] = useState<Array<{ name: string; default: boolean; commit: string }>>([]);
  const [branch, setBranch] = useState('');
  const [commits, setCommits] = useState<Array<{ id: string; shortId: string; title: string; author: string; createdAt: string; webUrl: string }>>([]);

  const [mrs, setMrs] = useState<GlMr[]>([]);
  const [mr, setMr] = useState<{ mr: GlMr; files: GlDiffFile[] } | null>(null);
  /** 当前打开的 MR 属于哪个项目（通知里可能点击的是别的已绑定仓库的 MR） */
  const [mrProjectId, setMrProjectId] = useState('');
  /** 当前会话本地代码目录的 git remote（undefined 未检测/无目录，'' 非 git 或无 remote） */
  const [localGitRemote, setLocalGitRemote] = useState<string | undefined>(undefined);
  const [report, setReport] = useState('');
  const [reportMeta, setReportMeta] = useState('');
  const [tasks, setTasks] = useState<Task[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [taskDialog, setTaskDialog] = useState<{
    messageId: string;
    source: 'gitlab' | 'center-notice';
    mode?: 'interpret' | 'task';
    title: string;
    description: string;
    priority: 'high' | 'mid' | 'low';
    assigneeId: string;
    conversationId: string | null;
    busy: boolean;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [syncingShared, setSyncingShared] = useState(false);
  const unreadRef = useRef(onUnread);
  useEffect(() => { unreadRef.current = onUnread; }, [onUnread]);

  const load = useCallback(async () => {
    try {
      const st = await fetchMessageStatus();
      setStatus(st);
      let msgs = await fetchMessageCenter().catch(() => [] as UnifiedMessage[]);
      setMessages(msgs);
      unreadRef.current?.(msgs.filter((m) => m.unread).length);
      const [ts, ag] = await Promise.all([
        fetchTasks().catch(() => [] as Task[]),
        fetchAgents().catch(() => [] as Agent[]),
      ]);
      setTasks(ts);
      setAgents(ag);
      if (st.gitlab.configured) {
        // 先把 MR 上的 AI 审查报告同步进来（服务端 60 秒节流），再刷新消息
        const synced = await syncGitlabReviews().catch(() => null);
        if (synced && (synced.created || synced.updated)) {
          msgs = await fetchMessageCenter().catch(() => msgs);
          setMessages(msgs);
          unreadRef.current?.(msgs.filter((m) => m.unread).length);
        }
        const lk = conversation ? await fetchGitlabLink(conversation.id).catch(() => null) : null;
        setLink(lk);
        const linksAll = await fetchGitlabLinks().catch(() => [] as GlLink[]);
        setAllLinks(linksAll);
        setViewProjectId((prev) => (lk ? lk.projectId : (linksAll.some((l) => l.projectId === prev) ? prev : (linksAll[0]?.projectId ?? ''))));
      } else {
        setLink(null);
        setAllLinks([]);
      }
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }, [onToast, conversation]);

  useEffect(() => { void load(); }, [load]);

  // 其他端/后台操作产生的消息：SSE 事件让 tick 变化，这里重新拉取
  useEffect(() => {
    if (!tick) return;
    void Promise.all([
      fetchMessageCenter().catch(() => null),
      fetchMessageStatus().catch(() => null),
    ]).then(([msgs, st]) => {
      if (msgs) {
        setMessages(msgs);
        unreadRef.current?.(msgs.filter((m) => m.unread).length);
      }
      if (st) setStatus(st);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  // 本地代码目录的 remote 与已绑定 GitLab 仓库是否匹配
  useEffect(() => {
    if (!conversation || !workspaceDir) {
      setLocalGitRemote(undefined);
      return;
    }
    let cancelled = false;
    fetchGitStatus(conversation.id)
      .then((s) => { if (!cancelled) setLocalGitRemote(s.isGit ? (s.remoteUrl || '') : ''); })
      .catch(() => { if (!cancelled) setLocalGitRemote(''); });
    return () => { cancelled = true; };
  }, [conversation?.id, workspaceDir]);

  const viewProject = useMemo(
    () => allLinks.find((l) => l.projectId === viewProjectId) ?? (link && link.projectId === viewProjectId ? link : null),
    [allLinks, link, viewProjectId],
  );

  useEffect(() => {
    if (!viewProject) {
      setBranches([]);
      setCommits([]);
      setMrs([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const bs = await fetchGitlabBranches(viewProject.projectId);
        if (cancelled) return;
        setBranches(bs);
        const ref = viewProject.branch || bs.find((b) => b.default)?.name || bs[0]?.name || '';
        setBranch(ref);
        if (ref) {
          const cs = await fetchGitlabCommits(viewProject.projectId, ref);
          if (!cancelled) setCommits(cs);
        }
        const list = await fetchGitlabMrs(viewProject.projectId, 'opened');
        if (!cancelled) setMrs(list);
      } catch (e) {
        if (!cancelled) onToast(String((e as Error).message ?? e));
      }
    })();
    return () => { cancelled = true; };
  }, [viewProject?.projectId, viewProject?.branch, onToast]);

  const unread = useMemo(() => messages.filter((m) => m.unread).length, [messages]);
  const active = messages.find((m) => m.id === activeMsg) ?? null;
  const activeSharedAgent = useMemo(
    () => (active && active.source === 'center-notice' ? parseSharedAgentNotice(active.body) : null),
    [active],
  );
  const activeSharedPlugin = useMemo(
    () => (active && active.source === 'center-notice' && !activeSharedAgent ? parseSharedPluginNotice(active.body) : null),
    [active, activeSharedAgent],
  );
  const sourceCounts = useMemo(() => ({
    all: messages.length,
    gitlab: messages.filter((m) => m.source === 'gitlab').length,
    'center-notice': messages.filter((m) => m.source === 'center-notice').length,
  }), [messages]);
  const visibleMessages = useMemo(
    () => (msgSource === 'all' ? messages : messages.filter((m) => m.source === msgSource)),
    [messages, msgSource],
  );

  async function doSync() {
    setBusy('sync');
    try {
      const parts: string[] = [];
      const errs: string[] = [];
      try {
        const r = await syncNotices();
        if (r.errors.length) errs.push(...r.errors);
        else parts.push(`公告 +${r.added}${r.updated ? ` / 更新 ${r.updated}` : ''}${r.removed ? ` / 隐藏 ${r.removed}` : ''}`);
      } catch (e) {
        errs.push(String((e as Error).message ?? e));
      }
      if (status?.gitlab.configured) {
        try {
          const r = await syncGitlab();
          parts.push(`GitLab +${r.added}`);
          if (r.errors.length) errs.push(...r.errors);
        } catch (e) {
          errs.push(String((e as Error).message ?? e));
        }
      }
      if (parts.length) onToast(`同步完成：${parts.join('，')}${errs.length ? `（${errs.length} 个错误）` : ''}`);
      if (errs.length) onToast(errs[0]!);
      await load();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function openMsg(m: UnifiedMessage) {
    setActiveMsg(m.id);
    if (m.unread) {
      const r = await readMessages({ id: m.id }).catch(() => null);
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, unread: false } : x)));
      if (r) unreadRef.current?.(r.unread);
      void fetchMessageStatus().then(setStatus).catch(() => { /* ignore */ });
    }
  }

  async function copyBody(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      onToast('已复制公告正文');
      return;
    } catch { /* 尝试兼容旧环境 */ }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      onToast('已复制公告正文');
    } catch {
      onToast('复制失败，请手动选择正文复制');
    }
    ta.remove();
  }

  /** 把公告里分享的智能体从来源终端同步到本地 */
  async function syncSharedAgent(payload: SharedAgentNoticePayload) {
    if (syncingShared) return;
    const agent = payload.agent ?? {};
    const instanceId = String(payload.instanceId || '');
    const agentId = String(payload.agentId || agent.id || '');
    if (!instanceId || !agentId) {
      onToast('公告里缺少来源终端或智能体 ID，无法同步');
      return;
    }
    setSyncingShared(true);
    try {
      const { terminals } = await fetchCloudTerminals();
      const terminal = terminals.find((t) => String(t.instanceId || '') === instanceId);
      if (!terminal) throw new Error('未找到分享该智能体的终端上报记录（对方终端可能已下线或被删除）');
      const r = await syncCloudAgent(Number(terminal.id), agentId, true);
      onToast(r.duplicate
        ? `智能体「${agent.name || agentId}」已存在于本地，已跳过重复同步`
        : (r.warning
          ? `已同步「${agent.name || agentId}」到本地（${r.warning}）`
          : `已同步智能体「${agent.name || agentId}」到本地${r.messages ? `（含 ${r.messages} 条记忆）` : ''}`));
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setSyncingShared(false);
    }
  }

  /** 点击审查报告里的「文件:行号」：找该仓库绑定的会话，跳到本地代码面板 */
  function openFileRef(file: string, line: number, projectId?: string) {
    if (!onOpenCodeLocation) return;
    const pid = projectId || mrProjectId || link?.projectId || '';
    const lk = allLinks.find((l) => l.projectId === pid) ?? (link && link.projectId === pid ? link : null);
    onOpenCodeLocation({
      conversationId: lk?.conversationId ?? conversation?.id ?? null,
      file,
      line,
      projectPath: lk?.projectPath ?? pid,
    });
  }

  function openTaskDialog(m: UnifiedMessage) {
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const convId = (link && link.projectId === m.projectId ? link.conversationId : (meta.taskConversationId as string))
      || (conversation?.id ?? null);
    const isBlock = String(m.result || '').toUpperCase() === 'BLOCK';
    const label = (m.title || '').replace(/^AI 审查\s*·\s*/, '');
    setTaskDialog({
      messageId: m.id,
      source: 'gitlab',
      title: `${isBlock ? '修复' : '跟进'} ${label} 的审查问题`,
      description: [
        m.body,
        '',
        '---',
        `MR：${m.url}`,
        meta.projectPath ? `项目：${meta.projectPath}` : '',
        meta.sourceBranch ? `分支：${meta.sourceBranch} → ${String(meta.targetBranch ?? '')}` : '',
      ].filter(Boolean).join('\n'),
      priority: isBlock ? 'high' : 'mid',
      assigneeId: '',
      conversationId: convId,
      busy: false,
    });
  }

  /** 打开公告的任务弹窗：mode=interpret 让智能体解读，mode=task 生成跟进任务 */
  function openNoticeDialog(m: UnifiedMessage, mode: 'interpret' | 'task') {
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const convId = (meta.taskConversationId as string) || (conversation?.id ?? null);
    const when = fullTimeText(m.createdAt);
    const who = m.author || '技术组件中心';
    const body = m.body || '（公告没有正文）';
    const isInterpret = mode === 'interpret';
    const title = isInterpret ? `解读公告：${m.title}` : `跟进公告：${m.title}`;
    const description = isInterpret
      ? [
        `公告标题：${m.title}`,
        `发布人：${who}`,
        when ? `发布时间：${when}` : '',
        '',
        '公告正文：',
        body,
        '',
        '---',
        '请解读这篇技术组件中心公告：',
        '1. 用简明语言概括公告的核心内容和适用范围；',
        '2. 标出对当前团队/项目的关键影响、风险和需要采取的行动；',
        '3. 给出可执行的后续建议。',
      ].filter((line) => line !== undefined).join('\n')
      : [
        `公告标题：${m.title}`,
        `发布人：${who}`,
        when ? `发布时间：${when}` : '',
        '',
        '公告正文：',
        body,
        '',
        '---',
        '请阅读以上技术组件中心公告，梳理需要落实的事项并跟进完成；如有需要确认的信息，请在任务或会话中说明。',
      ].filter((line) => line !== undefined).join('\n');
    setTaskDialog({
      messageId: m.id,
      source: 'center-notice',
      mode,
      title,
      description,
      priority: 'mid',
      assigneeId: '',
      conversationId: convId,
      busy: false,
    });
  }

  async function submitTask() {
    const d = taskDialog;
    if (!d) return;
    setTaskDialog({ ...d, busy: true });
    try {
      const input = {
        title: d.title,
        description: d.description,
        priority: d.priority,
        assigneeId: d.assigneeId || null,
        conversationId: d.conversationId,
      };
      const r = d.source === 'center-notice'
        ? await createNoticeTask(d.messageId, { ...input, mode: d.mode ?? 'task' })
        : await createGitlabMessageTask(d.messageId, input);
      setMessages((prev) => prev.map((x) => (x.id === d.messageId
        ? { ...x, meta: { ...(x.meta ?? {}), taskId: r.task.id, taskTitle: r.task.title, taskConversationId: r.conversationId } }
        : x)));
      setTasks(await fetchTasks().catch(() => tasks));
      setTaskDialog(null);
      onTaskCreated?.(r);
      if (d.source === 'center-notice' && d.mode === 'interpret') {
        onToast(r.assigneeId
          ? '已派发给智能体开始解读，稍后可在智能体私聊或任务列表里查看'
          : '已生成解读任务，可在任务列表里查看');
      } else {
        onToast(r.assigneeId
          ? '已生成任务并派发给智能体开始执行，可在任务列表或智能体私聊里查看'
          : '已生成任务，可在任务列表或会话任务气泡里看到');
      }
    } catch (e) {
      setTaskDialog({ ...d, busy: false });
      onToast(String((e as Error).message ?? e));
    }
  }

  async function bindProject(p: GlProject) {
    if (!conversation) {
      onToast('先在左边打开一个会话，再把仓库绑定到它');
      return;
    }
    setBusy(`bind:${p.id}`);
    try {
      const r = await bindGitlabRepo(conversation.id, p.id);
      setLink(r.link);
      setMr(null);
      setMrProjectId(r.link.projectId);
      setReport('');
      onToast(`已绑定 ${p.path} 到「${conversation.title}」`);
      if (!workspaceDir && onPickCodeDir) {
        const yes = window.confirm(
          `已绑定 ${p.path} 到「${conversation.title}」。\n\n是否现在选择它在本地对应的代码目录？绑定后，AI 审查报告里的「文件:行号」可以直接跳到本地代码面板。`,
        );
        if (yes) onPickCodeDir();
      }
      setTab('commits');
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function pickBranch(name: string) {
    setBranch(name);
    if (!link) return;
    try {
      setCommits(await fetchGitlabCommits(link.projectId, name));
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  async function openMr(item: GlMr, projectId?: string) {
    const pid = projectId || viewProjectId || link?.projectId || '';
    if (!pid) {
      onToast('先在「仓库绑定」里把仓库绑定到当前会话');
      return;
    }
    setBusy(`mr:${item.iid}`);
    setReport('');
    try {
      setMr(await fetchGitlabMr(pid, item.iid));
      setMrProjectId(pid);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function runReview() {
    const pid = mrProjectId || link?.projectId || '';
    if (!pid || !mr) return;
    setBusy('review');
    setReport('');
    try {
      const r = await reviewGitlabMr({ projectId: pid, iid: mr.mr.iid });
      setReport(r.report);
      setReportMeta(`${r.model} · ${r.files} 个文件${r.posted ? ' · 已回写评论' : ''}`);
      onToast(r.posted ? '审查完成，已回写到 GitLab' : '审查完成');
      const refreshed = await fetchMessageCenter().catch(() => messages);
      setMessages(refreshed);
      unreadRef.current?.(refreshed.filter((m) => m.unread).length);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function sendStatus(state: 'success' | 'failed') {
    const pid = mrProjectId || link?.projectId || '';
    if (!pid || !mr) return;
    setBusy(`status:${state}`);
    try {
      await postGitlabMrStatus({
        projectId: pid,
        iid: mr.mr.iid,
        state,
        name: 'sbot-test',
        description: state === 'success' ? 'S-BOT 测试通过' : 'S-BOT 测试失败',
      });
      onToast(`已回写测试结果：${state}`);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function associateTask(taskId: string) {
    if (!mr) return;
    try {
      await linkTaskMr(taskId, mr.mr.webUrl, `MR !${mr.mr.iid} ${mr.mr.title}`);
      onToast('已关联任务');
      setTasks(await fetchTasks());
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  const markAllRead = () => {
    void readMessages({ all: true }).then(() => {
      setMessages((p) => p.map((m) => ({ ...m, unread: false })));
      unreadRef.current?.(0);
      void fetchMessageStatus().then(setStatus).catch(() => { /* ignore */ });
    });
  };

  const openMrFromMessage = (m: UnifiedMessage) => {
    setTab('mr');
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const found = link && link.projectId === m.projectId ? mrs.find((x) => x.iid === m.mrIid) : null;
    if (found) void openMr(found);
    else void openMr({
      iid: m.mrIid!,
      title: m.title,
      state: 'opened',
      author: '',
      sourceBranch: String(meta.sourceBranch ?? ''),
      targetBranch: String(meta.targetBranch ?? ''),
      webUrl: m.url,
      updatedAt: '',
      sha: String(meta.sha ?? ''),
      draft: false,
    }, m.projectId);
  };

  const runProjectSearch = () => {
    void searchGitlabProjects(search).then(setProjects).catch((e) => onToast(String((e as Error).message ?? e)));
  };

  const emptyDescription = messages.length === 0
    ? '还没有消息。绑定 GitLab 仓库后同步 MR，或等待技术组件中心发布公告。'
    : msgSource === 'center-notice'
      ? '中心公告暂时为空，可点右上角「立即刷新」。'
      : '当前来源没有消息。';

  return (
    <div className="page gl-page gl-ui-page">
      <div className="gl-head">
        <div className="gl-head-main">
          <Typography.Title level={4} className="gl-title">消息中心</Typography.Title>
          <Typography.Text type="secondary" className="gl-sub">
            GitLab：{status ? (status.gitlab.configured ? (status.gitlab.baseUrl || '已配置') : '未配置') : '…'}
            {' · '}中心公告：{status?.center.url || '…'}
            {status?.center.lastSyncAt ? ` · 上次公告同步 ${fullTimeText(status.center.lastSyncAt)}` : ' · 公告尚未同步'}
            {conversation ? ` · 当前会话：${conversation.title}` : ''}
          </Typography.Text>
        </div>
        <Space className="gl-actions" wrap>
          <Button icon={<ReloadOutlined />} loading={busy === 'sync'} onClick={() => void doSync()}>
            {busy === 'sync' ? '刷新中…' : '立即刷新'}
          </Button>
          <Button icon={<CheckOutlined />} onClick={markAllRead}>全部已读</Button>
        </Space>
      </div>
      {status?.center.lastError ? (
        <Alert
          type="warning"
          showIcon
          className="gl-sync-warn"
          title={`公告同步失败：${status.center.lastError}（已保留本地缓存，可稍后点「立即刷新」重试）`}
        />
      ) : null}

      <Tabs
        className="gl-tabs-ant"
        activeKey={tab}
        onChange={(k) => setTab(k as Tab)}
        items={[
          {
            key: 'notify',
            label: (
              <span className="gl-tab-label">
                <BellOutlined />
                消息
                {unread ? <Badge count={unread} size="small" overflowCount={99} /> : null}
              </span>
            ),
            children: (
              <div className="gl-pane gl-notify-pane">
                <Segmented
                  className="gl-source-filter"
                  value={msgSource}
                  onChange={(v) => setMsgSource(v as MsgSourceFilter)}
                  options={[
                    { value: 'all', label: `全部 ${sourceCounts.all}` },
                    { value: 'gitlab', label: `GitLab ${sourceCounts.gitlab}` },
                    { value: 'center-notice', label: `中心公告 ${sourceCounts['center-notice']}` },
                  ]}
                />
                <div className="gl-split">
                  <Card className="gl-list-card" variant="borderless">
                    <List
                      className="gl-msg-list"
                      dataSource={visibleMessages}
                      split={false}
                      locale={{
                        emptyText: (
                          <div className="gl-empty-wrap gl-empty-inline">
                            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyDescription} />
                          </div>
                        ),
                      }}
                      renderItem={(m) => {
                        const shared = m.source === 'center-notice' ? parseSharedAgentNotice(m.body) : null;
                        const sharedPlugin = m.source === 'center-notice' && !shared ? parseSharedPluginNotice(m.body) : null;
                        const selected = activeMsg === m.id;
                        return (
                          <List.Item key={m.id} className="gl-list-item">
                            <Button
                              type="text"
                              className={`gl-msg-item${m.unread ? ' unread' : ''}${selected ? ' active' : ''}`}
                              onClick={() => void openMsg(m)}
                            >
                              <span className="gl-msg-kind">{messageKindTag(m)}</span>
                              <span className="gl-msg-main">
                                <span className="gl-msg-title">
                                  {m.source === 'gitlab' && m.kind === 'ai-review' && (
                                    <Tag
                                      color={m.result === 'BLOCK' ? 'error' : m.result === 'PASS' ? 'success' : 'default'}
                                      className="gl-result-tag"
                                    >
                                      {m.result === 'BLOCK' ? 'BLOCK' : m.result === 'PASS' ? 'PASS' : '报告'}
                                    </Tag>
                                  )}
                                  {m.title}
                                </span>
                                {m.source === 'center-notice' && m.summary ? (
                                  <span className="gl-msg-summary">{m.summary}</span>
                                ) : null}
                                <span className="gl-msg-meta">
                                  {timeText(m.createdAt)}
                                  {m.source === 'center-notice'
                                    ? ` · ${shared?.actor || shared?.sharer || sharedPlugin?.sharer || m.author || '技术组件中心'}`
                                    : (m.projectName ? ` · ${m.projectName}` : '')}
                                </span>
                              </span>
                              {m.unread && <Badge dot color="#4d9bff" className="gl-unread-dot" />}
                            </Button>
                          </List.Item>
                        );
                      }}
                    />
                  </Card>

                  <Card className="gl-detail-card" variant="borderless">
                    {!active ? (
                      <div className="gl-empty-wrap">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选一条消息查看详情" />
                      </div>
                    ) : (
                      <>
                        <Flex className="gl-detail-head" justify="space-between" align="flex-start" gap={12} wrap>
                          <Typography.Title level={5} className="gl-detail-title">
                            {active.source === 'center-notice' && active.pinned ? <Tag color="error" className="gl-kind-tag">置顶</Tag> : null}
                            <span>{active.title}</span>
                          </Typography.Title>
                          <Space size={8} wrap className="gl-detail-actions">
                            {active.source === 'gitlab' && active.mrIid && active.projectId && (
                              <Button size="small" onClick={() => openMrFromMessage(active)}>查看 MR 变更</Button>
                            )}
                            {active.source === 'gitlab' && active.url ? (
                              <Button size="small" icon={<LinkOutlined />} href={active.url} target="_blank" rel="noreferrer">打开 GitLab</Button>
                            ) : null}
                          </Space>
                        </Flex>

                        {active.source === 'center-notice' ? (
                          activeSharedPlugin ? (
                            <>
                              <Flex className="gl-meta-row" gap={12} wrap align="center">
                                <Typography.Text type="secondary">来源：技术组件中心</Typography.Text>
                                <Typography.Text type="secondary">{activeSharedPlugin.event === 'update' ? '更新人' : '发布人'}：{activeSharedPlugin.sharer || activeSharedPlugin.author || active.author || '—'}</Typography.Text>
                                <Typography.Text type="secondary">发布时间：{fullTimeText(activeSharedPlugin.publishedAt || active.createdAt)}</Typography.Text>
                                <Typography.Text type="secondary">浏览 {Number(active.meta?.viewNums ?? 0)}</Typography.Text>
                                <Typography.Text type="secondary">点赞 {Number(active.meta?.batterNums ?? 0)}</Typography.Text>
                              </Flex>
                              <Space wrap className="gl-action-row">
                                {onOpenPlugins && (
                                  <Button type="primary" icon={<AppstoreOutlined />} onClick={() => onOpenPlugins()}>打开插件面板加载</Button>
                                )}
                                <Button
                                  icon={<CopyOutlined />}
                                  onClick={() => void copyBody([
                                    `【${activeSharedPlugin.event === 'update' ? '插件更新' : '插件发布'}】${activeSharedPlugin.sharer || activeSharedPlugin.author || 'S-BOT 用户'} ${activeSharedPlugin.event === 'update' ? '更新了' : '发布了'}插件「${activeSharedPlugin.name}」v${activeSharedPlugin.version}`,
                                    `插件 ID：${activeSharedPlugin.pluginId}`,
                                    `作者：${activeSharedPlugin.author || '—'}`,
                                    `简介：${activeSharedPlugin.description || '无'}`,
                                    `包含能力：${(activeSharedPlugin.features ?? []).join('、') || '无'}`,
                                    `配置方式：${activeSharedPlugin.configGuide || '—'}`,
                                  ].join('\n'))}
                                >
                                  复制详情
                                </Button>
                              </Space>
                              <SharedPluginCard payload={activeSharedPlugin} />
                            </>
                          ) : activeSharedAgent ? (
                            <>
                              <Flex className="gl-meta-row" gap={12} wrap align="center">
                                <Typography.Text type="secondary">来源：技术组件中心</Typography.Text>
                                <Typography.Text type="secondary">{activeSharedAgent.event === 'version' ? '更新人' : '分享人'}：{activeSharedAgent.actor || activeSharedAgent.sharer || active.author || '—'}</Typography.Text>
                                <Typography.Text type="secondary">发布时间：{fullTimeText(active.createdAt)}</Typography.Text>
                                <Typography.Text type="secondary">浏览 {Number(active.meta?.viewNums ?? 0)}</Typography.Text>
                                <Typography.Text type="secondary">点赞 {Number(active.meta?.batterNums ?? 0)}</Typography.Text>
                                {active.meta?.taskId ? <Tag color="success" className="gl-done-tag">已生成任务</Tag> : null}
                              </Flex>
                              <Space wrap className="gl-action-row">
                                <Button
                                  type="primary"
                                  icon={<CloudDownloadOutlined />}
                                  loading={syncingShared}
                                  onClick={() => void syncSharedAgent(activeSharedAgent)}
                                >
                                  {syncingShared ? '同步中…' : '同步到本地'}
                                </Button>
                                <Button icon={<RobotOutlined />} onClick={() => openNoticeDialog(active, 'interpret')}>让智能体解读</Button>
                                <Button icon={<PlusOutlined />} onClick={() => openNoticeDialog(active, 'task')}>生成任务</Button>
                                <Button icon={<CopyOutlined />} onClick={() => void copyBody(sharedAgentCopyText(activeSharedAgent))}>复制详情</Button>
                                {active.meta?.taskId && active.meta?.taskConversationId && onOpenConversation ? (
                                  <Button onClick={() => onOpenConversation(String(active.meta?.taskConversationId))}>打开任务会话</Button>
                                ) : null}
                              </Space>
                              <SharedAgentCard payload={activeSharedAgent} />
                            </>
                          ) : (
                            <>
                              <Flex className="gl-meta-row" gap={12} wrap align="center">
                                <Typography.Text type="secondary">来源：技术组件中心</Typography.Text>
                                {active.author ? <Typography.Text type="secondary">发布人：{active.author}</Typography.Text> : null}
                                <Typography.Text type="secondary">发布时间：{fullTimeText(active.createdAt)}</Typography.Text>
                                <Typography.Text type="secondary">浏览 {Number(active.meta?.viewNums ?? 0)}</Typography.Text>
                                <Typography.Text type="secondary">点赞 {Number(active.meta?.batterNums ?? 0)}</Typography.Text>
                                {active.meta?.taskId ? <Tag color="success" className="gl-done-tag">已生成任务</Tag> : null}
                              </Flex>
                              <Space wrap className="gl-action-row">
                                <Button type="primary" icon={<RobotOutlined />} onClick={() => openNoticeDialog(active, 'interpret')}>让智能体解读</Button>
                                <Button icon={<PlusOutlined />} onClick={() => openNoticeDialog(active, 'task')}>生成任务</Button>
                                <Button icon={<CopyOutlined />} onClick={() => void copyBody(active.body || active.title)}>复制正文</Button>
                                {active.meta?.taskId && active.meta?.taskConversationId && onOpenConversation ? (
                                  <Button onClick={() => onOpenConversation(String(active.meta?.taskConversationId))}>打开任务会话</Button>
                                ) : null}
                              </Space>
                              <div className="gl-markdown gl-notice-body">
                                <Markdown text={stripSharedAgentMarker(active.body) || '（公告没有正文）'} />
                              </div>
                            </>
                          )
                        ) : active.kind === 'ai-review' ? (
                          <>
                            <Flex className="gl-meta-row" gap={10} wrap align="center">
                              <Tag
                                color={active.result === 'BLOCK' ? 'error' : active.result === 'PASS' ? 'success' : 'default'}
                                className="gl-result-tag"
                              >
                                {active.result === 'BLOCK' ? 'BLOCK · 需修改' : active.result === 'PASS' ? 'PASS · 可通过' : '审查报告'}
                              </Tag>
                              <Typography.Text type="secondary">来源：{String((active.meta as Record<string, unknown> | undefined)?.source === 'gitlab-ci' ? 'GitLab CI' : 'S-BOT')}</Typography.Text>
                              {active.meta?.sourceBranch ? <Typography.Text type="secondary">{String(active.meta.sourceBranch)} → {String(active.meta.targetBranch ?? '')}</Typography.Text> : null}
                              {active.meta?.noteUpdatedAt ? <Typography.Text type="secondary">更新于 {String(active.meta.noteUpdatedAt).slice(0, 16).replace('T', ' ')}</Typography.Text> : null}
                              {active.meta?.taskId ? <Tag color="success" className="gl-done-tag">已生成任务</Tag> : null}
                            </Flex>
                            <div className="gl-markdown">
                              <Markdown text={active.body || '（没有正文）'} onFileRef={(f, l) => openFileRef(f, l, active.projectId)} />
                            </div>
                            <Space wrap className="gl-action-row gl-action-row-end">
                              {active.meta?.taskId ? (
                                <Button
                                  onClick={() => {
                                    const convId = String((active.meta as Record<string, unknown>).taskConversationId ?? '');
                                    if (convId && onOpenConversation) onOpenConversation(convId);
                                  }}
                                >
                                  打开任务会话
                                </Button>
                              ) : (
                                <Button type="primary" icon={<PlusOutlined />} onClick={() => openTaskDialog(active)}>生成任务</Button>
                              )}
                              {active.mrIid && active.projectId && (
                                <Button onClick={() => openMrFromMessage(active)}>查看 MR 变更</Button>
                              )}
                              <Button icon={<LinkOutlined />} href={active.url} target="_blank" rel="noreferrer">打开 GitLab</Button>
                            </Space>
                          </>
                        ) : (
                          <div className="gl-markdown">
                            <Markdown text={active.body || '（没有正文）'} onFileRef={(f, l) => openFileRef(f, l, active.projectId)} />
                          </div>
                        )}
                      </>
                    )}
                  </Card>
                </div>
              </div>
            ),
          },
          {
            key: 'repo',
            label: 'GitLab 仓库',
            children: status && !status.gitlab.configured ? (
              <GitlabNotConfigured />
            ) : status?.gitlab.configured ? (
              <div className="gl-pane gl-repo-pane">
                <div className="gl-repo-layout">
                <div className="gl-repo-side">
                {link && (
                  <Card size="small" className="gl-repo-bound">
                    <Flex align="center" gap={12} wrap>
                      <Flex align="center" gap={8} className="gl-repo-bound-main" wrap>
                        <LinkOutlined />
                        <Typography.Text strong>{link.projectPath}</Typography.Text>
                        <Tag className="gl-soft-tag">分支 {link.branch || '默认'}</Tag>
                      </Flex>
                      <Typography.Text type="secondary" className="gl-repo-session">绑定在「{conversation?.title ?? '当前会话'}」</Typography.Text>
                      <Button
                        size="small"
                        danger
                        onClick={async () => {
                          if (!conversation) return;
                          try {
                            await unbindGitlabRepo(conversation.id);
                            setLink(null);
                            setMr(null);
                            setMrProjectId('');
                            setBranches([]);
                            setCommits([]);
                            setMrs([]);
                            setViewProjectId('');
                            setAllLinks((prev) => prev.filter((l) => l.conversationId !== conversation.id));
                            onToast(`已解绑仓库 ${link.projectPath}`);
                          } catch (e) {
                            onToast(String((e as Error).message ?? e));
                          }
                        }}
                      >
                        解绑
                      </Button>
                    </Flex>
                  </Card>
                )}
                {conversation && (
                  <Card size="small" className="gl-repo-local">
                    <Flex align="center" gap={12} wrap>
                      <div className="gl-repo-local-main">
                        <Typography.Text strong>本地代码目录</Typography.Text>
                        <Typography.Paragraph type="secondary" className="gl-repo-local-path">
                          {workspaceDir ? workspaceDir : '当前会话还没绑定本地代码目录（绑定后审查报告的文件/行号可直接跳到本地代码）'}
                        </Typography.Paragraph>
                        {workspaceDir && link && localGitRemote !== undefined && (() => {
                          if (!localGitRemote) {
                            return (
                              <Typography.Text type="warning" className="gl-repo-remote">
                                <WarningOutlined /> 本地目录未检测到 Git remote，无法自动确认是否对应 {link.projectPath}
                              </Typography.Text>
                            );
                          }
                          const rp = parseGitRemotePath(localGitRemote);
                          const match = rp.toLowerCase() === link.projectPath.toLowerCase();
                          return (
                            <Typography.Text type={match ? 'success' : 'warning'} className="gl-repo-remote">
                              {match ? <CheckCircleOutlined /> : <WarningOutlined />}
                              {match
                                ? ` 本地 remote 已匹配当前绑定仓库（${rp}）`
                                : ` 本地 remote（${rp || localGitRemote}）与当前绑定仓库 ${link.projectPath} 不一致`}
                            </Typography.Text>
                          );
                        })()}
                      </div>
                      {onPickCodeDir && (
                        <Button icon={<FolderOpenOutlined />} onClick={onPickCodeDir}>
                          {workspaceDir ? '换一个目录' : '选择本地目录'}
                        </Button>
                      )}
                    </Flex>
                  </Card>
                )}
                {allLinks.length > 0 && (
                  <div className="gl-section">
                    <Typography.Text type="secondary" className="gl-section-title">所有已绑定仓库（{allLinks.length}）</Typography.Text>
                    <List
                      className="gl-bound-list"
                      dataSource={allLinks}
                      renderItem={(l) => (
                        <List.Item
                          key={l.conversationId}
                          className={`gl-bound-item${l.projectId === viewProjectId ? ' active' : ''}`}
                          actions={[
                            <Button
                              key="mr"
                              size="small"
                              onClick={() => {
                                setViewProjectId(l.projectId);
                                setMr(null);
                                setReport('');
                                setTab('mr');
                              }}
                            >
                              查看 MR
                            </Button>,
                            <Button
                              key="unbind"
                              size="small"
                              onClick={async () => {
                                try {
                                  await unbindGitlabRepo(l.conversationId);
                                  setAllLinks((prev) => prev.filter((x) => x.conversationId !== l.conversationId));
                                  if (conversation?.id === l.conversationId) setLink(null);
                                  if (viewProjectId === l.projectId) {
                                    setViewProjectId('');
                                    setMr(null);
                                    setReport('');
                                  }
                                  onToast(`已解绑 ${l.projectPath}`);
                                } catch (e) {
                                  onToast(String((e as Error).message ?? e));
                                }
                              }}
                            >
                              解绑
                            </Button>,
                          ]}
                        >
                          <List.Item.Meta
                            title={<Typography.Text strong>{l.projectPath}</Typography.Text>}
                            description={`分支 ${l.branch || '默认'} · 会话「${conversations.find((c) => c.id === l.conversationId)?.title ?? l.conversationId}」`}
                          />
                        </List.Item>
                      )}
                    />
                  </div>
                )}
                </div>
                <div className="gl-repo-main">
                <Flex className="gl-search-row" gap={8} wrap>
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="搜索项目（留空列出最近项目）"
                    prefix={<SearchOutlined />}
                    allowClear
                    onPressEnter={runProjectSearch}
                  />
                  <Button type="primary" icon={<SearchOutlined />} onClick={runProjectSearch}>搜索</Button>
                </Flex>
                <div className="gl-project-list">
                  {projects.map((p) => (
                    <Card key={p.id} size="small" className="gl-project-card">
                      <Flex align="center" justify="space-between" gap={12} wrap>
                        <div className="gl-project-main">
                          <Typography.Text strong>{p.path}</Typography.Text>
                          <Typography.Text type="secondary" className="gl-project-sub">默认分支 {p.defaultBranch}</Typography.Text>
                        </div>
                        <Button
                          type="primary"
                          ghost
                          loading={busy === `bind:${p.id}`}
                          onClick={() => void bindProject(p)}
                        >
                          {busy === `bind:${p.id}` ? '绑定中…' : '绑定到当前会话'}
                        </Button>
                      </Flex>
                    </Card>
                  ))}
                  {projects.length === 0 && (
                    <div className="gl-empty-wrap gl-empty-inline">
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="搜索后选择要绑定的项目" />
                    </div>
                  )}
                </div>
                </div>
                </div>
              </div>
            ) : null,
          },
          {
            key: 'commits',
            label: '分支与提交',
            children: status && !status.gitlab.configured ? (
              <GitlabNotConfigured />
            ) : (
              <div className="gl-pane gl-commits-pane">
                {allLinks.length > 1 && (
                  <Flex className="gl-commits-toolbar" gap={10} wrap align="center">
                    <Select
                      className="gl-project-select"
                      value={viewProjectId || undefined}
                      onChange={(v) => { setViewProjectId(v); setMr(null); setReport(''); }}
                      options={allLinks.map((l) => ({ value: l.projectId, label: l.projectPath }))}
                    />
                  </Flex>
                )}
                {!viewProject ? (
                  <div className="gl-empty-wrap">
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="先绑定一个仓库" />
                  </div>
                ) : (
                  <>
                    <Flex className="gl-commits-toolbar" gap={10} wrap align="center">
                      <Select
                        className="gl-branch-select"
                        value={branch || undefined}
                        onChange={(v) => void pickBranch(v)}
                        placeholder="选择分支"
                        options={branches.map((b) => ({ value: b.name, label: `${b.name}${b.default ? '（默认）' : ''}` }))}
                      />
                      <Typography.Text type="secondary">共 {commits.length} 条最近提交</Typography.Text>
                    </Flex>
                    <Card className="gl-commit-card" variant="borderless">
                      <List
                        className="gl-commit-list"
                        dataSource={commits}
                        split={false}
                        locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该分支暂无最近提交" /> }}
                        renderItem={(c) => (
                          <List.Item key={c.id} className="gl-commit-item">
                            <a className="gl-commit-link" href={c.webUrl} target="_blank" rel="noreferrer">
                              <Tag color="blue" className="gl-commit-sha">{c.shortId}</Tag>
                              <span className="gl-commit-title">{c.title}</span>
                              <Typography.Text type="secondary" className="gl-commit-meta">{c.author} · {c.createdAt.slice(0, 10)}</Typography.Text>
                            </a>
                          </List.Item>
                        )}
                      />
                    </Card>
                  </>
                )}
              </div>
            ),
          },
          {
            key: 'mr',
            label: 'MR',
            children: status && !status.gitlab.configured ? (
              <GitlabNotConfigured />
            ) : (
              <div className="gl-pane">
                <div className="gl-split">
                  <Card className="gl-list-card" variant="borderless">
                    {allLinks.length > 1 && (
                      <Select
                        className="gl-project-select gl-mr-project-select"
                        value={viewProjectId || undefined}
                        onChange={(v) => { setViewProjectId(v); setMr(null); setReport(''); }}
                        options={allLinks.map((l) => ({ value: l.projectId, label: l.projectPath }))}
                      />
                    )}
                    {!viewProject ? (
                      <div className="gl-empty-wrap">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="先绑定一个仓库" />
                      </div>
                    ) : mrs.length === 0 ? (
                      <div className="gl-empty-wrap">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有打开的 MR" />
                      </div>
                    ) : (
                      <List
                        className="gl-msg-list"
                        dataSource={mrs}
                        split={false}
                        renderItem={(m) => (
                          <List.Item key={m.iid} className="gl-list-item">
                            <Button
                              type="text"
                              className={`gl-msg-item${mr?.mr.iid === m.iid ? ' active' : ''}`}
                              onClick={() => void openMr(m)}
                            >
                              <span className="gl-msg-kind"><Tag color="blue" className="gl-kind-tag">!{m.iid}</Tag></span>
                              <span className="gl-msg-main">
                                <span className="gl-msg-title">{m.title}</span>
                                <span className="gl-msg-meta">{m.author} · {m.sourceBranch} → {m.targetBranch}</span>
                              </span>
                            </Button>
                          </List.Item>
                        )}
                      />
                    )}
                  </Card>

                  <Card className="gl-detail-card" variant="borderless">
                    {!mr ? (
                      <div className="gl-empty-wrap">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选一个 MR 查看变更" />
                      </div>
                    ) : (
                      <>
                        <Flex className="gl-detail-head" justify="space-between" align="flex-start" gap={12} wrap>
                          <Typography.Title level={5} className="gl-detail-title">
                            <Tag color="blue" className="gl-kind-tag">!{mr.mr.iid}</Tag>
                            <span>{mr.mr.title}</span>
                          </Typography.Title>
                          <Button size="small" icon={<LinkOutlined />} href={mr.mr.webUrl} target="_blank" rel="noreferrer">打开 MR</Button>
                        </Flex>
                        <Typography.Paragraph type="secondary" className="gl-mr-meta">
                          {mr.mr.author} · {mr.mr.sourceBranch} → {mr.mr.targetBranch} · {mr.files.length} 个文件
                        </Typography.Paragraph>
                        <List
                          className="gl-file-list"
                          size="small"
                          dataSource={mr.files.slice(0, 12)}
                          locale={{ emptyText: null }}
                          renderItem={(f) => (
                            <List.Item key={f.newPath} className="gl-file-item">
                              <Typography.Text code className="gl-file-path">{f.newPath}</Typography.Text>
                              <Tag
                                color={f.newFile ? 'success' : f.deletedFile ? 'error' : 'processing'}
                                className="gl-file-tag"
                              >
                                {f.newFile ? '新增' : f.deletedFile ? '删除' : '修改'}
                              </Tag>
                            </List.Item>
                          )}
                        />
                        {mr.files.length > 12 && (
                          <Typography.Text type="secondary" className="gl-files-more">还有 {mr.files.length - 12} 个文件…</Typography.Text>
                        )}
                        <Space wrap className="gl-action-row gl-review-actions">
                          <Button
                            type="primary"
                            icon={<RobotOutlined />}
                            loading={busy === 'review'}
                            onClick={() => void runReview()}
                          >
                            {busy === 'review' ? '审查中…' : '自动审查并回写'}
                          </Button>
                          <Button
                            loading={busy === 'status:success'}
                            disabled={busy === 'status:failed'}
                            onClick={() => void sendStatus('success')}
                          >
                            回写测试通过
                          </Button>
                          <Button
                            loading={busy === 'status:failed'}
                            disabled={busy === 'status:success'}
                            onClick={() => void sendStatus('failed')}
                          >
                            回写测试失败
                          </Button>
                          <Select
                            className="gl-task-select"
                            value={undefined}
                            placeholder="关联任务…"
                            showSearch
                            optionFilterProp="label"
                            onChange={(v) => { if (v) void associateTask(v); }}
                            options={tasks.filter((t) => t.status !== 'done').map((t) => ({ value: t.id, label: t.title }))}
                          />
                        </Space>
                        {report && (
                          <div className="gl-report">
                            <Flex align="baseline" gap={10} className="gl-report-head">
                              <Typography.Text strong>审查报告</Typography.Text>
                              <Typography.Text type="secondary">{reportMeta}</Typography.Text>
                            </Flex>
                            <div className="gl-markdown gl-review-md">
                              <Markdown text={report} onFileRef={(f, l) => openFileRef(f, l, mrProjectId || link?.projectId)} />
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </Card>
                </div>
              </div>
            ),
          },
        ]}
      />

      <Modal
        open={!!taskDialog}
        centered
        width={680}
        destroyOnHidden
        className="gl-task-modal"
        title={
          taskDialog
            ? taskDialog.source === 'center-notice'
              ? (taskDialog.mode === 'interpret' ? '让智能体解读公告' : '生成公告任务')
              : '生成任务'
            : ''
        }
        onCancel={() => { if (!taskDialog?.busy) setTaskDialog(null); }}
        footer={taskDialog ? (
          <Flex justify="flex-end" gap={8}>
            <Button disabled={taskDialog.busy} onClick={() => setTaskDialog(null)}>取消</Button>
            <Button
              type="primary"
              loading={taskDialog.busy}
              disabled={!taskDialog.title.trim()}
              onClick={() => void submitTask()}
            >
              {taskDialog.busy
                ? '处理中…'
                : taskDialog.source === 'center-notice' && taskDialog.mode === 'interpret'
                  ? '开始解读'
                  : '生成任务'}
            </Button>
          </Flex>
        ) : null}
      >
        {taskDialog && (
          <Form layout="vertical" className="gl-task-form">
            <Alert
              type="info"
              showIcon
              className="gl-task-tip"
              title={
                taskDialog.source === 'center-notice'
                  ? (taskDialog.mode === 'interpret'
                    ? '会创建一条解读任务并派发给智能体，解读结果可在智能体私聊或任务列表里查看。'
                    : '任务会关联当前会话并派发给智能体，之后走现有任务流程。')
                  : '任务会挂到绑定会话，并默认指派该会话里的智能体，之后走现有任务流程。'
              }
            />
            <Form.Item label="标题" required>
              <Input
                value={taskDialog.title}
                onChange={(e) => setTaskDialog({ ...taskDialog, title: e.target.value })}
              />
            </Form.Item>
            <Form.Item label="描述">
              <Input.TextArea
                rows={9}
                value={taskDialog.description}
                onChange={(e) => setTaskDialog({ ...taskDialog, description: e.target.value })}
              />
            </Form.Item>
            <Flex gap={12} wrap>
              <Form.Item label="优先级" className="gl-task-field gl-task-field-priority">
                <Select
                  value={taskDialog.priority}
                  onChange={(v) => setTaskDialog({ ...taskDialog, priority: v as 'high' | 'mid' | 'low' })}
                  options={[
                    { value: 'high', label: '高' },
                    { value: 'mid', label: '中' },
                    { value: 'low', label: '低' },
                  ]}
                />
              </Form.Item>
              <Form.Item label="指派智能体" className="gl-task-field gl-task-field-assignee">
                <Select
                  value={taskDialog.assigneeId}
                  onChange={(v) => setTaskDialog({ ...taskDialog, assigneeId: v })}
                  options={[
                    {
                      value: '',
                      label: taskDialog.source === 'center-notice' ? '自动（当前会话或默认智能体）' : '自动（绑定会话里的智能体）',
                    },
                    ...agents.map((a) => ({ value: a.id, label: a.name })),
                  ]}
                />
              </Form.Item>
            </Flex>
            <Typography.Text type="secondary" className="gl-task-hint">
              {taskDialog.source === 'center-notice'
                ? (taskDialog.conversationId ? '会话：当前打开的会话' : '会话：未打开（会自动选择默认智能体执行）')
                : (taskDialog.conversationId ? '会话：已绑定到该仓库的会话' : '会话：未绑定（只生成任务，不进会话）')}
            </Typography.Text>
          </Form>
        )}
      </Modal>
    </div>
  );
}

function messageKindTag(m: UnifiedMessage): ReactNode {
  if (m.source === 'center-notice') {
    const shared = parseSharedAgentNotice(m.body);
    const sharedPlugin = !shared ? parseSharedPluginNotice(m.body) : null;
    if (m.pinned) return <Tag color="error" className="gl-kind-tag">置顶</Tag>;
    if (shared) return <Tag color="purple" className="gl-kind-tag">{shared.event === 'version' ? '版本' : '智能体'}</Tag>;
    if (sharedPlugin) return <Tag color="blue" className="gl-kind-tag">{sharedPlugin.event === 'update' ? '插件更新' : '插件'}</Tag>;
    return <Tag color="gold" className="gl-kind-tag">公告</Tag>;
  }
  if (m.kind === 'review' || m.kind === 'ai-review') return <Tag color="success" className="gl-kind-tag">评审</Tag>;
  if (m.kind === 'test') return <Tag color="warning" className="gl-kind-tag">测试</Tag>;
  return <Tag className="gl-kind-tag">MR</Tag>;
}

function GitlabNotConfigured() {
  return (
    <div className="gl-pane">
      <div className="gl-empty-wrap">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={(
            <div className="gl-empty-copy">
              <Typography.Title level={5}>GitLab 还没有配置</Typography.Title>
              <Typography.Paragraph type="secondary">
                去「设置 → GitLab」填地址和 Access Token，然后回来绑定仓库。消息中心的中心公告仍可正常查看。
              </Typography.Paragraph>
            </div>
          )}
        />
      </div>
    </div>
  );
}

function SharedPluginCard({ payload }: { payload: SharedPluginNoticePayload }) {
  const isUpdate = payload.event === 'update';
  const who = payload.sharer || payload.author || '—';
  const tags = payload.tags ?? [];
  const features = payload.features ?? [];
  return (
    <Card size="small" className="gl-shared-card">
      <Flex align="center" gap={11} wrap className="gl-shared-head">
        <Avatar shape="square" size={44} icon={<AppstoreOutlined />} className="gl-shared-avatar" />
        <div className="gl-shared-title-main">
          <Flex align="center" gap={8} wrap>
            <Typography.Title level={5} className="gl-shared-name">{payload.name || payload.pluginId}</Typography.Title>
            <Tag color="blue" className="gl-shared-badge">{isUpdate ? '插件更新' : '插件发布'}</Tag>
          </Flex>
          <Typography.Text type="secondary">v{payload.version || '1.0.0'} · {payload.pluginId}</Typography.Text>
        </div>
        <Typography.Text type="secondary" className="gl-shared-sharer">{isUpdate ? '更新人' : '发布人'} <b>{who}</b></Typography.Text>
      </Flex>
      {payload.description ? (
        <Typography.Paragraph className="gl-shared-desc">{payload.description}</Typography.Paragraph>
      ) : null}
      <Descriptions
        size="small"
        column={2}
        className="gl-shared-desc-table"
        items={[
          { key: 'author', label: '作者', children: payload.author || '—' },
          { key: 'terminal', label: '所属终端', children: payload.terminalName || '—' },
          { key: 'id', label: '插件 ID', children: payload.pluginId || '—' },
          { key: 'version', label: '版本', children: payload.version || '1.0.0' },
        ]}
      />
      {tags.length > 0 && (
        <Flex className="gl-shared-tags" align="center" gap={6} wrap>
          <Typography.Text type="secondary" className="gl-shared-tags-label">标签</Typography.Text>
          {tags.map((t, i) => <Tag key={`${t}-${i}`} className="gl-soft-tag">{t}</Tag>)}
        </Flex>
      )}
      {features.length > 0 && (
        <div className="gl-shared-section">
          <Typography.Text type="secondary" className="gl-shared-section-label">包含能力</Typography.Text>
          <List
            className="gl-feature-list"
            dataSource={features}
            split={false}
            renderItem={(f, i) => <List.Item key={`${f}-${i}`}>{f}</List.Item>}
          />
        </div>
      )}
      {payload.configGuide ? (
        <div className="gl-sa-prompt-wrap">
          <div className="gl-sa-section-title">配置方式</div>
          <div className="gl-markdown gl-sa-md"><Markdown text={payload.configGuide} /></div>
        </div>
      ) : null}
      {payload.readme ? (
        <div className="gl-sa-prompt-wrap">
          <div className="gl-sa-section-title">插件详情</div>
          <div className="gl-markdown gl-sa-md"><Markdown text={payload.readme} /></div>
        </div>
      ) : null}
    </Card>
  );
}

function sharedAgentCopyText(p: SharedAgentNoticePayload): string {
  const a = p.agent ?? {};
  const isVersion = p.event === 'version';
  const who = p.actor || p.sharer || 'S-BOT 用户';
  const ver = p.version || a.version || '1.0.0';
  return [
    isVersion
      ? `【智能体版本更新】${who} 更新了智能体「${a.name || ''}」v${ver}`
      : `【智能体共享】${who} 分享了智能体「${a.name || ''}」`,
    isVersion ? `更新人：${who}` : `分享人：${who}`,
    `所属终端：${p.terminalName || '—'}`,
    ...(isVersion ? [
      `版本变更：${p.fromVersion ? `v${p.fromVersion} → ` : ''}v${ver}`,
      `更新说明：${p.note || '发布新版本'}`,
    ] : []),
    `岗位/角色：${a.role || '—'}`,
    `负责人：${a.owner || p.sharer || '—'}`,
    `简介：${a.description || '无'}`,
    `模型：${a.model || '未绑定'}`,
    `版本：${ver}`,
    `分组：${a.group || '—'}`,
    `可用工具：${(a.tools ?? []).join('、') || '无'}`,
    `绑定技能：${(a.skills ?? []).join('、') || '无'}`,
    `关联知识库：${(a.kbIds ?? []).join('、') || '无'}`,
    `标签：${(a.tags ?? []).join('、') || '无'}`,
    a.systemPrompt ? `系统提示词：\n${a.systemPrompt}` : '',
  ].filter(Boolean).join('\n');
}

function SharedAgentCard({ payload }: { payload: SharedAgentNoticePayload }) {
  const agent = payload.agent ?? {};
  const isVersion = payload.event === 'version';
  const color = agent.color || '#5B8CFF';
  const initial = agent.initial || (agent.name || '智').slice(0, 1);
  const who = payload.actor || payload.sharer || '—';
  const ver = payload.version || agent.version || '1.0.0';
  const tags = agent.tags ?? [];
  const skills = agent.skills ?? [];
  const kbIds = agent.kbIds ?? [];
  const tools = agent.tools ?? [];
  return (
    <Card size="small" className="gl-shared-card">
      <Flex align="center" gap={11} wrap className="gl-shared-head">
        <Avatar
          shape="square"
          size={44}
          src={agent.avatar || undefined}
          className="gl-shared-avatar agent"
          style={{ background: `${color}22`, border: `2px solid ${color}`, color }}
        >
          {initial}
        </Avatar>
        <div className="gl-shared-title-main">
          <Flex align="center" gap={8} wrap>
            <Typography.Title level={5} className="gl-shared-name">{agent.name || '未命名智能体'}</Typography.Title>
            <Tag color="blue" className="gl-shared-badge">{isVersion ? '版本更新' : '智能体分享'}</Tag>
          </Flex>
          <Typography.Text type="secondary">{agent.role || '—'}</Typography.Text>
        </div>
        <Typography.Text type="secondary" className="gl-shared-sharer">{isVersion ? '更新人' : '分享人'} <b>{who}</b></Typography.Text>
      </Flex>
      {isVersion ? (
        <Flex align="center" gap={9} wrap className="gl-sa-version">
          <b>v{payload.fromVersion ? `${payload.fromVersion} → ` : ''}v{ver}</b>
          <span>{payload.note || '发布新版本'}</span>
        </Flex>
      ) : null}
      {agent.description ? (
        <Typography.Paragraph className="gl-shared-desc">{agent.description}</Typography.Paragraph>
      ) : null}
      <Descriptions
        size="small"
        column={2}
        className="gl-shared-desc-table"
        items={[
          { key: 'owner', label: '负责人', children: agent.owner || payload.sharer || '—' },
          { key: 'terminal', label: '所属终端', children: payload.terminalName || '—' },
          { key: 'model', label: '模型', children: agent.model || '未绑定' },
          { key: 'version', label: '版本', children: agent.version || '1.0.0' },
          { key: 'group', label: '分组', children: agent.group || '—' },
          { key: 'tools', label: '可用工具', children: tools.length ? tools.join('、') : '无' },
        ]}
      />
      <div className="gl-sa-lists">
        <div>
          <span>绑定技能</span>
          {skills.length ? skills.map((s, i) => <Tag key={`${s}-${i}`} className="gl-soft-tag">{s}</Tag>) : <em>无</em>}
        </div>
        <div>
          <span>关联知识库</span>
          {kbIds.length ? kbIds.map((s, i) => <Tag key={`${s}-${i}`} className="gl-soft-tag">{s}</Tag>) : <em>无</em>}
        </div>
        <div>
          <span>标签</span>
          {tags.length ? tags.map((s, i) => <Tag key={`${s}-${i}`} className="gl-soft-tag">{s}</Tag>) : <em>无</em>}
        </div>
      </div>
      {agent.systemPrompt ? (
        <div className="gl-sa-prompt-wrap">
          <div className="gl-sa-section-title">系统提示词（节选）</div>
          <div className="gl-markdown gl-sa-md"><Markdown text={agent.systemPrompt} /></div>
        </div>
      ) : null}
    </Card>
  );
}
