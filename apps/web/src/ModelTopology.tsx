import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Button, Input, Segmented, Tooltip } from 'antd';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import type { TopologyData, TopologyNode } from './api';
import {
  fetchModelCapabilities, fetchTopology, probeModel, setDefaultModel,
  type ModelCapabilityReport,
} from './api';
import gitlabIcon from './icons/gitlab.svg';
import mattermostIcon from './icons/mattermost.svg';
import ragflowIcon from './icons/ragflow.svg';
import qwenIcon from './icons/qwen.svg';
import deepseekIcon from './icons/deepseek.svg';
import { LogoLoading } from './LogoLoading';

/**
 * 连接拓扑：以客户端为中心，展示设置面板里配置的各服务/模型连接情况。
 * 节点可拖动（位置存本地），悬浮看摘要，点击在右侧看详情。
 */

const ICONS: Record<string, string> = {
  gitlab: gitlabIcon,
  mattermost: mattermostIcon,
  ragflow: ragflowIcon,
  qwen: qwenIcon,
  deepseek: deepseekIcon,
};

const STATUS_TEXT: Record<TopologyNode['status'], string> = { online: '在线', warn: '待配置 / 异常', offline: '未连接' };
const KIND_TEXT: Record<TopologyNode['kind'], string> = { infra: '基础设施', model: '模型服务', service: '外部服务', data: '数据 / 知识库' };

/** ---------- 拓扑布局：按容量自动分列 + 防重叠 ---------- */

type TopoPos = { x: number; y: number; manual?: boolean };

const TOPO_POS_KEY = 'sbot.topo.pos.v4';
const TOPO_POS_LEGACY_KEY = 'sbot.topo.pos.v3';
/** 与 styles.css 中 .topo-node 的尺寸保持一致，布局计算用 */
const NODE_W = 168;
const NODE_H = 58;
const CORE_W = 176;
const CORE_H = 66;
const GAP_X = 12;
const GAP_Y = 10;
const CANVAS_PAD = 12;
const LAN_GAP = 14;

function nodeSize(id: string) {
  return id === 'client' ? { w: CORE_W, h: CORE_H } : { w: NODE_W, h: NODE_H };
}

function boxesOverlap(a: { x: number; y: number }, b: { x: number; y: number }, aw: number, ah: number, bw: number, bh: number) {
  return Math.abs(a.x - b.x) < (aw + bw) / 2 + 6 && Math.abs(a.y - b.y) < (ah + bh) / 2 + 6;
}

/** 分成若干列，列内数量尽量均衡（如 9 个节点分 2 列 → 5 + 4） */
function splitColumns<T>(items: T[], capacity: number): T[][] {
  if (!items.length) return [];
  const cols = Math.max(1, Math.ceil(items.length / capacity));
  const per = Math.ceil(items.length / cols);
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += per) out.push(items.slice(i, i + per));
  return out;
}

/** 默认布局：模型在右、服务在左、同事在下；每列放不下时自动开新列，保证间距 */
function computeAutoLayout(data: TopologyData, w: number, h: number): Record<string, { x: number; y: number }> {
  const out: Record<string, { x: number; y: number }> = {};
  const client = data.nodes.find((n) => n.id === 'client');
  const others = data.nodes.filter((n) => n.id !== 'client');
  const models = others.filter((n) => n.kind === 'model');
  const lan = others.find((n) => n.id === 'lan');
  const services = others.filter((n) => n.kind !== 'model' && n.id !== 'lan');

  const top = 14;
  const sideBottom = h - CANVAS_PAD - (lan ? NODE_H + LAN_GAP : 0) - 12;
  const availH = Math.max(NODE_H, sideBottom - top);
  const capacity = Math.max(1, Math.floor((availH + GAP_Y) / (NODE_H + GAP_Y)));

  const placeCols = (items: TopologyNode[], side: 'left' | 'right') => {
    const cols = splitColumns(items, capacity);
    cols.forEach((col, ci) => {
      const x = side === 'left'
        ? CANVAS_PAD + ci * (NODE_W + GAP_X) + NODE_W / 2
        : w - CANVAS_PAD - ci * (NODE_W + GAP_X) - NODE_W / 2;
      const k = col.length;
      if (!k) return;
      const rawGap = k > 1 ? (availH - k * NODE_H) / (k - 1) : 0;
      const gap = Math.max(GAP_Y, Math.min(rawGap, 26));
      const used = k * NODE_H + (k - 1) * gap;
      const start = top + (availH - used) / 2 + NODE_H / 2;
      col.forEach((n, i) => {
        out[n.id] = { x, y: start + i * (NODE_H + gap) };
      });
    });
    return cols.length;
  };

  const leftCols = placeCols(services, 'left');
  const rightCols = placeCols(models, 'right');
  const leftW = leftCols ? leftCols * NODE_W + (leftCols - 1) * GAP_X : 0;
  const rightW = rightCols ? rightCols * NODE_W + (rightCols - 1) * GAP_X : 0;
  const leftBound = CANVAS_PAD + leftW + (leftW ? 18 : 0);
  const rightBound = w - CANVAS_PAD - rightW - (rightW ? 18 : 0);
  const mid = (leftBound + rightBound) / 2;
  const cx = Math.min(w - CANVAS_PAD - CORE_W / 2, Math.max(CANVAS_PAD + CORE_W / 2, mid));
  if (client) out[client.id] = { x: cx, y: Math.max(CORE_H / 2 + 12, (top + sideBottom) / 2) };
  if (lan) out[lan.id] = { x: cx, y: h - CANVAS_PAD - NODE_H / 2 - 2 };
  return out;
}

interface LanPeer {
  id: string;
  name: string;
  role?: string;
  host: string;
  port: number;
  color?: string;
  initial?: string;
}

function Glyph({ icon }: { icon: string }) {
  if (ICONS[icon]) return <img className="topo-img" src={ICONS[icon]} alt="" />;
  const common = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  if (icon === 'client') {
    return <svg viewBox="0 0 24 24" {...common}><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4M7 9h10M7 12h6" /></svg>;
  }
  if (icon === 'engine') {
    return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="3" /><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M19 5l-2 2M7 17l-2 2" /></svg>;
  }
  if (icon === 'browser') {
    return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="9" /><path d="M3 9h18M3 15h18M12 3c2.5 2.6 3.8 5.7 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.7-3.8-9S9.5 5.6 12 3z" /></svg>;
  }
  if (icon === 'office') {
    return <svg viewBox="0 0 24 24" {...common}><path d="M14 3v5h5" /><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M9 13h6M9 17h4" /></svg>;
  }
  if (icon === 'jmeter') {
    return <svg viewBox="0 0 24 24" {...common}><path d="M4 19h16" /><path d="M7 16V10m5 6V5m5 11v-4" /><path d="m4 6 4-2 4 2 5-2 3 2" /></svg>;
  }
  if (icon === 'notice') {
    return <svg viewBox="0 0 24 24" {...common}><path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7" /><path d="M10.3 20a2 2 0 0 0 3.4 0" /></svg>;
  }
  if (icon === 'center') {
    return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="5" r="2.4" /><circle cx="5" cy="18" r="2.4" /><circle cx="19" cy="18" r="2.4" /><path d="M12 7.4v4m0 0-5 5m5-5 5 5" /></svg>;
  }
  if (icon === 'lan') {
    return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="2.2" /><circle cx="4" cy="6" r="1.8" /><circle cx="20" cy="6" r="1.8" /><circle cx="4" cy="18" r="1.8" /><circle cx="20" cy="18" r="1.8" /><path d="m5.6 7.2 4.6 3.6m8.2-3.6-4.6 3.6M5.6 16.8l4.6-3.6m8.2 3.6-4.6-3.6" /></svg>;
  }
  if (icon === 'seafile') {
    return <svg viewBox="0 0 24 24" {...common}><path d="M7 18h10a4 4 0 0 0 .6-7.96A6 6 0 0 0 6 9.5 4.5 4.5 0 0 0 7 18z" /><path d="M12 11v5m-2.2-2.2L12 16l2.2-2.2" /></svg>;
  }
  if (icon === 'penpot') {
    return <svg viewBox="0 0 24 24" {...common}><path d="M12 19l7-7 2 2-7 7-2-2z" /><path d="M18 13l-6-6" /><path d="M5 20l1.5-4.5L17 5a2.1 2.1 0 0 1 3 3L9.5 18.5 5 20z" /></svg>;
  }
  if (icon === 'plugin') {
    return <svg viewBox="0 0 24 24" {...common}><path d="M9 3.5a2 2 0 0 1 4 0V5h3.2a1.3 1.3 0 0 1 1.3 1.3V9h1.2a2 2 0 1 1 0 4h-1.2v3.2a1.3 1.3 0 0 1-1.3 1.3H13v1.5a2 2 0 1 1-4 0V17.5H6.3A1.3 1.3 0 0 1 5 16.2V13h1.2a2 2 0 1 0 0-4H5V6.3A1.3 1.3 0 0 1 6.3 5H9z" /></svg>;
  }
  return <svg viewBox="0 0 24 24" {...common}><path d="M12 2.6 14.5 9l6.5 2.4-6.5 2.4L12 20.4 9.5 13.8 3 11.4 9.5 9z" /><circle cx="12" cy="11.4" r="1.8" /></svg>;
}

interface TopoNodeCardProps {
  n: TopologyNode;
  x: number;
  y: number;
  selected: boolean;
  dim: boolean;
  onPointerDown: (e: ReactMouseEvent, n: TopologyNode) => void;
  onClick: (e: ReactMouseEvent, id: string) => void;
  onEnter: (e: ReactMouseEvent, n: TopologyNode) => void;
  onMove: (e: ReactMouseEvent) => void;
  onLeave: () => void;
}

/** 单个节点卡片：memo 后拖拽时只重渲染被拖的那个节点，其余节点跳过 */
const TopoNodeCard = memo(function TopoNodeCard({
  n, x, y, selected, dim, onPointerDown, onClick, onEnter, onMove, onLeave,
}: TopoNodeCardProps) {
  return (
    <div
      className={`topo-node ${n.status} ${n.id === 'client' ? 'core' : ''} ${selected ? 'sel' : ''} ${dim ? 'dim' : ''}`}
      style={{ left: x, top: y }}
      onPointerDown={(e) => onPointerDown(e, n)}
      onClick={(e) => onClick(e, n.id)}
      onMouseEnter={(e) => onEnter(e, n)}
      onMouseMove={onMove}
      onMouseLeave={onLeave}
    >
      <i className="topo-led" />
      <div className="topo-glyph"><Glyph icon={n.icon} /></div>
      <b>{n.name}</b>
      <div className="topo-node-subrow">
        <small>{n.sub}</small>
        {n.kind === 'model' && (() => {
          const c = n.meta.caps as { tools?: boolean; long?: boolean | null; format?: boolean | null; fast?: boolean } | null;
          if (!c) return null;
          const chips: Array<[string, string]> = [];
          if (c.tools) chips.push(['工具', 'good']);
          if (c.long) chips.push(['长文', 'good']);
          if (c.format) chips.push(['格式', 'good']);
          if (c.fast) chips.push(['快', 'good']);
          if (c.tools === false) chips.push(['无工具', 'bad']);
          if (chips.length === 0) return null;
          return (
            <span className="topo-caps-chips">
              {chips.slice(0, 3).map(([t, k]) => <i key={t} className={k}>{t}</i>)}
            </span>
          );
        })()}
      </div>
      {typeof n.meta.purpose === 'string' && n.meta.purpose ? (
        <p className="topo-node-purpose">{String(n.meta.purpose)}</p>
      ) : null}
    </div>
  );
});

export function ModelTopology({
  onToast,
  onOpenSettings,
  onOpenPlugins,
  onOpenPeer,
}: {
  onToast: (msg: string) => void;
  onOpenSettings?: () => void;
  onOpenPlugins?: () => void;
  onOpenPeer?: (peer: { id: string; name: string; role?: string; host: string; port: number; color?: string; initial?: string }) => void;
}) {
  const [data, setData] = useState<TopologyData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | TopologyNode['kind']>('all');
  const [query, setQuery] = useState('');
  const [peerQuery, setPeerQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pos, setPos] = useState<Record<string, TopoPos>>({});
  const [size, setSize] = useState({ w: 900, h: 560 });
  /** 点「重置布局」时自增，触发重新计算 */
  const [layoutEpoch, setLayoutEpoch] = useState(0);
  /** 悬浮摘要：只把节点存进 state，位置直接改 DOM，鼠标移动时不再触发整页重渲染 */
  const [tipNode, setTipNode] = useState<TopologyNode | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipPosRef = useRef({ x: 0, y: 0 });
  const [probing, setProbing] = useState<{ id: string; full: boolean } | null>(null);
  const [caps, setCaps] = useState<Record<string, ModelCapabilityReport | null>>({});
  const [capsLoading, setCapsLoading] = useState<string | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);
  /** onToast 每次父组件渲染都会变；用 ref 持有，避免 load 跟着变导致反复重新拉取拓扑 */
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const loadSeqRef = useRef(0);

  const load = useCallback(async (refresh = false) => {
    const seq = ++loadSeqRef.current;
    try {
      const d = await fetchTopology(refresh);
      // 只采纳最后一次请求的结果，避免慢请求覆盖新数据
      if (seq === loadSeqRef.current) setData(d);
    } catch (e) {
      if (seq === loadSeqRef.current) onToastRef.current(String((e as Error).message ?? e));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => { void load(true); }, [load]);

  // 定时刷新状态（拓扑是只读视图，20 秒一次足够）
  useEffect(() => {
    const timer = window.setInterval(() => { void load(true); }, 20000);
    return () => window.clearInterval(timer);
  }, [load]);

  // 画布尺寸
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const apply = () => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height) setSize({ w: Math.round(r.width), h: Math.round(r.height) });
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 默认布局：模型在右、服务在左、同事在下；放不下自动分列，用户手动拖过的位置保留
  useEffect(() => {
    if (!data) return;
    const auto = computeAutoLayout(data, size.w, size.h);
    const clamp = (id: string, p: { x: number; y: number }) => {
      const s = nodeSize(id);
      return {
        x: Math.min(size.w - s.w / 2 - 4, Math.max(s.w / 2 + 4, p.x)),
        y: Math.min(size.h - s.h / 2 - 4, Math.max(s.h / 2 + 4, p.y)),
      };
    };
    let stored: Record<string, TopoPos> = {};
    let legacy: Record<string, { x: number; y: number }> = {};
    try { stored = JSON.parse(localStorage.getItem(TOPO_POS_KEY) ?? '{}') ?? {}; } catch { stored = {}; }
    try { legacy = JSON.parse(localStorage.getItem(TOPO_POS_LEGACY_KEY) ?? '{}') ?? {}; } catch { legacy = {}; }

    const next: Record<string, TopoPos> = {};
    for (const n of data.nodes) {
      const p = auto[n.id];
      next[n.id] = p ? { x: p.x, y: p.y } : { x: size.w / 2, y: size.h / 2 };
    }
    const accepted: Record<string, { x: number; y: number }> = {};
    const tryManual = (id: string, p: { x: number; y: number }): boolean => {
      if (!data.nodes.some((n) => n.id === id) || accepted[id]) return false;
      const c = clamp(id, p);
      const cs = nodeSize(id);
      for (const [oid, op] of Object.entries(next)) {
        if (oid === id || accepted[oid]) continue;
        const os = nodeSize(oid);
        if (boxesOverlap(c, op, cs.w, cs.h, os.w, os.h)) return false;
      }
      for (const [oid, op] of Object.entries(accepted)) {
        const os = nodeSize(oid);
        if (boxesOverlap(c, op, cs.w, cs.h, os.w, os.h)) return false;
      }
      accepted[id] = c;
      next[id] = { ...c, manual: true };
      return true;
    };
    // 1) v4 手动位置：不碰撞才保留
    for (const [id, p] of Object.entries(stored)) {
      if (p?.manual && Number.isFinite(p.x) && Number.isFinite(p.y)) tryManual(id, p);
    }
    // 2) 旧版 v3 坐标：只保留不互相压叠的，迁移到 v4，其余回退新布局
    for (const [id, p] of Object.entries(legacy)) {
      if (Number.isFinite(p?.x) && Number.isFinite(p?.y) && !accepted[id]) {
        tryManual(id, p);
      }
    }
    if (Object.keys(legacy).length) {
      try {
        const manualOnly: Record<string, TopoPos> = {};
        for (const [id, p] of Object.entries(next)) if (p.manual) manualOnly[id] = p;
        localStorage.setItem(TOPO_POS_KEY, JSON.stringify(manualOnly));
        localStorage.removeItem(TOPO_POS_LEGACY_KEY);
      } catch { /* ignore */ }
    }
    // 位置没变就复用原对象，避免 20 秒轮询刷新时多一次整图重渲染
    setPos((prev) => {
      const ok = Object.keys(next).length === Object.keys(prev).length
        && Object.keys(next).every((id) => prev[id] && prev[id].x === next[id].x && prev[id].y === next[id].y && !!prev[id].manual === !!next[id].manual);
      return ok ? prev : next;
    });
  }, [data, size.w, size.h, layoutEpoch]);

  // 拖动
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      const el = canvasRef.current;
      if (!d || !el) return;
      const r = el.getBoundingClientRect();
      const ns = nodeSize(d.id);
      const x = Math.min(r.width - ns.w / 2 - 4, Math.max(ns.w / 2 + 4, e.clientX - r.left - d.dx));
      const y = Math.min(r.height - ns.h / 2 - 4, Math.max(ns.h / 2 + 4, e.clientY - r.top - d.dy));
      d.moved = true;
      setPos((prev) => ({ ...prev, [d.id]: { x, y, manual: true } }));
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      canvasRef.current?.classList.remove('is-dragging');
      if (!d) return;
      if (d.moved) {
        setPos((prev) => {
          try {
            const manualOnly: Record<string, TopoPos> = {};
            for (const [id, p] of Object.entries(prev)) if (p.manual) manualOnly[id] = p;
            localStorage.setItem(TOPO_POS_KEY, JSON.stringify(manualOnly));
          } catch { /* ignore */ }
          return prev;
        });
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, []);

  function resetLayout() {
    try {
      localStorage.removeItem(TOPO_POS_KEY);
      localStorage.removeItem(TOPO_POS_LEGACY_KEY);
    } catch { /* ignore */ }
    setLayoutEpoch((e) => e + 1);
    onToast('已重置拓扑布局');
  }

  // 稳定的事件回调：节点卡片 memo 依赖它们不随渲染变化
  const posRef = useRef(pos);
  posRef.current = pos;

  const onNodePointerDown = useCallback((e: ReactMouseEvent, n: TopologyNode) => {
    const el = canvasRef.current;
    const p = posRef.current[n.id];
    if (!el || !p) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    dragRef.current = { id: n.id, dx: e.clientX - r.left - p.x, dy: e.clientY - r.top - p.y, moved: false };
    el.classList.add('is-dragging');
  }, []);

  const onNodeClick = useCallback((e: ReactMouseEvent, id: string) => {
    e.stopPropagation();
    setSelectedId(id);
  }, []);

  const onNodeEnter = useCallback((e: ReactMouseEvent, n: TopologyNode) => {
    tipPosRef.current = { x: e.clientX, y: e.clientY };
    setTipNode(n);
  }, []);

  const onNodeMove = useCallback((e: ReactMouseEvent) => {
    tipPosRef.current = { x: e.clientX, y: e.clientY };
    const el = tipRef.current;
    if (!el) return;
    el.style.left = `${Math.min(e.clientX + 16, window.innerWidth - 280)}px`;
    el.style.top = `${Math.min(e.clientY + 12, window.innerHeight - 170)}px`;
  }, []);

  const onNodeLeave = useCallback(() => setTipNode(null), []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (data?.nodes ?? []).filter((n) => {
      if (filter !== 'all' && n.kind !== filter) return false;
      if (!q) return true;
      if (n.id === 'client') return true;
      return [n.name, n.sub, n.address, n.detail].filter(Boolean).join(' ').toLowerCase().includes(q);
    });
  }, [data, filter, query]);
  const selected = data?.nodes.find((n) => n.id === selectedId) ?? null;
  const client = data?.nodes.find((n) => n.id === 'client');

  const lanPeers: LanPeer[] = selected?.id === 'lan'
    ? ((selected.meta.peerList as LanPeer[] | undefined) ?? [])
    : [];
  const peerQ = peerQuery.trim().toLowerCase();
  const shownPeers = peerQ
    ? lanPeers.filter((p) => `${p.name} ${p.host} ${p.role ?? ''}`.toLowerCase().includes(peerQ))
    : lanPeers;

  // 数据流向：模型/数据类服务是「把数据送回客户端」，工具类基础设施是「客户端发起调用」；
  // 局域网同事是双向的。
  const directionOf = (n: TopologyNode): 'in' | 'out' | 'both' => {
    if (n.id === 'lan') return 'both';
    if (n.kind === 'model') return 'in';
    if (['ragflow', 'gitlab', 'mattermost', 'center', 'notice', 'seafile'].includes(n.id)) return 'in';
    return 'out';
  };

  async function probeModelNode(n: TopologyNode, full: boolean) {
    const id = String(n.meta.modelId ?? '');
    if (!id) return;
    setProbing({ id: n.id, full });
    try {
      const r = await probeModel(id, full);
      setCaps((prev) => ({ ...prev, [n.id]: r.report }));
      onToast(full
        ? `完整测评完成：延迟 ${r.latencyMs}ms，工具${r.toolsOk ? '可用' : '不可用'}，长文本${r.longContext?.ok ? '通过' : '未通过'}`
        : `快速测评完成：延迟 ${r.latencyMs}ms，工具调用${r.toolsOk ? '正常' : '不支持'}`);
      await load(true);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setProbing(null);
    }
  }

  // 选中模型节点时加载已保存的能力画像
  useEffect(() => {
    if (!selectedId || !selectedId.startsWith('model:')) return;
    if (caps[selectedId] !== undefined) return;
    const modelId = selectedId.slice('model:'.length);
    let cancelled = false;
    setCapsLoading(selectedId);
    fetchModelCapabilities(modelId)
      .then((r) => { if (!cancelled) setCaps((prev) => ({ ...prev, [selectedId]: r })); })
      .catch(() => { if (!cancelled) setCaps((prev) => ({ ...prev, [selectedId]: null })); })
      .finally(() => { if (!cancelled) setCapsLoading(null); });
    return () => { cancelled = true; };
  }, [selectedId, caps]);

  async function makeDefault(n: TopologyNode) {
    const id = String(n.meta.modelId ?? '');
    if (!id) return;
    try {
      await setDefaultModel(id);
      onToast('已设为默认模型');
      await load(true);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  return (
    <AntdThemeProvider>
    <div className="page topo-page">
      <div className="topo-head">
        <div>
          <h2>连接拓扑</h2>
          <p>
            客户端根据设置面板的连接情况实时展示
            {data ? ` · ${data.summary.online} 在线 / ${data.summary.warn} 待处理 / ${data.summary.offline} 未连接` : ''}
          </p>
        </div>
        <div className="topo-tools">
          <Input
            className="topo-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索节点（名称 / 地址）"
            prefix={<SearchOutlined />}
            allowClear
          />
          <Segmented
            size="small"
            value={filter}
            onChange={(v) => setFilter(v as typeof filter)}
            options={(['all', 'model', 'service', 'data', 'infra'] as const).map((k) => ({
              label: k === 'all' ? '全部' : KIND_TEXT[k],
              value: k,
            }))}
          />
          <Tooltip title="恢复自动排布（清除手动拖拽位置）">
            <Button size="small" onClick={resetLayout}>重置布局</Button>
          </Tooltip>
          <Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load(true)}>
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </div>
      </div>

      <div className="topo-layout">
        <div className="topo-canvas" ref={canvasRef} onClick={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
          <div className="topo-grid" />
          <div className="topo-hint">拖拽节点可调整位置 · 悬浮看摘要 · 点击看详情；光带方向：模型/数据服务 → 客户端，工具类由客户端发起；绿色连线为 Seafile → RAGFlow 文件同步</div>
          {loading && !data && <LogoLoading className="topo-loading" text="正在读取各服务连接状态…" />}
          <svg className="topo-links" width={size.w} height={size.h}>
            <defs>
              <marker id="topo-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#7fb6e8" />
              </marker>
              <marker id="topo-rel-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#3ddc97" />
              </marker>
            </defs>
            {client && pos.client && visible.filter((n) => n.id !== 'client').map((n) => {
              const a = pos.client!;
              const b = pos[n.id];
              if (!b) return null;
              const mx = (a.x + b.x) / 2;
              const out = `M ${a.x} ${a.y} C ${mx} ${a.y}, ${mx} ${b.y}, ${b.x} ${b.y}`;
              const back = `M ${b.x} ${b.y} C ${mx} ${b.y}, ${mx} ${a.y}, ${a.x} ${a.y}`;
              const dir = directionOf(n);
              const dim = selectedId && n.id !== selectedId ? ' dim' : '';
              const main = dir === 'in' ? back : out;
              return (
                <g key={n.id}>
                  <path
                    className={`topo-edge ${n.status}${dim}`}
                    d={main}
                    markerEnd={n.status === 'online' ? 'url(#topo-arrow)' : undefined}
                  />
                  {n.status === 'online' && <path className={`topo-flow ${dir}${dim}`} d={main} />}
                  {dir === 'both' && <path className={`topo-edge ${n.status} in${dim}`} d={back} />}
                </g>
              );
            })}
            {(data?.relations ?? []).map((rel, i) => {
              const a = pos[rel.from];
              const b = pos[rel.to];
              if (!a || !b) return null;
              if (!visible.some((n) => n.id === rel.from) || !visible.some((n) => n.id === rel.to)) return null;
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const len = Math.hypot(dx, dy) || 1;
              const off = Math.min(60, len * 0.18);
              const cx = (a.x + b.x) / 2 - (dy / len) * off;
              const cy = (a.y + b.y) / 2 + (dx / len) * off;
              const path = `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
              const lx = (a.x + 2 * cx + b.x) / 4;
              const ly = (a.y + 2 * cy + b.y) / 4;
              return (
                <g key={`rel-${i}`} className="topo-relation">
                  <path className="topo-edge relation" d={path} markerEnd="url(#topo-rel-arrow)" />
                  <path className="topo-flow relation" d={path} />
                  <text className="topo-rel-label" x={lx} y={ly - 8} textAnchor="middle">{rel.label ?? '关联'}</text>
                </g>
              );
            })}
          </svg>

          {visible.map((n) => {
            const p = pos[n.id];
            if (!p) return null;
            return (
              <TopoNodeCard
                key={n.id}
                n={n}
                x={p.x}
                y={p.y}
                selected={selectedId === n.id}
                dim={!!selectedId && n.id !== selectedId}
                onPointerDown={onNodePointerDown}
                onClick={onNodeClick}
                onEnter={onNodeEnter}
                onMove={onNodeMove}
                onLeave={onNodeLeave}
              />
            );
          })}

          {tipNode && (
            <div
              ref={tipRef}
              className="topo-tip"
              style={{
                left: Math.min(tipPosRef.current.x + 16, window.innerWidth - 280),
                top: Math.min(tipPosRef.current.y + 12, window.innerHeight - 170),
              }}
            >
              <strong>{tipNode.name}</strong>
              <p>{tipNode.detail}</p>
              <span className={`topo-status ${tipNode.status}`}>● {STATUS_TEXT[tipNode.status]}</span>
              {tipNode.address && <em>{tipNode.address}</em>}
            </div>
          )}
        </div>

        <aside className="topo-side">
          {!selected ? (
            <div className="mt-empty">选择一个节点查看详情</div>
          ) : (
            <>
              <div className="topo-side-head">
                <div className={`topo-side-icon ${selected.status}`}><Glyph icon={selected.icon} /></div>
                <div>
                  <h3>{selected.name}</h3>
                  <p>{selected.sub} · {KIND_TEXT[selected.kind]}</p>
                </div>
              </div>
              <div className="topo-kv"><span>状态</span><b className={`topo-status ${selected.status}`}>● {STATUS_TEXT[selected.status]}</b></div>
              {selected.address && <div className="topo-kv"><span>地址</span><b title={selected.address}>{selected.address}</b></div>}
              <div className="topo-desc">{selected.detail}</div>
              {(() => {
                const about = selected.meta.about as { role?: string; what?: string; why?: string; form?: string } | undefined;
                if (!about) return null;
                return (
                  <div className="topo-about">
                    {about.role && <div className="topo-about-role">在 S-BOT 里：{about.role}</div>}
                    <div><span>是什么</span><p>{about.what}</p></div>
                    <div><span>为什么需要</span><p>{about.why}</p></div>
                    <div><span>存在形式</span><p>{about.form}</p></div>
                  </div>
                );
              })()}
              {selected.id === 'lan' && (
                <div className="topo-peer-wrap">
                  <div className="topo-peer-head">
                    <span>在线同事 {lanPeers.length} 人</span>
                    {lanPeers.length > 6 && (
                      <Input
                        size="small"
                        className="topo-peer-search"
                        value={peerQuery}
                        onChange={(e) => setPeerQuery(e.target.value)}
                        placeholder="搜索同事 / IP"
                        prefix={<SearchOutlined />}
                        allowClear
                      />
                    )}
                  </div>
                  <div className="topo-peers">
                    {lanPeers.length === 0 ? (
                      <div className="sub">暂时没有发现同事，可以在左侧「找同事」里手动添加 IP。</div>
                    ) : shownPeers.length === 0 ? (
                      <div className="sub">没有匹配的同事。</div>
                    ) : (
                      shownPeers.map((p) => (
                        <div key={p.id} className="topo-peer">
                          <div className="topo-peer-main">
                            <div className="nm">{p.name}</div>
                            <div className="ip">{p.host}:{p.port}{p.role ? ` · ${p.role}` : ''}</div>
                          </div>
                          <Button size="small" onClick={() => onOpenPeer?.(p)}>去聊天</Button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
              {selected.kind === 'model' && (() => {
                const report = caps[selected.id] ?? null;
                const loadingCaps = capsLoading === selected.id;
                const isProbing = probing?.id === selected.id;
                const intro = report?.caps?.selfIntro;
                const extraCan = intro?.can ?? [];
                const extraCannot = intro?.cannot ?? [];
                const when = report?.probedAt
                  ? new Date(report.probedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
                  : '';
                const sourceTag = (s: string) => <em className={`cap-src ${s === '实测' ? 'real' : s === '自述' ? 'self' : 'guess'}`}>{s}</em>;
                return (
                  <>
                    <div className="topo-kv"><span>模型</span><b>{String(selected.meta.model ?? '')}</b></div>
                    <div className="topo-kv"><span>今日用量</span><b>{Number(selected.meta.todayTokens ?? 0).toLocaleString()} tok</b></div>
                    <div className="topo-kv"><span>今日成本</span><b>${Number(selected.meta.todayCost ?? 0).toFixed(4)}</b></div>
                    <div className="topo-kv"><span>延迟</span><b>{report?.latencyMs ? `${report.latencyMs}ms` : selected.meta.latencyMs ? `${selected.meta.latencyMs}ms` : '未测评'}</b></div>
                    <div className="topo-actions">
                      <Button disabled={!!isProbing} loading={isProbing && !probing?.full} onClick={() => void probeModelNode(selected, false)}>
                        {isProbing && !probing?.full ? '测评中…' : '快速测评'}
                      </Button>
                      <Button type="primary" disabled={!!isProbing} loading={isProbing && !!probing?.full} onClick={() => void probeModelNode(selected, true)}>
                        {isProbing && probing?.full ? '完整测评中…' : '完整测评'}
                      </Button>
                      {selected.meta.isDefault !== true && <Button onClick={() => void makeDefault(selected)}>设为默认</Button>}
                    </div>

                    {loadingCaps && <LogoLoading inline size="xs" text="正在读取能力画像…" />}
                    {!loadingCaps && !report?.probedAt && (
                      <div className="topo-caps-empty">
                        还没测评过。点「完整测评」会用几轮小对话测出：能不能调工具、能不能读长文本、能不能按格式输出，以及模型自述的强项和短板。
                      </div>
                    )}

                    {report?.probedAt && (
                      <div className="topo-caps">
                        <div className="topo-caps-block">
                          <h4>它是什么</h4>
                          <p className="about">{intro?.about || `${report.model}，接入 ${report.host}`}</p>
                          <div className="topo-caps-meta">
                            <span>{report.host}</span>
                            <span>上下文 {report.contextWindow ? `${report.contextWindow.toLocaleString()} tok` : '未知'}</span>
                            {report.isDefault && <span className="ok">默认模型</span>}
                            <span>{report.full ? '完整测评' : '快速测评'} · {when}</span>
                          </div>
                        </div>

                        <div className="topo-caps-block">
                          <h4>能干什么</h4>
                          {report.strengths.length === 0 && extraCan.length === 0 ? (
                            <p className="sub">暂未测出明确强项。</p>
                          ) : (
                            <ul className="cap-list good">
                              {report.strengths.map((s) => (
                                <li key={s.key}><b>{s.label}</b>{sourceTag(s.source)}<span>{s.detail}</span></li>
                              ))}
                              {extraCan.length > 0 && (
                                <li>
                                  <b>自述能力</b>{sourceTag('自述')}
                                  <ol className="cap-num">
                                    {extraCan.map((s, i) => <li key={`self-can-${i}`}>{s}</li>)}
                                  </ol>
                                </li>
                              )}
                            </ul>
                          )}
                        </div>

                        <div className="topo-caps-block">
                          <h4>不能干什么</h4>
                          {report.limits.length === 0 && extraCannot.length === 0 ? (
                            <p className="sub">没发现明确短板（未覆盖的能力仍需自己判断）。</p>
                          ) : (
                            <ul className="cap-list bad">
                              {report.limits.map((s) => (
                                <li key={s.key}><b>{s.label}</b>{sourceTag(s.source)}<span>{s.detail}</span></li>
                              ))}
                              {extraCannot.length > 0 && (
                                <li>
                                  <b>自述短板</b>{sourceTag('自述')}
                                  <ol className="cap-num">
                                    {extraCannot.map((s, i) => <li key={`self-cannot-${i}`}>{s}</li>)}
                                  </ol>
                                </li>
                              )}
                            </ul>
                          )}
                        </div>

                        <div className="topo-caps-block">
                          <h4>适合的任务</h4>
                          <div className="cap-tasks">
                            {report.tasks.map((t) => (
                              <div key={t.label} className={`cap-task ${t.fit}`}>
                                <i>{t.fit === 'good' ? '✓' : t.fit === 'bad' ? '✕' : '?'}</i>
                                <div><b>{t.label}</b><span>{t.why}</span></div>
                              </div>
                            ))}
                          </div>
                        </div>

                        {!report.full && (
                          <p className="sub">这是快速测评结果；点「完整测评」可补上长文本、格式遵循和模型自述。</p>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
              {selected.kind !== 'model' && (selected.id.startsWith('plugin:') ? onOpenPlugins : onOpenSettings) && (
                <div className="topo-actions">
                  {selected.id.startsWith('plugin:') ? (
                    <Button onClick={onOpenPlugins}>去插件面板配置</Button>
                  ) : (
                    <Button onClick={onOpenSettings}>去设置</Button>
                  )}
                </div>
              )}
            </>
          )}
          <div className="topo-legend">
            <span><i className="online" />在线</span>
            <span><i className="warn" />待配置 / 异常</span>
            <span><i className="offline" />未连接</span>
          </div>
        </aside>
      </div>
    </div>
    </AntdThemeProvider>
  );
}
