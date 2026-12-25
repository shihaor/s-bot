import {
  applyCenterNoticesSnapshot,
  centerNoticeCountAll,
  centerNoticesUnreadCount,
  getSettings,
  getSettingValue,
  setSettingValue,
  type CenterNoticeInput,
} from './repo.js';
import { ensureCenterSession, normalizeCenterBase } from './sbotCenter.js';
import { broadcast } from './events.js';

/**
 * 技术组件中心通知公告同步：
 * - 主动定时调用 POST {中心地址}/item/notice/listAll，只保留 status=PUBLISHED；
 * - 首次同步把最近 7 天发布的公告标为未读，之后新公告/内容变化重新标未读；
 * - 失败时保留本地缓存，并把错误展示在消息中心。
 */

export interface NoticeSyncResult {
  added: number;
  updated: number;
  removed: number;
  /** 本次中心返回并落库的已发布公告数 */
  total: number;
  unread: number;
  errors: string[];
  at: number;
}

const SYNC_INTERVAL_MS = 2 * 60 * 1000;
const PAGE_LIMIT = 100;
const MAX_PAGES = 10;
const LAST_SYNC_KEY = 'center_notices_last_sync_at';

let timer: NodeJS.Timeout | null = null;
let syncing: Promise<NoticeSyncResult> | null = null;
let lastError = '';
let lastSyncAt = (() => {
  const n = Number(getSettingValue(LAST_SYNC_KEY));
  return Number.isFinite(n) && n > 0 ? n : 0;
})();

function centerBase(): string {
  return normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
}

function errorText(result: { res?: Response; json?: any; text?: string }): string {
  const json = result.json;
  if (json?.msg) return String(json.msg);
  if (json?.message) return String(json.message);
  if (result.res && !result.res.ok) return `HTTP ${result.res.status}：${String(result.text ?? '').slice(0, 160)}`;
  if (json?.code !== undefined) return `技术组件中心 code=${String(json.code)}`;
  return '技术组件中心返回了无法识别的内容';
}

async function postNoticeList(base: string, body: Record<string, unknown>, cookie = '') {
  const res = await fetch(`${base}/notice/listAll`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { res, json, text };
}

async function listAllPage(base: string, body: Record<string, unknown>): Promise<any> {
  let result = await postNoticeList(base, body);
  // 读接口一般免登录；如果中心要求登录（code=3003），尝试复用 Mattermost SSO 换来的中心会话
  if (result.json?.code === 3003) {
    let cookie = '';
    try {
      const sess = await ensureCenterSession(true);
      cookie = sess.cookie;
    } catch (e) {
      throw new Error(`读取中心公告需要登录技术组件中心：${String((e as Error).message ?? e)}`);
    }
    result = await postNoticeList(base, body, cookie);
  }
  if (result.res && !result.res.ok) {
    throw new Error(`技术组件中心 HTTP ${result.res.status}：${result.text.slice(0, 160)}`);
  }
  if (!result.json) throw new Error('技术组件中心返回了非 JSON 响应');
  if (result.json.code !== undefined && result.json.code !== 0) {
    throw new Error(errorText(result));
  }
  return result.json;
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeNotice(raw: any): CenterNoticeInput | null {
  if (!raw || typeof raw !== 'object') return null;
  const status = String(raw.status ?? '').toUpperCase();
  if (status !== 'PUBLISHED') return null;
  const externalId = raw.id !== undefined && raw.id !== null ? String(raw.id).trim() : '';
  if (!externalId) return null;
  const body = String(raw.noticeInfo ?? raw.body ?? '').trim();
  let title = String(raw.title ?? '').trim();
  if (!title) {
    const firstLine = body.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? '';
    title = firstLine.slice(0, 60) || '（无标题公告）';
  }
  const createTime = num(raw.createTime);
  const publishTime = num(raw.publishTime) || createTime || Date.now();
  return {
    externalId,
    title: title.slice(0, 300),
    body: body.slice(0, 50_000),
    author: String(raw.publishUserName ?? raw.createUserName ?? '').trim(),
    publishTime,
    createTime,
    top: num(raw.top),
    viewNums: num(raw.viewNums),
    batterNums: num(raw.batterNums),
  };
}

async function fetchPublishedNotices(base: string): Promise<CenterNoticeInput[]> {
  const all: any[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const json = await listAllPage(base, { startPage: page, limit: PAGE_LIMIT });
    const data = json?.data ?? {};
    const list: any[] = Array.isArray(data) ? data : (Array.isArray(data.list) ? data.list : []);
    if (!list.length) break;
    all.push(...list);
    const total = num(data.total, all.length);
    if (all.length >= total || list.length < PAGE_LIMIT) break;
  }
  const map = new Map<string, CenterNoticeInput>();
  for (const raw of all) {
    const item = normalizeNotice(raw);
    if (item) map.set(item.externalId, item);
  }
  return [...map.values()];
}

/** 同步中心公告（并发调用会复用同一个进行中的任务） */
export function syncCenterNotices(): Promise<NoticeSyncResult> {
  if (syncing) return syncing;
  syncing = (async (): Promise<NoticeSyncResult> => {
    try {
      const base = centerBase();
      const firstSync = centerNoticeCountAll() === 0;
      const items = await fetchPublishedNotices(base);
      const now = Date.now();
      const r = applyCenterNoticesSnapshot(items, { firstSync, now });
      const at = Date.now();
      lastSyncAt = at;
      lastError = '';
      try { setSettingValue(LAST_SYNC_KEY, String(at)); } catch { /* ignore */ }
      const unread = centerNoticesUnreadCount();
      if (r.added || r.updated || r.removed) {
        broadcast('messages', { source: 'center-notice', action: 'sync', added: r.added, updated: r.updated, removed: r.removed });
      }
      return { ...r, total: items.length, unread, errors: [], at };
    } catch (e) {
      lastError = String((e as Error)?.message ?? e);
      return {
        added: 0,
        updated: 0,
        removed: 0,
        total: 0,
        unread: centerNoticesUnreadCount(),
        errors: [lastError],
        at: lastSyncAt,
      };
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

export function centerNoticeStatus(): {
  url: string;
  lastSyncAt: number;
  lastError: string;
  syncing: boolean;
  unread: number;
} {
  return {
    url: centerBase(),
    lastSyncAt,
    lastError,
    syncing: !!syncing,
    unread: centerNoticesUnreadCount(),
  };
}

/** 启动后台同步：启动后立即拉一次，之后每 2 分钟拉一次 */
export function startNoticePoller(): void {
  if (timer) return;
  void syncCenterNotices().catch(() => { /* 结果已记录在 lastError */ });
  timer = setInterval(() => {
    void syncCenterNotices().catch(() => { /* ignore */ });
  }, SYNC_INTERVAL_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** 设置里的中心地址变更后立即重新拉取（延迟执行，不阻塞接口响应） */
export function triggerNoticeSyncSoon(): void {
  setTimeout(() => { void syncCenterNotices().catch(() => { /* ignore */ }); }, 50);
}
