import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Spin, Typography } from 'antd';
import type { Agent, GroupWorkflow } from '@sbot/shared';
import { coachWorkflow } from './api';
import AntdThemeProvider from './AntdThemeProvider';
import { Markdown } from './markdown';
import './dialog-antd.css';

interface Msg {
  role: 'user' | 'assistant';
  content: string;
}

interface WorkflowCoachProps {
  agents: Agent[];
  memberIds?: string[];
  onReady: (result: { graph: GroupWorkflow; memberIds: string[] }) => void;
  onClose: () => void;
}

export default function WorkflowCoach({
  agents,
  memberIds = [],
  onReady,
  onClose,
}: WorkflowCoachProps) {
  return (
    <AntdThemeProvider>
      <WorkflowCoachContent agents={agents} memberIds={memberIds} onReady={onReady} onClose={onClose} />
    </AntdThemeProvider>
  );
}

function WorkflowCoachContent({
  agents,
  memberIds = [],
  onReady,
  onClose,
}: WorkflowCoachProps) {
  const [messages, setMessages] = useState<Msg[]>([
    {
      role: 'assistant',
      content: memberIds.length
        ? `告诉我你希望这个群怎么聊：谁先做、要不要评审、改几轮、最后要不要你确认。\n当前成员：${agents.filter((a) => memberIds.includes(a.id)).map((a) => `${a.name}（${a.role}）`).join('、')}`
        : `告诉我你想让这个群做什么、怎么做，我会帮你选合适的智能体并安排流程。\n可选智能体（${agents.length} 个）：${agents.map((a) => `${a.name}（${a.role}）`).join('、')}`,
    },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [readyResult, setReadyResult] = useState<{ graph: GroupWorkflow; memberIds: string[] } | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);

  useEffect(() => {
    if (!readyResult) return;
    const timer = window.setTimeout(() => onReady(readyResult), 1100);
    return () => window.clearTimeout(timer);
  }, [readyResult, onReady]);

  async function send() {
    const text = input.trim();
    if (!text || busy || readyResult) return;
    const history = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
    setMessages((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    setBusy(true);
    try {
      const r = await coachWorkflow(agents.map((a) => a.id), memberIds, history, text);
      setMessages((prev) => [...prev, { role: 'assistant', content: r.reply }]);
      if (r.status === 'ready' && r.graph) {
        setReadyResult({ graph: r.graph, memberIds: r.memberIds ?? memberIds });
      }
    } catch (e) {
      setMessages((prev) => [...prev, { role: 'assistant', content: `出错了：${String((e as Error).message ?? e)}` }]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      centered
      width={620}
      onCancel={onClose}
      title={(
        <div>
          <Typography.Title level={5} className="sbot-dialog-title">用对话生成聊天逻辑</Typography.Title>
          <Typography.Text type="secondary" className="sbot-dialog-desc">
            说清楚流程，AI 会先和你确认，再生成流程图给你调整。
          </Typography.Text>
        </div>
      )}
      footer={(
        <div className="sbot-dialog-foot">
          <Typography.Text type="secondary" className="sbot-dialog-foot-note">
            确认后才会生成流程图，不会直接改掉当前群。
          </Typography.Text>
          <Button onClick={onClose}>取消</Button>
        </div>
      )}
    >
      <div className="wf-coach-list" ref={listRef} style={{ padding: '0 0', maxHeight: '46vh' }}>
        {messages.map((m, i) => (
          <div key={i} className={`wf-coach-msg ${m.role}`}>
            <div className="wf-coach-bubble">
              {m.role === 'assistant' ? <Markdown text={m.content} /> : m.content}
            </div>
          </div>
        ))}
        {busy && (
          <div className="wf-coach-msg assistant">
            <div className="wf-coach-bubble wf-coach-typing">
              <span className="sbot-dialog-loading" style={{ padding: 0 }}>
                <Spin size="small" />
                <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>正在整理…</Typography.Text>
              </span>
            </div>
          </div>
        )}
        {readyResult && (
          <Alert
            style={{ textAlign: 'center' }}
            type="success"
            showIcon
            title="流程已生成，正在打开画布…"
          />
        )}
      </div>
      <div className="wf-coach-input" style={{ padding: '10px 0 0' }}>
        <Input.TextArea
          rows={2}
          value={input}
          disabled={busy || !!readyResult}
          placeholder="比如：帮我搭一个做数据仓库设计的小组，要有人出方案、评审、画图，改两轮，最后我确认"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <Button
          type="primary"
          style={{ alignSelf: 'flex-end', height: 36 }}
          disabled={!input.trim() || busy || !!readyResult}
          onClick={() => void send()}
        >
          发送
        </Button>
      </div>
    </Modal>
  );
}
