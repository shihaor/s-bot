import { useMemo, useState } from 'react';
import type { Agent, Task } from '@sbot/shared';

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

const PRIORITY: Record<Task['priority'], string> = { high: '高', mid: '中', low: '低' };

function fmtTime(ts?: number | null): string {
  if (!ts) return '-';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export default function ChatTasksDialog({ tasks, agents, onClose, onToggle, onEdit }: Props) {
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
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet task-sheet">
        <div className="sheet-head task-sheet-head">
          <div>
            <h3>{selected ? '任务详情' : '任务列表'}</h3>
            <p>{selected ? selected.title : `共 ${tasks.length} 个任务${doing ? `，${doing} 个进行中` : ''}`}</p>
          </div>
          <div className="task-head-actions">
            {selected && <button className="btn" onClick={() => setSelectedId(null)}>返回列表</button>}
            <button className="icon-btn" onClick={onClose} title="关闭">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </div>

        {selected ? (
          <div className="sheet-body task-detail">
            <div className="task-detail-title">
              <span className={`tstatus ${STATUS[selected.status].cls}`}>{STATUS[selected.status].label}</span>
              <h4>{selected.title}</h4>
            </div>
            <dl className="task-meta">
              <dt>优先级</dt><dd>{PRIORITY[selected.priority]}</dd>
              <dt>负责人</dt><dd>{assigneeName(selected)}</dd>
              <dt>创建人</dt><dd>{selected.creatorName || '-'}</dd>
              <dt>创建时间</dt><dd>{fmtTime(selected.createdAt)}</dd>
              <dt>截止时间</dt><dd>{selected.dueDate ? fmtTime(selected.dueDate) : '-'}</dd>
              <dt>完成时间</dt><dd>{selected.completedAt ? fmtTime(selected.completedAt) : '-'}</dd>
              <dt>任务 ID</dt><dd className="mono">{selected.id}</dd>
            </dl>
            <div className="task-desc">
              <h5>描述</h5>
              <p>{selected.description?.trim() || '（没有填写描述）'}</p>
            </div>
            <div className="task-detail-actions">
              <button className="btn primary" onClick={() => onToggle(selected)}>
                {selected.status === 'done' ? '重新打开任务' : '标记完成'}
              </button>
              <button className="btn" onClick={() => onEdit(selected)}>编辑任务</button>
            </div>
          </div>
        ) : (
          <div className="sheet-body task-list">
            {list.length === 0 && <div className="kb-empty">这个会话还没有任务</div>}
            {list.map((t) => (
              <button key={t.id} className={`task-item ${t.status === 'done' ? 'done' : ''}`} onClick={() => setSelectedId(t.id)}>
                <span className={`tdot ${STATUS[t.status].cls}`} />
                <span className="task-item-main">
                  <span className="task-item-title">{t.title}</span>
                  <span className="task-item-sub">
                    {STATUS[t.status].label} · {assigneeName(t)} · {fmtTime(t.createdAt)}
                  </span>
                </span>
                <span className="task-item-pri">{PRIORITY[t.priority]}优先级</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
