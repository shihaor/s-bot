import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Task } from '@sbot/shared';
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

export function GitLabPage({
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
}: {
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
}) {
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

  return (
    <div className="page gl-page">
      <div className="gl-head">
        <div>
          <h2>消息中心</h2>
          <p>
            GitLab：{status ? (status.gitlab.configured ? (status.gitlab.baseUrl || '已配置') : '未配置') : '…'}
            {' · '}中心公告：{status?.center.url || '…'}
            {status?.center.lastSyncAt ? ` · 上次公告同步 ${fullTimeText(status.center.lastSyncAt)}` : ' · 公告尚未同步'}
            {conversation ? ` · 当前会话：${conversation.title}` : ''}
          </p>
          {status?.center.lastError ? (
            <p className="gl-sync-warn">⚠ 公告同步失败：{status.center.lastError}（已保留本地缓存，可稍后点「立即刷新」重试）</p>
          ) : null}
        </div>
        <div className="gl-actions">
          <button className="btn" disabled={busy === 'sync'} onClick={() => void doSync()}>{busy === 'sync' ? '刷新中…' : '立即刷新'}</button>
          <button
            className="btn"
            onClick={() => {
              void readMessages({ all: true }).then(() => {
                setMessages((p) => p.map((m) => ({ ...m, unread: false })));
                unreadRef.current?.(0);
                void fetchMessageStatus().then(setStatus).catch(() => { /* ignore */ });
              });
            }}
          >
            全部已读
          </button>
        </div>
      </div>

      <div className="gl-tabs">
        <button className={tab === 'notify' ? 'on' : ''} onClick={() => setTab('notify')}>消息 {unread ? <b>{unread}</b> : null}</button>
        <button className={tab === 'repo' ? 'on' : ''} onClick={() => setTab('repo')}>GitLab 仓库</button>
        <button className={tab === 'commits' ? 'on' : ''} onClick={() => setTab('commits')}>分支与提交</button>
        <button className={tab === 'mr' ? 'on' : ''} onClick={() => setTab('mr')}>MR</button>
      </div>

      {tab === 'notify' && (
        <>
          <div className="gl-source-filter">
            <button className={msgSource === 'all' ? 'on' : ''} onClick={() => setMsgSource('all')}>全部 <span>{sourceCounts.all}</span></button>
            <button className={msgSource === 'gitlab' ? 'on' : ''} onClick={() => setMsgSource('gitlab')}>GitLab <span>{sourceCounts.gitlab}</span></button>
            <button className={msgSource === 'center-notice' ? 'on' : ''} onClick={() => setMsgSource('center-notice')}>中心公告 <span>{sourceCounts['center-notice']}</span></button>
          </div>
          <div className="gl-split">
          <div className="gl-list">
            {visibleMessages.length === 0 && (
              <div className="mt-empty">
                {messages.length === 0
                  ? '还没有消息。绑定 GitLab 仓库后同步 MR，或等待技术组件中心发布公告。'
                  : msgSource === 'center-notice'
                    ? '中心公告暂时为空，可点右上角「立即刷新」。'
                    : '当前来源没有消息。'}
              </div>
            )}
            {visibleMessages.map((m) => {
              const shared = m.source === 'center-notice' ? parseSharedAgentNotice(m.body) : null;
              const sharedPlugin = m.source === 'center-notice' && !shared ? parseSharedPluginNotice(m.body) : null;
              return (
              <button key={m.id} className={`gl-item ${m.unread ? 'unread' : ''} ${activeMsg === m.id ? 'on' : ''}`} onClick={() => void openMsg(m)}>
                {m.source === 'center-notice' ? (
                  <span className={`gl-kind notice${m.pinned ? ' pinned' : ''}${(shared || sharedPlugin) ? ' shared' : ''}`}>{m.pinned ? '置顶' : shared ? (shared.event === 'version' ? '版本' : '智能体') : sharedPlugin ? (sharedPlugin.event === 'update' ? '插件更新' : '插件') : '公告'}</span>
                ) : (
                  <span className={`gl-kind ${m.kind}`}>{m.kind === 'review' || m.kind === 'ai-review' ? '评审' : m.kind === 'test' ? '测试' : 'MR'}</span>
                )}
                <span className="gl-item-main">
                  <span className="t">
                    {m.source === 'gitlab' && m.kind === 'ai-review' && (
                      <span className={`gl-result ${String(m.result || '').toLowerCase()}`}>
                        {m.result === 'BLOCK' ? 'BLOCK' : m.result === 'PASS' ? 'PASS' : '报告'}
                      </span>
                    )}
                    {m.title}
                  </span>
                  {m.source === 'center-notice' && m.summary ? <span className="s gl-item-summary">{m.summary}</span> : null}
                  <span className="s">
                    {timeText(m.createdAt)}
                    {m.source === 'center-notice'
                      ? ` · ${shared?.actor || shared?.sharer || sharedPlugin?.sharer || m.author || '技术组件中心'}`
                      : (m.projectName ? ` · ${m.projectName}` : '')}
                  </span>
                </span>
                {m.unread && <i className="dot" />}
              </button>
              );
            })}
          </div>
          <div className="gl-detail">
            {!active ? (
              <div className="mt-empty">选一条消息查看详情</div>
            ) : (
              <>
                <div className="gl-detail-head">
                  <h3>
                    {active.source === 'center-notice' && active.pinned ? <span className="gl-pin">置顶</span> : null}
                    {active.title}
                  </h3>
                  <div className="gl-detail-actions">
                    {active.source === 'gitlab' && active.mrIid && active.projectId && (
                      <button
                        className="btn"
                        onClick={() => {
                          setTab('mr');
                          const found = link && link.projectId === active.projectId ? mrs.find((m) => m.iid === active.mrIid) : null;
                          if (found) void openMr(found);
                          else void openMr({
                            iid: active.mrIid!,
                            title: active.title,
                            state: 'opened',
                            author: '',
                            sourceBranch: String((active.meta as Record<string, unknown> | undefined)?.sourceBranch ?? ''),
                            targetBranch: String((active.meta as Record<string, unknown> | undefined)?.targetBranch ?? ''),
                            webUrl: active.url,
                            updatedAt: '',
                            sha: String((active.meta as Record<string, unknown> | undefined)?.sha ?? ''),
                            draft: false,
                          }, active.projectId);
                        }}
                      >
                        查看 MR 变更
                      </button>
                    )}
                    {active.source === 'gitlab' && active.url ? (
                      <a className="btn" href={active.url} target="_blank" rel="noreferrer">打开 GitLab</a>
                    ) : null}
                  </div>
                </div>
                {active.source === 'center-notice' ? (
                  activeSharedPlugin ? (
                    <>
                      <div className="gl-notice-meta">
                        <span>来源：技术组件中心</span>
                        <span>{activeSharedPlugin.event === 'update' ? '更新人' : '发布人'}：{activeSharedPlugin.sharer || activeSharedPlugin.author || active.author || '—'}</span>
                        <span>发布时间：{fullTimeText(activeSharedPlugin.publishedAt || active.createdAt)}</span>
                        <span>浏览 {Number(active.meta?.viewNums ?? 0)}</span>
                        <span>点赞 {Number(active.meta?.batterNums ?? 0)}</span>
                      </div>
                      <div className="gl-notice-actions">
                        {onOpenPlugins && (
                          <button className="btn primary" onClick={() => onOpenPlugins()}>打开插件面板加载</button>
                        )}
                        <button
                          className="btn"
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
                        </button>
                      </div>
                      <SharedPluginCard payload={activeSharedPlugin} />
                    </>
                  ) : activeSharedAgent ? (
                    <>
                      <div className="gl-notice-meta">
                        <span>来源：技术组件中心</span>
                        <span>{activeSharedAgent.event === 'version' ? '更新人' : '分享人'}：{activeSharedAgent.actor || activeSharedAgent.sharer || active.author || '—'}</span>
                        <span>发布时间：{fullTimeText(active.createdAt)}</span>
                        <span>浏览 {Number(active.meta?.viewNums ?? 0)}</span>
                        <span>点赞 {Number(active.meta?.batterNums ?? 0)}</span>
                        {active.meta?.taskId ? <span className="ok">已生成任务</span> : null}
                      </div>
                      <div className="gl-notice-actions">
                        <button className="btn primary" disabled={syncingShared} onClick={() => void syncSharedAgent(activeSharedAgent)}>
                          {syncingShared ? '同步中…' : '同步到本地'}
                        </button>
                        <button className="btn" onClick={() => openNoticeDialog(active, 'interpret')}>让智能体解读</button>
                        <button className="btn" onClick={() => openNoticeDialog(active, 'task')}>生成任务</button>
                        <button className="btn" onClick={() => void copyBody(sharedAgentCopyText(activeSharedAgent))}>复制详情</button>
                        {active.meta?.taskId && active.meta?.taskConversationId && onOpenConversation ? (
                          <button className="btn" onClick={() => onOpenConversation(String(active.meta?.taskConversationId))}>打开任务会话</button>
                        ) : null}
                      </div>
                      <SharedAgentCard payload={activeSharedAgent} />
                    </>
                  ) : (
                    <>
                      <div className="gl-notice-meta">
                        <span>来源：技术组件中心</span>
                        {active.author ? <span>发布人：{active.author}</span> : null}
                        <span>发布时间：{fullTimeText(active.createdAt)}</span>
                        <span>浏览 {Number(active.meta?.viewNums ?? 0)}</span>
                        <span>点赞 {Number(active.meta?.batterNums ?? 0)}</span>
                        {active.meta?.taskId ? <span className="ok">已生成任务</span> : null}
                      </div>
                      <div className="gl-notice-actions">
                        <button className="btn primary" onClick={() => openNoticeDialog(active, 'interpret')}>让智能体解读</button>
                        <button className="btn" onClick={() => openNoticeDialog(active, 'task')}>生成任务</button>
                        <button className="btn" onClick={() => void copyBody(active.body || active.title)}>复制正文</button>
                        {active.meta?.taskId && active.meta?.taskConversationId && onOpenConversation ? (
                          <button className="btn" onClick={() => onOpenConversation(String(active.meta?.taskConversationId))}>打开任务会话</button>
                        ) : null}
                      </div>
                      <div className="gl-markdown gl-notice-body">
                        <Markdown text={stripSharedAgentMarker(active.body) || '（公告没有正文）'} />
                      </div>
                    </>
                  )
                ) : active.kind === 'ai-review' ? (
                <>
                  <div className="gl-review-meta">
                    <span className={`gl-result ${String(active.result || '').toLowerCase()}`}>
                      {active.result === 'BLOCK' ? 'BLOCK · 需修改' : active.result === 'PASS' ? 'PASS · 可通过' : '审查报告'}
                    </span>
                    <span>来源：{String((active.meta as Record<string, unknown> | undefined)?.source === 'gitlab-ci' ? 'GitLab CI' : 'S-BOT')}</span>
                    {active.meta?.sourceBranch ? <span>{String(active.meta.sourceBranch)} → {String(active.meta.targetBranch ?? '')}</span> : null}
                    {active.meta?.noteUpdatedAt ? <span>更新于 {String(active.meta.noteUpdatedAt).slice(0, 16).replace('T', ' ')}</span> : null}
                    {active.meta?.taskId ? <span className="ok">已生成任务</span> : null}
                  </div>
                  <div className="gl-markdown"><Markdown text={active.body || '（没有正文）'} onFileRef={(f, l) => openFileRef(f, l, active.projectId)} /></div>
                  <div className="gl-review-actions">
                    {active.meta?.taskId ? (
                      <button
                        className="btn"
                        onClick={() => {
                          const convId = String((active.meta as Record<string, unknown>).taskConversationId ?? '');
                          if (convId && onOpenConversation) onOpenConversation(convId);
                        }}
                      >
                        打开任务会话
                      </button>
                    ) : (
                      <button className="btn primary" onClick={() => openTaskDialog(active)}>生成任务</button>
                    )}
                    {active.mrIid && active.projectId && (
                      <button
                        className="btn"
                        onClick={() => {
                          setTab('mr');
                          const found = link && link.projectId === active.projectId ? mrs.find((m) => m.iid === active.mrIid) : null;
                          if (found) void openMr(found);
                          else void openMr({
                            iid: active.mrIid!,
                            title: active.title,
                            state: 'opened',
                            author: '',
                            sourceBranch: String((active.meta as Record<string, unknown> | undefined)?.sourceBranch ?? ''),
                            targetBranch: String((active.meta as Record<string, unknown> | undefined)?.targetBranch ?? ''),
                            webUrl: active.url,
                            updatedAt: '',
                            sha: String((active.meta as Record<string, unknown> | undefined)?.sha ?? ''),
                            draft: false,
                          }, active.projectId);
                        }}
                      >
                        查看 MR 变更
                      </button>
                    )}
                    <a className="btn" href={active.url} target="_blank" rel="noreferrer">打开 GitLab</a>
                  </div>
                </>
              ) : (
                <div className="gl-markdown">
                  <Markdown text={active.body || '（没有正文）'} onFileRef={(f, l) => openFileRef(f, l, active.projectId)} />
                </div>
              )}
              </>
            )}
          </div>
        </div>
        </>
      )}

      {tab !== 'notify' && status && !status.gitlab.configured && (
        <div className="gl-empty">
          <h2>GitLab 还没有配置</h2>
          <p>去「设置 → GitLab」填地址和 Access Token，然后回来绑定仓库。消息中心的中心公告仍可正常查看。</p>
        </div>
      )}

      {tab === 'repo' && status?.gitlab.configured && (
        <div className="gl-repo">
          {link && (
            <div className="gl-link">
              <b>{link.projectPath}</b>
              <span>分支 {link.branch || '默认'}</span>
              <span style={{ marginLeft: 'auto' }}>绑定在「{conversation?.title ?? '当前会话'}」</span>
              <button
                className="btn"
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
              </button>
            </div>
          )}
          {conversation && (
            <div className="gl-link" style={{ background: 'transparent', borderColor: 'var(--border-soft)' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <b>本地代码目录</b>
                <div className="sub" style={{ margin: '2px 0 0', wordBreak: 'break-all' }}>
                  {workspaceDir ? workspaceDir : '当前会话还没绑定本地代码目录（绑定后审查报告的文件/行号可直接跳到本地代码）'}
                </div>
                {workspaceDir && link && localGitRemote !== undefined && (() => {
                  if (!localGitRemote) {
                    return (
                      <div className="sub" style={{ margin: '2px 0 0', color: '#e8b45a' }}>
                        ⚠ 本地目录未检测到 Git remote，无法自动确认是否对应 {link.projectPath}
                      </div>
                    );
                  }
                  const rp = parseGitRemotePath(localGitRemote);
                  const match = rp.toLowerCase() === link.projectPath.toLowerCase();
                  return (
                    <div className="sub" style={{ margin: '2px 0 0', color: match ? '#3ddc97' : '#e8b45a' }}>
                      {match
                        ? `✓ 本地 remote 已匹配当前绑定仓库（${rp}）`
                        : `⚠ 本地 remote（${rp || localGitRemote}）与当前绑定仓库 ${link.projectPath} 不一致`}
                    </div>
                  );
                })()}
              </div>
              {onPickCodeDir && (
                <button className="btn" style={{ marginLeft: 'auto', flex: '0 0 auto' }} onClick={onPickCodeDir}>
                  {workspaceDir ? '换一个目录' : '选择本地目录'}
                </button>
              )}
            </div>
          )}
          {allLinks.length > 0 && (
            <div className="gl-projects">
              <div className="sub" style={{ margin: '2px 0 2px' }}>所有已绑定仓库（{allLinks.length}）</div>
              {allLinks.map((l) => (
                <div key={l.conversationId} className={`gl-project ${l.projectId === viewProjectId ? 'on' : ''}`}>
                  <div>
                    <b>{l.projectPath}</b>
                    <span>
                      分支 {l.branch || '默认'} · 会话「{conversations.find((c) => c.id === l.conversationId)?.title ?? l.conversationId}」
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      className="btn"
                      onClick={() => {
                        setViewProjectId(l.projectId);
                        setMr(null);
                        setReport('');
                        setTab('mr');
                      }}
                    >
                      查看 MR
                    </button>
                    <button
                      className="btn"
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
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="gl-search">
            <input className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="搜索项目（留空列出最近项目）" />
            <button
              className="btn primary"
              onClick={() => void searchGitlabProjects(search).then(setProjects).catch((e) => onToast(String(e.message ?? e)))}
            >
              搜索
            </button>
          </div>
          <div className="gl-projects">
            {projects.map((p) => (
              <div key={p.id} className="gl-project">
                <div>
                  <b>{p.path}</b>
                  <span>默认分支 {p.defaultBranch}</span>
                </div>
                <button className="btn" disabled={busy === `bind:${p.id}`} onClick={() => void bindProject(p)}>
                  {busy === `bind:${p.id}` ? '绑定中…' : '绑定到当前会话'}
                </button>
              </div>
            ))}
            {projects.length === 0 && <div className="mt-empty">搜索后选择要绑定的项目</div>}
          </div>
        </div>
      )}

      {tab === 'commits' && status?.gitlab.configured && (
        <div className="gl-commits">
          {allLinks.length > 1 && (
            <div className="gl-branch" style={{ marginBottom: 8 }}>
              <select
                className="input"
                value={viewProjectId}
                onChange={(e) => { setViewProjectId(e.target.value); setMr(null); setReport(''); }}
              >
                {allLinks.map((l) => <option key={l.conversationId} value={l.projectId}>{l.projectPath}</option>)}
              </select>
            </div>
          )}
          {!viewProject ? <div className="mt-empty">先绑定一个仓库</div> : (
            <>
              <div className="gl-branch">
                <select className="input" value={branch} onChange={(e) => void pickBranch(e.target.value)}>
                  {branches.map((b) => <option key={b.name} value={b.name}>{b.name}{b.default ? '（默认）' : ''}</option>)}
                </select>
                <span className="sub">共 {commits.length} 条最近提交</span>
              </div>
              <div className="gl-commit-list">
                {commits.map((c) => (
                  <a key={c.id} className="gl-commit" href={c.webUrl} target="_blank" rel="noreferrer">
                    <code>{c.shortId}</code>
                    <span className="t">{c.title}</span>
                    <span className="s">{c.author} · {c.createdAt.slice(0, 10)}</span>
                  </a>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'mr' && status?.gitlab.configured && (
        <div className="gl-split">
          <div className="gl-list">
            {allLinks.length > 1 && (
              <select
                className="input"
                style={{ marginBottom: 8 }}
                value={viewProjectId}
                onChange={(e) => { setViewProjectId(e.target.value); setMr(null); setReport(''); }}
              >
                {allLinks.map((l) => <option key={l.conversationId} value={l.projectId}>{l.projectPath}</option>)}
              </select>
            )}
            {!viewProject && <div className="mt-empty">先绑定一个仓库</div>}
            {mrs.map((m) => (
              <button key={m.iid} className={`gl-item ${mr?.mr.iid === m.iid ? 'on' : ''}`} onClick={() => void openMr(m)}>
                <span className="gl-kind">!{m.iid}</span>
                <span className="gl-item-main">
                  <span className="t">{m.title}</span>
                  <span className="s">{m.author} · {m.sourceBranch} → {m.targetBranch}</span>
                </span>
              </button>
            ))}
            {viewProject && mrs.length === 0 && <div className="mt-empty">没有打开的 MR</div>}
          </div>
          <div className="gl-detail">
            {!mr ? <div className="mt-empty">选一个 MR 查看变更</div> : (
              <>
                <div className="gl-detail-head">
                  <h3>!{mr.mr.iid} {mr.mr.title}</h3>
                  <a className="btn" href={mr.mr.webUrl} target="_blank" rel="noreferrer">打开 MR</a>
                </div>
                <div className="gl-mr-meta">{mr.mr.author} · {mr.mr.sourceBranch} → {mr.mr.targetBranch} · {mr.files.length} 个文件</div>
                <div className="gl-files">
                  {mr.files.slice(0, 12).map((f) => (
                    <div key={f.newPath} className="gl-file">
                      <code>{f.newPath}</code>
                      <span>{f.newFile ? '新增' : f.deletedFile ? '删除' : '修改'}</span>
                    </div>
                  ))}
                  {mr.files.length > 12 && <div className="sub">还有 {mr.files.length - 12} 个文件…</div>}
                </div>
                <div className="gl-review-actions">
                  <button className="btn primary" disabled={busy === 'review'} onClick={() => void runReview()}>
                    {busy === 'review' ? '审查中…' : '自动审查并回写'}
                  </button>
                  <button className="btn" disabled={busy === 'status:success'} onClick={() => void sendStatus('success')}>回写测试通过</button>
                  <button className="btn" disabled={busy === 'status:failed'} onClick={() => void sendStatus('failed')}>回写测试失败</button>
                  <select className="input" defaultValue="" onChange={(e) => { if (e.target.value) void associateTask(e.target.value); }}>
                    <option value="">关联任务…</option>
                    {tasks.filter((t) => t.status !== 'done').map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
                  </select>
                </div>
                {report && (
                  <div className="gl-report">
                    <div className="gl-report-head">审查报告 <span>{reportMeta}</span></div>
                    <div className="gl-markdown gl-review-md"><Markdown text={report} onFileRef={(f, l) => openFileRef(f, l, mrProjectId || link?.projectId)} /></div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {taskDialog && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setTaskDialog(null); }}>
          <div className="sheet gl-task-sheet">
            <div className="sheet-head">
              <h3>
                {taskDialog.source === 'center-notice'
                  ? (taskDialog.mode === 'interpret' ? '让智能体解读公告' : '生成公告任务')
                  : '生成任务'}
              </h3>
              <p>
                {taskDialog.source === 'center-notice'
                  ? (taskDialog.mode === 'interpret'
                    ? '会创建一条解读任务并派发给智能体，解读结果可在智能体私聊或任务列表里查看。'
                    : '任务会关联当前会话并派发给智能体，之后走现有任务流程。')
                  : '任务会挂到绑定会话，并默认指派该会话里的智能体，之后走现有任务流程。'}
              </p>
            </div>
            <div className="sheet-body">
              <label className="field">
                <span>标题</span>
                <input className="input" value={taskDialog.title} onChange={(e) => setTaskDialog({ ...taskDialog, title: e.target.value })} />
              </label>
              <label className="field">
                <span>描述</span>
                <textarea className="input" rows={9} value={taskDialog.description} onChange={(e) => setTaskDialog({ ...taskDialog, description: e.target.value })} />
              </label>
              <div className="two">
                <label className="field">
                  <span>优先级</span>
                  <select className="input" value={taskDialog.priority} onChange={(e) => setTaskDialog({ ...taskDialog, priority: e.target.value as 'high' | 'mid' | 'low' })}>
                    <option value="high">高</option>
                    <option value="mid">中</option>
                    <option value="low">低</option>
                  </select>
                </label>
                <label className="field">
                  <span>指派智能体</span>
                  <select className="input" value={taskDialog.assigneeId} onChange={(e) => setTaskDialog({ ...taskDialog, assigneeId: e.target.value })}>
                    <option value="">
                      {taskDialog.source === 'center-notice' ? '自动（当前会话或默认智能体）' : '自动（绑定会话里的智能体）'}
                    </option>
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
              </div>
              <p className="sub" style={{ margin: 0 }}>
                {taskDialog.source === 'center-notice'
                  ? (taskDialog.conversationId ? '会话：当前打开的会话' : '会话：未打开（会自动选择默认智能体执行）')
                  : (taskDialog.conversationId ? '会话：已绑定到该仓库的会话' : '会话：未绑定（只生成任务，不进会话）')}
              </p>
            </div>
            <div className="sheet-foot">
              <button className="btn" onClick={() => setTaskDialog(null)}>取消</button>
              <button className="btn primary" disabled={taskDialog.busy || !taskDialog.title.trim()} onClick={() => void submitTask()}>
                {taskDialog.busy
                  ? '处理中…'
                  : taskDialog.source === 'center-notice' && taskDialog.mode === 'interpret'
                    ? '开始解读'
                    : '生成任务'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SharedPluginCard({ payload }: { payload: SharedPluginNoticePayload }) {
  const isUpdate = payload.event === 'update';
  const who = payload.sharer || payload.author || '—';
  return (
    <div className="gl-shared-agent">
      <div className="gl-sa-head">
        <div className="av" style={{ width: 44, height: 44, flexBasis: 44, fontSize: 18, background: 'rgba(91,140,255,.18)', border: '2px solid #5B8CFF', color: '#8fb0ff' }}>◆</div>
        <div className="gl-sa-title">
          <h4>{payload.name || payload.pluginId} <span className="gl-sa-badge">{isUpdate ? '插件更新' : '插件发布'}</span></h4>
          <div>v{payload.version || '1.0.0'} · {payload.pluginId}</div>
        </div>
        <div className="gl-sa-sharer">{isUpdate ? '更新人' : '发布人'} <b>{who}</b></div>
      </div>
      {payload.description ? <p className="gl-sa-desc">{payload.description}</p> : null}
      <div className="gl-sa-grid">
        <div><span>作者</span><b>{payload.author || '—'}</b></div>
        <div><span>所属终端</span><b>{payload.terminalName || '—'}</b></div>
        <div><span>插件 ID</span><b>{payload.pluginId || '—'}</b></div>
        <div><span>版本</span><b>{payload.version || '1.0.0'}</b></div>
      </div>
      {(payload.tags ?? []).length > 0 && (
        <div className="gl-sa-lists">
          <div>
            <span>标签</span>
            {(payload.tags ?? []).map((t, i) => <i key={`${t}-${i}`} className="tag">{t}</i>)}
          </div>
        </div>
      )}
      {(payload.features ?? []).length > 0 && (
        <div className="gl-sa-lists">
          <div>
            <span>包含能力</span>
            {(payload.features ?? []).map((f, i) => <i key={`${f}-${i}`}>{f}</i>)}
          </div>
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
    </div>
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
    <div className="gl-shared-agent">
      <div className="gl-sa-head">
        <div className={`av${agent.avatar ? ' has-img' : ''}`} style={{ width: 44, height: 44, flexBasis: 44, fontSize: 16, background: `${color}22`, border: `2px solid ${color}`, color }}>
          {agent.avatar ? <img className="av-img" src={agent.avatar} alt="" draggable={false} /> : initial}
        </div>
        <div className="gl-sa-title">
          <h4>{agent.name || '未命名智能体'} <span className="gl-sa-badge">{isVersion ? '版本更新' : '智能体分享'}</span></h4>
          <div>{agent.role || '—'}</div>
        </div>
        <div className="gl-sa-sharer">{isVersion ? '更新人' : '分享人'} <b>{who}</b></div>
      </div>
      {isVersion ? (
        <div className="gl-sa-version">
          <b>v{payload.fromVersion ? `${payload.fromVersion} → ` : ''}v{ver}</b>
          {payload.note ? <span>{payload.note}</span> : <span>发布新版本</span>}
        </div>
      ) : null}
      {agent.description ? <p className="gl-sa-desc">{agent.description}</p> : null}
      <div className="gl-sa-grid">
        <div><span>负责人</span><b>{agent.owner || payload.sharer || '—'}</b></div>
        <div><span>所属终端</span><b>{payload.terminalName || '—'}</b></div>
        <div><span>模型</span><b>{agent.model || '未绑定'}</b></div>
        <div><span>版本</span><b>{agent.version || '1.0.0'}</b></div>
        <div><span>分组</span><b>{agent.group || '—'}</b></div>
        <div><span>可用工具</span><b>{tools.length ? tools.join('、') : '无'}</b></div>
      </div>
      <div className="gl-sa-lists">
        <div>
          <span>绑定技能</span>
          {skills.length ? skills.map((s, i) => <i key={`${s}-${i}`}>{s}</i>) : <em>无</em>}
        </div>
        <div>
          <span>关联知识库</span>
          {kbIds.length ? kbIds.map((s, i) => <i key={`${s}-${i}`}>{s}</i>) : <em>无</em>}
        </div>
        <div>
          <span>标签</span>
          {tags.length ? tags.map((s, i) => <i key={`${s}-${i}`} className="tag">{s}</i>) : <em>无</em>}
        </div>
      </div>
      {agent.systemPrompt ? (
        <div className="gl-sa-prompt-wrap">
          <div className="gl-sa-section-title">系统提示词（节选）</div>
          <div className="gl-markdown gl-sa-md"><Markdown text={agent.systemPrompt} /></div>
        </div>
      ) : null}
    </div>
  );
}
