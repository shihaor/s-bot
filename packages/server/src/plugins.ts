import AdmZip from 'adm-zip';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { decryptSecret, encryptSecret } from './secrets.js';
import { getSettingValue, setSettingValue, DEFAULT_PENPOT_URL } from './repo.js';

/**
 * S-BOT 插件模式（声明式插件）：
 * - 插件包为 zip，包含 plugin.json（manifest）、agents/、skills/、prompts/ 等；
 * - 配置面板由 manifest.config.fields 动态渲染；
 * - 密钥字段加密存储，接口不回显；
 * - 插件可声明远程/本地 MCP 服务，启用并配置完整后合并进 OpenCode 执行引擎配置；
 * - 插件智能体模板与技能由 pluginManager 安装到本机。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
export const PLUGIN_ROOT = join(dataDir, 'plugins');
const REGISTRY_KEY = 'plugins_registry_v1';

export type PluginFieldType = 'text' | 'textarea' | 'password' | 'url' | 'number' | 'switch' | 'select';

export interface PluginFieldOption {
  label: string;
  value: string;
}

export interface PluginConfigField {
  key: string;
  label: string;
  type: PluginFieldType;
  required?: boolean;
  secret?: boolean;
  placeholder?: string;
  default?: string | boolean;
  help?: string;
  options?: PluginFieldOption[];
}

export interface PluginAgentTemplate {
  id: string;
  name: string;
  role: string;
  description?: string;
  systemPrompt: string;
  skills: string[];
  tools?: { read?: boolean; web?: boolean; shell?: boolean };
  tags?: string[];
  color?: string;
  initial?: string;
}

export interface PluginSkillEntry {
  id: string;
  path: string;
}

export interface PluginMcpServer {
  key: string;
  /** 可选：写入 OpenCode MCP servers 时使用的 key（默认 sbot-plugin-<插件id>-<key>；默认插件用原 key 保持工具名前缀兼容） */
  serverKey?: string;
  type: 'remote' | 'local';
  url?: string;
  headers?: Record<string, string>;
  command?: string[];
  environment?: Record<string, string>;
  timeout?: { startup?: number; tool?: number };
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  minSbotVersion: string;
  /** S-BOT 默认内置插件（不可卸载） */
  builtin?: boolean;
  /** 插件市场/共享到技术组件中心时展示的标签与能力说明 */
  tags: string[];
  features: string[];
  configGuide: string;
  readme: string;
  homepage: string;
  config: { fields: PluginConfigField[] };
  agents: PluginAgentTemplate[];
  skills: PluginSkillEntry[];
  prompts: string[];
  /** 提示词注入范围：默认只注入插件自带智能体；all 表示注入所有智能体 */
  promptScope?: 'all';
  mcp: { servers: PluginMcpServer[] };
}

export interface InstalledPluginRecord {
  id: string;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  dir: string;
  manifest: PluginManifest;
  /** 非密钥配置值（字符串/布尔） */
  values: Record<string, string | boolean>;
  /** 密钥字段配置值（encryptSecret 密文） */
  secretsEnc: Record<string, string>;
}

export interface PluginClientSummary {
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  icon: string;
  minSbotVersion: string;
  builtin?: boolean;
  tags: string[];
  features: string[];
  configGuide: string;
  readme: string;
  homepage: string;
  enabled: boolean;
  installedAt: number;
  updatedAt: number;
  fields: PluginConfigField[];
  values: Record<string, string | boolean>;
  secretsSet: Record<string, boolean>;
  configured: boolean;
  missingFields: string[];
  agents: Array<{ id: string; name: string; role: string; description: string; skills: string[] }>;
  skills: string[];
  prompts: number;
  mcpServers: Array<{ key: string; type: 'remote' | 'local' }>;
}

export function slugPluginPart(input: string, fallback = 'x'): string {
  const s = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return s || fallback;
}

export function pluginSkillId(pluginId: string, raw: string): string {
  const base = slugPluginPart(raw, 'skill').slice(0, 32);
  const pid = slugPluginPart(pluginId, 'plugin').slice(0, 24);
  return `plugin-${pid}-${base}`.slice(0, 64).replace(/-+$/, '');
}

function safeRelative(baseDir: string, rel: string): string {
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

function normalizeOptions(raw: unknown): PluginFieldOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (item && typeof item === 'object') {
      const o = item as Record<string, unknown>;
      const value = String(o.value ?? o.label ?? '').trim();
      return { label: String(o.label ?? value), value };
    }
    const s = String(item ?? '').trim();
    return { label: s, value: s };
  }).filter((o) => o.value);
}

function normalizeFields(raw: unknown): PluginConfigField[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw && typeof raw === 'object' && Array.isArray((raw as any).fields)) list = (raw as any).fields;
  const out: PluginConfigField[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const key = String(f.key ?? '').trim();
    if (!/^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(key) || seen.has(key)) continue;
    seen.add(key);
    const rawType = String(f.type ?? 'text');
    const type: PluginFieldType = (['text', 'textarea', 'password', 'url', 'number', 'switch', 'select'].includes(rawType)
      ? rawType : 'text') as PluginFieldType;
    const secret = type === 'password' || f.secret === true;
    const field: PluginConfigField = {
      key,
      label: String(f.label ?? key).trim() || key,
      type,
      required: f.required === true,
      secret,
      placeholder: typeof f.placeholder === 'string' ? f.placeholder : undefined,
      help: typeof f.help === 'string' ? f.help : undefined,
    };
    if (type === 'switch') {
      field.default = f.default === true || f.default === 'true';
    } else if (f.default !== undefined && f.default !== null) {
      field.default = String(f.default);
    }
    if (type === 'select') {
      field.options = normalizeOptions(f.options);
      if (!field.options.length) continue;
    }
    out.push(field);
  }
  return out;
}

function normalizeAgent(raw: unknown, idx: number): PluginAgentTemplate | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Record<string, unknown>;
  const name = String(a.name ?? '').trim();
  const role = String(a.role ?? '').trim() || '插件智能体';
  if (!name) return null;
  const id = slugPluginPart(String(a.id ?? name), `agent-${idx + 1}`);
  const skills = Array.isArray(a.skills) ? a.skills.map(String).map((s) => s.trim()).filter(Boolean) : [];
  const tags = Array.isArray(a.tags) ? a.tags.map(String).map((s) => s.trim()).filter(Boolean) : [];
  const toolsRaw = a.tools && typeof a.tools === 'object' ? a.tools as Record<string, unknown> : {};
  const tools = {
    read: toolsRaw.read !== false,
    web: toolsRaw.web === true,
    shell: toolsRaw.shell === true,
  };
  return {
    id,
    name,
    role,
    description: String(a.description ?? '').trim(),
    systemPrompt: String(a.systemPrompt ?? '').trim(),
    skills,
    tools,
    tags,
    color: typeof a.color === 'string' && a.color.trim() ? a.color.trim() : '#5B8CFF',
    initial: typeof a.initial === 'string' && a.initial.trim() ? a.initial.trim().slice(0, 2) : name.slice(0, 1),
  };
}

function normalizeMcp(raw: unknown): { servers: PluginMcpServer[] } {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const serversRaw = Array.isArray(obj.servers) ? obj.servers : [];
  const servers: PluginMcpServer[] = [];
  const seen = new Set<string>();
  for (const item of serversRaw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;
    const type: 'remote' | 'local' = s.type === 'local' ? 'local' : 'remote';
    const key = slugPluginPart(String(s.key ?? s.name ?? `server-${servers.length + 1}`), `server-${servers.length + 1}`);
    if (seen.has(key)) continue;
    seen.add(key);
    const server: PluginMcpServer = { key, type };
    const serverKeyRaw = typeof s.serverKey === 'string' ? s.serverKey.trim() : '';
    if (serverKeyRaw && /^[a-zA-Z0-9_-]+$/.test(serverKeyRaw)) server.serverKey = serverKeyRaw;
    if (type === 'remote') {
      const url = String(s.url ?? '').trim();
      if (!url) continue;
      server.url = url;
      if (s.headers && typeof s.headers === 'object') {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(s.headers as Record<string, unknown>)) headers[k] = String(v ?? '');
        if (Object.keys(headers).length) server.headers = headers;
      }
    } else {
      const rawCmd = Array.isArray(s.command) ? s.command.map(String) : typeof s.command === 'string' ? s.command.split(/\s+/) : [];
      const command = rawCmd.map((x) => x.trim()).filter(Boolean);
      if (!command.length) continue;
      server.command = command;
      if (s.environment && typeof s.environment === 'object') {
        const environment: Record<string, string> = {};
        for (const [k, v] of Object.entries(s.environment as Record<string, unknown>)) environment[k] = String(v ?? '');
        if (Object.keys(environment).length) server.environment = environment;
      }
      if (s.timeout && typeof s.timeout === 'object') {
        const t = s.timeout as Record<string, unknown>;
        const timeout: { startup?: number; tool?: number } = {};
        if (Number.isFinite(Number(t.startup))) timeout.startup = Number(t.startup);
        if (Number.isFinite(Number(t.tool))) timeout.tool = Number(t.tool);
        if (Object.keys(timeout).length) server.timeout = timeout;
      }
    }
    servers.push(server);
  }
  return { servers };
}

/** 解析并校验插件 manifest；baseDir 为插件解压后的目录，用于读取 agents/*.json 与检查技能/提示词文件 */
export function parsePluginManifest(rawInput: unknown, baseDir: string): PluginManifest {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) throw new Error('plugin.json 必须是 JSON 对象');
  const raw = rawInput as Record<string, unknown>;
  const rawId = String(raw.id ?? '').trim();
  const name = String(raw.name ?? rawId).trim();
  if (!rawId || !name) throw new Error('plugin.json 缺少 id 或 name');
  const id = slugPluginPart(rawId);
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('插件 id 只能使用小写字母、数字、- 和 _');
  const version = String(raw.version ?? '1.0.0').trim() || '1.0.0';

  const agents: PluginAgentTemplate[] = [];
  const rawAgents = Array.isArray(raw.agents) ? raw.agents : [];
  for (let i = 0; i < rawAgents.length; i++) {
    const item = rawAgents[i];
    if (typeof item === 'string') {
      const file = safeRelative(baseDir, item);
      if (!existsSync(file)) throw new Error(`插件智能体模板文件不存在：${item}`);
      let parsed: unknown;
      try { parsed = JSON.parse(readFileSync(file, 'utf8')); } catch { throw new Error(`插件智能体模板不是合法 JSON：${item}`); }
      const tpl = normalizeAgent(parsed, i);
      if (tpl) agents.push(tpl);
    } else {
      const tpl = normalizeAgent(item, i);
      if (tpl) agents.push(tpl);
    }
  }
  const agentIds = new Set<string>();
  for (const a of agents) {
    if (agentIds.has(a.id)) throw new Error(`插件智能体 id 重复：${a.id}`);
    agentIds.add(a.id);
  }

  const skills: PluginSkillEntry[] = [];
  const rawSkills = Array.isArray(raw.skills) ? raw.skills : null;
  if (rawSkills) {
    for (const item of rawSkills) {
      if (typeof item !== 'string' || !item.trim()) continue;
      let rel = item.replace(/\\/g, '/').trim();
      let full = safeRelative(baseDir, rel);
      if (existsSync(full) && statSync(full).isDirectory()) {
        rel = `${rel.replace(/\/+$/, '')}/SKILL.md`;
        full = safeRelative(baseDir, rel);
      }
      if (!existsSync(full) || !statSync(full).isFile()) throw new Error(`插件技能文件不存在：${item}`);
      const base = rel.replace(/\/+$/, '').split('/').pop() ?? 'skill';
      const dirPart = /\/SKILL\.md$/i.test(rel) ? (rel.split('/').slice(-2, -1)[0] ?? base) : base.replace(/\.md$/i, '');
      const sid = slugPluginPart(dirPart, 'skill');
      if (skills.some((s) => s.id === sid)) continue;
      skills.push({ id: sid, path: rel });
    }
  } else {
    const root = join(baseDir, 'skills');
    if (existsSync(root) && statSync(root).isDirectory()) {
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          const rel = `skills/${entry.name}/SKILL.md`;
          if (existsSync(join(root, entry.name, 'SKILL.md'))) {
            const sid = slugPluginPart(entry.name, 'skill');
            if (!skills.some((s) => s.id === sid)) skills.push({ id: sid, path: rel });
          }
        } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
          const sid = slugPluginPart(entry.name.replace(/\.md$/i, ''), 'skill');
          if (!skills.some((s) => s.id === sid)) skills.push({ id: sid, path: `skills/${entry.name}` });
        }
      }
    }
  }

  const prompts: string[] = [];
  if (Array.isArray(raw.prompts)) {
    for (const item of raw.prompts) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const rel = item.replace(/\\/g, '/').trim();
      const full = safeRelative(baseDir, rel);
      if (!existsSync(full) || !statSync(full).isFile()) throw new Error(`插件提示词文件不存在：${item}`);
      prompts.push(rel);
    }
  }

  const toStringList = (v: unknown): string[] => {
    if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, 30);
    if (typeof v === 'string' && v.trim()) return v.split(/[,，、\n]/).map((x) => x.trim()).filter(Boolean).slice(0, 30);
    return [];
  };

  return {
    id,
    name,
    version,
    description: String(raw.description ?? '').trim(),
    author: String(raw.author ?? '').trim(),
    icon: String(raw.icon ?? '🧩').trim() || '🧩',
    minSbotVersion: String(raw.minSbotVersion ?? '').trim(),
    builtin: false,
    tags: toStringList(raw.tags),
    features: toStringList(raw.features),
    configGuide: String(raw.configGuide ?? '').trim(),
    readme: String(raw.readme ?? '').trim(),
    homepage: String(raw.homepage ?? '').trim(),
    config: { fields: normalizeFields(raw.config) },
    agents,
    skills,
    prompts,
    promptScope: raw.promptScope === 'all' ? 'all' : undefined,
    mcp: normalizeMcp(raw.mcp),
  };
}

export function readPluginRecords(): InstalledPluginRecord[] {
  const raw = getSettingValue(REGISTRY_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && typeof x === 'object' && typeof x.id === 'string').map((x) => {
      const r = x as InstalledPluginRecord;
      return {
        ...r,
        enabled: r.enabled === true,
        values: r.values && typeof r.values === 'object' ? r.values : {},
        secretsEnc: r.secretsEnc && typeof r.secretsEnc === 'object' ? r.secretsEnc : {},
        manifest: r.manifest,
      };
    });
  } catch {
    return [];
  }
}

export function writePluginRecords(records: InstalledPluginRecord[]): void {
  setSettingValue(REGISTRY_KEY, JSON.stringify(records));
}

export function getPluginRecord(id: string): InstalledPluginRecord | null {
  return readPluginRecords().find((r) => r.id === id) ?? null;
}

export function resolvedPluginConfig(record: InstalledPluginRecord): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const field of record.manifest.config.fields) {
    let val: unknown;
    if (field.secret) val = decryptSecret(record.secretsEnc?.[field.key] ?? '');
    else val = record.values?.[field.key];
    if (val === undefined || val === null || val === '') val = field.default;
    if (field.type === 'switch') out[field.key] = val === true || val === 'true';
    else out[field.key] = val === undefined || val === null ? '' : String(val);
  }
  return out;
}

export function pluginMissingFields(record: InstalledPluginRecord): string[] {
  const config = resolvedPluginConfig(record);
  const missing: string[] = [];
  for (const field of record.manifest.config.fields) {
    if (!field.required) continue;
    const v = config[field.key];
    if (field.type === 'switch') continue;
    if (v === undefined || v === null || String(v).trim() === '') missing.push(field.label);
  }
  return missing;
}

export function renderPluginTemplate(text: string, record: InstalledPluginRecord, config = resolvedPluginConfig(record)): string {
  return String(text ?? '').replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, rawKey: string) => {
    const key = String(rawKey);
    if (key === 'pluginDir') return record.dir.replace(/\\/g, '/');
    if (key === 'dataDir') return dataDir.replace(/\\/g, '/');
    if (key === 'pluginId') return record.id;
    if (key === 'pluginName') return record.manifest.name;
    if (key === 'pluginVersion') return record.manifest.version;
    if (key.startsWith('config.')) {
      const v = config[key.slice(7)];
      return v === undefined || v === null ? '' : String(v);
    }
    if (Object.prototype.hasOwnProperty.call(config, key)) {
      const v = config[key];
      return v === undefined || v === null ? '' : String(v);
    }
    return '';
  });
}

export function pluginClientSummary(record: InstalledPluginRecord): PluginClientSummary {
  const values: Record<string, string | boolean> = {};
  const secretsSet: Record<string, boolean> = {};
  for (const field of record.manifest.config.fields) {
    if (field.secret) {
      secretsSet[field.key] = !!decryptSecret(record.secretsEnc?.[field.key] ?? '');
      values[field.key] = '';
    } else {
      const v = record.values?.[field.key] ?? field.default ?? (field.type === 'switch' ? false : '');
      values[field.key] = field.type === 'switch' ? (v === true || v === 'true') : String(v ?? '');
    }
  }
  const missingFields = pluginMissingFields(record);
  return {
    id: record.id,
    name: record.manifest.name,
    version: record.manifest.version,
    description: record.manifest.description,
    author: record.manifest.author,
    icon: record.manifest.icon,
    minSbotVersion: record.manifest.minSbotVersion,
    builtin: record.manifest.builtin === true,
    tags: record.manifest.tags ?? [],
    features: record.manifest.features ?? [],
    configGuide: record.manifest.configGuide ?? '',
    readme: record.manifest.readme ?? '',
    homepage: record.manifest.homepage ?? '',
    enabled: record.enabled,
    installedAt: record.installedAt,
    updatedAt: record.updatedAt,
    fields: record.manifest.config.fields,
    values,
    secretsSet,
    configured: missingFields.length === 0,
    missingFields,
    agents: record.manifest.agents.map((a) => ({ id: a.id, name: a.name, role: a.role, description: a.description ?? '', skills: a.skills })),
    skills: record.manifest.skills.map((s) => pluginSkillId(record.id, s.id)),
    prompts: record.manifest.prompts.length,
    mcpServers: record.manifest.mcp.servers.map((s) => ({ key: pluginMcpServerKey(record.id, s), type: s.type })),
  };
}

export function listPluginSummaries(): PluginClientSummary[] {
  return readPluginRecords().map(pluginClientSummary).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
}

export function pluginMcpServerKey(pluginId: string, srv: PluginMcpServer): string {
  const raw = srv.serverKey && /^[a-zA-Z0-9_-]+$/.test(srv.serverKey)
    ? srv.serverKey
    : `sbot-plugin-${pluginId}-${srv.key}`;
  return raw.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** 供执行引擎配置合并：只导出「已启用且必填配置完整」的插件 MCP */
export function pluginMcpServers(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const record of readPluginRecords()) {
    if (!record.enabled) continue;
    if (pluginMissingFields(record).length) continue;
    const config = resolvedPluginConfig(record);
    for (const srv of record.manifest.mcp.servers) {
      const key = pluginMcpServerKey(record.id, srv);
      if (srv.type === 'remote') {
        const url = renderPluginTemplate(srv.url ?? '', record, config).trim();
        if (!/^https?:\/\//i.test(url)) continue;
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(srv.headers ?? {})) headers[k] = renderPluginTemplate(v, record, config);
        out[key] = {
          type: 'remote',
          url,
          enabled: true,
          ...(Object.keys(headers).length ? { headers } : {}),
        };
      } else {
        const command = (srv.command ?? []).map((c) => renderPluginTemplate(c, record, config)).filter(Boolean);
        if (!command.length) continue;
        const environment: Record<string, string> = {};
        for (const [k, v] of Object.entries(srv.environment ?? {})) environment[k] = renderPluginTemplate(v, record, config);
        out[key] = {
          type: 'local',
          command,
          enabled: true,
          ...(Object.keys(environment).length ? { environment } : {}),
          ...(srv.timeout ? { timeout: srv.timeout } : {}),
        };
      }
    }
  }
  return out;
}

function readPluginPrompts(record: InstalledPluginRecord): string {
  if (!record.manifest.prompts.length) return '';
  const config = resolvedPluginConfig(record);
  const parts: string[] = [];
  for (const rel of record.manifest.prompts) {
    try {
      const full = safeRelative(record.dir, rel);
      const body = readFileSync(full, 'utf8').trim();
      if (body) parts.push(renderPluginTemplate(body, record, config));
    } catch { /* 单个提示词读取失败不影响其他内容 */ }
  }
  if (!parts.length) return '';
  return [`【插件：${record.manifest.name}】`, ...parts].join('\n');
}

/** 只给插件自带智能体注入该插件的 prompts/*.md；promptScope=all 的插件由全局注入负责 */
export function pluginPromptForAgent(agent: { originAgentId?: string }): string {
  const origin = String(agent.originAgentId ?? '');
  const m = origin.match(/^plugin:([a-z0-9][a-z0-9_-]*):/);
  if (!m) return '';
  const record = getPluginRecord(m[1]);
  if (!record || !record.enabled || pluginMissingFields(record).length) return '';
  if (record.manifest.promptScope === 'all') return '';
  return readPluginPrompts(record);
}

/** 全局插件提示词：promptScope=all 且已启用、配置完整的插件提示词注入所有智能体 */
export function pluginGlobalPromptSections(): string {
  const parts: string[] = [];
  for (const record of readPluginRecords()) {
    if (!record.enabled || pluginMissingFields(record).length) continue;
    if (record.manifest.promptScope !== 'all') continue;
    const text = readPluginPrompts(record);
    if (text) parts.push(text);
  }
  return parts.join('\n\n');
}

export const DEFAULT_PENPOT_PLUGIN_ID = 'penpot';

/** S-BOT 默认插件：Penpot 设计（把原内置 Penpot 连接迁移为默认插件，兼容旧版本镜像设置） */
export function defaultPenpotManifest(): PluginManifest {
  return {
    id: DEFAULT_PENPOT_PLUGIN_ID,
    name: 'Penpot 设计',
    version: '1.0.0',
    description: 'Penpot 设计 MCP：在聊天或智能体里直接设计页面、只读评审页面，并把设计稿转换为 Vue2 / Vue3 / React 代码。',
    author: 'S-BOT',
    icon: 'P',
    minSbotVersion: '0.2.80',
    builtin: true,
    tags: ['设计', 'Penpot', 'MCP', '评审', '转代码'],
    features: [
      '连接 Penpot 设计 MCP（自动拆分完整 MCP 链接里的地址与 Key）',
      '设计页面 / 生成页面：可直接写入设计文件',
      '评审页面：强制只读，输出结构化评审报告',
      '设计稿转 Vue2 / Vue3 / React 代码，可配合 Playwright 截图对比',
      '连接测试：检查 MCP 工具列表并用只读 execute_code 探测设计文件会话',
    ],
    configGuide: '在左侧「插件」面板点击 Penpot 设计卡片的「配置」，填写 Penpot 地址或粘贴完整 MCP 链接，再填写/确认 MCP Key，点击「保存并启用」。若 Penpot 是自签 HTTPS，请先在「设置 → HTTPS 受信站点」添加站点；连接后请在 Penpot 打开设计文件并点击 MCP → Connect，可点「测试」验证设计文件会话。',
    readme: '## Penpot 设计默认插件\n\n原「设置 → 设计（Penpot MCP）」已迁移为 S-BOT 默认插件：\n- 插件配置面板保留 Penpot 地址与 MCP Key（Key 加密保存、不回显）；\n- 支持直接粘贴 Penpot 复制的完整 MCP 链接自动拆分地址和 Key；\n- 升级时会自动迁移旧版设置里的 Penpot 地址、Key 和启用状态；\n- 旧版本（无插件系统）仍读取同步保存的旧版 Penpot 设置，保持向后兼容；\n- 智能体使用 Penpot MCP 时的评审只读、转代码规则保持不变。',
    homepage: 'https://penpot.app/',
    config: {
      fields: [
        {
          key: 'penpotUrl',
          label: 'Penpot 地址或完整 MCP 链接',
          type: 'text',
          required: true,
          default: DEFAULT_PENPOT_URL,
          placeholder: 'http://10.200.26.183:9001/ 或粘贴 https://.../mcp/stream?userToken=...',
          help: '可填 Penpot 站点地址，也可直接粘贴 Penpot「账号 → 集成 → MCP Server」复制的完整 MCP 链接（会自动拆分地址和 Key）；HTTPS 自签站点请先在设置 → HTTPS 受信站点 中添加。',
        },
        {
          key: 'penpotMcpKey',
          label: 'MCP Key',
          type: 'password',
          secret: true,
          required: true,
          placeholder: '粘贴 MCP Key 或完整 MCP 链接',
          help: 'Penpot 账号 → 集成 → MCP Server 生成；加密保存在本机，界面不回显。',
        },
      ],
    },
    agents: [],
    skills: [],
    prompts: [],
    mcp: {
      servers: [
        {
          key: 'penpot',
          serverKey: 'penpot',
          type: 'remote',
          url: '{{config.penpotUrl}}/mcp/stream?userToken={{config.penpotMcpKey}}',
        },
      ],
    },
  };
}

/** 生成一个可直接上传试用的示例插件包（内置技能、智能体模板、配置面板、提示词） */
export function samplePluginZip(): Buffer {
  const zip = new AdmZip();
  const manifest = {
    id: 'demo-review',
    name: '示例评审插件',
    version: '1.0.0',
    description: '演示插件模式：动态配置面板、智能体模板、技能和提示词注入',
    author: 'S-BOT',
    icon: '🧩',
    minSbotVersion: '0.2.80',
    tags: ['评审', '示例', '插件市场'],
    features: ['动态配置面板', '自带评审智能体', '评审检查清单技能', '提示词占位符注入'],
    configGuide: '加载后填写「项目名称」，可选填写访问 Token（加密保存），点击「保存并启用」。',
    readme: '这是一个用于测试插件模式与插件市场的示例插件。\n支持动态配置面板、智能体模板、技能、提示词注入，以及共享到技术组件中心插件库。',
    homepage: '',
    config: {
      fields: [
        { key: 'projectName', label: '项目名称', type: 'text', required: true, default: '示例项目', placeholder: '例如 订单中心' },
        { key: 'apiBase', label: '服务地址（可选）', type: 'url', placeholder: 'https://example.local' },
        { key: 'apiToken', label: '访问 Token（可选）', type: 'password', secret: true, help: '密钥字段会加密存储，界面不回显；留空表示不修改' },
        { key: 'strict', label: '严格评审模式', type: 'switch', default: true },
        { key: 'level', label: '评审级别', type: 'select', default: 'standard', options: [
          { label: '基础', value: 'basic' },
          { label: '标准', value: 'standard' },
          { label: '严格', value: 'strict' },
        ] },
      ],
    },
    agents: [
      {
        id: 'reviewer',
        name: '示例评审员',
        role: '设计与代码评审',
        description: '示例插件自带的评审智能体',
        systemPrompt: '你是{{config.projectName}}项目的评审专家，评审级别为 {{config.level}}。\n优先指出阻塞问题和可执行的修改建议，输出结构化结论。',
        skills: ['review-checklist'],
        tags: ['评审', '插件示例'],
        tools: { read: true, web: false, shell: false },
        color: '#5B8CFF',
      },
    ],
    skills: ['skills/review-checklist/SKILL.md'],
    prompts: ['prompts/guide.md'],
    mcp: { servers: [] },
  };
  zip.addFile('plugin.json', Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'));
  zip.addFile('skills/review-checklist/SKILL.md', Buffer.from([
    '---',
    'name: "评审检查清单"',
    'description: "按检查清单评审页面/代码，覆盖结构、可维护性、异常与测试"',
    '---',
    '',
    '## 评审检查清单',
    '',
    '1. 先确认目标、约束和验收标准。',
    '2. 检查结构与命名是否清晰、是否存在重复逻辑。',
    '3. 检查边界条件、错误处理和回滚方案。',
    '4. 给出问题级别（阻塞/建议）和具体修改建议。',
    '',
  ].join('\n'), 'utf8'));
  zip.addFile('prompts/guide.md', Buffer.from([
    '当前插件：{{pluginName}} v{{pluginVersion}}，服务地址：{{config.apiBase}}，严格模式：{{config.strict}}。',
    '输出评审结论时，先给结论，再列问题与建议。',
    '',
  ].join('\n'), 'utf8'));
  return zip.toBuffer();
}

/** 供 pluginManager 写注册表时统一加密密钥字段 */
export function encryptPluginSecret(value: string): string {
  return encryptSecret(value);
}

/** 确保插件目录存在（安装时使用） */
export function ensurePluginRoot(): string {
  mkdirSync(PLUGIN_ROOT, { recursive: true });
  return PLUGIN_ROOT;
}
