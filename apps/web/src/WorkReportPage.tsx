import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Flex,
  List,
  Segmented,
  Select,
  Space,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading } from './LogoLoading';
import {
  fetchAutoWorkReports,
  fetchCenterProjects,
  fetchCenterStatus,
  fetchWorkReports,
  type AutoWorkReport,
  type AutoWorkReports,
  type CenterProject,
  type CenterStatusData,
  type CenterWorkReport,
} from './api';

type Period = 'DAY' | 'WEEK' | 'MONTH' | 'YEAR';
const EMPTY_AUTO: AutoWorkReports = { day: [], week: [], month: [], year: [] };
const PERIOD_NAME: Record<Period, string> = { DAY: '日报', WEEK: '周报', MONTH: '月报', YEAR: '年报' };
const PERIOD_TABS: Array<[Period, string]> = [
  ['DAY', '日报'],
  ['WEEK', '周报'],
  ['MONTH', '月报'],
  ['YEAR', '年报'],
];
const MONTH_OPTIONS = [
  { value: 0, label: '全年' },
  ...Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: `${i + 1} 月` })),
];

function fmtDate(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtDateTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  return `${fmtDate(ts)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function weekLabel(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const start = new Date(d.getFullYear(), 0, 1);
  const day = Math.floor((d.getTime() - start.getTime()) / 86400000);
  const week = Math.floor((day + start.getDay() + 6) / 7) + 1;
  return `${d.getFullYear()} 年第 ${week} 周`;
}

function splitLines(text: string): string[] {
  return String(text ?? '')
    .split(/\r?\n/)
    .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim())
    .filter(Boolean);
}

function collectLines(reports: CenterWorkReport[], fields: Array<keyof CenterWorkReport>, limit = 60): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const sorted = [...reports].sort((a, b) => a.createTime - b.createTime);
  for (const r of sorted) {
    for (const f of fields) {
      for (const line of splitLines(String(r[f] ?? ''))) {
        if (seen.has(line)) continue;
        seen.add(line);
        out.push(line);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

interface SummaryEntry {
  id: string;
  who: string;
  project: string;
  time: number;
  summary: string;
  plan: string;
}

interface SummaryBlock {
  key: string;
  title: string;
  count: number;
  entries: SummaryEntry[];
  workLines: string[];
  nextLines: string[];
  issueLines: string[];
}

function buildSummaryBlocks(
  reports: CenterWorkReport[],
  mode: 'MONTH' | 'YEAR',
  projectName: (id: string) => string,
): SummaryBlock[] {
  const groups = new Map<string, CenterWorkReport[]>();
  for (const r of reports) {
    if (!r.createTime) continue;
    if (r.type && r.type !== 'DAY' && r.type !== 'WEEK') continue;
    const d = new Date(r.createTime);
    const key = mode === 'MONTH'
      ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
      : String(d.getFullYear());
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([key, list]) => {
      const sorted = [...list].sort((a, b) => a.createTime - b.createTime);
      const entries: SummaryEntry[] = [];
      for (const r of sorted) {
        const summary = mode === 'MONTH' ? r.monthSummary.trim() : (r.yearSummary || r.summary).trim();
        const plan = mode === 'MONTH' ? r.nextMonthPlan.trim() : (r.nextYearPlan || r.yearPlan || r.nextPlan).trim();
        if (!summary && !plan) continue;
        entries.push({
          id: `${r.id}:${mode}`,
          who: r.userName || '未知',
          project: projectName(r.businessId),
          time: r.createTime,
          summary,
          plan,
        });
      }
      const workLines = collectLines(sorted, ['workContent'], 80);
      const nextLines = collectLines(
        sorted,
        mode === 'MONTH'
          ? ['nextWorkContent', 'nextMonthPlan', 'nextPlan', 'summary']
          : ['nextWorkContent', 'nextMonthPlan', 'nextPlan', 'nextYearPlan'],
        50,
      );
      const issueLines = collectLines(sorted, ['issue'], 30);
      const title = mode === 'MONTH' ? `${key.slice(0, 4)} 年 ${Number(key.slice(5, 7))} 月` : `${key} 年`;
      return { key, title, count: sorted.length, entries, workLines, nextLines, issueLines };
    });
}

function LinesBlock({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div className="work-ant-section">
      <Typography.Text strong className="work-ant-section-title">{title}</Typography.Text>
      <List
        size="small"
        split={false}
        className="work-ant-lines"
        dataSource={lines}
        renderItem={(line) => <List.Item className="work-ant-line">{line}</List.Item>}
      />
    </div>
  );
}

function LoadingState({ text }: { text: string }) {
  return <LogoLoading text={text} className="work-ant-state" />;
}

function EmptyState({ description }: { description: ReactNode }) {
  return (
    <Flex className="work-ant-state work-ant-empty" justify="center">
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={<Typography.Text type="secondary">{description}</Typography.Text>}
      />
    </Flex>
  );
}

function WorkReportPageContent({ onToast }: { onToast: (msg: string) => void }) {
  const now = new Date();
  const [status, setStatus] = useState<CenterStatusData | null>(null);
  const [projects, setProjects] = useState<CenterProject[]>([]);
  const [initLoading, setInitLoading] = useState(true);
  const [dimension, setDimension] = useState<'personal' | 'project'>('personal');
  const [projectId, setProjectId] = useState('');
  const [period, setPeriod] = useState<Period>('DAY');
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(0);
  const [reports, setReports] = useState<CenterWorkReport[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [autoReports, setAutoReports] = useState<AutoWorkReports>(EMPTY_AUTO);
  const [autoLoading, setAutoLoading] = useState(false);

  const loadInit = useCallback(async () => {
    setInitLoading(true);
    setError('');
    try {
      const st = await fetchCenterStatus();
      setStatus(st);
      if (st.loggedIn) {
        try {
          const list = await fetchCenterProjects();
          setProjects(list);
          setProjectId((prev) => prev || list[0]?.id || '');
        } catch (e) {
          setProjects([]);
        }
      } else {
        setProjects([]);
      }
    } catch (e) {
      setStatus(null);
      setError(String((e as Error)?.message ?? e));
    } finally {
      setInitLoading(false);
    }
  }, []);

  useEffect(() => { void loadInit(); }, [loadInit]);

  const range = useMemo(() => {
    const start = new Date(year, month === 0 ? 0 : month - 1, 1, 0, 0, 0, 0).getTime();
    const end = month === 0
      ? new Date(year, 11, 31, 23, 59, 59, 999).getTime()
      : new Date(year, month, 0, 23, 59, 59, 999).getTime();
    return { start, end };
  }, [year, month]);

  useEffect(() => {
    if (!status?.loggedIn) {
      setReports([]);
      return;
    }
    if (dimension === 'project' && !projectId) {
      setReports([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError('');
    void fetchWorkReports({
      dimension,
      projectId: dimension === 'project' ? projectId : undefined,
      startTime: range.start,
      endTime: range.end,
    })
      .then((list) => { if (!cancelled) setReports(list); })
      .catch((e) => {
        if (!cancelled) {
          setError(String((e as Error)?.message ?? e));
          setReports([]);
        }
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [status?.loggedIn, dimension, projectId, range.start, range.end, reloadTick]);

  const projectMap = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects]);
  const projectName = useCallback((id: string) => projectMap.get(id) ?? (id ? `项目 #${id}` : ''), [projectMap]);

  // 根据本地任务自动生成工作内容（不依赖技术组件中心登录）
  useEffect(() => {
    let cancelled = false;
    const effDimension: 'personal' | 'project' = status?.loggedIn && dimension === 'project' ? 'project' : 'personal';
    const effProjectId = effDimension === 'project' ? projectId : '';
    if (effDimension === 'project' && !effProjectId) {
      setAutoReports(EMPTY_AUTO);
      setAutoLoading(false);
      return;
    }
    const title = effProjectId ? (projectMap.get(effProjectId) ?? '') : '';
    setAutoLoading(true);
    void fetchAutoWorkReports({
      dimension: effDimension,
      projectId: effProjectId || undefined,
      projectTitle: title || undefined,
      start: range.start,
      end: range.end,
      period,
    })
      .then((r) => { if (!cancelled) setAutoReports(r); })
      .catch(() => { if (!cancelled) setAutoReports(EMPTY_AUTO); })
      .finally(() => { if (!cancelled) setAutoLoading(false); });
    return () => { cancelled = true; };
  }, [status?.loggedIn, dimension, projectId, projectMap, range.start, range.end, period, reloadTick]);

  const dayReports = useMemo(
    () => reports.filter((r) => r.type === 'DAY').sort((a, b) => b.createTime - a.createTime),
    [reports],
  );
  const weekReports = useMemo(
    () => reports.filter((r) => r.type === 'WEEK').sort((a, b) => b.createTime - a.createTime),
    [reports],
  );
  const monthBlocks = useMemo(() => buildSummaryBlocks(reports, 'MONTH', projectName), [reports, projectName]);
  const yearBlocks = useMemo(() => buildSummaryBlocks(reports, 'YEAR', projectName), [reports, projectName]);

  const years = useMemo(() => {
    const set = new Set<number>([now.getFullYear(), year]);
    for (const r of reports) if (r.createTime) set.add(new Date(r.createTime).getFullYear());
    return [...set].sort((a, b) => b - a);
  }, [reports, year, now]);

  const autoCount = (p: Period) => autoReports.counts?.[p] ?? autoReports[p.toLowerCase() as 'day' | 'week' | 'month' | 'year'].length;
  const counts: Record<Period, number> = {
    DAY: dayReports.length + autoCount('DAY'),
    WEEK: weekReports.length + autoCount('WEEK'),
    MONTH: monthBlocks.length + autoCount('MONTH'),
    YEAR: yearBlocks.length + autoCount('YEAR'),
  };

  function refresh() {
    void loadInit();
    setReloadTick((t) => t + 1);
    onToast('已刷新工作内容');
  }

  function renderReportMeta(r: CenterWorkReport) {
    return (
      <Space size={8} wrap className="work-ant-meta">
        <Typography.Text type="secondary" className="work-meta-text">{fmtDateTime(r.createTime)}</Typography.Text>
        {r.type === 'WEEK' && (
          <Typography.Text type="secondary" className="work-meta-text">{weekLabel(r.createTime)}</Typography.Text>
        )}
        {projectName(r.businessId) && (
          <Tag color="blue" className="work-proj-tag">{projectName(r.businessId)}</Tag>
        )}
        {r.userName && (
          <Typography.Text type="secondary" className="work-meta-text">{r.userName}</Typography.Text>
        )}
      </Space>
    );
  }

  function renderDayCard(r: CenterWorkReport) {
    const work = splitLines(r.workContent);
    const next = splitLines(r.nextWorkContent);
    const issues = splitLines(r.issue);
    return (
      <Card
        key={r.id}
        size="small"
        className="work-ant-card"
        title={(
          <Flex align="center" gap={8} wrap>
            <Typography.Text strong className="work-card-title">{fmtDate(r.createTime)} 日报</Typography.Text>
            {renderReportMeta(r)}
          </Flex>
        )}
      >
        <LinesBlock title="已完成工作" lines={work} />
        <LinesBlock title="下一步计划" lines={next} />
        <LinesBlock title="遇到的问题" lines={issues} />
        {!work.length && !next.length && !issues.length && (
          <Typography.Text type="secondary" className="work-meta-text">（内容为空）</Typography.Text>
        )}
      </Card>
    );
  }

  function renderWeekCard(r: CenterWorkReport) {
    const work = splitLines(r.workContent);
    const next = splitLines(r.nextWorkContent);
    const issues = splitLines(r.issue);
    const extras: Array<[string, string]> = [
      ['月度总结', r.monthSummary],
      ['下月计划', r.nextMonthPlan],
      ['季度总结', r.summary],
      ['下季度计划', r.nextPlan],
      ['年度总结', r.yearSummary],
      ['下年计划', r.nextYearPlan || r.yearPlan],
    ];
    const filledExtras = extras.filter(([, v]) => v.trim());
    return (
      <Card
        key={r.id}
        size="small"
        className="work-ant-card"
        title={(
          <Flex align="center" gap={8} wrap>
            <Typography.Text strong className="work-card-title">{weekLabel(r.createTime)} 周报</Typography.Text>
            {renderReportMeta(r)}
          </Flex>
        )}
      >
        <LinesBlock title="本周工作内容" lines={work} />
        <LinesBlock title="下周工作计划" lines={next} />
        <LinesBlock title="遇到的问题" lines={issues} />
        {!work.length && !next.length && !issues.length && (
          <Typography.Text type="secondary" className="work-meta-text">（内容为空）</Typography.Text>
        )}
        {filledExtras.length > 0 && (
          <Collapse
            ghost
            size="small"
            className="work-ant-collapse"
            items={[{
              key: 'extra',
              label: '月度 / 季度 / 年度总结',
              children: filledExtras.map(([label, v]) => (
                <LinesBlock key={label} title={label} lines={splitLines(v)} />
              )),
            }]}
          />
        )}
      </Card>
    );
  }

  function renderAutoCard(r: AutoWorkReport) {
    const work = splitLines(r.workContent);
    const next = splitLines(r.nextWorkContent);
    const issues = splitLines(r.issue);
    return (
      <Card
        key={r.id}
        size="small"
        className="work-ant-card is-auto"
        title={(
          <Flex align="center" gap={8} wrap>
            <Typography.Text strong className="work-card-title">{r.label} {PERIOD_NAME[r.type]}</Typography.Text>
            <Tag color={r.ai ? 'blue' : 'default'} className="work-auto-tag">
              {r.ai ? 'AI 总结生成' : '规则汇总（AI 未启用）'}
            </Tag>
            <Space size={8} wrap>
              <Typography.Text type="secondary" className="work-meta-text">任务 {r.taskCount} 个</Typography.Text>
              <Typography.Text type="secondary" className="work-meta-text">完成 {r.completedCount}</Typography.Text>
              <Typography.Text type="secondary" className="work-meta-text">进行中/待处理 {r.openCount}</Typography.Text>
            </Space>
          </Flex>
        )}
      >
        <LinesBlock title="本期完成" lines={work} />
        <LinesBlock title="下一步 / 进行中" lines={next} />
        <LinesBlock title="问题与风险" lines={issues} />
        {!work.length && !next.length && !issues.length && (
          <Typography.Text type="secondary" className="work-meta-text">所选范围内没有任务</Typography.Text>
        )}
      </Card>
    );
  }

  function renderSummaryBlock(b: SummaryBlock, mode: 'MONTH' | 'YEAR') {
    const label = mode === 'MONTH' ? '月度总结' : '年度总结';
    const planLabel = mode === 'MONTH' ? '下月计划' : '下年计划';
    return (
      <Card
        key={b.key}
        size="small"
        className="work-ant-card"
        title={(
          <Flex align="center" gap={8} wrap>
            <Typography.Text strong className="work-card-title">{b.title} {label}</Typography.Text>
            <Typography.Text type="secondary" className="work-meta-text">共 {b.count} 份日报/周报</Typography.Text>
          </Flex>
        )}
      >
        {b.entries.length > 0 ? (
          <Flex vertical gap={10} className="work-summaries">
            {b.entries.map((e) => (
              <Card key={e.id} size="small" type="inner" className="work-summary-item">
                <Space size={8} wrap className="work-ant-meta">
                  <Typography.Text type="secondary" className="work-meta-text">{e.project || '个人'}</Typography.Text>
                  {e.who && <Typography.Text type="secondary" className="work-meta-text">{e.who}</Typography.Text>}
                  {e.time && <Typography.Text type="secondary" className="work-meta-text">{fmtDate(e.time)}</Typography.Text>}
                </Space>
                {e.summary && <LinesBlock title={label} lines={splitLines(e.summary)} />}
                {e.plan && <LinesBlock title={planLabel} lines={splitLines(e.plan)} />}
              </Card>
            ))}
          </Flex>
        ) : (
          <Typography.Text type="secondary" className="work-meta-text">
            未填写{label}，以下根据本{mode === 'MONTH' ? '月' : '年'}日报/周报内容自动汇总：
          </Typography.Text>
        )}
        <Collapse
          key={`${b.key}-${b.entries.length > 0 ? 'closed' : 'open'}`}
          ghost
          size="small"
          className="work-ant-collapse"
          defaultActiveKey={b.entries.length === 0 ? ['detail'] : []}
          items={[{
            key: 'detail',
            label: `工作内容明细汇总（${b.workLines.length} 条）`,
            children: (
              <>
                <LinesBlock title="工作内容" lines={b.workLines} />
                <LinesBlock title={mode === 'MONTH' ? '下一步 / 下月计划' : '下一步 / 计划'} lines={b.nextLines} />
                <LinesBlock title="遇到的问题" lines={b.issueLines} />
              </>
            ),
          }]}
        />
      </Card>
    );
  }

  function renderPeriodContent(loggedIn: boolean) {
    if (period === 'DAY') {
      const has = autoReports.day.length + (loggedIn ? dayReports.length : 0) > 0;
      if (!has) {
        return (
          <EmptyState
            description={loggedIn ? '该时间范围内没有日报，也没有可用于自动生成的任务。' : '所选时间范围内没有任务，暂无 AI 生成的日报'}
          />
        );
      }
      return (
        <>
          {autoReports.day.map(renderAutoCard)}
          {loggedIn ? dayReports.map(renderDayCard) : null}
        </>
      );
    }
    if (period === 'WEEK') {
      const has = autoReports.week.length + (loggedIn ? weekReports.length : 0) > 0;
      if (!has) {
        return (
          <EmptyState
            description={loggedIn ? '该时间范围内没有周报，也没有可用于自动生成的任务。' : '所选时间范围内没有任务，暂无 AI 生成的周报'}
          />
        );
      }
      return (
        <>
          {autoReports.week.map(renderAutoCard)}
          {loggedIn ? weekReports.map(renderWeekCard) : null}
        </>
      );
    }
    if (period === 'MONTH') {
      const has = autoReports.month.length + (loggedIn ? monthBlocks.length : 0) > 0;
      if (!has) {
        return (
          <EmptyState
            description={loggedIn ? '该时间范围内没有月报数据，也没有可用于自动生成的任务。' : '所选时间范围内没有任务，暂无 AI 生成的月报'}
          />
        );
      }
      return (
        <>
          {autoReports.month.map(renderAutoCard)}
          {loggedIn ? monthBlocks.map((b) => renderSummaryBlock(b, 'MONTH')) : null}
        </>
      );
    }
    const has = autoReports.year.length + (loggedIn ? yearBlocks.length : 0) > 0;
    if (!has) {
      return (
        <EmptyState
          description={loggedIn ? '该时间范围内没有年报数据，也没有可用于自动生成的任务。' : '所选时间范围内没有任务，暂无 AI 生成的年报'}
        />
      );
    }
    return (
      <>
        {autoReports.year.map(renderAutoCard)}
        {loggedIn ? yearBlocks.map((b) => renderSummaryBlock(b, 'YEAR')) : null}
      </>
    );
  }

  if (initLoading) {
    return (
      <div className="page work-page work-antd-page">
        <LoadingState text="正在连接技术组件中心…" />
      </div>
    );
  }

  const loggedIn = !!status?.loggedIn;
  const notLogged = !loggedIn;
  const busy = loading || autoLoading;

  let content: ReactNode = null;
  if (loggedIn && dimension === 'project' && projects.length === 0) {
    content = (
      <Flex className="work-ant-state work-ant-empty" justify="center">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={(
            <div className="work-ant-empty-copy">
              <Typography.Title level={5}>没有可选项目</Typography.Title>
              <Typography.Paragraph type="secondary">技术组件中心没有返回当前账号可见的项目。</Typography.Paragraph>
            </div>
          )}
        />
      </Flex>
    );
  } else if (autoLoading || (loggedIn && loading)) {
    content = <LoadingState text={autoLoading ? 'AI 正在总结工作内容…' : '正在拉取…'} />;
  } else if (!(loggedIn && error)) {
    content = renderPeriodContent(loggedIn);
  }

  return (
    <div className="page work-page work-antd-page">
      <Flex className="work-ant-head" align="center" justify="space-between" gap={16} wrap>
        <div>
          <Typography.Title level={4}>工作内容</Typography.Title>
          <Typography.Paragraph type="secondary" className="work-ant-head-desc">
            AI 根据任务自动总结生成日报、周报、月报、年报素材，并从技术组件中心拉取个人和参与项目的已填写报告。
            {status?.loggedIn && status.user?.realName ? ` 当前中心用户：${status.user.realName}` : ''}
          </Typography.Paragraph>
        </div>
        <Button
          icon={<ReloadOutlined />}
          loading={busy}
          disabled={initLoading}
          onClick={refresh}
        >
          刷新
        </Button>
      </Flex>

      <Card size="small" className="work-toolbar-ant">
        <Flex className="work-tool-row" align="center" gap={8} wrap>
          <Typography.Text type="secondary" className="work-filter-label">维度</Typography.Text>
          <Segmented
            className="work-dimension-seg"
            value={notLogged ? 'personal' : dimension}
            options={notLogged
              ? [{ label: '个人（本地任务）', value: 'personal' }]
              : [{ label: '个人', value: 'personal' }, { label: '参与项目', value: 'project' }]}
            onChange={(v) => {
              if (!notLogged) setDimension(v as 'personal' | 'project');
            }}
          />
          {loggedIn && dimension === 'project' && (
            <Select<string>
              className="work-project-select"
              aria-label="参与项目"
              value={projectId || undefined}
              placeholder={projects.length ? '请选择项目' : '暂无可选项目'}
              disabled={projects.length === 0}
              options={projects.map((p) => ({ value: p.id, label: p.title }))}
              onChange={(v) => setProjectId(v)}
            />
          )}
          <Typography.Text type="secondary" className="work-filter-label">时间</Typography.Text>
          <Select<number>
            className="work-year-select"
            aria-label="年份"
            value={year}
            options={years.map((y) => ({ value: y, label: `${y} 年` }))}
            onChange={(v) => setYear(v)}
          />
          <Select<number>
            className="work-month-select"
            aria-label="月份"
            value={month}
            options={MONTH_OPTIONS}
            onChange={(v) => setMonth(v)}
          />
        </Flex>
        <Flex className="work-tool-row" align="center" gap={10} wrap>
          <Tabs
            className="work-period-tabs"
            size="small"
            activeKey={period}
            onChange={(k) => setPeriod(k as Period)}
            items={PERIOD_TABS.map(([key, label]) => ({
              key,
              label: (
                <Space size={6}>
                  <span>{label}</span>
                  <Tag
                    className="work-period-count"
                    color={period === key ? 'processing' : 'default'}
                  >
                    {counts[key]}
                  </Tag>
                </Space>
              ),
            }))}
          />
        </Flex>
      </Card>

      {notLogged && (
        <Alert
          className="work-alert-ant"
          type="info"
          showIcon
          message="未登录技术组件中心"
          description="当前展示 AI 根据本地任务自动总结的工作内容；登录后可同时查看中心日报/周报并切换到参与项目维度。"
          action={<Button size="small" onClick={() => void loadInit()}>重新检测登录</Button>}
        />
      )}

      {loggedIn && error && <Alert className="work-alert-ant" type="error" showIcon message={error} />}
      {status?.error && <Alert className="work-alert-ant" type="error" showIcon message={status.error} />}
      {autoReports.aiError && (
        <Alert
          className="work-alert-ant"
          type="warning"
          showIcon
          message="AI 总结生成失败，已回退为规则汇总"
          description={autoReports.aiError}
        />
      )}

      <Flex vertical gap={12} className="work-list-ant">
        {content}
      </Flex>
    </div>
  );
}

export function WorkReportPage({ onToast }: { onToast: (msg: string) => void }) {
  return (
    <AntdThemeProvider>
      <WorkReportPageContent onToast={onToast} />
    </AntdThemeProvider>
  );
}
