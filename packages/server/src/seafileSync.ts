import { createHash } from 'node:crypto';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dirname, join, resolve } from 'node:path';
import { getSettings, type SeafileMapping } from './repo.js';
import {
  createDataset,
  deleteDocuments,
  listDatasets,
  listDocuments,
  parseDocuments,
  ragflowConfig,
  uploadDocumentForSync,
  type RfDocument,
} from './ragflow.js';
import {
  SeafileCryptoError,
  decryptSeafileBuffer,
  detectSeafileFile,
  encryptionLabel,
  mimeForExt,
  replacePathExt,
  uploadExtFor,
  type SeafileDetectResult,
  type SeafileEncryptionKind,
} from './seafileCrypto.js';

/**
 * Seafile → RAGFlow 定时增量同步：
 * - 只读 Seafile（专用账号获取 Token），按资料库/目录递归列文件，以 id/mtime/size 检测变更；
 * - 状态保存在本地 JSON（seafile-sync-state.json），记录 Seafile 路径 → RAGFlow dataset/doc；
 * - 默认按内容 SHA-256 去重：同内容多路径共享一份 RAGFlow 文档（引用计数，最后一个路径删除时才删文档）；
 * - 只删除状态库中由本程序记录的 docId，绝不按名称模糊删除用户手工文档；
 * - 上传后轮询解析状态，成功才算完成，失败重试，超过阈值跳过并记录；
 * - 单实例文件锁，日志写到 seafile-sync.log（JSON Lines）。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const stateFile = join(dataDir, 'seafile-sync-state.json');
const lockFile = join(dataDir, 'seafile-sync.lock');
const logFile = join(dataDir, 'seafile-sync.log');
const tempDir = join(dataDir, 'seafile-sync-tmp');
const MAX_ATTEMPTS = 3;
const LOCK_STALE_MS = 2 * 60 * 60 * 1000;
const TICK_MS = 15_000;

export interface SyncSummary {
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  reason: string;
  added: number;
  updated: number;
  deleted: number;
  deduped: number;
  recovered: number;
  failed: number;
  skipped: number;
  /** 本轮新发现/更新的带打开密码文件数（待用户输入密码解除，不计入失败） */
  locked: number;
  parsed: number;
  createdDatasets: number;
  errors: string[];
}

interface SeafileMapResult {
  mapping: Required<SeafileMapping>;
  repoId: string;
  repoName: string;
  files: SeafileFile[];
}

interface SeafileFile {
  path: string;
  name: string;
  id: string;
  size: number;
  mtime: number;
}

interface FileRecord {
  key: string;
  mappingId: string;
  repoId: string;
  repoName: string;
  path: string;
  name: string;
  seafileId: string;
  size: number;
  mtime: number;
  datasetId: string;
  datasetName: string;
  docName: string;
  docId: string;
  contentHash?: string;
  status: 'pending' | 'parsing' | 'done' | 'failed' | 'locked';
  attempts: number;
  lastError?: string;
  updatedAt: number;
  parsedAt?: number;
  /** 加密类型（locked 或曾解密上传的文件保留，便于展示与排查） */
  encryptionKind?: SeafileEncryptionKind;
  /** 识别到的真实格式（pdf/docx/doc/xlsx/xls/pptx/ppt 等） */
  realFormat?: string;
  /** 实际上传给 RAGFlow 的扩展名（扩展名与真实格式不一致时会被修正） */
  uploadExt?: string;
  /** 首次发现需要密码的时间 */
  lockedAt?: number;
  /** 最近一次解除密码/解密失败的原因（不含密码） */
  lastUnlockError?: string;
  /** 是否已按新逻辑做过格式/加密检测（用于升级后让旧版本失败记录再检测一次，之后正常走重试上限） */
  formatChecked?: boolean;
}

interface HashDoc {
  datasetId: string;
  docId: string;
  docName: string;
  contentHash: string;
  status: 'parsing' | 'done' | 'failed';
  attempts: number;
  updatedAt: number;
}

interface ManagedDoc {
  datasetId: string;
  docId: string;
  docName: string;
  addedAt: number;
}

interface PendingDelete {
  datasetId: string;
  docId: string;
  docName: string;
  attempts: number;
  lastError?: string;
  addedAt: number;
}

/** 用户从「待解除密码」列表手动删除的加密文件：记录当时指纹，文件未变化时后续同步不再重新加入列表 */
interface IgnoredFile {
  key: string;
  mappingId: string;
  repoId: string;
  path: string;
  seafileId: string;
  size: number;
  mtime: number;
  ignoredAt: number;
}

interface SyncState {
  version: 1;
  files: Record<string, FileRecord>;
  hashIndex: Record<string, HashDoc>;
  managedDocs: Record<string, ManagedDoc>;
  pendingDeletes: PendingDelete[];
  /** 用户从待解除密码列表删除的文件（不做解密/上传）；文件更新后自动移出忽略并重新检测 */
  ignored?: Record<string, IgnoredFile>;
  lastRun?: SyncSummary;
  lastReconcileAt?: number;
}

function emptyState(): SyncState {
  return { version: 1, files: {}, hashIndex: {}, managedDocs: {}, pendingDeletes: [], ignored: {} };
}

function loadState(): SyncState {
  try {
    if (existsSync(stateFile)) {
      const raw = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<SyncState>;
      const base = emptyState();
      return {
        ...base,
        files: raw.files && typeof raw.files === 'object' ? raw.files : {},
        hashIndex: raw.hashIndex && typeof raw.hashIndex === 'object' ? raw.hashIndex : {},
        managedDocs: raw.managedDocs && typeof raw.managedDocs === 'object' ? raw.managedDocs : {},
        pendingDeletes: Array.isArray(raw.pendingDeletes) ? raw.pendingDeletes : [],
        ignored: raw.ignored && typeof raw.ignored === 'object' ? raw.ignored : {},
        lastRun: raw.lastRun,
        lastReconcileAt: raw.lastReconcileAt,
      };
    }
  } catch { /* ignore */ }
  return emptyState();
}

let state: SyncState = loadState();

function persistState(): void {
  try {
    mkdirSync(dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
    renameSync(tmp, stateFile);
  } catch (e) {
    log('error', '保存同步状态失败：' + String((e as Error)?.message ?? e));
  }
}

const logBuffer: string[] = [];

function log(level: 'info' | 'warn' | 'error', msg: string, extra?: Record<string, unknown>): void {
  const ts = new Date().toISOString();
  const line = `[${ts.slice(11, 19)}] [${level}] ${msg}`;
  logBuffer.push(line);
  if (logBuffer.length > 300) logBuffer.splice(0, logBuffer.length - 300);
  try {
    mkdirSync(dirname(logFile), { recursive: true });
    appendFileSync(logFile, JSON.stringify({ ts, level, msg, ...(extra ?? {}) }) + '\n', 'utf8');
  } catch { /* ignore */ }
}

/* ---------------- Seafile API ---------------- */

interface SeafileRepoInfo {
  id: string;
  name: string;
  encrypted?: boolean;
  permission?: string;
  size?: number;
}

function seafileBase(): string {
  return getSettings().seafileUrl.trim().replace(/\/+$/, '');
}

function seafileHeaders(token: string): Record<string, string> {
  return { authorization: `Token ${token}` };
}

async function seafileLogin(): Promise<{ token: string; baseUrl: string }> {
  const s = getSettings();
  const baseUrl = s.seafileUrl.trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('还没有配置 Seafile 地址');
  if (!s.seafileUsername.trim() || !s.seafilePassword) throw new Error('还没有配置 Seafile 账号或密码');
  const res = await fetch(`${baseUrl}/api2/auth-token/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: s.seafileUsername.trim(), password: s.seafilePassword }),
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  if (!res.ok || !json?.token) {
    const detail = json?.non_field_errors?.[0] ?? json?.detail ?? json?.error_msg ?? text.slice(0, 160);
    throw new Error(`Seafile 登录失败（${res.status}）：${String(detail ?? '').trim()}`);
  }
  return { token: String(json.token), baseUrl };
}

async function seafileListRepos(baseUrl: string, token: string): Promise<SeafileRepoInfo[]> {
  const res = await fetch(`${baseUrl}/api2/repos/`, {
    headers: seafileHeaders(token),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : []; } catch { json = null; }
  if (!res.ok) throw new Error(`Seafile 获取资料库失败（${res.status}）：${text.slice(0, 160)}`);
  const list = Array.isArray(json) ? json : Array.isArray(json?.repos) ? json.repos : [];
  return list
    .filter((r: any) => r && r.id && r.name)
    .map((r: any) => ({
      id: String(r.id),
      name: String(r.name),
      encrypted: !!r.encrypted,
      permission: r.permission ? String(r.permission) : undefined,
      size: Number(r.size ?? 0),
    }));
}

interface SeafileDirEntry {
  type: 'file' | 'dir';
  name: string;
  id?: string;
  size?: number;
  mtime?: number;
}

async function seafileListDir(baseUrl: string, token: string, repoId: string, path: string): Promise<SeafileDirEntry[]> {
  const q = new URLSearchParams({ p: path });
  const res = await fetch(`${baseUrl}/api2/repos/${encodeURIComponent(repoId)}/dir/?${q.toString()}`, {
    headers: seafileHeaders(token),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : []; } catch { json = null; }
  if (!res.ok) throw new Error(`Seafile 列目录失败 ${path}（${res.status}）：${text.slice(0, 160)}`);
  if (!Array.isArray(json)) throw new Error(`Seafile 列目录返回格式异常：${path}`);
  return json
    .filter((e: any) => e && e.name && (e.type === 'file' || e.type === 'dir'))
    .map((e: any) => ({
      type: e.type,
      name: String(e.name),
      id: e.id ? String(e.id) : undefined,
      size: Number(e.size ?? 0),
      mtime: Number(e.mtime ?? 0),
    }));
}

function normalizePath(p: string): string {
  let raw = String(p ?? '').trim().replace(/\\/g, '/');
  if (!raw) return '/';
  if (!raw.startsWith('/')) raw = `/${raw}`;
  raw = raw.replace(/\/+/g, '/');
  if (raw.length > 1) raw = raw.replace(/\/+$/, '');
  return raw || '/';
}

function joinSeafilePath(dir: string, name: string): string {
  const d = dir === '/' ? '' : dir.replace(/\/+$/, '');
  return `${d}/${name}`;
}

function extOf(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx > 0 ? name.slice(idx + 1).toLowerCase() : '';
}

interface ScanOptions {
  includeExts: Set<string>;
  maxBytes: number;
}

function shouldIncludeFile(name: string, size: number, opts: ScanOptions): boolean {
  if (!name || name.startsWith('.') || name.startsWith('~$') || name.toLowerCase().endsWith('.tmp')) return false;
  if (size > opts.maxBytes) return false;
  const ext = extOf(name);
  if (opts.includeExts.size && !opts.includeExts.has(ext)) return false;
  return true;
}

async function scanSeafileDir(
  baseUrl: string,
  token: string,
  repoId: string,
  dir: string,
  out: SeafileFile[],
  opts: ScanOptions,
  depth = 0,
): Promise<void> {
  if (depth > 30) return;
  const entries = await seafileListDir(baseUrl, token, repoId, dir);
  for (const e of entries) {
    if (!e.name || e.name.startsWith('.')) continue;
    const full = joinSeafilePath(dir, e.name);
    if (e.type === 'dir') {
      await scanSeafileDir(baseUrl, token, repoId, full, out, opts, depth + 1);
    } else {
      if (!e.id) continue;
      const size = Number(e.size ?? 0);
      if (!shouldIncludeFile(e.name, size, opts)) continue;
      out.push({ path: full, name: e.name, id: e.id, size, mtime: Number(e.mtime ?? 0) });
    }
  }
}

/** 计算上传 RAGFlow 的目标：按真实格式修正扩展名/MIME 并生成文档名（原 Seafile 文件名和路径不变） */
function resolveUploadTarget(repoName: string, filePath: string, originalName: string, realFormat: string, contentHash: string): {
  uploadExt: string;
  docName: string;
  mime: string;
} {
  const origExt = extOf(originalName);
  const uploadExt = uploadExtFor(originalName, realFormat || origExt);
  const uploadPath = uploadExt && uploadExt !== origExt ? replacePathExt(filePath, uploadExt) : filePath;
  return {
    uploadExt,
    docName: buildDocName(repoName, uploadPath, contentHash),
    mime: mimeForExt(uploadExt),
  };
}

/** 已上传文档对应的路径（依据记录中的 uploadExt 还原，用于判断新旧文档名是否相同） */
function uploadedPathOf(filePath: string, originalName: string, uploadExt: string | undefined): string {
  const origExt = extOf(originalName);
  const ext = uploadExt || origExt;
  return ext && ext !== origExt ? replacePathExt(filePath, ext) : filePath;
}

/** 从 Seafile 返回的 JSON/HTML 文本中提取真实下载链接（新版 Seafile 下载接口可能先返回 {"url":"..."}） */
function extractDownloadLink(text: string, baseUrl: string): string | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    const json = JSON.parse(raw) as Record<string, unknown>;
    const candidate = json.url ?? json.download_url ?? json.file_url ?? json.link ?? json.downloadLink;
    if (typeof candidate === 'string' && candidate.trim()) return new URL(candidate.trim(), baseUrl).toString();
  } catch { /* 不是 JSON，尝试按 HTML/文本提取 */ }
  const href = raw.match(/(?:href|src)\s*=\s*["']([^"']+)["']/i);
  if (href?.[1]) {
    try { return new URL(href[1], baseUrl).toString(); } catch { /* ignore */ }
  }
  const url = raw.match(/https?:\/\/[^\s"'<>]+/i);
  if (url?.[0]) return url[0];
  return null;
}

async function streamResponseToFile(res: Response, tmpFile: string): Promise<void> {
  if (!res.body) throw new Error(`Seafile 下载响应没有内容体（${res.status}）`);
  await pipeline(Readable.fromWeb(res.body as any), createWriteStream(tmpFile));
}

async function fetchDownloadUrl(url: string, baseUrl: string, token: string, timeoutMs: number): Promise<Response> {
  let sameOrigin = false;
  try { sameOrigin = new URL(url).origin === new URL(baseUrl).origin; } catch { sameOrigin = false; }
  return fetch(url, {
    headers: {
      ...(sameOrigin ? seafileHeaders(token) : {}),
      accept: 'application/octet-stream,*/*',
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
}

async function seafileDownloadToTemp(baseUrl: string, token: string, repoId: string, filePath: string, tmpFile: string, expectedSize: number, maxBytes: number): Promise<void> {
  const timeoutMs = 10 * 60 * 1000;
  const q = new URLSearchParams({ p: filePath, reuse: '1' });
  const apiUrl = `${baseUrl}/api2/repos/${encodeURIComponent(repoId)}/file/?${q.toString()}`;
  const res = await fetch(apiUrl, {
    headers: { ...seafileHeaders(token), accept: 'application/octet-stream,*/*' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Seafile 下载失败（${res.status}）：${text.slice(0, 160)}`);
  }
  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  const looksLikeText = contentType.includes('json') || contentType.includes('text/') || contentType.includes('html') || contentType.includes('xml');
  let handledAsLink = false;
  if (looksLikeText) {
    const text = await res.text();
    const link = extractDownloadLink(text, baseUrl);
    if (!link) {
      throw new Error(`Seafile 下载返回异常内容（${res.status} ${contentType || 'unknown'}）：${text.replace(/\s+/g, ' ').slice(0, 180)}`);
    }
    const res2 = await fetchDownloadUrl(link, baseUrl, token, timeoutMs);
    if (!res2.ok || !res2.body) {
      const errText = await res2.text().catch(() => '');
      throw new Error(`Seafile 下载链接失败（${res2.status}）：${errText.slice(0, 160)}`);
    }
    await streamResponseToFile(res2, tmpFile);
    handledAsLink = true;
  } else {
    await streamResponseToFile(res, tmpFile);
  }

  let actual = statSync(tmpFile).size;
  // 某些接口即使返回 octet-stream 也可能是一个很小的 JSON/HTML（例如错误或下载链接），按内容再兜底解析一次
  if (!handledAsLink && expectedSize > 0 && actual !== expectedSize && actual <= 4096) {
    try {
      const text = readFileSync(tmpFile, 'utf8');
      const link = extractDownloadLink(text, baseUrl);
      if (link) {
        const res2 = await fetchDownloadUrl(link, baseUrl, token, timeoutMs);
        if (res2.ok && res2.body) {
          await streamResponseToFile(res2, tmpFile);
          actual = statSync(tmpFile).size;
        }
      }
    } catch { /* 保留下面的校验错误 */ }
  }
  if (expectedSize > 0 && actual !== expectedSize) {
    let snippet = '';
    try {
      if (actual <= 4096) snippet = readFileSync(tmpFile, 'utf8').replace(/\s+/g, ' ').slice(0, 160);
    } catch { /* ignore */ }
    throw new Error(`Seafile 下载校验失败：预期 ${expectedSize} 字节，实际 ${actual} 字节${snippet ? `（响应内容：${snippet}）` : ''}`);
  }
  if (actual > maxBytes) throw new Error(`文件超过大小上限（${actual} 字节）`);
}

/* ---------------- 文档名 / 哈希 ---------------- */

function buildDocName(repoName: string, filePath: string, contentHash: string): string {
  const raw = `${repoName}/${filePath.replace(/^\/+/, '')}`;
  if (Buffer.byteLength(raw, 'utf8') <= 255) return raw;
  const slash = raw.lastIndexOf('/');
  const dot = raw.lastIndexOf('.');
  const hasExt = dot > slash;
  const ext = hasExt ? raw.slice(dot) : '';
  const base = hasExt ? raw.slice(0, dot) : raw;
  const suffix = `-${contentHash.slice(0, 8)}${ext}`;
  let budget = Math.max(1, 255 - Buffer.byteLength(suffix, 'utf8'));
  let out = '';
  for (const ch of base) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (b > budget) break;
    out += ch;
    budget -= b;
  }
  return `${out}${suffix}`;
}

function recoveryDocName(repoName: string, filePath: string): string | null {
  const raw = `${repoName}/${filePath.replace(/^\/+/, '')}`;
  return Buffer.byteLength(raw, 'utf8') <= 255 ? raw : null;
}

function sha256Buffer(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

function docKey(datasetId: string, docId: string): string {
  return `${datasetId}/${docId}`;
}

function hashKey(datasetId: string, hash: string): string {
  return `${datasetId}:${hash}`;
}

function mappingIdOf(m: SeafileMapping): string {
  if (m.id) return m.id;
  return `mp_${createHash('sha1').update(`${m.repo}|${normalizePath(m.path)}|${m.dataset}`).digest('hex').slice(0, 10)}`;
}

function normalizeMappings(list: SeafileMapping[]): Required<SeafileMapping>[] {
  return list
    .map((m) => ({
      id: mappingIdOf(m),
      repo: String(m.repo ?? '').trim(),
      path: normalizePath(m.path),
      dataset: String(m.dataset ?? '').trim(),
    }))
    .filter((m) => m.repo && m.dataset);
}

/* ---------------- 同步执行 ---------------- */

interface RunContext {
  summary: SyncSummary;
  docsCache: Map<string, Map<string, RfDocument>>;
  baseUrl: string;
  token: string;
  maxBytes: number;
  dedup: boolean;
}

let running = false;
let started = false;
let timer: ReturnType<typeof setInterval> | null = null;
let forced = false;

/** 同步锁是否被存活进程持有；进程已退出（例如上次卡死被结束）时立即视为过期，避免重启后 2 小时内不再同步 */
function lockHeldByLiveProcess(): boolean {
  try {
    if (!existsSync(lockFile)) return false;
    const age = Date.now() - statSync(lockFile).mtimeMs;
    if (age >= LOCK_STALE_MS) return false;
    let pid = 0;
    try { pid = Number(JSON.parse(readFileSync(lockFile, 'utf8'))?.pid); } catch { pid = 0; }
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      try {
        process.kill(pid, 0);
      } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code !== 'EPERM') return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function newSummary(reason: string): SyncSummary {
  return {
    startedAt: Date.now(),
    finishedAt: 0,
    durationMs: 0,
    reason,
    added: 0,
    updated: 0,
    deleted: 0,
    deduped: 0,
    recovered: 0,
    failed: 0,
    skipped: 0,
    locked: 0,
    parsed: 0,
    createdDatasets: 0,
    errors: [],
  };
}

async function loadDocs(ctx: RunContext, datasetId: string, force = false): Promise<Map<string, RfDocument>> {
  if (!force) {
    const cached = ctx.docsCache.get(datasetId);
    if (cached) return cached;
  }
  const list = await listDocuments(datasetId);
  const map = new Map(list.map((d) => [d.id, d]));
  ctx.docsCache.set(datasetId, map);
  return map;
}

function mutateDocCache(ctx: RunContext, datasetId: string, docId: string, doc?: RfDocument | null): void {
  const map = ctx.docsCache.get(datasetId);
  if (!map) return;
  if (doc) map.set(docId, doc);
  else map.delete(docId);
}

function statusFromDoc(doc: RfDocument): 'done' | 'failed' | 'parsing' {
  if (doc.status === 3) return 'done';
  if (doc.status === 4 || doc.status === 2) return 'failed';
  return 'parsing';
}

function referencedDocIds(): Set<string> {
  const set = new Set<string>();
  for (const rec of Object.values(state.files)) {
    if (rec.docId) set.add(docKey(rec.datasetId, rec.docId));
  }
  for (const h of Object.values(state.hashIndex)) {
    if (h.docId) set.add(docKey(h.datasetId, h.docId));
  }
  return set;
}

function dropHashEntriesForDoc(datasetId: string, docId: string): void {
  for (const [k, h] of Object.entries(state.hashIndex)) {
    if (h.datasetId === datasetId && h.docId === docId) delete state.hashIndex[k];
  }
}

function updateHashStatusForDoc(datasetId: string, docId: string, status: HashDoc['status'], lastError?: string): void {
  for (const h of Object.values(state.hashIndex)) {
    if (h.datasetId === datasetId && h.docId === docId) {
      h.status = status;
      h.updatedAt = Date.now();
      if (status === 'failed') h.attempts += 1;
    }
  }
  void lastError;
}

async function deleteManagedDoc(
  ctx: RunContext,
  datasetId: string,
  docId: string,
  docName: string,
  queueOnFail: boolean,
): Promise<boolean> {
  if (!docId) return true;
  const key = docKey(datasetId, docId);
  if (!state.managedDocs[key]) return true; // 不是本程序管理的文档，绝不删
  try {
    await deleteDocuments(datasetId, [docId]);
    delete state.managedDocs[key];
    dropHashEntriesForDoc(datasetId, docId);
    mutateDocCache(ctx, datasetId, docId, null);
    ctx.summary.deleted += 1;
    log('info', `已删除 RAGFlow 文档：${docName}`, { datasetId, docId });
    return true;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    ctx.summary.failed += 1;
    ctx.summary.errors.push(`删除 ${docName} 失败：${msg}`);
    log('error', `删除 RAGFlow 文档失败：${docName}：${msg}`, { datasetId, docId });
    if (queueOnFail) {
      state.pendingDeletes.push({ datasetId, docId, docName, attempts: 1, lastError: msg, addedAt: Date.now() });
    }
    return false;
  }
}

async function retryPendingDeletes(ctx: RunContext): Promise<void> {
  if (!state.pendingDeletes.length) return;
  const remain: PendingDelete[] = [];
  for (const pd of state.pendingDeletes) {
    if (!state.managedDocs[docKey(pd.datasetId, pd.docId)]) continue;
    try {
      const ok = await deleteManagedDoc(ctx, pd.datasetId, pd.docId, pd.docName, false);
      if (!ok) {
        pd.attempts += 1;
        remain.push(pd);
      }
    } catch (e) {
      pd.attempts += 1;
      pd.lastError = String((e as Error)?.message ?? e);
      remain.push(pd);
    }
  }
  state.pendingDeletes = remain;
  persistState();
}

/** 移除一个文件记录；只有当没有其他文件引用该文档时才删除 RAGFlow 文档。返回文档是否已被删除/不再被引用 */
async function detachFileRecord(ctx: RunContext, key: string, queueOnFail = true): Promise<boolean> {
  const rec = state.files[key];
  if (!rec) return true;
  const stillUsed = Object.entries(state.files).some(
    ([k, r]) => k !== key && r.datasetId === rec.datasetId && rec.docId && r.docId === rec.docId,
  );
  delete state.files[key];
  if (!rec.docId) return true;
  if (stillUsed) return true;
  const hashEntries = Object.entries(state.hashIndex).filter(([, h]) => h.datasetId === rec.datasetId && h.docId === rec.docId);
  const managed = !!state.managedDocs[docKey(rec.datasetId, rec.docId)];
  if (!managed) {
    for (const [k] of hashEntries) delete state.hashIndex[k];
    return true;
  }
  return deleteManagedDoc(ctx, rec.datasetId, rec.docId, rec.docName, queueOnFail);
}

async function downloadFileBuffer(
  ctx: RunContext,
  repoId: string,
  file: SeafileFile,
): Promise<{ buffer: Buffer; hash: string }> {
  mkdirSync(tempDir, { recursive: true });
  const tmp = join(tempDir, `dl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.tmp`);
  try {
    await seafileDownloadToTemp(ctx.baseUrl, ctx.token, repoId, file.path, tmp, file.size, ctx.maxBytes);
    const buffer = readFileSync(tmp);
    if (buffer.length > ctx.maxBytes) throw new Error(`文件超过大小上限（${buffer.length} 字节）`);
    return { buffer, hash: sha256Buffer(buffer) };
  } finally {
    try { if (existsSync(tmp)) unlinkSync(tmp); } catch { /* ignore */ }
  }
}

async function processUpload(
  ctx: RunContext,
  mapping: Required<SeafileMapping>,
  repoId: string,
  repoName: string,
  datasetId: string,
  file: SeafileFile,
  priorAttempts: number,
  kind: 'added' | 'updated',
): Promise<void> {
  const key = `${mapping.id}:${file.path}`;
  const rawDocName = recoveryDocName(repoName, file.path);
  const origExt = extOf(file.name);
  let buffer: Buffer;
  let hash: string;
  try {
    const dl = await downloadFileBuffer(ctx, repoId, file);
    buffer = dl.buffer;
    hash = dl.hash;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    ctx.summary.failed += 1;
    ctx.summary.errors.push(`${file.path} 下载失败：${msg}`);
    log('error', `Seafile 下载失败 ${file.path}：${msg}`, { repoId, path: file.path });
    // 记录失败状态，下一轮重试
    state.files[key] = {
      key,
      mappingId: mapping.id,
      repoId,
      repoName,
      path: file.path,
      name: file.name,
      seafileId: file.id,
      size: file.size,
      mtime: file.mtime,
      datasetId,
      datasetName: mapping.dataset,
      docName: rawDocName ?? `${repoName}/${file.path.replace(/^\/+/, '')}`,
      docId: '',
      status: 'failed',
      attempts: priorAttempts + 1,
      lastError: msg,
      formatChecked: true,
      updatedAt: Date.now(),
    };
    persistState();
    return;
  }

  // 识别真实格式与打开密码：带密码的文件不直接上传 RAGFlow，记录为 locked 等待用户在设置页输入密码解除
  let detection: SeafileDetectResult;
  try {
    detection = await detectSeafileFile(buffer, file.name);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    log('warn', `识别文件格式失败，按未加密文件继续处理：${file.path}：${msg}`, { repoId });
    detection = { container: 'other', format: origExt, encrypted: false, encryptionKind: '' };
  }
  if (detection.encrypted) {
    const prev = state.files[key];
    if (prev?.docId) {
      // 之前上传过加密原文件（例如旧版本同步留下的解析失败文档）：先解除引用并删除由本程序管理的旧文档
      await detachFileRecord(ctx, key, true);
    }
    const lockedAt = prev?.status === 'locked' && prev.lockedAt ? prev.lockedAt : Date.now();
    state.files[key] = {
      key,
      mappingId: mapping.id,
      repoId,
      repoName,
      path: file.path,
      name: file.name,
      seafileId: file.id,
      size: file.size,
      mtime: file.mtime,
      datasetId,
      datasetName: mapping.dataset,
      docName: '',
      docId: '',
      contentHash: '',
      status: 'locked',
      attempts: priorAttempts,
      encryptionKind: detection.encryptionKind || 'office',
      realFormat: detection.format || origExt,
      uploadExt: '',
      lockedAt,
      lastUnlockError: '',
      formatChecked: true,
      updatedAt: Date.now(),
    };
    ctx.summary.locked += 1;
    log('warn', `发现带密码的文件，待用户输入密码后解除：${file.path}（${encryptionLabel(detection.encryptionKind, detection.format || origExt)}）`, { repoId, datasetId });
    persistState();
    return;
  }

  const realFormat = detection.format || origExt;
  const target = resolveUploadTarget(repoName, file.path, file.name, realFormat, hash);

  // 内容哈希去重：同 dataset 下同 hash 复用已有文档
  if (ctx.dedup) {
    const hk = hashKey(datasetId, hash);
    const existingHash = state.hashIndex[hk];
    if (existingHash && existingHash.status !== 'failed') {
      const docs = await loadDocs(ctx, datasetId);
      const docStillThere = docs.has(existingHash.docId) && !!state.managedDocs[docKey(datasetId, existingHash.docId)];
      if (docStillThere) {
        const doc = docs.get(existingHash.docId)!;
        const docStatus = statusFromDoc(doc);
        state.files[key] = {
          key,
          mappingId: mapping.id,
          repoId,
          repoName,
          path: file.path,
          name: file.name,
          seafileId: file.id,
          size: file.size,
          mtime: file.mtime,
          datasetId,
          datasetName: mapping.dataset,
          docName: existingHash.docName,
          docId: existingHash.docId,
          contentHash: hash,
          status: docStatus === 'done' ? 'done' : docStatus === 'failed' ? 'failed' : 'parsing',
          attempts: existingHash.attempts,
          realFormat,
          uploadExt: target.uploadExt,
          formatChecked: true,
          updatedAt: Date.now(),
        };
        ctx.summary.deduped += 1;
        log('info', `内容去重命中，跳过上传：${file.path} → ${existingHash.docName}`, { hash });
        persistState();
        return;
      }
      // 索引里的文档已不存在：清掉索引继续上传
      delete state.hashIndex[hk];
      delete state.managedDocs[docKey(datasetId, existingHash.docId)];
    }
  }

  const docName = target.docName;
  const mime = target.mime;
  try {
    const uploaded = await uploadDocumentForSync(datasetId, docName, buffer, mime);
    const doc = uploaded.doc;
    state.managedDocs[docKey(datasetId, doc.id)] = {
      datasetId,
      docId: doc.id,
      docName: doc.name,
      addedAt: Date.now(),
    };
    mutateDocCache(ctx, datasetId, doc.id, doc);
    const rec: FileRecord = {
      key,
      mappingId: mapping.id,
      repoId,
      repoName,
      path: file.path,
      name: file.name,
      seafileId: file.id,
      size: file.size,
      mtime: file.mtime,
      datasetId,
      datasetName: mapping.dataset,
      docName: doc.name,
      docId: doc.id,
      contentHash: hash,
      status: 'parsing',
      attempts: priorAttempts,
      realFormat,
      uploadExt: target.uploadExt,
      formatChecked: true,
      updatedAt: Date.now(),
    };
    if (uploaded.parseError) {
      rec.lastError = `自动解析触发失败：${uploaded.parseError}`;
      log('warn', `上传成功但触发解析失败：${file.path}：${uploaded.parseError}`, { docId: doc.id });
    }
    if (doc.name !== docName) {
      log('warn', `RAGFlow 返回的文档名与预期不一致（可能同名冲突）：预期 ${docName}，实际 ${doc.name}`, { docId: doc.id });
    }
    if (target.uploadExt !== origExt) {
      log('info', `文件扩展名与真实格式不一致，已按真实格式 .${target.uploadExt} 上传：${file.path}`, { realFormat });
    }
    state.files[key] = rec;
    if (ctx.dedup) {
      state.hashIndex[hashKey(datasetId, hash)] = {
        datasetId,
        docId: doc.id,
        docName: doc.name,
        contentHash: hash,
        status: 'parsing',
        attempts: priorAttempts,
        updatedAt: Date.now(),
      };
    }
    if (kind === 'added') ctx.summary.added += 1;
    else ctx.summary.updated += 1;
    log('info', `${kind === 'added' ? '新增' : '更新'}上传：${file.path} → ${doc.name} (#${doc.id})`, { datasetId, hash });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    ctx.summary.failed += 1;
    ctx.summary.errors.push(`${file.path} 上传失败：${msg}`);
    log('error', `上传失败 ${file.path}：${msg}`, { datasetId });
    state.files[key] = {
      key,
      mappingId: mapping.id,
      repoId,
      repoName,
      path: file.path,
      name: file.name,
      seafileId: file.id,
      size: file.size,
      mtime: file.mtime,
      datasetId,
      datasetName: mapping.dataset,
      docName,
      docId: '',
      contentHash: hash,
      status: 'failed',
      attempts: priorAttempts + 1,
      lastError: msg,
      realFormat,
      uploadExt: target.uploadExt,
      formatChecked: true,
      updatedAt: Date.now(),
    };
  }
  persistState();
}

async function reconcileDocs(ctx: RunContext, datasetIds: Set<string>): Promise<void> {
  for (const datasetId of datasetIds) {
    let docs: Map<string, RfDocument>;
    try {
      docs = await loadDocs(ctx, datasetId, true);
    } catch (e) {
      log('warn', `对账拉取文档列表失败 ${datasetId}：${String((e as Error)?.message ?? e)}`);
      continue;
    }
    // 1) 状态库里 done 但 RAGFlow 文档已不存在：标记失败，下轮重试上传
    for (const rec of Object.values(state.files)) {
      if (rec.datasetId !== datasetId || !rec.docId) continue;
      if (rec.status === 'done' && !docs.has(rec.docId)) {
        const missingDocId = rec.docId;
        rec.status = 'failed';
        rec.attempts = 0;
        rec.lastError = 'RAGFlow 文档已不存在（可能被手工删除）';
        rec.docId = '';
        rec.updatedAt = Date.now();
        dropHashEntriesForDoc(datasetId, missingDocId);
        delete state.managedDocs[docKey(datasetId, missingDocId)];
        log('warn', `检测到文档缺失，将重新上传：${rec.path}`, { datasetId });
      }
    }
    // 2) 本程序管理但已没有任何引用的孤儿文档（例如上传后状态未保存/意外副本），安全删除
    const referenced = referencedDocIds();
    const pending = new Set(state.pendingDeletes.map((p) => docKey(p.datasetId, p.docId)));
    for (const [dk, md] of Object.entries(state.managedDocs)) {
      if (md.datasetId !== datasetId) continue;
      if (referenced.has(dk) || pending.has(dk)) continue;
      if (!docs.has(md.docId)) {
        delete state.managedDocs[dk];
        continue;
      }
      try {
        await deleteDocuments(datasetId, [md.docId]);
        delete state.managedDocs[dk];
        docs.delete(md.docId);
        ctx.summary.deleted += 1;
        log('info', `对账清理本程序孤儿文档：${md.docName} (#${md.docId})`, { datasetId });
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        ctx.summary.failed += 1;
        ctx.summary.errors.push(`对账删除孤儿文档 ${md.docName} 失败：${msg}`);
        log('error', `对账删除孤儿文档失败：${md.docName}：${msg}`);
      }
    }
    // 3) 只记录疑似 RAGFlow 自动改名副本，不删除用户手工文档
    for (const doc of docs.values()) {
      if (/\(\d+\)(\.[^./]+)?$/.test(doc.name) && !state.managedDocs[docKey(datasetId, doc.id)]) {
        log('warn', `发现非本程序管理的疑似副本（不自动删除）：${doc.name} (#${doc.id})`, { datasetId });
      }
    }
  }
  state.lastReconcileAt = Date.now();
  persistState();
}

async function pollParsing(ctx: RunContext): Promise<void> {
  const pendingRecords = Object.values(state.files).filter((r) => r.docId && (r.status === 'pending' || r.status === 'parsing'));
  if (!pendingRecords.length) return;
  const datasetIds = new Set(pendingRecords.map((r) => r.datasetId));
  for (const datasetId of datasetIds) {
    let docs: Map<string, RfDocument>;
    try {
      docs = await loadDocs(ctx, datasetId, true);
    } catch (e) {
      log('warn', `拉取解析状态失败 ${datasetId}：${String((e as Error)?.message ?? e)}`);
      continue;
    }
    for (const rec of pendingRecords) {
      if (rec.datasetId !== datasetId) continue;
      const doc = docs.get(rec.docId);
      if (!doc) {
        rec.status = 'failed';
        rec.lastError = 'RAGFlow 文档不存在';
        rec.attempts += 1;
        rec.updatedAt = Date.now();
        log('warn', `解析状态查询：文档不存在 ${rec.docName}`, { docId: rec.docId });
        continue;
      }
      const st = statusFromDoc(doc);
      if (st === 'done') {
        rec.status = 'done';
        rec.parsedAt = Date.now();
        rec.lastError = undefined;
        rec.updatedAt = Date.now();
        updateHashStatusForDoc(datasetId, rec.docId, 'done');
        ctx.summary.parsed += 1;
        log('info', `解析完成：${rec.docName} (#${rec.docId})`, { datasetId });
      } else if (st === 'failed') {
        rec.status = 'failed';
        rec.attempts += 1;
        rec.lastError = doc.error || 'RAGFlow 解析失败';
        rec.updatedAt = Date.now();
        updateHashStatusForDoc(datasetId, rec.docId, 'failed', rec.lastError);
        ctx.summary.failed += 1;
        ctx.summary.errors.push(`${rec.path} 解析失败：${rec.lastError}`);
        log('error', `解析失败：${rec.docName} (#${rec.docId})：${rec.lastError}`, { datasetId });
        if (rec.attempts >= MAX_ATTEMPTS) {
          log('error', `重试次数已达上限（${MAX_ATTEMPTS}），暂时跳过：${rec.path}`, { datasetId });
        }
      } else if (doc.status === 0 && rec.attempts < MAX_ATTEMPTS) {
        // 上传后没能触发解析时补触发一次
        try {
          await parseDocuments(datasetId, [rec.docId]);
          log('info', `补触发解析：${rec.docName} (#${rec.docId})`);
        } catch { /* 下次再试 */ }
      }
    }
  }
  persistState();
}

async function executeSync(reason: string): Promise<SyncSummary> {
  const summary = newSummary(reason);
  const s = getSettings();
  const rf = ragflowConfig();
  if (!rf.baseUrl || !rf.apiKey) throw new Error('请先在设置里配置 RAGFlow 地址和 API Key');
  if (!s.seafileUrl.trim() || !s.seafileUsername.trim() || !s.seafilePassword) {
    throw new Error('请先在设置里配置 Seafile 地址、账号和密码');
  }
  const mappings = normalizeMappings(s.seafileMappings);
  if (!mappings.length) throw new Error('请至少配置一条 Seafile → RAGFlow 数据集映射');

  mkdirSync(dataDir, { recursive: true });
  // 清理一天前的临时文件
  try {
    if (existsSync(tempDir)) {
      for (const name of readdirSync(tempDir)) {
        const p = join(tempDir, name);
        try {
          if (Date.now() - statSync(p).mtimeMs > 24 * 60 * 60 * 1000) rmSync(p, { force: true });
        } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }

  // 单实例锁（持锁进程已退出时立即清理过期锁，而不是死等 2 小时）
  try {
    if (lockHeldByLiveProcess()) {
      const age = existsSync(lockFile) ? Math.round((Date.now() - statSync(lockFile).mtimeMs) / 1000) : 0;
      log('warn', `已有同步实例在运行（锁文件 ${age} 秒前创建），本轮跳过`);
      summary.skipped += 1;
      summary.finishedAt = Date.now();
      summary.durationMs = summary.finishedAt - summary.startedAt;
      return summary;
    }
    if (existsSync(lockFile)) rmSync(lockFile, { force: true });
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now(), reason }), 'utf8');
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    log('warn', `获取同步锁失败，本轮跳过：${msg}`);
    summary.skipped += 1;
    summary.finishedAt = Date.now();
    summary.durationMs = summary.finishedAt - summary.startedAt;
    return summary;
  }

  const includeExts = new Set(
    String(s.seafileIncludeExts ?? '')
      .split(/[,\s，]+/)
      .map((x) => x.trim().toLowerCase().replace(/^\./, ''))
      .filter(Boolean),
  );
  const maxBytes = Math.max(1, Number(s.seafileMaxFileMb) || 100) * 1024 * 1024;

  try {
    log('info', `开始同步（${reason}）`);
    const { token, baseUrl } = await seafileLogin();
    const ctx: RunContext = {
      summary,
      docsCache: new Map(),
      baseUrl,
      token,
      maxBytes,
      dedup: s.seafileDedupByHash !== false,
    };

    const repos = await seafileListRepos(baseUrl, token);
    const repoById = new Map(repos.map((r) => [r.id, r]));
    const repoByName = new Map(repos.map((r) => [r.name, r]));
    const datasets = await listDatasets(true);
    const datasetByName = new Map(datasets.map((d) => [d.name, d.id]));

    // 1) 扫描所有映射目录
    const scans: SeafileMapResult[] = [];
    for (const m of mappings) {
      const repo = repoById.get(m.repo) ?? repoByName.get(m.repo);
      if (!repo) {
        const msg = `资料库不存在或无权限：${m.repo}`;
        summary.errors.push(msg);
        log('error', msg);
        continue;
      }
      if (repo.encrypted) {
        const msg = `资料库已加密，暂不纳入同步：${repo.name}`;
        summary.errors.push(msg);
        log('warn', msg);
        continue;
      }
      // 数据集不存在自动创建（使用 RAGFlow 默认配置）
      let datasetId = datasetByName.get(m.dataset);
      if (!datasetId) {
        try {
          const created = await createDataset(m.dataset);
          datasetId = created.id;
          datasetByName.set(m.dataset, datasetId);
          summary.createdDatasets += 1;
          log('info', `已创建 RAGFlow 数据集：${m.dataset} (#${datasetId})`);
        } catch (e) {
          const msg = `创建数据集 ${m.dataset} 失败：${String((e as Error)?.message ?? e)}`;
          summary.errors.push(msg);
          log('error', msg);
          continue;
        }
      }
      const files: SeafileFile[] = [];
      try {
        await scanSeafileDir(baseUrl, token, repo.id, m.path, files, { includeExts, maxBytes });
      } catch (e) {
        const msg = `列出目录失败 ${repo.name}${m.path}：${String((e as Error)?.message ?? e)}`;
        summary.errors.push(msg);
        log('error', msg);
        continue;
      }
      log('info', `扫描 ${repo.name}${m.path}：${files.length} 个文件`);
      scans.push({ mapping: m, repoId: repo.id, repoName: repo.name, files });
    }

    // 2) 处理已删除/映射变更/数据集变更的旧记录（先删后传，改名自然走删旧+传新）
    const scannedByKey = new Map<string, { scan: SeafileMapResult; file: SeafileFile; datasetId: string }>();
    for (const scan of scans) {
      const dsId = datasetByName.get(scan.mapping.dataset) ?? '';
      for (const file of scan.files) {
        scannedByKey.set(`${scan.mapping.id}:${file.path}`, { scan, file, datasetId: dsId });
      }
    }
    for (const key of Object.keys(state.files)) {
      const rec = state.files[key];
      const current = scannedByKey.get(key);
      // 当前扫描里同一路径仍存在且仓库/映射/数据集一致：留给文件处理阶段
      const sameTarget = current && current.scan.mapping.id === rec.mappingId && current.scan.repoId === rec.repoId && current.datasetId === rec.datasetId;
      if (sameTarget) continue;
      log('info', `来源已删除或映射变化：${rec.repoName}${rec.path}`);
      await detachFileRecord(ctx, key, true);
    }
    // 清理已从待解除列表删除、但来源文件已删除/映射已变化的忽略记录
    for (const key of Object.keys(state.ignored ?? {})) {
      const ig = state.ignored![key];
      const current = scannedByKey.get(key);
      const sameTarget = current && current.scan.mapping.id === ig.mappingId && current.scan.repoId === ig.repoId;
      if (!sameTarget) delete state.ignored![key];
    }
    await retryPendingDeletes(ctx);
    persistState();

    // 3) 逐文件检测变更/上传
    for (const scan of scans) {
      const datasetId = datasetByName.get(scan.mapping.dataset)!;
      for (const file of scan.files) {
        const key = `${scan.mapping.id}:${file.path}`;
        let rec = state.files[key];

        // 用户已从待解除密码列表删除：文件未变化则跳过（不解密/不上传）；文件更新后重新检测
        const ignored = state.ignored?.[key];
        if (ignored) {
          const sameIgnoredFile = ignored.seafileId === file.id && ignored.mtime === file.mtime && ignored.size === file.size;
          if (sameIgnoredFile) continue;
          delete state.ignored![key];
        }

        // 状态库丢失恢复：无记录时尝试按 RAGFlow 文档名对齐
        if (!rec) {
          const docName = recoveryDocName(scan.repoName, file.path);
          if (docName) {
            try {
              const docs = await loadDocs(ctx, datasetId);
              const found = [...docs.values()].find((d) => d.name === docName);
              if (found) {
                const st = statusFromDoc(found);
                rec = {
                  key,
                  mappingId: scan.mapping.id,
                  repoId: scan.repoId,
                  repoName: scan.repoName,
                  path: file.path,
                  name: file.name,
                  seafileId: file.id,
                  size: file.size,
                  mtime: file.mtime,
                  datasetId,
                  datasetName: scan.mapping.dataset,
                  docName: found.name,
                  docId: found.id,
                  status: st === 'done' ? 'done' : st === 'failed' ? 'failed' : 'parsing',
                  attempts: st === 'failed' ? 1 : 0,
                  updatedAt: Date.now(),
                  parsedAt: st === 'done' ? Date.now() : undefined,
                };
                state.files[key] = rec;
                if (!state.managedDocs[docKey(datasetId, found.id)]) {
                  state.managedDocs[docKey(datasetId, found.id)] = { datasetId, docId: found.id, docName: found.name, addedAt: Date.now() };
                }
                summary.recovered += 1;
                log('info', `状态库恢复：按文档名找回 ${docName} (#${found.id})`);
                persistState();
                if (st !== 'failed') continue;
              }
            } catch { /* 恢复失败则按新文件上传 */ }
          }
        }

        if (rec) {
          const unchanged = rec.seafileId === file.id && rec.mtime === file.mtime && rec.size === file.size;
          if (unchanged) {
            if (rec.status === 'locked') {
              continue; // 等待用户在设置页输入密码解除，不自动重试上传
            }
            if (rec.status === 'done') {
              // 运行时抽查文档是否还在，不在则交给对账阶段标记重传
              continue;
            }
            if (rec.status === 'pending' || rec.status === 'parsing') {
              continue; // 解析中，后面统一查状态
            }
            if (rec.status === 'failed') {
              // 旧版本状态库里的失败记录还没有做过加密检测（formatChecked 为空）：即使已达重试上限也再检测一次，
              // 这样旧版本上传过但解析失败的加密文件能被识别为“待解除密码”并清理旧文档。
              if (rec.attempts >= MAX_ATTEMPTS && rec.formatChecked) {
                summary.skipped += 1;
                continue;
              }
              // 重试：先清理旧文档（如有），再重新上传
              const prevAttempts = rec.attempts;
              const oldDocId = rec.docId;
              const oldDocName = rec.docName;
              const oldDatasetId = rec.datasetId;
              const stillUsed = Object.entries(state.files).some(([k, r]) => k !== key && r.datasetId === oldDatasetId && oldDocId && r.docId === oldDocId);
              const deleteOk = (!oldDocId || stillUsed) ? true : await detachFileRecord(ctx, key, false);
              if (!deleteOk) {
                // 删除旧文档失败：保留旧记录，下一轮再试，避免同名冲突产生 (1) 副本
                persistState();
                continue;
              }
              await processUpload(ctx, scan.mapping, scan.repoId, scan.repoName, datasetId, file, prevAttempts, 'updated');
              continue;
            }
            continue;
          }

          // 元数据变化：删旧 + 传新（若旧文档仍被其它路径引用则只解除引用）
          const prevAttempts = 0;
          const oldDocId = rec.docId;
          const oldDocName = rec.docName;
          const oldDatasetId = rec.datasetId;
          const prevUploadPath = uploadedPathOf(file.path, file.name, rec.uploadExt);
          const sameName = rec.datasetId === datasetId && oldDocName === buildDocName(scan.repoName, prevUploadPath, rec.contentHash ?? '');
          const removeOk = await detachFileRecord(ctx, key, !sameName);
          if (!removeOk && sameName) {
            // 旧文档删除失败且新旧同名：恢复旧记录，下一轮再试，避免 RAGFlow 自动改名产生重复副本
            state.files[key] = rec;
            summary.failed += 1;
            summary.errors.push(`${file.path} 更新失败：旧文档尚未删除成功`);
            persistState();
            continue;
          }
          void oldDocId;
          void oldDatasetId;
          persistState();
          await processUpload(ctx, scan.mapping, scan.repoId, scan.repoName, datasetId, file, prevAttempts, rec.seafileId === file.id ? 'updated' : 'updated');
          continue;
        }

        // 新文件
        await processUpload(ctx, scan.mapping, scan.repoId, scan.repoName, datasetId, file, 0, 'added');
      }
    }

    // 4) 查询解析状态
    await pollParsing(ctx);

    // 5) 对账（清理本程序孤儿文档、抽查缺失/副本）
    const datasetIdsForReconcile = new Set<string>([
      ...Object.values(state.files).map((r) => r.datasetId),
      ...Object.values(state.hashIndex).map((h) => h.datasetId),
      ...Object.values(state.managedDocs).map((m) => m.datasetId),
      ...state.pendingDeletes.map((p) => p.datasetId),
    ]);
    await reconcileDocs(ctx, datasetIdsForReconcile);

    summary.finishedAt = Date.now();
    summary.durationMs = summary.finishedAt - summary.startedAt;
    state.lastRun = summary;
    persistState();
    log('info', `同步结束：新增 ${summary.added} / 更新 ${summary.updated} / 删除 ${summary.deleted} / 去重 ${summary.deduped} / 恢复 ${summary.recovered} / 待密码 ${summary.locked} / 失败 ${summary.failed} / 解析完成 ${summary.parsed}，耗时 ${summary.durationMs}ms`, { summary });
    return summary;
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    summary.errors.push(msg);
    summary.failed += 1;
    summary.finishedAt = Date.now();
    summary.durationMs = summary.finishedAt - summary.startedAt;
    state.lastRun = summary;
    persistState();
    log('error', `同步异常：${msg}`);
    throw e;
  } finally {
    try { if (existsSync(lockFile)) rmSync(lockFile, { force: true }); } catch { /* ignore */ }
  }
}

async function tick(): Promise<void> {
  if (!started || running) return;
  const s = getSettings();
  const configured = !!s.seafileUrl.trim() && !!s.seafileUsername.trim() && !!s.seafilePassword && s.seafileMappings.length > 0;
  if (!s.seafileSyncEnabled || !configured) return;
  const intervalMs = Math.max(1, Number(s.seafileSyncMinutes) || 30) * 60_000;
  const lastAt = state.lastRun?.finishedAt ?? 0;
  if (!forced && lastAt && Date.now() - lastAt < intervalMs) return;
  forced = false;
  await runSync('schedule');
}

/** 启动定时同步调度（幂等） */
export function startSeafileSync(): void {
  if (started) return;
  started = true;
  timer = setInterval(() => { void tick(); }, TICK_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
  void tick();
}

/** 配置变化后让调度器尽快检查（例如刚启用/修改周期） */
export function refreshSeafileSync(): void {
  forced = true;
  void tick();
}

/** 手动立即同步（异步启动，不阻塞 HTTP 请求） */
export function triggerSeafileSync(reason = 'manual'): boolean {
  if (running) return false;
  void runSync(reason).catch(() => { /* 已记录日志与 lastRun */ });
  return true;
}

async function runSync(reason: string): Promise<SyncSummary | null> {
  if (running) return null;
  running = true;
  try {
    return await executeSync(reason);
  } catch {
    return state.lastRun ?? null;
  } finally {
    running = false;
  }
}

/** 仅供测试/脚本用：等待一次完整同步 */
export async function runSeafileSyncOnce(reason = 'manual'): Promise<SyncSummary> {
  const r = await runSync(reason);
  if (!r) throw new Error('同步正在运行中');
  return r;
}

export interface SeafileLockedFile {
  key: string;
  repoName: string;
  path: string;
  name: string;
  size: number;
  datasetName: string;
  encryptionKind: SeafileEncryptionKind;
  encryptionLabel: string;
  realFormat: string;
  lockedAt: number;
  lastUnlockError?: string;
}

export interface SeafileUnlockResult {
  key: string;
  repoName: string;
  path: string;
  name: string;
  ok: boolean;
  error?: string;
  code?: string;
  docId?: string;
  docName?: string;
  realFormat?: string;
  correctedExt?: boolean;
  status?: FileRecord['status'];
}

export interface SeafileStatusData {
  configured: boolean;
  enabled: boolean;
  running: boolean;
  intervalMinutes: number;
  nextRunAt: number | null;
  lastRun: SyncSummary | null;
  lastReconcileAt: number | null;
  stats: {
    files: number;
    done: number;
    parsing: number;
    failed: number;
    locked: number;
    managedDocs: number;
    pendingDeletes: number;
  };
  /** 等待用户输入密码解除的加密文件列表（不含任何密码信息） */
  lockedFiles: SeafileLockedFile[];
  logs: string[];
  stateFile: string;
  logFile: string;
  error?: string;
  missing: string[];
}

export function getSeafileStatus(): SeafileStatusData {
  const s = getSettings();
  const missing: string[] = [];
  if (!s.ragflowBaseUrl.trim() || !s.ragflowApiKey.trim()) missing.push('RAGFlow 地址 / API Key');
  if (!s.seafileUrl.trim()) missing.push('Seafile 地址');
  if (!s.seafileUsername.trim()) missing.push('同步账号');
  if (!s.seafilePassword) missing.push('密码');
  if (!s.seafileMappings.length) missing.push('同步映射（至少一条：资料库 + RAGFlow 数据集）');
  const configured = missing.length === 0;
  const files = Object.values(state.files);
  const lastAt = state.lastRun?.finishedAt ?? 0;
  const intervalMs = Math.max(1, Number(s.seafileSyncMinutes) || 30) * 60_000;
  const lockedFiles: SeafileLockedFile[] = files
    .filter((f) => f.status === 'locked')
    .map((f) => ({
      key: f.key,
      repoName: f.repoName,
      path: f.path,
      name: f.name,
      size: f.size,
      datasetName: f.datasetName,
      encryptionKind: f.encryptionKind || 'office',
      encryptionLabel: encryptionLabel(f.encryptionKind || 'office', f.realFormat),
      realFormat: f.realFormat || '',
      lockedAt: f.lockedAt || f.updatedAt,
      lastUnlockError: f.lastUnlockError || '',
    }))
    .sort((a, b) => a.repoName.localeCompare(b.repoName) || a.path.localeCompare(b.path))
    .slice(0, 500);
  return {
    configured,
    enabled: s.seafileSyncEnabled,
    running,
    intervalMinutes: Math.max(1, Number(s.seafileSyncMinutes) || 30),
    nextRunAt: s.seafileSyncEnabled && configured ? (lastAt ? lastAt + intervalMs : Date.now()) : null,
    lastRun: state.lastRun ?? null,
    lastReconcileAt: state.lastReconcileAt ?? null,
    stats: {
      files: files.length,
      done: files.filter((f) => f.status === 'done').length,
      parsing: files.filter((f) => f.status === 'pending' || f.status === 'parsing').length,
      failed: files.filter((f) => f.status === 'failed').length,
      locked: files.filter((f) => f.status === 'locked').length,
      managedDocs: Object.keys(state.managedDocs).length,
      pendingDeletes: state.pendingDeletes.length,
    },
    lockedFiles,
    logs: logBuffer.slice(-200),
    stateFile,
    logFile,
    error: state.lastRun?.errors?.slice(-1)[0],
    missing,
  };
}

export interface SeafileDismissResult {
  removed: number;
  keys: string[];
  status: SeafileStatusData;
}

/**
 * 从「待解除密码」列表删除一个或多个加密文件：不解密、不上传 RAGFlow，也不修改 Seafile 原文件。
 * 会记住文件指纹（seafileId/mtime/size），后续同步遇到同一未变化文件时跳过、不再提示；
 * 若该路径文件后续被更新（指纹变化），会重新检测。
 */
export function dismissSeafileLockedFiles(keys: string[]): SeafileDismissResult {
  const uniqueKeys = [...new Set((Array.isArray(keys) ? keys : []).map((k) => String(k ?? '').trim()).filter(Boolean))];
  if (!uniqueKeys.length) throw new Error('请选择要删除的文件');
  if (running) throw new Error('同步正在进行中，请等待本轮同步结束后再删除');
  if (lockHeldByLiveProcess()) throw new Error('同步正在进行中，请等待本轮同步结束后再删除');
  const removed: string[] = [];
  for (const key of uniqueKeys) {
    const rec = state.files[key];
    if (!rec || rec.status !== 'locked') continue;
    delete state.files[key];
    if (!state.ignored) state.ignored = {};
    state.ignored[key] = {
      key,
      mappingId: rec.mappingId,
      repoId: rec.repoId,
      path: rec.path,
      seafileId: rec.seafileId,
      size: rec.size,
      mtime: rec.mtime,
      ignoredAt: Date.now(),
    };
    removed.push(key);
    log('info', `已从待解除密码列表删除（不解密、不上传）：${rec.repoName}${rec.path}`, { key });
  }
  if (removed.length) persistState();
  return { removed: removed.length, keys: removed, status: getSeafileStatus() };
}

/**
 * 使用用户本次输入的密码解除一个或多个待解锁文件，并把解密后的文件上传 RAGFlow。
 * - 只处理 status=locked 的记录；密码只在本次调用内存中使用，不落盘、不写日志、不进入 RAGFlow 文档名；
 * - 解密成功后按真实格式修正上传扩展名、按解密后内容哈希去重，状态变为 parsing；
 * - 密码错误不改变 locked 状态，只记录 lastUnlockError 供界面提示重试。
 */
export async function unlockSeafileFiles(keys: string[], password: string): Promise<SeafileUnlockResult[]> {
  const s = getSettings();
  const rf = ragflowConfig();
  if (!rf.baseUrl || !rf.apiKey) throw new Error('请先在设置里配置 RAGFlow 地址和 API Key');
  if (!s.seafileUrl.trim() || !s.seafileUsername.trim() || !s.seafilePassword) {
    throw new Error('请先在设置里配置 Seafile 地址、账号和密码');
  }
  const uniqueKeys = [...new Set((Array.isArray(keys) ? keys : []).map((k) => String(k ?? '').trim()).filter(Boolean))];
  if (!uniqueKeys.length) throw new Error('请选择要解除密码的文件');
  if (typeof password !== 'string' || password.length === 0) throw new Error('请输入文件密码');
  if (running) throw new Error('同步正在进行中，请等待本轮同步结束后再解除密码');

  // 与定时同步共用同一把锁文件，避免解锁上传与同步扫描/对账并发修改状态
  if (lockHeldByLiveProcess()) throw new Error('同步正在进行中，请等待本轮同步结束后再解除密码');
  try {
    if (existsSync(lockFile)) rmSync(lockFile, { force: true });
    writeFileSync(lockFile, JSON.stringify({ pid: process.pid, startedAt: Date.now(), reason: 'unlock' }), 'utf8');
  } catch (e) {
    throw new Error(`获取同步锁失败，请稍后重试：${String((e as Error)?.message ?? e)}`);
  }

  const results: SeafileUnlockResult[] = [];
  try {
    const { token, baseUrl } = await seafileLogin();
    const maxBytes = Math.max(1, Number(s.seafileMaxFileMb) || 100) * 1024 * 1024;
    const summary = newSummary('unlock');
    const ctx: RunContext = {
      summary,
      docsCache: new Map(),
      baseUrl,
      token,
      maxBytes,
      dedup: s.seafileDedupByHash !== false,
    };
    log('info', `开始解除文件密码（共 ${uniqueKeys.length} 个文件）`);

    for (const key of uniqueKeys) {
      const rec = state.files[key];
      if (!rec) {
        results.push({ key, repoName: '', path: '', name: '', ok: false, code: 'NOT_FOUND', error: '文件记录不存在或已同步变更，请刷新后重试' });
        continue;
      }
      const baseResult = { key, repoName: rec.repoName, path: rec.path, name: rec.name };
      if (rec.status !== 'locked') {
        results.push({ ...baseResult, ok: false, code: 'NOT_LOCKED', error: '该文件当前不是待解除密码状态' });
        continue;
      }
      try {
        const file: SeafileFile = { path: rec.path, name: rec.name, id: rec.seafileId, size: rec.size, mtime: rec.mtime };
        const dl = await downloadFileBuffer(ctx, rec.repoId, file);
        let decrypted;
        try {
          decrypted = await decryptSeafileBuffer(dl.buffer, rec.name, password);
        } catch (e) {
          const code = e instanceof SeafileCryptoError ? e.code : 'DECRYPT_FAILED';
          const rawMsg = String((e as Error)?.message ?? e);
          const msg = code === 'BAD_PASSWORD' ? '密码不正确，请重新输入' : rawMsg;
          rec.lastUnlockError = msg;
          rec.updatedAt = Date.now();
          state.files[key] = rec;
          persistState();
          log('warn', `解除密码失败：${rec.path}：${msg}`, { key });
          results.push({ ...baseResult, ok: false, code, error: msg });
          continue;
        }

        const decryptedHash = sha256Buffer(decrypted.buffer);
        const realFormat = decrypted.format || extOf(rec.name);
        const target = resolveUploadTarget(rec.repoName, rec.path, rec.name, realFormat, decryptedHash);

        // 理论上 locked 记录没有 docId；若旧版本残留了加密原文件的 docId，先清理（仍被其他路径引用时只解除引用）
        if (rec.docId) {
          const stillUsed = Object.entries(state.files).some(([k, r]) => k !== key && r.datasetId === rec.datasetId && r.docId === rec.docId);
          if (!stillUsed) await detachFileRecord(ctx, key, true);
        }

        let reused: { docId: string; docName: string; status: 'done' | 'failed' | 'parsing' } | null = null;
        if (ctx.dedup) {
          const hk = hashKey(rec.datasetId, decryptedHash);
          const existingHash = state.hashIndex[hk];
          if (existingHash && existingHash.status !== 'failed') {
            const docs = await loadDocs(ctx, rec.datasetId);
            const docStillThere = docs.has(existingHash.docId) && !!state.managedDocs[docKey(rec.datasetId, existingHash.docId)];
            if (docStillThere) {
              const doc = docs.get(existingHash.docId)!;
              reused = { docId: doc.id, docName: existingHash.docName, status: statusFromDoc(doc) };
            } else {
              delete state.hashIndex[hk];
              delete state.managedDocs[docKey(rec.datasetId, existingHash.docId)];
            }
          }
        }

        let docId = '';
        let docName = '';
        let parseError: string | undefined;
        if (reused) {
          docId = reused.docId;
          docName = reused.docName;
          rec.status = reused.status;
          if (reused.status === 'done') rec.parsedAt = Date.now();
        } else {
          const uploaded = await uploadDocumentForSync(rec.datasetId, target.docName, decrypted.buffer, target.mime);
          const doc = uploaded.doc;
          parseError = uploaded.parseError;
          docId = doc.id;
          docName = doc.name;
          state.managedDocs[docKey(rec.datasetId, doc.id)] = { datasetId: rec.datasetId, docId: doc.id, docName: doc.name, addedAt: Date.now() };
          mutateDocCache(ctx, rec.datasetId, doc.id, doc);
          rec.status = 'parsing';
          if (ctx.dedup) {
            state.hashIndex[hashKey(rec.datasetId, decryptedHash)] = {
              datasetId: rec.datasetId,
              docId: doc.id,
              docName: doc.name,
              contentHash: decryptedHash,
              status: 'parsing',
              attempts: 0,
              updatedAt: Date.now(),
            };
          }
        }

        rec.docId = docId;
        rec.docName = docName;
        rec.contentHash = decryptedHash;
        rec.realFormat = realFormat;
        rec.uploadExt = target.uploadExt;
        rec.encryptionKind = decrypted.encryptionKind || rec.encryptionKind || '';
        rec.lockedAt = undefined;
        rec.lastUnlockError = undefined;
        rec.lastError = parseError ? `自动解析触发失败：${parseError}` : undefined;
        rec.formatChecked = true;
        rec.updatedAt = Date.now();
        state.files[key] = rec;
        persistState();
        log('info', `已解除密码并${reused ? '命中内容去重' : '上传 RAGFlow'}：${rec.path} → ${docName} (#${docId})`, {
          datasetId: rec.datasetId,
          realFormat,
          correctedExt: target.uploadExt !== extOf(rec.name),
        });
        if (target.uploadExt !== extOf(rec.name)) {
          log('info', `解除密码后按真实格式 .${target.uploadExt} 上传：${rec.path}`, { realFormat });
        }
        results.push({
          ...baseResult,
          ok: true,
          docId,
          docName,
          realFormat,
          correctedExt: target.uploadExt !== extOf(rec.name),
          status: rec.status,
        });
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        const cur = state.files[key] || rec;
        cur.status = 'locked';
        cur.lastUnlockError = `处理失败：${msg}`;
        cur.updatedAt = Date.now();
        state.files[key] = cur;
        persistState();
        log('error', `解除密码处理失败：${rec.path}：${msg}`, { key });
        results.push({ ...baseResult, ok: false, code: 'UNLOCK_FAILED', error: msg });
      }
    }
    const okCount = results.filter((r) => r.ok).length;
    log('info', `解除文件密码结束：成功 ${okCount} / 失败 ${results.length - okCount}`);
    // 释放锁后按需触发一次同步，刷新上传后的解析状态
    setTimeout(() => {
      try { refreshSeafileSync(); } catch { /* ignore */ }
    }, 800);
    return results;
  } finally {
    try { if (existsSync(lockFile)) rmSync(lockFile, { force: true }); } catch { /* ignore */ }
  }
}

export async function testSeafileConnection(): Promise<{ ok: boolean; repos?: SeafileRepoInfo[]; error?: string }> {
  try {
    const { token, baseUrl } = await seafileLogin();
    const repos = await seafileListRepos(baseUrl, token);
    return { ok: true, repos };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
}

export async function seafileReposForUi(): Promise<SeafileRepoInfo[]> {
  const { token, baseUrl } = await seafileLogin();
  return seafileListRepos(baseUrl, token);
}
