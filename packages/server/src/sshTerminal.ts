import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ssh2 from 'ssh2';
import { getServer, getServerCredentials } from './repo.js';

const { Client } = ssh2;

/**
 * 服务器维护页「内嵌 SSH 终端」会话管理：
 * - 使用现有服务器维护里保存的密码 / 私钥 / 口令建立 ssh2 连接并打开交互 shell；
 * - 输出以 Buffer 回调给 SSE 流（前端 xterm.js 用 base64 还原字节，保留 ANSI/UTF-8）；
 * - 凭据只在服务端使用，不写入日志、不返回前端。
 */

export interface TerminalSessionInfo {
  sessionId: string;
  serverId: string;
  host: string;
  port: number;
  username: string;
}

interface TerminalSession {
  id: string;
  serverId: string;
  host: string;
  port: number;
  username: string;
  conn: any;
  stream: any;
  dataListeners: Set<(chunk: Buffer) => void>;
  closeListeners: Set<(reason: string) => void>;
  /** SSE 连接建立前先缓存少量输出，避免错过登录提示符 */
  pending: Buffer[];
  pendingBytes: number;
  /** 最近输出环形缓存（供 AI 指令生成上下文） */
  recentChunks: Buffer[];
  recentBytes: number;
  closed: boolean;
  createdAt: number;
  lastActiveAt: number;
}

const MAX_SESSIONS = 8;
const MAX_SESSIONS_PER_SERVER = 2;
const MAX_PENDING_BYTES = 512 * 1024;
const MAX_RECENT_BYTES = 48 * 1024;
const IDLE_TIMEOUT_MS = 60 * 60 * 1000;
const sessions = new Map<string, TerminalSession>();
let cleanupTimer: NodeJS.Timeout | null = null;

function ensureCleanupTimer(): void {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const s of [...sessions.values()]) {
      if (now - s.lastActiveAt > IDLE_TIMEOUT_MS) closeTerminalSession(s.id, '终端空闲超时，已自动断开');
    }
  }, 60_000);
  cleanupTimer.unref?.();
}

function clampCols(value: unknown): number {
  return Math.max(20, Math.min(300, Math.round(Number(value) || 100)));
}

function clampRows(value: unknown): number {
  return Math.max(5, Math.min(120, Math.round(Number(value) || 30)));
}

function finalizeSession(s: TerminalSession, reason: string, closeTransport: boolean): void {
  if (s.closed) return;
  s.closed = true;
  if (sessions.get(s.id) === s) sessions.delete(s.id);
  const closes = [...s.closeListeners];
  s.closeListeners.clear();
  s.dataListeners.clear();
  s.pending = [];
  s.pendingBytes = 0;
  s.recentChunks = [];
  s.recentBytes = 0;
  for (const fn of closes) {
    try { fn(reason); } catch { /* ignore */ }
  }
  try { s.conn?.end?.(); } catch { /* ignore */ }
  if (closeTransport) {
    try { s.stream?.end?.(); } catch { /* ignore */ }
    const conn = s.conn;
    const timer = setTimeout(() => { try { conn?.destroy?.(); } catch { /* ignore */ } }, 500);
    timer.unref?.();
  }
}

function broadcastData(s: TerminalSession, chunk: Buffer): void {
  if (!chunk.length || s.closed) return;
  s.lastActiveAt = Date.now();
  s.recentChunks.push(chunk);
  s.recentBytes += chunk.length;
  while (s.recentBytes > MAX_RECENT_BYTES && s.recentChunks.length > 1) {
    const removed = s.recentChunks.shift()!;
    s.recentBytes -= removed.length;
  }
  if (s.dataListeners.size > 0) {
    for (const fn of [...s.dataListeners]) {
      try { fn(chunk); } catch { /* ignore */ }
    }
    return;
  }
  s.pending.push(chunk);
  s.pendingBytes += chunk.length;
  while (s.pendingBytes > MAX_PENDING_BYTES && s.pending.length > 1) {
    const removed = s.pending.shift()!;
    s.pendingBytes -= removed.length;
  }
}

/** 建立 SSH 交互 shell 会话 */
export function createTerminalSession(serverId: string, colsInput: unknown, rowsInput: unknown): Promise<TerminalSessionInfo> {
  return new Promise((resolve, reject) => {
    const server = getServer(serverId);
    if (!server) {
      reject(new Error('服务器不存在或已被删除'));
      return;
    }
    if (sessions.size >= MAX_SESSIONS) {
      reject(new Error(`同时打开的终端会话不能超过 ${MAX_SESSIONS} 个，请先关闭一些终端`));
      return;
    }
    const forServer = [...sessions.values()].filter((s) => s.serverId === serverId && !s.closed).length;
    if (forServer >= MAX_SESSIONS_PER_SERVER) {
      reject(new Error(`这台服务器同时打开的终端不能超过 ${MAX_SESSIONS_PER_SERVER} 个，请先关闭已有终端`));
      return;
    }

    const creds = getServerCredentials(serverId);
    if (!server.keyPath && !creds.password) {
      reject(new Error('这台服务器还没有保存密码或私钥，请先在页面里填写并保存'));
      return;
    }

    const cols = clampCols(colsInput);
    const rows = clampRows(rowsInput);
    const id = `term_${randomBytes(8).toString('hex')}`;
    const conn = new Client();
    let settled = false;
    let session: TerminalSession | null = null;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { conn.end(); } catch { /* ignore */ }
      try { conn.destroy?.(); } catch { /* ignore */ }
      reject(new Error('SSH 连接超时（20 秒）'));
    }, 20_000);
    timer.unref?.();

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { conn.end(); } catch { /* ignore */ }
      try { conn.destroy?.(); } catch { /* ignore */ }
      reject(new Error(message));
    };

    conn.on('keyboard-interactive', (_name: string, _instructions: string, _lang: string, _prompts: unknown, finish: (answers: string[]) => void) => {
      finish([creds.password]);
    });
    conn.on('ready', () => {
      try {
        conn.shell({ term: 'xterm-256color', cols, rows }, (err: Error | undefined, stream: any) => {
          if (err) {
            fail(`打开远程终端失败：${err.message}`);
            return;
          }
          const now = Date.now();
          session = {
            id,
            serverId,
            host: server.host,
            port: server.port,
            username: server.username,
            conn,
            stream,
            dataListeners: new Set(),
            closeListeners: new Set(),
            pending: [],
            pendingBytes: 0,
            recentChunks: [],
            recentBytes: 0,
            closed: false,
            createdAt: now,
            lastActiveAt: now,
          };
          sessions.set(id, session);
          ensureCleanupTimer();
          stream.on('data', (chunk: Buffer) => broadcastData(session!, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          stream.stderr?.on('data', (chunk: Buffer) => broadcastData(session!, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
          stream.on('close', () => finalizeSession(session!, '远程终端已断开', false));
          settled = true;
          clearTimeout(timer);
          resolve({ sessionId: id, serverId, host: server.host, port: server.port, username: server.username });
        });
      } catch (e) {
        fail(`打开远程终端失败：${String((e as Error)?.message ?? e)}`);
      }
    });
    conn.on('error', (e: Error) => {
      if (!settled) {
        fail(e.message || 'SSH 连接失败');
        return;
      }
      if (session) finalizeSession(session, `SSH 连接错误：${e.message || '未知错误'}`, false);
    });
    conn.on('close', () => {
      if (!settled) {
        fail('SSH 连接已断开');
        return;
      }
      if (session) finalizeSession(session, 'SSH 连接已断开', false);
    });
    conn.on('end', () => {
      if (session) finalizeSession(session, 'SSH 连接已结束', false);
    });

    const opts: Record<string, unknown> = {
      host: server.host,
      port: server.port,
      username: server.username,
      readyTimeout: 20_000,
    };
    if (server.keyPath) {
      try {
        opts.privateKey = readFileSync(server.keyPath);
      } catch (e) {
        fail('读取私钥失败：' + String((e as Error)?.message ?? e));
        return;
      }
      if (creds.passphrase) opts.passphrase = creds.passphrase;
    } else {
      opts.password = creds.password;
      opts.tryKeyboard = true;
    }
    try {
      conn.connect(opts as any);
    } catch (e) {
      fail(String((e as Error)?.message ?? e));
    }
  });
}

export function getTerminalSessionInfo(sessionId: string, serverId?: string): TerminalSessionInfo | null {
  const s = sessions.get(sessionId);
  if (!s || s.closed) return null;
  if (serverId && s.serverId !== serverId) return null;
  return { sessionId: s.id, serverId: s.serverId, host: s.host, port: s.port, username: s.username };
}

/** 订阅终端输出；返回取消订阅函数。建立订阅时会把连接建立前缓存的输出先吐出来。 */
export function subscribeTerminal(
  sessionId: string,
  onData: (chunk: Buffer) => void,
  onClose: (reason: string) => void,
): () => void {
  const s = sessions.get(sessionId);
  if (!s || s.closed) return () => { /* already closed */ };
  s.lastActiveAt = Date.now();
  const pending = s.pending;
  s.pending = [];
  s.pendingBytes = 0;
  for (const chunk of pending) {
    try { onData(chunk); } catch { /* ignore */ }
  }
  s.dataListeners.add(onData);
  s.closeListeners.add(onClose);
  return () => {
    s.dataListeners.delete(onData);
    s.closeListeners.delete(onClose);
  };
}

/** 读取终端最近输出（已去除 ANSI 控制序列），供 AI 生成命令作为上下文 */
export function getTerminalRecentOutput(sessionId: string, maxChars = 12000): string {
  const s = sessions.get(sessionId);
  if (!s || !s.recentChunks.length) return '';
  let text = Buffer.concat(s.recentChunks).toString('utf8');
  // 去掉 ANSI CSI / OSC 序列与退格、响铃等控制字符，保留换行与 Tab
  text = text
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '')
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n');
  return text.length > maxChars ? text.slice(-maxChars) : text;
}

export function writeTerminalInput(sessionId: string, data: string | Buffer): boolean {
  const s = sessions.get(sessionId);
  if (!s || s.closed) return false;
  const text = typeof data === 'string' ? data : '';
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(text, 'utf8');
  if (!buf.length) return true;
  s.lastActiveAt = Date.now();
  try {
    s.stream.write(buf);
    return true;
  } catch {
    return false;
  }
}

export function resizeTerminalSession(sessionId: string, colsInput: unknown, rowsInput: unknown): boolean {
  const s = sessions.get(sessionId);
  if (!s || s.closed) return false;
  s.lastActiveAt = Date.now();
  try {
    s.stream.setWindow(clampRows(rowsInput), clampCols(colsInput), 0, 0);
    return true;
  } catch {
    return false;
  }
}

export function closeTerminalSession(sessionId: string, reason = '终端已关闭'): void {
  const s = sessions.get(sessionId);
  if (!s) return;
  finalizeSession(s, reason, true);
}

export function closeTerminalSessionsForServer(serverId: string, reason = '服务器已删除或配置变更'): void {
  for (const s of [...sessions.values()]) {
    if (s.serverId === serverId) finalizeSession(s, reason, true);
  }
}
