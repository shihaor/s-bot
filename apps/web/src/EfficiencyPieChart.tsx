import { useEffect, useRef, useState } from 'react';
import { Chart } from '@antv/g2';
import { Button, Empty } from 'antd';
import { getThemeMode, onThemeChange, resolveTheme, type ResolvedTheme } from './theme';

export interface EfficiencyPieItem {
  label: string;
  count: number;
}

interface Props {
  items: EfficiencyPieItem[];
  colors: Record<string, string>;
  ariaLabel?: string;
}

/**
 * 智能体任务分布环形图：基于 AntV G2 渲染，图例与中心汇总仍由页面内的 React 控件展示。
 * 画布 / 图例之间双向联动高亮与选中，并跟随系统深浅主题重绘。
 */
export default function EfficiencyPieChart({ items, colors, ariaLabel = '智能体任务分布饼图' }: Props) {
  const [theme, setTheme] = useState<ResolvedTheme>(() => resolveTheme(getThemeMode()));
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<Chart | null>(null);
  const hoverRef = useRef<string | null>(null);
  const focusRef = useRef<string | null>(null);

  useEffect(() => {
    const update = () => setTheme(resolveTheme(getThemeMode()));
    const off = onThemeChange(update);
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener?.('change', update);
    return () => {
      off();
      mq.removeEventListener?.('change', update);
    };
  }, []);

  const total = items.reduce((sum, it) => sum + it.count, 0);
  const dataKey = items.map((it) => `${it.label}:${it.count}`).join('|');
  const colorsKey = items.map((it) => colors[it.label] ?? '').join('|');

  // 数据变化（切换统计周期等）时清除已选中的分类
  useEffect(() => {
    focusRef.current = null;
    hoverRef.current = null;
    setFocus(null);
    setHover(null);
  }, [dataKey]);

  useEffect(() => {
    focusRef.current = focus;
  }, [focus]);

  useEffect(() => {
    hoverRef.current = hover;
  }, [hover]);

  function emitHighlight(label: string | null) {
    const chart = chartRef.current;
    if (!chart) return;
    if (label) {
      chart.emit('element:highlight', { nativeEvent: false, data: { data: { label } } });
    } else {
      chart.emit('element:unhighlight', { nativeEvent: false });
    }
  }

  function emitSelect(label: string | null) {
    const chart = chartRef.current;
    if (!chart) return;
    if (label) {
      chart.emit('element:select', { nativeEvent: false, data: { data: [{ label }] } });
    } else {
      chart.emit('element:unselect', { nativeEvent: false });
    }
  }

  useEffect(() => {
    const el = boxRef.current;
    if (!el || items.length === 0) return;
    const isDark = theme === 'dark';
    const chart = new Chart({
      container: el,
      autoFit: true,
      padding: 0,
      theme: isDark ? 'classicDark' : 'classic',
    });
    chartRef.current = chart;

    chart.coordinate({ type: 'theta', innerRadius: 0.68 });
    chart.data(items);
    chart
      .interval()
      .transform({ type: 'stackY' })
      .encode('y', 'count')
      .encode('color', 'label')
      .scale('color', {
        domain: items.map((it) => it.label),
        range: items.map((it) => colors[it.label] ?? '#5b8cff'),
      })
      .legend(false)
      .style({
        stroke: isDark ? '#0d141f' : '#ffffff',
        lineWidth: 2,
        radius: 5,
        cursor: 'pointer',
      })
      .state({
        active: { opacity: 1 },
        inactive: { opacity: 0.28 },
        selected: { lineWidth: 4, stroke: '#5b8cff' },
        unselected: {},
      })
      .tooltip({
        title: 'label',
        items: [{ field: 'count', name: '任务数', valueFormatter: (v) => `${v} 个` }],
      })
      .interaction('elementHighlight', { background: false, delay: 0 })
      .interaction('elementSelect', { single: true });

    // 画布悬停：同步高亮当前分类，并驱动中心汇总与图例联动
    chart.on('element:highlight', (e: any) => {
      if (!e?.nativeEvent) return;
      setHover(e?.data?.data?.label ?? null);
    });
    chart.on('element:unhighlight', (e: any) => {
      if (!e?.nativeEvent) return;
      setHover(null);
      // 鼠标离开画布后若仍有选中的分类，保持该分类高亮
      const selected = focusRef.current;
      if (selected) emitHighlight(selected);
    });
    // 画布点击：选中 / 取消选中某个分类
    chart.on('element:select', (e: any) => {
      if (!e?.nativeEvent) return;
      setFocus(e?.data?.data?.[0]?.label ?? null);
    });
    chart.on('element:unselect', (e: any) => {
      if (!e?.nativeEvent) return;
      setFocus(null);
    });

    void chart.render();

    return () => {
      chartRef.current = null;
      chart.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataKey, colorsKey, theme]);

  // 选中分类变化时同步画布高亮（鼠标悬停图例/画布时由悬停逻辑接管）
  useEffect(() => {
    if (!chartRef.current || hoverRef.current) return;
    emitHighlight(focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);

  function hoverLegend(label: string | null) {
    setHover(label);
    emitHighlight(label ?? focusRef.current);
  }

  function toggleFocus(label: string) {
    const next = focusRef.current === label ? null : label;
    focusRef.current = next;
    setFocus(next);
    emitSelect(next);
    if (!next) emitHighlight(null);
  }

  if (items.length === 0) {
    return (
      <div className="eff-pie-empty">
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选周期内还没有任务" />
      </div>
    );
  }

  const activeLabel = hover || focus;
  const activeItem = items.find((it) => it.label === activeLabel) ?? null;

  return (
    <div className="eff-pie-wrap">
      <div className="eff-pie-box">
        <div className="eff-pie-canvas" ref={boxRef} role="img" aria-label={ariaLabel} />
        <div className="eff-pie-center">
          <b>{activeItem ? activeItem.count : total}</b>
          <span>
            {activeItem
              ? `${activeItem.label} · ${(activeItem.count / total * 100).toFixed(1)}%`
              : '全部任务'}
          </span>
        </div>
      </div>
      <div className="eff-pie-legend">
        {items.map((item) => {
          const pct = total ? item.count / total * 100 : 0;
          const on = activeLabel === item.label;
          const color = colors[item.label] ?? '#5b8cff';
          return (
            <Button
              type="text"
              key={item.label}
              className={`eff-legend-row${on ? ' on' : ''}`}
              onMouseEnter={() => hoverLegend(item.label)}
              onMouseLeave={() => hoverLegend(null)}
              onFocus={() => hoverLegend(item.label)}
              onBlur={() => hoverLegend(null)}
              onClick={() => toggleFocus(item.label)}
              aria-pressed={focus === item.label}
            >
              <span className="eff-legend-dot" style={{ background: color }} />
              <span className="eff-legend-name">{item.label}</span>
              <span className="eff-legend-val">{item.count} 个</span>
              <span className="eff-legend-pct">{pct.toFixed(1)}%</span>
            </Button>
          );
        })}
      </div>
    </div>
  );
}
