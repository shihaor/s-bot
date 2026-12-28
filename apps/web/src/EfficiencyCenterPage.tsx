import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeEfficiencyAgent,
  applyAllEfficiencySuggestions,
  applyEfficiencySuggestion,
  fetchEfficiencyAgent,
  fetchEfficiencyOverview,
  type EfficiencyAgentDetail,
  type EfficiencyAgentSummary,
  type EfficiencyOverview,
} from './api';

const PIE_COLORS: Record<string, string> = {
  代码开发: '#5b8cff',
  代码审查: '#3ddc97',
  测试验证: '#f5a524',
  方案与文档: '#b38cff',
  数据分析: '#46c8e8',
  运维与其他: '#f26d6d',
};

const DIMS: Array<{ key: keyof EfficiencyAgentDetail['scores']; label: string; weight: number; color: string; desc: string }> = [
  { key: 'understanding', label: '需求理解', weight: 20, color: '#5b8cff', desc: '是否准确拆解目标、约束与验收标准' },
  { key: 'coding', label: '代码实现', weight: 25, color: '#3ddc97', desc: '改动正确性、可维护性与规范符合度' },
  { key: 'context', label: '上下文理解', weight: 15, color: '#b38cff', desc: '是否读取足够上下文并避免重复/遗漏' },
  { key: 'exception', label: '异常处理', weight: 15, color: '#f5a524', desc: '边界条件、错误恢复与回滚考虑' },
  { key: 'testing', label: '测试执行', weight: 15, color: '#46c8e8', desc: '是否主动运行测试/校验并覆盖关键路径' },
  { key: 'tools', label: '工具使用', weight: 10, color: '#f26d6d', desc: '工具选择、参数与调用链是否高效准确' },
];

const METRICS: Array<[string, string]> = [
  ['个人智能体数量', '当前账号创建的智能体总数（不含系统预置与已删除）；「团队共享」指已发布到技术组件中心的数量；「活跃」指所选周期内至少处理过 1 个任务的智能体。'],
  ['技能数量', '当前账号可用且已安装的技能数；「已启用」指至少被 1 个智能体绑定的技能；「团队共享」指已共享到技术组件中心的技能。'],
  ['知识库数量', '已绑定或启用的 RAGFlow 知识库数量；「已绑定文档」为成功解析的文档数（RAGFlow 未连接时显示 0）；「关联智能体」为绑定了至少 1 个知识库的智能体数。'],
  ['任务数量', '所选周期内创建或更新过、且关联到个人智能体/个人工作台的任务，按任务 ID 去重统计；完成率 = 已完成 /（总数 − 已取消）；平均时长优先取智能体执行耗时，没有执行记录时用任务完成时间 − 创建时间估算。'],
  ['任务类型分布', '按任务主类型归类为代码开发 / 代码审查 / 测试验证 / 方案与文档 / 数据分析 / 运维与其他；一个任务只计入一个主类型，旧任务按标题与描述自动归类。'],
  ['节省工时（估算）', '节省工时 = 人工基线耗时 − AI 实际耗时。人工基线：代码开发 2.0h / 代码审查 1.0h / 测试验证 1.2h / 方案与文档 0.8h / 数据分析 1.4h / 运维与其他 0.7h；界面统一带 ≈ 前缀，属于估算值。'],
  ['六维评分与综合分', '需求理解 20% + 代码实现 25% + 上下文理解 15% + 异常处理 15% + 测试执行 15% + 工具使用 10%。未分析的智能体先按任务完成率、执行成功率、工具与测试使用情况生成基线分；点击「让 AI 检测执行过程」后由默认模型基于执行记录重新评分（模型不可用时用本地规则保底）。综合分与六维评分会随终端上报同步到技术组件中心，团队分享后所有成员可见。'],
  ['状态（是否需要优化）', '综合分 ≥ 88：优秀；80–87：良好；< 80：需要优化；任一维度低于 60 分直接标记需要优化。采纳优化建议后对应维度分数与综合分实时更新。'],
  ['AI 检测优化', '分析任务处理步骤、工具调用、知识库检索、人工审批与错误记录，给出可执行优化建议；建议带预计提升维度，采纳后立即应用到评分，并把建议写入该智能体的系统提示词（systemPrompt）与结构化定义（manifest.prompt.system）的「效能优化约束」区块，下一次任务执行即生效；同时随终端上报同步到技术组件中心。'],
];

function fmtTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return d.toLocaleString('zh-CN', { hour12: false }).slice(5, 16);
}

function statusClass(key: string): string {
  return key === 'excellent' ? 'excellent' : key === 'good' ? 'good' : 'optimize';
}

type CheckupStatus = 'pending' | 'running' | 'done' | 'error';

interface CheckupItem {
  agent: EfficiencyAgentSummary;
  status: CheckupStatus;
  detail?: EfficiencyAgentDetail;
  error?: string;
}

export default function EfficiencyCenterPage({ onToast }: { onToast: (m: string) => void }) {
  const [range, setRange] = useState<'7d' | '30d' | 'quarter'>('30d');
  const [overview, setOverview] = useState<EfficiencyOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [pieFocus, setPieFocus] = useState<string | null>(null);
  const [pieHover, setPieHover] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerMode, setDrawerMode] = useState<'detail' | 'checkup'>('detail');
  const [detail, setDetail] = useState<EfficiencyAgentDetail | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [applying, setApplying] = useState(false);
  const [checkupItems, setCheckupItems] = useState<CheckupItem[]>([]);
  const [checkupRunning, setCheckupRunning] = useState(false);
  const checkupTokenRef = useRef(0);
  const [metricOpen, setMetricOpen] = useState(false);
  const [shareAgent, setShareAgent] = useState<EfficiencyAgentSummary | null>(null);
  const [metricFocus, setMetricFocus] = useState<string | null>(null);
  const metricRef = useRef<HTMLDivElement | null>(null);

  const loadOverview = useCallback(async (r = range) => {
    try {
      const data = await fetchEfficiencyOverview(r);
      setOverview(data);
    } catch (e) {
      onToast(`读取效能数据失败：${String((e as Error)?.message ?? e)}`);
    } finally {
      setLoading(false);
    }
  }, [onToast, range]);

  useEffect(() => { void loadOverview(range); }, [range, loadOverview]);

  // SSE 或其他端更新后，如果当前在效能中心则刷新（避免错过）
  useEffect(() => {
    const onEff = () => { void loadOverview(range); };
    window.addEventListener('sbot:efficiency-refresh', onEff);
    return () => window.removeEventListener('sbot:efficiency-refresh', onEff);
  }, [loadOverview, range]);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeDrawer(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen]);

  const pieItems = useMemo(() => (overview?.pie ?? []).filter((p) => p.count > 0), [overview]);
  const pieTotal = useMemo(() => pieItems.reduce((s, p) => s + p.count, 0), [pieItems]);

  function cancelCheckup() {
    checkupTokenRef.current += 1;
    setCheckupRunning(false);
  }

  async function openDrawer(id: string) {
    cancelCheckup();
    setDrawerMode('detail');
    setDrawerOpen(true);
    setDrawerLoading(true);
    setDetail(null);
    setScanning(false);
    try {
      const d = await fetchEfficiencyAgent(id, range);
      setDetail(d);
      setDrawerLoading(false);
    } catch (e) {
      onToast(`读取智能体详情失败：${String((e as Error)?.message ?? e)}`);
      setDrawerOpen(false);
      setDrawerLoading(false);
    }
  }

  function closeDrawer() {
    cancelCheckup();
    setDrawerMode('detail');
    setDrawerOpen(false);
    setScanning(false);
    setApplying(false);
  }

  async function runAnalyze(agent: EfficiencyAgentDetail) {
    if (!agent || scanning) return;
    setScanning(true);
    const before = agent.composite;
    try {
      const d = await analyzeEfficiencyAgent(agent.id, range);
      setDetail(d);
      await loadOverview(range);
      const msg = d.suggestions.length
        ? `智能体体检完成，发现 ${d.suggestions.length} 条可优化项（综合分 ${before.toFixed(1)} → ${d.composite.toFixed(1)}）`
        : `智能体体检完成，暂未发现明显优化项（综合分 ${d.composite.toFixed(1)}）`;
      onToast(msg);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setScanning(false);
    }
  }

  async function startAnalyze() {
    if (!detail || scanning) return;
    await runAnalyze(detail);
  }

  /** 批量体检：打开抽屉展示每个智能体的体检情况，顶部显示进度，结果完成后依次从左到右滑入 */
  async function runCheckup(targets: EfficiencyAgentSummary[], token: number) {
    let cursor = 0;
    let finished = 0;
    let failed = 0;
    let suggestions = 0;
    const total = targets.length;
    const worker = async () => {
      while (cursor < total) {
        const idx = cursor;
        cursor += 1;
        if (checkupTokenRef.current !== token) return;
        const target = targets[idx];
        setCheckupItems((prev) => prev.map((it, i) => (i === idx ? { ...it, status: 'running' } : it)));
        try {
          const d = await analyzeEfficiencyAgent(target.id, range);
          if (checkupTokenRef.current !== token) return;
          finished += 1;
          suggestions += d.suggestions.length;
          setCheckupItems((prev) => prev.map((it, i) => (i === idx ? { ...it, status: 'done', detail: d } : it)));
        } catch (e) {
          if (checkupTokenRef.current !== token) return;
          finished += 1;
          failed += 1;
          const err = String((e as Error)?.message ?? e);
          setCheckupItems((prev) => prev.map((it, i) => (i === idx ? { ...it, status: 'error', error: err } : it)));
        }
      }
    };
    // 两个并发体检，避免同时占满默认模型并发
    await Promise.all([worker(), worker()]);
    if (checkupTokenRef.current !== token) return;
    setCheckupRunning(false);
    await loadOverview(range);
    onToast(failed
      ? `智能体体检完成：${finished - failed} 个成功、${failed} 个失败，共发现 ${suggestions} 条可优化建议`
      : `智能体体检完成：${finished} 个智能体，共发现 ${suggestions} 条可优化建议`);
  }

  function startCheckup() {
    const targets = ranking.slice();
    if (!targets.length) {
      onToast('暂无可体检的智能体');
      return;
    }
    const token = ++checkupTokenRef.current;
    setDrawerMode('checkup');
    setDrawerOpen(true);
    setDetail(null);
    setDrawerLoading(false);
    setScanning(false);
    setCheckupItems(targets.map((agent) => ({ agent, status: 'pending' })));
    setCheckupRunning(true);
    onToast(`开始为 ${targets.length} 个智能体体检，逐个触发 AI 优化检测…`);
    void runCheckup(targets, token);
  }

  async function applyOne(suggestionId: string) {
    if (!detail || applying) return;
    setApplying(true);
    const before = detail;
    try {
      const d = await applyEfficiencySuggestion(detail.id, suggestionId, range);
      setDetail(d);
      await loadOverview(range);
      onToast(`已采纳优化并发布版本${before.version && d.version && before.version !== d.version ? ` v${before.version} → v${d.version}` : d.version ? ` v${d.version}` : ''}：${before.name} 综合分 ${before.composite.toFixed(1)} → ${d.composite.toFixed(1)}（${d.status}）`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setApplying(false);
    }
  }

  async function applyAll() {
    if (!detail || applying) return;
    setApplying(true);
    const before = detail;
    try {
      const d = await applyAllEfficiencySuggestions(detail.id, range);
      setDetail(d);
      await loadOverview(range);
      onToast(`${before.name} 已应用全部优化并发布版本${before.version && d.version && before.version !== d.version ? ` v${before.version} → v${d.version}` : d.version ? ` v${d.version}` : ''}，综合分 ${before.composite.toFixed(1)} → ${d.composite.toFixed(1)}（${d.status}）`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setApplying(false);
    }
  }

  function openMetrics(focus?: string) {
    setMetricFocus(focus ?? null);
    setMetricOpen(true);
  }

  function openShare(a: EfficiencyAgentSummary) {
    setShareAgent(a);
  }

  function copyShareText() {
    if (!shareAgent) return;
    const dims = DIMS.map((d) => `${d.label} ${shareAgent.scores[d.key]}`).join(' / ');
    const text = `【S-BOT 智能体效能卡片】${shareAgent.name}（${shareAgent.role}）\n综合分：${shareAgent.composite.toFixed(1)}（${shareAgent.status}）\n六维：${dims}\n任务处理：${shareAgent.tasks} 个 · 平均时长 ${shareAgent.avgDurationText} · 节省工时 ≈ ${shareAgent.savedHours.toFixed(1)}h\n综合分已同步到技术组件中心团队分享页。`;
    navigator.clipboard?.writeText(text).then(() => onToast('分享文案已复制')).catch(() => onToast('分享文案已生成（演示环境未写入剪贴板）'));
  }

  const activePie = pieHover || pieFocus;
  const focusPieItem = pieItems.find((p) => p.label === activePie);
  const ranking = overview?.ranking ?? [];
  const kpis = overview?.kpis;

  return (
    <div className="page eff-page">
      <div className="eff-head">
        <div>
          <h1>效能中心 <span className="eff-badge">个人视图</span></h1>
          <p>个人智能体 · 技能 · 知识库 · 任务与 Agent 效能总览 <span className="eff-dot">·</span> 数据来自本地任务执行与评分记录{overview ? ` · 更新于 ${fmtTime(overview.generatedAt)}` : ''}</p>
        </div>
        <div className="eff-head-tools">
          <div className="eff-seg">
            {([['7d', '近 7 天'], ['30d', '近 30 天'], ['quarter', '本季度']] as const).map(([k, label]) => (
              <button key={k} className={range === k ? 'on' : ''} onClick={() => { setPieFocus(null); setPieHover(null); setRange(k); }}>{label}</button>
            ))}
          </div>
          <button className="eff-ghost" onClick={() => openMetrics()}>指标口径</button>
          <button className="eff-primary" disabled={scanning || drawerLoading || checkupRunning} onClick={startCheckup} title="逐个智能体触发 AI 优化检测，展示每个智能体的体检情况">
            {checkupRunning ? '体检中…' : '智能体体检'}
          </button>
        </div>
      </div>

      {loading && !overview ? (
        <div className="eff-empty">正在加载效能数据…</div>
      ) : (
        <>
          <section className="eff-stats-grid">
            <div className="eff-stat" data-tone="">
              <div className="eff-stat-top"><div className="eff-stat-label">个人智能体数量 <span className="eff-info" title="点击查看口径" onClick={() => openMetrics('个人智能体数量')}>i</span></div><span className="eff-stat-ico">🤖</span></div>
              <div className="eff-stat-value">{kpis?.agents.value ?? 0}</div>
              <div className="eff-stat-sub"><span>活跃 <b>{kpis?.agents.active ?? 0}</b></span><span>· 团队共享 <b>{kpis?.agents.shared ?? 0}</b></span></div>
            </div>
            <div className="eff-stat" data-tone="green">
              <div className="eff-stat-top"><div className="eff-stat-label">技能数量 <span className="eff-info" title="点击查看口径" onClick={() => openMetrics('技能数量')}>i</span></div><span className="eff-stat-ico">⚡</span></div>
              <div className="eff-stat-value">{kpis?.skills.value ?? 0}</div>
              <div className="eff-stat-sub"><span>已启用 <b>{kpis?.skills.enabled ?? 0}</b></span><span>· 团队共享 <b>{kpis?.skills.shared ?? 0}</b></span></div>
            </div>
            <div className="eff-stat" data-tone="purple">
              <div className="eff-stat-top"><div className="eff-stat-label">知识库数量 <span className="eff-info" title="点击查看口径" onClick={() => openMetrics('知识库数量')}>i</span></div><span className="eff-stat-ico">📚</span></div>
              <div className="eff-stat-value">{kpis?.knowledgeBases.value ?? 0}</div>
              <div className="eff-stat-sub"><span>已绑定文档 <b>{kpis?.knowledgeBases.docs ?? 0}</b></span><span>· 关联智能体 <b>{kpis?.knowledgeBases.boundAgents ?? 0}</b></span></div>
            </div>
            <div className="eff-stat" data-tone="orange">
              <div className="eff-stat-top"><div className="eff-stat-label">任务数量 <span className="eff-info" title="点击查看口径" onClick={() => openMetrics('任务数量')}>i</span></div><span className="eff-stat-ico">✓</span></div>
              <div className="eff-stat-value">{kpis?.tasks.value ?? 0}</div>
              <div className="eff-stat-sub">
                <span>已完成 <b>{kpis?.tasks.completed ?? 0}</b></span>
                <span>· 进行中 <b>{kpis?.tasks.doing ?? 0}</b></span>
                <span>· 完成率 <b>{kpis?.tasks.completionRate ?? 0}%</b></span>
                <span>· 平均时长 <b>{kpis?.tasks.avgDurationText || '—'}</b></span>
              </div>
            </div>
          </section>

          <section className="eff-grid-2">
            <div className="eff-card">
              <div className="eff-card-head">
                <div><h2>智能体任务分布</h2><p>按任务主类型统计，一个任务只计入一个主类型</p></div>
                <span className="eff-tag blue">{pieTotal} 个任务</span>
              </div>
              <div className="eff-pie-wrap">
                <div className="eff-pie-box">
                  <svg viewBox="0 0 220 220" aria-label="智能体任务分布饼图">
                    {pieItems.length === 0 ? (
                      <circle className="eff-pie-bg" cx="110" cy="110" r="76" fill="none" stroke="var(--border-soft)" strokeWidth="25" />
                    ) : (() => {
                      const r = 76; const C = 2 * Math.PI * r; let offset = 0;
                      return pieItems.map((item) => {
                        const len = item.count / pieTotal * C;
                        const dash = Math.max(0.5, len - 2.2);
                        const el = (
                          <circle
                            key={item.label}
                            className="eff-pie-seg"
                            cx="110" cy="110" r={r}
                            fill="none"
                            stroke={PIE_COLORS[item.label] ?? '#5b8cff'}
                            strokeWidth="25"
                            strokeDasharray={`${dash} ${C}`}
                            strokeDashoffset={-offset}
                            transform="rotate(-90 110 110)"
                            style={{ opacity: activePie && activePie !== item.label ? 0.28 : 1 }}
                            onMouseEnter={() => setPieHover(item.label)}
                            onMouseLeave={() => setPieHover(null)}
                            onClick={() => setPieFocus((cur) => (cur === item.label ? null : item.label))}
                          />
                        );
                        offset += len;
                        return el;
                      });
                    })()}
                  </svg>
                  <div className="eff-pie-center">
                    <b>{focusPieItem ? focusPieItem.count : pieTotal}</b>
                    <span>{focusPieItem ? `${focusPieItem.label} · ${(focusPieItem.count / pieTotal * 100).toFixed(1)}%` : '全部任务'}</span>
                  </div>
                </div>
                <div className="eff-pie-legend">
                  {pieItems.length === 0 && <div className="eff-muted">所选周期内还没有任务</div>}
                  {pieItems.map((item) => {
                    const pct = pieTotal ? item.count / pieTotal * 100 : 0;
                    const on = activePie === item.label;
                    return (
                      <div
                        key={item.label}
                        className={`eff-legend-row${on ? ' on' : ''}`}
                        onMouseEnter={() => setPieHover(item.label)}
                        onMouseLeave={() => setPieHover(null)}
                        onClick={() => setPieFocus((cur) => (cur === item.label ? null : item.label))}
                      >
                        <span className="eff-legend-dot" style={{ background: PIE_COLORS[item.label] ?? '#5b8cff' }} />
                        <span className="eff-legend-name">{item.label}</span>
                        <span className="eff-legend-val">{item.count} 个</span>
                        <span className="eff-legend-pct">{pct.toFixed(1)}%</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="eff-card">
              <div className="eff-card-head">
                <div><h2>智能体效能排行</h2><p>点击任意智能体查看任务处理过程、六维评分与优化建议</p></div>
                <span className="eff-tag good">综合分团队分享可见</span>
              </div>
              <div className="eff-rank-wrap">
                <table className="eff-rank-table">
                  <thead><tr><th>排名</th><th>智能体</th><th>任务处理</th><th>平均时长</th><th>节省工时</th><th>综合分</th><th>状态</th><th /></tr></thead>
                  <tbody>
                    {ranking.length === 0 && <tr><td colSpan={8} style={{ textAlign: 'center', color: 'var(--text-faint)', padding: 24 }}>还没有智能体数据</td></tr>}
                    {ranking.map((a, i) => (
                      <tr key={a.id} onClick={() => void openDrawer(a.id)}>
                        <td><span className={`eff-rank-no${i === 0 ? ' top1' : i === 1 ? ' top2' : i === 2 ? ' top3' : ''}`}>{i + 1}</span></td>
                        <td>
                          <div className="eff-agent-cell">
                            <div className="av" style={{ width: 30, height: 30, flexBasis: 30, fontSize: 11.5, background: `${a.color}22`, border: `2px solid ${a.color}`, color: a.color }}>{a.initial || a.name.slice(0, 1)}</div>
                            <div><b>{a.name}</b><span>{a.role}</span></div>
                          </div>
                        </td>
                        <td className="eff-num">{a.tasks} 个</td>
                        <td className="eff-num">{a.avgDurationText}</td>
                        <td className="eff-num" title="按人工基线估算">≈ {a.savedHours.toFixed(1)} h</td>
                        <td>
                          <div className="eff-score-cell"><span>{a.composite.toFixed(1)}</span><span className="eff-score-bar"><i style={{ width: `${a.composite}%` }} /></span></div>
                        </td>
                        <td><span className={`eff-status ${statusClass(a.statusKey)}`}>{a.status}</span></td>
                        <td><span className="eff-arrow">→</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section className="eff-card eff-insight">
            <div className="eff-insight-title">✨ AI 效能洞察</div>
            <span className="eff-insight-chip">本期累计节省工时 <b>≈ {(overview?.insight.savedTotalHours ?? 0).toFixed(1)} h</b></span>
            <span className="eff-insight-chip alert">需要优化 <b>{overview?.insight.needOptimize ?? 0} 个智能体</b></span>
            {overview?.insight.worstAgentId ? (
              <button className="eff-insight-chip link" onClick={() => void openDrawer(overview.insight.worstAgentId!)}>
                查看最需关注：<b>{overview.insight.worstAgentName}</b> →
              </button>
            ) : null}
            <span className="eff-insight-note">评分与优化记录会自动上报技术组件中心，在团队效能页可见</span>
          </section>
        </>
      )}

      {/* 抽屉 */}
      <div className={`eff-drawer-mask${drawerOpen ? ' open' : ''}`} onClick={closeDrawer} />
      <aside className={`eff-drawer${drawerOpen ? ' open' : ''}`} aria-hidden={!drawerOpen}>
        {drawerMode === 'checkup' ? (
          <CheckupDrawer
            items={checkupItems}
            running={checkupRunning}
            onClose={closeDrawer}
            onOpenAgent={(id) => { void openDrawer(id); }}
          />
        ) : drawerLoading || !detail ? (
          <div className="eff-drawer-loading">{drawerOpen ? '正在读取智能体执行过程…' : ''}</div>
        ) : (
          <>
            <div className="eff-drawer-head">
              <div className="av" style={{ width: 46, height: 46, flexBasis: 46, fontSize: 17, background: `${detail.color}22`, border: `2px solid ${detail.color}`, color: detail.color }}>{detail.initial || detail.name.slice(0, 1)}</div>
              <div className="eff-drawer-head-main">
                <h3>{detail.name} <span className={`eff-status ${statusClass(detail.statusKey)}`}>{detail.status}</span>{detail.version ? <span className="eff-tag">v{detail.version}</span> : null}</h3>
                <p>{detail.role}{detail.desc ? ` · ${detail.desc}` : ''}</p>
              </div>
              <button className="eff-drawer-close" onClick={closeDrawer} title="关闭">×</button>
            </div>
            <div className="eff-drawer-body">
              <div className="eff-drawer-stats">
                <div className="eff-dstat"><span>任务处理</span><b>{detail.tasks} <small>个</small></b></div>
                <div className="eff-dstat"><span>平均时长</span><b className="small">{detail.avgDurationText || '—'}</b></div>
                <div className="eff-dstat"><span>节省工时（估算）</span><b className="small">≈ {detail.savedHours.toFixed(1)} h</b></div>
                <div className="eff-dstat score"><span>综合分</span><b>{detail.composite.toFixed(1)}</b><span className={`eff-st-line${detail.statusKey === 'optimize' ? ' warn' : ' up'}`}>{detail.status}</span></div>
              </div>
              <div className="eff-share-note">
                📣 综合分与六维评分在团队分享后对成员可见
                <button className="eff-btn-xs" style={{ marginLeft: 'auto' }} onClick={() => openShare(detail)}>查看分享卡片</button>
              </div>

              <div className="eff-drawer-sec">
                <div className="eff-drawer-sec-head">
                  <h4>任务处理过程 <span className="sub">最近一次代表性任务</span></h4>
                  <span className="eff-task-type">{detail.process.type}</span>
                </div>
                <div className="eff-task-box">
                  <div className="eff-task-title">{detail.process.title}{detail.process.id ? <span className="eff-task-meta"> · {detail.process.id}</span> : null}</div>
                  <div className="eff-task-meta">总耗时 {detail.process.total} · {detail.process.steps.length} 个步骤 · 来自本地任务执行记录</div>
                  <div className="eff-timeline">
                    {detail.process.steps.map((s, idx) => (
                      <div key={idx} className={`eff-t-step ${s.status}`}>
                        <span className="eff-t-dot" />
                        <div className="eff-t-head">
                          <b>{s.name}</b>
                          <span className="eff-t-time">{s.time}{s.dur && s.dur !== '—' ? ` · 用时 ${s.dur}` : ''}</span>
                          {s.status === 'warn' && <span className="eff-status optimize tiny">需关注</span>}
                          {s.status === 'fail' && <span className="eff-status optimize tiny">失败/遗漏</span>}
                        </div>
                        {s.detail && <div className="eff-t-detail">{s.detail}</div>}
                        {s.tool && s.tool.length > 0 && (
                          <div className="eff-tool-chips">{s.tool.map((t, ti) => <span key={`${t}-${ti}`} className="eff-tool-chip">{t}</span>)}</div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="eff-drawer-sec">
                <div className="eff-drawer-sec-head">
                  <h4>AI 六维评分 <span className="sub">满分 100 · 加权综合</span></h4>
                  <b className="eff-drawer-score">{detail.composite.toFixed(1)}</b>
                </div>
                <div className="eff-dims">
                  {DIMS.map((d) => {
                    const sc = detail.scores[d.key] ?? 0;
                    return (
                      <div key={d.key} className="eff-dim-row" title={d.desc}>
                        <div className="eff-dim-label">{d.label} <i>{d.weight}%</i></div>
                        <div className="eff-dim-track"><div className="eff-dim-fill" style={{ width: `${sc}%`, background: `linear-gradient(90deg, ${d.color}88, ${d.color})` }} /></div>
                        <div className="eff-dim-score" style={{ color: sc < 60 ? 'var(--eff-warn-text)' : sc < 80 ? 'var(--eff-mid-text)' : 'var(--text)' }}>{sc}</div>
                      </div>
                    );
                  })}
                </div>
                <div className="eff-composite-note">
                  综合分 = 需求理解×20% + 代码实现×25% + 上下文理解×15% + 异常处理×15% + 测试执行×15% + 工具使用×10%。<br />
                  状态规则：综合分 ≥ 88 优秀；80–87 良好；&lt; 80 需要优化；任一维度低于 60 分直接标记需要优化。
                  {detail.analyzed && detail.analyzer ? ` 当前评分来源：${detail.analyzer === 'ai' ? 'AI 模型分析' : '本地规则分析'}（${fmtTime(detail.analyzedAt)}）。` : ' 当前为未分析基线分，点击下方「让 AI 检测执行过程」生成正式评分与优化建议。'}
                  <br />采纳优化建议后会写入该智能体的「系统提示词」和结构化定义（manifest.prompt.system），可在智能体编辑页查看，下一次任务执行即生效。
                </div>
              </div>

              <div className="eff-drawer-sec">
                <div className="eff-drawer-sec-head">
                  <h4>AI 优化建议 <span className="sub">检测过程并给出可执行优化</span></h4>
                  {detail.analyzed && (
                    <span className={`eff-tag ${detail.suggestionCount > detail.appliedCount ? 'blue' : 'good'}`}>
                      {detail.suggestionCount > detail.appliedCount ? `建议 ${detail.suggestionCount} 条` : '已全部采纳'}
                    </span>
                  )}
                </div>
                <div className="eff-opt-panel">
                  {scanning ? (
                    <>
                      <div className="eff-opt-intro">正在分析 <b>{detail.name}</b> 的任务过程、工具调用与测试行为…</div>
                      <div className="eff-opt-scanning"><span className="eff-spinner" /> AI 检测执行过程中，请稍候…</div>
                    </>
                  ) : !detail.analyzed ? (
                    <>
                      <div className="eff-opt-intro">AI 将分析该智能体的任务时间线、上下文读取、工具调用与测试行为，找出可改进点并给出可执行的优化建议。</div>
                      <div className="eff-opt-btn-row">
                        <button className="eff-primary" disabled={scanning} onClick={() => void startAnalyze()}>让 AI 检测执行过程</button>
                        <span className="sub">默认模型可用时由 AI 评分；不可用时自动用本地规则检测</span>
                      </div>
                    </>
                  ) : detail.suggestions.length === 0 ? (
                    <div className="eff-opt-empty">未发现明显优化项，保持当前执行方式即可。</div>
                  ) : (
                    (() => {
                      const remaining = detail.suggestions.filter((s) => !s.applied);
                      const totalGain = remaining.reduce((sum, s) => sum + DIMS.reduce((x, d) => x + (Number(s.delta?.[d.key]) || 0) * d.weight / 100, 0), 0);
                      return (
                        <>
                          <div className="eff-sugg-list">
                            {detail.suggestions.map((s) => {
                              const gain = DIMS.reduce((x, d) => x + (Number(s.delta?.[d.key]) || 0) * d.weight / 100, 0);
                              return (
                                <div key={s.id} className={`eff-sugg${s.applied ? ' done' : ''}`}>
                                  <div className="eff-sugg-top">
                                    <div className="eff-sugg-title">{s.applied ? '✅' : '💡'} {s.title}<span className="eff-sugg-dim">{s.dimension}</span></div>
                                    <span className="eff-sugg-gain">{s.applied ? '已生效' : `预计综合分 +${gain.toFixed(1)}`}</span>
                                  </div>
                                  <p>{s.detail}</p>
                                  <div className="eff-sugg-actions">
                                    <span className="eff-sugg-applied">{s.applied ? '优化已应用到该智能体' : '来自 AI 执行过程检测'}</span>
                                    {s.applied ? <span className="eff-sugg-applied">✓ 已采纳</span> : (
                                      <button className="eff-btn-xs" disabled={applying} onClick={() => void applyOne(s.id)}>采纳优化</button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                          {remaining.length > 0 ? (
                            <div className="eff-opt-btn-row" style={{ marginTop: 10 }}>
                              <button className="eff-primary" disabled={applying} onClick={() => void applyAll()}>
                                {applying ? '应用中…' : `全部采纳（还可提升 ${totalGain.toFixed(1)} 分）`}
                              </button>
                              <span className="sub">当前综合分 {detail.composite.toFixed(1)}，全部采纳后约 {(detail.composite + totalGain).toFixed(1)}</span>
                            </div>
                          ) : (
                            <div className="eff-opt-summary">已采纳全部优化建议，综合分提升至 <b>{detail.composite.toFixed(1)}</b>（{detail.status}）。</div>
                          )}
                        </>
                      );
                    })()
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </aside>

      {/* 指标口径 */}
      {metricOpen && (
        <div className="eff-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) setMetricOpen(false); }}>
          <div className="eff-modal-box" ref={metricRef}>
            <div className="eff-modal-head">
              <div><h3>指标口径说明</h3><p>效能中心各项指标的统计口径与评分规则；实际数据来自本地任务与执行记录。</p></div>
              <button className="eff-drawer-close" onClick={() => setMetricOpen(false)}>×</button>
            </div>
            {METRICS.map(([title, desc]) => (
              <div key={title} className={`eff-metric-item${metricFocus && title.includes(metricFocus) ? ' focus' : ''}`}>
                <b>{title}</b><p>{desc}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 团队分享预览 */}
      {shareAgent && (
        <div className="eff-modal" onMouseDown={(e) => { if (e.target === e.currentTarget) setShareAgent(null); }}>
          <div className="eff-modal-box narrow">
            <div className="eff-modal-head">
              <div><h3>团队分享卡片预览</h3><p>分享到团队后，其他成员在技术组件中心可以看到该智能体的综合分与六维评分。</p></div>
              <button className="eff-drawer-close" onClick={() => setShareAgent(null)}>×</button>
            </div>
            <div className="eff-share-card">
              <div className="eff-sc-top">
                <div className="av" style={{ width: 40, height: 40, flexBasis: 40, fontSize: 15, background: `${shareAgent.color}22`, border: `2px solid ${shareAgent.color}`, color: shareAgent.color }}>{shareAgent.initial || shareAgent.name.slice(0, 1)}</div>
                <div><h4>{shareAgent.name} <span className={`eff-status ${statusClass(shareAgent.statusKey)}`}>{shareAgent.status}</span></h4><div className="eff-sc-role">{shareAgent.role}</div></div>
                <div className="eff-sc-score"><b>{shareAgent.composite.toFixed(1)}</b><span>综合分</span></div>
              </div>
              <div className="eff-sc-grid">
                {DIMS.map((d) => (
                  <div key={d.key} className="eff-share-dim">
                    <div className="row"><span>{d.label}</span><b>{shareAgent.scores[d.key] ?? 0}</b></div>
                    <div className="tr"><i style={{ width: `${shareAgent.scores[d.key] ?? 0}%` }} /></div>
                  </div>
                ))}
              </div>
              <div className="eff-sc-foot"><span>任务 {shareAgent.tasks} 个 · 平均 {shareAgent.avgDurationText || '—'}</span><span>节省工时 ≈ {shareAgent.savedHours.toFixed(1)}h · 团队可见</span></div>
            </div>
            <div className="eff-modal-foot">
              <button className="eff-ghost" onClick={() => setShareAgent(null)}>关闭</button>
              <button className="eff-primary" onClick={copyShareText}>复制分享文案</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CheckupDrawer({ items, running, onClose, onOpenAgent }: {
  items: CheckupItem[];
  running: boolean;
  onClose: () => void;
  onOpenAgent: (id: string) => void;
}) {
  const total = items.length;
  const doneCount = items.filter((it) => it.status === 'done').length;
  const failCount = items.filter((it) => it.status === 'error').length;
  const completed = doneCount + failCount;
  const percent = total ? Math.round(completed / total * 100) : 0;
  const current = items.find((it) => it.status === 'running');
  const allDone = total > 0 && completed === total;

  return (
    <>
      <div className="eff-drawer-head eff-check-head">
        <div className="eff-check-head-ico">🩺</div>
        <div className="eff-drawer-head-main">
          <h3>智能体体检 {running ? <span className="eff-tag blue">体检中</span> : <span className="eff-tag good">体检完成</span>}</h3>
          <p>逐个智能体分析执行过程、六维评分与优化建议，共 {total} 个智能体</p>
        </div>
        <button className="eff-drawer-close" onClick={onClose} title="关闭">×</button>
      </div>
      <div className="eff-drawer-body eff-check-body">
        <div className={`eff-check-progress${running ? ' running' : ''}`}>
          <div className="eff-check-progress-top">
            <span className="eff-check-progress-title">
              {running ? (
                <><span className="eff-spinner" />{current ? `正在体检「${current.agent.name}」…` : `正在排队体检 ${completed}/${total}…`}</>
              ) : (allDone ? `体检完成：${doneCount} 个成功${failCount ? `，${failCount} 个失败` : ''}` : '准备体检…')}
            </span>
            <b>{completed} / {total} · {percent}%</b>
          </div>
          <div className="eff-check-progress-track">
            <div className={`eff-check-progress-fill${running ? ' running' : ''}`} style={{ width: `${percent}%` }} />
          </div>
          <div className="eff-check-progress-sub">
            {running ? '每个智能体体检完成后，结果会从左侧滑入下方列表' : '点击体检结果可查看详情并采纳优化建议'}
          </div>
        </div>
        <div className="eff-check-list">
          {items.map((it) => {
            if (it.status === 'done' && it.detail) {
              const d = it.detail;
              const remaining = d.suggestions.filter((s) => !s.applied).length;
              return (
                <div key={`${it.agent.id}-done`} className="eff-check-result" onClick={() => onOpenAgent(it.agent.id)} title="查看智能体详情并采纳优化">
                  <div className="eff-check-result-top">
                    <div className="av" style={{ width: 36, height: 36, flexBasis: 36, fontSize: 13, background: `${d.color}22`, border: `2px solid ${d.color}`, color: d.color }}>{d.initial || d.name.slice(0, 1)}</div>
                    <div className="eff-check-result-name">
                      <b>{d.name}</b>
                      <span>{d.role}</span>
                    </div>
                    <div className="eff-check-result-score">
                      <b>{d.composite.toFixed(1)}</b>
                      <span className={`eff-status ${statusClass(d.statusKey)}`}>{d.status}</span>
                    </div>
                  </div>
                  <div className="eff-check-dims">
                    {DIMS.map((dim) => {
                      const sc = d.scores[dim.key] ?? 0;
                      return (
                        <div key={dim.key} className="eff-check-dim" title={`${dim.label} ${sc}`}>
                          <span>{dim.label}</span>
                          <div className="eff-check-dim-track"><i style={{ width: `${sc}%`, background: dim.color }} /></div>
                          <b style={{ color: sc < 60 ? 'var(--eff-warn-text)' : sc < 80 ? 'var(--eff-mid-text)' : undefined }}>{sc}</b>
                        </div>
                      );
                    })}
                  </div>
                  <div className="eff-check-result-foot">
                    <span className="eff-check-result-meta">
                      任务 {d.tasks} 个 · 平均 {d.avgDurationText || '—'} · {d.analyzed ? (d.analyzer === 'ai' ? 'AI 模型评估' : '本地规则评估') : '基线评分'} · 建议 {d.suggestions.length} 条{remaining ? `（${remaining} 条待采纳）` : d.suggestions.length ? '（已全部采纳）' : ''}
                    </span>
                    <span className="eff-check-result-link">查看详情并采纳 →</span>
                  </div>
                  {d.suggestions.length > 0 && (
                    <div className="eff-check-result-sugg">💡 {d.suggestions[0].title}{d.suggestions.length > 1 ? ` 等 ${d.suggestions.length} 条` : ''}</div>
                  )}
                </div>
              );
            }
            const isErr = it.status === 'error';
            return (
              <div key={`${it.agent.id}-${it.status}`} className={`eff-check-item ${it.status}`}>
                <div className="av" style={{ width: 32, height: 32, flexBasis: 32, fontSize: 12, background: `${it.agent.color}22`, border: `2px solid ${it.agent.color}`, color: it.agent.color }}>{it.agent.initial || it.agent.name.slice(0, 1)}</div>
                <div className="eff-check-item-main">
                  <b>{it.agent.name}</b>
                  <span>{it.agent.role}</span>
                </div>
                <span className="eff-check-item-state">
                  {it.status === 'running' ? (<><span className="eff-spinner" /> 体检中…</>) : isErr ? '体检失败' : '等待体检'}
                </span>
                {isErr && it.error && <div className="eff-check-item-err">{it.error}</div>}
              </div>
            );
          })}
          {total === 0 && <div className="eff-drawer-loading">暂无可体检的智能体</div>}
        </div>
      </div>
    </>
  );
}
