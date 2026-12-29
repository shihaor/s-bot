#!/usr/bin/env node
/**
 * S-BOT 仓库上下文记忆 MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 * 每个仓库维护固定索引 <repo>/.sbot/repo-context.json（项目地图 + 问答记忆 + evidence hash），
 * 向量缓存单独保存在 .vectors.json（可自动写入 .gitignore），默认 bge-m3 @ http://10.200.25.17:8001/v1。
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const SERVER_NAME = 'sbot-repo-context-memory';
const SERVER_VERSION = '1.0.0';
const DEFAULT_EMBEDDING_URL = 'http://10.200.25.17:8001/v1';
const DEFAULT_EMBEDDING_MODEL = 'bge-m3';
const DEFAULT_INDEX_FILE = '.sbot/repo-context.json';
const DEFAULT_EXCLUDES = ['.git', '.sbot', '.idea', '.gradle', '.settings', 'node_modules', 'target', 'build', 'out', 'dist', 'coverage', 'bin', 'obj', '.next', '.venv', 'venv'];
const SCHEMA_VERSION = 1;

function envBool(name, def) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  return !/^(false|0|off|no)$/i.test(String(raw).trim());
}

function envNumber(name, def, min, max) {
  const n = Number(process.env[name]);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

const EMBEDDING_BASE_URL = (String(process.env.RC_EMBEDDING_BASE_URL ?? '').trim() || DEFAULT_EMBEDDING_URL);
const EMBEDDING_MODEL_CFG = (String(process.env.RC_EMBEDDING_MODEL ?? '').trim() || DEFAULT_EMBEDDING_MODEL);
const EMBEDDING_API_KEY = String(process.env.RC_EMBEDDING_API_KEY ?? '').trim();
const EMBEDDING_ENABLED = envBool('RC_EMBEDDING_ENABLED', true);
const EMBEDDING_MIN_SCORE = envNumber('RC_EMBEDDING_MIN_SCORE', 0.35, 0, 1);
const EMBEDDING_TIMEOUT_MS = envNumber('RC_EMBEDDING_TIMEOUT_MS', 10000, 1000, 60000);
const DEFAULT_REPOS = String(process.env.RC_DEFAULT_REPOS ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const AUTO_INIT = envBool('RC_AUTO_INIT', true);
const AUTO_GITIGNORE = envBool('RC_AUTO_GITIGNORE', true);
const INDEX_FILE_CFG = String(process.env.RC_INDEX_FILE ?? '').trim() || DEFAULT_INDEX_FILE;
const MAX_ENTRIES = envNumber('RC_MAX_ENTRIES', 500, 10, 5000);
const MAX_EVIDENCE = envNumber('RC_MAX_EVIDENCE', 8, 1, 30);
const CONFIG_EXCLUDES = String(process.env.RC_EXCLUDE_DIRS ?? '').split(/[,，\n]/).map((s) => s.trim()).filter(Boolean);
const EXCLUDES = new Set([...DEFAULT_EXCLUDES, ...CONFIG_EXCLUDES]);

function logErr(msg) {
  try { process.stderr.write(`[repo-context-mcp] ${msg}\n`); } catch { /* ignore */ }
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function hashLabel(hex) {
  return `sha256:${hex}`;
}

function parseMaybeJson(raw) {
  try { return JSON.parse(raw); } catch { return null; }
}

/* ---------- 向量模型客户端 ---------- */

let detectedModel = '';

function normalizeEmbeddingBase(raw) {
  let s = String(raw ?? '').trim() || DEFAULT_EMBEDDING_URL;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  s = s.replace(/\/+$/, '');
  if (/\/embeddings$/i.test(s)) s = s.slice(0, -'/embeddings'.length);
  return s;
}

function embeddingEndpoints() {
  const base = normalizeEmbeddingBase(EMBEDDING_BASE_URL);
  return { base, embeddingsUrl: `${base}/embeddings`, modelsUrl: `${base}/models` };
}

function embeddingHeaders() {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (EMBEDDING_API_KEY) headers.authorization = `Bearer ${EMBEDDING_API_KEY}`;
  return headers;
}

async function resolveEmbeddingModel() {
  if (EMBEDDING_MODEL_CFG) return EMBEDDING_MODEL_CFG;
  if (detectedModel) return detectedModel;
  const { modelsUrl } = embeddingEndpoints();
  let res;
  try {
    res = await fetch(modelsUrl, { headers: embeddingHeaders(), signal: AbortSignal.timeout(Math.min(EMBEDDING_TIMEOUT_MS, 8000)) });
  } catch (e) {
    throw new Error(`向量模型未配置且无法访问 ${modelsUrl}：${String(e?.message ?? e)}`);
  }
  if (!res.ok) throw new Error(`向量服务 /models 返回 HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
  const ids = list.map((x) => String(x?.id ?? x?.name ?? x?.model ?? '')).filter(Boolean);
  if (!ids.length) throw new Error('向量服务 /models 未返回可用模型，请在插件配置填写 embeddingModel');
  detectedModel = ids.find((id) => /bge|embed|m3/i.test(id)) ?? ids[0];
  return detectedModel;
}

function extractEmbeddings(body, count) {
  const list = Array.isArray(body?.data) ? body.data : Array.isArray(body?.embeddings) ? body.embeddings.map((e) => ({ embedding: e })) : null;
  if (!list) throw new Error('向量服务返回格式不正确（缺少 data[].embedding）');
  const sorted = list.map((item, i) => ({ item, idx: Number.isFinite(Number(item?.index)) ? Number(item.index) : i }))
    .sort((a, b) => a.idx - b.idx)
    .map((x) => x.item);
  const vectors = [];
  for (const item of sorted) {
    const emb = item?.embedding;
    if (!Array.isArray(emb) || !emb.length) throw new Error('向量服务返回空向量');
    vectors.push(emb.map((v) => Number(v)));
  }
  if (count && vectors.length !== count) throw new Error(`向量服务返回数量不匹配：期望 ${count}，实际 ${vectors.length}`);
  return vectors;
}

async function embedOnce(text, model) {
  const { embeddingsUrl } = embeddingEndpoints();
  const res = await fetch(embeddingsUrl, {
    method: 'POST',
    headers: embeddingHeaders(),
    body: JSON.stringify({ model, input: String(text ?? '') }),
    signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS),
  });
  const raw = await res.text();
  let body = null;
  try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
  if (!res.ok) {
    const msg = body?.error?.message || body?.message || raw.slice(0, 200);
    throw new Error(`向量服务 HTTP ${res.status}${msg ? `：${msg}` : ''}`);
  }
  if (!body) throw new Error('向量服务返回非 JSON 响应');
  return extractEmbeddings(body, 1)[0];
}

async function embedTexts(texts) {
  if (!EMBEDDING_ENABLED) throw new Error('向量语义检索已关闭');
  const list = (Array.isArray(texts) ? texts : [texts]).map((t) => String(t ?? ''));
  if (!list.length) return [];
  const model = await resolveEmbeddingModel();
  if (list.length === 1) return [await embedOnce(list[0], model)];
  const { embeddingsUrl } = embeddingEndpoints();
  try {
    const res = await fetch(embeddingsUrl, {
      method: 'POST',
      headers: embeddingHeaders(),
      body: JSON.stringify({ model, input: list }),
      signal: AbortSignal.timeout(EMBEDDING_TIMEOUT_MS + 5000),
    });
    const raw = await res.text();
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    if (!res.ok) {
      const msg = body?.error?.message || body?.message || raw.slice(0, 200);
      throw new Error(`向量服务 HTTP ${res.status}${msg ? `：${msg}` : ''}`);
    }
    if (!body) throw new Error('向量服务返回非 JSON 响应');
    return extractEmbeddings(body, list.length);
  } catch (batchErr) {
    // 有些向量服务不支持批量 input，退回逐条请求
    const out = [];
    for (const t of list) out.push(await embedOnce(t, model));
    return out;
  }
}

/* ---------- 向量编解码 / 余弦 ---------- */

function encodeVector(vec) {
  const buf = Buffer.alloc(vec.length * 4);
  for (let i = 0; i < vec.length; i++) buf.writeFloatLE(Number(vec[i]) || 0, i * 4);
  return buf.toString('base64');
}

function decodeVector(b64) {
  try {
    const buf = Buffer.from(String(b64 ?? ''), 'base64');
    const n = Math.floor(buf.length / 4);
    const out = new Array(n);
    for (let i = 0; i < n; i++) out[i] = buf.readFloatLE(i * 4);
    return out;
  } catch {
    return [];
  }
}

function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || !a.length || a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = Number(a[i]) || 0, y = Number(b[i]) || 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na <= 0 || nb <= 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/* ---------- 仓库路径 / 索引路径 / .gitignore ---------- */

function normalizeIndexRel(raw) {
  let rel = String(raw ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '') || DEFAULT_INDEX_FILE;
  if (path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel) || rel.split('/').some((s) => s === '..' || s === '')) {
    throw new Error(`索引文件路径必须是仓库内相对路径：${raw}`);
  }
  if (!/\.json$/i.test(rel)) rel += '.json';
  return rel;
}

const INDEX_REL = normalizeIndexRel(INDEX_FILE_CFG);
const VECTOR_REL = INDEX_REL.replace(/\.json$/i, '') + '.vectors.json';

function findGitRoot(startDir) {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '';
}

function resolveRepoRoot(repoArg) {
  const candidates = [];
  if (repoArg !== undefined && repoArg !== null && String(repoArg).trim()) candidates.push(String(repoArg).trim());
  for (const p of DEFAULT_REPOS) candidates.push(p);
  candidates.push(process.cwd());
  for (const raw of candidates) {
    let abs;
    try { abs = path.resolve(raw); } catch { continue; }
    if (!fs.existsSync(abs)) continue;
    let dir = abs;
    try { if (fs.statSync(abs).isFile()) dir = path.dirname(abs); } catch { /* ignore */ }
    const gitRoot = findGitRoot(dir);
    if (gitRoot) return { root: gitRoot, isGitRepo: true };
    return { root: dir, isGitRepo: false };
  }
  throw new Error('找不到仓库路径：请传入 repoPath（仓库根目录/项目目录）或在插件配置「默认仓库路径」中填写');
}

function repoPaths(root) {
  return {
    indexFile: path.join(root, INDEX_REL),
    vectorsFile: path.join(root, VECTOR_REL),
    indexRel: INDEX_REL,
    vectorsRel: VECTOR_REL,
  };
}

function resolveInsideRepo(root, relPath) {
  const clean = String(relPath ?? '').trim().replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!clean || path.isAbsolute(clean) || /^[A-Za-z]:/.test(clean) || clean.split('/').some((s) => s === '..' || s === '')) {
    throw new Error(`文件路径必须是仓库内相对路径：${relPath}`);
  }
  const rootAbs = path.resolve(root);
  const full = path.resolve(rootAbs, clean);
  if (full !== rootAbs && !full.startsWith(rootAbs + path.sep)) {
    throw new Error(`文件路径越界：${relPath}`);
  }
  return { clean, full };
}

function isSensitiveRelPath(rel) {
  const p = String(rel ?? '').replace(/\\/g, '/');
  return /(^|\/)\.env($|\.)/i.test(p)
    || /\.(pem|key|p12|pfx|jks|keystore|crt)$/i.test(p)
    || /(^|\/)(id_rsa|id_dsa|id_ed25519|authorized_keys)$/i.test(p)
    || /(^|\/)(credentials|secrets?)(\.|$)/i.test(p)
    || /(^|\/)application[-_.]?(secret|prod)\.(ya?ml|properties)$/i.test(p);
}

function looksLikeSecret(text) {
  const s = String(text ?? '');
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(s)
    || /(?:password|passwd|pwd)\s*[:=]\s*\S{3,}/i.test(s)
    || /(?:api[_-]?key|access[_-]?token|secret(?:[_-]?key)?)\s*[:=]\s*["']?[A-Za-z0-9._\-]{8,}/i.test(s)
    || /\bBearer\s+[A-Za-z0-9._-]{16,}/i.test(s);
}

function gitignoreCovers(lines, rel) {
  const clean = rel.replace(/\\/g, '/').replace(/^\/+/, '');
  const parent = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : '';
  const base = clean.split('/').pop() || clean;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const norm = line.replace(/^\/+/, '').replace(/\\/g, '/');
    if (norm === clean || norm === `/${clean}`) return true;
    if (parent && (norm === `${parent}/` || norm === parent || norm === `${parent}/*`)) return true;
    if (norm.startsWith('*') && base.endsWith(norm.slice(1))) return true;
    if (norm === '*.vectors.json' && base.endsWith('.vectors.json')) return true;
    if (norm === '*.tmp' && base.endsWith('.tmp')) return true;
  }
  return false;
}

function ensureGitignore(root, isGitRepo) {
  if (!AUTO_GITIGNORE) return { updated: false, reason: 'disabled' };
  if (!isGitRepo) return { updated: false, reason: 'not a git repo' };
  const file = path.join(root, '.gitignore');
  let content = '';
  try { if (fs.existsSync(file)) content = fs.readFileSync(file, 'utf8'); } catch { return { updated: false, reason: 'read failed' }; }
  const lines = content.split(/\r?\n/);
  const wanted = [VECTOR_REL, `${VECTOR_REL}.tmp`, `${INDEX_REL}.tmp`];
  const missing = wanted.filter((rel) => !gitignoreCovers(lines, rel));
  if (!missing.length) return { updated: false, reason: 'already ignored' };
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  let prefix = '';
  if (content.length && !content.endsWith('\n')) prefix += eol;
  if (content.trim().length) prefix += eol;
  const block = `${prefix}# S-BOT repo-context local vector cache (generated automatically)${eol}${missing.join(eol)}${eol}`;
  try {
    fs.writeFileSync(file, content + block, 'utf8');
    return { updated: true, path: '.gitignore', added: missing };
  } catch (e) {
    return { updated: false, reason: String(e?.message ?? e) };
  }
}

function prepareRepo(repoArg) {
  const { root, isGitRepo } = resolveRepoRoot(repoArg);
  const paths = repoPaths(root);
  const gitignore = ensureGitignore(root, isGitRepo);
  return { root, isGitRepo, paths, gitignore };
}

/* ---------- 索引读写 / 项目地图 ---------- */

function readJsonFile(file) {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify(obj, null, 2);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, file);
  } catch {
    try { fs.unlinkSync(file); } catch { /* ignore */ }
    fs.renameSync(tmp, file);
  }
}

function gitInfo(root) {
  const run = (args) => {
    try {
      return execFileSync('git', ['-C', root, ...args], { timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).toString('utf8').trim();
    } catch {
      return '';
    }
  };
  const branch = run(['rev-parse', '--abbrev-ref', 'HEAD']);
  const head = run(['rev-parse', 'HEAD']);
  if (!branch && !head) return null;
  return { branch: branch || '', head: head || '' };
}

function buildOverview(root) {
  const stats = { files: 0, byExt: {}, topDirs: {}, keyFiles: [], modules: [], configFiles: [], entryPoints: [] };
  const keyNames = new Set([
    'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradle.properties',
    'go.mod', 'go.sum', 'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'CMakeLists.txt', 'Makefile',
    'Cargo.toml', 'requirements.txt', 'pyproject.toml', 'README.md', 'README.en.md', 'docker-compose.yml', 'docker-compose.yaml', 'Dockerfile',
    'application.yml', 'application.yaml', 'application.properties', 'bootstrap.yml', 'bootstrap.properties',
  ]);
  const scanCandidates = [];
  let readmeSummary = '';
  let packageScripts = null;
  let filesVisited = 0;
  const MAX_FILES = 3000;
  const walk = (dir) => {
    if (filesVisited >= MAX_FILES) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (filesVisited >= MAX_FILES) break;
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        if (EXCLUDES.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        filesVisited += 1;
        stats.files += 1;
        const ext = path.extname(entry.name).toLowerCase() || '(no ext)';
        stats.byExt[ext] = (stats.byExt[ext] || 0) + 1;
        const top = rel.includes('/') ? rel.split('/')[0] : '.';
        stats.topDirs[top] = (stats.topDirs[top] || 0) + 1;
        if (keyNames.has(entry.name)) {
          if (stats.keyFiles.length < 40) stats.keyFiles.push(rel);
          if (entry.name === 'README.md' && !readmeSummary) {
            try { readmeSummary = fs.readFileSync(full, 'utf8').slice(0, 800).trim(); } catch { /* ignore */ }
          }
          if (entry.name === 'package.json') {
            try {
              const pkg = JSON.parse(fs.readFileSync(full, 'utf8'));
              if (pkg && pkg.scripts && typeof pkg.scripts === 'object') {
                packageScripts = Object.keys(pkg.scripts).slice(0, 8).map((k) => `npm run ${k}`);
              }
            } catch { /* ignore */ }
          }
          if (/^(pom\.xml|build\.gradle(?:\.kts)?|settings\.gradle(?:\.kts)?|go\.mod|CMakeLists\.txt|Cargo\.toml)$/i.test(entry.name)) {
            if (stats.modules.length < 30) stats.modules.push(rel);
          }
        }
        if (/^(application.*\.(ya?ml|properties)|bootstrap.*\.(ya?ml|properties))$/i.test(entry.name)) {
          if (stats.configFiles.length < 30) stats.configFiles.push(rel);
        }
        const extLower = path.extname(entry.name).toLowerCase();
        if ((extLower === '.java' || extLower === '.go' || extLower === '.c' || extLower === '.cpp') && stats.entryPoints.length < 20) {
          scanCandidates.push({ full, rel, ext: extLower });
        }
      }
    }
  };
  walk(root);
  for (const cand of scanCandidates) {
    if (stats.entryPoints.length >= 20) break;
    try {
      const st = fs.statSync(cand.full);
      if (st.size > 512 * 1024) continue;
      const text = fs.readFileSync(cand.full, 'utf8');
      if (cand.ext === '.java' && /public\s+static\s+void\s+main\s*\(/.test(text)) {
        const cls = text.match(/\b(?:class|enum|record)\s+([A-Za-z_$][\w$]*)/)?.[1] || path.basename(cand.rel, '.java');
        stats.entryPoints.push(`${cand.rel}#${cls}.main`);
      } else if (cand.ext === '.go' && /^func\s+main\s*\(/m.test(text)) {
        stats.entryPoints.push(cand.rel);
      } else if ((cand.ext === '.c' || cand.ext === '.cpp') && /\bint\s+main\s*\(/.test(text)) {
        stats.entryPoints.push(cand.rel);
      }
    } catch { /* ignore */ }
  }
  const languageStats = Object.fromEntries(Object.entries(stats.byExt).sort((a, b) => b[1] - a[1]).slice(0, 15));
  const topDirs = Object.fromEntries(Object.entries(stats.topDirs).sort((a, b) => b[1] - a[1]).slice(0, 20));
  const keyFiles = stats.keyFiles;
  const commands = [];
  const has = (name) => keyFiles.some((k) => k === name);
  if (has('pom.xml')) commands.push('mvn test', 'mvn -DskipTests package');
  if (has('build.gradle') || has('build.gradle.kts')) commands.push('gradle test', 'gradle build');
  if (has('go.mod')) commands.push('go test ./...', 'go build ./...');
  if (has('CMakeLists.txt')) commands.push('cmake -S . -B build', 'cmake --build build', 'ctest --test-dir build --output-on-failure');
  if (has('Cargo.toml')) commands.push('cargo test', 'cargo build');
  if (packageScripts) commands.push(...packageScripts);
  return {
    repoName: path.basename(root),
    generatedAt: Date.now(),
    fileCount: stats.files,
    languageStats,
    topDirs,
    keyFiles,
    modules: stats.modules,
    configFiles: stats.configFiles,
    entryPoints: stats.entryPoints,
    commands: [...new Set(commands)],
    readmeSummary,
    git: gitInfo(root),
  };
}

function newIndex(root) {
  const now = Date.now();
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: {
      tool: SERVER_NAME,
      version: SERVER_VERSION,
      createdAt: now,
      updatedAt: now,
      lastOverviewAt: now,
      embeddingModel: EMBEDDING_MODEL_CFG,
    },
    overview: buildOverview(root),
    entries: [],
  };
}

function normalizeIndex(data, root) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('索引文件内容不是 JSON 对象');
  if (Number(data.schemaVersion) !== SCHEMA_VERSION) throw new Error(`不支持的索引 schemaVersion=${String(data.schemaVersion)}`);
  if (!Array.isArray(data.entries)) data.entries = [];
  if (!data.meta || typeof data.meta !== 'object') data.meta = { createdAt: Date.now(), updatedAt: Date.now() };
  if (!data.overview || typeof data.overview !== 'object') data.overview = buildOverview(root);
  return data;
}

function loadIndex(root, paths) {
  if (!fs.existsSync(paths.indexFile)) return null;
  const raw = parseMaybeJson(fs.readFileSync(paths.indexFile, 'utf8'));
  if (!raw) throw new Error(`索引文件不是合法 JSON：${paths.indexRel}（可备份后执行 context_rebuild 重建，但会丢失损坏文件里的条目）`);
  return normalizeIndex(raw, root);
}

function ensureIndex(root, paths, allowInit = true) {
  let index = loadIndex(root, paths);
  let initialized = false;
  if (!index) {
    if (!allowInit) throw new Error(`仓库索引不存在：${paths.indexRel}；请先执行 context_rebuild 或允许自动初始化`);
    index = newIndex(root);
    writeJsonAtomic(paths.indexFile, index);
    initialized = true;
  }
  return { index, initialized };
}

function saveIndex(paths, index) {
  index.meta = { ...(index.meta || {}), updatedAt: Date.now(), tool: SERVER_NAME, version: SERVER_VERSION };
  writeJsonAtomic(paths.indexFile, index);
}

/* ---------- 向量缓存 ---------- */

function loadVectorCache(paths) {
  const modelKey = EMBEDDING_MODEL_CFG || 'auto';
  const empty = { version: 1, model: modelKey, baseUrl: normalizeEmbeddingBase(EMBEDDING_BASE_URL), vectors: {} };
  const data = readJsonFile(paths.vectorsFile);
  if (!data || typeof data !== 'object' || !data.vectors || typeof data.vectors !== 'object') return empty;
  if ((data.model || '') !== modelKey) return empty;
  return { ...empty, ...data, vectors: data.vectors };
}

function saveVectorCache(paths, cache) {
  try { writeJsonAtomic(paths.vectorsFile, cache); } catch { /* ignore */ }
}

function entryEmbeddingText(entry) {
  return [
    String(entry.question || ''),
    ...(Array.isArray(entry.aliases) ? entry.aliases : []),
    ...(Array.isArray(entry.keywords) ? entry.keywords : []),
    String(entry.answer || '').slice(0, 500),
  ].filter(Boolean).join('\n');
}

function vectorValidForEntry(cache, entry) {
  const textHash = hashLabel(sha256(entryEmbeddingText(entry)));
  const item = cache.vectors?.[entry.id];
  return item && item.textHash === textHash && typeof item.vector === 'string' ? item : null;
}

async function computeEntryVector(entry, cache, paths) {
  const text = entryEmbeddingText(entry);
  const textHash = hashLabel(sha256(text));
  const vec = await embedTexts([text]);
  const vector = vec[0];
  const model = await resolveEmbeddingModel().catch(() => EMBEDDING_MODEL_CFG);
  cache.vectors[entry.id] = { textHash, vector: encodeVector(vector), model, updatedAt: Date.now() };
  saveVectorCache(paths, cache);
  entry.embedding = { model, textHash, updatedAt: Date.now(), pending: false };
  return vector;
}

async function backfillVectors(entries, cache, paths) {
  const missing = [];
  for (const e of entries) {
    if (!vectorValidForEntry(cache, e)) missing.push(e);
  }
  if (!missing.length) return;
  const limit = missing.slice(0, 20);
  const texts = limit.map(entryEmbeddingText);
  const vectors = await embedTexts(texts);
  const model = await resolveEmbeddingModel().catch(() => EMBEDDING_MODEL_CFG);
  limit.forEach((e, i) => {
    cache.vectors[e.id] = { textHash: hashLabel(sha256(texts[i])), vector: encodeVector(vectors[i]), model, updatedAt: Date.now() };
    e.embedding = { model, textHash: hashLabel(sha256(texts[i])), updatedAt: Date.now(), pending: false };
  });
  saveVectorCache(paths, cache);
}

/* ---------- 文本检索（关键词 / 中文 bigram） ---------- */

function normalizeForSearch(text) {
  return String(text ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
}

function queryTerms(text, extraKeywords = []) {
  const raw = `${text} ${(extraKeywords || []).join(' ')}`.toLowerCase();
  const terms = new Set();
  for (const m of raw.match(/[a-z0-9_.$#-]{2,}/g) || []) terms.add(m);
  for (const run of raw.match(/[\u4e00-\u9fff]+/g) || []) {
    if (run.length <= 4) terms.add(run);
    else {
      for (let i = 0; i < run.length - 1; i++) terms.add(run.slice(i, i + 2));
      terms.add(run.slice(0, Math.min(6, run.length)));
    }
  }
  return [...terms].filter((t) => t.length >= 1);
}

function keywordScore(entry, question, extraKeywords = []) {
  const q = normalizeForSearch(question);
  if (!q) return 0;
  const aliases = (Array.isArray(entry.aliases) ? entry.aliases : []).map(normalizeForSearch);
  const entryQ = normalizeForSearch(entry.question);
  if (entryQ === q || aliases.includes(q)) return 1;
  const hay = normalizeForSearch([
    entry.question,
    ...(entry.aliases || []),
    ...(entry.keywords || []),
    ...(entry.tags || []),
    entry.answer,
  ].join(' '));
  let boost = 0;
  if (entryQ && (entryQ.includes(q) || q.includes(entryQ))) boost = Math.max(boost, 0.85);
  for (const a of aliases) {
    if (a && (a.includes(q) || q.includes(a))) boost = Math.max(boost, 0.85);
  }
  const terms = queryTerms(question, extraKeywords);
  if (!terms.length) return boost;
  let hit = 0;
  for (const t of terms) {
    if (hay.includes(t)) hit += t.length >= 2 ? 1 : 0.5;
  }
  const termScore = Math.min(1, hit / terms.length);
  return Math.max(boost, termScore);
}

function round3(n) {
  return Math.round((Number(n) || 0) * 1000) / 1000;
}

/* ---------- evidence 校验 ---------- */

function normalizeStringArray(v) {
  if (Array.isArray(v)) return [...new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean))];
  if (typeof v === 'string' && v.trim()) return [...new Set(v.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean))];
  return [];
}

function parseLineNumber(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function normalizeEvidence(root, list) {
  if (!Array.isArray(list) || !list.length) throw new Error('evidence 必须为非空数组，至少提供 1 个真实代码文件证据');
  if (list.length > MAX_EVIDENCE) throw new Error(`evidence 最多 ${MAX_EVIDENCE} 条，请只保留最关键的代码位置`);
  return list.map((item, idx) => {
    if (!item || typeof item !== 'object') throw new Error(`evidence[${idx}] 必须是对象`);
    const rawPath = String(item.path ?? item.file ?? '').trim();
    if (!rawPath) throw new Error(`evidence[${idx}] 缺少 path`);
    if (isSensitiveRelPath(rawPath)) throw new Error(`evidence[${idx}] 指向敏感文件，拒绝写入索引：${rawPath}`);
    const { clean, full } = resolveInsideRepo(root, rawPath);
    if (!fs.existsSync(full)) throw new Error(`evidence 文件不存在：${clean}`);
    if (!fs.statSync(full).isFile()) throw new Error(`evidence 不是文件：${clean}`);
    const content = fs.readFileSync(full, 'utf8');
    const lines = content.split(/\r?\n/);
    const symbol = String(item.symbol ?? '').trim();
    let startLine = parseLineNumber(item.startLine ?? item.start_line ?? item.line);
    let endLine = parseLineNumber(item.endLine ?? item.end_line);
    if (!startLine && symbol) {
      const shortName = symbol.includes('#') ? symbol.slice(symbol.lastIndexOf('#') + 1).replace(/\(.*$/, '') : symbol.replace(/\(.*$/, '');
      if (shortName) {
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].includes(shortName)) { startLine = i + 1; break; }
        }
      }
    }
    const fileHash = hashLabel(sha256(content));
    let snippetHash = fileHash;
    if (startLine) {
      if (startLine > lines.length) throw new Error(`evidence 行号超出文件范围：${clean}:${startLine}（文件共 ${lines.length} 行）`);
      if (!endLine) endLine = startLine;
      if (endLine < startLine) throw new Error(`evidence endLine 小于 startLine：${clean}`);
      endLine = Math.min(endLine, lines.length);
      if (endLine - startLine > 600) endLine = startLine + 600;
      snippetHash = hashLabel(sha256(lines.slice(startLine - 1, endLine).join('\n')));
    } else {
      startLine = 1;
      endLine = lines.length;
    }
    return { path: clean, ...(symbol ? { symbol } : {}), startLine, endLine, fileHash, snippetHash };
  });
}

function verifyEntryAgainstRepo(root, entry) {
  const evidence = Array.isArray(entry.evidence) ? entry.evidence : [];
  if (!evidence.length) return { valid: false, changedFiles: [], issues: [{ path: '', reason: 'missing-evidence' }] };
  const issues = [];
  const changedFiles = [];
  for (const ev of evidence) {
    const rel = String(ev.path ?? '');
    let full;
    try { full = resolveInsideRepo(root, rel).full; } catch { issues.push({ path: rel, reason: 'invalid-path' }); if (!changedFiles.includes(rel)) changedFiles.push(rel); continue; }
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      issues.push({ path: rel, reason: 'missing' });
      if (!changedFiles.includes(rel)) changedFiles.push(rel);
      continue;
    }
    let content;
    try { content = fs.readFileSync(full); } catch { issues.push({ path: rel, reason: 'unreadable' }); if (!changedFiles.includes(rel)) changedFiles.push(rel); continue; }
    const currentHash = hashLabel(sha256(content));
    if (!ev.fileHash || currentHash !== ev.fileHash) {
      issues.push({ path: rel, reason: 'changed', expected: ev.fileHash || '', actual: currentHash });
      if (!changedFiles.includes(rel)) changedFiles.push(rel);
    }
  }
  return { valid: issues.length === 0, changedFiles, issues };
}

function summarizeEntry(entry) {
  return {
    id: entry.id,
    question: entry.question,
    answer: entry.answer,
    aliases: entry.aliases || [],
    keywords: entry.keywords || [],
    tags: entry.tags || [],
    confidence: entry.confidence || 'medium',
    evidence: entry.evidence || [],
    status: entry.status || 'unknown',
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    lastVerifiedAt: entry.lastVerifiedAt ?? null,
    hitCount: entry.hitCount ?? 0,
    embedding: entry.embedding ? { model: entry.embedding.model, textHash: entry.embedding.textHash, updatedAt: entry.embedding.updatedAt, pending: !!entry.embedding.pending } : null,
  };
}

/* ---------- 工具实现 ---------- */

function repoResult(repo, extra = {}) {
  return { repoPath: repo.root, indexFile: repo.paths.indexRel, vectorCacheFile: repo.paths.vectorsRel, ...extra };
}

function toolStatus(args) {
  const repo = prepareRepo(args?.repoPath);
  const exists = fs.existsSync(repo.paths.indexFile);
  let index = null;
  let parseError = '';
  if (exists) {
    try { index = loadIndex(repo.root, repo.paths); } catch (e) { parseError = String(e?.message ?? e); }
  }
  const entries = Array.isArray(index?.entries) ? index.entries : [];
  const statusCounts = { valid: 0, stale: 0, unknown: 0 };
  for (const e of entries) {
    if (e.status === 'valid') statusCounts.valid += 1;
    else if (e.status === 'stale') statusCounts.stale += 1;
    else statusCounts.unknown += 1;
  }
  const cache = loadVectorCache(repo.paths);
  const cachedVectorCount = Object.keys(cache.vectors || {}).length;
  const indexSize = exists ? fs.statSync(repo.paths.indexFile).size : 0;
  const vectorSize = fs.existsSync(repo.paths.vectorsFile) ? fs.statSync(repo.paths.vectorsFile).size : 0;
  const { embeddingsUrl } = embeddingEndpoints();
  return JSON.stringify(repoResult(repo, {
    exists,
    parseError: parseError || undefined,
    entryCount: entries.length,
    statusCounts,
    indexSizeBytes: indexSize,
    vectorCacheSizeBytes: vectorSize,
    overview: index?.overview ? {
      repoName: index.overview.repoName,
      generatedAt: index.overview.generatedAt,
      fileCount: index.overview.fileCount,
      languageStats: index.overview.languageStats,
      commands: index.overview.commands,
      git: index.overview.git,
    } : null,
    meta: index?.meta ?? null,
    embedding: {
      enabled: EMBEDDING_ENABLED,
      baseUrl: embeddingEndpoints().base,
      endpoint: embeddingsUrl,
      configuredModel: EMBEDDING_MODEL_CFG,
      detectedModel: detectedModel || undefined,
      apiKeySet: !!EMBEDDING_API_KEY,
      minScore: EMBEDDING_MIN_SCORE,
      timeoutMs: EMBEDDING_TIMEOUT_MS,
      cachedVectorCount,
      cacheModel: cache.model,
    },
    gitignore: repo.gitignore,
    autoInit: AUTO_INIT,
    maxEntries: MAX_ENTRIES,
    maxEvidence: MAX_EVIDENCE,
  }), null, 2);
}

async function toolEmbeddingTest() {
  const started = Date.now();
  const { embeddingsUrl, modelsUrl } = embeddingEndpoints();
  if (!EMBEDDING_ENABLED) {
    return JSON.stringify({ ok: false, error: '向量语义检索已在插件配置中关闭（embeddingEnabled=false）', embeddingsUrl, modelsUrl, model: EMBEDDING_MODEL_CFG });
  }
  try {
    const model = await resolveEmbeddingModel();
    const vectors = await embedTexts(['S-BOT 向量模型连接测试']);
    return JSON.stringify({
      ok: true,
      baseUrl: embeddingEndpoints().base,
      endpoint: embeddingsUrl,
      modelsEndpoint: modelsUrl,
      model,
      apiKeySet: !!EMBEDDING_API_KEY,
      dimension: vectors[0]?.length ?? 0,
      latencyMs: Date.now() - started,
    }, null, 2);
  } catch (e) {
    return JSON.stringify({
      ok: false,
      baseUrl: embeddingEndpoints().base,
      endpoint: embeddingsUrl,
      modelsEndpoint: modelsUrl,
      model: EMBEDDING_MODEL_CFG,
      latencyMs: Date.now() - started,
      error: String(e?.message ?? e),
      hint: '请检查向量服务地址/模型名称（默认 bge-m3）/API Key 以及网络是否可达',
    }, null, 2);
  }
}

async function toolLookup(args) {
  const question = String(args?.question ?? '').trim();
  if (!question) throw new Error('question 不能为空');
  const extraKeywords = normalizeStringArray(args?.keywords);
  const topK = Math.min(20, Math.max(1, Math.floor(Number(args?.topK) || 8)));
  const threshold = Number.isFinite(Number(args?.minScore)) ? Number(args.minScore) : EMBEDDING_MIN_SCORE;
  const repo = prepareRepo(args?.repoPath);
  const allowInit = args?.autoInit === undefined ? AUTO_INIT : args.autoInit === true;
  const { index, initialized } = ensureIndex(repo.root, repo.paths, allowInit);
  const entries = index.entries || [];
  const baseOut = { repoPath: repo.root, indexFile: repo.paths.indexRel, vectorCacheFile: repo.paths.vectorsRel, entryCount: entries.length };
  if (!entries.length) {
    return JSON.stringify({
      ...baseOut,
      status: 'miss',
      initialized,
      message: '索引已创建但还没有问答记录；请检索代码后调用 context_record 写入答案和 evidence。',
      overviewHint: {
        commands: index.overview?.commands ?? [],
        keyFiles: index.overview?.keyFiles ?? [],
        modules: index.overview?.modules ?? [],
      },
    }, null, 2);
  }

  const cache = loadVectorCache(repo.paths);
  let embeddingUsed = false;
  let embeddingError = '';
  let queryVector = null;
  if (EMBEDDING_ENABLED) {
    try {
      await backfillVectors(entries, cache, repo.paths);
      const qText = `${question}${extraKeywords.length ? `\n${extraKeywords.join(' ')}` : ''}`;
      const vecs = await embedTexts([qText]);
      queryVector = vecs[0];
      embeddingUsed = true;
    } catch (e) {
      embeddingError = String(e?.message ?? e);
    }
  }

  const scored = [];
  for (const entry of entries) {
    const kw = keywordScore(entry, question, extraKeywords);
    let vec = null;
    if (embeddingUsed && queryVector) {
      const cached = vectorValidForEntry(cache, entry);
      if (cached) {
        const evec = decodeVector(cached.vector);
        if (evec.length === queryVector.length) vec = cosine(queryVector, evec);
      }
    }
    let score = kw;
    let matchType = 'keyword';
    if (vec !== null) {
      score = Math.max(kw * 0.95, 0.75 * vec + 0.25 * kw);
      matchType = kw > 0.15 ? 'hybrid' : 'vector';
    }
    if (score > 0) scored.push({ entry, score, keywordScore: kw, vectorScore: vec, matchType });
  }
  scored.sort((a, b) => b.score - a.score);
  const effectiveThreshold = embeddingUsed ? threshold : Math.max(0.2, threshold * 0.6);
  const candidates = scored.filter((c) => c.score >= effectiveThreshold).slice(0, topK);
  const embeddingInfo = {
    enabled: EMBEDDING_ENABLED,
    used: embeddingUsed,
    model: EMBEDDING_MODEL_CFG,
    ...(embeddingError ? { error: embeddingError } : {}),
  };
  if (!candidates.length) {
    return JSON.stringify({
      ...baseOut,
      status: 'miss',
      matchType: embeddingUsed ? 'hybrid' : 'keyword',
      embedding: embeddingInfo,
      message: '上下文中没有找到可复用记录；请检索代码，找到答案后调用 context_record 沉淀。',
      topHints: scored.slice(0, 3).map((c) => ({ id: c.entry.id, question: c.entry.question, score: round3(c.score) })),
    }, null, 2);
  }

  let bestValid = null;
  let bestStale = null;
  for (const cand of candidates) {
    const ver = verifyEntryAgainstRepo(repo.root, cand.entry);
    if (ver.valid) {
      bestValid = { cand, ver };
      break;
    }
    if (!bestStale) bestStale = { cand, ver };
  }
  if (bestValid) {
    const { cand } = bestValid;
    // 更新命中计数与验证时间（不改变答案）
    try {
      const now = Date.now();
      cand.entry.hitCount = Number(cand.entry.hitCount || 0) + 1;
      cand.entry.lastVerifiedAt = now;
      cand.entry.status = 'valid';
      saveIndex(repo.paths, index);
    } catch { /* ignore */ }
    return JSON.stringify({
      ...baseOut,
      status: 'hit',
      matchType: cand.matchType,
      score: round3(cand.score),
      keywordScore: round3(cand.keywordScore),
      vectorScore: cand.vectorScore == null ? null : round3(cand.vectorScore),
      embedding: embeddingInfo,
      entry: summarizeEntry(cand.entry),
      message: 'evidence 校验通过，可直接使用该答案与 evidence；建议读取关键文件确认。',
    }, null, 2);
  }

  const stale = bestStale;
  if (stale) {
    try {
      stale.cand.entry.status = 'stale';
      saveIndex(repo.paths, index);
    } catch { /* ignore */ }
    return JSON.stringify({
      ...baseOut,
      status: 'stale',
      matchType: stale.cand.matchType,
      score: round3(stale.cand.score),
      keywordScore: round3(stale.cand.keywordScore),
      vectorScore: stale.cand.vectorScore == null ? null : round3(stale.cand.vectorScore),
      embedding: embeddingInfo,
      entry: summarizeEntry(stale.cand.entry),
      staleFiles: stale.ver.changedFiles,
      staleIssues: stale.ver.issues,
      message: '记录存在但 evidence 文件已变化，不能直接使用旧答案：请先读取 staleFiles 对应文件，确认答案是否仍成立，再用 context_update 刷新或修正记录。',
    }, null, 2);
  }
  return JSON.stringify({
    ...baseOut,
    status: 'miss',
    embedding: embeddingInfo,
    message: '没有可验证的命中记录，请检索代码后调用 context_record 写入。',
  }, null, 2);
}

async function upsertEntry(args, mode) {
  const questionInput = String(args?.question ?? '').trim();
  const answerInput = args?.answer === undefined ? null : String(args.answer ?? '').trim();
  if (mode !== 'update' && !questionInput) throw new Error('question 不能为空');
  if (mode !== 'update' && !answerInput) throw new Error('answer 不能为空');
  if (answerInput !== null && looksLikeSecret(answerInput)) {
    throw new Error('answer 疑似包含密码/Token/密钥等敏感信息，拒绝写入上下文索引');
  }
  const repo = prepareRepo(args?.repoPath);
  const { index } = ensureIndex(repo.root, repo.paths, true);
  const entries = index.entries;
  let existing = null;
  let created = mode !== 'update';
  if (mode === 'update') {
    const id = String(args?.id ?? '').trim();
    if (!id) throw new Error('context_update 需要传 id（可先 context_lookup 或 context_status 获取）');
    existing = entries.find((e) => e.id === id) ?? null;
    if (!existing) throw new Error(`找不到条目：${id}`);
    created = false;
  } else if (args?.id) {
    const id = String(args.id).trim();
    existing = entries.find((e) => e.id === id) ?? null;
    created = !existing;
  } else {
    const normalizedQ = normalizeForSearch(questionInput);
    existing = entries.find((e) => normalizeForSearch(e.question) === normalizedQ
      || (e.aliases || []).some((a) => normalizeForSearch(a) === normalizedQ)) ?? null;
    created = !existing;
  }

  const now = Date.now();
  let evidenceInput = args?.evidence;
  if (evidenceInput === undefined && existing) {
    evidenceInput = (existing.evidence || []).map((ev) => ({ path: ev.path, symbol: ev.symbol, startLine: ev.startLine, endLine: ev.endLine }));
  }
  if (!evidenceInput || !Array.isArray(evidenceInput) || !evidenceInput.length) {
    throw new Error('必须提供 evidence（至少 1 条真实代码证据：{ path, symbol?, startLine?, endLine? }）');
  }
  const evidence = normalizeEvidence(repo.root, evidenceInput);
  const question = questionInput || existing.question;
  if (existing && question !== existing.question && normalizeForSearch(question) !== normalizeForSearch(existing.question)) {
    if (!String(answerInput ?? '').trim()) throw new Error('answer 不能为空');
  }
  const answer = answerInput !== null ? answerInput : existing.answer;
  if (!answer) throw new Error('answer 不能为空');
  const aliases = normalizeStringArray(args?.aliases ?? existing?.aliases);
  if (existing && question && normalizeForSearch(question) !== normalizeForSearch(existing.question)) {
    if (!aliases.some((a) => normalizeForSearch(a) === normalizeForSearch(question))) aliases.push(question);
  }
  const keywords = normalizeStringArray(args?.keywords ?? existing?.keywords);
  const tags = normalizeStringArray(args?.tags ?? existing?.tags);
  const confidence = String(args?.confidence ?? existing?.confidence ?? 'medium').trim() || 'medium';
  if (created && entries.length >= MAX_ENTRIES) {
    throw new Error(`已达到最大条目数 ${MAX_ENTRIES}；请先合并/清理旧条目或调整插件配置 maxEntries`);
  }
  const entry = existing ? { ...existing } : {
    id: `ctx_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    createdAt: now,
    hitCount: 0,
    status: 'valid',
  };
  entry.question = existing && !questionInput ? existing.question : (existing ? existing.question || question : question);
  // 新问题匹配到旧条目时保留旧问题作为主问题，把新问法加入 aliases
  if (existing && questionInput && normalizeForSearch(questionInput) !== normalizeForSearch(existing.question)) {
    if (!aliases.some((a) => normalizeForSearch(a) === normalizeForSearch(questionInput))) aliases.push(questionInput);
  }
  if (!existing) entry.question = questionInput;
  entry.answer = answer;
  entry.aliases = [...new Set(aliases)];
  entry.keywords = [...new Set(keywords)];
  entry.tags = [...new Set(tags)];
  entry.confidence = confidence;
  entry.evidence = evidence;
  entry.updatedAt = now;
  entry.lastVerifiedAt = now;
  entry.status = 'valid';

  let warning = '';
  if (EMBEDDING_ENABLED) {
    try {
      const cache = loadVectorCache(repo.paths);
      await computeEntryVector(entry, cache, repo.paths);
    } catch (e) {
      warning = `向量计算失败，已降级为关键词检索（后续会自动重试补算）：${String(e?.message ?? e)}`;
      entry.embedding = { model: EMBEDDING_MODEL_CFG, textHash: hashLabel(sha256(entryEmbeddingText(entry))), pending: true, updatedAt: now };
    }
  } else {
    entry.embedding = { model: '', textHash: hashLabel(sha256(entryEmbeddingText(entry))), pending: true, updatedAt: now };
  }

  if (existing) {
    const idx = entries.findIndex((e) => e.id === existing.id);
    entries[idx] = entry;
  } else {
    entries.push(entry);
  }
  saveIndex(repo.paths, index);
  return JSON.stringify(repoResult(repo, {
    ok: true,
    id: entry.id,
    created,
    updated: !created,
    entryCount: entries.length,
    entry: summarizeEntry(entry),
    ...(warning ? { warning } : {}),
    message: created ? '已写入仓库上下文索引' : '已更新仓库上下文索引',
  }), null, 2);
}

async function toolRecord(args) {
  return upsertEntry(args, 'record');
}

async function toolUpdate(args) {
  return upsertEntry(args, 'update');
}

function toolVerify(args) {
  const repo = prepareRepo(args?.repoPath);
  const { index } = ensureIndex(repo.root, repo.paths, false);
  const idsFilter = normalizeStringArray(args?.ids ?? args?.id);
  const entries = idsFilter.length ? index.entries.filter((e) => idsFilter.includes(e.id)) : index.entries;
  const valid = [];
  const stale = [];
  const now = Date.now();
  for (const entry of entries) {
    const ver = verifyEntryAgainstRepo(repo.root, entry);
    if (ver.valid) {
      entry.status = 'valid';
      entry.lastVerifiedAt = now;
      valid.push({ id: entry.id, question: entry.question });
    } else {
      entry.status = 'stale';
      stale.push({ id: entry.id, question: entry.question, changedFiles: ver.changedFiles, issues: ver.issues });
    }
  }
  saveIndex(repo.paths, index);
  return JSON.stringify(repoResult(repo, {
    checked: entries.length,
    validCount: valid.length,
    staleCount: stale.length,
    valid,
    stale,
    message: stale.length ? '存在过期条目，请使用 context_update 核对并修正' : '所有检查条目 evidence 均未变化',
  }), null, 2);
}

async function toolRebuild(args) {
  const repo = prepareRepo(args?.repoPath);
  const { index, initialized } = ensureIndex(repo.root, repo.paths, true);
  const now = Date.now();
  index.overview = buildOverview(repo.root);
  index.meta.lastOverviewAt = now;
  let reembed = { requested: args?.reembed === true, count: 0, error: '' };
  if (args?.reembed === true && EMBEDDING_ENABLED && index.entries.length) {
    try {
      const cache = loadVectorCache(repo.paths);
      cache.vectors = {};
      saveVectorCache(repo.paths, cache);
      const batch = index.entries.slice(0, 100);
      await backfillVectors(batch, cache, repo.paths);
      reembed.count = batch.length;
      for (const e of index.entries) {
        if (e.embedding) e.embedding.pending = false;
      }
    } catch (e) {
      reembed.error = String(e?.message ?? e);
    }
  }
  saveIndex(repo.paths, index);
  return JSON.stringify(repoResult(repo, {
    ok: true,
    initialized,
    entryCount: index.entries.length,
    overview: {
      repoName: index.overview.repoName,
      generatedAt: index.overview.generatedAt,
      fileCount: index.overview.fileCount,
      languageStats: index.overview.languageStats,
      topDirs: index.overview.topDirs,
      keyFiles: index.overview.keyFiles,
      modules: index.overview.modules,
      configFiles: index.overview.configFiles,
      entryPoints: index.overview.entryPoints,
      commands: index.overview.commands,
      git: index.overview.git,
      readmeSummary: index.overview.readmeSummary,
    },
    reembed,
  }), null, 2);
}

function toolExportMd(args) {
  const repo = prepareRepo(args?.repoPath);
  const index = loadIndex(repo.root, repo.paths);
  if (!index) throw new Error(`索引不存在：${repo.paths.indexRel}；请先查询或 context_rebuild`);
  const ov = index.overview || {};
  const lines = [];
  lines.push(`# 仓库上下文索引：${ov.repoName || path.basename(repo.root)}`);
  lines.push('');
  lines.push(`- 仓库路径：${repo.root}`);
  lines.push(`- 索引文件：${repo.paths.indexRel}`);
  lines.push(`- 项目地图生成时间：${ov.generatedAt ? new Date(ov.generatedAt).toLocaleString('zh-CN', { hour12: false }) : '—'}`);
  if (ov.git) lines.push(`- Git：${ov.git.branch || '—'} @ ${String(ov.git.head || '').slice(0, 12)}`);
  lines.push(`- 文件数：${ov.fileCount ?? 0}`);
  if (ov.languageStats) lines.push(`- 语言分布：${Object.entries(ov.languageStats).map(([k, v]) => `${k}(${v})`).join('、')}`);
  if (ov.modules?.length) lines.push(`- 构建模块：${ov.modules.join('、')}`);
  if (ov.commands?.length) lines.push(`- 建议构建/测试命令：${ov.commands.join('；')}`);
  if (ov.entryPoints?.length) lines.push(`- 入口：${ov.entryPoints.join('、')}`);
  if (ov.readmeSummary) {
    lines.push('', '## README 摘要', '', ov.readmeSummary.replace(/\r?\n/g, ' ').slice(0, 800));
  }
  lines.push('', `## 问答记忆（${index.entries.length} 条）`, '');
  for (const e of index.entries) {
    lines.push(`### ${e.question}`);
    if (e.aliases?.length) lines.push(`- 别名：${e.aliases.join('、')}`);
    if (e.keywords?.length) lines.push(`- 关键词：${e.keywords.join('、')}`);
    if (e.tags?.length) lines.push(`- 标签：${e.tags.join('、')}`);
    lines.push('', e.answer, '');
    if (e.evidence?.length) {
      lines.push('证据：');
      for (const ev of e.evidence) {
        lines.push(`- \`${ev.path}:${ev.startLine}-${ev.endLine}\`${ev.symbol ? ` · ${ev.symbol}` : ''}`);
      }
      lines.push('');
    }
  }
  let md = lines.join('\n');
  if (md.length > 40000) md = `${md.slice(0, 40000)}\n\n…（内容较长，已截断；完整内容请查看 ${repo.paths.indexRel}）`;
  let written = '';
  if (args?.write === true) {
    const mdRel = repo.paths.indexRel.replace(/\.json$/i, '.md');
    const mdFile = path.join(repo.root, mdRel);
    try { fs.writeFileSync(mdFile, md, 'utf8'); written = mdRel; } catch { /* ignore */ }
  }
  return JSON.stringify(repoResult(repo, { markdown: md, ...(written ? { writtenFile: written } : {}) }), null, 2);
}

/* ---------- MCP 协议 ---------- */

const TOOLS = [
  {
    name: 'context_lookup',
    description: '查询仓库上下文索引：用向量语义（bge-m3）+关键词召回问答记录，并校验 evidence 文件 hash。返回 status=hit（可直接用）/ stale（记录存在但文件已变化，需核对并 context_update）/ miss（无记录，需检索代码后 context_record）。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库或项目目录路径；不传时使用插件默认仓库路径' },
        question: { type: 'string', description: '用户问题原文或要查询的问题（必填）' },
        keywords: { type: 'array', items: { type: 'string' }, description: '可选：类名/方法名/模块名等关键词，增强召回' },
        topK: { type: 'integer', description: '候选数量，默认 8' },
        minScore: { type: 'number', description: '最低相似度阈值，默认使用插件配置（0.35）' },
        autoInit: { type: 'boolean', description: '索引不存在时是否自动初始化基础项目地图，默认使用插件配置' },
      },
      required: ['question'],
    },
  },
  {
    name: 'context_record',
    description: '写入/更新一条仓库上下文记忆。必须提供真实 evidence（文件相对路径 + symbol/行号范围），插件会计算文件与片段 hash 用于后续校验；禁止写入密码/Token/密钥等敏感信息。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库目录路径' },
        id: { type: 'string', description: '可选：已存在条目 id（更新指定条目）' },
        question: { type: 'string', description: '问题（必填）' },
        answer: { type: 'string', description: '简洁准确的答案/结论（必填）' },
        evidence: {
          type: 'array',
          description: '真实代码证据列表（至少 1 条）',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '相对于仓库根目录的文件路径' },
              symbol: { type: 'string', description: '可选：类#方法 或符号名' },
              startLine: { type: 'integer', description: '可选：起始行（不传则全文或按 symbol 定位）' },
              endLine: { type: 'integer', description: '可选：结束行' },
            },
            required: ['path'],
          },
        },
        aliases: { type: 'array', items: { type: 'string' }, description: '可选：问题别名/其他问法' },
        keywords: { type: 'array', items: { type: 'string' }, description: '可选：关键词（类名/方法名/业务词）' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选：标签' },
        confidence: { type: 'string', description: '可选：high / medium / low' },
      },
      required: ['question', 'answer', 'evidence'],
    },
  },
  {
    name: 'context_update',
    description: '按条目 id 更新仓库上下文记忆（答案、evidence、别名、关键词、标签等）。evidence 不传时按原路径/行号重新校验并刷新 hash；evidence 已变化时建议传入修正后的 evidence。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库目录路径' },
        id: { type: 'string', description: '条目 id（必填）' },
        question: { type: 'string', description: '可选：修改问题（原问题会保留为别名）' },
        answer: { type: 'string', description: '可选：修正后的答案' },
        evidence: { type: 'array', items: { type: 'object' }, description: '可选：更新后的 evidence（不传则按原路径/行号重新计算 hash）' },
        aliases: { type: 'array', items: { type: 'string' } },
        keywords: { type: 'array', items: { type: 'string' } },
        tags: { type: 'array', items: { type: 'string' } },
        confidence: { type: 'string' },
      },
      required: ['id'],
    },
  },
  {
    name: 'context_verify',
    description: '批量校验仓库上下文索引中的 evidence 是否与当前文件一致，返回 valid / stale 列表；不修改答案。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库目录路径' },
        ids: { type: 'array', items: { type: 'string' }, description: '可选：只校验这些条目 id' },
      },
    },
  },
  {
    name: 'context_status',
    description: '查看仓库上下文索引状态：索引文件、条目数/状态、向量缓存数量、向量模型地址与配置、gitignore 状态、概况信息。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库目录路径' },
      },
    },
  },
  {
    name: 'context_rebuild',
    description: '重建仓库基础项目地图（不删除问答记忆）；可选重新计算所有条目的向量缓存。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库目录路径' },
        reembed: { type: 'boolean', description: '是否清空向量缓存并重算（默认 false）' },
      },
    },
  },
  {
    name: 'context_embedding_test',
    description: '测试向量模型连接：调用 bge-m3 embeddings 接口并返回模型名、向量维度、耗时、错误信息。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'context_export_md',
    description: '导出可读的 Markdown 版仓库上下文索引；可选写入 <索引目录>/repo-context.md。',
    inputSchema: {
      type: 'object',
      properties: {
        repoPath: { type: 'string', description: '仓库目录路径' },
        write: { type: 'boolean', description: '是否写入 repo-context.md 文件（默认 false，仅返回文本）' },
      },
    },
  },
];

async function callTool(name, args) {
  if (name === 'context_lookup') return toolLookup(args);
  if (name === 'context_record') return toolRecord(args);
  if (name === 'context_update') return toolUpdate(args);
  if (name === 'context_verify') return toolVerify(args);
  if (name === 'context_status') return toolStatus(args);
  if (name === 'context_rebuild') return toolRebuild(args);
  if (name === 'context_embedding_test') return toolEmbeddingTest();
  if (name === 'context_export_md') return toolExportMd(args);
  throw new Error(`未知工具：${name}`);
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  const method = String(msg.method ?? '');
  if (!hasId) return;
  const id = msg.id;
  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: String(msg.params?.protocolVersion || '2024-11-05'),
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }
    if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
    if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }
    if (method === 'tools/call') {
      const toolName = String(msg.params?.name ?? '');
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      try {
        const text = await callTool(toolName, args);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(text) }] } });
      } catch (e) {
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `错误：${String(e?.message ?? e)}` }], isError: true } });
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

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try { msg = JSON.parse(text); } catch (e) { logErr(`JSON parse error: ${String(e?.message ?? e)}`); return; }
  if (Array.isArray(msg)) { for (const item of msg) void handleMessage(item); }
  else void handleMessage(msg);
});
rl.on('close', () => { process.exit(0); });
process.on('uncaughtException', (e) => { logErr(`uncaught: ${String(e?.stack ?? e)}`); });
process.on('unhandledRejection', (e) => { logErr(`unhandled: ${String(e?.stack ?? e)}`); });
logErr(`ready (${SERVER_NAME} v${SERVER_VERSION})`);
