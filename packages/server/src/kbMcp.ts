import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getSettings, listAgents } from './repo.js';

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
    '调用时请优先传入当前智能体已绑定的知识库 id（dataset_ids），一次没查到就换关键词再查。',
    '返回结果带文档名和相关度，回答时用 [n] 标注来源。',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '检索问题或关键词，可以写一句完整的话' },
      dataset_ids: { type: 'array', items: { type: 'string' }, description: '要查的知识库 id 数组；建议传当前智能体绑定的知识库 id，不传则查 S-BOT 已启用/已绑定的全部知识库' },
      top_k: { type: 'number', description: '返回片段数，默认 8，最多 15' },
      document: { type: 'string', description: '只要文档名包含这个字符串的片段（可选）' },
    },
    required: ['query'],
  },
};

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\\n');
}

function normalizeIds(value) {
  if (Array.isArray(value)) return value.map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
  if (typeof value === 'string') return value.split(/[,，\\s]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function authHeaders(json) {
  return { ...(json ? { 'content-type': 'application/json' } : {}), ...(KEY ? { authorization: 'Bearer ' + KEY } : {}) };
}

function chunksOf(json) {
  if (json && json.code !== undefined && Number(json.code) !== 0) {
    throw new Error('RAGFlow 检索失败（code=' + json.code + '）：' + String(json.message || json.msg || '未知错误'));
  }
  return Array.isArray(json && json.data && json.data.chunks)
    ? json.data.chunks
    : Array.isArray(json && json.data) ? json.data : [];
}

async function requestRetrieval(query, ids, threshold) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    // RAGFlow v0.27+/v1.0 要求 rerank_candidates_count >= page * page_size（默认 page_size=30、rerank_candidates_count=100）；
    // 旧版本会把 top_k 当作向量召回上限，不传时默认 1024，新旧版本都兼容。
    const res = await fetch(BASE + '/api/v1/retrieval', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({
        question: query.slice(0, 500),
        dataset_ids: ids,
        page: 1,
        page_size: 30,
        rerank_candidates_count: 100,
        similarity_threshold: threshold,
      }),
      signal: ac.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error('RAGFlow 返回 HTTP ' + res.status + ': ' + text.slice(0, 240));
    let json;
    try { json = JSON.parse(text); } catch { throw new Error('RAGFlow 返回非 JSON：' + text.slice(0, 200)); }
    return chunksOf(json);
  } finally {
    clearTimeout(timer);
  }
}

async function describeDatasets(ids) {
  const notes = [];
  for (const id of ids.slice(0, 6)) {
    try {
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 8000);
      try {
        const res = await fetch(BASE + '/api/v1/datasets/' + encodeURIComponent(id) + '/documents?page=1&page_size=100', {
          headers: authHeaders(false),
          signal: ac.signal,
        });
        const text = await res.text();
        if (!res.ok) { notes.push(id + ': 文档列表 HTTP ' + res.status); continue; }
        let j;
        try { j = JSON.parse(text); } catch { notes.push(id + ': 文档列表返回非 JSON'); continue; }
        if (j && j.code !== undefined && Number(j.code) !== 0) { notes.push(id + ': ' + String(j.message || ('code=' + j.code))); continue; }
        const docs = Array.isArray(j && j.data && j.data.docs) ? j.data.docs : Array.isArray(j && j.data) ? j.data : [];
        const total = Number(j && j.data && j.data.total != null ? j.data.total : docs.length) || docs.length;
        let done = 0;
        let chunks = 0;
        for (const d of docs) {
          if (Number(d && (d.run != null ? d.run : d.status)) === 3) done += 1;
          chunks += Number(d && (d.chunk_count != null ? d.chunk_count : d.chunk_num)) || 0;
        }
        notes.push(id + ': 文档 ' + total + ' 个，已完成 ' + done + ' 个，分块 ' + chunks + ' 个');
      } finally { clearTimeout(timer); }
    } catch (e) {
      notes.push(id + ': 诊断失败（' + String(e && e.message ? e.message : e) + '）');
    }
  }
  return notes.join('；');
}

async function search(args) {
  if (!BASE) throw new Error('没有配置 RAGFlow 地址');
  const query = String(args && args.query != null ? args.query : '').trim();
  if (!query) throw new Error('query 不能为空');
  const argIds = normalizeIds(args && args.dataset_ids);
  const ids = argIds.length ? argIds : ENV_IDS;
  if (!ids.length) throw new Error('没有可用的知识库，请先在 S-BOT 里给智能体绑定知识库，或调用时传 dataset_ids');
  const topK = Math.min(15, Math.max(1, Number(args && args.top_k) || 8));

  let raw = await requestRetrieval(query, ids, 0.15);
  let lowThreshold = false;
  if (!raw.length) {
    // 有些版本的 RAGFlow 对相似度阈值过滤较严：空结果时用 0 阈值兜底再查一次，
    // 避免把「阈值未命中」误报成「知识库没有任何内容」。
    const fallback = await requestRetrieval(query, ids, 0);
    if (fallback.length) { raw = fallback; lowThreshold = true; }
  }

  const filter = String(args && args.document != null ? args.document : '').trim().toLowerCase();
  const seen = new Set();
  const out = [];
  for (const c of raw) {
    const text = String(c && (c.content != null ? c.content : (c.content_with_weight != null ? c.content_with_weight : c.text)) || '').trim();
    if (!text) continue;
    const doc = String(c && (c.document_keyword || c.docnm_kwd || c.document_name || c.doc_name) || '未命名文档');
    if (filter && !doc.toLowerCase().includes(filter)) continue;
    const key = text.replace(/\\s+/g, ' ').slice(0, 160);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ doc, score: Number(c && (c.similarity != null ? c.similarity : c.score)) || 0, text });
    if (out.length >= topK) break;
  }

  if (!out.length) {
    let diag = '';
    try { diag = await describeDatasets(ids); } catch { /* ignore */ }
    return '在知识库 [' + ids.join(', ') + '] 中没有检索到相关内容。'
      + (diag ? '数据集状态：' + diag + '。' : '')
      + '可以换更具体的关键词再查一次，或在 S-BOT 的 RAGFlow 知识库管理中确认文档是否已解析完成。';
  }
  const body = out.map((c, i) => '[' + (i + 1) + '] ' + c.doc + '（相关度 ' + c.score.toFixed(2) + '）\\n' + c.text.slice(0, 2500)).join('\\n\\n');
  const note = lowThreshold ? '（首次按相关度阈值未命中，已用低阈值兜底返回以下结果，请结合内容判断是否相关）\\n\\n' : '';
  return '检索到 ' + out.length + ' 段：\\n\\n' + note + body;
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
        serverInfo: { name: 'sbot-kb', version: '1.1.0' },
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
  // 工具默认查询的知识库 = 设置里启用的知识库 + 智能体已绑定的知识库。
  // 仅绑定但没在「知识库管理」里启用的数据集也要可用于检索（提示词里模型会显式传 dataset_ids）。
  const bound = listAgents().flatMap((a) => (a.kbIds ?? []).map((id) => String(id ?? '').trim()));
  const ids = [...new Set([...(s.ragflowEnabledKbs ?? []), ...bound].map((id) => String(id ?? '').trim()).filter(Boolean))];
  if (!ids.length) return null;
  const script = ensureKbMcp();
  if (!script) return null;
  return {
    type: 'local',
    command: [process.execPath, script],
    environment: {
      ELECTRON_RUN_AS_NODE: '1',
      SBOT_RAGFLOW_URL: base.replace(/\/+$/, ''),
      SBOT_RAGFLOW_KEY: s.ragflowApiKey ?? '',
      SBOT_KB_IDS: ids.join(','),
    },
    timeout: { startup: 30000 },
    enabled: true,
  };
}
