import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Button,
  Card,
  Col,
  Drawer,
  Empty,
  Flex,
  List,
  Modal,
  Progress,
  Row,
  Segmented,
  Space,
  Statistic,
  Table,
  Tag,
  Timeline,
  Tooltip,
  Typography,
  type TableProps,
} from 'antd';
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
import { DIMS, EfficiencyShareCard } from './EfficiencyShareCard';
import AgentAvatar from './AgentAvatar';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading } from './LogoLoading';
import EfficiencyPieChart from './EfficiencyPieChart';

type RangeKey = '7d' | '30d' | 'quarter';

const RANGE_OPTIONS: Array<{ label: string; value: RangeKey }> = [
  { label: '近 7 天', value: '7d' },
  { label: '近 30 天', value: '30d' },
  { label: '本季度', value: 'quarter' },
];

const PIE_COLORS: Record<string, string> = {
  代码开发: '#5b8cff',
  代码审查: '#3ddc97',
  测试验证: '#f5a524',
  方案与文档: '#b38cff',
  数据分析: '#46c8e8',
  运维与其他: '#f26d6d',
};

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

function statusColor(key: string): string {
  return key === 'excellent' ? 'gold' : key === 'good' ? 'green' : 'red';
}

function progressColor(score: number): string {
  return score >= 88 ? '#f5c451' : score >= 80 ? '#3ddc97' : '#f5525d';
}

function clampPercent(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(100, Math.max(0, n));
}

type CheckupStatus = 'pending' | 'running' | 'done' | 'error';

interface CheckupItem {
  agent: EfficiencyAgentSummary;
  status: CheckupStatus;
  detail?: EfficiencyAgentDetail;
  error?: string;
}

export default function EfficiencyCenterPage({ onToast }: { onToast: (m: string) => void }) {
  const [range, setRange] = useState<RangeKey>('30d');
  const [overview, setOverview] = useState<EfficiencyOverview | null>(null);
  const [loading, setLoading] = useState(true);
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
      const versionChanged = !!before.version && !!d.version && before.version !== d.version;
      const publishText = d.versionPublished === false
        ? `（优化内容已在版本 v${d.version ?? before.version ?? '—'} 中，未生成新版本）`
        : versionChanged ? `并发布版本 v${before.version} → v${d.version}` : `并发布版本${d.version ? ` v${d.version}` : ''}`;
      onToast(`已采纳优化${publishText}：${before.name} 综合分 ${before.composite.toFixed(1)} → ${d.composite.toFixed(1)}（${d.status}）`);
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
      const versionChanged = !!before.version && !!d.version && before.version !== d.version;
      const publishText = d.versionPublished === false
        ? `（优化内容已在版本 v${d.version ?? before.version ?? '—'} 中，未生成新版本）`
        : versionChanged ? `并发布版本 v${before.version} → v${d.version}` : `并发布版本${d.version ? ` v${d.version}` : ''}`;
      onToast(`${before.name} 已应用全部优化${publishText}，综合分 ${before.composite.toFixed(1)} → ${d.composite.toFixed(1)}（${d.status}）`);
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

  const ranking = overview?.ranking ?? [];
  const kpis = overview?.kpis;

  const rankColumns: TableProps<EfficiencyAgentSummary>['columns'] = [
    {
      title: '排名',
      key: 'rank',
      width: 52,
      render: (_value, _record, index) => (
        <span className={`eff-rank-no${index === 0 ? ' top1' : index === 1 ? ' top2' : index === 2 ? ' top3' : ''}`}>{index + 1}</span>
      ),
    },
    {
      title: '智能体',
      key: 'agent',
      width: 170,
      render: (_value, a) => (
        <div className="eff-agent-cell">
          <AgentAvatar agent={a} size={30} />
          <div><b>{a.name}</b><span>{a.role}</span></div>
        </div>
      ),
    },
    {
      title: '任务处理',
      dataIndex: 'tasks',
      key: 'tasks',
      width: 80,
      render: (value: number) => <span className="eff-num">{value} 个</span>,
    },
    {
      title: '平均时长',
      dataIndex: 'avgDurationText',
      key: 'avgDuration',
      width: 86,
      render: (value: string) => <span className="eff-num">{value || '—'}</span>,
    },
    {
      title: '节省工时',
      dataIndex: 'savedHours',
      key: 'savedHours',
      width: 90,
      render: (value: number) => (
        <Tooltip title="按人工基线估算">
          <span className="eff-num">≈ {value.toFixed(1)} h</span>
        </Tooltip>
      ),
    },
    {
      title: '综合分',
      dataIndex: 'composite',
      key: 'composite',
      width: 122,
      render: (value: number) => (
        <div className="eff-score-cell">
          <span>{value.toFixed(1)}</span>
          <Progress
            percent={clampPercent(value)}
            showInfo={false}
            size="small"
            strokeColor={progressColor(value)}
            className="eff-score-progress"
          />
        </div>
      ),
    },
    {
      title: '状态',
      dataIndex: 'status',
      key: 'status',
      width: 84,
      render: (value: string, a) => <Tag color={statusColor(a.statusKey)}>{value}</Tag>,
    },
    {
      title: '',
      key: 'action',
      width: 70,
      align: 'right',
      render: (_value, a) => (
        <Button
          type="link"
          size="small"
          className="eff-row-link"
          onClick={(e) => { e.stopPropagation(); void openDrawer(a.id); }}
        >
          详情 →
        </Button>
      ),
    },
  ];

  const drawerStyles: Record<'mask' | 'wrapper' | 'body', CSSProperties> = {
    mask: { top: 'var(--titlebar-h)' },
    wrapper: { top: 'var(--titlebar-h)', height: 'calc(100% - var(--titlebar-h))' },
    body: { padding: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' },
  };

  return (
    <AntdThemeProvider>
    <div className="page eff-page">
      <div className="eff-inner">
      <div className="eff-head">
        <div>
          <Flex align="center" gap={9} wrap>
            <h1>效能中心</h1>
            <Tag color="blue" className="eff-badge-tag">个人视图</Tag>
          </Flex>
          <Typography.Text type="secondary" className="eff-sub">
            个人智能体 · 技能 · 知识库 · 任务与 Agent 效能总览 <span className="eff-dot">·</span> 数据来自本地任务执行与评分记录{overview ? ` · 更新于 ${fmtTime(overview.generatedAt)}` : ''}
          </Typography.Text>
        </div>
        <Space wrap size={8} className="eff-head-tools">
          <Segmented
            value={range}
            options={RANGE_OPTIONS}
            onChange={(value) => setRange(value as RangeKey)}
          />
          <Button onClick={() => openMetrics()}>指标口径</Button>
          <Button
            type="primary"
            loading={checkupRunning}
            disabled={scanning || drawerLoading || checkupRunning}
            onClick={startCheckup}
            title="逐个智能体触发 AI 优化检测，展示每个智能体的体检情况"
          >
            {checkupRunning ? '体检中…' : '智能体体检'}
          </Button>
        </Space>
      </div>

      {loading && !overview ? (
        <LogoLoading className="eff-loading" text="正在加载效能数据…" style={{ padding: '64px 0' }} />
      ) : (
        <>
          <Row gutter={[12, 12]} className="eff-stats-row">
            <Col xs={24} sm={12} xl={6}>
              <Card className="eff-stat-card" data-tone="">
                <div className="eff-stat-top">
                  <div className="eff-stat-label">
                    个人智能体数量
                    <Tooltip title="点击查看指标口径">
                      <span className="eff-info" role="button" tabIndex={0} onClick={() => openMetrics('个人智能体数量')}>i</span>
                    </Tooltip>
                  </div>
                  <span className="eff-stat-ico">🤖</span>
                </div>
                <Statistic value={kpis?.agents.value ?? 0} />
                <div className="eff-stat-sub"><span>活跃 <b>{kpis?.agents.active ?? 0}</b></span><span>· 团队共享 <b>{kpis?.agents.shared ?? 0}</b></span></div>
              </Card>
            </Col>
            <Col xs={24} sm={12} xl={6}>
              <Card className="eff-stat-card" data-tone="green">
                <div className="eff-stat-top">
                  <div className="eff-stat-label">
                    技能数量
                    <Tooltip title="点击查看指标口径">
                      <span className="eff-info" role="button" tabIndex={0} onClick={() => openMetrics('技能数量')}>i</span>
                    </Tooltip>
                  </div>
                  <span className="eff-stat-ico">⚡</span>
                </div>
                <Statistic value={kpis?.skills.value ?? 0} />
                <div className="eff-stat-sub"><span>已启用 <b>{kpis?.skills.enabled ?? 0}</b></span><span>· 团队共享 <b>{kpis?.skills.shared ?? 0}</b></span></div>
              </Card>
            </Col>
            <Col xs={24} sm={12} xl={6}>
              <Card className="eff-stat-card" data-tone="purple">
                <div className="eff-stat-top">
                  <div className="eff-stat-label">
                    知识库数量
                    <Tooltip title="点击查看指标口径">
                      <span className="eff-info" role="button" tabIndex={0} onClick={() => openMetrics('知识库数量')}>i</span>
                    </Tooltip>
                  </div>
                  <span className="eff-stat-ico">📚</span>
                </div>
                <Statistic value={kpis?.knowledgeBases.value ?? 0} />
                <div className="eff-stat-sub"><span>已绑定文档 <b>{kpis?.knowledgeBases.docs ?? 0}</b></span><span>· 关联智能体 <b>{kpis?.knowledgeBases.boundAgents ?? 0}</b></span></div>
              </Card>
            </Col>
            <Col xs={24} sm={12} xl={6}>
              <Card className="eff-stat-card" data-tone="orange">
                <div className="eff-stat-top">
                  <div className="eff-stat-label">
                    任务数量
                    <Tooltip title="点击查看指标口径">
                      <span className="eff-info" role="button" tabIndex={0} onClick={() => openMetrics('任务数量')}>i</span>
                    </Tooltip>
                  </div>
                  <span className="eff-stat-ico">✓</span>
                </div>
                <Statistic value={kpis?.tasks.value ?? 0} />
                <div className="eff-stat-sub">
                  <span>已完成 <b>{kpis?.tasks.completed ?? 0}</b></span>
                  <span>· 进行中 <b>{kpis?.tasks.doing ?? 0}</b></span>
                  <span>· 完成率 <b>{kpis?.tasks.completionRate ?? 0}%</b></span>
                  <span>· 平均时长 <b>{kpis?.tasks.avgDurationText || '—'}</b></span>
                </div>
              </Card>
            </Col>
          </Row>

          <Row gutter={[12, 12]} className="eff-main-row">
            <Col xs={24} lg={10} xl={9}>
              <Card className="eff-panel eff-pie-card">
                <div className="eff-card-head">
                  <div><h2>智能体任务分布</h2><p>按任务主类型统计，一个任务只计入一个主类型</p></div>
                  <Tag color="blue">{pieTotal} 个任务</Tag>
                </div>
                <EfficiencyPieChart
                  key={range}
                  items={pieItems}
                  colors={PIE_COLORS}
                  ariaLabel="智能体任务分布饼图"
                />
              </Card>
            </Col>
            <Col xs={24} lg={14} xl={15}>
              <Card className="eff-panel eff-rank-card">
                <div className="eff-card-head">
                  <div><h2>智能体效能排行</h2><p>点击任意智能体查看任务处理过程、六维评分与优化建议</p></div>
                  <Tag color="green">综合分团队分享可见</Tag>
                </div>
                <Table<EfficiencyAgentSummary>
                  className="eff-rank-antd"
                  rowKey="id"
                  size="small"
                  columns={rankColumns}
                  dataSource={ranking}
                  pagination={false}
                  scroll={{ x: 760, y: 292 }}
                  locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有智能体数据" /> }}
                  onRow={(record) => ({
                    onClick: () => { void openDrawer(record.id); },
                    style: { cursor: 'pointer' },
                  })}
                />
              </Card>
            </Col>
          </Row>

          <Card className="eff-panel eff-insight-card">
            <Flex align="center" gap={12} wrap>
              <div className="eff-insight-title">✨ AI 效能洞察</div>
              <Tag color="blue" variant="filled" className="eff-insight-tag">
                本期累计节省工时 <b>≈ {(overview?.insight.savedTotalHours ?? 0).toFixed(1)} h</b>
              </Tag>
              <Tag color="red" variant="filled" className="eff-insight-tag">
                需要优化 <b>{overview?.insight.needOptimize ?? 0} 个智能体</b>
              </Tag>
              {overview?.insight.worstAgentId ? (
                <Button type="link" size="small" onClick={() => void openDrawer(overview.insight.worstAgentId!)}>
                  查看最需关注：<b>{overview.insight.worstAgentName}</b> →
                </Button>
              ) : null}
              <Typography.Text type="secondary" className="eff-insight-note">
                评分与优化记录会自动上报技术组件中心，在团队效能页可见
              </Typography.Text>
            </Flex>
          </Card>
        </>
      )}
      </div>

      {/* 抽屉 */}
      <Drawer
        open={drawerOpen}
        onClose={closeDrawer}
        placement="right"
        size="min(610px, 96vw)"
        closable={false}
        title={null}
        rootClassName="eff-antd-drawer"
        styles={drawerStyles}
        destroyOnHidden
      >
        {drawerMode === 'checkup' ? (
          <CheckupDrawer
            items={checkupItems}
            running={checkupRunning}
            onClose={closeDrawer}
            onOpenAgent={(id) => { void openDrawer(id); }}
          />
        ) : drawerLoading || !detail ? (
          <div className="eff-drawer-loading">
            {drawerOpen ? <LogoLoading text="正在读取智能体执行过程…" /> : null}
          </div>
        ) : (
          <>
            <div className="eff-drawer-head">
              <AgentAvatar agent={detail} size={46} style={{ fontSize: 17 }} />
              <div className="eff-drawer-head-main">
                <h3>
                  {detail.name}
                  <Tag color={statusColor(detail.statusKey)}>{detail.status}</Tag>
                  {detail.version ? <Tag>v{detail.version}</Tag> : null}
                </h3>
                <p>{detail.role}{detail.desc ? ` · ${detail.desc}` : ''}</p>
              </div>
              <Button type="text" shape="circle" onClick={closeDrawer} aria-label="关闭" title="关闭">×</Button>
            </div>
            <div className="eff-drawer-body">
              <Row gutter={[8, 8]} className="eff-drawer-stats-row">
                <Col xs={12} sm={6}>
                  <Card size="small" className="eff-dstat-card">
                    <Statistic title="任务处理" value={detail.tasks} suffix={<small>个</small>} />
                  </Card>
                </Col>
                <Col xs={12} sm={6}>
                  <Card size="small" className="eff-dstat-card compact">
                    <Statistic title="平均时长" value={detail.avgDurationText || '—'} />
                  </Card>
                </Col>
                <Col xs={12} sm={6}>
                  <Card size="small" className="eff-dstat-card compact">
                    <Statistic title="节省工时（估算）" value={`≈ ${detail.savedHours.toFixed(1)} h`} />
                  </Card>
                </Col>
                <Col xs={12} sm={6}>
                  <Card size="small" className="eff-dstat-card score">
                    <Statistic title="综合分" value={detail.composite.toFixed(1)} />
                    <Tag color={statusColor(detail.statusKey)} className="eff-dstat-tag">{detail.status}</Tag>
                  </Card>
                </Col>
              </Row>
              <div className="eff-share-note">
                <span>📣 综合分与六维评分在团队分享后对成员可见</span>
                <Button size="small" type="link" style={{ marginLeft: 'auto' }} onClick={() => openShare(detail)}>查看分享卡片</Button>
              </div>

              <div className="eff-drawer-sec">
                <div className="eff-drawer-sec-head">
                  <h4>任务处理过程 <span className="sub">最近一次代表性任务</span></h4>
                  <Tag color="blue">{detail.process.type}</Tag>
                </div>
                <div className="eff-task-box">
                  <div className="eff-task-title">{detail.process.title}{detail.process.id ? <span className="eff-task-meta"> · {detail.process.id}</span> : null}</div>
                  <div className="eff-task-meta">总耗时 {detail.process.total} · {detail.process.steps.length} 个步骤 · 来自本地任务执行记录{detail.process.steps.length > 5 ? ' · 步骤区可上下滚动' : ''}</div>
                  <div className="eff-timeline-scroll">
                    {detail.process.steps.length === 0 ? (
                      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无执行步骤记录" />
                    ) : (
                      <Timeline
                        className="eff-timeline-antd"
                        items={detail.process.steps.map((s) => ({
                          color: s.status === 'ok' ? 'green' : s.status === 'warn' ? 'orange' : s.status === 'fail' ? 'red' : 'gray',
                          content: (
                            <div className={`eff-t-step ${s.status}`}>
                              <div className="eff-t-head">
                                <b>{s.name}</b>
                                <span className="eff-t-time">{s.time}{s.dur && s.dur !== '—' ? ` · 用时 ${s.dur}` : ''}</span>
                                {s.status === 'warn' && <Tag color="orange" className="eff-mini-tag">需关注</Tag>}
                                {s.status === 'fail' && <Tag color="red" className="eff-mini-tag">失败/遗漏</Tag>}
                              </div>
                              {s.detail && <div className="eff-t-detail">{s.detail}</div>}
                              {s.tool && s.tool.length > 0 && (
                                <div className="eff-tool-chips">
                                  {s.tool.map((t, ti) => <Tag key={`${t}-${ti}`} className="eff-tool-tag">{t}</Tag>)}
                                </div>
                              )}
                            </div>
                          ),
                        }))}
                      />
                    )}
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
                        <Progress
                          percent={clampPercent(sc)}
                          showInfo={false}
                          size="small"
                          strokeColor={d.color}
                          className="eff-dim-progress"
                        />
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
                    <Tag color={detail.suggestionCount > detail.appliedCount ? 'blue' : 'green'}>
                      {detail.suggestionCount > detail.appliedCount ? `建议 ${detail.suggestionCount} 条` : '已全部采纳'}
                    </Tag>
                  )}
                </div>
                <div className="eff-opt-panel">
                  {scanning ? (
                    <>
                      <div className="eff-opt-intro">正在分析 <b>{detail.name}</b> 的任务过程、工具调用与测试行为…</div>
                      <div className="eff-opt-scanning"><LogoLoading inline size="xs" text="AI 检测执行过程中，请稍候…" /></div>
                    </>
                  ) : !detail.analyzed ? (
                    <>
                      <div className="eff-opt-intro">AI 将分析该智能体的任务时间线、上下文读取、工具调用与测试行为，找出可改进点并给出可执行的优化建议。</div>
                      <div className="eff-opt-btn-row">
                        <Button type="primary" loading={scanning} onClick={() => void startAnalyze()}>让 AI 检测执行过程</Button>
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
                          <List
                            className="eff-sugg-list"
                            split={false}
                            dataSource={detail.suggestions}
                            renderItem={(s) => {
                              const gain = DIMS.reduce((x, d) => x + (Number(s.delta?.[d.key]) || 0) * d.weight / 100, 0);
                              return (
                                <List.Item className="eff-sugg-item">
                                  <div className={`eff-sugg${s.applied ? ' done' : ''}`}>
                                    <div className="eff-sugg-top">
                                      <div className="eff-sugg-title">{s.applied ? '✅' : '💡'} {s.title}<Tag color="purple">{s.dimension}</Tag></div>
                                      <span className="eff-sugg-gain">{s.applied ? '已生效' : `预计综合分 +${gain.toFixed(1)}`}</span>
                                    </div>
                                    <p>{s.detail}</p>
                                    <div className="eff-sugg-actions">
                                      <span className="eff-sugg-applied">{s.applied ? '优化已应用到该智能体' : '来自 AI 执行过程检测'}</span>
                                      {s.applied ? <span className="eff-sugg-applied">✓ 已采纳</span> : (
                                        <Button size="small" type="primary" ghost loading={applying} onClick={() => void applyOne(s.id)}>采纳优化</Button>
                                      )}
                                    </div>
                                  </div>
                                </List.Item>
                              );
                            }}
                          />
                          {remaining.length > 0 ? (
                            <div className="eff-opt-btn-row" style={{ marginTop: 10 }}>
                              <Button type="primary" loading={applying} onClick={() => void applyAll()}>
                                {applying ? '应用中…' : `全部采纳（还可提升 ${totalGain.toFixed(1)} 分）`}
                              </Button>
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
      </Drawer>

      {/* 指标口径 */}
      <Modal
        open={metricOpen}
        onCancel={() => setMetricOpen(false)}
        title="指标口径说明"
        width={760}
        destroyOnHidden
        footer={<Button onClick={() => setMetricOpen(false)}>关闭</Button>}
        styles={{ body: { maxHeight: '64vh', overflowY: 'auto' } }}
      >
        <Typography.Paragraph type="secondary" className="eff-modal-desc">
          效能中心各项指标的统计口径与评分规则；实际数据来自本地任务与执行记录。
        </Typography.Paragraph>
        {METRICS.map(([title, desc]) => (
          <div key={title} className={`eff-metric-item${metricFocus && title.includes(metricFocus) ? ' focus' : ''}`}>
            <b>{title}</b>
            <p>{desc}</p>
          </div>
        ))}
      </Modal>

      {/* 团队分享预览 */}
      <Modal
        open={!!shareAgent}
        onCancel={() => setShareAgent(null)}
        title="团队分享卡片预览"
        width={560}
        destroyOnHidden
        footer={[
          <Button key="close" onClick={() => setShareAgent(null)}>关闭</Button>,
          <Button key="copy" type="primary" onClick={copyShareText}>复制分享文案</Button>,
        ]}
      >
        <Typography.Paragraph type="secondary" className="eff-modal-desc">
          分享到团队后，其他成员在技术组件中心可以看到该智能体的综合分与六维评分。
        </Typography.Paragraph>
        {shareAgent && <EfficiencyShareCard agent={shareAgent} />}
      </Modal>
    </div>
    </AntdThemeProvider>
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
          <h3>智能体体检 {running ? <Tag color="processing">体检中</Tag> : <Tag color="success">体检完成</Tag>}</h3>
          <p>逐个智能体分析执行过程、六维评分与优化建议，共 {total} 个智能体</p>
        </div>
        <Button type="text" shape="circle" onClick={onClose} aria-label="关闭" title="关闭">×</Button>
      </div>
      <div className="eff-drawer-body eff-check-body">
        <div className={`eff-check-progress${running ? ' running' : ''}`}>
          <div className="eff-check-progress-top">
            <span className="eff-check-progress-title">
              {running ? (
                <LogoLoading
                  inline
                  size="xs"
                  text={current ? `正在体检「${current.agent.name}」…` : `正在排队体检 ${completed}/${total}…`}
                />
              ) : (allDone ? `体检完成：${doneCount} 个成功${failCount ? `，${failCount} 个失败` : ''}` : '准备体检…')}
            </span>
            <b>{completed} / {total} · {percent}%</b>
          </div>
          <Progress
            percent={percent}
            showInfo={false}
            status={running ? 'active' : 'normal'}
            strokeColor={{ '0%': '#4c78e8', '100%': '#3ddc97' }}
            className="eff-check-progress-bar"
          />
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
                    <AgentAvatar agent={d} size={36} />
                    <div className="eff-check-result-name">
                      <b>{d.name}</b>
                      <span>{d.role}</span>
                    </div>
                    <div className="eff-check-result-score">
                      <b>{d.composite.toFixed(1)}</b>
                      <Tag color={statusColor(d.statusKey)}>{d.status}</Tag>
                    </div>
                  </div>
                  <div className="eff-check-dims">
                    {DIMS.map((dim) => {
                      const sc = d.scores[dim.key] ?? 0;
                      return (
                        <div key={dim.key} className="eff-check-dim" title={`${dim.label} ${sc}`}>
                          <span>{dim.label}</span>
                          <Progress percent={clampPercent(sc)} showInfo={false} size="small" strokeColor={dim.color} className="eff-check-dim-progress" />
                          <b style={{ color: sc < 60 ? 'var(--eff-warn-text)' : sc < 80 ? 'var(--eff-mid-text)' : undefined }}>{sc}</b>
                        </div>
                      );
                    })}
                  </div>
                  <div className="eff-check-result-foot">
                    <span className="eff-check-result-meta">
                      任务 {d.tasks} 个 · 平均 {d.avgDurationText || '—'} · {d.analyzed ? (d.analyzer === 'ai' ? 'AI 模型评估' : '本地规则评估') : '基线评分'} · 建议 {d.suggestions.length} 条{remaining ? `（${remaining} 条待采纳）` : d.suggestions.length ? '（已全部采纳）' : ''}
                    </span>
                    <Button
                      type="link"
                      size="small"
                      className="eff-check-result-link"
                      onClick={(e) => { e.stopPropagation(); onOpenAgent(it.agent.id); }}
                    >
                      查看详情并采纳 →
                    </Button>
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
                <AgentAvatar agent={it.agent} size={32} />
                <div className="eff-check-item-main">
                  <b>{it.agent.name}</b>
                  <span>{it.agent.role}</span>
                </div>
                <span className="eff-check-item-state">
                  {it.status === 'running' ? <LogoLoading inline size="xs" text="体检中…" /> : isErr ? <Tag color="error">体检失败</Tag> : <Tag>等待体检</Tag>}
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
