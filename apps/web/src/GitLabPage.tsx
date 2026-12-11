import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Task } from '@sbot/shared';
import {
  bindGitlabRepo, createGitlabMessageTask, fetchAgents, fetchGitlabBranches, fetchGitlabCommits, fetchGitlabLink, fetchGitlabMessages,
  fetchGitlabMr, fetchGitlabMrs, fetchGitlabStatus, fetchTasks, linkTaskMr, postGitlabMrStatus,
  readGitlabMessages, reviewGitlabMr, searchGitlabProjects, syncGitlab, syncGitlabReviews,
  type GlDiffFile, type GlLink, type GlMessage, type GlMr, type GlProject,
} from './api';
import { Markdown } from './markdown';

type Tab = 'notify' | 'repo' | 'commits' | 'mr';

const timeText = (ts: number) => new Date(ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16);

export function GitLabPage({
  onToast,
  conversation,
  tick = 0,
  onUnread,
  onOpenConversation,
}: {
  onToast: (msg: string) => void;
  conversation: { id: string; title: string } | null;
  tick?: number;
  onUnread?: (n: number) => void;
  onOpenConversation?: (conversationId: string) => void;
}) {
  const [tab, setTab] = useState<Tab>('notify');
  const [status, setStatus] = useState<{ configured: boolean; baseUrl: string; unread: number } | null>(null);
  const [messages, setMessages] = useState<GlMessage[]>([]);
  const [activeMsg, setActiveMsg] = useState<string | null>(null);

  const [link, setLink] = useState<GlLink | null>(null);
  const [search, setSearch] = useState('');
  const [projects, setProjects] = useState<GlProject[]>([]);

  const [branches, setBranches] = useState<Array<{ name: string; default: boolean; commit: string }>>([]);
  const [branch, setBranch] = useState('');
  const [commits, setCommits] = useState<Array<{ id: string; shortId: string; title: string; author: string; createdAt: string; webUrl: string }>>([]);

  const [mrs, setMrs] = useState<GlMr[]>([]);
  const [mr, setMr] = useState<{ mr: GlMr; files: GlDiffFile[] } | null>(null);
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
      if (conversation) setLink(await fetchGitlabLink(conversation.id).catch(() => null));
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

  useEffect(() => {
    if (!link) {
      setBranches([]);
      setCommits([]);
      setMrs([]);
      return;
    }
    void (async () => {
      try {
        const bs = await fetchGitlabBranches(link.projectId);
        setBranches(bs);
        const ref = link.branch || bs.find((b) => b.default)?.name || bs[0]?.name || '';
        setBranch(ref);
        if (ref) setCommits(await fetchGitlabCommits(link.projectId, ref));
        setMrs(await fetchGitlabMrs(link.projectId, 'opened'));
      } catch (e) {
        onToast(String((e as Error).message ?? e));
      }
    })();
  }, [link, onToast]);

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

  function openTaskDialog(m: GlMessage) {
    const meta = (m.meta ?? {}) as Record<string, unknown>;
    const convId = (meta.taskConversationId as string)
      || (link && link.projectId === m.projectId ? link.conversationId : conversation?.id ?? null);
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
      onToast('已生成任务，可在任务列表或会话任务气泡里看到');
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
      onToast(`已绑定 ${p.path} 到「${conversation.title}」`);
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

  async function openMr(item: GlMr) {
    if (!link) {
      onToast('先在「仓库绑定」里把仓库绑定到当前会话');
      return;
    }
    setBusy(`mr:${item.iid}`);
    setReport('');
    try {
      setMr(await fetchGitlabMr(link.projectId, item.iid));
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function runReview() {
    if (!link || !mr) return;
    setBusy('review');
    setReport('');
    try {
      const r = await reviewGitlabMr({ projectId: link.projectId, iid: mr.mr.iid });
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
    if (!link || !mr) return;
    setBusy(`status:${state}`);
    try {
      await postGitlabMrStatus({
        projectId: link.projectId,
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
                    {active.mrIid && link && active.projectId === link.projectId && (
                      <button
                        className="btn"
                        onClick={() => {
                          setTab('mr');
                          const found = mrs.find((m) => m.iid === active.mrIid);
                          if (found) void openMr(found);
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
                  <div className="gl-markdown"><Markdown text={active.body || '（没有正文）'} /></div>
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
                    {active.mrIid && link && active.projectId === link.projectId && (
                      <button
                        className="btn"
                        onClick={() => {
                          setTab('mr');
                          const found = mrs.find((m) => m.iid === active.mrIid);
                          if (found) void openMr(found);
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
              <button className="btn" onClick={() => { void bindGitlabRepo(conversation!.id, link.projectPath).catch(() => null); }} hidden></button>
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
          {!link ? <div className="mt-empty">先绑定一个仓库</div> : (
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
            {!link && <div className="mt-empty">先绑定一个仓库</div>}
            {mrs.map((m) => (
              <button key={m.iid} className={`gl-item ${mr?.mr.iid === m.iid ? 'on' : ''}`} onClick={() => void openMr(m)}>
                <span className="gl-kind">!{m.iid}</span>
                <span className="gl-item-main">
                  <span className="t">{m.title}</span>
                  <span className="s">{m.author} · {m.sourceBranch} → {m.targetBranch}</span>
                </span>
              </button>
            ))}
            {link && mrs.length === 0 && <div className="mt-empty">没有打开的 MR</div>}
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
                    <pre className="gl-body">{report}</pre>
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
