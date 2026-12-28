#!/usr/bin/env node
/**
 * S-BOT Arthas MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 * 通过 Arthas HTTP API（POST {arthasUrl}/api）执行诊断命令。
 * 环境变量：
 *   ARTHAS_URL          Arthas 直连地址（如 http://host:8563）或 Tunnel 代理地址（http://tunnel-host:8080/proxy/<agentId>）
 *   ARTHAS_USERNAME     Arthas Basic Auth 用户名（可选）
 *   ARTHAS_PASSWORD     Arthas Basic Auth 密码（可选）
 *   ARTHAS_TIMEOUT_MS   默认命令超时（毫秒，默认 15000）
 *   ARTHAS_DEFAULT_LIMIT 默认输出条数（默认 10）
 */
import readline from 'node:readline';

const SERVER_NAME = 'sbot-arthas-mcp';
const SERVER_VERSION = '1.0.0';
const DEFAULT_TIMEOUT = clampInt(process.env.ARTHAS_TIMEOUT_MS, 15000, 1000, 120000);
const DEFAULT_LIMIT = clampInt(process.env.ARTHAS_DEFAULT_LIMIT, 10, 1, 200);
const BLOCKED_COMMANDS = new Set(['stop', 'shutdown', 'quit', 'exit']);

function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function logErr(msg) {
  try { process.stderr.write(`[arthas-mcp] ${msg}\n`); } catch { /* ignore */ }
}

function normalizeApiUrl(raw) {
  let s = String(raw ?? '').trim();
  if (!s) throw new Error('未配置 Arthas 地址（ARTHAS_URL）');
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try { u = new URL(s); } catch { throw new Error(`Arthas 地址格式不正确：${raw}`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Arthas 地址只支持 http:// 或 https://；Tunnel 代理请填写 http://tunnel-host:8080/proxy/<agentId>');
  }
  let path = u.pathname.replace(/\/+$/, '');
  if (/\/ui$/i.test(path)) path = path.replace(/\/ui$/i, '/api');
  else if (!/\/api$/i.test(path)) path = `${path}/api`;
  u.pathname = path;
  return u.toString();
}

function authHeader() {
  const username = String(process.env.ARTHAS_USERNAME ?? '');
  const password = String(process.env.ARTHAS_PASSWORD ?? '');
  if (!username && !password) return '';
  return `Basic ${Buffer.from(`${username}:${password}`, 'utf8').toString('base64')}`;
}

function normalizeCommand(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd) throw new Error('command 不能为空');
  // 多条命令以分号分隔时逐条检查危险命令
  for (const part of cmd.split(/[;\n]+/)) {
    const first = part.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (BLOCKED_COMMANDS.has(first)) {
      throw new Error(`出于安全考虑，插件拦截了关闭 Arthas 的命令：${first}`);
    }
  }
  return cmd;
}

async function arthasExec(command, execTimeout) {
  const cmd = normalizeCommand(command);
  const timeoutMs = clampInt(execTimeout, DEFAULT_TIMEOUT, 1000, 300000);
  const apiUrl = normalizeApiUrl(process.env.ARTHAS_URL);
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  const auth = authHeader();
  if (auth) headers.authorization = auth;

  let res;
  try {
    res = await fetch(apiUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'exec', command: cmd, execTimeout: timeoutMs }),
      signal: AbortSignal.timeout(timeoutMs + 8000),
    });
  } catch (e) {
    const msg = String(e?.message ?? e);
    throw new Error(`无法连接 Arthas（${apiUrl}）：${msg}。请检查 Arthas 地址、网络是否可达，以及 Java 服务是否已启动 Arthas（默认 HTTP 端口 8563）。`);
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok) {
    const detail = json?.message || json?.msg || text.slice(0, 400);
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Arthas 鉴权失败（HTTP ${res.status}）：请检查插件配置里的用户名/密码（对应 Arthas --username/--password）。${detail ? ` ${detail}` : ''}`);
    }
    throw new Error(`Arthas HTTP API 返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`);
  }
  if (!json || typeof json !== 'object') {
    throw new Error(`Arthas HTTP API 返回的不是 JSON：${text.slice(0, 300)}`);
  }
  const state = String(json.state ?? '').toUpperCase();
  if (state && state !== 'SUCCEEDED') {
    const msg = json.message || json.msg || json.body?.message || JSON.stringify(json.body ?? json).slice(0, 500);
    throw new Error(`Arthas 命令执行失败（state=${state}）：${msg}`);
  }
  return { cmd, timeoutMs, apiUrl, json };
}

function formatResult(cmd, result) {
  const { json } = result;
  const body = json?.body ?? {};
  const results = Array.isArray(body.results) ? body.results : [];
  const statusResults = results.filter((r) => r && r.type === 'status');
  const failedStatus = statusResults.find((r) => Number(r.statusCode) !== 0);
  const visible = results.filter((r) => r && r.type !== 'input_status');
  const parts = [`Arthas 命令：${cmd}`, `执行状态：${json?.state ?? 'UNKNOWN'}`];
  if (body.timeExpired) parts.push('⚠️ 命令执行超时，Arthas 已中断该命令。可增加 execTimeout 或减少 -n 次数。');
  if (failedStatus) parts.push(`命令返回失败：statusCode=${failedStatus.statusCode}${failedStatus.message ? `，${failedStatus.message}` : ''}`);
  if (visible.length) {
    parts.push('返回结果：');
    for (const item of visible) {
      try { parts.push(JSON.stringify(item, null, 2)); } catch { parts.push(String(item)); }
    }
  } else {
    parts.push('返回结果：');
    parts.push(JSON.stringify(body || json, null, 2));
  }
  const out = parts.join('\n');
  return out.length > 60000 ? `${out.slice(0, 60000)}\n…（输出过长，已截断）` : out;
}

async function runCommand(command, execTimeout) {
  const result = await arthasExec(command, execTimeout);
  return formatResult(result.cmd, result);
}

const TOOLS = [
  {
    name: 'arthas_exec',
    description: '执行任意 Arthas 命令（通过 HTTP API action=exec）。适用于 jad、sc、sm、trace、watch、tt、ognl、logger、vmoption 等所有 Arthas 命令。执行 trace/watch/tt 等持续输出命令时请加 -n 限制次数并适当增大 execTimeout。',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Arthas 命令，例如 "sc -d com.example.Foo" 或 "trace com.example.Foo method -n 5"' },
        execTimeout: { type: 'integer', description: '命令超时毫秒数（可选，默认 15000，最大 300000）' },
      },
      required: ['command'],
    },
  },
  {
    name: 'arthas_version',
    description: '执行 version 命令，验证 Arthas 连接是否正常并查看 Arthas 版本。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'arthas_dashboard',
    description: '执行 dashboard 命令查看 JVM 实时面板（线程、内存、GC、运行时信息）。默认只取 1 次快照。',
    inputSchema: {
      type: 'object',
      properties: {
        count: { type: 'integer', description: '采样次数，默认 1' },
        intervalMs: { type: 'integer', description: '采样间隔毫秒（可选，对应 dashboard -i）' },
      },
    },
  },
  {
    name: 'arthas_thread',
    description: '执行 thread 命令查看线程信息：默认查看最忙的 N 个线程；可指定 --state 查看指定状态线程，或用 blocked=true 检测阻塞其他线程的线程，或传 tid 查看单个线程栈。',
    inputSchema: {
      type: 'object',
      properties: {
        top: { type: 'integer', description: '最忙线程数量，默认 10' },
        state: { type: 'string', description: '线程状态过滤，如 RUNNABLE / BLOCKED / WAITING / TIMED_WAITING' },
        blocked: { type: 'boolean', description: '检测阻塞其他线程的线程（thread -b）' },
        tid: { type: 'integer', description: '查看指定线程 ID 的栈' },
      },
    },
  },
  {
    name: 'arthas_jvm',
    description: '执行 jvm 命令查看 JVM 运行时信息（启动参数、类加载、内存、GC 等）。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'arthas_memory',
    description: '执行 memory 命令查看 JVM 内存与 GC 概况。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'arthas_sysprop',
    description: '执行 sysprop 命令查看 Java 系统属性；可传 key 查看指定属性。',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string', description: '系统属性 key，例如 java.class.path；不传则列出全部属性' },
      },
    },
  },
];

async function callTool(name, args = {}) {
  switch (name) {
    case 'arthas_exec':
      return runCommand(args.command, args.execTimeout);
    case 'arthas_version':
      return runCommand('version');
    case 'arthas_dashboard': {
      const count = clampInt(args.count, 1, 1, 20);
      const interval = Number.isFinite(Number(args.intervalMs)) && Number(args.intervalMs) >= 0 ? ` -i ${Math.floor(Number(args.intervalMs))}` : '';
      const timeout = Math.max(DEFAULT_TIMEOUT, count * (Number(args.intervalMs) || 0) + 5000);
      return runCommand(`dashboard${interval} -n ${count}`, args.execTimeout || timeout);
    }
    case 'arthas_thread': {
      if (args.tid !== undefined && args.tid !== null && String(args.tid).trim() !== '') {
        const tid = Math.floor(Number(args.tid));
        if (!Number.isFinite(tid) || tid < 0) throw new Error('tid 必须是数字');
        return runCommand(`thread ${tid}`);
      }
      if (args.blocked === true) return runCommand('thread -b');
      const state = String(args.state ?? '').trim().toUpperCase();
      if (state) {
        if (!/^[A-Z_]+$/.test(state)) throw new Error('state 只能是 RUNNABLE / BLOCKED / WAITING / TIMED_WAITING 等');
        return runCommand(`thread --state ${state}`);
      }
      const top = clampInt(args.top, DEFAULT_LIMIT, 1, 50);
      return runCommand(`thread -n ${top}`);
    }
    case 'arthas_jvm':
      return runCommand('jvm');
    case 'arthas_memory':
      return runCommand('memory');
    case 'arthas_sysprop': {
      const key = String(args.key ?? '').trim();
      if (key && !/^[a-zA-Z0-9._-]+$/.test(key)) throw new Error('key 只能包含字母、数字、点、下划线、短横线');
      return runCommand(key ? `sysprop ${key}` : 'sysprop');
    }
    default:
      throw new Error(`未知工具：${name}`);
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  const method = String(msg.method ?? '');
  if (!hasId) {
    // notification，如 notifications/initialized，不需要响应
    return;
  }
  const id = msg.id;
  try {
    if (method === 'initialize') {
      const protocolVersion = String(msg.params?.protocolVersion || '2024-11-05');
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }
    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }
    if (method === 'tools/call') {
      const name = String(msg.params?.name ?? '');
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      try {
        const text = await callTool(name, args);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        const text = String(e?.message ?? e);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `错误：${text}` }], isError: true } });
      }
      return;
    }
    if (method === 'resources/list') {
      send({ jsonrpc: '2.0', id, result: { resources: [] } });
      return;
    }
    if (method === 'prompts/list') {
      send({ jsonrpc: '2.0', id, result: { prompts: [] } });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try { msg = JSON.parse(text); } catch (e) {
    logErr(`JSON 解析失败: ${String(e?.message ?? e)}`);
    return;
  }
  if (Array.isArray(msg)) {
    for (const item of msg) void handleMessage(item);
  } else {
    void handleMessage(msg);
  }
});
rl.on('close', () => { process.exit(0); });
process.on('uncaughtException', (e) => { logErr(`uncaught: ${String(e?.stack ?? e)}`); });
process.on('unhandledRejection', (e) => { logErr(`unhandled: ${String(e?.stack ?? e)}`); });
logErr(`ready (${SERVER_NAME} v${SERVER_VERSION})`);
