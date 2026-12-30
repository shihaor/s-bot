import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Agent, Conversation, GroupWorkflow, HandoffPackage, Message, ModelInfo, Task } from '@sbot/shared';
import type { AgentCoachDraft, CenterProject, GlobalSearchResult, TaskSuggestion } from './api';
import AgentCoach from './AgentCoach';
import { exportConversation as exportConversationApi, fetchCenterProjects, previewGroupWorkflow, searchAll } from './api';
import WorkflowEditor from './WorkflowEditor';
import WorkflowCoach from './WorkflowCoach';
import { Markdown } from './markdown';
import AgentAvatar from './AgentAvatar';

export interface MenuItem {
  label: string;
  danger?: boolean;
  onClick: () => void;
}

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useEffect(() => {
    const close = () => onClose();
    window.addEventListener('mousedown', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [onClose]);

  // 量出真实尺寸再夹到视口里：不能按固定 280 估高，否则靠下的位置会被顶上去，看着像没跟着鼠标
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8));
    const top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8));
    setPos({ left, top });
  }, [x, y, items.length]);

  return (
    <div
      ref={ref}
      className="ctx-menu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {items.map((it, i) => (
        <button
          key={i}
          className={`ctx-item ${it.danger ? 'danger' : ''}`}
          onClick={() => {
            onClose();
            it.onClick();
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}

export function ConfirmDialog({
  title,
  message,
  danger,
  onCancel,
  onConfirm,
}: {
  title: string;
  message: string;
  danger?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sheet confirm-sheet">
        <div className="sheet-head"><h3>{title}</h3></div>
        <div className="sheet-body"><p className="confirm-msg">{message}</p></div>
        <div className="sheet-foot">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className={`btn ${danger ? 'confirm-danger' : 'primary'}`} onClick={onConfirm}>确定</button>
        </div>
      </div>
    </div>
  );
}

export function RenameDialog({
  current,
  onCancel,
  onSave,
  title = '重命名',
  hint = '名称会同步到所有成员。',
  placeholder,
  allowEmpty = false,
}: {
  current: string;
  onCancel: () => void;
  onSave: (value: string) => void;
  title?: string;
  hint?: string;
  placeholder?: string;
  /** 允许保存空值（比如清除备注） */
  allowEmpty?: boolean;
}) {
  const [value, setValue] = useState(current);
  const submit = () => {
    if (!allowEmpty && !value.trim()) return;
    onSave(value.trim());
  };
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sheet narrow">
        <div className="sheet-head"><h3>{title}</h3><p>{hint}</p></div>
        <div className="sheet-body">
          <label className="field"><span>{title === '设置备注' || title === '修改备注' ? '备注' : '名称'}</span>
            <input className="input" autoFocus value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
          </label>
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn primary" disabled={!allowEmpty && !value.trim()} onClick={submit}>保存</button>
        </div>
      </div>
    </div>
  );
}

export function SearchPanel({
  messages,
  members,
  onJump,
  onClose,
}: {
  messages: Message[];
  members: Conversation['members'];
  onJump: (id: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return messages.slice(-12).reverse();
    return messages.filter((m) => m.text.toLowerCase().includes(needle)).slice(-60).reverse();
  }, [q, messages]);

  function personOf(id: string | null) {
    return members.find((m) => m.memberId === id);
  }

  return (
    <div className="overlay top" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="search-panel">
        <div className="search-head">
          <span className="ico">⌕</span>
          <input autoFocus placeholder="搜索聊天记录…" value={q} onChange={(e) => setQ(e.target.value)} />
          <kbd>Esc</kbd>
        </div>
        <div className="search-results">
          {results.length === 0 && <div className="search-empty">没有找到匹配的消息</div>}
          {results.map((m) => {
            const p = personOf(m.authorId);
            const name = m.authorType === 'user' ? '未知' : p?.name ?? '系统';
            return (
              <button key={m.id} className="search-row" onClick={() => { onJump(m.id); onClose(); }}>
                <span className="who" style={{ color: p?.color }}>{name}</span>
                <span className="text">{m.text}</span>
              </button>
            );
          })}
        </div>
        <div className="search-foot">{q ? `${results.length} 条结果` : '最近消息'} · ↑ 点击跳转</div>
      </div>
    </div>
  );
}

function HighlightText({ text, q }: { text: string; q: string }) {
  const terms = q.trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return <>{text}</>;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const parts = text.split(re);
  return <>{parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : p))}</>;
}

function fmtSearchWhen(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  return sameDay ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 全局搜索：跨会话搜标题与消息正文 */
export function GlobalSearchDialog({
  conversations,
  initialConversationId,
  onOpenResult,
  onClose,
}: {
  conversations: Conversation[];
  initialConversationId?: string | null;
  onOpenResult: (conversationId: string, messageId?: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [scope, setScope] = useState<'all' | 'current'>('all');
  const [result, setResult] = useState<GlobalSearchResult>({ query: '', conversations: [], messages: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const query = q.trim();
    if (!query) {
      setResult({ query: '', conversations: [], messages: [] });
      setLoading(false);
      setError('');
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    const timer = window.setTimeout(() => {
      void searchAll(query, scope === 'current' ? initialConversationId ?? null : null)
        .then((r) => { if (!cancelled) setResult(r); })
        .catch((e) => { if (!cancelled) setError(String((e as Error)?.message ?? e)); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [q, scope, initialConversationId]);

  const qTrim = q.trim();
  const recent = useMemo(() => conversations.slice(0, 12), [conversations]);
  const empty = !loading && !!qTrim && result.conversations.length === 0 && result.messages.length === 0;

  /** 键盘导航用的扁平结果列表（与渲染顺序一致） */
  const navRows = useMemo(() => {
    type NavRow = { key: string; kind: 'conv'; id: string } | { key: string; kind: 'msg'; convId: string; msgId: string };
    const list: NavRow[] = [];
    if (!qTrim) {
      for (const c of recent) list.push({ key: `recent:${c.id}`, kind: 'conv', id: c.id });
    } else {
      if (scope === 'all') for (const c of result.conversations) list.push({ key: `c:${c.id}`, kind: 'conv', id: c.id });
      for (const m of result.messages) list.push({ key: `m:${m.id}`, kind: 'msg', convId: m.conversationId, msgId: m.id });
    }
    return list;
  }, [qTrim, recent, scope, result]);

  const safeIdx = navRows.length ? Math.min(activeIdx, navRows.length - 1) : 0;

  useEffect(() => {
    setActiveIdx(0);
  }, [qTrim, scope]);

  const openRow = useCallback((row: { kind: 'conv'; id: string } | { kind: 'msg'; convId: string; msgId: string }) => {
    if (row.kind === 'conv') onOpenResult(row.id);
    else onOpenResult(row.convId, row.msgId);
    onClose();
  }, [onOpenResult, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (navRows.length) setActiveIdx((i) => (Math.min(i, navRows.length - 1) + 1) % navRows.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (navRows.length) setActiveIdx((i) => (i <= 0 ? navRows.length - 1 : i - 1));
      } else if (e.key === 'Enter') {
        const row = navRows[safeIdx];
        if (row) { e.preventDefault(); openRow(row); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navRows, safeIdx, onClose, openRow]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${safeIdx}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [safeIdx]);

  const convCount = scope === 'all' ? result.conversations.length : 0;
  const msgOffset = convCount;
  const msgCount = result.messages.length;

  return (
    <div className="overlay top search-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="search-panel">
        <div className="search-head">
          <span className="search-icon">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
          </span>
          <input
            ref={inputRef}
            autoFocus
            placeholder="搜索会话标题和全部消息…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          {q && (
            <button className="search-clear" title="清空搜索" onClick={() => { setQ(''); inputRef.current?.focus(); }}>✕</button>
          )}
          <kbd>Esc</kbd>
        </div>
        <div className="search-scope">
          <div className="search-seg">
            <button className={scope === 'all' ? 'on' : ''} onClick={() => setScope('all')}>全部会话</button>
            <button
              className={scope === 'current' ? 'on' : ''}
              disabled={!initialConversationId}
              onClick={() => setScope('current')}
            >
              当前会话
            </button>
          </div>
          <span className="search-scope-tip">
            {loading ? (
              <><i className="search-spin" /> 搜索中…</>
            ) : qTrim ? (
              `${convCount} 个会话 · ${msgCount} 条消息`
            ) : (
              '全局搜索 · Ctrl+K 打开'
            )}
          </span>
        </div>
        <div className="search-results" ref={listRef}>
          {error && <div className="search-empty">{error}</div>}
          {empty && (
            <div className="search-empty search-empty-rich">
              <div className="search-empty-ico">🔍</div>
              <div>没有找到匹配的会话或消息</div>
              <span>换个关键词试试，或按 Esc 关闭</span>
            </div>
          )}
          {!qTrim && (
            <>
              <div className="search-section">最近会话 <b>{recent.length}</b></div>
              {recent.length === 0 && <div className="search-empty">还没有会话</div>}
              {recent.map((c, i) => {
                const active = safeIdx === i;
                return (
                  <button
                    key={c.id}
                    data-row={i}
                    className={`search-row ${active ? 'active' : ''}`}
                    onMouseEnter={() => setActiveIdx(i)}
                    onClick={() => { onOpenResult(c.id); onClose(); }}
                  >
                    <span className={`search-av ${c.type === 'group' ? 'group' : ''}`}>
                      {c.type === 'group' ? '群' : (c.title || '聊').slice(0, 1)}
                    </span>
                    <span className="search-row-main">
                      <span className="who">{c.title}</span>
                      <span className="text">{c.members.map((m) => m.name).join('、').slice(0, 80) || '暂无成员'}</span>
                      {c.lastMessage && (
                        <span className="search-last" title={`${c.lastMessage.authorName}：${c.lastMessage.text}`}>
                          <span className="search-last-tag">最后</span>
                          <span className="search-last-text">{c.lastMessage.authorName}：{c.lastMessage.text}</span>
                        </span>
                      )}
                    </span>
                    <span className="search-meta">{fmtSearchWhen(c.lastMessage?.at ?? c.updatedAt)}</span>
                    <span className="search-go">↵</span>
                  </button>
                );
              })}
            </>
          )}
          {scope === 'all' && result.conversations.length > 0 && (
            <div className="search-section">会话 <b>{result.conversations.length}</b></div>
          )}
          {scope === 'all' && result.conversations.map((c, i) => {
            const rowIdx = i;
            const active = safeIdx === rowIdx;
            return (
              <button
                key={`c:${c.id}`}
                data-row={rowIdx}
                className={`search-row ${active ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(rowIdx)}
                onClick={() => { onOpenResult(c.id); onClose(); }}
              >
                <span className={`search-av ${c.type === 'group' ? 'group' : ''}`}>
                  {c.type === 'group' ? '群' : (c.title || '聊').slice(0, 1)}
                </span>
                <span className="search-row-main">
                  <span className="who">
                    <HighlightText text={c.title} q={q} />
                    <i className="search-kind">{c.type === 'group' ? '群聊' : '私聊'}</i>
                  </span>
                  <span className="text">
                    {c.snippet
                      ? <HighlightText text={c.snippet} q={q} />
                      : `最近更新 ${fmtSearchWhen(c.updatedAt)}`}
                  </span>
                  {c.lastMessage && (
                    <span className="search-last" title={`${c.lastMessage.authorName}：${c.lastMessage.text}`}>
                      <span className="search-last-tag">最后</span>
                      <span className="search-last-text">
                        {c.lastMessage.authorName}：<HighlightText text={c.lastMessage.text} q={q} />
                      </span>
                    </span>
                  )}
                </span>
                <span className="search-meta">{fmtSearchWhen(c.updatedAt)}</span>
                <span className="search-go">↵</span>
              </button>
            );
          })}
          {result.messages.length > 0 && (
            <div className="search-section">消息 <b>{result.messages.length}</b></div>
          )}
          {result.messages.map((m, i) => {
            const rowIdx = msgOffset + i;
            const active = safeIdx === rowIdx;
            const who = m.authorName || (m.authorType === 'user' ? '用户' : m.authorType === 'human' ? '同事' : '系统');
            const initial = m.authorInitial || who.slice(0, 1);
            return (
              <button
                key={`m:${m.id}`}
                data-row={rowIdx}
                className={`search-row global-msg ${active ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(rowIdx)}
                onClick={() => { onOpenResult(m.conversationId, m.id); onClose(); }}
              >
                <span
                  className="search-av msg"
                  style={{ color: m.authorColor ?? undefined, borderColor: m.authorColor ? `${m.authorColor}55` : undefined }}
                >
                  {initial}
                </span>
                <span className="search-row-main">
                  <span className="search-msg-meta">
                    {m.conversationTitle && (
                      <em className="search-conv-tag"><HighlightText text={m.conversationTitle} q={q} /></em>
                    )}
                    <span className="who" style={{ color: m.authorColor ?? undefined }}>{who}</span>
                    <span className="search-time">{fmtSearchWhen(m.createdAt)}</span>
                  </span>
                  <span className="text"><HighlightText text={m.snippet} q={q} /></span>
                </span>
                <span className="search-go">↵</span>
              </button>
            );
          })}
        </div>
        <div className="search-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span><kbd>Enter</kbd> 打开</span>
          <span><kbd>Esc</kbd> 关闭</span>
          <span className="search-foot-tip">
            {qTrim ? `共 ${navRows.length} 条结果` : `最近 ${recent.length} 个会话`}
          </span>
        </div>
      </div>
    </div>
  );
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] ?? ch));
}

function buildShareMarkdown(pkg: HandoffPackage): string {
  const lines: string[] = [];
  lines.push(`# ${pkg.conversation.title}`);
  lines.push('');
  lines.push(`> 导出时间：${new Date(pkg.exportedAt).toLocaleString()}`);
  if (pkg.conversation.members?.length) {
    lines.push(`> 成员：${pkg.conversation.members.map((m) => `${m.name}${m.role ? `（${m.role}）` : ''}`).join('、')}`);
  }
  lines.push('');
  for (const m of pkg.messages) {
    const who = m.authorName || (m.authorType === 'user' ? '用户' : m.authorType === 'human' ? '同事' : '系统');
    lines.push(`### ${who} · ${new Date(m.createdAt).toLocaleString()}`);
    lines.push('');
    if (m.text) lines.push(m.text);
    for (const raw of m.parts ?? []) {
      const p = raw as Record<string, unknown>;
      const type = String(p?.type ?? '');
      if (type === 'file-ref') lines.push(`> 引用文件：${String(p.name ?? p.path ?? '')}`);
      else if (type === 'file-lines') {
        lines.push(`> 引用代码：${String(p.name ?? p.path ?? '')} 第 ${String(p.start ?? 0)}-${String(p.end ?? 0)} 行`);
        if (typeof p.text === 'string' && p.text.trim()) {
          lines.push('', '```', p.text, '```');
        }
      } else if (type === 'image') lines.push(`> 图片：${String(p.name ?? '')}`);
      else if (type === 'file') lines.push(`> 附件：${String(p.name ?? '')}`);
    }
    lines.push('', '---', '');
  }
  if (pkg.tasks?.length) {
    lines.push('## 任务', '');
    for (const t of pkg.tasks) {
      lines.push(`- [${t.status === 'done' ? 'x' : ' '}] ${t.title}${t.description ? `：${t.description}` : ''}`);
    }
  }
  return lines.join('\n');
}

function buildShareHtml(title: string, markdown: string): string {
  const blocks: string[] = [];
  const lines = markdown.split(/\r?\n/);
  let inCode = false;
  let code: string[] = [];
  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      if (inCode) {
        blocks.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
        code = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) { code.push(line); continue; }
    if (/^### /.test(line)) blocks.push(`<h3>${escapeHtml(line.slice(4))}</h3>`);
    else if (/^## /.test(line)) blocks.push(`<h2>${escapeHtml(line.slice(3))}</h2>`);
    else if (/^# /.test(line)) blocks.push(`<h1>${escapeHtml(line.slice(2))}</h1>`);
    else if (/^> /.test(line)) blocks.push(`<blockquote>${escapeHtml(line.slice(2))}</blockquote>`);
    else if (/^---+$/.test(line.trim())) blocks.push('<hr>');
    else if (/^- \[[ x]\] /.test(line)) blocks.push(`<div class="task">${escapeHtml(line)}</div>`);
    else if (line.trim()) blocks.push(`<p>${escapeHtml(line)}</p>`);
  }
  if (inCode && code.length) blocks.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>
body{max-width:860px;margin:32px auto;padding:0 20px;color:#1f2328;background:#fff;font:14px/1.75 system-ui,-apple-system,'Microsoft YaHei',sans-serif}
h1{font-size:24px;border-bottom:1px solid #e5e7eb;padding-bottom:10px}h2{font-size:18px;margin-top:28px}h3{font-size:14px;color:#4b5563;margin-top:22px}
blockquote{margin:8px 0;padding:4px 12px;border-left:3px solid #d1d5db;color:#6b7280}pre{background:#f6f8fa;padding:12px;border-radius:8px;overflow:auto}
hr{border:0;border-top:1px solid #e5e7eb;margin:18px 0}p{margin:8px 0;white-space:pre-wrap}.task{padding:2px 0}
</style></head><body>${blocks.join('\n')}</body></html>`;
}

/** 导出 / 分享会话：Markdown / HTML / 转发到 Mattermost */
export function ShareDialog({
  conversation,
  onClose,
  onToast,
  onForward,
}: {
  conversation: Conversation;
  onClose: () => void;
  onToast: (m: string) => void;
  onForward: (text: string, source: string) => void;
}) {
  const [pkg, setPkg] = useState<HandoffPackage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void exportConversationApi(conversation.id)
      .then((r) => { if (!cancelled) setPkg(r); })
      .catch((e) => { if (!cancelled) setError(String((e as Error)?.message ?? e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [conversation.id]);

  const markdown = useMemo(() => (pkg ? buildShareMarkdown(pkg) : ''), [pkg]);

  function safeName(ext: string): string {
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    return `${conversation.title.replace(/[\\/:*?"<>|]/g, '_')}-${stamp}.${ext}`;
  }

  function download(name: string, content: string, mime: string) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet share-sheet">
        <div className="sheet-head">
          <h3>导出 / 分享会话</h3>
          <p>{conversation.title} · 支持复制 Markdown、下载 Markdown / HTML、或转发到 Mattermost</p>
        </div>
        <div className="sheet-body">
          {loading ? (
            <div className="share-empty">正在整理会话内容…</div>
          ) : error ? (
            <div className="share-empty" style={{ color: 'var(--warn)' }}>{error}</div>
          ) : (
            <pre className="share-preview">{markdown}</pre>
          )}
        </div>
        <div className="sheet-foot">
          <span className="foot-note">{pkg ? `${pkg.messages.length} 条消息` : ''}</span>
          <button
            className="btn"
            disabled={!markdown}
            onClick={() => {
              void navigator.clipboard.writeText(markdown)
                .then(() => onToast('已复制 Markdown 到剪贴板'))
                .catch(() => onToast('复制失败，请手动选中复制'));
            }}
          >
            复制 Markdown
          </button>
          <button className="btn" disabled={!markdown} onClick={() => download(safeName('md'), markdown, 'text/markdown;charset=utf-8')}>
            下载 Markdown
          </button>
          <button
            className="btn"
            disabled={!markdown}
            onClick={() => download(safeName('html'), buildShareHtml(conversation.title, markdown), 'text/html;charset=utf-8')}
          >
            下载 HTML
          </button>
          <button className="btn primary" disabled={!markdown} onClick={() => onForward(markdown, conversation.title)}>
            转发到 Mattermost
          </button>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

/** 会话右上角的非阻断任务建议卡片：半透明悬浮，鼠标移上去变不透明后编辑；后续对话会持续更新摘要 */
export function TaskSuggestionDialog({
  suggestion,
  revision,
  conversationTitle,
  onClose,
  onGenerate,
}: {
  suggestion: TaskSuggestion;
  /** 每次后续执行更新建议时 +1；用户未编辑时用新摘要覆盖，已编辑则保留用户内容 */
  revision?: number;
  conversationTitle: string;
  onClose: () => void;
  onGenerate: (input: {
    title: string;
    description: string;
    priority: 'high' | 'mid' | 'low';
    dueDate: number | null;
    projectId: string | null;
    projectTitle: string;
    registerCenter: boolean;
  }) => Promise<void>;
}) {
  const [title, setTitle] = useState(suggestion.title);
  const [description, setDescription] = useState(suggestion.description);
  const [priority, setPriority] = useState<'high' | 'mid' | 'low'>(suggestion.priority);
  const [dueDate, setDueDate] = useState(suggestion.dueDate ?? '');
  const [projects, setProjects] = useState<CenterProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [centerAvailable, setCenterAvailable] = useState(true);
  const [centerError, setCenterError] = useState('');
  const [registerCenter, setRegisterCenter] = useState(true);
  const [projectId, setProjectId] = useState('');
  const [newProject, setNewProject] = useState(suggestion.project || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** 用户是否手动改过内容；改过之后后台自动更新就不再覆盖 */
  const dirtyRef = useRef(false);
  const revRef = useRef<number>(revision ?? 0);
  const projectTouchedRef = useRef(false);

  function markDirty() {
    dirtyRef.current = true;
  }

  // 后续执行产生新的摘要：用户没改过就自动刷新卡片内容
  useEffect(() => {
    const rev = revision ?? 0;
    if (rev === revRef.current) return;
    revRef.current = rev;
    if (dirtyRef.current) return;
    setTitle(suggestion.title);
    setDescription(suggestion.description);
    setPriority(suggestion.priority);
    setDueDate(suggestion.dueDate ?? '');
    if (!projectTouchedRef.current) {
      const sug = (suggestion.project || '').trim();
      const match = sug ? projects.find((p) => p.title.trim().toLowerCase() === sug.toLowerCase()) : undefined;
      if (match) { setProjectId(match.id); setNewProject(''); }
      else if (sug) { setProjectId('__new__'); setNewProject(sug); }
    }
  }, [revision, suggestion, projects]);

  useEffect(() => {
    let cancelled = false;
    setProjectsLoading(true);
    setCenterError('');
    void fetchCenterProjects()
      .then((list) => {
        if (cancelled) return;
        setProjects(list);
        setCenterAvailable(true);
        const sug = (suggestion.project || '').trim();
        const match = sug ? list.find((p) => p.title.trim().toLowerCase() === sug.toLowerCase()) : undefined;
        if (match) {
          setProjectId(match.id);
          setNewProject('');
        } else if (sug) {
          setProjectId('__new__');
          setNewProject(sug);
        } else if (list.length) {
          setProjectId(list[0]!.id);
          setNewProject('');
        } else {
          setProjectId('__new__');
          setNewProject('');
        }
        setRegisterCenter(true);
      })
      .catch((e) => {
        if (cancelled) return;
        setCenterAvailable(false);
        setRegisterCenter(false);
        setCenterError(String((e as Error)?.message ?? e));
      })
      .finally(() => {
        if (!cancelled) setProjectsLoading(false);
      });
    return () => { cancelled = true; };
    // 只在打开卡片时加载一次项目列表
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const needProject = registerCenter && centerAvailable;

  async function submit() {
    const t = title.trim();
    if (!t) { setError('任务标题不能为空'); return; }
    let pid: string | null = null;
    let ptitle = '';
    if (needProject) {
      if (projectId === '__new__') {
        ptitle = newProject.trim();
        if (!ptitle) { setError('请填写新项目名称'); return; }
      } else {
        if (!projectId) { setError('请选择现有项目，或选择新建项目'); return; }
        const p = projects.find((x) => x.id === projectId);
        pid = projectId;
        ptitle = p?.title ?? '';
      }
    }
    let dueTs: number | null = null;
    if (dueDate) {
      const parsed = new Date(`${dueDate}T23:59:59`).getTime();
      if (Number.isFinite(parsed)) dueTs = parsed;
    }
    setBusy(true);
    setError('');
    try {
      await onGenerate({
        title: t,
        description: description.trim(),
        priority,
        dueDate: dueTs,
        projectId: pid,
        projectTitle: ptitle,
        registerCenter: needProject,
      });
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
      setBusy(false);
    }
  }

  return (
    <div
      className="task-float"
      title={`来自会话「${conversationTitle}」的任务建议`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="task-float-head">
        <span className="task-float-dot" />
        <b>任务建议</b>
        <span className="task-float-sub">随对话持续更新摘要</span>
        <button className="task-float-close" title="关闭，不再提示" onClick={onClose}>×</button>
      </div>
      <div className="task-float-body">
        <label className="task-float-field">
          <span>任务标题</span>
          <input
            className="input"
            value={title}
            onChange={(e) => { setTitle(e.target.value); markDirty(); setError(''); }}
            placeholder="任务标题"
          />
        </label>
        <label className="task-float-field">
          <span>任务摘要</span>
          <textarea
            className="input"
            rows={4}
            value={description}
            onChange={(e) => { setDescription(e.target.value); markDirty(); }}
            placeholder="根据后续执行过程自动汇总，可手动编辑"
          />
        </label>
        <div className="task-float-row">
          <div className="seg">
            {([['high', '高'], ['mid', '中'], ['low', '低']] as const).map(([k, n]) => (
              <button key={k} type="button" className={priority === k ? 'on' : ''} onClick={() => { setPriority(k); markDirty(); }}>{n}</button>
            ))}
          </div>
          <label className="mm-toggle task-float-check" title="登记到技术组件中心，便于生成日报和周报">
            <input
              type="checkbox"
              checked={registerCenter}
              disabled={!centerAvailable || projectsLoading}
              onChange={(e) => setRegisterCenter(e.target.checked)}
            />
            登记中心
          </label>
        </div>
        <label className="task-float-field">
          <span>截止时间（可选）</span>
          <input
            className="input"
            type="date"
            value={dueDate}
            onChange={(e) => { setDueDate(e.target.value); markDirty(); }}
          />
        </label>
        {projectsLoading && <div className="task-float-hint">正在读取技术组件中心项目…</div>}
        {!centerAvailable && !projectsLoading && (
          <div className="task-float-warn">
            未登录 Mattermost 或中心不可用，仅保存在 S-BOT。{centerError ? centerError.slice(0, 60) : ''}
          </div>
        )}
        {needProject && !projectsLoading && (
          <div className="task-float-project">
            <select
              className="input"
              value={projectId}
              onChange={(e) => { projectTouchedRef.current = true; setProjectId(e.target.value); setError(''); }}
            >
              <option value="">请选择项目</option>
              {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              <option value="__new__">＋ 新建项目…</option>
            </select>
            {projectId === '__new__' && (
              <input
                className="input"
                value={newProject}
                onChange={(e) => { projectTouchedRef.current = true; setNewProject(e.target.value); setError(''); }}
                placeholder="输入新项目名称"
              />
            )}
          </div>
        )}
        {error && <div className="task-float-err">{error}</div>}
      </div>
      <div className="task-float-foot">
        <button className="btn" disabled={busy} onClick={onClose}>关闭</button>
        <button className="btn primary" disabled={busy || projectsLoading} onClick={() => void submit()}>
          {busy ? '生成中…' : needProject ? '生成并登记中心' : '生成任务'}
        </button>
      </div>
    </div>
  );
}

export interface LocalProfile {
  name: string;
  role: string;
  color: string;
  initial: string;
  /** 自定义头像（压缩后的 data URL），为空则显示首字头像 */
  avatar?: string;
  status: 'online' | 'busy' | 'away';
  /** Mattermost 单点登录账号（有值表示当前通过 SSO 登录） */
  sso?: string;
}

const PROFILE_COLORS = ['#5B8CFF', '#3DDC97', '#F5A524', '#C77DFF', '#FF7A9C', '#37C3D6', '#A0E85C', '#FF9F5A'];
const STATUS_LABEL: Record<LocalProfile['status'], string> = { online: '在线', busy: '忙碌', away: '离开' };

export function LoginDialog({
  profile,
  onClose,
  onSaveProfile,
}: {
  profile: LocalProfile;
  onClose: () => void;
  onSaveProfile: (next: LocalProfile) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<LocalProfile>(profile);
  const [error, setError] = useState('');
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { setDraft(profile); }, [profile]);

  /** 选头像图片：居中裁剪成正方形并缩放到 160px，压成 JPEG/PNG data URL，避免图片过大 */
  function pickAvatar(file: File) {
    if (!file.type.startsWith('image/')) {
      setError('请选择图片文件（png / jpg / webp 等）');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      setError('图片不要超过 12MB');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setError('读取图片失败');
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => setError('无法解析这张图片');
      img.onload = () => {
        try {
          const size = 160;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) { setError('浏览器不支持图片裁剪'); return; }
          const side = Math.min(img.width, img.height);
          const sx = (img.width - side) / 2;
          const sy = (img.height - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          const dataUrl = file.type === 'image/png' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86);
          if (dataUrl.length > 300_000) {
            setDraft((d) => ({ ...d, avatar: canvas.toDataURL('image/jpeg', 0.7) }));
          } else {
            setDraft((d) => ({ ...d, avatar: dataUrl }));
          }
          setError('');
        } catch {
          setError('处理图片失败，换一张试试');
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  function saveProfile() {
    const name = draft.name.trim();
    if (!name) {
      setError('名字不能为空');
      return;
    }
    onSaveProfile({
      ...draft,
      name,
      role: draft.role.trim(),
      initial: name.slice(0, 1) || '未',
      avatar: draft.avatar || undefined,
    });
    setEditing(false);
    setError('');
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet profile-sheet">
        <div className="sheet-head">
          <h3>我</h3>
          <p>本地身份用于内网发现和聊天，资料只存在这台电脑。</p>
        </div>

        <div className="sheet-body">
          {!editing ? (
            <>
              <div className="profile-hero">
                <div className="profile-avatar" style={{ background: `${profile.color}22`, borderColor: profile.color, color: profile.color }}>
                  {profile.avatar
                    ? <img className="profile-avatar-img" src={profile.avatar} alt="" />
                    : (profile.initial || profile.name.slice(0, 1))}
                  {profile.status === 'online' && <span className="human-online" />}
                </div>
                <div className="profile-meta">
                  <h3>{profile.name}</h3>
                  <p>{profile.role || '同事'} · <span className={`profile-status ${profile.status}`}>{STATUS_LABEL[profile.status]}</span></p>
                </div>
                <button className="btn" onClick={() => setEditing(true)}>编辑资料</button>
              </div>

              {profile.sso ? (
                <div className="profile-local profile-sso">
                  <b>Mattermost 单点登录</b>
                  <span>@{profile.sso} · <span className="ok-text">● 在线</span></span>
                </div>
              ) : (
                <div className="profile-local">
                  <b>本地身份</b>
                  <span>局域网可发现 · 资料只存在这台电脑</span>
                </div>
              )}
            </>
          ) : (
            <div className="profile-edit">
              <div className="profile-avatar-edit">
                <div className="profile-avatar profile-avatar-preview" style={{ background: `${draft.color}22`, borderColor: draft.color, color: draft.color }}>
                  {draft.avatar
                    ? <img className="profile-avatar-img" src={draft.avatar} alt="" />
                    : (draft.name.trim().slice(0, 1) || '未')}
                </div>
                <div className="profile-avatar-tools">
                  <div className="profile-avatar-title">我的头像</div>
                  <div className="profile-avatar-desc">支持 jpg / png / webp，自动裁剪为正方形并压缩保存。</div>
                  <div className="profile-avatar-btns">
                    <input
                      ref={avatarInputRef}
                      type="file"
                      accept="image/*"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) pickAvatar(f);
                        e.target.value = '';
                      }}
                    />
                    <button className="btn" type="button" onClick={() => avatarInputRef.current?.click()}>
                      更换头像
                    </button>
                    {draft.avatar && (
                      <button className="btn" type="button" onClick={() => setDraft({ ...draft, avatar: undefined })}>
                        恢复默认头像
                      </button>
                    )}
                  </div>
                </div>
              </div>
              <div className="two">
                <label className="field"><span>名字</span>
                  <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="你的名字" />
                </label>
                <label className="field"><span>职位</span>
                  <input className="input" value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })} placeholder="比如 前端工程师" />
                </label>
              </div>
              <label className="field"><span>在线状态</span>
                <select className="input" value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as LocalProfile['status'] })}>
                  <option value="online">在线</option>
                  <option value="busy">忙碌</option>
                  <option value="away">离开</option>
                </select>
              </label>
              <label className="field"><span>头像颜色</span>
                <div className="swatches">
                  {PROFILE_COLORS.map((c) => (
                    <button key={c} type="button" className={`swatch ${draft.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setDraft({ ...draft, color: c })} />
                  ))}
                </div>
              </label>
              {error && <div className="profile-error">{error}</div>}
              <div className="profile-actions">
                <button className="btn" onClick={() => { setDraft(profile); setEditing(false); setError(''); }}>取消</button>
                <button className="btn primary" onClick={saveProfile}>保存资料</button>
              </div>
            </div>
          )}
        </div>

        <div className="sheet-foot">
          <span className="foot-note">本地资料不会上传</span>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}

export function NewGroupDialog({
  agents,
  onCancel,
  onCreate,
}: {
  agents: Agent[];
  onCancel: () => void;
  onCreate: (title: string, memberIds: string[], workflow: GroupWorkflow | null, discussionMode: 'workflow' | 'free') => void;
}) {
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [graph, setGraph] = useState<GroupWorkflow | null>(null);
  const [graphBusy, setGraphBusy] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [mode, setMode] = useState<'workflow' | 'free'>('workflow');

  function toggle(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 6) next.add(id);
      return next;
    });
  }

  useEffect(() => {
    if (picked.size < 2 || mode === 'free') {
      setGraph(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setGraphBusy(true);
      try {
        const g = await previewGroupWorkflow([...picked], true);
        if (!cancelled) setGraph(g);
      } catch {
        if (!cancelled) setGraph(null);
      } finally {
        if (!cancelled) setGraphBusy(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [picked, mode]);

  const name = title.trim() || (picked.size === 2 ? '新的评审组' : '新建群聊');
  const stages = graph?.nodes.filter((n) => n.type !== 'start' && n.type !== 'end') ?? [];

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sheet">
        <div className="sheet-head"><h3>新建群聊</h3><p>选 2~6 个智能体，系统会按他们的角色生成一张聊天逻辑图。</p></div>
        <div className="sheet-body">
          <label className="field"><span>群名称</span>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="留空自动生成，比如「首页改版评审」" />
          </label>
          <div className="field"><span>选择智能体（{picked.size}/6）</span>
            <div className="pick-grid">
              {agents.map((a) => (
                <button key={a.id} className={`pick-item ${picked.has(a.id) ? 'sel' : ''}`} onClick={() => toggle(a.id)}>
                  <AgentAvatar agent={a} size={26} />
                  <div><div className="pick-name">{a.name}</div><div className="pick-role">{a.role}</div></div>
                  <span className="tick">{picked.has(a.id) ? '✓' : ''}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="field">
            <span>群聊模式</span>
            <div className="seg">
              {([['workflow', '工作流'], ['free', '自由讨论']] as const).map(([k, n]) => (
                <button key={k} className={mode === k ? 'on' : ''} onClick={() => setMode(k)}>{n}</button>
              ))}
            </div>
            <div className="wf-preview-hint">{mode === 'free' ? '自由讨论：每个智能体各回一句，最后由主持人给结论' : '工作流：按聊天逻辑图执行（评审/修订/验收等）'}</div>
          </div>

          {mode === 'workflow' && (
            <div className="field">
              <span>聊天逻辑（自动生成，可调整）</span>
              <div className="wf-preview">
                {graphBusy && <span className="wf-preview-hint">正在生成…</span>}
                {!graphBusy && picked.size < 2 && <span className="wf-preview-hint">选满 2 人后自动生成</span>}
                {!graphBusy && stages.length > 0 && (
                  <div className="wf-preview-chain">
                    {stages.map((n, i) => (
                      <span key={n.id} className={`wf-step ${n.type}`}>
                        {i > 0 && <span className="wf-arrow">→</span>}
                        {n.label}
                      </span>
                    ))}
                  </div>
                )}
                <button className="btn" disabled={!graph} onClick={() => setEditorOpen(true)}>编辑聊天逻辑</button>
                <button className="btn" onClick={() => setCoachOpen(true)}>用对话生成</button>
              </div>
            </div>
          )}
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn primary" disabled={picked.size < 2} onClick={() => onCreate(name, [...picked], mode === 'workflow' ? graph : null, mode)}>创建群聊</button>
        </div>
      </div>

      {editorOpen && graph && (
        <div className="overlay wf-editor-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setEditorOpen(false); }}>
          <WorkflowEditor
            graph={graph}
            agents={agents.filter((a) => picked.has(a.id))}
            onClose={() => setEditorOpen(false)}
            onSave={(g) => { setGraph(g); setEditorOpen(false); }}
          />
        </div>
      )}

      {coachOpen && (
        <WorkflowCoach
          agents={agents}
          memberIds={[...picked]}
          onClose={() => setCoachOpen(false)}
          onReady={(r) => {
            if (r.memberIds?.length) setPicked(new Set(r.memberIds));
            setGraph(r.graph);
            setCoachOpen(false);
            setEditorOpen(true);
          }}
        />
      )}
    </div>
  );
}

/** 按任务标题 / 描述给现有智能体打分，挑最像的几个 */
function rankAgents(agents: Agent[], title: string, description: string) {
  const kw = `${title} ${description}`.toLowerCase();
  const toks = kw.split(/[\s,，。;；、:：/|()（）\[\]]+/).filter((t) => t.length >= 2);
  return agents
    .map((a) => {
      const hay = [a.name, a.role, a.group ?? '', ...(a.tags ?? []), ...(a.skills ?? [])].join(' ').toLowerCase();
      let score = 0;
      for (const t of toks) if (hay.includes(t)) score += 2;
      for (const sk of a.skills ?? []) if (sk && kw.includes(sk.toLowerCase())) score += 3;
      return { a, score };
    })
    .filter((x) => x.score > 0)
    .sort((x, y) => y.score - x.score)
    .slice(0, 3);
}

/** 任务弹窗里的「推荐智能体」窗口：推荐 + 全部列表 + 招聘新智能体（对话式） */
function AgentPicker({
  title,
  description,
  agents,
  pickedId,
  onPick,
  onHire,
  onClose,
}: {
  title: string;
  description: string;
  agents: Agent[];
  pickedId: string;
  onPick: (a: Agent) => void;
  onHire: () => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const recs = useMemo(() => rankAgents(agents, title, description), [agents, title, description]);
  const list = useMemo(() => {
    const kw = q.trim().toLowerCase();
    const base = kw
      ? agents.filter((a) => [a.name, a.role, a.group ?? '', ...(a.tags ?? []), ...(a.skills ?? [])].join(' ').toLowerCase().includes(kw))
      : agents;
    return base.slice(0, 40);
  }, [agents, q]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet" style={{ maxWidth: 540 }}>
        <div className="sheet-head">
          <h3>推荐智能体</h3>
          <p>按任务标题和描述匹配；没有合适的，可以让教练现场招一个。</p>
        </div>
        <div className="sheet-body" style={{ maxHeight: '52vh', overflowY: 'auto' }}>
          <div className="field">
            <span>{recs.length ? '为你推荐' : '还没有太合适的'}</span>
            {recs.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {recs.map(({ a, score }) => (
                  <button
                    key={a.id}
                    type="button"
                    className="btn"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '8px 10px', textAlign: 'left', height: 'auto' }}
                    onClick={() => onPick(a)}
                  >
                    <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 2 }}>
                      <b style={{ fontSize: 12.5 }}>{a.name}{a.id === pickedId ? '（已选）' : ''}</b>
                      <span style={{ fontSize: 11, color: 'var(--text-faint)' }}>{[a.role, ...(a.skills ?? []).slice(0, 3)].filter(Boolean).join(' · ') || '智能体'}</span>
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--accent)', flex: 'none' }}>{score >= 6 ? '很匹配' : score >= 3 ? '较匹配' : '匹配'}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--text-faint)' }}>现有智能体里没有太合适的，建议直接招聘一个。</div>
            )}
          </div>
          <div className="field">
            <span>全部智能体</span>
            <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索名字 / 岗位 / 技能" />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 6 }}>
              {list.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className="btn"
                  style={{ justifyContent: 'flex-start', textAlign: 'left', padding: '6px 9px', fontSize: 11.5, height: 'auto' }}
                  onClick={() => onPick(a)}
                >
                  {a.name}{a.role ? ` · ${a.role}` : ''}{a.id === pickedId ? '（已选）' : ''}
                </button>
              ))}
              {list.length === 0 && <div style={{ fontSize: 11.5, color: 'var(--text-faint)' }}>没搜到</div>}
            </div>
          </div>
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" onClick={onHire}>招聘新智能体（对话式）</button>
        </div>
      </div>
    </div>
  );
}

export function TaskDialog({
  task,
  conversations,
  agents,
  defaultConversationId,
  onCancel,
  onSave,
  onHireDraft,
  onOpenSession,
}: {
  task: Task | null;
  conversations: Conversation[];
  agents: Agent[];
  defaultConversationId: string | null;
  onCancel: () => void;
  onSave: (input: {
    title: string;
    description: string;
    conversationId: string | null;
    priority: 'high' | 'mid' | 'low';
    assigneeId: string | null;
    dueDate?: number | null;
    projectId?: string | null;
    projectTitle?: string;
    registerCenter?: boolean;
  }) => void;
  /** 对话式创建的草案 → 真正生成智能体 */
  onHireDraft?: (draft: AgentCoachDraft) => Promise<Agent | null>;
  /** 打开该智能体的执行会话（私聊） */
  onOpenSession?: (agentId: string) => void;
}) {
  const groups = conversations.filter((c) => c.type === 'group');
  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [conversationId, setConversationId] = useState<string>(task?.conversationId ?? defaultConversationId ?? '');
  const [assigneeId, setAssigneeId] = useState<string>(task?.assigneeId ?? '');
  const [priority, setPriority] = useState<'high' | 'mid' | 'low'>(task?.priority ?? 'mid');
  const [dueDate, setDueDate] = useState(() => {
    if (!task?.dueDate) return '';
    const d = new Date(task.dueDate);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [projects, setProjects] = useState<CenterProject[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(true);
  const [centerAvailable, setCenterAvailable] = useState(true);
  const [centerError, setCenterError] = useState('');
  const [registerCenter, setRegisterCenter] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [newProject, setNewProject] = useState('');
  const [error, setError] = useState('');
  const [pickOpen, setPickOpen] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const alreadyRegistered = !!task?.centerTaskId;

  useEffect(() => {
    let cancelled = false;
    if (alreadyRegistered) {
      setProjectsLoading(false);
      return;
    }
    setProjectsLoading(true);
    void fetchCenterProjects()
      .then((list) => {
        if (cancelled) return;
        setProjects(list);
        setCenterAvailable(true);
        if (list.length) setProjectId((prev) => prev || list[0]!.id);
        else { setProjectId('__new__'); setNewProject((prev) => prev || task?.projectTitle || ''); }
      })
      .catch((e) => {
        if (cancelled) return;
        setCenterAvailable(false);
        setRegisterCenter(false);
        setCenterError(String((e as Error)?.message ?? e));
      })
      .finally(() => { if (!cancelled) setProjectsLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const picked = agents.find((a) => a.id === assigneeId) ?? null;
  const seed = `帮我招一个能完成「${title.trim() || '这个任务'}」的智能体。${description.trim() ? `任务背景：${description.trim()}` : ''}`;

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sheet">
        <div className="sheet-head">
          <h3>{task ? '编辑任务' : '新建任务'}</h3>
          <p>写清楚要做什么，可以指派给某个智能体，也可以交给群聊。</p>
        </div>
        <div className="sheet-body">
          <label className="field"><span>任务标题 <i className="req">*</i></span>
            <input
              className="input"
              value={title}
              onChange={(e) => { setTitle(e.target.value); setError(''); }}
              placeholder="比如 整理首页改版的评审结论"
            />
          </label>
          <label className="field"><span>描述</span>
            <textarea
              className="input"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="补充背景、验收标准；写得越具体，推荐 / 招聘的智能体越准"
            />
          </label>
          <div className="field">
            <span>分配给智能体</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <div style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: picked ? 'var(--text)' : 'var(--text-faint)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {picked ? `${picked.name}${picked.role ? ` · ${picked.role}` : ''}` : '不指定（交给群聊）'}
              </div>
              {picked && <button type="button" className="btn" style={{ padding: '5px 9px' }} onClick={() => setAssigneeId('')}>清空</button>}
              <button type="button" className="btn" style={{ padding: '5px 10px' }} onClick={() => setPickOpen(true)}>推荐智能体</button>
            </div>
          </div>
          <label className="field"><span>分配给群聊</span>
            <select className="input" value={conversationId} onChange={(e) => setConversationId(e.target.value)}>
              <option value="">不分配</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>
          <div className="two">
            <label className="field"><span>截止时间</span>
              <input
                className="input"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </label>
            <div className="field" style={{ marginBottom: 4 }}><span>优先级</span>
              <div className="seg" style={{ width: 'fit-content' }}>
                {([['high', '高'], ['mid', '中'], ['low', '低']] as const).map(([k, n]) => (
                  <button key={k} type="button" className={priority === k ? 'on' : ''} onClick={() => setPriority(k)}>{n}</button>
                ))}
              </div>
            </div>
          </div>

          {alreadyRegistered ? (
            <div className="task-center-box">
              <b>已登记技术组件中心</b>
              <span>{task?.projectTitle || '项目'} · 任务 #{task?.centerTaskId}</span>
            </div>
          ) : (
            <div className="task-center-box">
              <label className="mm-toggle">
                <input
                  type="checkbox"
                  checked={registerCenter}
                  disabled={!centerAvailable || projectsLoading}
                  onChange={(e) => setRegisterCenter(e.target.checked)}
                />
                同时登记到技术组件中心（便于生成日报和周报）
              </label>
              {projectsLoading && <div className="sub" style={{ margin: '4px 0 0' }}>正在读取技术组件中心项目…</div>}
              {!centerAvailable && !projectsLoading && (
                <div className="sf-missing-hint" style={{ marginTop: 6 }}>
                  未登录 Mattermost 或中心不可用，任务只保存在 S-BOT。{centerError ? `（${centerError}）` : ''}
                </div>
              )}
              {registerCenter && centerAvailable && !projectsLoading && (
                <div style={{ marginTop: 8 }}>
                  <select
                    className="input"
                    value={projectId}
                    onChange={(e) => { setProjectId(e.target.value); setError(''); }}
                  >
                    <option value="">请选择项目</option>
                    {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                    <option value="__new__">＋ 新建项目…</option>
                  </select>
                  {projectId === '__new__' && (
                    <input
                      className="input"
                      style={{ marginTop: 6 }}
                      value={newProject}
                      onChange={(e) => { setNewProject(e.target.value); setError(''); }}
                      placeholder="输入新项目名称"
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="sheet-foot">
          {error && <span className="foot-error">{error}</span>}
          {task?.assigneeId && picked && onOpenSession && (
            <button type="button" className="btn" onClick={() => onOpenSession(picked.id)}>打开执行会话</button>
          )}
          <button className="btn" onClick={onCancel}>取消</button>
          <button
            className="btn primary"
            onClick={() => {
              const t = title.trim();
              if (!t) { setError('任务标题不能为空'); return; }
              let dueTs: number | null = null;
              if (dueDate) {
                const parsed = new Date(`${dueDate}T23:59:59`).getTime();
                if (Number.isFinite(parsed)) dueTs = parsed;
              }
              let pid: string | null = null;
              let ptitle = '';
              const shouldRegister = registerCenter && centerAvailable && !alreadyRegistered && !projectsLoading;
              if (shouldRegister) {
                if (projectId === '__new__') {
                  ptitle = newProject.trim();
                  if (!ptitle) { setError('请填写新项目名称'); return; }
                } else {
                  if (!projectId) { setError('请选择现有项目，或选择新建项目'); return; }
                  const p = projects.find((x) => x.id === projectId);
                  pid = projectId;
                  ptitle = p?.title ?? '';
                }
              }
              onSave({
                title: t,
                description: description.trim(),
                conversationId: conversationId || null,
                priority,
                assigneeId: assigneeId || null,
                dueDate: dueTs,
                projectId: pid,
                projectTitle: ptitle,
                registerCenter: shouldRegister,
              });
            }}
          >
            {task ? '保存' : '创建'}
          </button>
        </div>
      </div>

      {pickOpen && (
        <AgentPicker
          title={title}
          description={description}
          agents={agents}
          pickedId={assigneeId}
          onPick={(a) => { setAssigneeId(a.id); setPickOpen(false); }}
          onHire={() => { setPickOpen(false); setCoachOpen(true); }}
          onClose={() => setPickOpen(false)}
        />
      )}

      {coachOpen && (
        <AgentCoach
          seed={seed}
          onClose={() => setCoachOpen(false)}
          onUse={(drafts) => {
            const d = drafts[0];
            if (!d || !onHireDraft) { setCoachOpen(false); return; }
            void onHireDraft(d).then((a) => { if (a) setAssigneeId(a.id); setCoachOpen(false); });
          }}
        />
      )}
    </div>
  );
}

export function GroupDrawer({
  conv,
  agents,
  models,
  tasks,
  onClose,
  onPatch,
  onMemberPatch,
  onAdd,
  onRemove,
  onCleanupRemoteAgents,
  onDissolve,
  onLinkTask,
  onUnassignTask,
  onExport,
  onImport,
  onToast,
  user,
  lanPeers,
  onInviteHuman,
  onEditWorkflow,
  onCoachWorkflow,
}: {
  conv: Conversation;
  agents: Agent[];
  models: ModelInfo[];
  tasks: Task[];
  onClose: () => void;
  onPatch: (patch: { title?: string; autoReply?: boolean; supModel?: string | null; maxTurns?: number; modelId?: string | null; discussionMode?: 'workflow' | 'free'; maxHumans?: number }) => void;
  onMemberPatch: (agentId: string, patch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime'; intervalSecs?: number }) => void;
  onAdd: (agentId: string) => void;
  onRemove: (agentId: string) => void;
  onCleanupRemoteAgents?: () => void;
  onDissolve: () => void;
  onLinkTask: (taskId: string) => void;
  onUnassignTask: (taskId: string) => void;
  onExport: () => void;
  onImport: (pkg: unknown) => void;
  onToast: (msg: string) => void;
  user: { id?: string; name: string; role: string; initial: string } | null;
  lanPeers: Array<{ id: string; name: string; role: string; color: string; initial: string }>;
  onInviteHuman: (name: string, role: string) => void;
  onEditWorkflow: () => void;
  onCoachWorkflow: () => void;
}) {
  const [title, setTitle] = useState(conv.title);
  const [picking, setPicking] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const memberIds = new Set(conv.members.map((m) => m.memberId));
  const available = agents.filter((a) => !memberIds.has(a.id));
  const agentCount = conv.members.filter((m) => m.memberType === 'agent').length;
  const humanCount = conv.members.filter((m) => m.memberType === 'human').length;
  const remoteAgents = conv.members.filter((m) => m.memberType === 'agent' && m.memberId.startsWith('p_'));
  const maxHumans = conv.maxHumans ?? 10;
  const humanFull = maxHumans > 0 && humanCount >= maxHumans;
  // 可拉进群的真人：自己 + 内网发现到的同事（按名字去重）
  const humanCandidates = [
    ...(user ? [{ id: user.id ?? 'self', name: user.name, role: user.role, initial: user.initial, color: '#5B8CFF' }] : []),
    ...lanPeers.map((p) => ({ id: p.id, name: p.name, role: p.role, initial: p.initial, color: p.color })),
  ].filter((h, i, arr) => arr.findIndex((x) => x.name === h.name) === i);

  const convTasks = tasks.filter((t) => t.conversationId === conv.id);
  const activeTasks = convTasks.filter((t) => t.status !== 'done');
  const doneTasks = convTasks.filter((t) => t.status === 'done');
  const unassigned = tasks.filter((t) => t.status !== 'done' && !t.conversationId);

  async function readHandoff(file: File | undefined | null) {
    if (!file) return;
    try {
      const pkg = JSON.parse(await file.text());
      if (pkg?.kind !== 's-bot-handoff') {
        onToast('这不是 S-BOT 的交接文件');
        return;
      }
      onImport(pkg);
    } catch {
      onToast('文件解析失败，请选择导出的 .json');
    }
  }

  return (
    <aside className="drawer">
      <div className="drawer-head">
        <div><h3>群聊设置</h3><p>{agentCount} 个智能体 · {humanCount} 个真人</p></div>
        <button className="icon-btn" onClick={onClose}>✕</button>
      </div>
      <div className="drawer-body">
        <div className="dsec">
          <div className="dsec-title">群名称</div>
          <input
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => { if (title.trim() && title.trim() !== conv.title) onPatch({ title: title.trim() }); }}
          />
        </div>

        <div className="dsec">
          <div className="dsec-title">发言规则</div>
          <div className="drow">
            <div><div className="k">群聊模式</div><div className="d">工作流=按聊天逻辑图执行；自由讨论=每个智能体各回一句，最后由主持人给结论</div></div>
            <div className="seg">
              {([['workflow', '工作流'], ['free', '自由讨论']] as const).map(([k, n]) => (
                <button key={k} className={(conv.discussionMode ?? 'workflow') === k ? 'on' : ''} onClick={() => onPatch({ discussionMode: k })}>{n}</button>
              ))}
            </div>
          </div>
          <div className="drow">
            <div><div className="k">主持人决定谁说话</div><div className="d">关闭后只有被 @ 才会触发</div></div>
            <div className={`sw ${conv.autoReply ? 'on' : ''}`} onClick={() => onPatch({ autoReply: !conv.autoReply })} />
          </div>
          <div className="drow">
            <div><div className="k">主持人模型</div><div className="d">每轮多一次调用</div></div>
            <select className="dselect" value={conv.supModel ?? ''} onChange={(e) => onPatch({ supModel: e.target.value || null })}>
              <option value="">跟随默认</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div className="drow">
            <div><div className="k">会话模型</div><div className="d">覆盖所有智能体</div></div>
            <select className="dselect" value={conv.modelId ?? ''} onChange={(e) => onPatch({ modelId: e.target.value || null })}>
              <option value="">跟随默认</option>
              {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </div>
          <div className="drow">
            <div><div className="k">单条消息最多发言</div><div className="d">无限制 = 两轮讨论，最后给结论；冲突 @ 所有真人</div></div>
            <select className="dselect" value={conv.maxTurns} onChange={(e) => onPatch({ maxTurns: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} 个</option>)}
              <option value={0}>无限制</option>
            </select>
          </div>
          <div className="drow">
            <div><div className="k">真人数量上限</div><div className="d">限制群聊中真人成员数量（含远端同事），达到上限后不能再邀请真人入群</div></div>
            <select className="dselect" value={maxHumans} onChange={(e) => onPatch({ maxHumans: Number(e.target.value) })}>
              {[2, 3, 5, 10, 20].map((n) => <option key={n} value={n}>{n} 人</option>)}
              <option value={0}>不限制</option>
            </select>
          </div>
        </div>

        <div className="dsec">
          <div className="dsec-title" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>成员（{agentCount} 智能体 · {humanCount} 真人）</span>
            {remoteAgents.length > 0 && onCleanupRemoteAgents && (
              <button
                className="mini"
                title="清理其他成员加入群聊时自动带入的远端智能体"
                onClick={onCleanupRemoteAgents}
              >
                清理远端带入的智能体（{remoteAgents.length}）
              </button>
            )}
          </div>
          {conv.members.map((m) => (
            <div key={m.memberId} className="mem">
              <div className="mem-top">
                {m.avatar
                  ? <div className="av has-img" style={{ width: 28, height: 28, flexBasis: 28, background: `${m.color}22`, border: `2px solid ${m.color}` }}><img className="av-img" src={m.avatar} alt="" draggable={false} /></div>
                  : <div className="av" style={{ width: 28, height: 28, flexBasis: 28, fontSize: 11, background: `${m.color}22`, border: `2px solid ${m.color}`, color: m.color }}>{m.initial}</div>}
                <div><div className="mem-name" style={{ color: m.color }}>{m.name}</div><div className="mem-role">{m.role}</div></div>
                <button className="mini danger" title="移出群聊" onClick={() => { if (conv.members.length <= 1) return; onRemove(m.memberId); }}>−</button>
              </div>
              <div className="mem-bot">
                <span className="lbl">活跃度</span>
                <div className="seg">
                  {([['mention', '仅@'], ['interval', '间隔'], ['realtime', '实时']] as const).map(([k, n]) => (
                    <button key={k} className={(m.activity ?? 'realtime') === k ? 'on' : ''} onClick={() => onMemberPatch(m.memberId, { activity: k })}>{n}</button>
                  ))}
                </div>
                <span className="lbl" style={{ marginLeft: 'auto' }}>静音</span>
                <div className={`sw ${m.muted ? 'on' : ''}`} onClick={() => onMemberPatch(m.memberId, { muted: !m.muted })} />
              </div>
            </div>
          ))}
        </div>

        <div className="dsec">
          <div className="dsec-title">添加智能体</div>
          {available.length === 0 && <div className="dsec-empty">所有智能体都在群里了</div>}
          {available.map((a) => (
            <button key={a.id} className="add-row" onClick={() => onAdd(a.id)}>
              <AgentAvatar agent={a} size={22} />
              <div><div className="add-name">{a.name}</div><div className="add-role">{a.role}</div></div>
              <span className="plus">+</span>
            </button>
          ))}
        </div>

        <div className="dsec">
          <div className="dsec-title">邀请同事（真人 {humanCount}{maxHumans > 0 ? ` / ${maxHumans}` : ''}）</div>
          {humanFull && <div className="dsec-empty">真人已达上限（最多 {maxHumans} 人），请先调整上限或移出成员</div>}
          {!humanFull && humanCandidates.length === 0 && <div className="dsec-empty">没有识别到在线真人</div>}
          {!humanFull && humanCandidates.map((h) => {
            const inGroup = conv.members.some((m) => m.memberId === h.id || m.name === h.name);
            if (inGroup) {
              return <div key={h.id} className="dsec-empty">{h.name} 已经在群里了</div>;
            }
            return (
              <button key={h.id} className="add-row" onClick={() => onInviteHuman(h.name, h.role)}>
                <div className="av" style={{ width: 22, height: 22, flexBasis: 22, fontSize: 9.5, background: `${h.color}22`, border: `2px solid ${h.color}`, color: h.color }}>{h.initial}</div>
                <div><div className="add-name">{h.name}</div><div className="add-role">{h.role} · 真人</div></div>
                <span className="plus">+</span>
              </button>
            );
          })}
        </div>

        <div className="dsec">
          <div className="dsec-title">任务</div>
          {activeTasks.length === 0 && <div className="dsec-empty">这个群还没有进行中的任务</div>}
          {activeTasks.map((t) => (
            <div key={t.id} className="dtask">
              <span className={`dpri ${t.priority}`} />
              <div className="dtask-t">{t.title}</div>
              {t.status === 'awaiting' && <span className="dchip">待确认</span>}
              <button
                className="dlink"
                title="取消执行，回到待分配，让其他群接手"
                onClick={() => onUnassignTask(t.id)}
              >
                取消执行
              </button>
            </div>
          ))}
          {doneTasks.length > 0 && (
            <div className="dsec-hint">已完成 {doneTasks.length} 个（工作台可查看）</div>
          )}

          <button className="task-link-toggle" onClick={() => setPicking((v) => !v)}>
            {picking ? '收起待分配任务' : `+ 关联待分配任务${unassigned.length ? `（${unassigned.length}）` : ''}`}
          </button>
          {picking && (
            <div className="task-pick">
              {unassigned.length === 0 && <div className="dsec-empty">没有待分配的任务</div>}
              {unassigned.map((t) => (
                <div key={t.id} className="task-pick-row">
                  <span className={`dpri ${t.priority}`} />
                  <div className="dtask-t">{t.title}</div>
                  <button className="dlink" onClick={() => { onLinkTask(t.id); setPicking(false); }}>关联</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="dsec">
          <div className="dsec-title">交接</div>
          <div className="dsec-hint" style={{ marginTop: 0 }}>
            导出后到另一个群导入，聊天记录和任务会一起带过去，那个群可以直接接着做。
          </div>
          <div className="handoff-row">
            <button className="btn" onClick={onExport}>导出聊天记录</button>
            <button className="btn" onClick={() => fileRef.current?.click()}>导入到本群</button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => { void readHandoff(e.target.files?.[0]); e.target.value = ''; }}
            />
          </div>
        </div>

        <div className="dsec">
          <div className="dsec-title">聊天逻辑</div>
          <div className="dsec-hint" style={{ marginTop: 0 }}>这张图决定群里谁在什么时候说话，以及什么时候停。</div>
          <div className="handoff-row">
            <button className="btn" onClick={onEditWorkflow}>编辑聊天逻辑</button>
            <button className="btn" onClick={onCoachWorkflow}>用对话生成</button>
          </div>
        </div>

        <div className="dsec danger-zone">
          <button className="btn danger" onClick={onDissolve}>解散群聊</button>
        </div>
      </div>
    </aside>
  );
}

/* ---------- opencode 审批 ---------- */

const ACTION_TEXT: Record<string, string> = {
  edit: '写入文件',
  shell: '执行命令',
  external_directory: '访问外部目录',
  read: '读取文件',
  webfetch: '访问网页',
  websearch: '联网搜索',
};

export function PermissionDialog({
  request,
  agentName,
  onDecide,
}: {
  request: { action: string; resources: string[] };
  agentName: string;
  onDecide: (decision: 'once' | 'always' | 'reject') => void;
}) {
  const action = ACTION_TEXT[request.action] ?? request.action;

  return (
    <div className="overlay">
      <div className="sheet perm-sheet">
        <div className="sheet-head">
          <h3>需要你确认</h3>
          <p>{agentName} 想 {action}，需要你拍板。</p>
        </div>
        <div className="sheet-body">
          <div className="perm-action">{action}</div>
          <div className="perm-list">
            {request.resources.map((r) => <code key={r}>{r}</code>)}
          </div>
          <div className="perm-hint">允许后它才会继续；在你做出选择前会一直等待，不会自动关闭。</div>
        </div>
        <div className="sheet-foot perm-foot">
          <button className="btn" onClick={() => onDecide('reject')}>拒绝</button>
          <button className="btn" onClick={() => onDecide('always')}>总是允许</button>
          <button className="btn primary" onClick={() => onDecide('once')}>允许一次</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- opencode 提问表单 ---------- */

export interface FormFieldDef {
  key: string;
  title?: string;
  description?: string;
  type: string;
  options?: Array<{ value: string; label: string; description?: string }>;
  default?: string | number | boolean;
  placeholder?: string;
}

export function FormDialog({
  title,
  fields,
  agentName,
  onSubmit,
  onCancel,
}: {
  title: string;
  fields: FormFieldDef[];
  agentName: string;
  onSubmit: (answer: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [answers, setAnswers] = useState<Record<string, unknown>>(() => {
    const init: Record<string, unknown> = {};
    for (const f of fields) {
      if (f.type === 'multiselect') init[f.key] = f.options?.length ? [f.options[0]!.value] : [];
      else if (f.type === 'boolean') init[f.key] = f.default ?? true;
      else if (f.type === 'number' || f.type === 'integer') init[f.key] = f.default ?? 0;
      else init[f.key] = f.options?.length ? f.options[0]!.value : (f.default ?? '');
    }
    return init;
  });

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="sheet form-sheet">
        <div className="sheet-head">
          <h3>{title || '需要你回答'}</h3>
          <p>{agentName} 在继续之前想确认几件事。</p>
        </div>
        <div className="sheet-body form-body">
          {fields.map((f) => (
            <div key={f.key} className="form-field">
              <div className="form-q">{f.title || f.key}</div>
              {f.description && <div className="form-desc">{f.description}</div>}
              {f.options?.length ? (
                <div className="form-opts">
                  {f.options.map((o) => (
                    <label key={o.value} className={`form-opt ${answers[f.key] === o.value ? 'on' : ''}`}>
                      <input
                        type="radio"
                        name={f.key}
                        value={o.value}
                        checked={answers[f.key] === o.value}
                        onChange={() => setAnswers((p) => ({ ...p, [f.key]: o.value }))}
                      />
                      <span>{o.label}</span>
                      {o.description && <em>{o.description}</em>}
                    </label>
                  ))}
                </div>
              ) : (
                <input
                  className="input"
                  value={String(answers[f.key] ?? '')}
                  placeholder={f.placeholder ?? '…'}
                  onChange={(e) => setAnswers((p) => ({ ...p, [f.key]: e.target.value }))}
                />
              )}
            </div>
          ))}
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onCancel}>取消</button>
          <button className="btn primary" onClick={() => onSubmit(answers)}>提交</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- 聊天逻辑：真人确认 ---------- */

export function WorkflowApprovalDialog({
  title,
  nodeLabel,
  onDecide,
}: {
  title: string;
  nodeLabel: string;
  onDecide: (decision: 'pass' | 'changes') => void;
}) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) return; }}>
      <div className="sheet perm-sheet">
        <div className="sheet-head">
          <h3>{title || '需要你确认'}</h3>
          <p>聊天逻辑走到了「{nodeLabel || '真人确认'}」这一步。</p>
        </div>
        <div className="sheet-body">
          <div className="perm-action">确认这一步的结果</div>
          <div className="perm-hint">通过就继续往下走；要改会回到修订节点。120 秒不处理按超时处理。</div>
        </div>
        <div className="sheet-foot perm-foot">
          <button className="btn" onClick={() => onDecide('changes')}>要改</button>
          <button className="btn primary" onClick={() => onDecide('pass')}>通过</button>
        </div>
      </div>
    </div>
  );
}

/* ---------- 检查更新弹窗 ---------- */

export interface UpdateInfo {
  current: string;
  latest?: string;
  hasUpdate?: boolean;
  notes?: string;
  url?: string;
  size?: number;
  minVersion?: string;
  belowMin?: boolean;
  error?: string;
}

function fmtBytes(n: number): string {
  if (!n || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

export function UpdateDialog({ info, onClose }: { info: UpdateInfo; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState('');
  const [progress, setProgress] = useState<{ received: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const isUpdate = !!info.hasUpdate;

  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    const unsub = sbot?.onUpdateProgress?.((p: { received: number; total: number }) => setProgress(p));
    return () => { if (typeof unsub === 'function') unsub(); };
  }, []);

  const total = progress?.total || info.size || 0;
  const percent = total > 0 ? Math.min(100, Math.round(((progress?.received ?? 0) / total) * 100)) : 0;

  async function download() {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.downloadUpdate || !info.url) {
      setError('当前环境不支持自动更新，请手动下载安装包');
      return;
    }
    setBusy(true);
    setError('');
    setProgress({ received: 0, total: info.size ?? 0 });
    try {
      const r = await sbot.downloadUpdate(info.url, info.latest ?? '');
      if (r?.ok && r.path) setFile(r.path);
      else setError(r?.error || '下载失败');
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function install() {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    if (!sbot?.installUpdate || !file) return;
    try {
      const r = await sbot.installUpdate(file);
      if (!r?.ok) setError(r?.error || '启动安装包失败');
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet update-sheet">
        <div className="sheet-head">
          <h3>{isUpdate ? `发现新版本 v${info.latest}` : `版本更新信息 v${info.current}`}</h3>
          <p>
            {isUpdate ? (
              <>
                当前 v{info.current}
                {info.size ? ` · 安装包 ${fmtBytes(info.size)}` : ''}
                {' · 下载完成后会启动安装程序并退出当前客户端'}
              </>
            ) : (
              <>当前版本 v{info.current} · 以下是这个版本的更新内容</>
            )}
          </p>
        </div>
        <div className="sheet-body">
          {info.belowMin && (
            <p className="update-warn">
              当前版本 v{info.current} 已低于最低支持版本 v{info.minVersion}，请尽快升级，否则部分功能可能不兼容。
            </p>
          )}
          <div className="update-notes">
            <Markdown text={info.notes || (isUpdate ? '这一版没有写更新说明。' : '当前版本没有写入更新说明。')} />
          </div>
          {progress && (
            <div className="update-progress">
              <div className="up-bar"><i style={{ width: `${percent || 3}%` }} /></div>
              <span>
                {total > 0
                  ? `${percent}% · ${fmtBytes(progress.received)} / ${fmtBytes(total)}`
                  : `已下载 ${fmtBytes(progress.received)}`}
              </span>
            </div>
          )}
          {error && <p className="sub" style={{ color: 'var(--warn)', margin: '8px 0 0' }}>{error}</p>}
        </div>
        <div className="sheet-foot">
          {isUpdate ? (
            <>
              <button className="btn" onClick={onClose}>稍后</button>
              {file ? (
                <button className="btn primary" onClick={() => void install()}>立即安装并重启</button>
              ) : (
                <button className="btn primary" disabled={busy} onClick={() => void download()}>
                  {busy ? '下载中…' : '下载并安装'}
                </button>
              )}
            </>
          ) : (
            <button className="btn primary" onClick={onClose}>知道了</button>
          )}
        </div>
      </div>
    </div>
  );
}
