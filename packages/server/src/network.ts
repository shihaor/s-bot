import { spawn, execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * 网络监控：用 Windows 自带的 pktmon 抓包（需要管理员权限），
 * 抓完转成 pcapng，由这里解析成「进程 / 源 / 目的 / 协议 / 长度 / 报文详情」。
 *
 * 之所以不用 Npcap：它要单独安装且不能随包分发；pktmon 是系统自带驱动。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const workDir = join(dataDir, 'network');
const helperPath = join(workDir, 'capture-helper.ps1');

/** 每轮抓包时长（秒）：pktmon 停止后文件才会落盘，所以按轮抓 */
const CYCLE_SECONDS = 3;
/** 每个包最多保留的字节数（够解析完整报文头 + 一段载荷） */
const SNAP_BYTES = 256;
/** 列表里保留的报文条数 */
const MAX_PACKETS = 5000;

export interface NetPacket {
  id: number;
  ts: number;
  len: number;
  capLen: number;
  proto: string;
  src: string;
  dst: string;
  sport?: number;
  dport?: number;
  dir?: 'out' | 'in';
  pid?: number;
  process?: string;
  summary: string;
  /** 原始帧，base64（详情用） */
  frame: string;
}

export interface NetStatus {
  capturing: boolean;
  packets: number;
  cycles: number;
  startedAt?: number;
  lastError?: string;
  helperPid?: number;
  admin: boolean;
  workDir: string;
}

let capturing = false;
let startedAt: number | undefined;
let lastError: string | undefined;
let helperPid: number | undefined;
let pollTimer: NodeJS.Timeout | null = null;
let portTimer: NodeJS.Timeout | null = null;
let nameTimer: NodeJS.Timeout | null = null;
let packets: NetPacket[] = [];
let nextId = 1;
let cycles = 0;
let processing = false;

/* ---------------- 进程映射 ---------------- */

const portToPid = new Map<string, number>();
const pidToName = new Map<number, string>();

/** 本机 IP：只保留和本机相关的报文（虚拟交换机上会看到别的机器的流量） */
const localIps = new Set<string>();
/** 去重：pktmon 在虚拟网卡上可能把同一个包记多份 */
const recentKeys = new Map<string, number>();

function expand6(addr: string): string {
  const raw = addr.trim().toLowerCase();
  const parts = raw.split('::');
  const head = parts[0] ? parts[0].split(':') : [];
  const tail = parts.length > 1 ? (parts[1] ? parts[1].split(':') : []) : null;
  const groups = tail === null ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return groups.map((g) => g.padStart(4, '0')).join(':');
}

function normalizeIp(ip: string): string {
  return ip.includes(':') ? expand6(ip) : ip.toLowerCase();
}

function refreshLocalIps(): void {
  localIps.clear();
  for (const list of Object.values(networkInterfaces())) {
    for (const info of list ?? []) {
      if (info.address) localIps.add(normalizeIp(info.address));
    }
  }
}

function refreshPortMap(): void {
  execFile('netstat', ['-ano'], { windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout) => {
    if (err || !stdout) return;
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.trim().match(/^(TCP|UDP)\s+(\S+)\s+(\S+)\s+(\S+)?\s*(\d+)\s*$/i);
      if (!m) continue;
      const proto = m[1]!.toUpperCase();
      const local = m[2]!;
      const pid = Number(m[5]);
      const port = local.slice(local.lastIndexOf(':') + 1);
      if (port && Number.isFinite(pid)) portToPid.set(`${proto}:${port}`, pid);
    }
  });
}

function refreshPidNames(): void {
  execFile('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout) => {
    if (err || !stdout) return;
    pidToName.clear();
    for (const line of stdout.split(/\r?\n/)) {
      const cols = line.match(/"([^"]*)"/g);
      if (!cols || cols.length < 2) continue;
      const name = cols[0]!.slice(1, -1);
      const pid = Number(cols[1]!.slice(1, -1));
      if (Number.isFinite(pid)) pidToName.set(pid, name);
    }
  });
}

function attribute(proto: string, sport?: number, dport?: number): { pid?: number; process?: string } {
  const keys = [`${proto}:${sport}`, `${proto}:${dport}`];
  for (const k of keys) {
    const pid = portToPid.get(k);
    if (pid) return { pid, process: pidToName.get(pid) };
  }
  return {};
}

/* ---------------- 报文解析 ---------------- */

interface Parsed {
  packets: NetPacket[];
}

function mac(b: Buffer, o: number): string {
  return [...b.subarray(o, o + 6)].map((x) => x.toString(16).padStart(2, '0')).join(':');
}

function ip4(b: Buffer, o: number): string {
  return `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
}

function ip6(b: Buffer, o: number): string {
  const parts: string[] = [];
  for (let i = 0; i < 8; i++) parts.push(b.readUInt16BE(o + i * 2).toString(16));
  return parts.join(':');
}

const TCP_FLAGS = ['FIN', 'SYN', 'RST', 'PSH', 'ACK', 'URG', 'ECE', 'CWR'];

function tcpFlagNames(flags: number): string[] {
  return TCP_FLAGS.filter((_, i) => flags & (1 << i));
}

function decodeFrame(frame: Buffer, ts: number, origLen: number): NetPacket | null {
  if (frame.length < 14) return null;
  const etherType = frame.readUInt16BE(12);
  let proto = 'OTHER';
  let src = mac(frame, 6);
  let dst = mac(frame, 0);
  let sport: number | undefined;
  let dport: number | undefined;
  let summary = '';

  if (etherType === 0x0800 && frame.length >= 34) {
    const ihl = (frame[14]! & 0x0f) * 4;
    const protocol = frame[23]!;
    src = ip4(frame, 26);
    dst = ip4(frame, 30);
    const payload = frame.subarray(14 + ihl);
    if (protocol === 6 && payload.length >= 20) {
      proto = 'TCP';
      sport = payload.readUInt16BE(0);
      dport = payload.readUInt16BE(2);
      const flags = payload[13]!;
      const seg = payload.length;
      summary = `TCP ${sport} → ${dport} ${tcpFlagNames(flags).join(',')} · ${seg}B`;
    } else if (protocol === 17 && payload.length >= 8) {
      proto = 'UDP';
      sport = payload.readUInt16BE(0);
      dport = payload.readUInt16BE(2);
      summary = `UDP ${sport} → ${dport} · ${payload.length}B`;
    } else if (protocol === 1 && payload.length >= 4) {
      proto = 'ICMP';
      const type = payload[0]!;
      const code = payload[1]!;
      summary = `ICMP type=${type} code=${code}`;
    } else {
      proto = `IP/${protocol}`;
      summary = `IPv4 proto=${protocol} · ${payload.length}B`;
    }
  } else if (etherType === 0x86dd && frame.length >= 54) {
    const next = frame[20]!;
    src = ip6(frame, 22);
    dst = ip6(frame, 38);
    const payload = frame.subarray(54);
    if (next === 6 && payload.length >= 20) {
      proto = 'TCP';
      sport = payload.readUInt16BE(0);
      dport = payload.readUInt16BE(2);
      summary = `TCP6 ${sport} → ${dport} · ${payload.length}B`;
    } else if (next === 17 && payload.length >= 8) {
      proto = 'UDP';
      sport = payload.readUInt16BE(0);
      dport = payload.readUInt16BE(2);
      summary = `UDP6 ${sport} → ${dport} · ${payload.length}B`;
    } else {
      proto = 'IPv6';
      summary = `IPv6 next=${next} · ${payload.length}B`;
    }
  } else if (etherType === 0x0806) {
    proto = 'ARP';
    summary = 'ARP';
    if (frame.length >= 42) {
      src = ip4(frame, 28);
      dst = ip4(frame, 38);
    }
  } else if (etherType === 0x8100) {
    proto = 'VLAN';
    summary = 'VLAN tagged';
  } else {
    summary = `EtherType 0x${etherType.toString(16)}`;
  }

  const who = attribute(proto, sport, dport);

  // 只看和本机有关的报文：虚拟交换机上会看到别的机器的流量
  if (localIps.size) {
    const srcLocal = localIps.has(normalizeIp(src));
    const dstLocal = localIps.has(normalizeIp(dst));
    if (!srcLocal && !dstLocal) return null;
  }

  // 同一份报文可能被多个网卡组件各抓一次，1.5 秒内相同五元组+长度只留一条
  const key = `${proto}|${src}|${sport ?? ''}|${dst}|${dport ?? ''}|${origLen}`;
  const last = recentKeys.get(key);
  if (last !== undefined && Math.abs(ts - last) < 1500) return null;
  recentKeys.set(key, ts);
  if (recentKeys.size > 4000) {
    for (const [k, v] of recentKeys) if (Math.abs(ts - v) > 5000) recentKeys.delete(k);
  }

  return {
    id: nextId++,
    ts,
    len: origLen,
    capLen: frame.length,
    proto,
    src,
    dst,
    sport,
    dport,
    pid: who.pid,
    process: who.process,
    summary,
    frame: frame.toString('base64'),
  };
}

/** 解析 pcapng：SHB / IDB / EPB 三种块够用 */
function parsePcapng(buf: Buffer): NetPacket[] {
  const out: NetPacket[] = [];
  let off = 0;
  let linkType = 1;
  while (off + 12 <= buf.length) {
    const type = buf.readUInt32LE(off);
    const len = buf.readUInt32LE(off + 4);
    if (len < 12 || off + len > buf.length) break;
    const body = buf.subarray(off + 8, off + len - 4);
    if (type === 1) {
      linkType = body.readUInt16LE(0);
    } else if (type === 6 && linkType === 1) {
      const hi = body.readUInt32LE(4);
      const lo = body.readUInt32LE(8);
      const caplen = body.readUInt32LE(12);
      const origlen = body.readUInt32LE(16);
      let raw = hi * 2 ** 32 + lo;
      // pktmon 默认是微秒；个别版本是纳秒，按数量级判断
      let ms: number;
      if (raw > 1e17) ms = raw / 1e6;
      else if (raw > 1e14) ms = raw / 1e3;
      else if (raw > 1e11) ms = raw;
      else ms = raw * 1000;
      const frame = body.subarray(20, 20 + Math.min(caplen, body.length - 20));
      const p = decodeFrame(frame, ms, origlen);
      if (p) out.push(p);
    }
    off += len;
  }
  return out;
}

/* ---------------- 抓包控制 ---------------- */

const HELPER_SCRIPT = String.raw`param(
  [string]$Dir,
  [int]$OwnerPid = 0,
  [int]$IntervalSec = 3,
  [int]$PktSize = 256
)
$ErrorActionPreference = 'SilentlyContinue'
$pktmon = Join-Path $env:SystemRoot 'System32\pktmon.exe'
$hb = Join-Path $Dir 'heartbeat.txt'
New-Item -ItemType Directory -Force $Dir | Out-Null
Set-Content -Path (Join-Path $Dir 'helper.pid') -Value $PID
$seq = 1
while (-not (Test-Path (Join-Path $Dir 'stop.flag'))) {
  if ($OwnerPid -gt 0 -and -not (Get-Process -Id $OwnerPid -ErrorAction SilentlyContinue)) { break }
  Set-Content -Path $hb -Value (Get-Date -Format o)
  $etl = Join-Path $Dir ("cur_{0}.etl" -f $seq)
  & $pktmon start --capture --comp nics --pkt-size $PktSize --file-name $etl | Out-Null
  Start-Sleep -Seconds $IntervalSec
  & $pktmon stop | Out-Null
  $tmp = Join-Path $Dir ("tmp_{0}.pcapng" -f $seq)
  $pcap = Join-Path $Dir ("pkt_{0}.pcapng" -f $seq)
  & $pktmon etl2pcap $etl -o $tmp | Out-Null
  if (Test-Path $tmp) { Move-Item -Force $tmp $pcap }
  Remove-Item $etl -Force
  $seq++
  Start-Sleep -Milliseconds 200
}
& $pktmon stop | Out-Null
Set-Content -Path (Join-Path $Dir 'exited.txt') -Value '1'
`;

function ensureHelper(): void {
  mkdirSync(workDir, { recursive: true });
  writeFileSync(helperPath, HELPER_SCRIPT, 'utf8');
}

function cleanupWorkDir(): void {
  try {
    for (const f of readdirSync(workDir)) {
      if (f !== 'capture-helper.ps1') rmSync(join(workDir, f), { force: true, recursive: true });
    }
  } catch { /* ignore */ }
}

function psQuote(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}

function helperExited(): boolean {
  return existsSync(join(workDir, 'exited.txt'));
}

function consumeReadyFiles(): void {
  if (processing) return;
  processing = true;
  try {
    const files = readdirSync(workDir).filter((f) => /^pkt_\d+\.pcapng$/.test(f));
    files.sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]));
    for (const f of files) {
      const full = join(workDir, f);
      try {
        if (Date.now() - statSync(full).mtimeMs < 400) continue; // 还在写
        const buf = readFileSync(full);
        const parsed = parsePcapng(buf);
        if (parsed.length) {
          packets.push(...parsed);
          if (packets.length > MAX_PACKETS) packets = packets.slice(-MAX_PACKETS);
        }
        cycles += 1;
        unlinkSync(full);
      } catch {
        // 下一轮再试
      }
    }
  } finally {
    processing = false;
  }
}

export function netStatus(): NetStatus {
  return {
    capturing,
    packets: packets.length,
    cycles,
    startedAt,
    lastError,
    helperPid,
    admin: capturing,
    workDir,
  };
}

export async function startCapture(): Promise<{ ok: boolean; error?: string; status: NetStatus }> {
  if (capturing) return { ok: true, status: netStatus() };
  if (process.platform !== 'win32') {
    return { ok: false, error: '网络监控目前只支持 Windows（用系统自带 pktmon 抓包）', status: netStatus() };
  }
  packets = [];
  nextId = 1;
  cycles = 0;
  lastError = undefined;
  ensureHelper();
  cleanupWorkDir();

  const innerArgs = [
    '-NoProfile',
    '-ExecutionPolicy', 'Bypass',
    '-WindowStyle', 'Hidden',
    '-File', `"${helperPath}"`,
    '-Dir', `"${workDir}"`,
    '-OwnerPid', String(process.pid),
    '-IntervalSec', String(CYCLE_SECONDS),
    '-PktSize', String(SNAP_BYTES),
  ].join(' ');
  const inner = `$p = Start-Process -FilePath 'powershell.exe' -ArgumentList ${psQuote(innerArgs)} -Verb RunAs -PassThru -WindowStyle Hidden; $p.Id`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', inner], {
    windowsHide: true,
  });

  let pidText = '';
  let errText = '';
  child.stdout.on('data', (d) => { pidText += d.toString(); });
  child.stderr.on('data', (d) => { errText += d.toString(); });

  const exited = await new Promise<number | null>((resolvePromise) => {
    const timer = setTimeout(() => resolvePromise(null), 8000);
    child.once('exit', (code) => { clearTimeout(timer); resolvePromise(code ?? 1); });
  });

  const pid = Number((pidText.match(/\d+/) ?? [])[0]);
  if (!pid || (exited !== null && exited !== 0)) {
    lastError = /cancel|取消|拒绝|denied/i.test(errText)
      ? '取消了管理员授权，抓包需要管理员权限'
      : '启动抓包失败，请允许管理员授权（会弹出 UAC 窗口）';
    return { ok: false, error: lastError, status: netStatus() };
  }

  helperPid = pid;
  capturing = true;
  startedAt = Date.now();
  refreshLocalIps();
  recentKeys.clear();
  refreshPortMap();
  refreshPidNames();
  pollTimer = setInterval(consumeReadyFiles, 1000);
  portTimer = setInterval(() => {
    refreshPortMap();
    refreshLocalIps();
  }, 3000);
  nameTimer = setInterval(refreshPidNames, 10000);
  pollTimer.unref?.();
  portTimer.unref?.();
  nameTimer.unref?.();

  // 等第一轮出结果，确认 pktmon 真的在抓（有时 UAC 过了但驱动没起来）
  // 一轮 = 抓 3 秒 + pktmon 停止 + 转 pcapng，机器慢时可能要十几秒
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline && cycles === 0 && capturing) {
    await new Promise((r) => setTimeout(r, 500));
    consumeReadyFiles();
    if (helperExited()) break;
  }
  if (cycles === 0) {
    lastError = '抓包没有产生数据：确认有网卡在收发流量，或检查 UAC 授权是否通过';
    await stopCapture();
    return { ok: false, error: lastError, status: netStatus() };
  }
  return { ok: true, status: netStatus() };
}

export async function stopCapture(): Promise<NetStatus> {
  if (!capturing) return netStatus();
  try {
    writeFileSync(join(workDir, 'stop.flag'), '1', 'utf8');
  } catch { /* ignore */ }
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && !helperExited()) {
    await new Promise((r) => setTimeout(r, 300));
    // 顺手把已经落盘的轮次读掉，避免 helper 收尾期间白等
    try { consumeReadyFiles(); } catch { /* ignore */ }
  }
  // helper 已退出后把最后一轮文件也读掉
  try { consumeReadyFiles(); } catch { /* ignore */ }
  if (pollTimer) clearInterval(pollTimer);
  if (portTimer) clearInterval(portTimer);
  if (nameTimer) clearInterval(nameTimer);
  pollTimer = null;
  portTimer = null;
  nameTimer = null;
  helperPid = undefined;
  capturing = false;
  cleanupWorkDir();
  return netStatus();
}

export function clearPackets(): void {
  packets = [];
  nextId = 1;
  recentKeys.clear();
}

export interface PacketPage {
  packets: Array<Omit<NetPacket, 'frame'>>;
  total: number;
  lastId: number;
}

export function listPackets(after: number, limit: number): PacketPage {
  const list = after > 0 ? packets.filter((p) => p.id > after) : packets;
  const slice = list.slice(-Math.max(1, Math.min(limit, 500)));
  return {
    packets: slice.map(({ frame, ...rest }) => rest),
    total: packets.length,
    lastId: packets.length ? packets[packets.length - 1]!.id : after,
  };
}

export interface PacketDetail {
  packet: NetPacket;
  ethernet?: { srcMac: string; dstMac: string; etherType: string };
  ip?: {
    version: 4 | 6;
    src: string;
    dst: string;
    ttl?: number;
    protocol?: string;
    totalLength?: number;
    identification?: number;
    fragment?: string;
  };
  transport?: Record<string, string | number | string[]>;
  arp?: Record<string, string>;
  payload: { offset: number; length: number; hex: string; ascii: string; lines: string[] };
  hexdump: string[];
}

function hexdump(frame: Buffer): string[] {
  const lines: string[] = [];
  for (let i = 0; i < frame.length; i += 16) {
    const chunk = frame.subarray(i, i + 16);
    const hex = [...chunk].map((b) => b.toString(16).padStart(2, '0')).join(' ');
    const ascii = [...chunk].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join('');
    lines.push(`${i.toString(16).padStart(4, '0')}  ${hex.padEnd(47)}  ${ascii}`);
  }
  return lines;
}

export function packetDetail(id: number): PacketDetail | null {
  const p = packets.find((x) => x.id === id);
  if (!p) return null;
  const frame = Buffer.from(p.frame, 'base64');
  const detail: PacketDetail = {
    packet: { ...p, frame: '' },
    payload: { offset: 0, length: 0, hex: '', ascii: '', lines: [] },
    hexdump: hexdump(frame),
  };
  if (frame.length < 14) return detail;
  const etherType = frame.readUInt16BE(12);
  detail.ethernet = { dstMac: mac(frame, 0), srcMac: mac(frame, 6), etherType: `0x${etherType.toString(16).padStart(4, '0')}` };

  let payloadOffset = 14;
  if (etherType === 0x0800 && frame.length >= 34) {
    const ihl = (frame[14]! & 0x0f) * 4;
    payloadOffset = 14 + ihl;
    const proto = frame[23]!;
    detail.ip = {
      version: 4,
      src: ip4(frame, 26),
      dst: ip4(frame, 30),
      ttl: frame[22]!,
      protocol: proto === 6 ? 'TCP' : proto === 17 ? 'UDP' : proto === 1 ? 'ICMP' : String(proto),
      totalLength: frame.readUInt16BE(16),
      identification: frame.readUInt16BE(18),
      fragment: `flags=0x${(frame[20]! >> 5).toString(16)} offset=${frame.readUInt16BE(20) & 0x1fff}`,
    };
    const t = frame.subarray(payloadOffset);
    if (proto === 6 && t.length >= 20) {
      const off = (t[12]! >> 4) * 4;
      payloadOffset += off;
      detail.transport = {
        protocol: 'TCP',
        srcPort: t.readUInt16BE(0),
        dstPort: t.readUInt16BE(2),
        seq: t.readUInt32BE(4),
        ack: t.readUInt32BE(8),
        headerLength: off,
        flags: tcpFlagNames(t[13]!),
        window: t.readUInt16BE(14),
        checksum: `0x${t.readUInt16BE(16).toString(16)}`,
      };
    } else if (proto === 17 && t.length >= 8) {
      payloadOffset += 8;
      detail.transport = {
        protocol: 'UDP',
        srcPort: t.readUInt16BE(0),
        dstPort: t.readUInt16BE(2),
        length: t.readUInt16BE(4),
        checksum: `0x${t.readUInt16BE(6).toString(16)}`,
      };
    } else if (proto === 1 && t.length >= 4) {
      payloadOffset += 4;
      detail.transport = { protocol: 'ICMP', type: t[0]!, code: t[1]! };
    }
  } else if (etherType === 0x86dd && frame.length >= 54) {
    payloadOffset = 54;
    detail.ip = {
      version: 6,
      src: ip6(frame, 22),
      dst: ip6(frame, 38),
      ttl: frame[21]!,
      protocol: String(frame[20]!),
      totalLength: frame.readUInt16BE(18) + 40,
    };
    const t = frame.subarray(54);
    if (frame[20] === 6 && t.length >= 20) {
      detail.transport = {
        protocol: 'TCP',
        srcPort: t.readUInt16BE(0),
        dstPort: t.readUInt16BE(2),
        seq: t.readUInt32BE(4),
        ack: t.readUInt32BE(8),
        flags: tcpFlagNames(t[13]!),
        window: t.readUInt16BE(14),
      };
      payloadOffset += (t[12]! >> 4) * 4;
    } else if (frame[20] === 17 && t.length >= 8) {
      payloadOffset += 8;
      detail.transport = {
        protocol: 'UDP',
        srcPort: t.readUInt16BE(0),
        dstPort: t.readUInt16BE(2),
        length: t.readUInt16BE(4),
      };
    }
  } else if (etherType === 0x0806 && frame.length >= 42) {
    detail.arp = {
      operation: frame.readUInt16BE(20) === 1 ? 'request' : 'reply',
      senderMac: mac(frame, 22),
      senderIp: ip4(frame, 28),
      targetMac: mac(frame, 32),
      targetIp: ip4(frame, 38),
    };
  }

  const payloadBuf = frame.subarray(Math.min(payloadOffset, frame.length));
  const preview = payloadBuf.subarray(0, 256);
  detail.payload = {
    offset: payloadOffset,
    length: payloadBuf.length,
    hex: [...preview].map((b) => b.toString(16).padStart(2, '0')).join(' '),
    ascii: [...preview].map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''),
    lines: hexdump(preview),
  };
  return detail;
}

/** 进程退出时尽量收尾，避免 pktmon 还在后台抓 */
export function shutdownNetwork(): void {
  if (!capturing) return;
  try { writeFileSync(join(workDir, 'stop.flag'), '1', 'utf8'); } catch { /* ignore */ }
}
