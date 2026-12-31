import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Card,
  Checkbox,
  DatePicker,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Progress,
  Radio,
  Segmented,
  Select,
  Spin,
  Switch,
  Tag,
  Typography,
} from 'antd';
import dayjs from 'dayjs';
import {
  CheckOutlined,
  CloseOutlined,
  CopyOutlined,
  DownloadOutlined,
  PlusOutlined,
  SaveOutlined,
  SearchOutlined,
  SendOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading } from './LogoLoading';
import type { Agent, Conversation, GroupWorkflow, HandoffPackage, Message, ModelInfo, Task } from '@sbot/shared';
import type { AgentCoachDraft, CenterProject, GlobalSearchResult, TaskSuggestion } from './api';
import AgentCoach from './AgentCoach';
import { exportConversation as exportConversationApi, fetchCenterProjects, previewGroupWorkflow, searchAll } from './api';
import WorkflowEditor from './WorkflowEditor';
import WorkflowCoach from './WorkflowCoach';
import { Markdown } from './markdown';
import { buildShareHtml } from './shareExport';
import AgentAvatar from './AgentAvatar';

export interface MenuItem {
  label: string;
  danger?: boolean;
  onClick: () => void;
}

/** 统一的面板弹窗外壳：标题 + 副标题 + 内容 + 底部操作，自动接入 Ant Design 主题 */
function PanelModal({
  title,
  subtitle,
  children,
  footer,
  width = 580,
  onCancel,
  className,
  maskClosable = true,
  closable = true,
  keyboard = true,
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: number | string;
  onCancel?: () => void;
  className?: string;
  maskClosable?: boolean;
  closable?: boolean;
  keyboard?: boolean;
}) {
  return (
    <AntdThemeProvider>
      <Modal
        open
        centered
        width={width}
        onCancel={onCancel}
        maskClosable={maskClosable}
        closable={closable && !!onCancel}
        keyboard={keyboard}
        footer={footer}
        classNames={{ root: `panel-modal${className ? ` ${className}` : ''}` }}
        title={title ? (
          <div className="panel-modal-head">
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
        ) : null}
      >
        {children}
      </Modal>
    </AntdThemeProvider>
  );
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
        <Button type="text"
          key={i}
          className={`ctx-item ${it.danger ? 'danger' : ''}`}
          onClick={() => {
            onClose();
            it.onClick();
          }}
        >
          {it.label}
        </Button>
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
    <PanelModal
      title={title}
      width={460}
      onCancel={onCancel}
      footer={(
        <Flex justify="flex-end" gap={8}>
          <Button onClick={onCancel}>取消</Button>
          <Button danger={danger} type={danger ? 'default' : 'primary'} onClick={onConfirm}>确定</Button>
        </Flex>
      )}
    >
      <Typography.Paragraph className="confirm-msg">{message}</Typography.Paragraph>
    </PanelModal>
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
    <PanelModal
      title={title}
      subtitle={hint}
      width={440}
      onCancel={onCancel}
      footer={(
        <Flex justify="flex-end" gap={8}>
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" disabled={!allowEmpty && !value.trim()} onClick={submit}>保存</Button>
        </Flex>
      )}
    >
      <Form layout="vertical" requiredMark={false}>
        <Form.Item label={title === '设置备注' || title === '修改备注' ? '备注' : '名称'} style={{ marginBottom: 0 }}>
          <Input
            autoFocus
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onPressEnter={submit}
          />
        </Form.Item>
      </Form>
    </PanelModal>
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
    <PanelModal
      title="搜索聊天记录"
      subtitle={`共 ${messages.length} 条消息 · 点击结果跳转到对应位置`}
      width={680}
      onCancel={onClose}
      footer={null}
      className="panel-search-modal"
    >
      <Input
        autoFocus
        prefix={<SearchOutlined />}
        allowClear
        placeholder="搜索聊天记录…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      />
      <div className="panel-search-results">
        <List
          size="small"
          split={false}
          dataSource={results}
          locale={{
            emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有找到匹配的消息" />,
          }}
          renderItem={(m) => {
            const p = personOf(m.authorId);
            const name = m.authorType === 'user' ? '未知' : p?.name ?? '系统';
            return (
              <List.Item
                key={m.id}
                className="search-row panel-search-row"
                onClick={() => { onJump(m.id); onClose(); }}
              >
                <span className="who" style={{ color: p?.color }}>{name}</span>
                <span className="text">{m.text}</span>
              </List.Item>
            );
          }}
        />
      </div>
      <Typography.Text type="secondary" className="panel-modal-hint">
        {q ? `${results.length} 条结果` : '最近消息'} · 点击跳转
      </Typography.Text>
    </PanelModal>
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
    <PanelModal width={720} onCancel={onClose} footer={null} closable={false} className="panel-global-search">
      <div className="search-panel">
        <div className="search-head">
          <span className="search-icon"><SearchOutlined /></span>
          <Input
            ref={inputRef as never}
            autoFocus
            allowClear
            placeholder="搜索会话标题和全部消息…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="search-scope">
          <Segmented
            size="small"
            value={scope}
            onChange={(v) => setScope(v as 'all' | 'current')}
            options={[
              { label: '全部会话', value: 'all' },
              { label: '当前会话', value: 'current', disabled: !initialConversationId },
            ]}
          />
          <span className="search-scope-tip">
            {loading ? (
              <span className="panel-inline-loading"><Spin size="small" /> 搜索中…</span>
            ) : qTrim ? (
              `${convCount} 个会话 · ${msgCount} 条消息`
            ) : (
              '全局搜索 · Ctrl+K 打开'
            )}
          </span>
        </div>
        <div className="search-results" ref={listRef}>
          {error && <Alert type="error" showIcon message={error} />}
          {empty && (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={<span>没有找到匹配的会话或消息<br /><Typography.Text type="secondary">换个关键词试试，或按 Esc 关闭</Typography.Text></span>}
            />
          )}
          {!qTrim && (
            <>
              <div className="search-section">最近会话 <b>{recent.length}</b></div>
              {recent.length === 0 && <div className="search-empty">还没有会话</div>}
              {recent.map((c, i) => {
                const active = safeIdx === i;
                return (
                  <Button type="text"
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
                  </Button>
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
              <Button type="text"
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
              </Button>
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
              <Button type="text"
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
              </Button>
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
    </PanelModal>
  );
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
  const [exportingHtml, setExportingHtml] = useState(false);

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
    <PanelModal
      title="导出 / 分享会话"
      subtitle={`${conversation.title} · 支持复制 Markdown、下载 Markdown / HTML、或转发到 Mattermost`}
      width={760}
      onCancel={onClose}
      className="panel-share-modal"
      footer={(
        <Flex className="panel-modal-foot" justify="space-between" align="center" gap={10} wrap>
          <Typography.Text type="secondary" className="panel-modal-note">
            {pkg ? `${pkg.messages.length} 条消息` : '正在整理会话内容'}
          </Typography.Text>
          <Flex gap={8} wrap>
            <Button
              icon={<CopyOutlined />}
              disabled={!markdown}
              onClick={() => {
                void navigator.clipboard.writeText(markdown)
                  .then(() => onToast('已复制 Markdown 到剪贴板'))
                  .catch(() => onToast('复制失败，请手动选中复制'));
              }}
            >
              复制 Markdown
            </Button>
            <Button
              icon={<DownloadOutlined />}
              disabled={!markdown}
              onClick={() => download(safeName('md'), markdown, 'text/markdown;charset=utf-8')}
            >
              下载 Markdown
            </Button>
            <Button
              icon={<DownloadOutlined />}
              loading={exportingHtml}
              disabled={!markdown || exportingHtml}
              onClick={() => {
                if (!markdown || exportingHtml) return;
                setExportingHtml(true);
                void buildShareHtml(conversation.title, markdown)
                  .then((html) => download(safeName('html'), html, 'text/html;charset=utf-8'))
                  .catch((e) => onToast(`导出 HTML 失败：${String((e as Error)?.message ?? e)}`))
                  .finally(() => setExportingHtml(false));
              }}
            >
              {exportingHtml ? '生成中…' : '下载 HTML'}
            </Button>
            <Button type="primary" icon={<SendOutlined />} disabled={!markdown} onClick={() => onForward(markdown, conversation.title)}>
              转发到 Mattermost
            </Button>
            <Button onClick={onClose}>关闭</Button>
          </Flex>
        </Flex>
      )}
    >
      {loading ? (
        <div className="panel-center-state">
          <Spin size="large" />
          <Typography.Text type="secondary">正在整理会话内容…</Typography.Text>
        </div>
      ) : error ? (
        <Alert type="error" showIcon message={error} />
      ) : (
        <div className="share-preview">
          <Markdown text={markdown} headingOffset={0} />
        </div>
      )}
    </PanelModal>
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
        <Button
          type="text"
          size="small"
          className="task-float-close"
          title="关闭，不再提示"
          aria-label="关闭，不再提示"
          icon={<CloseOutlined />}
          onClick={onClose}
        />
      </div>
      <div className="task-float-body">
        <label className="task-float-field">
          <span>任务标题</span>
          <Input
            value={title}
            onChange={(e) => { setTitle(e.target.value); markDirty(); setError(''); }}
            placeholder="任务标题"
          />
        </label>
        <label className="task-float-field">
          <span>任务摘要</span>
          <Input.TextArea
            autoSize={{ minRows: 3, maxRows: 7 }}
            value={description}
            onChange={(e) => { setDescription(e.target.value); markDirty(); }}
            placeholder="根据后续执行过程自动汇总，可手动编辑"
          />
        </label>
        <div className="task-float-row">
          <Segmented
            size="small"
            value={priority}
            onChange={(v) => { setPriority(v as 'high' | 'mid' | 'low'); markDirty(); }}
            options={[
              { label: '高', value: 'high' },
              { label: '中', value: 'mid' },
              { label: '低', value: 'low' },
            ]}
          />
          <Checkbox
            className="task-float-check"
            checked={registerCenter}
            disabled={!centerAvailable || projectsLoading}
            onChange={(e) => setRegisterCenter(e.target.checked)}
          >
            <span title="登记到技术组件中心，便于生成日报和周报">登记中心</span>
          </Checkbox>
        </div>
        <label className="task-float-field">
          <span>截止时间（可选）</span>
          <DatePicker
            style={{ width: '100%' }}
            value={dueDate ? dayjs(dueDate) : null}
            placeholder="选择截止日期"
            onChange={(d) => { setDueDate(d ? d.format('YYYY-MM-DD') : ''); markDirty(); }}
          />
        </label>
        {projectsLoading && (
          <span className="task-float-hint panel-inline-loading"><Spin size="small" /> 正在读取技术组件中心项目…</span>
        )}
        {!centerAvailable && !projectsLoading && (
          <Alert
            className="task-float-warn"
            type="warning"
            showIcon
            message={`未登录 Mattermost 或中心不可用，仅保存在 S-BOT。${centerError ? centerError.slice(0, 60) : ''}`}
          />
        )}
        {needProject && !projectsLoading && (
          <div className="task-float-project">
            <Select
              style={{ width: '100%' }}
              value={projectId || undefined}
              placeholder="请选择项目"
              onChange={(v) => { projectTouchedRef.current = true; setProjectId(v); setError(''); }}
              options={[
                ...projects.map((p) => ({ label: p.title, value: p.id })),
                { label: '＋ 新建项目…', value: '__new__' },
              ]}
            />
            {projectId === '__new__' && (
              <Input
                value={newProject}
                onChange={(e) => { projectTouchedRef.current = true; setNewProject(e.target.value); setError(''); }}
                placeholder="输入新项目名称"
              />
            )}
          </div>
        )}
        {error && <Alert className="task-float-err" type="error" showIcon message={error} />}
      </div>
      <div className="task-float-foot">
        <Button disabled={busy} onClick={onClose}>关闭</Button>
        <Button type="primary" loading={busy} disabled={busy || projectsLoading} onClick={() => void submit()}>
          {busy ? '生成中…' : needProject ? '生成并登记中心' : '生成任务'}
        </Button>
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
    <PanelModal
      title="我"
      subtitle="本地身份用于内网发现和聊天，资料只存在这台电脑。"
      width={540}
      onCancel={onClose}
      className="panel-profile-modal"
      footer={(
        <Flex className="panel-modal-foot" justify="space-between" align="center">
          <Typography.Text type="secondary" className="panel-modal-note">本地资料不会上传</Typography.Text>
          <Button onClick={onClose}>关闭</Button>
        </Flex>
      )}
    >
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
            <Button onClick={() => setEditing(true)}>编辑资料</Button>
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
        <Form layout="vertical" className="profile-edit" requiredMark={false}>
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
                <Button icon={<UploadOutlined />} onClick={() => avatarInputRef.current?.click()}>
                  更换头像
                </Button>
                {draft.avatar && (
                  <Button onClick={() => setDraft({ ...draft, avatar: undefined })}>
                    恢复默认头像
                  </Button>
                )}
              </div>
            </div>
          </div>
          <div className="two">
            <Form.Item label="名字">
              <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="你的名字" />
            </Form.Item>
            <Form.Item label="职位">
              <Input value={draft.role} onChange={(e) => setDraft({ ...draft, role: e.target.value })} placeholder="比如 前端工程师" />
            </Form.Item>
          </div>
          <Form.Item label="在线状态">
            <Select
              value={draft.status}
              onChange={(v) => setDraft({ ...draft, status: v as LocalProfile['status'] })}
              options={[
                { label: '在线', value: 'online' },
                { label: '忙碌', value: 'busy' },
                { label: '离开', value: 'away' },
              ]}
            />
          </Form.Item>
          <Form.Item label="头像颜色">
            <Flex gap={8} wrap className="swatches">
              {PROFILE_COLORS.map((c) => (
                <Button
                  key={c}
                  type="text"
                  shape="circle"
                  aria-label={`头像颜色 ${c}`}
                  className={`swatch ${draft.color === c ? 'on' : ''}`}
                  style={{ background: c }}
                  icon={draft.color === c ? <CheckOutlined /> : undefined}
                  onClick={() => setDraft({ ...draft, color: c })}
                />
              ))}
            </Flex>
          </Form.Item>
          {error && <Alert type="error" showIcon message={error} />}
          <Flex justify="flex-end" gap={8} className="profile-actions">
            <Button onClick={() => { setDraft(profile); setEditing(false); setError(''); }}>取消</Button>
            <Button type="primary" onClick={saveProfile}>保存资料</Button>
          </Flex>
        </Form>
      )}
    </PanelModal>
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

  const agentOptions = useMemo(
    () => agents.map((a) => ({ value: a.id, label: a.name, agent: a })),
    [agents],
  );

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
    <>
      <PanelModal
        title="新建群聊"
        subtitle="至少选 2 个智能体，系统会按他们的角色生成一张聊天逻辑图。"
        width={680}
        onCancel={onCancel}
        className="panel-new-group-modal"
        footer={(
          <Flex justify="flex-end" gap={8}>
            <Button onClick={onCancel}>取消</Button>
            <Button
              type="primary"
              disabled={picked.size < 2}
              onClick={() => onCreate(name, [...picked], mode === 'workflow' ? graph : null, mode)}
            >
              创建群聊
            </Button>
          </Flex>
        )}
      >
        <Form layout="vertical" requiredMark={false} className="panel-form">
          <Form.Item label="群名称" style={{ marginBottom: 12 }}>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="留空自动生成，比如「首页改版评审」"
              prefix={<PlusOutlined />}
            />
          </Form.Item>
          <Form.Item label={`选择智能体（已选 ${picked.size} 个）`} style={{ marginBottom: 12 }}>
            <Select
              mode="multiple"
              allowClear
              showSearch
              className="group-agent-select"
              placeholder="搜索并选择智能体，可多选"
              value={[...picked]}
              onChange={(values) => setPicked(new Set(values))}
              options={agentOptions}
              filterOption={(input, option) => {
                const agent = (option as { agent?: Agent } | undefined)?.agent;
                const q = input.trim().toLowerCase();
                if (!q) return true;
                return `${agent?.name ?? ''} ${agent?.role ?? ''}`.toLowerCase().includes(q);
              }}
              optionRender={(option) => {
                const agent = (option.data as { agent?: Agent }).agent;
                if (!agent) return option.label;
                return (
                  <Flex className="group-agent-option" align="center" gap={8}>
                    <AgentAvatar agent={agent} size={22} />
                    <span className="group-agent-option-name">{agent.name}</span>
                    {agent.role && <span className="group-agent-option-role">{agent.role}</span>}
                  </Flex>
                );
              }}
              tagRender={(props) => {
                const agent = agents.find((a) => a.id === props.value);
                if (!agent) {
                  return (
                    <Tag closable={props.closable} onClose={props.onClose} className="group-agent-tag">
                      {props.label}
                    </Tag>
                  );
                }
                return (
                  <Tag
                    closable={props.closable}
                    onClose={props.onClose}
                    onMouseDown={(e) => e.preventDefault()}
                    className="group-agent-tag"
                  >
                    <AgentAvatar agent={agent} size={16} />
                    <span className="group-agent-tag-name">{agent.name}</span>
                  </Tag>
                );
              }}
            />
          </Form.Item>
          <Form.Item
            label="群聊模式"
            style={{ marginBottom: 12 }}
            extra={<Typography.Text type="secondary">{mode === 'free' ? '自由讨论：每个智能体各回一句，最后由主持人给结论' : '工作流：按聊天逻辑图执行（评审/修订/验收等）'}</Typography.Text>}
          >
            <Segmented
              value={mode}
              onChange={(v) => setMode(v as 'workflow' | 'free')}
              options={[
                { label: '工作流', value: 'workflow' },
                { label: '自由讨论', value: 'free' },
              ]}
            />
          </Form.Item>
          {mode === 'workflow' && (
            <Form.Item label="聊天逻辑（自动生成，可调整）" style={{ marginBottom: 0 }}>
              <div className="wf-preview">
                {graphBusy && <span className="wf-preview-hint panel-inline-loading"><Spin size="small" /> 正在生成…</span>}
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
                <Flex gap={8} wrap>
                  <Button disabled={!graph} onClick={() => setEditorOpen(true)}>编辑聊天逻辑</Button>
                  <Button onClick={() => setCoachOpen(true)}>用对话生成</Button>
                </Flex>
              </div>
            </Form.Item>
          )}
        </Form>
      </PanelModal>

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
    </>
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
    <PanelModal
      title="推荐智能体"
      subtitle="按任务标题和描述匹配；没有合适的，可以让教练现场招一个。"
      width={560}
      onCancel={onClose}
      className="panel-agent-picker-modal"
      footer={(
        <Flex justify="flex-end" gap={8}>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" onClick={onHire}>招聘新智能体（对话式）</Button>
        </Flex>
      )}
    >
      <div className="panel-pick-section">
        <Typography.Text strong>{recs.length ? '为你推荐' : '还没有太合适的'}</Typography.Text>
        {recs.length ? (
          <Flex vertical gap={6} className="panel-pick-list">
            {recs.map(({ a, score }) => (
              <Button
                key={a.id}
                className="panel-pick-row"
                onClick={() => onPick(a)}
              >
                <span className="panel-pick-main">
                  <b>{a.name}{a.id === pickedId ? '（已选）' : ''}</b>
                  <span>{[a.role, ...(a.skills ?? []).slice(0, 3)].filter(Boolean).join(' · ') || '智能体'}</span>
                </span>
                <Tag color="processing">{score >= 6 ? '很匹配' : score >= 3 ? '较匹配' : '匹配'}</Tag>
              </Button>
            ))}
          </Flex>
        ) : (
          <Typography.Text type="secondary">现有智能体里没有太合适的，建议直接招聘一个。</Typography.Text>
        )}
      </div>
      <div className="panel-pick-section">
        <Typography.Text strong>全部智能体</Typography.Text>
        <Input
          prefix={<SearchOutlined />}
          allowClear
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="搜索名字 / 岗位 / 技能"
        />
        <Flex vertical gap={4}>
          {list.map((a) => (
            <Button
              key={a.id}
              type="text"
              className="panel-pick-row compact"
              onClick={() => onPick(a)}
            >
              <span className="panel-pick-main inline">
                <span>{a.name}{a.role ? ` · ${a.role}` : ''}{a.id === pickedId ? '（已选）' : ''}</span>
              </span>
            </Button>
          ))}
          {list.length === 0 && <Typography.Text type="secondary">没搜到</Typography.Text>}
        </Flex>
      </div>
    </PanelModal>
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

  const handleSave = () => {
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
  };

  return (
    <AntdThemeProvider>
      <Modal
        open
        centered
        width={580}
        className="taskm-task-dialog"
        onCancel={onCancel}
        title={(
          <div className="taskm-dialog-title">
            <Typography.Text strong>{task ? '编辑任务' : '新建任务'}</Typography.Text>
            <Typography.Text type="secondary">写清楚要做什么，可以指派给某个智能体，也可以交给群聊。</Typography.Text>
          </div>
        )}
        footer={(
          <Flex className="taskm-dialog-foot" align="center" justify="flex-end" wrap gap={8}>
            {error && <Typography.Text type="danger" className="taskm-dialog-error">{error}</Typography.Text>}
            {task?.assigneeId && picked && onOpenSession && (
              <Button onClick={() => onOpenSession(picked.id)}>打开执行会话</Button>
            )}
            <Button onClick={onCancel}>取消</Button>
            <Button type="primary" onClick={handleSave}>{task ? '保存' : '创建'}</Button>
          </Flex>
        )}
      >
        <Form layout="vertical" className="taskm-task-form" requiredMark={false}>
          <Form.Item label="任务标题" required>
            <Input
              value={title}
              onChange={(e) => { setTitle(e.target.value); setError(''); }}
              placeholder="比如 整理首页改版的评审结论"
              autoFocus
            />
          </Form.Item>
          <Form.Item label="描述">
            <Input.TextArea
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="补充背景、验收标准；写得越具体，推荐 / 招聘的智能体越准"
            />
          </Form.Item>
          <Form.Item label="分配给智能体">
            <Flex className="taskm-assignee-row" align="center" gap={8} wrap>
              <Typography.Text className="taskm-assignee-picked" type={picked ? undefined : 'secondary'}>
                {picked ? `${picked.name}${picked.role ? ` · ${picked.role}` : ''}` : '不指定（交给群聊）'}
              </Typography.Text>
              {picked && <Button size="small" onClick={() => setAssigneeId('')}>清空</Button>}
              <Button size="small" onClick={() => setPickOpen(true)}>推荐智能体</Button>
            </Flex>
          </Form.Item>
          <Form.Item label="分配给群聊">
            <Select
              className="taskm-dialog-select"
              value={conversationId}
              onChange={(v) => setConversationId(v)}
              options={[
                { value: '', label: '不分配' },
                ...groups.map((g) => ({ value: g.id, label: g.title })),
              ]}
            />
          </Form.Item>
          <Flex className="taskm-dialog-two" gap={12} wrap>
            <Form.Item label="截止时间" className="taskm-dialog-col">
              <DatePicker
                className="taskm-dialog-date"
                value={dueDate ? dayjs(dueDate) : null}
                onChange={(d) => setDueDate(d ? d.format('YYYY-MM-DD') : '')}
                format="YYYY-MM-DD"
                placeholder="选择截止日期"
              />
            </Form.Item>
            <Form.Item label="优先级" className="taskm-dialog-col">
              <Segmented
                block
                value={priority}
                onChange={(v) => setPriority(v as 'high' | 'mid' | 'low')}
                options={[
                  { value: 'high', label: '高' },
                  { value: 'mid', label: '中' },
                  { value: 'low', label: '低' },
                ]}
              />
            </Form.Item>
          </Flex>
          {alreadyRegistered ? (
            <Card size="small" className="taskm-center-register-card">
              <Typography.Text strong className="taskm-center-registered-title">已登记技术组件中心</Typography.Text>
              <Typography.Text type="secondary">{task?.projectTitle || '项目'} · 任务 #{task?.centerTaskId}</Typography.Text>
            </Card>
          ) : (
            <Card size="small" className="taskm-center-register-card">
              <Checkbox
                checked={registerCenter}
                disabled={!centerAvailable || projectsLoading}
                onChange={(e) => setRegisterCenter(e.target.checked)}
              >
                同时登记到技术组件中心（便于生成日报和周报）
              </Checkbox>
              {projectsLoading && (
                <Flex align="center" gap={6}>
                  <LogoLoading inline size="xs" text="正在读取技术组件中心项目…" />
                </Flex>
              )}
              {!centerAvailable && !projectsLoading && (
                <Alert
                  type="warning"
                  showIcon
                  className="taskm-dialog-alert"
                  title={`未登录 Mattermost 或中心不可用，任务只保存在 S-BOT。${centerError ? `（${centerError}）` : ''}`}
                />
              )}
              {registerCenter && centerAvailable && !projectsLoading && (
                <Flex vertical gap={6}>
                  <Select
                    className="taskm-dialog-select"
                    value={projectId}
                    onChange={(v) => { setProjectId(v); setError(''); }}
                    options={[
                      { value: '', label: '请选择项目' },
                      ...projects.map((p) => ({ value: p.id, label: p.title })),
                      { value: '__new__', label: '＋ 新建项目…' },
                    ]}
                  />
                  {projectId === '__new__' && (
                    <Input
                      value={newProject}
                      onChange={(e) => { setNewProject(e.target.value); setError(''); }}
                      placeholder="输入新项目名称"
                    />
                  )}
                </Flex>
              )}
            </Card>
          )}
        </Form>
      </Modal>
      {(pickOpen || coachOpen) && (
        <div className="taskm-picker-layer">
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
      )}
    </AntdThemeProvider>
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
  onPatch: (patch: { title?: string; autoReply?: boolean; supModel?: string | null; maxTurns?: number; modelId?: string | null; discussionMode?: 'workflow' | 'free'; maxHumans?: number }) => void | Promise<void>;
  onMemberPatch: (agentId: string, patch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime'; intervalSecs?: number }) => void | Promise<void>;
  onAdd: (agentId: string) => void | Promise<void>;
  onRemove: (agentId: string) => void | Promise<void>;
  onCleanupRemoteAgents?: () => void;
  onDissolve: () => void;
  onLinkTask: (taskId: string) => void | Promise<void>;
  onUnassignTask: (taskId: string) => void | Promise<void>;
  onExport: () => void;
  onImport: (pkg: unknown) => void | Promise<void>;
  onToast: (msg: string) => void;
  user: { id?: string; name: string; role: string; initial: string } | null;
  lanPeers: Array<{ id: string; name: string; role: string; color: string; initial: string }>;
  onInviteHuman: (name: string, role: string) => void | Promise<void>;
  onEditWorkflow: () => void;
  onCoachWorkflow: () => void;
}) {
  const [title, setTitle] = useState(conv.title);
  const [discussionMode, setDiscussionMode] = useState<'workflow' | 'free'>(conv.discussionMode ?? 'workflow');
  const [autoReply, setAutoReply] = useState(conv.autoReply);
  const [supModel, setSupModel] = useState(conv.supModel ?? '');
  const [modelId, setModelId] = useState(conv.modelId ?? '');
  const [maxTurns, setMaxTurns] = useState(conv.maxTurns);
  const [maxHumans, setMaxHumans] = useState(conv.maxHumans ?? 10);
  const [memberDrafts, setMemberDrafts] = useState<Record<string, { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime' }>>({});
  const [pendingAddAgents, setPendingAddAgents] = useState<string[]>([]);
  const [pendingInviteHumans, setPendingInviteHumans] = useState<string[]>([]);
  const [pendingRemovals, setPendingRemovals] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const memberIds = new Set(conv.members.map((m) => m.memberId));
  const available = agents.filter((a) => !memberIds.has(a.id));
  const agentCount = conv.members.filter((m) => m.memberType === 'agent').length;
  const humanCount = conv.members.filter((m) => m.memberType === 'human').length;
  const remoteAgents = conv.members.filter((m) => m.memberType === 'agent' && m.memberId.startsWith('p_'));
  const humanFull = maxHumans > 0 && humanCount >= maxHumans;
  // 可拉进群的真人：自己 + 内网发现到的同事（按名字去重）
  const humanCandidates = [
    ...(user ? [{ id: user.id ?? 'self', name: user.name, role: user.role, initial: user.initial, color: '#5B8CFF' }] : []),
    ...lanPeers.map((p) => ({ id: p.id, name: p.name, role: p.role, initial: p.initial, color: p.color })),
  ].filter((h, i, arr) => arr.findIndex((x) => x.name === h.name) === i);
  const invitableHumans = humanCandidates.filter((h) => !conv.members.some((m) => m.memberId === h.id || m.name === h.name));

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

  function setMemberDraft(id: string, patch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime' }) {
    setMemberDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }

  function toggleRemoval(id: string) {
    setPendingRemovals((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (conv.members.length - prev.length <= 1) return prev;
      return [...prev, id];
    });
  }

  async function saveAll() {
    if (saving) return;
    setSaving(true);
    try {
      const patch: {
        title?: string; autoReply?: boolean; supModel?: string | null; maxTurns?: number;
        modelId?: string | null; discussionMode?: 'workflow' | 'free'; maxHumans?: number;
      } = {};
      const nextTitle = title.trim();
      if (nextTitle && nextTitle !== conv.title) patch.title = nextTitle;
      if (discussionMode !== (conv.discussionMode ?? 'workflow')) patch.discussionMode = discussionMode;
      if (autoReply !== conv.autoReply) patch.autoReply = autoReply;
      if (supModel !== (conv.supModel ?? '')) patch.supModel = supModel || null;
      if (modelId !== (conv.modelId ?? '')) patch.modelId = modelId || null;
      if (maxTurns !== conv.maxTurns) patch.maxTurns = maxTurns;
      if (maxHumans !== (conv.maxHumans ?? 10)) patch.maxHumans = maxHumans;
      if (Object.keys(patch).length) await onPatch(patch);

      for (const m of conv.members) {
        if (pendingRemovals.includes(m.memberId)) continue;
        const draft = memberDrafts[m.memberId];
        if (!draft) continue;
        const memberPatch: { muted?: boolean; activity?: 'mention' | 'interval' | 'realtime' } = {};
        if (draft.activity !== undefined && draft.activity !== (m.activity ?? 'realtime')) memberPatch.activity = draft.activity;
        if (draft.muted !== undefined && draft.muted !== !!m.muted) memberPatch.muted = draft.muted;
        if (Object.keys(memberPatch).length) await onMemberPatch(m.memberId, memberPatch);
      }

      for (const id of pendingRemovals) await onRemove(id);
      for (const id of pendingAddAgents) await onAdd(id);
      for (const id of pendingInviteHumans) {
        const h = invitableHumans.find((x) => x.id === id);
        if (h) await onInviteHuman(h.name, h.role);
      }

      onToast('群聊设置已保存');
      onClose();
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AntdThemeProvider>
      <Drawer
        open
        onClose={onClose}
        width="min(620px, 96vw)"
        title={(
          <div className="panel-drawer-head">
            <h3>群聊设置</h3>
            <p>{agentCount} 个智能体 · {humanCount} 个真人</p>
          </div>
        )}
        classNames={{ root: 'panel-group-drawer' }}
        styles={{ body: { padding: '14px 18px' }, footer: { padding: '12px 18px', borderTop: '1px solid var(--border-soft)', background: 'var(--bg-soft)' } }}
        footer={(
          <Flex justify="space-between" align="center" gap={10}>
            <Button
              type="primary"
              icon={<SaveOutlined />}
              loading={saving}
              disabled={saving}
              onClick={() => void saveAll()}
            >
              保存
            </Button>
            <Button danger disabled={saving} onClick={onDissolve}>解散群聊</Button>
          </Flex>
        )}
      >
      <div className="drawer-body">
        <div className="dsec">
          <div className="dsec-title">群名称</div>
          <Input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>

        <div className="dsec">
          <div className="dsec-title">发言规则</div>
          <div className="drow">
            <div><div className="k">群聊模式</div><div className="d">工作流=按聊天逻辑图执行；自由讨论=每个智能体各回一句，最后由主持人给结论</div></div>
            <Segmented
              size="small"
              value={discussionMode}
              onChange={(v) => setDiscussionMode(v as 'workflow' | 'free')}
              options={[
                { label: '工作流', value: 'workflow' },
                { label: '自由讨论', value: 'free' },
              ]}
            />
          </div>
          <div className="drow">
            <div><div className="k">主持人决定谁说话</div><div className="d">关闭后只有被 @ 才会触发</div></div>
            <Switch checked={autoReply} onChange={setAutoReply} />
          </div>
          <div className="drow">
            <div><div className="k">主持人模型</div><div className="d">每轮多一次调用</div></div>
            <Select
              className="dselect"
              value={supModel}
              onChange={setSupModel}
              options={[
                { label: '跟随默认', value: '' },
                ...models.map((m) => ({ label: m.name, value: m.id })),
              ]}
            />
          </div>
          <div className="drow">
            <div><div className="k">会话模型</div><div className="d">覆盖所有智能体</div></div>
            <Select
              className="dselect"
              value={modelId}
              onChange={setModelId}
              options={[
                { label: '跟随默认', value: '' },
                ...models.map((m) => ({ label: m.name, value: m.id })),
              ]}
            />
          </div>
          <div className="drow">
            <div><div className="k">单条消息最多发言</div><div className="d">无限制 = 两轮讨论，最后给结论；冲突 @ 所有真人</div></div>
            <Select
              className="dselect"
              value={maxTurns}
              onChange={(v) => setMaxTurns(Number(v))}
              options={[
                ...[1, 2, 3, 4, 5].map((n) => ({ label: `${n} 个`, value: n })),
                { label: '无限制', value: 0 },
              ]}
            />
          </div>
          <div className="drow">
            <div><div className="k">真人数量上限</div><div className="d">限制群聊中真人成员数量（含远端同事），达到上限后不能再邀请真人入群</div></div>
            <Select
              className="dselect"
              value={maxHumans}
              onChange={(v) => setMaxHumans(Number(v))}
              options={[
                ...[2, 3, 5, 10, 20].map((n) => ({ label: `${n} 人`, value: n })),
                { label: '不限制', value: 0 },
              ]}
            />
          </div>
        </div>

        <div className="dsec">
          <div className="dsec-title" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>成员（{agentCount} 智能体 · {humanCount} 真人）</span>
            {remoteAgents.length > 0 && onCleanupRemoteAgents && (
              <Button
                size="small"
                className="mini"
                title="清理其他成员加入群聊时自动带入的远端智能体（保存后生效）"
                onClick={() => {
                  setPendingRemovals((prev) => Array.from(new Set([...prev, ...remoteAgents.map((m) => m.memberId)])));
                }}
              >
                清理远端带入的智能体（{remoteAgents.length}）
              </Button>
            )}
          </div>
          {conv.members.map((m) => {
            const isRemoved = pendingRemovals.includes(m.memberId);
            const draft = memberDrafts[m.memberId];
            const act = draft?.activity ?? m.activity ?? 'realtime';
            const muted = draft?.muted ?? !!m.muted;
            return (
            <div key={m.memberId} className={`mem ${isRemoved ? 'pending-remove' : ''}`}>
              <div className="mem-top">
                {m.avatar
                  ? <div className="av has-img" style={{ width: 28, height: 28, flexBasis: 28, background: `${m.color}22`, border: `2px solid ${m.color}` }}><img className="av-img" src={m.avatar} alt="" draggable={false} /></div>
                  : <div className="av" style={{ width: 28, height: 28, flexBasis: 28, fontSize: 11, background: `${m.color}22`, border: `2px solid ${m.color}`, color: m.color }}>{m.initial}</div>}
                <div><div className="mem-name" style={{ color: m.color }}>{m.name}</div><div className="mem-role">{m.role}</div></div>
                {isRemoved && <Tag color="warning" className="dchip">待移除</Tag>}
                <Button
                  size="small"
                  danger={!isRemoved}
                  type="text"
                  className="mini danger"
                  title={isRemoved ? '撤销移除' : '移出群聊（保存后生效）'}
                  onClick={() => toggleRemoval(m.memberId)}
                >
                  {isRemoved ? '恢复' : '−'}
                </Button>
              </div>
              <div className="mem-bot">
                <span className="lbl">活跃度</span>
                <Segmented
                  size="small"
                  disabled={isRemoved}
                  value={act}
                  onChange={(v) => setMemberDraft(m.memberId, { activity: v as 'mention' | 'interval' | 'realtime' })}
                  options={[
                    { label: '仅@', value: 'mention' },
                    { label: '间隔', value: 'interval' },
                    { label: '实时', value: 'realtime' },
                  ]}
                />
                <span className="lbl" style={{ marginLeft: 'auto' }}>静音</span>
                <Switch
                  size="small"
                  disabled={isRemoved}
                  checked={muted}
                  onChange={(checked) => setMemberDraft(m.memberId, { muted: checked })}
                />
              </div>
            </div>
            );
          })}
        </div>

        <div className="dsec">
          <div className="dsec-title">添加智能体</div>
          {available.length === 0 ? (
            <div className="dsec-empty">所有智能体都在群里了</div>
          ) : (
            <Select
              mode="multiple"
              showSearch
              allowClear
              className="dsec-multi-select"
              placeholder="选择要添加的智能体（可多选，保存后生效）"
              optionFilterProp="label"
              value={pendingAddAgents}
              onChange={(ids) => setPendingAddAgents(ids as string[])}
              options={available.map((a) => ({
                label: `${a.name}${a.role ? ` · ${a.role}` : ''}`,
                value: a.id,
              }))}
              notFoundContent="没有匹配的智能体"
            />
          )}
        </div>

        <div className="dsec">
          <div className="dsec-title">邀请同事（真人 {humanCount}{maxHumans > 0 ? ` / ${maxHumans}` : ''}）</div>
          {humanFull && <div className="dsec-empty">真人已达上限（最多 {maxHumans} 人），请先调整上限或移出成员</div>}
          {!humanFull && humanCandidates.length === 0 && <div className="dsec-empty">没有识别到在线真人</div>}
          {!humanFull && humanCandidates.length > 0 && (
            invitableHumans.length === 0 ? (
              <div className="dsec-empty">所有在线真人都已经在群里了</div>
            ) : (
              <Select
                mode="multiple"
                showSearch
                allowClear
                className="dsec-multi-select"
                placeholder="选择要邀请的同事（可多选，保存后生效）"
                optionFilterProp="label"
                value={pendingInviteHumans}
                onChange={(ids) => {
                  const arr = ids as string[];
                  const slots = maxHumans > 0 ? Math.max(0, maxHumans - humanCount) : Number.MAX_SAFE_INTEGER;
                  if (arr.length > slots) {
                    onToast(`真人数量上限最多还能邀请 ${slots} 位`);
                    setPendingInviteHumans(arr.slice(0, slots));
                  } else {
                    setPendingInviteHumans(arr);
                  }
                }}
                options={invitableHumans.map((h) => ({
                  label: `${h.name}${h.role ? ` · ${h.role}` : ''} · 真人`,
                  value: h.id,
                }))}
                notFoundContent="没有匹配的同事"
              />
            )
          )}
        </div>

        <div className="dsec">
          <div className="dsec-title">任务</div>
          {activeTasks.length === 0 && <div className="dsec-empty">这个群还没有进行中的任务</div>}
          {activeTasks.map((t) => (
            <div key={t.id} className="dtask">
              <span className={`dpri ${t.priority}`} />
              <div className="dtask-t">{t.title}</div>
              {t.status === 'awaiting' && <Tag className="dchip">待确认</Tag>}
              <Button
                type="link"
                size="small"
                className="dlink"
                title="取消执行，回到待分配，让其他群接手"
                onClick={() => onUnassignTask(t.id)}
              >
                取消执行
              </Button>
            </div>
          ))}
          {doneTasks.length > 0 && (
            <div className="dsec-hint">已完成 {doneTasks.length} 个（工作台可查看）</div>
          )}

          <Button type="link" size="small" className="task-link-toggle" onClick={() => setPicking((v) => !v)}>
            {picking ? '收起待分配任务' : `+ 关联待分配任务${unassigned.length ? `（${unassigned.length}）` : ''}`}
          </Button>
          {picking && (
            <div className="task-pick">
              {unassigned.length === 0 && <div className="dsec-empty">没有待分配的任务</div>}
              {unassigned.map((t) => (
                <div key={t.id} className="task-pick-row">
                  <span className={`dpri ${t.priority}`} />
                  <div className="dtask-t">{t.title}</div>
                  <Button type="link" size="small" className="dlink" onClick={() => { onLinkTask(t.id); setPicking(false); }}>关联</Button>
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
            <Button onClick={onExport}>导出聊天记录</Button>
            <Button icon={<UploadOutlined />} onClick={() => fileRef.current?.click()}>导入到本群</Button>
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
            <Button onClick={onEditWorkflow}>编辑聊天逻辑</Button>
            <Button onClick={onCoachWorkflow}>用对话生成</Button>
          </div>
        </div>
      </div>
      </Drawer>
    </AntdThemeProvider>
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
    <PanelModal
      title="需要你确认"
      subtitle={`${agentName} 想 ${action}，需要你拍板。`}
      width={520}
      closable={false}
      maskClosable={false}
      keyboard={false}
      className="panel-permission-modal"
      footer={(
        <Flex justify="flex-end" gap={8}>
          <Button onClick={() => onDecide('reject')}>拒绝</Button>
          <Button onClick={() => onDecide('always')}>总是允许</Button>
          <Button type="primary" onClick={() => onDecide('once')}>允许一次</Button>
        </Flex>
      )}
    >
      <Alert
        type="warning"
        showIcon
        message={action}
        description="允许后它才会继续；在你做出选择前会一直等待，不会自动关闭。"
        className="panel-alert"
      />
      <div className="perm-list">
        {request.resources.map((r) => <Tag key={r} className="panel-code-tag"><code>{r}</code></Tag>)}
      </div>
    </PanelModal>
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
    <PanelModal
      title={title || '需要你回答'}
      subtitle={`${agentName} 在继续之前想确认几件事。`}
      width={560}
      onCancel={onCancel}
      className="panel-form-modal"
      footer={(
        <Flex justify="flex-end" gap={8}>
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" onClick={() => onSubmit(answers)}>提交</Button>
        </Flex>
      )}
    >
      <Form layout="vertical" className="panel-form" requiredMark={false}>
        {fields.map((f) => (
          <Form.Item
            key={f.key}
            label={f.title || f.key}
            extra={f.description}
            style={{ marginBottom: 14 }}
          >
            {f.type === 'multiselect' && f.options?.length ? (
              <Select
                mode="multiple"
                value={Array.isArray(answers[f.key]) ? answers[f.key] as string[] : []}
                placeholder={f.placeholder ?? '请选择'}
                onChange={(v) => setAnswers((p) => ({ ...p, [f.key]: v }))}
                options={f.options.map((o) => ({ label: o.label, value: o.value }))}
              />
            ) : f.options?.length ? (
              <Radio.Group
                className="panel-radio-group"
                value={answers[f.key]}
                onChange={(e) => setAnswers((p) => ({ ...p, [f.key]: e.target.value }))}
              >
                <Flex vertical gap={6}>
                  {f.options.map((o) => (
                    <Radio key={o.value} value={o.value}>
                      <span>{o.label}</span>
                      {o.description && (
                        <Typography.Text type="secondary" className="panel-radio-desc">{o.description}</Typography.Text>
                      )}
                    </Radio>
                  ))}
                </Flex>
              </Radio.Group>
            ) : f.type === 'boolean' ? (
              <Switch
                checked={answers[f.key] === true}
                onChange={(checked) => setAnswers((p) => ({ ...p, [f.key]: checked }))}
              />
            ) : f.type === 'number' || f.type === 'integer' ? (
              <InputNumber
                style={{ width: '100%' }}
                value={typeof answers[f.key] === 'number' ? answers[f.key] as number : undefined}
                placeholder={f.placeholder ?? ''}
                onChange={(v) => setAnswers((p) => ({ ...p, [f.key]: v ?? 0 }))}
              />
            ) : (
              <Input
                value={String(answers[f.key] ?? '')}
                placeholder={f.placeholder ?? '…'}
                onChange={(e) => setAnswers((p) => ({ ...p, [f.key]: e.target.value }))}
              />
            )}
          </Form.Item>
        ))}
      </Form>
    </PanelModal>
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
    <PanelModal
      title={title || '需要你确认'}
      subtitle={`聊天逻辑走到了「${nodeLabel || '真人确认'}」这一步。`}
      width={500}
      closable={false}
      maskClosable={false}
      keyboard={false}
      className="panel-permission-modal"
      footer={(
        <Flex justify="flex-end" gap={8}>
          <Button onClick={() => onDecide('changes')}>要改</Button>
          <Button type="primary" onClick={() => onDecide('pass')}>通过</Button>
        </Flex>
      )}
    >
      <Alert
        type="info"
        showIcon
        message="确认这一步的结果"
        description="通过就继续往下走；要改会回到修订节点。120 秒不处理按超时处理。"
        className="panel-alert"
      />
    </PanelModal>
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
    <PanelModal
      title={isUpdate ? `发现新版本 v${info.latest}` : `版本更新信息 v${info.current}`}
      subtitle={isUpdate ? (
        <>
          当前 v{info.current}
          {info.size ? ` · 安装包 ${fmtBytes(info.size)}` : ''}
          {' · 下载完成后会启动安装程序并退出当前客户端'}
        </>
      ) : (
        <>当前版本 v{info.current} · 以下是这个版本的更新内容</>
      )}
      width={600}
      onCancel={onClose}
      className="panel-update-modal"
      footer={isUpdate ? (
        <Flex justify="flex-end" gap={8}>
          <Button onClick={onClose}>稍后</Button>
          {file ? (
            <Button type="primary" onClick={() => void install()}>立即安装并重启</Button>
          ) : (
            <Button type="primary" loading={busy} disabled={busy} onClick={() => void download()}>
              {busy ? '下载中…' : '下载并安装'}
            </Button>
          )}
        </Flex>
      ) : (
        <Flex justify="flex-end"><Button type="primary" onClick={onClose}>知道了</Button></Flex>
      )}
    >
      {info.belowMin && (
        <Alert
          className="panel-alert"
          type="warning"
          showIcon
          message={`当前版本 v${info.current} 已低于最低支持版本 v${info.minVersion}，请尽快升级，否则部分功能可能不兼容。`}
        />
      )}
      <div className="update-notes">
        <Markdown text={info.notes || (isUpdate ? '这一版没有写更新说明。' : '当前版本没有写入更新说明。')} />
      </div>
      {progress && (
        <div className="panel-progress">
          <Progress percent={percent} status={busy ? 'active' : 'normal'} showInfo={false} />
          <Typography.Text type="secondary">
            {total > 0
              ? `${percent}% · ${fmtBytes(progress.received)} / ${fmtBytes(total)}`
              : `已下载 ${fmtBytes(progress.received)}`}
          </Typography.Text>
        </div>
      )}
      {error && <Alert className="panel-alert" type="error" showIcon message={error} />}
    </PanelModal>
  );
}
