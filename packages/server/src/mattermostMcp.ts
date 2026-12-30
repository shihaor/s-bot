import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getSettings } from './repo.js';
import { latestMattermostSession } from './mattermostAuth.js';

/**
 * Mattermost 发送工具（MCP）：让智能体直接使用设置面板里配置的 Mattermost 身份
 * 向指定频道发送消息或上传本地附件，不需要把 token 暴露给模型。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

const MATTERMOST_MCP_SOURCE = `import { createInterface } from 'node:readline';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';

const BASE = String(process.env.SBOT_MM_URL || '').replace(/\\/+$/, '');
const TOKEN = String(process.env.SBOT_MM_TOKEN || '');
const FALLBACK = String(process.env.SBOT_MM_FALLBACK_TOKEN || '');
const MAX_FILE_BYTES = 50 * 1024 * 1024;

function requireConfig() {
  if (!BASE) throw new Error('S-BOT 还没有配置 Mattermost 地址（请在「设置 → Mattermost」填写地址）');
  if (!TOKEN) throw new Error('S-BOT 还没有配置 Mattermost 可用凭据：请在「设置 → Mattermost」填写 Bot Token，或保存 OAuth 配置后完成 Mattermost 单点登录');
}

async function mmFetch(path, init = {}) {
  requireConfig();
  const doFetch = (token) => fetch(BASE + '/api/v4' + path, {
    ...init,
    headers: {
      authorization: 'Bearer ' + token,
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(30000),
  });
  let res = await doFetch(TOKEN);
  if (res.status === 401 && FALLBACK) {
    await res.text().catch(() => '');
    res = await doFetch(FALLBACK);
  }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const detail = body?.message ? String(body.message) : text.slice(0, 200);
    if (res.status === 401) {
      throw new Error('Mattermost 凭据无效或已过期（HTTP 401）' + (detail ? '：' + detail : '') + '；请在「设置 → Mattermost」重新登录 Mattermost 或更新 Bot Token');
    }
    throw new Error('Mattermost ' + res.status + (detail ? '：' + detail : ''));
  }
  return body;
}

async function listChannels(query) {
  const q = String(query || '').trim().toLowerCase();
  const teams = await mmFetch('/users/me/teams?per_page=200');
  const out = [];
  for (const team of Array.isArray(teams) ? teams : []) {
    try {
      const chans = await mmFetch('/users/me/teams/' + encodeURIComponent(team.id) + '/channels?per_page=200');
      for (const ch of Array.isArray(chans) ? chans : []) {
        if (ch.type !== 'O' && ch.type !== 'P') continue;
        const item = {
          id: String(ch.id),
          name: String(ch.name || ''),
          displayName: String(ch.display_name || ch.name || ''),
          teamName: String(team.name || ''),
          type: String(ch.type || ''),
        };
        if (q && !(item.name + ' ' + item.displayName + ' ' + item.teamName).toLowerCase().includes(q)) continue;
        out.push(item);
      }
    } catch { /* 某个团队读不到不影响其他团队 */ }
  }
  return out;
}

async function uploadFile(channelId, filePath) {
  requireConfig();
  const p = String(filePath || '').trim();
  if (!p) throw new Error('附件路径为空');
  if (!existsSync(p)) throw new Error('附件不存在：' + p);
  const st = statSync(p);
  if (!st.isFile()) throw new Error('附件不是文件：' + p);
  if (st.size > MAX_FILE_BYTES) throw new Error('附件超过 50MB 限制：' + p);
  const bytes = readFileSync(p);
  const name = basename(p);
  const makeForm = () => {
    const fd = new FormData();
    fd.append('channel_id', channelId);
    fd.append('files', new Blob([bytes], { type: 'application/octet-stream' }), name);
    return fd;
  };
  const doFetch = (token) => fetch(BASE + '/api/v4/files?channel_id=' + encodeURIComponent(channelId), {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token },
    body: makeForm(),
    signal: AbortSignal.timeout(120000),
  });
  let res = await doFetch(TOKEN);
  if (res.status === 401 && FALLBACK) {
    await res.text().catch(() => '');
    res = await doFetch(FALLBACK);
  }
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const detail = body?.message ? String(body.message) : text.slice(0, 200);
    throw new Error('上传附件失败 Mattermost ' + res.status + (detail ? '：' + detail : ''));
  }
  return body;
}

async function sendChannel(args) {
  const channelId = String(args?.channel_id || '').trim();
  const message = String(args?.message || '').trim();
  if (!channelId) throw new Error('channel_id 不能为空；可以先调用 mattermost_list_channels 查询频道 ID');
  const filePaths = Array.isArray(args?.file_paths) ? args.file_paths.map(String).filter((x) => x.trim()) : [];
  if (!message && filePaths.length === 0) throw new Error('message 和 file_paths 不能同时为空');
  const fileIds = [];
  for (const fp of filePaths) {
    if (fileIds.length >= 10) throw new Error('单条消息最多上传 10 个附件');
    const up = await uploadFile(channelId, fp);
    const info = Array.isArray(up?.file_infos) ? up.file_infos[0] : null;
    if (info?.id) fileIds.push(String(info.id));
  }
  const post = await mmFetch('/posts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel_id: channelId, message, file_ids: fileIds }),
  });
  return '消息已发送到 Mattermost 频道。post_id=' + String(post?.id || '') + ' channel_id=' + channelId +
    (fileIds.length ? ' file_ids=' + fileIds.join(',') : '');
}

const TOOLS = [
  {
    name: 'mattermost_send_channel',
    description: '使用 S-BOT 设置中配置的 Mattermost 身份向指定频道发送消息，支持在 message 里写 @here/@channel 等提及，也支持通过 file_paths 上传本地文件附件。发送前必须确认频道 ID 正确（可先用 mattermost_list_channels 查询）。',
    inputSchema: {
      type: 'object',
      properties: {
        channel_id: { type: 'string', description: 'Mattermost 频道 ID，例如从频道 URL 或 mattermost_list_channels 获取的 26 位 ID' },
        message: { type: 'string', description: '消息正文，支持 Markdown 和 @here/@channel 提及' },
        file_paths: { type: 'array', items: { type: 'string' }, description: '可选：要上传的本地文件绝对路径列表（最多 10 个，单文件不超过 50MB）' },
      },
      required: ['channel_id'],
    },
  },
  {
    name: 'mattermost_list_channels',
    description: '列出当前 Mattermost 账号可访问的公开/私有频道（返回频道 ID、名称、显示名、团队），用于发送消息前查找 channel_id。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：按频道名/显示名/团队名过滤的关键词' },
      },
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
        serverInfo: { name: 'sbot-mattermost', version: '1.0.0' },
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
      if (name === 'mattermost_send_channel') text = await sendChannel(args);
      else if (name === 'mattermost_list_channels') {
        const list = await listChannels(args?.query || '');
        text = list.length
          ? '可用频道（' + list.length + ' 个）：\\n' + list.map((c) => '- ' + c.id + ' | #' + c.displayName + ' | ' + c.name + ' | ' + c.teamName + ' | ' + (c.type === 'P' ? '私有' : '公开')).join('\\n')
          : '没有找到可用频道（或没有匹配关键词）。';
      } else throw new Error('未知工具：' + String(name));
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } });
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '操作失败：' + String(e?.message ?? e) }], isError: true } });
    }
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found: ' + method } });
  }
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

export function ensureMattermostMcp(): string {
  const dir = join(dataDir, 'opencode', 'mcp');
  const file = join(dir, 'sbot-mattermost-mcp.mjs');
  try {
    mkdirSync(dir, { recursive: true });
    let same = false;
    try { same = existsSync(file) && readFileSync(file, 'utf8') === MATTERMOST_MCP_SOURCE; } catch { same = false; }
    if (!same) writeFileSync(file, MATTERMOST_MCP_SOURCE, 'utf8');
    return file;
  } catch {
    return '';
  }
}

/**
 * 给执行引擎注册 Mattermost MCP。
 * 即使暂时没有可用凭据也注册工具：工具调用时会返回明确的「未配置 / 凭据失效」错误，
 * 避免模型找不到工具后只回复“工具不可用、工具未加载”，让用户能知道具体要配置什么。
 */
export function mattermostMcpConfig(): Record<string, unknown> | null {
  const s = getSettings();
  const url = (s.mattermostUrl ?? '').trim().replace(/\/+$/, '');
  if (!url) return null;
  const botToken = (s.mattermostToken ?? '').trim();
  const mm = latestMattermostSession();
  const ssoToken = (mm?.mmAccessToken ?? '').trim();
  const token = ssoToken || botToken;
  const script = ensureMattermostMcp();
  if (!script) return null;
  return {
    type: 'local',
    command: [process.execPath, script],
    environment: {
      ELECTRON_RUN_AS_NODE: '1',
      SBOT_MM_URL: url,
      SBOT_MM_TOKEN: token,
      SBOT_MM_FALLBACK_TOKEN: ssoToken && botToken && botToken !== ssoToken ? botToken : '',
    },
    timeout: { startup: 30000 },
    enabled: true,
  };
}
