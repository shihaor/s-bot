import { createHash } from 'node:crypto';
import { getSettings } from './repo.js';
import { installPluginFromZip } from './pluginManager.js';
import type { PluginClientSummary } from './plugins.js';

export interface MarketPluginItem {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  tags: string[];
  publishedAt: number | string | null;
  updatedAt: number | string | null;
  homepage: string;
  readme: string;
  configGuide: string;
  features: string[];
  minSbotVersion: string;
  downloadUrl: string;
  size: number;
  sha256: string;
}

export interface MarketIndex {
  configured: boolean;
  url: string;
  indexUrl: string;
  name: string;
  urlError?: string;
  error?: string;
  plugins: MarketPluginItem[];
}

function normalizeMarketUrl(rawInput: string): { url: string; indexUrl: string; error?: string } {
  const raw = String(rawInput ?? '').trim();
  if (!raw) return { url: '', indexUrl: '', error: '' };
  if (!/^https?:\/\//i.test(raw)) return { url: raw, indexUrl: '', error: '插件市场地址需要以 http:// 或 https:// 开头' };
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { url: raw, indexUrl: '', error: '插件市场地址只支持 http/https' };
    const indexUrl = /\.json$/i.test(u.pathname)
      ? u.toString()
      : `${u.toString().replace(/\/+$/, '')}/index.json`;
    return { url: u.toString(), indexUrl };
  } catch {
    return { url: raw, indexUrl: '', error: '插件市场地址格式不正确' };
  }
}

function normalizeTime(v: unknown): number | string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : v.trim();
  }
  return null;
}

function toStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String).map((s) => s.trim()).filter(Boolean);
  if (typeof v === 'string' && v.trim()) return v.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function normalizeMarketItem(raw: unknown, indexUrl: string): MarketPluginItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const id = String(o.id ?? '').trim();
  const name = String(o.name ?? id).trim();
  const download = String(o.downloadUrl ?? o.url ?? o.zip ?? '').trim();
  if (!id || !name || !download) return null;
  let downloadUrl = download;
  try { downloadUrl = new URL(download, indexUrl).toString(); } catch { return null; }
  return {
    id,
    name,
    version: String(o.version ?? '1.0.0').trim() || '1.0.0',
    description: String(o.description ?? '').trim(),
    author: String(o.author ?? '').trim(),
    icon: String(o.icon ?? '🧩').trim() || '🧩',
    tags: toStringArray(o.tags),
    publishedAt: normalizeTime(o.publishedAt ?? o.createdAt ?? o.publishTime),
    updatedAt: normalizeTime(o.updatedAt ?? o.modifiedAt),
    homepage: String(o.homepage ?? o.home ?? '').trim(),
    readme: String(o.readme ?? o.detail ?? o.longDescription ?? '').trim(),
    configGuide: String(o.configGuide ?? o.configuration ?? o.configMethod ?? '').trim(),
    features: toStringArray(o.features ?? o.feature ?? o.highlights),
    minSbotVersion: String(o.minSbotVersion ?? '').trim(),
    downloadUrl,
    size: Number.isFinite(Number(o.size)) ? Number(o.size) : 0,
    sha256: String(o.sha256 ?? '').trim().toLowerCase(),
  };
}

export async function fetchPluginMarket(): Promise<MarketIndex> {
  const settings = getSettings();
  const { url, indexUrl, error: urlError } = normalizeMarketUrl(settings.pluginMarketUrl);
  if (!url) return { configured: false, url: '', indexUrl: '', name: '', plugins: [] };
  if (urlError) return { configured: true, url, indexUrl: '', name: '', urlError, plugins: [] };
  try {
    const res = await fetch(indexUrl, { signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`市场索引返回 HTTP ${res.status}`);
    const json = await res.json() as unknown;
    const obj = json && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : {};
    // 兼容技术组件中心 Result 包装：{ code, success, data: { name, plugins } } / data: [...]
    const dataObj = obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)
      ? obj.data as Record<string, unknown>
      : null;
    const root = dataObj ?? obj;
    const listRaw: unknown[] = Array.isArray(json)
      ? json
      : Array.isArray(obj.data) ? obj.data as unknown[]
        : Array.isArray(root.plugins) ? root.plugins as unknown[]
          : Array.isArray(root.items) ? root.items as unknown[]
            : [];
    const plugins = listRaw
      .map((item) => normalizeMarketItem(item, indexUrl))
      .filter((x): x is MarketPluginItem => !!x);
    return {
      configured: true,
      url,
      indexUrl,
      name: typeof root.name === 'string' && root.name.trim() ? root.name.trim() : '插件市场',
      plugins,
    };
  } catch (e) {
    return { configured: true, url, indexUrl, name: '', error: String((e as Error)?.message ?? e), plugins: [] };
  }
}

/** 从插件市场下载并安装：服务端重新拉取市场索引，按 id 找下载地址，避免信任客户端传入的任意 URL */
export async function installPluginFromMarket(id: string): Promise<PluginClientSummary> {
  const targetId = String(id ?? '').trim();
  if (!targetId) throw new Error('缺少插件 id');
  const market = await fetchPluginMarket();
  if (!market.configured) throw new Error('还没有配置插件市场地址，请在设置 → 扩展插件或插件面板中填写');
  if (market.urlError) throw new Error(market.urlError);
  if (market.error) throw new Error(`读取插件市场失败：${market.error}`);
  const item = market.plugins.find((p) => p.id === targetId);
  if (!item) throw new Error(`插件市场中没有找到插件：${targetId}`);
  let res: Response;
  try {
    res = await fetch(item.downloadUrl, { signal: AbortSignal.timeout(120000) });
  } catch (e) {
    throw new Error(`下载插件包失败：${String((e as Error)?.message ?? e)}`);
  }
  if (!res.ok) throw new Error(`下载插件包失败：HTTP ${res.status}`);
  const len = Number(res.headers.get('content-length') ?? 0);
  if (len > 200 * 1024 * 1024) throw new Error('插件包超过 200MB 上限');
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error('下载到的插件包为空');
  if (buf.length > 200 * 1024 * 1024) throw new Error('插件包超过 200MB 上限');
  if (item.sha256) {
    const actual = createHash('sha256').update(buf).digest('hex');
    if (actual !== item.sha256) throw new Error('插件包 SHA256 校验失败，可能下载不完整或市场文件被更新');
  }
  return installPluginFromZip(buf);
}
