import { useEffect, useMemo, useState } from 'react';
import type { Agent } from '@sbot/shared';
import { Alert, Button, Drawer, Empty, Spin, Tag, Typography } from 'antd';
import {
  fetchAgentUsage,
  fetchEfficiencyAgent,
  type AgentUsageRecentItem,
  type AgentUsageReport,
  type EfficiencyAgentDetail,
} from './api';
import { EfficiencyShareCard } from './EfficiencyShareCard';
import AgentAvatar from './AgentAvatar';
import AntdThemeProvider from './AntdThemeProvider';
import './agentAntd.css';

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

  const maxTrend = useMemo(() => {
    const list = usage?.trend ?? [];
    return Math.max(1, ...list.map((p) => p.questions + p.replies + p.tasks));
  }, [usage]);

  const completedPct = usage?.tasks.completionRate != null ? `${Math.round(usage.tasks.completionRate * 100)}%` : '—';
  const firstDay = usage?.trend[0]?.label ?? '';
  const lastDay = usage?.trend[usage.trend.length - 1]?.label ?? '';

  return (
    <AntdThemeProvider>
      <Drawer
        open
        onClose={onClose}
        placement="right"
        size="min(680px, 96vw)"
        closable={false}
        title={null}
        rootClassName="agent-usage-drawer-ant"
        styles={{
          root: { top: 'var(--titlebar-h)' },
          body: { padding: 0, display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' },
        }}
      >
        <div className="agent-usage-drawer-inner" aria-label={`${agent.name} 的使用情况`}>
          <div className="agent-drawer-head">
            <AgentAvatar agent={agent} size={46} style={{ fontSize: 17 }} />
            <div className="agent-drawer-head-main">
              <Typography.Title level={4} className="agent-drawer-title">
                {agent.name} <Tag className="eff-tag">v{agent.version ?? '1.0.0'}</Tag>
              </Typography.Title>
              <Typography.Paragraph type="secondary" className="agent-drawer-desc">
                {agent.role}{agent.description ? ` · ${agent.description}` : ''}
              </Typography.Paragraph>
            </div>
            <Button type="text" className="eff-drawer-close" onClick={onClose} title="关闭" aria-label="关闭">×</Button>
          </div>

          <div className="agent-drawer-body">
            <div className="agent-drawer-actions">
              <Button type="primary" className="eff-primary" onClick={() => onOpenChat(agent.id)}>发起会话</Button>
              <Button className="eff-ghost" onClick={() => onEdit(agent)}>编辑</Button>
              <Button className="eff-ghost" onClick={() => onVersions(agent)}>结构化定义 / 版本</Button>
              <Button className="eff-ghost" onClick={() => onDiagnose(agent)}>效能诊断</Button>
            </div>

            <div className="usage-toolbar">
              <div className="usage-toolbar-title">
                <Typography.Title level={5} className="usage-toolbar-heading">使用情况</Typography.Title>
                <Tag color="warning" className="usage-local-tag" title="仅统计当前终端上的对话、群聊和任务记录，不包含其他同事电脑上的使用">基于本机记录</Tag>
                {loading && (
                  <span className="usage-loading">
                    <Spin size="small" />
                    <Typography.Text type="secondary">读取中…</Typography.Text>
                  </span>
                )}
              </div>
              <div className="eff-seg">
                {([7, 30, 90] as const).map((d) => (
                  <Button key={d} type="text" size="small" className={days === d ? 'on' : ''} onClick={() => setDays(d)}>近 {d} 天</Button>
                ))}
              </div>
            </div>

            {error && <Alert type="error" showIcon message={`读取使用情况失败：${error}`} className="usage-error-ant" />}

            {!usage && loading && (
              <div className="agent-drawer-loading">
                <Spin />
                <Typography.Text type="secondary">正在读取智能体使用情况…</Typography.Text>
              </div>
            )}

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
                    <Typography.Title level={5} className="usage-sec-title">
                      使用趋势 <Typography.Text type="secondary" className="sub">用户提问 + 智能体回复 + 指派任务</Typography.Text>
                    </Typography.Title>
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
                    <Typography.Title level={5} className="usage-sec-title">
                      最近使用 <Typography.Text type="secondary" className="sub">所选周期内最多展示 8 条</Typography.Text>
                    </Typography.Title>
                  </div>
                  {usage.recent.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description="所选周期内暂无使用记录"
                      className="usage-empty-ant"
                    />
                  ) : (
                    <div className="usage-recent">
                      {usage.recent.map((item: AgentUsageRecentItem) => (
                        <div className="usage-recent-row" key={item.id}>
                          <span className="usage-recent-ico">{item.kind === 'task' ? '📋' : '💬'}</span>
                          <div className="usage-recent-main">
                            <div className="usage-recent-title">
                              <b>{item.title}</b>
                              {item.kind === 'conversation' ? (
                                <Tag className={`usage-chip${item.conversationType === 'group' ? ' group' : ''}`}>
                                  {item.conversationType === 'group' ? '群聊' : '私聊'}
                                </Tag>
                              ) : (
                                <Tag className="usage-chip task">任务 · {taskStatusLabel(item.status)}</Tag>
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
                      <Typography.Title level={5} className="usage-sec-title">
                        效能评分 <Typography.Text type="secondary" className="sub">近 30 天 · 来自效能中心</Typography.Text>
                      </Typography.Title>
                    </div>
                    <EfficiencyShareCard agent={efficiency} />
                  </div>
                )}

                <Typography.Paragraph type="secondary" className="usage-note">
                  统计说明：基于本机记录。使用人数为所选周期内包含该智能体的会话中实际发过言的真人（含当前账号）；处理问题为这些会话中的用户提问 / 任务请求数；完成任务为指派给该智能体的任务。
                </Typography.Paragraph>
              </>
            )}
          </div>
        </div>
      </Drawer>
    </AntdThemeProvider>
  );
}
