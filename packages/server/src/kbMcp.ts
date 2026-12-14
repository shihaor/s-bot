import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getSettings } from './repo.js';

/**
 * 知识库检索工具（MCP）：把 RAGFlow 检索做成执行引擎能调用的工具，
 * 智能体可以自己换关键词多查几轮，而不是每轮消息只被动塞 4 段。
 *
 * 用单文件 JS 起一个 stdio MCP 服务：
 * - 开发态 process.execPath 就是 node；
 * - 打包后 process.execPath 是 S-BOT.exe，加 ELECTRON_RUN_AS_NODE=1 当 node 用。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

const KB_MCP_SOURCE = `import { createInterface } from 'node:readline';

const BASE = String(process.env.SBOT_RAGFLOW_URL || '').replace(/\\/+$/, '');
const KEY = String(process.env.SBOT_RAGFLOW_KEY || '');
const ENV_IDS = String(process.env.SBOT_KB_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);

const TOOL = {
  name: 'kb_search',
  description: [
    '在用户上传到 RAGFlow 的知识库里检索方案、规范、接口定义等内容。',
    '写代码前先查；一次没查到就换关键词再查，可以多轮调用。',
    '返回结果带文档名和相关度，回答时用 [n] 标注来源。',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '检索问题或关键词，可以写一句完整的话' },
      dataset_ids: { type: 'array', items: { type: 'string' }, description: '要查的知识库 id；不传就查全部已启用的知识库' },
      top_k: { type: 'number', description: '返回片段数，默认 8，最多 15' },
      document: { type: 'string', description: '只要文档名包含这个字符串的片段（可选）' },
    },
    required: ['query'],
  },
};

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

async function search(args) {
  if (!BASE) throw new Error('没有配置 RAGFlow 地址');
  const query = String(args?.query ?? '').trim();
  if (!query) throw new Error('query 不能为空');
  const ids = Array.isArray(args?.dataset_ids) && args.dataset_ids.length
    ? args.dataset_ids.map(String)
    : ENV_IDS;
  if (!ids.length) throw new Error('没有可用的知识库，请先在 S-BOT 里给智能体绑定知识库');
  const topK = Math.min(15, Math.max(1, Number(args?.top_k) || 8));

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  let json;
  try {
    const res = await fetch(BASE + '/api/v1/retrieval', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(KEY ? { authorization: 'Bearer ' + KEY } : {}) },
      body: JSON.stringify({
        question: query.slice(0, 500),
        dataset_ids: ids,
        top_k: Math.min(30, topK * 3),
        similarity_threshold: 0.15,
        page_size: 100,
      }),
      signal: ac.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error('RAGFlow 返回 ' + res.status + ': ' + text.slice(0, 200));
    json = JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }

  const raw = Array.isArray(json?.data?.chunks) ? json.data.chunks : Array.isArray(json?.data) ? json.data : [];
  const filter = String(args?.document || '').trim().toLowerCase();
  const seen = new Set();
  const out = [];
  for (const c of raw) {
    const text = String(c?.content ?? c?.text ?? '').trim();
    if (!text) continue;
    const doc = String(c?.document_keyword ?? c?.document_name ?? c?.doc_name ?? '未命名文档');
    if (filter && !doc.toLowerCase().includes(filter)) continue;
    const key = text.replace(/\\s+/g, ' ').slice(0, 160);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ doc, score: Number(c?.similarity ?? c?.score ?? 0), text });
    if (out.length >= topK) break;
  }

  if (!out.length) {
    return '没有检索到相关内容。可以换更具体的关键词再查一次，或确认这份文档已经在 RAGFlow 里解析完成。';
  }
  const body = out.map((c, i) => '[' + (i + 1) + '] ' + c.doc + '（相关度 ' + c.score.toFixed(2) + '）\\n' + c.text.slice(0, 2500)).join('\\n\\n');
  return '检索到 ' + out.length + ' 段：\\n\\n' + body;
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
        serverInfo: { name: 'sbot-kb', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'initialized' || method === 'notifications/initialized') return;
  if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: [TOOL] } }); return; }
  if (method === 'tools/call') {
    try {
      const text = await search(params?.arguments ?? {});
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError: false } });
    } catch (e) {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '检索失败：' + String(e?.message ?? e) }], isError: true } });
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

/** 写入 MCP 脚本，返回路径 */
export function ensureKbMcp(): string {
  const dir = join(dataDir, 'opencode', 'mcp');
  const file = join(dir, 'sbot-kb-mcp.mjs');
  try {
    mkdirSync(dir, { recursive: true });
    let same = false;
    try { same = existsSync(file) && readFileSync(file, 'utf8') === KB_MCP_SOURCE; } catch { same = false; }
    if (!same) writeFileSync(file, KB_MCP_SOURCE, 'utf8');
    return file;
  } catch {
    return '';
  }
}

/** 给执行引擎注册 kb_search 工具（RAGFlow 没配置就不注册） */
export function kbMcpConfig(): Record<string, unknown> | null {
  const s = getSettings();
  const base = (s.ragflowBaseUrl ?? '').trim();
  if (!base) return null;
  // 没有启用任何知识库时不注册，避免智能体调到一个必然报错的工具
  if (!(s.ragflowEnabledKbs ?? []).length) return null;
  const script = ensureKbMcp();
  if (!script) return null;
  return {
    type: 'local',
    command: [process.execPath, script],
    environment: {
      ELECTRON_RUN_AS_NODE: '1',
      SBOT_RAGFLOW_URL: base.replace(/\/+$/, ''),
      SBOT_RAGFLOW_KEY: s.ragflowApiKey ?? '',
      SBOT_KB_IDS: (s.ragflowEnabledKbs ?? []).join(','),
    },
    timeout: { startup: 30000 },
    enabled: true,
  };
}
