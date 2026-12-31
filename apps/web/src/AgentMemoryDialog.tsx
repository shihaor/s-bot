import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Agent } from '@sbot/shared';
import { Alert, Button, Empty, Input, Modal, Spin, Tag, Typography } from 'antd';
import { fetchAgentMemory, type AgentMemory } from './api';
import AntdThemeProvider from './AntdThemeProvider';
import './agentAntd.css';

function fmtWhen(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 把命中的搜索词高亮显示 */
function highlightText(text: string, terms: string[]): ReactNode {
  if (!terms.length) return text;
  const re = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(re);
  return parts.map((part, i) => (i % 2 === 1 ? <mark key={i} className="mem-hl">{part}</mark> : part));
}

/** 智能体记忆查看/检索弹窗：展示它私聊里保存的对话记忆，以及会带入群聊的跨会话记忆 */
export function AgentMemoryDialog({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const [data, setData] = useState<AgentMemory | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const seqRef = useRef(0);

  const load = useCallback(async (q: string) => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError('');
    try {
      const d = await fetchAgentMemory(agent.id, q);
      if (seq === seqRef.current) setData(d);
    } catch (e) {
      if (seq === seqRef.current) setError(String((e as Error)?.message ?? e));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [agent.id]);

  // 输入搜索词后 250ms 自动检索；清空恢复完整记忆
  useEffect(() => {
    const q = query.trim();
    const timer = window.setTimeout(() => { void load(q); }, q ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [load, query]);

  const messages = data?.messages ?? [];
  const totalAll = data?.totalMessages ?? messages.length;
  const shown = messages.length;
  const searching = !!query.trim();
  const terms = useMemo(() => query.trim().split(/\s+/).filter(Boolean), [query]);
  const crossSet = useMemo(() => new Set(data?.crossMemoryIds ?? []), [data]);

  return (
    <AntdThemeProvider>
      <Modal
        open
        centered
        width={780}
        className="memory-modal-ant"
        onCancel={onClose}
        title={
          <div className="sheet-head modal-sheet-head">
            <Typography.Title level={4} className="sheet-title">🧠 {agent.name} 的记忆</Typography.Title>
            <Typography.Paragraph type="secondary" className="sheet-desc">
              智能体在私聊里记住的对话内容；在群聊等其他会话里发言时，会参考最近 {data?.crossMemoryCount ?? 0} 条作为跨会话记忆。
            </Typography.Paragraph>
          </div>
        }
        footer={(
          <div className="sheet-foot">
            <Button className="btn" loading={loading} disabled={loading} onClick={() => void load(query.trim())}>
              {loading ? '刷新中…' : '刷新'}
            </Button>
            <Button type="primary" className="btn primary" onClick={onClose}>关闭</Button>
          </div>
        )}
      >
        <div className="sheet-body mem-body">
          <div className="mem-search">
            <span className="mem-search-ico">🔍</span>
            <Input
              className="input mem-search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索记忆内容（空格分隔多个关键词，全部命中）"
              autoFocus
            />
            {query && (
              <Button type="text" size="small" className="mem-search-clear" title="清空搜索" onClick={() => setQuery('')}>✕</Button>
            )}
            {loading && data && (
              <span className="mem-search-busy">
                <Spin size="small" />
                <Typography.Text type="secondary">搜索中…</Typography.Text>
              </span>
            )}
          </div>

          {loading && !data ? (
            <div className="cp-empty mem-loading">
              <Spin />
              <Typography.Text type="secondary">正在读取记忆…</Typography.Text>
            </div>
          ) : error && !data ? (
            <Alert type="error" showIcon message={error} className="mem-error-ant" />
          ) : (
            <>
              <div className="mem-summary">
                {searching ? (
                  <span className="mem-stat">匹配 <b>{shown}</b> 条 / 共 <b>{totalAll}</b> 条</span>
                ) : (
                  <span className="mem-stat">私聊记忆 <b>{totalAll}</b> 条</span>
                )}
                {data?.conversation && <span className="mem-stat">最近更新 {fmtWhen(data.conversation.updatedAt)}</span>}
                {data?.conversation && <span className="mem-stat">来源：{data.conversation.title}</span>}
                {!!data?.groups.length && <span className="mem-stat">参与群聊 <b>{data.groups.length}</b> 个</span>}
              </div>
              {!!data?.groups.length && !searching && (
                <div className="mem-groups">
                  {data.groups.map((g) => (
                    <span key={g.id} className="mem-group" title={`${g.title} · 它发言 ${g.ownMessages} 条`}>
                      {g.title}
                    </span>
                  ))}
                </div>
              )}
              {error && <Alert type="error" showIcon message={error} className="mem-error-ant" />}
              {shown === 0 ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={searching
                    ? `没有找到包含「${query.trim()}」的记忆，换个关键词试试`
                    : '还没有记忆内容。先和它私聊几句，或者导入一个带记忆的智能体包。'}
                  className="mem-empty"
                />
              ) : (
                <div className="mem-list">
                  {messages.map((m) => {
                    const isUser = m.role === 'user';
                    return (
                      <div key={m.id} className={`mem-item ${isUser ? 'user' : 'agent'}`}>
                        <div className="mem-head">
                          <Typography.Text strong className="mem-who" style={isUser ? undefined : { color: agent.color }}>
                            {isUser ? '我' : (m.authorName || agent.name)}
                          </Typography.Text>
                          <Typography.Text type="secondary" className="mem-time">{fmtWhen(m.createdAt)}</Typography.Text>
                          {crossSet.has(m.id) && (
                            <Tag color="blue" className="mem-tag" title="这条记忆会在群聊等其他会话中被参考">跨会话</Tag>
                          )}
                        </div>
                        <div className="mem-text">{highlightText(m.text, terms)}</div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      </Modal>
    </AntdThemeProvider>
  );
}
