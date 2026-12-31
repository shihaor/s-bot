import { useCallback, useEffect, useRef, useState } from 'react';
import type { Agent } from '@sbot/shared';
import { Alert, Button, Empty, Input, Modal, Select, Spin, Tag, Typography } from 'antd';
import AntdThemeProvider from './AntdThemeProvider';
import './agentAntd.css';
import {
  applyOptimizationProposal,
  fetchAgentDiagnosis,
  fetchAgentOptimizations,
  fetchOptimizationTask,
  ignoreOptimizationProposal,
  startAgentOptimization,
  submitAgentFeedback,
  type AgentDiagnosisReport,
  type OptimizationProposalInfo,
  type OptimizationTaskInfo,
} from './api';

const SEVERITY_LABEL: Record<string, string> = { high: '高', mid: '中', low: '低' };
const STATUS_LABEL: Record<string, string> = { pending: '待处理', applied: '已发布', ignored: '已忽略', running: '生成中', done: '已完成', error: '失败' };

function pct(v: number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  return `${Math.round(v * 100)}%`;
}

function fmtTime(t: number): string {
  return new Date(t).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function AgentDiagnosisDialog({
  agent,
  onClose,
  onToast,
  onChanged,
}: {
  agent: Agent;
  onClose: () => void;
  onToast: (msg: string) => void;
  onChanged?: () => void;
}) {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<AgentDiagnosisReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tasks, setTasks] = useState<OptimizationTaskInfo[]>([]);
  const [proposals, setProposals] = useState<OptimizationProposalInfo[]>([]);
  const [runningTaskId, setRunningTaskId] = useState<string | null>(null);
  const [optimizing, setOptimizing] = useState(false);
  const [busyProposal, setBusyProposal] = useState<string | null>(null);
  const [goal, setGoal] = useState('');
  const [fbNote, setFbNote] = useState('');
  const [fbBusy, setFbBusy] = useState(false);
  const aliveRef = useRef(true);
  const toastRef = useRef(onToast);
  toastRef.current = onToast;
  useEffect(() => () => { aliveRef.current = false; }, []);

  const load = useCallback(async (showError = true) => {
    setLoading(true);
    if (showError) setError('');
    try {
      const r = await fetchAgentDiagnosis(agent.id, days);
      if (!aliveRef.current) return;
      setReport(r);
    } catch (e) {
      if (showError) setError(String((e as Error).message ?? e));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [agent.id, days]);

  const loadOptimizations = useCallback(async () => {
    try {
      const r = await fetchAgentOptimizations(agent.id);
      if (!aliveRef.current) return;
      setTasks(r.tasks);
      setProposals(r.proposals);
      const running = r.tasks.find((t) => t.status === 'running');
      if (running) setRunningTaskId(running.id);
    } catch { /* ignore */ }
  }, [agent.id]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { void loadOptimizations(); }, [loadOptimizations]);

  // 轮询正在执行的优化任务
  useEffect(() => {
    if (!runningTaskId) return;
    let stopped = false;
    const tick = async () => {
      try {
        const r = await fetchOptimizationTask(runningTaskId);
        if (stopped || !aliveRef.current) return;
        if (r.task.status === 'done') {
          setRunningTaskId(null);
          setOptimizing(false);
          toastRef.current('AI 优化方案已生成，请在下方查看并决定是否发布');
          await loadOptimizations();
        } else if (r.task.status === 'error') {
          setRunningTaskId(null);
          setOptimizing(false);
          setError(r.task.error || 'AI 优化失败');
          await loadOptimizations();
        } else {
          window.setTimeout(tick, 2000);
        }
      } catch {
        if (!stopped) window.setTimeout(tick, 3000);
      }
    };
    const timer = window.setTimeout(tick, 1200);
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [runningTaskId, loadOptimizations]);

  async function startOptimization() {
    setOptimizing(true);
    setError('');
    try {
      const t = await startAgentOptimization(agent.id, { days, goal: goal.trim() });
      setRunningTaskId(t.id);
      onToast('已开始分析诊断数据并生成优化方案…');
      void loadOptimizations();
    } catch (e) {
      setOptimizing(false);
      setError(String((e as Error).message ?? e));
    }
  }

  async function applyProposal(p: OptimizationProposalInfo) {
    if (!window.confirm(`确认发布候选版本 v${p.candidateVersion ?? ''}？\n发布后会立即替换当前生产配置，可在版本历史里回滚。`)) return;
    setBusyProposal(p.id);
    setError('');
    try {
      await applyOptimizationProposal(p.id, `应用 AI 优化方案：${p.summary}`);
      onToast(`已发布候选版本 v${p.candidateVersion ?? ''}`);
      await Promise.all([loadOptimizations(), load(false)]);
      onChanged?.();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusyProposal(null);
    }
  }

  async function ignoreProposal(p: OptimizationProposalInfo) {
    setBusyProposal(p.id);
    setError('');
    try {
      await ignoreOptimizationProposal(p.id);
      onToast('已忽略该优化方案');
      await loadOptimizations();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusyProposal(null);
    }
  }

  async function manualFeedback(rating: 'adopt' | 'reject' | 'rework') {
    setFbBusy(true);
    try {
      await submitAgentFeedback(agent.id, { rating, note: fbNote.trim(), source: 'user' });
      setFbNote('');
      onToast(rating === 'adopt' ? '已记录采纳反馈' : rating === 'reject' ? '已记录未采纳反馈' : '已记录返工反馈');
      await load(false);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setFbBusy(false);
    }
  }

  const t = report?.totals;

  return (
    <AntdThemeProvider>
      <Modal
        open
        centered
        width={980}
        className="diagnosis-modal-ant"
        onCancel={onClose}
        title={
          <div className="sheet-head modal-sheet-head">
            <Typography.Title level={4} className="sheet-title">效能诊断 · {agent.name}</Typography.Title>
            <Typography.Paragraph type="secondary" className="sheet-desc">基于真实任务、工作流评审/验收结论、消息工具轨迹、Token 用量与人工反馈聚合，不依赖模型自评。</Typography.Paragraph>
          </div>
        }
        footer={(
          <div className="sheet-foot">
            <Typography.Text type="secondary" className="manifest-foot-hint">AI 方案只会生成候选草稿版本，必须人工确认后才会发布；发布后可在版本历史里回滚。</Typography.Text>
            <Button className="btn" onClick={onClose}>关闭</Button>
          </div>
        )}
      >
        <div className="sheet-body diagnosis-body">
          <div className="diag-toolbar">
            <label className="diag-days">
              统计窗口
              <Select
                className="input"
                style={{ width: 120 }}
                value={days}
                options={[
                  { value: 7, label: '近 7 天' },
                  { value: 30, label: '近 30 天' },
                  { value: 90, label: '近 90 天' },
                  { value: 180, label: '近 180 天' },
                ]}
                onChange={(value) => setDays(Number(value) || 30)}
              />
            </label>
            <Button className="btn" loading={loading} onClick={() => void load()} disabled={loading}>{loading ? '分析中…' : '重新诊断'}</Button>
            <span className="spacer" />
            <Input
              className="input diag-goal"
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="可选：本次优化目标（如 提高评审一次通过率）"
              disabled={optimizing}
            />
            <Button type="primary" className="btn primary" loading={optimizing} onClick={() => void startOptimization()} disabled={optimizing || loading || !t}>
              {optimizing ? 'AI 生成方案中…' : '生成 AI 优化方案'}
            </Button>
          </div>

          {error && <Alert type="error" showIcon message={error} className="agent-alert-ant" />}

          {t && (
            <div className="diag-metrics">
              <div className="diag-metric"><span>回复消息</span><b>{t.messages}</b><em>失败/中断 {t.errorMessages}</em></div>
              <div className="diag-metric"><span>任务完成率</span><b>{pct(t.taskCompletionRate)}</b><em>完成 {t.tasksDone}/{t.tasksTotal} · 取消 {t.tasksCanceled} · 逾期 {t.tasksOverdue}</em></div>
              <div className="diag-metric"><span>评审打回率</span><b>{pct(t.verdictChangeRate)}</b><em>打回 {t.verdictChanges} / 通过 {t.verdictPass}</em></div>
              <div className="diag-metric"><span>人工采纳率</span><b>{pct(t.adoptionRate)}</b><em>采纳 {t.feedbackAdopt} · 未采纳 {t.feedbackReject} · 返工 {t.feedbackRework}</em></div>
              <div className="diag-metric"><span>工具失败率</span><b>{pct(t.toolErrorRate)}</b><em>失败 {t.toolErrors}/{t.toolCalls}</em></div>
              <div className="diag-metric"><span>Token / 成本</span><b>{(t.tokensIn + t.tokensOut).toLocaleString()}</b><em>${t.cost.toFixed(4)} · 直连记录</em></div>
            </div>
          )}

          {report && (
            <>
              <Typography.Text strong className="diag-section-title">
                诊断问题（{report.issues.length}）
                {report.currentVersion && (
                  <Typography.Text type="secondary" className="diag-section-meta">
                    当前生产版本 v{report.currentVersion.version} · 指纹 {report.currentVersion.configHash.slice(0, 8) || '—'}
                  </Typography.Text>
                )}
              </Typography.Text>
              <div className="diag-issues">
                {report.issues.map((it) => (
                  <div key={it.key} className={`diag-issue ${it.severity}`}>
                    <div className="diag-issue-head">
                      <Tag className={`diag-sev ${it.severity}`}>{SEVERITY_LABEL[it.severity] ?? it.severity}</Tag>
                      <Typography.Text strong className="diag-issue-title">{it.title}</Typography.Text>
                      <Tag className="diag-dim">{it.dimension}</Tag>
                      <Typography.Text type="secondary" className="diag-count">{it.count}/{it.total}</Typography.Text>
                    </div>
                    <p className="diag-issue-detail">{it.detail}</p>
                    {it.evidence.length > 0 && (
                      <div className="diag-evidence">
                        <span>观察到的证据</span>
                        <ul>{it.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
                      </div>
                    )}
                    {it.suggestions.length > 0 && (
                      <div className="diag-suggest">
                        <span>可能原因 / 建议措施</span>
                        <ul>{it.suggestions.map((s, i) => <li key={i}>{s}</li>)}</ul>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <Typography.Text strong className="diag-section-title">人工反馈</Typography.Text>
              <div className="diag-feedback-form">
                <Input
                  className="input"
                  value={fbNote}
                  onChange={(e) => setFbNote(e.target.value)}
                  placeholder="可选备注：比如某次回复哪里不对、哪类任务需要改进"
                  disabled={fbBusy}
                />
                <Button className="btn" disabled={fbBusy} onClick={() => void manualFeedback('adopt')}>记录采纳</Button>
                <Button className="btn" disabled={fbBusy} onClick={() => void manualFeedback('reject')}>记录未采纳</Button>
                <Button className="btn" disabled={fbBusy} onClick={() => void manualFeedback('rework')}>记录返工</Button>
              </div>
              {report.recentFeedback.length > 0 && (
                <div className="diag-feedback-list">
                  {report.recentFeedback.slice(0, 8).map((f) => (
                    <div key={f.id} className="diag-feedback-row">
                      <Tag className={`diag-fb ${f.rating}`}>{f.rating === 'adopt' ? '采纳' : f.rating === 'reject' ? '未采纳' : '返工'}</Tag>
                      <Typography.Text type="secondary" className="diag-feedback-note">{f.note || '（无备注）'}</Typography.Text>
                      <Typography.Text type="secondary" className="src">{f.source}</Typography.Text>
                      <Typography.Text type="secondary" className="time">{fmtTime(f.createdAt)}</Typography.Text>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          <Typography.Text strong className="diag-section-title">
            AI 优化方案
            {tasks.length > 0 && (
              <Typography.Text type="secondary" className="diag-section-meta">
                最近任务：{STATUS_LABEL[tasks[0]!.status] ?? tasks[0]!.status}{tasks[0]!.error ? ` · ${tasks[0]!.error}` : ''}
              </Typography.Text>
            )}
          </Typography.Text>
          {proposals.length === 0 && !optimizing && (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="还没有优化方案。点右上角「生成 AI 优化方案」，会基于上面的诊断证据生成候选版本（不会直接修改生产配置）。"
              className="diag-empty-ant"
            />
          )}
          {optimizing && (
            <div className="diag-empty diag-empty-loading">
              <Spin size="small" />
              <Typography.Text type="secondary">正在结合诊断证据生成候选优化方案，通常需要十几秒…</Typography.Text>
            </div>
          )}
          <div className="diag-proposals">
            {proposals.map((p) => (
              <div key={p.id} className={`diag-proposal ${p.status}`}>
                <div className="diag-proposal-head">
                  <Typography.Text strong className="diag-proposal-title">{p.summary || 'AI 优化方案'}</Typography.Text>
                  <Tag className={`diag-prop-status ${p.status}`}>{STATUS_LABEL[p.status] ?? p.status}</Tag>
                  {p.candidateVersion && <Tag color="blue" className="diag-candidate">候选版本 v{p.candidateVersion}</Tag>}
                  <Typography.Text type="secondary" className="diag-proposal-time">{fmtTime(p.createdAt)}</Typography.Text>
                </div>
                {p.diagnosis?.problem && (
                  <div className="diag-proposal-block">
                    <Typography.Text type="secondary" className="diag-block-label">问题诊断</Typography.Text>
                    <p>{p.diagnosis.problem}</p>
                    {Array.isArray(p.diagnosis.rootCauses) && p.diagnosis.rootCauses.length > 0 && (
                      <ul className="diag-roots">
                        {p.diagnosis.rootCauses.slice(0, 5).map((r, i) => <li key={i}>{r}</li>)}
                      </ul>
                    )}
                  </div>
                )}
                {p.changes.length > 0 && (
                  <div className="diag-proposal-block">
                    <Typography.Text type="secondary" className="diag-block-label">修改项（{p.changes.length}）</Typography.Text>
                    <div className="diag-changes">
                      {p.changes.map((c, i) => (
                        <div key={i} className="diag-change">
                          <div className="diag-change-head">
                            <code>{c.operation ?? 'modify'}</code>
                            <b>{c.component ?? 'config'} · {c.target ?? ''}</b>
                          </div>
                          {(c.before || c.after) && (
                            <div className="diag-change-diff">
                              {c.before && <div className="del">- {c.before}</div>}
                              {c.after && <div className="add">+ {c.after}</div>}
                            </div>
                          )}
                          {c.reason && <p className="diag-change-reason">{c.reason}</p>}
                          {c.evidenceRef && <p className="diag-change-ev">依据：{c.evidenceRef}</p>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {p.reasoning && (
                  <div className="diag-proposal-block">
                    <Typography.Text type="secondary" className="diag-block-label">修改理由</Typography.Text>
                    <p>{p.reasoning}</p>
                  </div>
                )}
                {Array.isArray(p.riskAssessment?.risks) && p.riskAssessment.risks.length > 0 && (
                  <div className="diag-proposal-block">
                    <Typography.Text type="secondary" className="diag-block-label">潜在风险</Typography.Text>
                    <ul>{p.riskAssessment.risks.map((r, i) => <li key={i}>{r}</li>)}</ul>
                  </div>
                )}
                {p.testCases.length > 0 && (
                  <div className="diag-proposal-block">
                    <Typography.Text type="secondary" className="diag-block-label">建议验证用例</Typography.Text>
                    <ul>{p.testCases.map((x, i) => <li key={i}>{x}</li>)}</ul>
                  </div>
                )}
                {p.candidateYaml && (
                  <details className="diag-yaml">
                    <summary>查看完整候选定义 YAML</summary>
                    <pre>{p.candidateYaml}</pre>
                  </details>
                )}
                <div className="diag-proposal-actions">
                  {p.status === 'pending' && p.candidateVersionId ? (
                    <>
                      <Button type="primary" className="btn primary" disabled={busyProposal === p.id} onClick={() => void applyProposal(p)}>
                        {busyProposal === p.id ? '发布中…' : '采纳并发布'}
                      </Button>
                      <Button className="btn" disabled={busyProposal === p.id} onClick={() => void ignoreProposal(p)}>忽略</Button>
                    </>
                  ) : (
                    <span className="sub">
                      {p.status === 'applied' ? '已发布到生产配置，可在「定义 / 版本」中查看或回滚。' : p.status === 'ignored' ? '已忽略，候选版本已拒绝。' : ''}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </Modal>
    </AntdThemeProvider>
  );
}
