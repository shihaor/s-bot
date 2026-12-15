import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Task } from '@sbot/shared';
import {
  bindGitlabRepo, createGitlabMessageTask, fetchAgents, fetchGitStatus, fetchGitlabBranches, fetchGitlabCommits, fetchGitlabLink, fetchGitlabLinks, fetchGitlabMessages,
  fetchGitlabMr, fetchGitlabMrs, fetchGitlabStatus, fetchTasks, linkTaskMr, postGitlabMrStatus,
  readGitlabMessages, reviewGitlabMr, searchGitlabProjects, syncGitlab, syncGitlabReviews, unbindGitlabRepo, parseGitRemotePath,
  type GlDiffFile, type GlLink, type GlMessage, type GlMr, type GlProject,
} from './api';
import { Markdown } from './markdown';

type Tab = 'notify' | 'repo' | 'commits' | 'mr';

const timeText = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16);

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
}) {
  const [tab, setTab] = useState<Tab>('notify');
  const [status, setStatus] = useState<{ configured: boolean; baseUrl: string; unread: number } | null>(null);
  const [messages, setMessages] = useState<GlMessage[]>([]);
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
    title: string;
    description: string;
    priority: 'high' | 'mid' | 'low';
    assigneeId: string;
    conversationId: string | null;
    busy: boolean;
  } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const unreadRef = useRef(onUnread);
  useEffect(() => { unreadRef.current = onUnread; }, [onUnread]);

  const load = useCallback(async () => {
    try {
      const st = await fetchGitlabStatus();
      setStatus(st);
      if (!st.configured) return;
      // 先把 MR 上的 AI 审查报告同步进来（服务端 60 秒节流），再拉通知
      const synced = await syncGitlabReviews().catch(() => null);
      const [msgs] = await Promise.all([fetchGitlabMessages().catch(() => [] as GlMessage[])]);
      setMessages(msgs);
      unreadRef.current?.(msgs.filter((m) => m.unread).length);
      if (synced && (synced.created || synced.updated)) {
        const again = await fetchGitlabMessages().catch(() => msgs);
        setMessages(again);
        unreadRef.current?.(again.filter((m) => m.unread).length);
      }
      const lk = conversation ? await fetchGitlabLink(conversation.id).catch(() => null) : null;
      setLink(lk);
      const linksAll = await fetchGitlabLinks().catch(() => [] as GlLink[]);
      setAllLinks(linksAll);
      setViewProjectId((prev) => (lk ? lk.projectId : (linksAll.some((l) => l.projectId === prev) ? prev : (linksAll[0]?.projectId ?? ''))));
      const [ts, ag] = await Promise.all([
        fetchTasks().catch(() => [] as Task[]),
        fetchAgents().catch(() => [] as Agent[]),
      ]);
      setTasks(ts);
      setAgents(ag);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }, [onToast, conversation]);

  useEffect(() => { void load(); }, [load]);

  // 其他端/后台操作产生的通知：SSE 事件让 tick 变化，这里重新拉取
  useEffect(() => {
    if (!tick) return;
    void fetchGitlabMessages()
      .then((msgs) => {
        setMessages(msgs);
        unreadRef.current?.(msgs.filter((m) => m.unread).length);
      })
      .catch(() => { /* ignore */ });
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

  async function doSync() {
    setBusy('sync');
    try {
      const r = await syncGitlab();
      onToast(`同步完成：新增 ${r.added} 条通知${r.errors.length ? `，${r.errors.length} 个仓库失败` : ''}`);
      await load();
      if (r.errors.length) onToast(r.errors[0]!);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function openMsg(m: GlMessage) {
    setActiveMsg(m.id);
    if (m.unread) {
      const r = await readGitlabMessages({ id: m.id }).catch(() => null);
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, unread: false } : x)));
      if (r) unreadRef.current?.(r.unread);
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

  function openTaskDialog(m: GlMessage) {
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const convId = (link && link.projectId === m.projectId ? link.conversationId : (meta.taskConversationId as string))
      || (conversation?.id ?? null);
    const isBlock = String(m.result || '').toUpperCase() === 'BLOCK';
    const label = (m.title || '').replace(/^AI 审查\s*·\s*/, '');
    setTaskDialog({
      messageId: m.id,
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

  async function submitTask() {
    const d = taskDialog;
    if (!d) return;
    setTaskDialog({ ...d, busy: true });
    try {
      const r = await createGitlabMessageTask(d.messageId, {
        title: d.title,
        description: d.description,
        priority: d.priority,
        assigneeId: d.assigneeId || null,
        conversationId: d.conversationId,
      });
      setMessages((prev) => prev.map((x) => (x.id === d.messageId
        ? { ...x, meta: { ...(x.meta ?? {}), taskId: r.task.id, taskTitle: r.task.title, taskConversationId: r.conversationId } }
        : x)));
      setTasks(await fetchTasks().catch(() => tasks));
      setTaskDialog(null);
      onTaskCreated?.(r);
      onToast(r.assigneeId
        ? '已生成任务并派发给智能体开始执行，可在任务列表或智能体私聊里查看'
        : '已生成任务，可在任务列表或会话任务气泡里看到');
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
      setMessages(await fetchGitlabMessages().catch(() => messages));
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

  if (status && !status.configured) {
    return (
      <div className="page gl-page">
        <div className="gl-empty">
          <h2>GitLab 还没有配置</h2>
          <p>去「设置 → GitLab」填地址和 Access Token，然后回来绑定仓库。</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page gl-page">
      <div className="gl-head">
        <div>
          <h2>GitLab 消息</h2>
          <p>
            {status?.baseUrl || ''}
            {conversation ? ` · 当前会话：${conversation.title}` : ' · 未打开会话'}
            {link ? ` · 已绑定 ${link.projectPath}` : ' · 未绑定仓库'}
          </p>
        </div>
        <div className="gl-actions">
          <button className="btn" disabled={busy === 'sync'} onClick={() => void doSync()}>{busy === 'sync' ? '同步中…' : '同步 MR'}</button>
          <button className="btn" onClick={() => { void readGitlabMessages({ all: true }).then(() => { setMessages((p) => p.map((m) => ({ ...m, unread: false }))); unreadRef.current?.(0); }); }}>全部已读</button>
        </div>
      </div>

      <div className="gl-tabs">
        <button className={tab === 'notify' ? 'on' : ''} onClick={() => setTab('notify')}>通知 {unread ? <b>{unread}</b> : null}</button>
        <button className={tab === 'repo' ? 'on' : ''} onClick={() => setTab('repo')}>仓库绑定</button>
        <button className={tab === 'commits' ? 'on' : ''} onClick={() => setTab('commits')}>分支与提交</button>
        <button className={tab === 'mr' ? 'on' : ''} onClick={() => setTab('mr')}>MR</button>
      </div>

      {tab === 'notify' && (
        <div className="gl-split">
          <div className="gl-list">
            {messages.length === 0 && <div className="mt-empty">还没有通知。绑定仓库后点「同步 MR」，或对 MR 做一次自动审查。</div>}
            {messages.map((m) => (
              <button key={m.id} className={`gl-item ${m.unread ? 'unread' : ''} ${activeMsg === m.id ? 'on' : ''}`} onClick={() => void openMsg(m)}>
                <span className={`gl-kind ${m.kind}`}>{m.kind === 'review' || m.kind === 'ai-review' ? '评审' : m.kind === 'test' ? '测试' : 'MR'}</span>
                <span className="gl-item-main">
                  <span className="t">
                    {m.kind === 'ai-review' && (
                      <span className={`gl-result ${String(m.result || '').toLowerCase()}`}>
                        {m.result === 'BLOCK' ? 'BLOCK' : m.result === 'PASS' ? 'PASS' : '报告'}
                      </span>
                    )}
                    {m.title}
                  </span>
                  <span className="s">{timeText(m.createdAt)}{m.projectName ? ` · ${m.projectName}` : ''}</span>
                </span>
                {m.unread && <i className="dot" />}
              </button>
            ))}
          </div>
          <div className="gl-detail">
            {!active ? (
              <div className="mt-empty">选一条通知查看详情</div>
            ) : (
              <>
                <div className="gl-detail-head">
                  <h3>{active.title}</h3>
                  <div className="gl-detail-actions">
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
                </div>
                {active.kind === 'ai-review' ? (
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
                <pre className="gl-body">{active.body || '（没有正文）'}</pre>
              )}
              </>
            )}
          </div>
        </div>
      )}

      {tab === 'repo' && (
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

      {tab === 'commits' && (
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

      {tab === 'mr' && (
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
              <h3>生成任务</h3>
              <p>任务会挂到绑定会话，并默认指派该会话里的智能体，之后走现有任务流程。</p>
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
                    <option value="">自动（绑定会话里的智能体）</option>
                    {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                </label>
              </div>
              <p className="sub" style={{ margin: 0 }}>
                {taskDialog.conversationId ? '会话：已绑定到该仓库的会话' : '会话：未绑定（只生成任务，不进会话）'}
              </p>
            </div>
            <div className="sheet-foot">
              <button className="btn" onClick={() => setTaskDialog(null)}>取消</button>
              <button className="btn primary" disabled={taskDialog.busy || !taskDialog.title.trim()} onClick={() => void submitTask()}>
                {taskDialog.busy ? '生成中…' : '生成任务'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
