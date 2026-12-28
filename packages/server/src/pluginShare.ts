import { getSettings, getOrCreateInstanceId } from './repo.js';
import { getLanIdentity } from './lan.js';
import { normalizeCenterBase } from './sbotCenter.js';
import { latestMattermostSession } from './mattermostAuth.js';
import { exportInstalledPluginPackage } from './pluginManager.js';
import { getPluginRecord, type PluginManifest } from './plugins.js';

export interface PluginShareResult {
  ok: boolean;
  error?: string;
  pluginId?: string;
  version?: string;
  publishedAt?: number;
  centerUrl?: string;
  marketUrl?: string;
  notified?: boolean;
  noticeTitle?: string;
}

/**
 * 把本地已加载的插件共享到技术组件中心插件库：
 * 打包插件目录 → 上传 zip（Base64）+ 元数据到 /item/sbot/plugin/share。
 * 其他人把插件市场地址配置为 <中心地址>/sbot/plugin/market 即可看到并加载。
 */
export async function sharePluginToCenter(id: string): Promise<PluginShareResult> {
  let pkg;
  try {
    pkg = exportInstalledPluginPackage(id);
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
  const record = getPluginRecord(id);
  if (!record) return { ok: false, error: '插件不存在' };
  const manifest: PluginManifest = record.manifest;
  const base = normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
  const identity = getLanIdentity();
  const sharer = String(identity.name || '').trim() || 'S-BOT 用户';
  const mm = latestMattermostSession();
  const payload = {
    pluginId: manifest.id,
    name: manifest.name,
    version: manifest.version,
    description: manifest.description ?? '',
    author: manifest.author || sharer,
    icon: manifest.icon || '◆',
    tags: manifest.tags ?? [],
    features: manifest.features ?? [],
    configGuide: manifest.configGuide ?? '',
    readme: manifest.readme ?? '',
    homepage: manifest.homepage ?? '',
    minSbotVersion: manifest.minSbotVersion ?? '',
    agents: manifest.agents.map((a) => ({
      id: a.id,
      name: a.name,
      role: a.role,
      description: a.description ?? '',
      skills: a.skills ?? [],
    })),
    skills: manifest.skills.map((s) => ({ id: s.id, path: s.path })),
    sharer,
    terminalName: identity.name || sharer,
    instanceId: getOrCreateInstanceId(),
    mattermostId: mm?.mmUserId ?? '',
    fileName: pkg.fileName,
    size: pkg.size,
    sha256: pkg.sha256,
    zipBase64: pkg.buffer.toString('base64'),
  };
  const marketUrl = `${base}/sbot/plugin/market`;
  try {
    const res = await fetch(`${base}/sbot/plugin/share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60_000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) return { ok: false, error: `共享插件失败 HTTP ${res.status}`, centerUrl: base, marketUrl };
    if (!json) return { ok: false, error: '共享插件失败：技术组件中心返回非 JSON 响应', centerUrl: base, marketUrl };
    if (json.code !== undefined && json.code !== 0) {
      return { ok: false, error: String(json.msg ?? json.message ?? `技术组件中心 code=${json.code}`), centerUrl: base, marketUrl };
    }
    const data = json.data ?? {};
    const event = String(data.event ?? 'share') === 'update' ? 'update' : 'share';
    // 发布中心通知公告：其他 S-BOT 客户端同步公告后在消息中心看到插件发布/更新通知
    let notified = false;
    let noticeTitle = '';
    try {
      const nr = await fetch(`${base}/sbot/plugin/share-notice`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...payload,
          zipBase64: undefined,
          event,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const ntext = await nr.text();
      let njson: any = null;
      try { njson = ntext ? JSON.parse(ntext) : null; } catch { njson = null; }
      if (nr.ok && njson && (njson.code === undefined || njson.code === 0)) {
        notified = true;
        noticeTitle = String(njson.data?.title ?? '');
      }
    } catch { /* 公告发布失败不影响插件共享成功 */ }
    return {
      ok: true,
      pluginId: String(data.pluginId ?? data.id ?? manifest.id),
      version: String(data.version ?? manifest.version),
      publishedAt: Number.isFinite(Number(data.publishedAt)) ? Number(data.publishedAt) : undefined,
      centerUrl: base,
      marketUrl,
      notified,
      noticeTitle,
    };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 240), centerUrl: base, marketUrl };
  }
}
