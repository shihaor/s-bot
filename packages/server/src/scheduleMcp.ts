import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * 定时任务 MCP（内置本地 MCP 服务）：让智能体通过工具创建/查看/取消定时任务，
 * 工具内部调用本机 S-BOT HTTP API（/api/scheduled-jobs），由服务端持久化与调度执行。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

const SCHEDULE_MCP_SOURCE = `import { createInterface } from 'node:readline';

const BASE = String(process.env.SBOT_LOCAL_URL || '').replace(/\\/+$/, '');
if (!BASE) throw new Error('missing SBOT_LOCAL_URL');

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { 'content-type': 'application/json', ...(init.headers || {}) },
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (!res.ok || (body && body.error)) {
    throw new Error((body && (body.error || body.msg || body.message)) || ('S-BOT 定时任务接口失败 HTTP ' + res.status));
  }
  return body ? body.data : null;
}

function fmtTime(ms) {
  if (!ms) return '—';
  try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return String(ms); }
}

function fmtJob(job, index) {
  const p = job.payload || {};
  const statusText = !job.enabled && job.status === 'canceled' ? '已取消'
    : job.status === 'done' ? '已执行'
    : job.status === 'failed' ? '失败'
    : job.enabled ? '等待执行' : '已停用';
  const lines = [
    (index !== undefined ? (index + 1) + '. ' : '') + '任务 ' + job.id + ' · ' + (job.title || '未命名任务') + ' · ' + statusText,
    '   下次执行：' + fmtTime(job.nextRunAt) + (job.repeatType === 'daily' ? '（每天重复）' : '（仅一次）'),
    '   发送频道：#' + (p.channelDisplayName || p.channelName || '未知') + (p.channelId ? ' (' + p.channelId + ')' : ''),
    '   消息内容：' + String(p.message || '').slice(0, 200),
  ];
  if (job.lastRunAt) lines.push('   上次执行：' + fmtTime(job.lastRunAt));
  if (job.lastResult) lines.push('   上次结果：' + job.lastResult);
  if (job.lastError) lines.push('   最近错误：' + job.lastError);
  return lines.join('\\n');
}

async function scheduleMessage(args) {
  const when = String(args?.when || '').trim();
  const message = String(args?.message || '').trim();
  if (!when) throw new Error('when 不能为空，例如：明天 09:30 / 2026-12-30 09:30 / 10分钟后');
  if (!message) throw new Error('message 不能为空');
  const channelId = String(args?.channel_id || args?.channelId || '').trim();
  const channelName = String(args?.channel_name || args?.channelName || '').trim();
  if (!channelId && !channelName) throw new Error('必须提供 channel_name 或 channel_id 指定 Mattermost 频道');
  const data = await api('/api/scheduled-jobs', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'mattermost_channel',
      title: args?.title,
      when,
      repeat: args?.repeat,
      channelId,
      channelName,
      message,
    }),
  });
  return [
    '已创建定时任务',
    '任务 ID：' + data.id,
    '标题：' + (data.title || ''),
    '下次执行：' + fmtTime(data.nextRunAt) + (data.repeatType === 'daily' ? '（每天重复）' : '（仅一次）'),
    '发送频道：#' + (data.payload?.channelDisplayName || data.payload?.channelName || '') + ' (' + (data.payload?.channelId || '') + ')',
    '消息内容：' + (data.payload?.message || ''),
    '',
    '提示：任务已保存到本机数据库，S-BOT 需保持运行，到点后由后台调度自动发送到 Mattermost；可用 schedule_list 查看、schedule_cancel 取消。',
  ].join('\\n');
}

async function scheduleList(args) {
  const jobs = await api('/api/scheduled-jobs');
  const list = Array.isArray(jobs) ? jobs : [];
  const filter = String(args?.status || '').trim();
  const filtered = filter === 'active' ? list.filter((j) => j.enabled && j.status === 'pending') : list;
  if (!filtered.length) return filter === 'active' ? '当前没有等待执行的定时任务。' : '还没有定时任务。';
  return '定时任务（共 ' + filtered.length + ' 个）：\\n' + filtered.map((j, i) => fmtJob(j, i)).join('\\n\\n');
}

async function scheduleCancel(args) {
  const id = String(args?.id || args?.job_id || '').trim();
  if (!id) throw new Error('id 不能为空');
  const job = await api('/api/scheduled-jobs/' + encodeURIComponent(id), { method: 'DELETE' });
  if (!job) throw new Error('定时任务不存在：' + id);
  return '已取消定时任务：' + id + '（' + (job.title || '') + '）';
}

async function parseTime(args) {
  const when = String(args?.when || '').trim();
  if (!when) throw new Error('when 不能为空');
  const data = await api('/api/scheduled-jobs/parse-time', { method: 'POST', body: JSON.stringify({ when }) });
  return 'when：' + when + '\\n解析为：' + fmtTime(data.at) + '（时间戳 ' + data.at + '，本机时区）';
}

const TOOLS = [
  {
    name: 'schedule_message',
    description: '创建定时任务：在未来某个时间向指定 Mattermost 频道发送一条消息。支持「明天 9:30」「2026-12-30 09:30」「10分钟后」「每天 09:00」等时间表达（按本机时区解析）；频道可传 channel_name（如「研发团队」）或 channel_id；只有返回创建成功拿到任务 ID 才算真的安排成功。',
    inputSchema: {
      type: 'object',
      properties: {
        when: { type: 'string', description: '执行时间：明天 9:30 / 2026-12-30 09:30 / 10分钟后 / 每天 09:00 等' },
        message: { type: 'string', description: '要发送到 Mattermost 频道的消息内容（支持 Markdown）' },
        channel_name: { type: 'string', description: 'Mattermost 频道名称或显示名，例如 研发团队 或 dev-team；可先调用 mattermost_list_channels 查询' },
        channel_id: { type: 'string', description: 'Mattermost 频道 ID（与 channel_name 二选一）' },
        title: { type: 'string', description: '可选：任务标题' },
        repeat: { type: 'string', enum: ['once', 'daily'], description: '重复方式：once 仅一次（默认）；daily 每天同一时间重复' },
      },
      required: ['when', 'message'],
    },
  },
  {
    name: 'schedule_list',
    description: '查看本机已创建的定时任务列表（任务 ID、下次执行时间、发送频道、消息内容、上次执行结果/错误）。',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['all', 'active'], description: 'all 全部（默认）；active 仅等待执行中的任务' },
      },
    },
  },
  {
    name: 'schedule_cancel',
    description: '按任务 ID 取消一个等待执行的定时任务。取消前可先调用 schedule_list 确认任务 ID。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '定时任务 ID，例如 job_xxx' },
      },
      required: ['id'],
    },
  },
  {
    name: 'schedule_parse_time',
    description: '解析时间文本为本机时区的具体执行时间（用于确认「明天 9:30」等解析结果，只解析不创建任务）。',
    inputSchema: {
      type: 'object',
      properties: {
        when: { type: 'string', description: '时间文本，例如 明天 9:30 / 2026-12-30 09:30 / 10分钟后' },
      },
      required: ['when'],
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

async function handle(msg) {
  const { id, method, params } = msg || {};
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'sbot-schedule', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'initialized' || method === 'notifications/initialized') return;
  if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }
  if (method === 'tools/call') {
    try {
      const name = params?.name;
      const args = params?.arguments || {};
      let text = '';
      if (name === 'schedule_message') text = await scheduleMessage(args);
      else if (name === 'schedule_list') text = await scheduleList(args);
      else if (name === 'schedule_cancel') text = await scheduleCancel(args);
      else if (name === 'schedule_parse_time') text = await parseTime(args);
      else throw new Error('未知工具：' + String(name));
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } });
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '操作失败：' + String(e?.message ?? e) }], isError: true } });
    }
    return;
  }
  if (id !== undefined) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch { return; }
  void handle(msg);
});
`;

export function ensureScheduleMcp(): string {
  const dir = join(dataDir, 'opencode', 'mcp');
  const file = join(dir, 'sbot-schedule-mcp.mjs');
  try {
    mkdirSync(dir, { recursive: true });
    let same = false;
    try { same = existsSync(file) && readFileSync(file, 'utf8') === SCHEDULE_MCP_SOURCE; } catch { same = false; }
    if (!same) writeFileSync(file, SCHEDULE_MCP_SOURCE, 'utf8');
    return file;
  } catch {
    return '';
  }
}

/** 始终注册到执行引擎：智能体可通过定时任务工具创建/查看/取消定时任务 */
export function scheduleMcpConfig(): Record<string, unknown> | null {
  const script = ensureScheduleMcp();
  if (!script) return null;
  const port = Number(process.env.PORT ?? 8787);
  return {
    type: 'local',
    command: [process.execPath, script],
    environment: {
      ELECTRON_RUN_AS_NODE: '1',
      SBOT_LOCAL_URL: `http://127.0.0.1:${port}`,
    },
    timeout: { startup: 30000 },
    enabled: true,
  };
}
