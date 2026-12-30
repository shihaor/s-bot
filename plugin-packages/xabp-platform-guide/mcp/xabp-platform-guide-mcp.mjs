#!/usr/bin/env node
/**
 * S-BOT XABP 平台使用答疑 MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 *
 * 内置知识库位于 ../knowledge：
 * - 01~07 为根据平台源码与手册整理的专题指南（平台概览、快速接入、SDK、登录方式拓展、ZIP 子应用部署、前端微前端、功能与运维 FAQ）
 * - manuals/ 为平台仓库文档及《创新攻坚》手册原文整理（平台说明、关键操作、审计、业务中台使用指南、登录方式拓展、业务模板、qiankun、定时任务等）
 *
 * 工具：
 * - xabp_platform_search    关键词检索知识库（返回文档、章节、片段）
 * - xabp_platform_list_docs 列出内置文档/手册
 * - xabp_platform_get_doc   读取指定文档/章节正文
 */
import readline from 'node:readline';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SERVER_NAME = 'sbot-xabp-platform-guide-mcp';
const SERVER_VERSION = '1.0.0';
const HERE = dirname(fileURLToPath(import.meta.url));
const KNOWLEDGE_DIR = resolve(HERE, '..', 'knowledge');
const MAX_TOOL_TEXT = 20000;

function toPosix(p) {
  return String(p).split(sep).join('/');
}

function walkMarkdown(dir, out = []) {
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) walkMarkdown(full, out);
    else if (e.isFile() && e.name.toLowerCase().endsWith('.md')) out.push(full);
  }
  return out;
}

function normText(s) {
  return String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function parseDoc(fullPath) {
  const rel = toPosix(relative(KNOWLEDGE_DIR, fullPath));
  const id = rel.replace(/\.md$/i, '');
  const raw = readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n').replace(/^\uFEFF/, '');
  const lines = raw.split('\n');
  let title = '';
  let summary = '';
  for (const line of lines) {
    const hm = line.match(/^#\s+(.+?)\s*$/);
    if (hm && !title) { title = hm[1].trim(); continue; }
    if (title && !summary) {
      const t = line.trim();
      if (t && !t.startsWith('#') && !t.startsWith('>') && !t.startsWith('|') && !t.startsWith('```')) summary = t.slice(0, 160);
    }
    if (title && summary) break;
  }
  if (!title) title = id;

  // 按二级标题分节；正文说明性文字放在 heading 为空的节
  const rawSections = [];
  let cur = { heading: '', body: [] };
  for (const line of lines) {
    const hm = line.match(/^##\s+(.+?)\s*$/);
    if (hm) {
      rawSections.push(cur);
      cur = { heading: hm[1].trim(), body: [] };
    } else {
      cur.body.push(line);
    }
  }
  rawSections.push(cur);
  const sections = rawSections
    .map((s, i) => {
      const body = s.body.join('\n').trim();
      const heading = s.heading || (i === 0 ? '' : '');
      return {
        heading,
        body,
        headingNorm: normText(heading),
        norm: normText(`${heading}\n${body}`),
      };
    })
    .filter((s) => s.norm);
  if (!sections.length) sections.push({ heading: '', body: raw, headingNorm: '', norm: normText(raw) });

  return {
    id,
    rel,
    title,
    titleNorm: normText(title),
    category: id.startsWith('manuals/') ? 'manual' : 'guide',
    summary: summary || (sections[0]?.body || '').replace(/\s+/g, ' ').slice(0, 140),
    raw,
    chars: raw.length,
    sections,
  };
}

let cache = null;
function loadIndex() {
  if (cache) return cache;
  const docs = walkMarkdown(KNOWLEDGE_DIR).map(parseDoc);
  const entries = [];
  for (const doc of docs) {
    for (const sec of doc.sections) entries.push({ doc, sec });
  }
  cache = { docs, entries };
  return cache;
}

function addTerm(map, term, weight) {
  if (!term) return;
  map.set(term, (map.get(term) || 0) + weight);
}

/** 中文按 2/3-gram + 整段、英文/标识符按整词 + 分隔子词切分，兼顾中文语义和 FILE_STORE_PATH / ILoginCheckService 等标识符 */
function queryTerms(q) {
  const text = String(q ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const map = new Map();
  const chunks = text.match(/[\u4e00-\u9fff]+|[a-z0-9_.\/\\-]+/g) || [];
  for (const chunk of chunks) {
    if (/^[\u4e00-\u9fff]+$/.test(chunk)) {
      if (chunk.length === 1) {
        addTerm(map, chunk, 0.4);
      } else {
        addTerm(map, chunk, 2.4);
        for (let i = 0; i < chunk.length - 1; i++) addTerm(map, chunk.slice(i, i + 2), 1.6);
        for (let i = 0; i < chunk.length - 2; i++) addTerm(map, chunk.slice(i, i + 3), 1.1);
      }
    } else if (chunk.length >= 2) {
      addTerm(map, chunk, 3.0);
      for (const sub of chunk.split(/[_./\\-]+/)) {
        if (sub.length >= 2 && sub !== chunk) addTerm(map, sub, 0.8);
      }
    }
  }
  return map;
}

function countOcc(hay, needle, cap = 12) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  for (;;) {
    const at = hay.indexOf(needle, idx);
    if (at < 0) break;
    count++;
    if (count >= cap) break;
    idx = at + needle.length;
  }
  return count;
}

function makeSnippet(text, terms) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const lower = clean.toLowerCase();
  let pos = -1;
  for (const term of terms) {
    const at = lower.indexOf(term);
    if (at >= 0 && (pos < 0 || at < pos)) pos = at;
  }
  if (pos < 0) return clean.slice(0, 240);
  const start = Math.max(0, pos - 80);
  const end = Math.min(clean.length, pos + 220);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < clean.length ? '…' : '';
  return `${prefix}${clean.slice(start, end)}${suffix}`;
}

function searchDocs(query, limit = 6) {
  const q = String(query ?? '').trim();
  if (!q) return '请提供搜索关键词 query，例如：如何接入平台、登录方式拓展、ZIP 包放哪个目录、OIDC、SDK、关键操作审批。';
  const { entries } = loadIndex();
  const terms = queryTerms(q);
  if (!terms.size) return '搜索词太短或无法解析，请换用更具体的平台使用问题关键词。';
  const termList = [...terms.keys()];
  const phrase = normText(q);

  // 计算每个词的文档频率（按节计）
  const df = new Map();
  for (const term of termList) {
    let n = 0;
    for (const e of entries) {
      if (e.sec.norm.includes(term) || e.doc.titleNorm.includes(term)) n++;
    }
    df.set(term, n);
  }

  const scored = [];
  for (const e of entries) {
    let score = 0;
    const titleHay = `${e.doc.titleNorm} ${e.sec.headingNorm}`;
    for (const [term, weight] of terms.entries()) {
      const inTitle = countOcc(titleHay, term, 6);
      const inBody = countOcc(e.sec.norm, term, 12);
      if (!inTitle && !inBody) continue;
      const idf = Math.log(1 + entries.length / (1 + df.get(term)));
      const tf = inTitle * 5 + inBody;
      score += weight * (1 + Math.log(tf)) * idf;
    }
    if (score <= 0) continue;
    if (phrase.length >= 2 && e.sec.norm.includes(phrase)) score += 4;
    if (phrase.length >= 2 && e.doc.titleNorm.includes(phrase)) score += 6;
    scored.push({ e, score });
  }
  scored.sort((a, b) => b.score - a.score || a.e.doc.id.localeCompare(b.e.doc.id));

  const max = Math.min(12, Math.max(1, Number.isFinite(Number(limit)) ? Number(limit) : 6));
  const top = scored.slice(0, max);
  if (!top.length) {
    return `没有检索到与「${q}」直接匹配的内容。\n可以尝试更短的关键词（如：SDK、登录方式、ZIP、子应用、网关、过滤器、审计、关键操作、OIDC、前端、qiankun），或调用 xabp_platform_list_docs 查看全部内置文档与手册。`;
  }
  const lines = [`## 知识库检索结果：「${q}」`, ''];
  top.forEach((r, i) => {
    const { doc, sec } = r.e;
    const cat = doc.category === 'manual' ? '手册原文' : '指南';
    const where = sec.heading ? `§ ${sec.heading}` : '（概述）';
    lines.push(`${i + 1}. **${doc.title}** · ${where}`);
    lines.push(`   - 文档 ID：\`${doc.id}\`（${cat}）`);
    lines.push(`   - 片段：${makeSnippet(sec.body || doc.summary, termList)}`);
  });
  lines.push('');
  lines.push('> 需要完整步骤/代码/配置示例时，调用 `xabp_platform_get_doc(doc_id, section)` 读取对应章节；回答时请说明依据的文档/手册来源。');
  return lines.join('\n');
}

function findDoc(rawId) {
  const { docs } = loadIndex();
  const q = String(rawId ?? '').trim().replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
  if (!q) return null;
  return (
    docs.find((d) => d.id.toLowerCase() === q)
    || docs.find((d) => d.id.toLowerCase().endsWith(`/${q}`))
    || docs.find((d) => d.title.toLowerCase() === q)
    || docs.find((d) => d.title.toLowerCase().includes(q) && q.length >= 2)
    || null
  );
}

function getDoc(rawId, section, maxCharsRaw) {
  const doc = findDoc(rawId);
  if (!doc) {
    return `未找到文档：${rawId || '(空)'}。请先调用 xabp_platform_list_docs 查看可用文档 ID，或调用 xabp_platform_search 搜索。`;
  }
  const maxChars = Math.min(30000, Math.max(1000, Number.isFinite(Number(maxCharsRaw)) ? Number(maxCharsRaw) : 12000));
  let content = doc.raw.trim();
  let usedSection = '';
  const secQuery = String(section ?? '').trim().toLowerCase();
  if (secQuery) {
    const matched = doc.sections.filter((s) => s.headingNorm.includes(secQuery) || s.norm.includes(secQuery));
    if (!matched.length) {
      const heads = doc.sections.map((s) => s.heading).filter(Boolean).slice(0, 30).join('；');
      return `文档「${doc.title}」中没有匹配章节「${section}」。可用章节：${heads || '（无二级标题）'}。可省略 section 读取全文。`;
    }
    usedSection = matched.map((s) => s.heading).filter(Boolean).join(' / ');
    content = matched.map((s) => `${s.heading ? `## ${s.heading}\n\n` : ''}${s.body}`).join('\n\n').trim();
  }
  let truncated = false;
  if (content.length > maxChars) {
    content = content.slice(0, maxChars);
    truncated = true;
  }
  const head = [
    `# [${doc.id}] ${doc.title}`,
    '',
    `- 类型：${doc.category === 'manual' ? '手册原文' : '专题指南'}；来源文件：knowledge/${doc.rel}`,
    `- 本次读取：${usedSection ? `章节「${usedSection}」` : '整篇（或匹配章节）'}${truncated ? `；内容超过 ${maxChars} 字符已截断` : ''}`,
    '',
  ].join('\n');
  const tail = truncated
    ? `\n\n> 内容已截断（全文约 ${doc.chars} 字符）。可传入更精确的 section 关键词或增大 max_chars（最大 30000）继续读取。`
    : '';
  return `${head}${content}${tail}`;
}

function listDocs(category = 'all') {
  const { docs } = loadIndex();
  const cat = String(category ?? 'all').toLowerCase();
  const list = docs.filter((d) => (cat === 'guide' ? d.category === 'guide' : cat === 'manual' ? d.category === 'manual' : true));
  if (!list.length) return '没有找到内置知识文档。';
  const guides = list.filter((d) => d.category === 'guide');
  const manuals = list.filter((d) => d.category === 'manual');
  const lineOf = (d) => {
    const headings = d.sections.map((s) => s.heading).filter(Boolean).slice(0, 8).join('；');
    return `- \`${d.id}\`｜${d.title}｜约 ${d.chars} 字符${headings ? `｜章节：${headings}${d.sections.filter((s) => s.heading).length > 8 ? ' …' : ''}` : ''}`;
  };
  const out = ['## XABP 平台知识库文档列表', ''];
  if (guides.length) { out.push('### 专题指南（根据平台代码/手册整理，优先用于直接答疑）', ''); guides.forEach((d) => out.push(lineOf(d))); out.push(''); }
  if (manuals.length) { out.push('### 手册原文（平台仓库文档与《创新攻坚》手册）', ''); manuals.forEach((d) => out.push(lineOf(d))); out.push(''); }
  out.push('> 用 `xabp_platform_search(query)` 检索，或用 `xabp_platform_get_doc(doc_id, section)` 读取详情。');
  return out.join('\n');
}

const TOOLS = [
  {
    name: 'xabp_platform_search',
    description: '检索内置的 XABP 平台（XABP-RBAC / 能力共享平台 / 安全业务平台 / 业务中台）使用知识库与手册原文。适用于任何平台使用疑问：如何接入平台、业务模板开发与部署、SDK 使用、登录方式拓展/第三方登录/OIDC、第三方应用 ZIP 包放哪个目录自动加载、子应用/微前端/qiankun、网关与鉴权、审计、关键操作审批、定时任务、系统参数/字典、运维升级等。返回匹配的文档 ID、章节和片段；回答详细操作前再调用 xabp_platform_get_doc 读取命中章节。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '用户的问题或关键词，例如：如何接入平台、第三方登录方式拓展、zip包放在哪个目录自动启动、OIDC 客户端、FILE_STORE_PATH、前后端如何联调、关键操作模板' },
        limit: { type: 'number', description: '返回条数，默认 6，最大 12' },
      },
      required: ['query'],
    },
  },
  {
    name: 'xabp_platform_list_docs',
    description: '列出插件内置的 XABP 平台专题指南与手册原文文档（ID、标题、字符数和章节标题）。不确定该查哪篇文档、或需要浏览手册目录时调用。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['all', 'guide', 'manual'], description: 'all=全部（默认），guide=专题指南，manual=手册原文' },
      },
    },
  },
  {
    name: 'xabp_platform_get_doc',
    description: '按文档 ID 读取内置 XABP 平台知识文档/手册正文；可传 section 关键词只读取匹配章节（如「ZIP 包放哪个目录」「方案 A」「业务模板」）；长文会按 max_chars 截断。',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string', description: '文档 ID（来自 xabp_platform_search 或 xabp_platform_list_docs），例如：04-登录方式拓展、05-第三方应用ZIP包与子应用部署、manuals/07-登录方式拓展' },
        section: { type: 'string', description: '可选：章节标题或关键词（不区分大小写，命中即返回该章节内容）' },
        max_chars: { type: 'number', description: '可选：最多返回字符数，默认 12000，范围 1000-30000' },
      },
      required: ['doc_id'],
    },
  },
];

export async function callTool(name, args = {}) {
  const a = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'xabp_platform_search':
      return searchDocs(a.query, a.limit);
    case 'xabp_platform_list_docs':
      return listDocs(a.category);
    case 'xabp_platform_get_doc':
      return getDoc(a.doc_id, a.section, a.max_chars);
    default:
      throw new Error(`未知工具：${name}`);
  }
}

function truncateToolText(text, max = MAX_TOOL_TEXT) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n\n……（结果过长已截断，共 ${s.length} 字符；请缩小查询范围或使用 xabp_platform_get_doc 指定 section）`;
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function logErr(msg) {
  try { process.stderr.write(`[xabp-platform-guide-mcp] ${msg}\n`); } catch { /* ignore */ }
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  if (!hasId) return; // 通知无需响应
  const id = msg.id;
  const method = String(msg.method ?? '');
  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: String(msg.params?.protocolVersion || '2024-11-05'),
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
        const text = truncateToolText(await callTool(name, args));
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `执行失败：${String(e?.message ?? e)}` }], isError: true } });
      }
      return;
    }
    if (method === 'resources/list') { send({ jsonrpc: '2.0', id, result: { resources: [] } }); return; }
    if (method === 'prompts/list') { send({ jsonrpc: '2.0', id, result: { prompts: [] } }); return; }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
}

function startServer() {
  loadIndex(); // 启动时预加载，尽早发现知识库异常
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try { msg = JSON.parse(text); } catch (e) { logErr(`JSON 解析失败：${String(e?.message ?? e)}`); return; }
    if (Array.isArray(msg)) { for (const item of msg) void handleMessage(item); }
    else void handleMessage(msg);
  });
  rl.on('close', () => process.exit(0));
  process.on('uncaughtException', (e) => logErr(`uncaught: ${String(e?.stack ?? e)}`));
  process.on('unhandledRejection', (e) => logErr(`unhandled: ${String(e?.stack ?? e)}`));
  logErr(`ready (${SERVER_NAME} v${SERVER_VERSION}), knowledge=${KNOWLEDGE_DIR}`);
}

let isMain = false;
try {
  if (process.argv[1]) isMain = pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
} catch { isMain = false; }
if (isMain) startServer();
