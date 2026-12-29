import { useCallback, useEffect, useMemo, useState } from 'react';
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
    <div className="work-section">
      <div className="work-section-title">{title}</div>
      <div className="work-lines">
        {lines.map((line, i) => <div key={i} className="work-line">{line}</div>)}
      </div>
    </div>
  );
}

export function WorkReportPage({ onToast }: { onToast: (msg: string) => void }) {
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
      <div className="work-meta">
        <span>{fmtDateTime(r.createTime)}</span>
        {r.type === 'WEEK' && <span>{weekLabel(r.createTime)}</span>}
        {projectName(r.businessId) && <span className="work-proj">{projectName(r.businessId)}</span>}
        {r.userName && <span>{r.userName}</span>}
      </div>
    );
  }

  function renderDayCard(r: CenterWorkReport) {
    const work = splitLines(r.workContent);
    const next = splitLines(r.nextWorkContent);
    const issues = splitLines(r.issue);
    return (
      <div key={r.id} className="work-card">
        <div className="work-card-head">
          <b>{fmtDate(r.createTime)} 日报</b>
          {renderReportMeta(r)}
        </div>
        <LinesBlock title="已完成工作" lines={work} />
        <LinesBlock title="下一步计划" lines={next} />
        <LinesBlock title="遇到的问题" lines={issues} />
        {!work.length && !next.length && !issues.length && <div className="sub">（内容为空）</div>}
      </div>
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
    const hasExtras = extras.some(([, v]) => v.trim());
    return (
      <div key={r.id} className="work-card">
        <div className="work-card-head">
          <b>{weekLabel(r.createTime)} 周报</b>
          {renderReportMeta(r)}
        </div>
        <LinesBlock title="本周工作内容" lines={work} />
        <LinesBlock title="下周工作计划" lines={next} />
        <LinesBlock title="遇到的问题" lines={issues} />
        {!work.length && !next.length && !issues.length && <div className="sub">（内容为空）</div>}
        {hasExtras && (
          <details className="work-extra">
            <summary>月度 / 季度 / 年度总结</summary>
            {extras.filter(([, v]) => v.trim()).map(([label, v]) => (
              <LinesBlock key={label} title={label} lines={splitLines(v)} />
            ))}
          </details>
        )}
      </div>
    );
  }

  function renderAutoCard(r: AutoWorkReport) {
    const work = splitLines(r.workContent);
    const next = splitLines(r.nextWorkContent);
    const issues = splitLines(r.issue);
    return (
      <div key={r.id} className="work-card work-auto-card">
        <div className="work-card-head">
          <b>{r.label} {PERIOD_NAME[r.type]}</b>
          <span className="work-auto-tag">{r.ai ? 'AI 总结生成' : '规则汇总（AI 未启用）'}</span>
          <div className="work-meta">
            <span>任务 {r.taskCount} 个</span>
            <span>完成 {r.completedCount}</span>
            <span>进行中/待处理 {r.openCount}</span>
          </div>
        </div>
        <LinesBlock title="本期完成" lines={work} />
        <LinesBlock title="下一步 / 进行中" lines={next} />
        <LinesBlock title="问题与风险" lines={issues} />
        {!work.length && !next.length && !issues.length && <div className="sub">所选范围内没有任务</div>}
      </div>
    );
  }

  function renderAutoOnly(period: Period) {
    const list = period === 'DAY' ? autoReports.day
      : period === 'WEEK' ? autoReports.week
        : period === 'MONTH' ? autoReports.month
          : autoReports.year;
    if (autoLoading) return <div className="work-empty"><p>AI 正在总结工作内容…</p></div>;
    return list.length
      ? list.map(renderAutoCard)
      : <div className="work-empty"><p>所选时间范围内没有任务，暂无 AI 生成的{PERIOD_NAME[period]}</p></div>;
  }

  function renderSummaryBlock(b: SummaryBlock, mode: 'MONTH' | 'YEAR') {
    const label = mode === 'MONTH' ? '月度总结' : '年度总结';
    const planLabel = mode === 'MONTH' ? '下月计划' : '下年计划';
    return (
      <div key={b.key} className="work-card">
        <div className="work-card-head">
          <b>{b.title} {label}</b>
          <div className="work-meta"><span>共 {b.count} 份日报/周报</span></div>
        </div>
        {b.entries.length > 0 ? (
          <div className="work-summaries">
            {b.entries.map((e) => (
              <div key={e.id} className="work-summary-item">
                <div className="work-meta">
                  <span>{e.project || '个人'}</span>
                  {e.who && <span>{e.who}</span>}
                  {e.time && <span>{fmtDate(e.time)}</span>}
                </div>
                {e.summary && <LinesBlock title={label} lines={splitLines(e.summary)} />}
                {e.plan && <LinesBlock title={planLabel} lines={splitLines(e.plan)} />}
              </div>
            ))}
          </div>
        ) : (
          <div className="sub" style={{ marginTop: 6 }}>
            未填写{label}，以下根据本{mode === 'MONTH' ? '月' : '年'}日报/周报内容自动汇总：
          </div>
        )}
        <details className="work-extra" open={b.entries.length === 0}>
          <summary>工作内容明细汇总（{b.workLines.length} 条）</summary>
          <LinesBlock title="工作内容" lines={b.workLines} />
          <LinesBlock title={mode === 'MONTH' ? '下一步 / 下月计划' : '下一步 / 计划'} lines={b.nextLines} />
          <LinesBlock title="遇到的问题" lines={b.issueLines} />
        </details>
      </div>
    );
  }

  if (initLoading) {
    return <div className="page work-page"><div className="mt-empty">正在连接技术组件中心…</div></div>;
  }

  const notLogged = !status?.loggedIn;

  return (
    <div className="page work-page">
      <div className="page-head work-head">
        <div>
          <h2>工作内容</h2>
          <p>
            AI 根据任务自动总结生成日报、周报、月报、年报素材，并从技术组件中心拉取个人和参与项目的已填写报告。
            {status?.loggedIn && status.user?.realName ? ` 当前中心用户：${status.user.realName}` : ''}
          </p>
        </div>
        <button className="btn" disabled={initLoading || loading || autoLoading} onClick={refresh}>刷新</button>
      </div>

      {notLogged ? (
        <>
          <div className="work-toolbar">
            <div className="work-tool-row">
              <span className="work-label">维度</span>
              <div className="seg work-seg"><button className="on" type="button">个人（本地任务）</button></div>
              <span className="work-label">时间</span>
              <select className="input work-year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
                {years.map((y) => <option key={y} value={y}>{y} 年</option>)}
              </select>
              <select className="input work-month" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                <option value={0}>全年</option>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>{m} 月</option>
                ))}
              </select>
            </div>
            <div className="work-tool-row">
              <div className="work-period-tabs">
                {PERIOD_TABS.map(([key, label]) => (
                  <button
                    key={key}
                    className={`work-period-tab ${period === key ? 'on' : ''}`}
                    onClick={() => setPeriod(key)}
                  >
                    {label}
                    <span>{counts[key]}</span>
                  </button>
                ))}
              </div>
              {autoLoading && <span className="sub" style={{ margin: 0 }}>AI 正在总结工作内容…</span>}
            </div>
          </div>
          <div className="work-auto-notice">
            未登录技术组件中心：当前展示 AI 根据本地任务自动总结的工作内容；登录后可同时查看中心日报/周报并切换到参与项目维度。
            <button className="btn" onClick={() => void loadInit()}>重新检测登录</button>
          </div>
          {autoReports.aiError && (
            <div className="work-error">AI 总结生成失败，已回退为规则汇总：{autoReports.aiError}</div>
          )}
          <div className="work-list">{renderAutoOnly(period)}</div>
          {status?.error && <div className="work-error">{status.error}</div>}
        </>
      ) : (
        <>
          <div className="work-toolbar">
            <div className="work-tool-row">
              <span className="work-label">维度</span>
              <div className="seg work-seg">
                <button className={dimension === 'personal' ? 'on' : ''} onClick={() => setDimension('personal')}>个人</button>
                <button className={dimension === 'project' ? 'on' : ''} onClick={() => setDimension('project')}>参与项目</button>
              </div>
              {dimension === 'project' && (
                <select
                  className="input work-project-select"
                  value={projectId}
                  onChange={(e) => setProjectId(e.target.value)}
                >
                  {projects.length === 0 && <option value="">暂无可选项目</option>}
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                </select>
              )}
              <span className="work-label">时间</span>
              <select className="input work-year" value={year} onChange={(e) => setYear(Number(e.target.value))}>
                {years.map((y) => <option key={y} value={y}>{y} 年</option>)}
              </select>
              <select className="input work-month" value={month} onChange={(e) => setMonth(Number(e.target.value))}>
                <option value={0}>全年</option>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>{m} 月</option>
                ))}
              </select>
            </div>
            <div className="work-tool-row">
              <div className="work-period-tabs">
                {PERIOD_TABS.map(([key, label]) => (
                  <button
                    key={key}
                    className={`work-period-tab ${period === key ? 'on' : ''}`}
                    onClick={() => setPeriod(key)}
                  >
                    {label}
                    <span>{counts[key]}</span>
                  </button>
                ))}
              </div>
              {(loading || autoLoading) && <span className="sub" style={{ margin: 0 }}>{autoLoading ? 'AI 正在总结工作内容…' : '正在拉取…'}</span>}
            </div>
          </div>

          {error && <div className="work-error">{error}</div>}
          {autoReports.aiError && (
            <div className="work-error">AI 总结生成失败，已回退为规则汇总：{autoReports.aiError}</div>
          )}

          {dimension === 'project' && projects.length === 0 && (
            <div className="work-empty">
              <b>没有可选项目</b>
              <p>技术组件中心没有返回当前账号可见的项目。</p>
            </div>
          )}

          {!autoLoading && !loading && !error && !(dimension === 'project' && projects.length === 0) && (
            <div className="work-list">
              {period === 'DAY' && (
                (dayReports.length + autoReports.day.length) > 0
                  ? <>{autoReports.day.map(renderAutoCard)}{dayReports.map(renderDayCard)}</>
                  : <div className="work-empty"><p>该时间范围内没有日报，也没有可用于自动生成的任务。</p></div>
              )}
              {period === 'WEEK' && (
                (weekReports.length + autoReports.week.length) > 0
                  ? <>{autoReports.week.map(renderAutoCard)}{weekReports.map(renderWeekCard)}</>
                  : <div className="work-empty"><p>该时间范围内没有周报，也没有可用于自动生成的任务。</p></div>
              )}
              {period === 'MONTH' && (
                (monthBlocks.length + autoReports.month.length) > 0
                  ? <>{autoReports.month.map(renderAutoCard)}{monthBlocks.map((b) => renderSummaryBlock(b, 'MONTH'))}</>
                  : <div className="work-empty"><p>该时间范围内没有月报数据，也没有可用于自动生成的任务。</p></div>
              )}
              {period === 'YEAR' && (
                (yearBlocks.length + autoReports.year.length) > 0
                  ? <>{autoReports.year.map(renderAutoCard)}{yearBlocks.map((b) => renderSummaryBlock(b, 'YEAR'))}</>
                  : <div className="work-empty"><p>该时间范围内没有年报数据，也没有可用于自动生成的任务。</p></div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
