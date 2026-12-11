import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TopologyData, TopologyNode } from './api';
import { fetchTopology, probeModel, setDefaultModel } from './api';
import gitlabIcon from './icons/gitlab.svg';
import mattermostIcon from './icons/mattermost.svg';
import ragflowIcon from './icons/ragflow.svg';
import qwenIcon from './icons/qwen.svg';
import deepseekIcon from './icons/deepseek.svg';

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
  if (icon === 'center') {
    return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="5" r="2.4" /><circle cx="5" cy="18" r="2.4" /><circle cx="19" cy="18" r="2.4" /><path d="M12 7.4v4m0 0-5 5m5-5 5 5" /></svg>;
  }
  if (icon === 'lan') {
    return <svg viewBox="0 0 24 24" {...common}><circle cx="12" cy="12" r="2.2" /><circle cx="4" cy="6" r="1.8" /><circle cx="20" cy="6" r="1.8" /><circle cx="4" cy="18" r="1.8" /><circle cx="20" cy="18" r="1.8" /><path d="m5.6 7.2 4.6 3.6m8.2-3.6-4.6 3.6M5.6 16.8l4.6-3.6m8.2 3.6-4.6-3.6" /></svg>;
  }
  return <svg viewBox="0 0 24 24" {...common}><path d="M12 2.6 14.5 9l6.5 2.4-6.5 2.4L12 20.4 9.5 13.8 3 11.4 9.5 9z" /><circle cx="12" cy="11.4" r="1.8" /></svg>;
}

export function ModelTopology({
  onToast,
  onOpenSettings,
  onOpenPeer,
}: {
  onToast: (msg: string) => void;
  onOpenSettings?: () => void;
  onOpenPeer?: (peer: { id: string; name: string; role?: string; host: string; port: number; color?: string; initial?: string }) => void;
}) {
  const [data, setData] = useState<TopologyData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'all' | TopologyNode['kind']>('all');
  const [query, setQuery] = useState('');
  const [peerQuery, setPeerQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({});
  const [size, setSize] = useState({ w: 900, h: 560 });
  const [tip, setTip] = useState<{ x: number; y: number; node: TopologyNode } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);

  const load = useCallback(async (refresh = false) => {
    try {
      const d = await fetchTopology(refresh);
      setData(d);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, [onToast]);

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

  // 默认布局：模型在客户端左边、其他服务在右边、同事在下边；用户拖过的用本地缓存
  useEffect(() => {
    if (!data) return;
    let saved: Record<string, { x: number; y: number }> = {};
    try { saved = JSON.parse(localStorage.getItem('sbot.topo.pos.v2') ?? '{}'); } catch { saved = {}; }
    const next: Record<string, { x: number; y: number }> = {};
    const others = data.nodes.filter((n) => n.id !== 'client');
    const models = others.filter((n) => n.kind === 'model');
    const services = others.filter((n) => n.kind !== 'model' && n.id !== 'lan');
    const lanNode = others.find((n) => n.id === 'lan');
    const place = (n: TopologyNode, x: number, y: number) => {
      const s = saved[n.id];
      if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) {
        next[n.id] = { x: Math.min(size.w - 60, Math.max(60, s.x)), y: Math.min(size.h - 50, Math.max(50, s.y)) };
      } else {
        next[n.id] = { x, y };
      }
    };
    const client = data.nodes.find((n) => n.id === 'client');
    if (client) place(client, size.w * 0.5, size.h * 0.44);
    models.forEach((n, i) => place(n, size.w * 0.84, size.h * ((i + 1) / (models.length + 1))));
    services.forEach((n, i) => place(n, size.w * 0.16, size.h * ((i + 1) / (services.length + 1))));
    if (lanNode) place(lanNode, size.w * 0.5, size.h * 0.87);
    setPos(next);
  }, [data, size.w, size.h]);

  // 拖动
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = dragRef.current;
      const el = canvasRef.current;
      if (!d || !el) return;
      const r = el.getBoundingClientRect();
      const x = Math.min(r.width - 40, Math.max(40, e.clientX - r.left - d.dx));
      const y = Math.min(r.height - 30, Math.max(30, e.clientY - r.top - d.dy));
      d.moved = true;
      setPos((prev) => ({ ...prev, [d.id]: { x, y } }));
    };
    const up = () => {
      const d = dragRef.current;
      dragRef.current = null;
      if (!d) return;
      if (d.moved) {
        setPos((prev) => {
          try { localStorage.setItem('sbot.topo.pos.v2', JSON.stringify(prev)); } catch { /* ignore */ }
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
    if (['ragflow', 'gitlab', 'mattermost', 'center'].includes(n.id)) return 'in';
    return 'out';
  };

  async function probeModelNode(n: TopologyNode) {
    const id = String(n.meta.modelId ?? '');
    if (!id) return;
    setBusy(n.id);
    try {
      const r = await probeModel(id);
      onToast(`测评完成：${r.latencyMs}ms，工具调用${r.toolsOk ? '正常' : '不支持'}`);
      await load(true);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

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
          <input className="topo-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索节点（名称 / 地址）" />
          {(['all', 'model', 'service', 'data', 'infra'] as const).map((k) => (
            <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>
              {k === 'all' ? '全部' : KIND_TEXT[k]}
            </button>
          ))}
          <button className="topo-refresh" disabled={loading} onClick={() => void load(true)}>{loading ? '刷新中…' : '刷新'}</button>
        </div>
      </div>

      <div className="topo-layout">
        <div className="topo-canvas" ref={canvasRef} onClick={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}>
          <div className="topo-grid" />
          <div className="topo-hint">拖拽节点可调整位置 · 悬浮看摘要 · 点击看详情；光带方向：模型/数据服务 → 客户端，工具类由客户端发起</div>
          <svg className="topo-links" width={size.w} height={size.h}>
            <defs>
              <marker id="topo-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 0 L 10 5 L 0 10 z" fill="#7fb6e8" />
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
          </svg>

          {visible.map((n) => {
            const p = pos[n.id];
            if (!p) return null;
            return (
              <div
                key={n.id}
                className={`topo-node ${n.status} ${n.id === 'client' ? 'core' : ''} ${selectedId === n.id ? 'sel' : ''} ${selectedId && n.id !== selectedId ? 'dim' : ''}`}
                style={{ left: p.x, top: p.y }}
                onPointerDown={(e) => {
                  const el = canvasRef.current;
                  if (!el) return;
                  e.preventDefault();
                  const r = el.getBoundingClientRect();
                  dragRef.current = { id: n.id, dx: e.clientX - r.left - p.x, dy: e.clientY - r.top - p.y, moved: false };
                }}
                onClick={(e) => { e.stopPropagation(); setSelectedId(n.id); }}
                onMouseEnter={(e) => setTip({ x: e.clientX, y: e.clientY, node: n })}
                onMouseMove={(e) => setTip((prev) => (prev?.node.id === n.id ? { ...prev, x: e.clientX, y: e.clientY } : prev))}
                onMouseLeave={() => setTip(null)}
              >
                <i className="topo-led" />
                <div className="topo-glyph"><Glyph icon={n.icon} /></div>
                <b>{n.name}</b>
                <small>{n.sub}</small>
              </div>
            );
          })}

          {tip && (
            <div className="topo-tip" style={{ left: Math.min(tip.x + 16, window.innerWidth - 280), top: Math.min(tip.y + 12, window.innerHeight - 170) }}>
              <strong>{tip.node.name}</strong>
              <p>{tip.node.detail}</p>
              <span className={`topo-status ${tip.node.status}`}>● {STATUS_TEXT[tip.node.status]}</span>
              {tip.node.address && <em>{tip.node.address}</em>}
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
              {selected.id === 'lan' && (
                <div className="topo-peer-wrap">
                  <div className="topo-peer-head">
                    <span>在线同事 {lanPeers.length} 人</span>
                    {lanPeers.length > 6 && (
                      <input
                        className="topo-peer-search"
                        value={peerQuery}
                        onChange={(e) => setPeerQuery(e.target.value)}
                        placeholder="搜索同事 / IP"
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
                          <button className="btn" onClick={() => onOpenPeer?.(p)}>去聊天</button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
              {selected.kind === 'model' && (
                <>
                  <div className="topo-kv"><span>模型</span><b>{String(selected.meta.model ?? '')}</b></div>
                  <div className="topo-kv"><span>今日用量</span><b>{Number(selected.meta.todayTokens ?? 0).toLocaleString()} tok</b></div>
                  <div className="topo-kv"><span>今日成本</span><b>${Number(selected.meta.todayCost ?? 0).toFixed(4)}</b></div>
                  <div className="topo-kv"><span>延迟</span><b>{selected.meta.latencyMs ? `${selected.meta.latencyMs}ms` : '未测评'}</b></div>
                  <div className="topo-kv"><span>工具调用</span><b>{selected.meta.toolsOk === null || selected.meta.toolsOk === undefined ? '未测评' : selected.meta.toolsOk ? '支持' : '不支持'}</b></div>
                  <div className="topo-actions">
                    <button className="btn" disabled={busy === selected.id} onClick={() => void probeModelNode(selected)}>
                      {busy === selected.id ? '测评中…' : '测评'}
                    </button>
                    {selected.meta.isDefault !== true && <button className="btn" onClick={() => void makeDefault(selected)}>设为默认</button>}
                  </div>
                </>
              )}
              {selected.kind !== 'model' && onOpenSettings && (
                <div className="topo-actions">
                  <button className="btn" onClick={onOpenSettings}>去设置</button>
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
  );
}
