import { useMemo, useState } from 'react';
import { Button, Empty, List, Modal, Tag, Typography } from 'antd';
import type { Agent, Task } from '@sbot/shared';
import AntdThemeProvider from './AntdThemeProvider';
import './dialog-antd.css';

interface Props {
  tasks: Task[];
  agents: Agent[];
  onClose: () => void;
  onToggle: (task: Task) => void;
  onEdit: (task: Task) => void;
}

const STATUS: Record<Task['status'], { label: string; cls: string }> = {
  todo: { label: '待处理', cls: 'todo' },
  doing: { label: '进行中', cls: 'doing' },
  awaiting: { label: '待确认', cls: 'awaiting' },
  done: { label: '已完成', cls: 'done' },
  canceled: { label: '已取消', cls: 'canceled' },
};

const STATUS_TAG_COLOR: Record<Task['status'], string> = {
  todo: 'processing',
  doing: 'purple',
  awaiting: 'warning',
  done: 'success',
  canceled: 'default',
};

const PRIORITY: Record<Task['priority'], string> = { high: '高', mid: '中', low: '低' };

function fmtTime(ts?: number | null): string {
  if (!ts) return '-';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function ChatTasksDialog(props: Props) {
  return (
    <AntdThemeProvider>
      <ChatTasksDialogContent {...props} />
    </AntdThemeProvider>
  );
}

function ChatTasksDialogContent({ tasks, agents, onClose, onToggle, onEdit }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const list = useMemo(() => {
    const rank = (s: Task['status']) => (s === 'done' ? 1 : 0);
    return [...tasks].sort((a, b) => rank(a.status) - rank(b.status) || b.createdAt - a.createdAt);
  }, [tasks]);

  const selected = selectedId ? list.find((t) => t.id === selectedId) ?? null : null;
  const doing = tasks.filter((t) => t.status !== 'done' && t.status !== 'canceled').length;

  const assigneeName = (t: Task) => {
    if (!t.assigneeId) return '未指派';
    return agents.find((a) => a.id === t.assigneeId)?.name ?? '智能体';
  };

  return (
    <Modal
      open
      centered
      width={620}
      onCancel={onClose}
      footer={null}
      title={(
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, paddingRight: 24 }}>
          <div style={{ minWidth: 0 }}>
            <Typography.Title level={5} className="sbot-dialog-title">
              {selected ? '任务详情' : '任务列表'}
            </Typography.Title>
            <Typography.Text type="secondary" className="sbot-dialog-desc">
              {selected ? selected.title : `共 ${tasks.length} 个任务${doing ? `，${doing} 个进行中` : ''}`}
            </Typography.Text>
          </div>
          {selected && <Button size="small" onClick={() => setSelectedId(null)}>返回列表</Button>}
        </div>
      )}
    >
      {selected ? (
        <div className="task-detail" style={{ padding: 0 }}>
          <div className="task-detail-title">
            <Tag color={STATUS_TAG_COLOR[selected.status]} style={{ marginInlineEnd: 0 }}>
              {STATUS[selected.status].label}
            </Tag>
            <Typography.Title level={5} style={{ margin: 0, fontSize: 14 }}>
              {selected.title}
            </Typography.Title>
          </div>
          <dl className="task-meta">
            <dt>优先级</dt>
            <dd><Typography.Text style={{ fontSize: 12 }}>{PRIORITY[selected.priority]}</Typography.Text></dd>
            <dt>负责人</dt>
            <dd><Typography.Text style={{ fontSize: 12 }}>{assigneeName(selected)}</Typography.Text></dd>
            <dt>创建人</dt>
            <dd><Typography.Text style={{ fontSize: 12 }}>{selected.creatorName || '-'}</Typography.Text></dd>
            <dt>创建时间</dt>
            <dd><Typography.Text style={{ fontSize: 12 }}>{fmtTime(selected.createdAt)}</Typography.Text></dd>
            <dt>截止时间</dt>
            <dd><Typography.Text style={{ fontSize: 12 }}>{selected.dueDate ? fmtTime(selected.dueDate) : '-'}</Typography.Text></dd>
            <dt>完成时间</dt>
            <dd><Typography.Text style={{ fontSize: 12 }}>{selected.completedAt ? fmtTime(selected.completedAt) : '-'}</Typography.Text></dd>
            <dt>任务 ID</dt>
            <dd><Typography.Text className="mono" style={{ fontSize: 11 }}>{selected.id}</Typography.Text></dd>
          </dl>
          <div className="task-desc">
            <Typography.Text strong style={{ display: 'block', fontSize: 12, marginBottom: 6 }}>描述</Typography.Text>
            <Typography.Paragraph style={{ fontSize: 12, color: 'var(--text-dim)', whiteSpace: 'pre-wrap', lineHeight: 1.7, margin: 0 }}>
              {selected.description?.trim() || '（没有填写描述）'}
            </Typography.Paragraph>
          </div>
          <div className="task-detail-actions">
            <Button type="primary" onClick={() => onToggle(selected)}>
              {selected.status === 'done' ? '重新打开任务' : '标记完成'}
            </Button>
            <Button onClick={() => onEdit(selected)}>编辑任务</Button>
          </div>
        </div>
      ) : (
        <div className="task-list" style={{ padding: 0 }}>
          {list.length === 0 ? (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这个会话还没有任务" />
          ) : (
            <List
              className="sbot-dialog-list"
              split={false}
              dataSource={list}
              renderItem={(t) => (
                <List.Item key={t.id} style={{ marginBottom: 4 }}>
                  <Button
                    type="text"
                    className={`task-item ${t.status === 'done' ? 'done' : ''}`}
                    style={{
                      height: 'auto',
                      padding: '9px 10px',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      justifyContent: 'flex-start',
                      textAlign: 'left',
                    }}
                    onClick={() => setSelectedId(t.id)}
                  >
                    <span className={`tdot ${STATUS[t.status].cls}`} />
                    <span className="task-item-main">
                      <span className="task-item-title">{t.title}</span>
                      <span className="task-item-sub">
                        {STATUS[t.status].label} · {assigneeName(t)} · {fmtTime(t.createdAt)}
                      </span>
                    </span>
                    <span className="task-item-pri">{PRIORITY[t.priority]}优先级</span>
                  </Button>
                </List.Item>
              )}
            />
          )}
        </div>
      )}
    </Modal>
  );
}
