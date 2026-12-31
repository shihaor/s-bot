import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Spin, Tag, Typography } from 'antd';
import { coachAgent, type AgentCoachDraft } from './api';
import AntdThemeProvider from './AntdThemeProvider';
import { Markdown } from './markdown';
import './agentAntd.css';

interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

interface Props {
  onClose: () => void;
  onUse: (drafts: AgentCoachDraft[]) => void;
  /** 带着任务上下文进来：自动发出第一句，教练直接开始追问 */
  seed?: string;
}

const STARTERS = [
  '帮我做一个偏技术的架构师，说话直接一点',
  '帮我配一支电商系统团队：产品、前端、后端、测试',
  '我要一个严格的需求评审员，专门挑阻塞问题',
  '做一个数据团队：数据分析、数仓、报表',
];

function stripAgentBlock(text: string): string {
  return text
    .replace(/```(?:agent|json:agent)[^\n]*\r?\n[\s\S]*?```/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export default function AgentCoach({ onClose, onUse, seed }: Props) {
  const [messages, setMessages] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [drafts, setDrafts] = useState<AgentCoachDraft[]>([]);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [messages, busy]);

  const seeded = useRef(false);
  useEffect(() => {
    if (seeded.current || !seed) return;
    seeded.current = true;
    void send(seed);
  }, [seed]);

  async function runCoach(next: Turn[]) {
    setBusy(true);
    setError('');
    try {
      const r = await coachAgent(next);
      setMessages([...next, { role: 'assistant', content: r.reply }]);
      if (r.drafts.length) setDrafts(r.drafts);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function send(text?: string) {
    const content = (text ?? input).trim();
    if (!content || busy) return;
    if (!text) setInput('');
    const next: Turn[] = [...messages, { role: 'user', content }];
    setMessages(next);
    await runCoach(next);
  }

  return (
    <AntdThemeProvider>
      <Modal
        open
        centered
        width={780}
        className="coach-modal-ant agent-coach-modal-ant"
        footer={null}
        onCancel={onClose}
        title={
          <div className="sheet-head modal-sheet-head">
            <Typography.Title level={4} className="sheet-title">对话式创建智能体</Typography.Title>
            <Typography.Paragraph type="secondary" className="sheet-desc">说出你想要什么样的同事，教练会追问细节，帮你写好人设、擅长和 system prompt。</Typography.Paragraph>
          </div>
        }
      >
        <div className="coach-body" ref={bodyRef}>
          {messages.length === 0 && (
            <div className="coach-empty">
              <Typography.Title level={5} className="coach-hero">你想要一个什么样的 AI 同事？</Typography.Title>
              <Typography.Paragraph type="secondary" className="coach-empty-desc">
                比如：负责什么、给谁用、说话应该直接还是温和、哪些事不该插手。
                聊清楚之后会生成一份草稿，你确认后再填入表单。
              </Typography.Paragraph>
              <div className="coach-starters">
                {STARTERS.map((s) => (
                  <Button key={s} className="sugg" onClick={() => void send(s)}>{s}</Button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m, i) => {
            if (m.role === 'user') {
              return (
                <div key={i} className="coach-msg user">
                  <div className="coach-bubble">{m.content}</div>
                </div>
              );
            }
            const text = stripAgentBlock(m.content);
            return (
              <div key={i} className="coach-msg assistant">
                <div className="coach-avatar">S</div>
                <div className="coach-bubble">
                  {text ? <Markdown text={text} /> : '草案已经生成，见下方。'}
                  {drafts.length > 0 && i === messages.length - 1 && (
                    <div className="coach-draft-tag">
                      <Tag color="success">✓ 已生成 {drafts.length} 个智能体草案</Tag>
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {busy && (
            <div className="coach-msg assistant">
              <div className="coach-avatar">S</div>
              <div className="coach-bubble coach-thinking">
                <Spin size="small" />
                <Typography.Text type="secondary">正在整理…</Typography.Text>
              </div>
            </div>
          )}

          {error && (
            <Alert
              type="error"
              showIcon
              message={error}
              action={<Button size="small" className="btn" onClick={() => void send('继续')}>重试</Button>}
              className="coach-error-ant"
            />
          )}
        </div>

        {drafts.length > 0 && (
          <div className="coach-draft">
            <div className="coach-draft-head">
              <b>智能体草案（{drafts.length} 个）</b>
              <span>确认后会{ drafts.length > 1 ? '批量创建，之后还能逐个改模型、知识库和权限' : '填入表单，还能继续改模型、知识库和权限' }</span>
            </div>
            {drafts.map((draft, di) => (
              <div key={di} className="coach-draft-card">
                <div className="coach-draft-card-head">
                  <span className="av" style={{ background: `${draft.color}22`, border: `2px solid ${draft.color}`, color: draft.color }}>{draft.name.slice(0, 1)}</span>
                  <div>
                    <b>{draft.name}</b>
                    <span>{draft.role}{draft.group ? ` · ${draft.group}` : ''}</span>
                  </div>
                </div>
                <div className="agent-draft-tags">
                  {(draft.tags ?? []).map((t) => <Tag key={t} color="blue" className="tag-tag">{t}</Tag>)}
                  {draft.skills.map((s) => <Tag key={s} color="green" className="skill-tag">{s}</Tag>)}
                </div>
                <div className="agent-draft-prompt">
                  <p>{draft.description || draft.systemPrompt}</p>
                </div>
              </div>
            ))}
            <div className="coach-actions">
              <Button type="primary" className="btn primary" onClick={() => onUse(drafts)}>{drafts.length > 1 ? `创建这 ${drafts.length} 个智能体` : '用这个设定'}</Button>
            </div>
          </div>
        )}

        <div className="coach-composer">
          <Input.TextArea
            className="coach-input"
            value={input}
            disabled={busy}
            placeholder={messages.length ? '继续补充，或者说“可以，生成草案”' : '例如：帮我配一支电商团队（产品、前端、后端、测试），或一个严格的架构师'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send();
              }
            }}
            rows={2}
          />
          <Button type="primary" className="btn primary coach-send" disabled={busy || !input.trim()} onClick={() => void send()}>
            {busy ? '…' : '发送'}
          </Button>
        </div>

        <div className="coach-foot">
          <Typography.Text type="secondary" className="coach-foot-hint">教练只负责生成设定，不会自动创建；你确认后还能逐个在表单里调整。</Typography.Text>
          <div>
            {messages.length > 0 && drafts.length === 0 && (
              <Button className="btn" disabled={busy} onClick={() => void send('信息够了，请现在输出完整的智能体草案。')}>
                生成草案
              </Button>
            )}
            <Button className="btn" onClick={onClose}>关闭</Button>
          </div>
        </div>
      </Modal>
    </AntdThemeProvider>
  );
}
