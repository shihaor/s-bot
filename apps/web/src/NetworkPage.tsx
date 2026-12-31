import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Descriptions,
  Drawer,
  Empty,
  Flex,
  Input,
  Popconfirm,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  theme,
  type TableProps,
} from 'antd';
import {
  DeleteOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  SearchOutlined,
  SyncOutlined,
} from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading } from './LogoLoading';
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

const MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const PROTO_OPTIONS = [
  { label: '全部协议', value: 'ALL' },
  { label: 'TCP', value: 'TCP' },
  { label: 'UDP', value: 'UDP' },
  { label: 'ICMP', value: 'ICMP' },
  { label: 'ARP', value: 'ARP' },
  { label: 'IPv6', value: 'IPv6' },
];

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

function protoColor(proto: string): string {
  if (proto.startsWith('TCP')) return 'blue';
  if (proto.startsWith('UDP')) return 'green';
  if (proto === 'ICMP' || proto === 'ARP') return 'orange';
  if (proto === 'IPv6') return 'purple';
  return 'default';
}

const monoStyle: CSSProperties = { fontFamily: MONO, fontSize: 12 };

function NetworkPageContent({ onToast }: Props) {
  const { token } = theme.useToken();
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

  // 最新的报文显示在最前面
  const rows = useMemo(() => [...visible].reverse(), [visible]);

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

  const columns: TableProps<NetPacket>['columns'] = useMemo(() => [
    {
      title: '时间',
      dataIndex: 'ts',
      key: 'ts',
      width: 116,
      render: (ts: number) => <span style={monoStyle}>{fmtTime(ts)}</span>,
    },
    {
      title: '进程',
      dataIndex: 'process',
      key: 'process',
      width: 150,
      ellipsis: true,
      render: (_: unknown, p) => p.process ?? (p.pid ? `PID ${p.pid}` : '系统'),
    },
    {
      title: '协议',
      dataIndex: 'proto',
      key: 'proto',
      width: 88,
      render: (v: string) => <Tag color={protoColor(v)} style={{ marginInlineEnd: 0 }}>{v}</Tag>,
    },
    {
      title: '源',
      key: 'src',
      width: 230,
      ellipsis: true,
      render: (_: unknown, p) => <span style={monoStyle}>{addr(p.src, p.sport)}</span>,
    },
    {
      title: '目的',
      key: 'dst',
      width: 230,
      ellipsis: true,
      render: (_: unknown, p) => <span style={monoStyle}>{addr(p.dst, p.dport)}</span>,
    },
    {
      title: '包大小',
      dataIndex: 'len',
      key: 'len',
      width: 96,
      align: 'right',
      render: (n: number) => <span style={monoStyle}>{fmtBytes(n)}</span>,
    },
  ], []);

  const preStyle: CSSProperties = {
    margin: 0,
    padding: 12,
    borderRadius: 8,
    border: `1px solid ${token.colorBorderSecondary}`,
    background: token.colorFillAlter,
    color: token.colorTextSecondary,
    fontFamily: MONO,
    fontSize: 12,
    lineHeight: 1.6,
    overflow: 'auto',
    maxHeight: 240,
    whiteSpace: 'pre',
  };

  const capturing = !!status?.capturing;

  return (
    <div className="page network-ui">
      <Flex vertical gap={14}>
        <Flex justify="space-between" align="flex-start" gap={12} wrap>
          <Flex vertical gap={4}>
            <Typography.Title level={4} style={{ margin: 0, fontSize: 18 }}>
              网络监控
            </Typography.Title>
            <Flex align="center" gap={8} wrap>
              <Badge status={capturing ? 'processing' : 'default'} text={capturing ? '抓包中' : '未抓包'} />
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {capturing
                  ? `已捕获 ${status?.packets ?? 0} 个报文 · ${status?.cycles ?? 0} 轮${paused ? ' · 已暂停刷新' : ''}`
                  : '用系统自带 pktmon 抓包，第一次开始会弹管理员授权（UAC）。'}
              </Typography.Text>
            </Flex>
          </Flex>
          <Space wrap>
            <Button
              type={capturing ? 'default' : 'primary'}
              icon={capturing ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
              loading={busy}
              onClick={() => void toggleCapture()}
            >
              {busy ? '处理中…' : capturing ? '停止抓包' : '开始抓包'}
            </Button>
            <Button
              icon={paused ? <SyncOutlined /> : <PauseCircleOutlined />}
              disabled={!capturing}
              onClick={() => setPaused((v) => !v)}
            >
              {paused ? '继续刷新' : '暂停刷新'}
            </Button>
            <Popconfirm
              title="清空已捕获报文"
              description="只清空当前列表，不影响抓包状态。"
              okText="清空"
              cancelText="取消"
              onConfirm={() => void onClear()}
            >
              <Button icon={<DeleteOutlined />}>清空</Button>
            </Popconfirm>
          </Space>
        </Flex>

        {status?.lastError && <Alert type="warning" showIcon message={status.lastError} />}

        <Flex gap={8} wrap align="center">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="过滤：进程名 / IP / 端口 / 协议"
            prefix={<SearchOutlined />}
            allowClear
            style={{ width: 320, maxWidth: '100%' }}
          />
          <Select
            value={proto}
            onChange={setProto}
            options={PROTO_OPTIONS}
            style={{ width: 132 }}
          />
          <Typography.Text type="secondary" style={{ marginLeft: 'auto', fontSize: 12 }}>
            {visible.length} / {packets.length} 条
          </Typography.Text>
        </Flex>

        <Card styles={{ body: { padding: 0, overflow: 'hidden' } }}>
          <Table<NetPacket>
            rowKey="id"
            size="small"
            columns={columns}
            dataSource={rows}
            scroll={{ x: 940 }}
            locale={{
              emptyText: (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description={capturing ? '还没有报文，稍等一下…' : '点「开始抓包」后这里会列出经过本机的网络报文'}
                />
              ),
            }}
            pagination={{
              defaultPageSize: 100,
              showSizeChanger: true,
              pageSizeOptions: [50, 100, 200, 500],
              showTotal: (total) => `共 ${total} 条`,
              size: 'small',
            }}
            onRow={(p) => ({
              onClick: () => void openDetail(p),
              title: p.summary,
              style: { cursor: 'pointer' },
            })}
          />
        </Card>

        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          报文只保存在本机内存，停止抓包或退出后清空；不会上传。
        </Typography.Text>
      </Flex>

      <Drawer
        open={!!detail || detailBusy}
        onClose={() => setDetail(null)}
        size="min(780px, 94vw)"
        styles={{
          root: { top: 'var(--titlebar-h)' },
          header: { padding: '14px 18px', borderBottom: `1px solid ${token.colorBorderSecondary}` },
          body: { padding: '14px 18px' },
        }}
        title={(
          <Flex align="center" gap={8}>
            <span>报文详情</span>
            {detail && <Tag color={protoColor(detail.packet.proto)} style={{ marginInlineEnd: 0 }}>{detail.packet.proto}</Tag>}
          </Flex>
        )}
        extra={detailBusy ? <LogoLoading inline size="xs" text="解析中…" /> : undefined}
      >
        {detailBusy && !detail ? (
          <LogoLoading text="解析中…" style={{ padding: '44px 0' }} />
        ) : detail ? (
          <Flex vertical gap={14}>
            <Descriptions
              size="small"
              bordered
              column={1}
              title="概要"
              styles={{ label: { width: 118 } }}
              items={[
                { key: 'time', label: '时间', children: new Date(detail.packet.ts).toLocaleString() },
                { key: 'process', label: '进程', children: detail.packet.process ?? (detail.packet.pid ? `PID ${detail.packet.pid}` : '未知') },
                { key: 'proto', label: '协议', children: `${detail.packet.proto} · ${detail.packet.summary}` },
                { key: 'size', label: '包大小', children: `${fmtBytes(detail.packet.len)}（截获 ${fmtBytes(detail.packet.capLen)}）` },
                {
                  key: 'addr',
                  label: '源 / 目的',
                  children: (
                    <span style={monoStyle}>
                      {addr(detail.packet.src, detail.packet.sport)} → {addr(detail.packet.dst, detail.packet.dport)}
                    </span>
                  ),
                },
              ]}
            />

            {detail.ethernet && (
              <Descriptions
                size="small"
                bordered
                column={1}
                title="以太网"
                styles={{ label: { width: 118 } }}
                items={[
                  { key: 'srcMac', label: '源 MAC', children: <span style={monoStyle}>{detail.ethernet.srcMac}</span> },
                  { key: 'dstMac', label: '目的 MAC', children: <span style={monoStyle}>{detail.ethernet.dstMac}</span> },
                  { key: 'etherType', label: '类型', children: <span style={monoStyle}>{detail.ethernet.etherType}</span> },
                ]}
              />
            )}

            {detail.ip && (
              <Descriptions
                size="small"
                bordered
                column={1}
                title={`IP · IPv${detail.ip.version}`}
                styles={{ label: { width: 118 } }}
                items={[
                  { key: 'src', label: '源', children: <span style={monoStyle}>{detail.ip.src}</span> },
                  { key: 'dst', label: '目的', children: <span style={monoStyle}>{detail.ip.dst}</span> },
                  ...(detail.ip.ttl !== undefined
                    ? [{ key: 'ttl', label: 'TTL / Hop', children: String(detail.ip.ttl) }]
                    : []),
                  ...(detail.ip.protocol
                    ? [{ key: 'protocol', label: '上层协议', children: detail.ip.protocol }]
                    : []),
                  ...(detail.ip.totalLength !== undefined
                    ? [{ key: 'totalLength', label: '总长度', children: `${detail.ip.totalLength} B` }]
                    : []),
                  ...(detail.ip.identification !== undefined
                    ? [{ key: 'fragment', label: '标识 / 分片', children: `${detail.ip.identification} · ${detail.ip.fragment}` }]
                    : []),
                ]}
              />
            )}

            {detail.transport && (
              <Descriptions
                size="small"
                bordered
                column={1}
                title={String(detail.transport.protocol ?? '传输层')}
                styles={{ label: { width: 118 } }}
                items={Object.entries(detail.transport).map(([k, v]) => ({
                  key: k,
                  label: k,
                  children: Array.isArray(v) ? (v.join(', ') || '无') : String(v),
                }))}
              />
            )}

            {detail.arp && (
              <Descriptions
                size="small"
                bordered
                column={1}
                title="ARP"
                styles={{ label: { width: 118 } }}
                items={Object.entries(detail.arp).map(([k, v]) => ({
                  key: k,
                  label: k,
                  children: v,
                }))}
              />
            )}

            <Card
              size="small"
              title={`载荷 ${detail.payload.length ? `（${fmtBytes(detail.payload.length)}${detail.payload.length > 256 ? '，仅显示前 256 字节' : ''}）` : '（无）'}`}
            >
              {detail.payload.lines.length > 0 ? (
                <pre style={preStyle}>{detail.payload.lines.join('\n')}</pre>
              ) : (
                <Typography.Text type="secondary">这个报文没有载荷（比如握手/确认包）。</Typography.Text>
              )}
            </Card>

            <Card size="small" title={`完整报文（${detail.hexdump.length} 行）`}>
              <pre style={preStyle}>{detail.hexdump.join('\n')}</pre>
            </Card>
          </Flex>
        ) : null}
      </Drawer>
    </div>
  );
}

export default function NetworkPage(props: Props) {
  return (
    <AntdThemeProvider>
      <NetworkPageContent {...props} />
    </AntdThemeProvider>
  );
}
