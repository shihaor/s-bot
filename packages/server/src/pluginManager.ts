import AdmZip from 'adm-zip';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  PLUGIN_ROOT,
  DEFAULT_PENPOT_PLUGIN_ID,
  encryptPluginSecret,
  ensurePluginRoot,
  defaultPenpotManifest,
  getPluginRecord,
  listPluginSummaries,
  parsePluginManifest,
  pluginClientSummary,
  pluginMissingFields,
  pluginSkillId,
  readPluginRecords,
  renderPluginTemplate,
  resolvedPluginConfig,
  slugPluginPart,
  writePluginRecords,
  type InstalledPluginRecord,
  type PluginClientSummary,
} from './plugins.js';
import { createAgent, deleteAgent, getSettings, listAgents, saveSettings, updateAgent } from './repo.js';
import { importSkill, refreshConfig, resetSkillInventory, restartSidecar, skillDirOf } from './opencode.js';
import { parsePenpotInput, testPenpotMcpConnection } from './penpot.js';
import { decryptSecret } from './secrets.js';

const MAX_PLUGIN_ENTRIES = 2000;
const MAX_PLUGIN_BYTES = 300 * 1024 * 1024;

function safeJoin(baseDir: string, rel: string): string {
  const clean = String(rel ?? '').replace(/\\/g, '/').replace(/^\.\/+/, '');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').some((x) => x === '..' || x === '')) {
    throw new Error(`插件包路径不合法：${rel}`);
  }
  const full = resolve(baseDir, clean);
  const root = resolve(baseDir);
  if (full !== root && !full.startsWith(root + '/') && !full.startsWith(root + '\\')) {
    throw new Error(`插件包路径越界：${rel}`);
  }
  return full;
}

function extractPluginZip(buffer: Buffer, destDir: string): void {
  let zip: AdmZip;
  try { zip = new AdmZip(buffer); } catch { throw new Error('不是有效的插件 zip 文件'); }
  const entries = zip.getEntries();
  if (!entries.length) throw new Error('插件包为空');
  if (entries.length > MAX_PLUGIN_ENTRIES) throw new Error(`插件包文件数超过上限（${MAX_PLUGIN_ENTRIES}）`);

  const normalized = entries
    .filter((e) => !e.isDirectory)
    .map((e) => ({ entry: e, name: e.entryName.replace(/\\/g, '/').replace(/^\/+/, '') }))
    .filter((x) => x.name && !x.name.endsWith('/'));

  const manifestCandidates = normalized
    .filter((x) => /(^|\/)plugin\.json$/i.test(x.name))
    .sort((a, b) => a.name.split('/').length - b.name.split('/').length);
  if (!manifestCandidates.length) throw new Error('插件包缺少 plugin.json（需放在 zip 根目录或单层文件夹内）');
  const manifestEntry = manifestCandidates[0]!.name;
  const prefix = manifestEntry.includes('/') ? manifestEntry.slice(0, manifestEntry.lastIndexOf('/') + 1) : '';

  let totalBytes = 0;
  mkdirSync(destDir, { recursive: true });
  for (const item of normalized) {
    if (prefix && !item.name.startsWith(prefix)) continue;
    const rel = prefix ? item.name.slice(prefix.length) : item.name;
    if (!rel) continue;
    const data = item.entry.getData();
    totalBytes += data.length;
    if (totalBytes > MAX_PLUGIN_BYTES) throw new Error('插件包解压后体积超过上限（300MB）');
    const full = safeJoin(destDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
}

function removeSkillById(skillId: string): void {
  const dir = skillDirOf(skillId);
  if (!dir) return;
  try { rmSync(dirname(dir), { recursive: true, force: true }); } catch { /* ignore */ }
}

function syncPluginSkills(record: InstalledPluginRecord, oldRecord: InstalledPluginRecord | null): void {
  const installed: string[] = [];
  for (const skill of record.manifest.skills) {
    const file = safeJoin(record.dir, skill.path);
    if (!existsSync(file)) throw new Error(`插件技能文件不存在：${skill.path}`);
    const content = readFileSync(file, 'utf8');
    const id = pluginSkillId(record.id, skill.id);
    importSkill({ id, content, overwrite: true });
    installed.push(id);
  }
  // 升级后清理旧版本存在、但新版本已移除的技能
  const oldIds = (oldRecord?.manifest.skills ?? []).map((s) => pluginSkillId(record.id, s.id));
  for (const oldId of oldIds) {
    if (!installed.includes(oldId)) removeSkillById(oldId);
  }
  resetSkillInventory();
}

function syncPluginAgents(record: InstalledPluginRecord): void {
  const config = resolvedPluginConfig(record);
  const keep = new Set<string>();
  for (const tpl of record.manifest.agents) {
    const originAgentId = `plugin:${record.id}:${tpl.id}`;
    keep.add(originAgentId);
    const existing = listAgents().find((a) => a.originAgentId === originAgentId) ?? null;
    const skills = [...new Set(tpl.skills.map((s) => (
      s.startsWith(`plugin-${slugPluginPart(record.id)}-`) ? slugPluginPart(s) : pluginSkillId(record.id, s)
    )))];
    const tags = [...new Set([`插件:${record.manifest.name}`, ...(tpl.tags ?? [])])];
    const systemPrompt = renderPluginTemplate(tpl.systemPrompt, record, config);
    const color = tpl.color || '#5B8CFF';
    const initial = tpl.initial || tpl.name.slice(0, 1);
    const tools = tpl.tools ?? { read: true, web: false, shell: false };
    if (existing) {
      updateAgent(existing.id, {
        name: tpl.name,
        role: tpl.role,
        color,
        initial,
        systemPrompt,
        description: tpl.description ?? '',
        tools,
        skills,
        tags,
      });
    } else {
      createAgent({
        name: tpl.name,
        role: tpl.role,
        color,
        initial,
        systemPrompt,
        description: tpl.description ?? '',
        visibility: 'team',
        tools,
        skills,
        tags,
        shared: false,
        owner: `插件:${record.manifest.name}`,
        originAgentId,
        originOwner: record.manifest.name,
      });
    }
  }
  for (const agent of listAgents()) {
    const origin = String(agent.originAgentId ?? '');
    if (origin.startsWith(`plugin:${record.id}:`) && !keep.has(origin)) {
      deleteAgent(agent.id);
    }
  }
}

/** 安装或升级插件 zip：解析 manifest、安装技能/智能体、保存注册表并重载执行引擎 */
export function installPluginFromZip(buffer: Buffer): PluginClientSummary {
  ensurePluginRoot();
  const tempDir = join(PLUGIN_ROOT, `.tmp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    extractPluginZip(buffer, tempDir);
    const manifestFile = join(tempDir, 'plugin.json');
    if (!existsSync(manifestFile)) throw new Error('插件包缺少 plugin.json');
    let rawManifest: unknown;
    try { rawManifest = JSON.parse(readFileSync(manifestFile, 'utf8')); } catch { throw new Error('plugin.json 不是合法 JSON'); }
    const manifest = parsePluginManifest(rawManifest, tempDir);
    if (manifest.id === DEFAULT_PENPOT_PLUGIN_ID) {
      throw new Error(`${DEFAULT_PENPOT_PLUGIN_ID} 是 S-BOT 默认插件，不能通过上传插件包覆盖`);
    }

    const records = readPluginRecords();
    const oldRecord = records.find((r) => r.id === manifest.id) ?? null;
    const finalDir = join(PLUGIN_ROOT, manifest.id);
    const backupDir = `${finalDir}.bak-${Date.now().toString(36)}`;
    let hadOldDir = false;
    if (existsSync(finalDir)) {
      // 临时解压目录和最终目录在同一根目录下，直接重命名备份，失败时可恢复
      try { renameSync(finalDir, backupDir); hadOldDir = true; } catch {
        rmSync(finalDir, { recursive: true, force: true });
      }
    }
    try {
      mkdirSync(PLUGIN_ROOT, { recursive: true });
      renameSync(tempDir, finalDir);
      const now = Date.now();
      const next: InstalledPluginRecord = {
        id: manifest.id,
        enabled: oldRecord?.enabled === true && pluginMissingFields({
          ...(oldRecord as InstalledPluginRecord),
          manifest,
          dir: finalDir,
        }).length === 0,
        installedAt: oldRecord?.installedAt ?? now,
        updatedAt: now,
        dir: finalDir,
        manifest,
        values: oldRecord?.values ?? {},
        secretsEnc: oldRecord?.secretsEnc ?? {},
      };
      // 先按新配置检查必填项；升级后如果旧启用状态不再完整，自动回到禁用待配置
      if (oldRecord?.enabled && pluginMissingFields(next).length) next.enabled = false;
      syncPluginSkills(next, oldRecord);
      syncPluginAgents(next);
      const nextRecords = oldRecord ? records.map((r) => (r.id === next.id ? next : r)) : [...records, next];
      writePluginRecords(nextRecords);
      if (hadOldDir) rmSync(backupDir, { recursive: true, force: true });
      refreshConfig();
      restartSidecar();
      return pluginClientSummary(next);
    } catch (e) {
      // 安装过程失败：尽量恢复旧版本目录
      try {
        if (existsSync(finalDir)) rmSync(finalDir, { recursive: true, force: true });
        if (hadOldDir && existsSync(backupDir)) renameSync(backupDir, finalDir);
      } catch { /* ignore */ }
      throw e;
    }
  } finally {
    try { if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export interface SavePluginConfigPatch {
  enabled?: boolean;
  values?: Record<string, unknown>;
}

/** 保存插件配置 / 启停插件：密钥留空保持原值，配置变化后同步智能体模板并重载执行引擎 */
export function savePluginConfig(id: string, patch: SavePluginConfigPatch): PluginClientSummary {
  const records = readPluginRecords();
  const idx = records.findIndex((r) => r.id === id);
  if (idx < 0) throw new Error('插件不存在');
  const record = records[idx]!;
  const values: Record<string, string | boolean> = { ...record.values };
  const secretsEnc: Record<string, string> = { ...record.secretsEnc };
  const incoming = patch.values && typeof patch.values === 'object' ? patch.values : null;
  if (incoming) {
    for (const field of record.manifest.config.fields) {
      if (!Object.prototype.hasOwnProperty.call(incoming, field.key)) continue;
      const raw = incoming[field.key];
      if (field.secret) {
        const text = raw === undefined || raw === null ? '' : String(raw);
        // 密钥留空表示保持原值，避免用户只改其他字段时把 Token 清掉
        if (text.trim()) secretsEnc[field.key] = encryptPluginSecret(text);
      } else if (field.type === 'switch') {
        values[field.key] = raw === true || raw === 'true' || raw === 'on' || raw === 1;
      } else {
        values[field.key] = raw === undefined || raw === null ? '' : String(raw);
      }
    }
  }
  const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : record.enabled;
  const updated: InstalledPluginRecord = {
    ...record,
    enabled,
    values,
    secretsEnc,
    updatedAt: Date.now(),
  };
  normalizeDefaultPluginRecord(updated);
  if (updated.enabled) {
    const missing = pluginMissingFields(updated);
    if (missing.length) throw new Error(`请先填写必填配置：${missing.join('、')}`);
  }
  syncPluginAgents(updated);
  const nextRecords = records.map((r, i) => (i === idx ? updated : r));
  writePluginRecords(nextRecords);
  syncDefaultPluginLegacySettings(updated);
  refreshConfig();
  restartSidecar();
  return pluginClientSummary(updated);
}

/** 卸载插件：删除插件智能体、技能目录、插件文件与注册表记录 */
export function uninstallPluginById(id: string): { ok: true } {
  const records = readPluginRecords();
  const record = records.find((r) => r.id === id);
  if (!record) throw new Error('插件不存在');
  if (record.manifest.builtin) throw new Error('S-BOT 默认插件不能卸载，可以在配置抽屉中停用');
  for (const agent of listAgents()) {
    if (String(agent.originAgentId ?? '').startsWith(`plugin:${id}:`)) deleteAgent(agent.id);
  }
  for (const skill of record.manifest.skills) {
    removeSkillById(pluginSkillId(id, skill.id));
  }
  try { if (existsSync(record.dir)) rmSync(record.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  try {
    const pluginDir = join(PLUGIN_ROOT, id);
    if (existsSync(pluginDir)) rmSync(pluginDir, { recursive: true, force: true });
  } catch { /* ignore */ }
  resetSkillInventory();
  writePluginRecords(records.filter((r) => r.id !== id));
  syncDefaultPluginLegacySettings(record);
  refreshConfig();
  restartSidecar();
  return { ok: true };
}

/** 默认插件（Penpot）配置归一化：支持粘贴完整 MCP 链接自动拆分地址与 Key */
function normalizePenpotRecord(record: InstalledPluginRecord): void {
  if (record.id !== DEFAULT_PENPOT_PLUGIN_ID) return;
  const rawUrl = String(record.values?.penpotUrl ?? '').trim();
  const currentKey = decryptSecret(record.secretsEnc?.penpotMcpKey ?? '');
  const parsed = parsePenpotInput(rawUrl || '', currentKey);
  record.values = { ...record.values, penpotUrl: parsed.url.replace(/\/+$/, '') };
  if (parsed.key) {
    record.secretsEnc = { ...record.secretsEnc, penpotMcpKey: encryptPluginSecret(parsed.key) };
  }
}

function normalizeDefaultPluginRecord(record: InstalledPluginRecord): void {
  if (record.id === DEFAULT_PENPOT_PLUGIN_ID) normalizePenpotRecord(record);
}

/** 把默认 Penpot 插件的配置同步回旧版 settings 字段，兼容旧版本/旧逻辑（测试/提示词/TLS/拓扑） */
function syncDefaultPluginLegacySettings(record: InstalledPluginRecord | null): void {
  if (!record || record.id !== DEFAULT_PENPOT_PLUGIN_ID) return;
  const config = resolvedPluginConfig(record);
  const parsed = parsePenpotInput(String(config.penpotUrl ?? ''), String(config.penpotMcpKey ?? ''));
  saveSettings({
    penpotEnabled: record.enabled && !!parsed.key,
    penpotUrl: parsed.url,
    penpotMcpKey: parsed.key,
  });
}

/**
 * 启动时确保 S-BOT 默认插件（Penpot 设计）存在：
 * - 旧版设置里已配置 Penpot 的用户会自动迁移为默认插件的配置与启用状态；
 * - 新用户也会看到默认 Penpot 插件（默认地址，待填 MCP Key 后启用）；
 * - 把插件配置镜像写回旧版 settings 字段，保证旧版字段与其他内置逻辑兼容。
 */
export function ensureDefaultPlugins(): void {
  ensurePluginRoot();
  const manifest = defaultPenpotManifest();
  const dir = join(PLUGIN_ROOT, DEFAULT_PENPOT_PLUGIN_ID);
  mkdirSync(dir, { recursive: true });
  try { writeFileSync(join(dir, 'plugin.json'), JSON.stringify(manifest, null, 2), 'utf8'); } catch { /* ignore */ }

  const records = readPluginRecords();
  let record = records.find((r) => r.id === DEFAULT_PENPOT_PLUGIN_ID) ?? null;
  if (!record) {
    const s = getSettings();
    const now = Date.now();
    const values: Record<string, string | boolean> = {
      penpotUrl: String(s.penpotUrl || manifest.config.fields[0]?.default || '').replace(/\/+$/, ''),
    };
    const secretsEnc: Record<string, string> = {};
    if (s.penpotMcpKey) secretsEnc.penpotMcpKey = encryptPluginSecret(s.penpotMcpKey);
    record = {
      id: DEFAULT_PENPOT_PLUGIN_ID,
      enabled: s.penpotEnabled === true && !!s.penpotMcpKey,
      installedAt: now,
      updatedAt: now,
      dir,
      manifest,
      values,
      secretsEnc,
    };
  } else {
    record = { ...record, dir, manifest };
    // 双向兼容：如果旧版本客户端在降级期间修改了旧版 Penpot 设置（与插件配置不一致），优先采用旧版设置迁移回插件
    const s = getSettings();
    const legacy = parsePenpotInput(String(s.penpotUrl || ''), String(s.penpotMcpKey || ''));
    const legacyUrl = legacy.url.replace(/\/+$/, '');
    const legacyKey = legacy.key;
    const legacyEnabled = s.penpotEnabled === true && !!legacyKey;
    const recCfg = resolvedPluginConfig(record);
    const recUrl = String(recCfg.penpotUrl ?? '').replace(/\/+$/, '');
    const recKey = String(recCfg.penpotMcpKey ?? '');
    if (legacyUrl !== recUrl || legacyKey !== recKey || legacyEnabled !== record.enabled) {
      const nextSecrets: Record<string, string> = { ...record.secretsEnc };
      if (legacyKey) nextSecrets.penpotMcpKey = encryptPluginSecret(legacyKey);
      else delete nextSecrets.penpotMcpKey;
      record = {
        ...record,
        enabled: legacyEnabled,
        values: { ...record.values, penpotUrl: legacyUrl },
        secretsEnc: nextSecrets,
      };
    }
  }
  normalizePenpotRecord(record);
  if (record.enabled && pluginMissingFields(record).length) record.enabled = false;
  const nextRecords = records.some((r) => r.id === DEFAULT_PENPOT_PLUGIN_ID)
    ? records.map((r) => (r.id === DEFAULT_PENPOT_PLUGIN_ID ? record! : r))
    : [...records, record];
  writePluginRecords(nextRecords);
  syncDefaultPluginLegacySettings(record);
}

/** 简单测试：检查插件目录、必填配置与 MCP 声明是否完整，并对远程 MCP 做一次连通性探测 */
export async function testPluginById(id: string): Promise<{ ok: boolean; detail?: string; error?: string }> {
  const record = getPluginRecord(id);
  if (!record) return { ok: false, error: '插件不存在' };
  if (!existsSync(record.dir)) return { ok: false, error: `插件目录不存在：${record.dir}` };
  if (id === DEFAULT_PENPOT_PLUGIN_ID) {
    normalizePenpotRecord(record);
    syncDefaultPluginLegacySettings(record);
    const missing = pluginMissingFields(record);
    if (missing.length) return { ok: false, error: `请先填写必填配置：${missing.join('、')}` };
    const cfg = resolvedPluginConfig(record);
    const r = await testPenpotMcpConnection({ url: String(cfg.penpotUrl ?? ''), key: String(cfg.penpotMcpKey ?? '') });
    if (!r.ok) return { ok: false, error: r.error || 'Penpot MCP 连接失败' };
    if (r.sessionConnected === false) {
      return {
        ok: false,
        error: `MCP 服务已连接（发现 ${r.toolCount ?? 0} 个工具），但还没有已连接的 Penpot 设计文件会话：${r.warning || '请在 Penpot 打开设计文件后点击 MCP → Connect，再重新测试。'}`,
      };
    }
    const tools = (r.tools ?? []).slice(0, 8).join('、');
    return {
      ok: true,
      detail: `${r.sessionConnected === true ? '连接成功：MCP 服务和 Penpot 设计文件会话均已连接' : 'MCP 服务连接成功'}，发现 ${r.toolCount ?? 0} 个工具${tools ? `（${tools}${(r.tools ?? []).length > 8 ? ' 等' : ''}）` : ''}`,
    };
  }
  const missing = pluginMissingFields(record);
  if (missing.length) return { ok: false, error: `请先填写必填配置：${missing.join('、')}` };
  const config = resolvedPluginConfig(record);
  const remote = record.manifest.mcp.servers.filter((s) => s.type === 'remote');
  let checked = 0;
  for (const srv of remote) {
    const url = renderPluginTemplate(srv.url ?? '', record, config).trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: `MCP 服务「${srv.key}」的地址不合法：${url}` };
    try {
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(6000) });
      checked += 1;
      // MCP stream 入口对 GET 通常返回 405/400，只要 HTTP 能响应就认为网络连通
      if (res.status >= 500) return { ok: false, error: `MCP 服务「${srv.key}」返回 HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, error: `无法连接 MCP 服务「${srv.key}」：${String((e as Error)?.message ?? e)}` };
    }
  }
  const local = record.manifest.mcp.servers.filter((s) => s.type === 'local');
  for (const srv of local) {
    const cmd = srv.command ?? [];
    if (!cmd.length) return { ok: false, error: `本地 MCP 服务「${srv.key}」缺少 command` };
    const first = renderPluginTemplate(cmd[0] ?? '', record, config);
    if (first.includes('{{')) return { ok: false, error: `本地 MCP 服务「${srv.key}」的 command 含未解析占位符` };
  }
  const parts: string[] = [];
  if (record.manifest.agents.length) parts.push(`${record.manifest.agents.length} 个智能体模板`);
  if (record.manifest.skills.length) parts.push(`${record.manifest.skills.length} 个技能`);
  if (record.manifest.prompts.length) parts.push(`${record.manifest.prompts.length} 个提示词`);
  if (remote.length || local.length) parts.push(`${remote.length + local.length} 个 MCP 服务${checked ? `（已探测 ${checked} 个远程）` : ''}`);
  return { ok: true, detail: `配置完整${parts.length ? `，包含${parts.join('、')}` : ''}` };
}

export interface ExportedPluginPackage {
  id: string;
  name: string;
  version: string;
  fileName: string;
  buffer: Buffer;
  sha256: string;
  size: number;
}

/** 把本地已安装插件目录重新打包为 zip（用于共享到技术组件中心插件库） */
export function exportInstalledPluginPackage(id: string): ExportedPluginPackage {
  const record = getPluginRecord(id);
  if (!record) throw new Error('插件不存在');
  if (!existsSync(record.dir)) throw new Error(`插件目录不存在：${record.dir}`);
  const zip = new AdmZip();
  let count = 0;
  let total = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const stat = statSync(full);
        total += stat.size;
        if (total > 300 * 1024 * 1024) throw new Error('插件目录体积超过 300MB，无法打包共享');
        if (++count > 2000) throw new Error('插件文件数超过 2000，无法打包共享');
        const rel = relative(record.dir, full).replace(/\\/g, '/');
        zip.addFile(rel, readFileSync(full));
      }
    }
  };
  walk(record.dir);
  if (!zip.getEntry('plugin.json')) throw new Error('插件目录缺少 plugin.json');
  const buffer = zip.toBuffer();
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  return {
    id: record.id,
    name: record.manifest.name,
    version: record.manifest.version,
    fileName: `${record.id}-${record.manifest.version}.zip`,
    buffer,
    sha256,
    size: buffer.length,
  };
}

export { listPluginSummaries };
export type { PluginClientSummary };
