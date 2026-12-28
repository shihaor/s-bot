import { useEffect, useMemo, useState } from 'react';
import type { Agent } from '@sbot/shared';
import {
  fetchAgentUsage,
  fetchEfficiencyAgent,
  type AgentUsageRecentItem,
  type AgentUsageReport,
  type EfficiencyAgentDetail,
} from './api';
import { EfficiencyShareCard } from './EfficiencyShareCard';

interface Props {
  agent: Agent;
  onClose: () => void;
  onOpenChat: (id: string) => void;
  onEdit: (agent: Agent) => void;
  onVersions: (agent: Agent) => void;
  onDiagnose: (agent: Agent) => void;
}

type Range = 7 | 30 | 90;

function fmtAgo(ts: number): string {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 30 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return new Date(ts).toLocaleDateString('zh-CN');
}

function fmtDateTime(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false }).slice(5, 16);
}

function taskStatusLabel(status?: string): string {
  if (status === 'done') return '已完成';
  if (status === 'doing') return '进行中';
  if (status === 'todo') return '待处理';
  if (status === 'canceled') return '已取消';
  return status || '任务';
}

export function AgentUsageDrawer({ agent, onClose, onOpenChat, onEdit, onVersions, onDiagnose }: Props) {
  const [days, setDays] = useState<Range>(30);
  const [usage, setUsage] = useState<AgentUsageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [efficiency, setEfficiency] = useState<EfficiencyAgentDetail | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError('');
    void fetchAgentUsage(agent.id, days)
      .then((r) => { if (alive) setUsage(r); })
      .catch((e) => { if (alive) { setError(String((e as Error)?.message ?? e)); setUsage(null); } })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [agent.id, days]);

  useEffect(() => {
    let alive = true;
    void fetchEfficiencyAgent(agent.id, '30d')
      .then((d) => { if (alive) setEfficiency(d); })
      .catch(() => { if (alive) setEfficiency(null); });
    return () => { alive = false; };
  }, [agent.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const maxTrend = useMemo(() => {
    const list = usage?.trend ?? [];
    return Math.max(1, ...list.map((p) => p.questions + p.replies + p.tasks));
  }, [usage]);

  const completedPct = usage?.tasks.completionRate != null ? `${Math.round(usage.tasks.completionRate * 100)}%` : '—';
  const firstDay = usage?.trend[0]?.label ?? '';
  const lastDay = usage?.trend[usage.trend.length - 1]?.label ?? '';

  return (
    <>
      <div className="agent-drawer-mask" onClick={onClose} />
      <aside className="agent-drawer" aria-label={`${agent.name} 的使用情况`}>
        <div className="agent-drawer-head">
          <div
            className="av"
            style={{
              width: 46, height: 46, flexBasis: 46, fontSize: 17,
              background: `${agent.color}22`, border: `2px solid ${agent.color}`, color: agent.color,
            }}
          >
            {agent.initial || agent.name.slice(0, 1)}
          </div>
          <div className="agent-drawer-head-main">
            <h3>{agent.name} <span className="eff-tag">v{agent.version ?? '1.0.0'}</span></h3>
            <p>{agent.role}{agent.description ? ` · ${agent.description}` : ''}</p>
          </div>
          <button className="eff-drawer-close" onClick={onClose} title="关闭">×</button>
        </div>

        <div className="agent-drawer-body">
          <div className="agent-drawer-actions">
            <button className="eff-primary" onClick={() => onOpenChat(agent.id)}>发起会话</button>
            <button className="eff-ghost" onClick={() => onEdit(agent)}>编辑</button>
            <button className="eff-ghost" onClick={() => onVersions(agent)}>结构化定义 / 版本</button>
            <button className="eff-ghost" onClick={() => onDiagnose(agent)}>效能诊断</button>
          </div>

          <div className="usage-toolbar">
            <div className="usage-toolbar-title">
              <h4>使用情况</h4>
              <span className="usage-local-tag" title="仅统计当前终端上的对话、群聊和任务记录，不包含其他同事电脑上的使用">基于本机记录</span>
              {loading && <span className="usage-loading">读取中…</span>}
            </div>
            <div className="eff-seg">
              {([7, 30, 90] as const).map((d) => (
                <button key={d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>近 {d} 天</button>
              ))}
            </div>
          </div>

          {error && <div className="usage-error">读取使用情况失败：{error}</div>}

          {!usage && loading && <div className="agent-drawer-loading">正在读取智能体使用情况…</div>}

          {usage && (
            <>
              <div className="usage-kpis">
                <div className="usage-kpi">
                  <span>使用人数</span>
                  <b>{usage.users.total}<small> 人</small></b>
                  <em>
                    {usage.users.total > 0
                      ? `本机 ${usage.users.local} 人${usage.users.colleagues > 0 ? ` · 同事 ${usage.users.colleagues} 人` : ''} · ${usage.conversations} 个会话`
                      : '所选周期暂无使用记录'}
                  </em>
                </div>
                <div className="usage-kpi">
                  <span>处理问题</span>
                  <b>{usage.questions}<small> 次</small></b>
                  <em>回复 {usage.replies} 条{usage.errorReplies > 0 ? ` · 失败/中断 ${usage.errorReplies}` : ''}</em>
                </div>
                <div className="usage-kpi">
                  <span>完成任务</span>
                  <b>{usage.tasks.done}<small> / {usage.tasks.total}</small></b>
                  <em>
                    {usage.tasks.total > 0
                      ? `完成率 ${completedPct}${usage.tasks.overdue > 0 ? ` · 逾期 ${usage.tasks.overdue}` : ''}`
                      : '所选周期暂无指派任务'}
                  </em>
                </div>
                <div className="usage-kpi">
                  <span>最近使用</span>
                  <b className="small">{fmtAgo(usage.lastUsedAt)}</b>
                  <em>{usage.lastUsedAt ? fmtDateTime(usage.lastUsedAt) : '暂无记录'}</em>
                </div>
              </div>

              {usage.users.list.length > 0 && (
                <div className="usage-users">
                  {usage.users.list.map((u) => (
                    <span
                      className={`usage-user${u.isLocal ? ' local' : ''}`}
                      key={u.id}
                      title={`${u.name}${u.role ? ` · ${u.role}` : ''}${u.messages > 0 ? ` · 提问 ${u.messages} 次` : ''}`}
                    >
                      <i style={{ background: `${u.color}22`, borderColor: u.color, color: u.color }}>{u.initial || u.name.slice(0, 1)}</i>
                      <span>{u.name}{u.isLocal ? '（本机）' : ''}</span>
                      {u.messages > 0 && <em>{u.messages} 次</em>}
                    </span>
                  ))}
                </div>
              )}

              <div className="usage-section">
                <div className="usage-sec-head">
                  <h4>使用趋势 <span className="sub">用户提问 + 智能体回复 + 指派任务</span></h4>
                  <span className="usage-range-label">{firstDay} ~ {lastDay}</span>
                </div>
                <div className="usage-chart">
                  {usage.trend.map((p) => {
                    const total = p.questions + p.replies + p.tasks;
                    const height = total > 0 ? Math.max(8, Math.round((total / maxTrend) * 100)) : 2;
                    return (
                      <div
                        className={`usage-bar${total > 0 ? ' active' : ''}`}
                        key={p.date}
                        title={`${p.date}：处理问题 ${p.questions} 次，回复 ${p.replies} 条，任务 ${p.tasks} 个`}
                      >
                        <i style={{ height: `${height}%` }} />
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="usage-section">
                <div className="usage-sec-head">
                  <h4>最近使用 <span className="sub">所选周期内最多展示 8 条</span></h4>
                </div>
                {usage.recent.length === 0 ? (
                  <div className="usage-empty">所选周期内暂无使用记录</div>
                ) : (
                  <div className="usage-recent">
                    {usage.recent.map((item: AgentUsageRecentItem) => (
                      <div className="usage-recent-row" key={item.id}>
                        <span className="usage-recent-ico">{item.kind === 'task' ? '📋' : '💬'}</span>
                        <div className="usage-recent-main">
                          <div className="usage-recent-title">
                            <b>{item.title}</b>
                            {item.kind === 'conversation' ? (
                              <span className={`usage-chip${item.conversationType === 'group' ? ' group' : ''}`}>
                                {item.conversationType === 'group' ? '群聊' : '私聊'}
                              </span>
                            ) : (
                              <span className="usage-chip task">任务 · {taskStatusLabel(item.status)}</span>
                            )}
                          </div>
                          <div className="usage-recent-meta">{item.actorName || '—'} · {fmtDateTime(item.at)}</div>
                          {item.kind === 'conversation' && item.summary && (
                            <div className="usage-recent-summary">{item.summary}</div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {efficiency && (
                <div className="usage-section">
                  <div className="usage-sec-head">
                    <h4>效能评分 <span className="sub">近 30 天 · 来自效能中心</span></h4>
                  </div>
                  <EfficiencyShareCard agent={efficiency} />
                </div>
              )}

              <div className="usage-note">
                统计说明：基于本机记录。使用人数为所选周期内包含该智能体的会话中实际发过言的真人（含当前账号）；处理问题为这些会话中的用户提问 / 任务请求数；完成任务为指派给该智能体的任务。
              </div>
            </>
          )}
        </div>
      </aside>
    </>
  );
}
