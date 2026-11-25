import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  clearNetworkPackets,
  fetchNetworkPacketDetail,
  fetchNetworkPackets,
  fetchNetworkStatus,
  startNetworkCapture,
  stopNetworkCapture,
  type NetPacket,
  type NetPacketDetail,
  type NetStatus,
} from './api';

interface Props {
  onToast: (msg: string) => void;
}

function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function addr(ip: string, port?: number): string {
  if (!ip) return '-';
  return port ? `${ip}:${port}` : ip;
}

export default function NetworkPage({ onToast }: Props) {
  const [status, setStatus] = useState<NetStatus | null>(null);
  const [packets, setPackets] = useState<NetPacket[]>([]);
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [query, setQuery] = useState('');
  const [proto, setProto] = useState('ALL');
  const [detail, setDetail] = useState<NetPacketDetail | null>(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const lastIdRef = useRef(0);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await fetchNetworkStatus());
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    void loadStatus();
    void fetchNetworkPackets(0, 300)
      .then((r) => {
        setPackets(r.packets);
        lastIdRef.current = r.lastId;
      })
      .catch(() => { /* ignore */ });
  }, [loadStatus]);

  // 抓包中每秒拉新报文
  useEffect(() => {
    if (!status?.capturing || paused) return;
    const timer = setInterval(async () => {
      try {
        const [s, r] = await Promise.all([fetchNetworkStatus(), fetchNetworkPackets(lastIdRef.current, 300)]);
        setStatus(s);
        if (r.lastId < lastIdRef.current) {
          // 服务端重启或换了抓包会话，序号从头开始：直接重新拉一遍
          lastIdRef.current = 0;
          const fresh = await fetchNetworkPackets(0, 500);
          setPackets(fresh.packets);
          lastIdRef.current = fresh.lastId;
          return;
        }
        if (r.packets.length) {
          lastIdRef.current = r.lastId;
          setPackets((prev) => {
            const next = [...prev, ...r.packets];
            return next.length > 1500 ? next.slice(-1500) : next;
          });
        }
      } catch { /* ignore */ }
    }, 1000);
    return () => clearInterval(timer);
  }, [status?.capturing, paused]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return packets.filter((p) => {
      if (proto !== 'ALL' && !p.proto.startsWith(proto)) return false;
      if (!q) return true;
      return [p.process, p.src, p.dst, p.proto, p.sport, p.dport, p.summary]
        .filter((x) => x !== undefined && x !== null)
        .some((x) => String(x).toLowerCase().includes(q));
    });
  }, [packets, query, proto]);

  async function toggleCapture() {
    if (busy) return;
    setBusy(true);
    try {
      if (status?.capturing) {
        const s = await stopNetworkCapture();
        setStatus(s);
        onToast('已停止抓包');
      } else {
        const s = await startNetworkCapture();
        setStatus(s);
        lastIdRef.current = 0;
        setPackets([]);
        onToast('开始抓包（首次会弹 UAC 授权）');
      }
    } catch (e) {
      onToast(String((e as Error).message ?? e));
      void loadStatus();
    } finally {
      setBusy(false);
    }
  }

  async function onClear() {
    try {
      const s = await clearNetworkPackets();
      setStatus(s);
      setPackets([]);
      lastIdRef.current = 0;
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  async function openDetail(p: NetPacket) {
    setDetailBusy(true);
    try {
      setDetail(await fetchNetworkPacketDetail(p.id));
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setDetailBusy(false);
    }
  }

  return (
    <div className="page network">
      <div className="net-head">
        <div>
          <h2>网络监控</h2>
          <p>
            {status?.capturing
              ? `抓包中 · 已捕获 ${status.packets} 个报文 · ${status.cycles} 轮`
              : '用系统自带 pktmon 抓包，第一次开始会弹管理员授权（UAC）。'}
          </p>
        </div>
        <div className="net-actions">
          <button className={`btn ${status?.capturing ? '' : 'primary'}`} disabled={busy} onClick={toggleCapture}>
            {busy ? '处理中…' : status?.capturing ? '停止抓包' : '开始抓包'}
          </button>
          <button className="btn" onClick={() => setPaused((v) => !v)} disabled={!status?.capturing}>
            {paused ? '继续刷新' : '暂停刷新'}
          </button>
          <button className="btn" onClick={onClear}>清空</button>
        </div>
      </div>

      {status?.lastError && <div className="net-alert">{status.lastError}</div>}

      <div className="net-toolbar">
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="过滤：进程名 / IP / 端口 / 协议"
        />
        <select className="input net-proto" value={proto} onChange={(e) => setProto(e.target.value)}>
          <option value="ALL">全部协议</option>
          <option value="TCP">TCP</option>
          <option value="UDP">UDP</option>
          <option value="ICMP">ICMP</option>
          <option value="ARP">ARP</option>
          <option value="IPv6">IPv6</option>
        </select>
        <span className="net-count">{visible.length} / {packets.length} 条</span>
      </div>

      <div className="net-table">
        <div className="net-body">
          <div className="net-row net-header">
            <span>时间</span>
            <span>进程</span>
            <span>协议</span>
            <span>源</span>
            <span>目的</span>
            <span className="r">包大小</span>
          </div>
          {visible.length === 0 ? (
            <div className="net-empty">
              {status?.capturing ? '还没有报文，稍等一下…' : '点「开始抓包」后这里会列出经过本机的网络报文'}
            </div>
          ) : (
            [...visible].reverse().map((p) => (
              <button key={p.id} className="net-row net-item" onClick={() => void openDetail(p)} title={p.summary}>
                <span className="mono">{fmtTime(p.ts)}</span>
                <span className="net-proc">{p.process ?? (p.pid ? `PID ${p.pid}` : '系统')}</span>
                <span><i className={`net-badge ${p.proto.toLowerCase()}`}>{p.proto}</i></span>
                <span className="mono">{addr(p.src, p.sport)}</span>
                <span className="mono">{addr(p.dst, p.dport)}</span>
                <span className="r mono">{fmtBytes(p.len)}</span>
              </button>
            ))
          )}
        </div>
      </div>

      <p className="net-note">报文只保存在本机内存，停止抓包或退出后清空；不会上传。</p>

      {(detail || detailBusy) && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setDetail(null); }}>
          <div className="sheet net-detail">
            <div className="sheet-head">
              <h3>报文详情</h3>
              <button className="net-close" onClick={() => setDetail(null)}>✕</button>
            </div>
            {detailBusy && !detail ? (
              <div className="kb-empty">解析中…</div>
            ) : detail ? (
              <div className="sheet-body net-detail-body">
                <section>
                  <h4>概要</h4>
                  <dl>
                    <dt>时间</dt><dd>{new Date(detail.packet.ts).toLocaleString()}</dd>
                    <dt>进程</dt><dd>{detail.packet.process ?? (detail.packet.pid ? `PID ${detail.packet.pid}` : '未知')}</dd>
                    <dt>协议</dt><dd>{detail.packet.proto} · {detail.packet.summary}</dd>
                    <dt>包大小</dt><dd>{fmtBytes(detail.packet.len)}（截获 {fmtBytes(detail.packet.capLen)}）</dd>
                    <dt>源 / 目的</dt><dd>{addr(detail.packet.src, detail.packet.sport)} → {addr(detail.packet.dst, detail.packet.dport)}</dd>
                  </dl>
                </section>

                {detail.ethernet && (
                  <section>
                    <h4>以太网</h4>
                    <dl>
                      <dt>源 MAC</dt><dd>{detail.ethernet.srcMac}</dd>
                      <dt>目的 MAC</dt><dd>{detail.ethernet.dstMac}</dd>
                      <dt>类型</dt><dd>{detail.ethernet.etherType}</dd>
                    </dl>
                  </section>
                )}

                {detail.ip && (
                  <section>
                    <h4>IP · IPv{detail.ip.version}</h4>
                    <dl>
                      <dt>源</dt><dd>{detail.ip.src}</dd>
                      <dt>目的</dt><dd>{detail.ip.dst}</dd>
                      {detail.ip.ttl !== undefined && <><dt>TTL / Hop</dt><dd>{detail.ip.ttl}</dd></>}
                      {detail.ip.protocol && <><dt>上层协议</dt><dd>{detail.ip.protocol}</dd></>}
                      {detail.ip.totalLength !== undefined && <><dt>总长度</dt><dd>{detail.ip.totalLength} B</dd></>}
                      {detail.ip.identification !== undefined && <><dt>标识 / 分片</dt><dd>{detail.ip.identification} · {detail.ip.fragment}</dd></>}
                    </dl>
                  </section>
                )}

                {detail.transport && (
                  <section>
                    <h4>{String(detail.transport.protocol ?? '传输层')}</h4>
                    <dl>
                      {Object.entries(detail.transport).map(([k, v]) => (
                        <div key={k} style={{ display: 'contents' }}>
                          <dt>{k}</dt>
                          <dd>{Array.isArray(v) ? (v.join(', ') || '无') : String(v)}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                )}

                {detail.arp && (
                  <section>
                    <h4>ARP</h4>
                    <dl>
                      {Object.entries(detail.arp).map(([k, v]) => (
                        <div key={k} style={{ display: 'contents' }}>
                          <dt>{k}</dt><dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                )}

                <section>
                  <h4>载荷 {detail.payload.length ? `（${fmtBytes(detail.payload.length)}${detail.payload.length > 256 ? '，仅显示前 256 字节' : ''}）` : '（无）'}</h4>
                  {detail.payload.lines.length > 0 ? (
                    <pre className="net-hex">{detail.payload.lines.join('\n')}</pre>
                  ) : (
                    <p className="sub" style={{ margin: 0 }}>这个报文没有载荷（比如握手/确认包）。</p>
                  )}
                </section>

                <section>
                  <h4>完整报文（{detail.hexdump.length} 行）</h4>
                  <pre className="net-hex">{detail.hexdump.join('\n')}</pre>
                </section>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
