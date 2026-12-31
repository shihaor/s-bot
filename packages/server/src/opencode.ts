import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { release } from 'node:os';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import AdmZip from 'adm-zip';
import { dirname, join, resolve } from 'node:path';
import { OpenCode } from '@opencode/client';
import type { Agent, ModelInfo, PermissionMode } from '@sbot/shared';
import { normalizeAgentTools, normalizeModelParams } from './agentSchema.js';
import { conversationWorkspaceDir, getAgentSession, getDefaultModel, getSettings, listAgents, listModels, saveAgentSession, saveSettings } from './repo.js';
import { officePluginDir } from './office.js';
import { ensureMcpShim, kitChromium } from './browserKit.js';
import { kbMcpConfig } from './kbMcp.js';
import { mattermostMcpConfig } from './mattermostMcp.js';
import { jmeterMcpConfig } from './jmeterMcp.js';
import { scheduleMcpConfig } from './scheduleMcp.js';
import { penpotTlsSidecarEnv } from './penpot.js';
import { pluginMcpServers } from './plugins.js';
import { LOOP_LIMITS, TextLoopGuard, ToolLoopGuard } from './loopGuard.js';
import { ensureGitBaseline } from './workspace.js';
import { withModelSlot } from './modelScheduler.js';

const isWin = process.platform === 'win32';
const exeName = isWin ? 'opencode.exe' : 'opencode';

/** 数据目录：和 sbot.db 放在一起 */
const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const sidecarDir = join(dataDir, 'sidecar');
const runtimeDir = join(dataDir, 'opencode');
const workspaceRoot = join(runtimeDir, 'workspaces');
const configHome = join(runtimeDir, 'config');
const opencodeDb = join(runtimeDir, 'opencode.db');
const pidFile = join(runtimeDir, 'sidecar.json');

/** 某个会话的工作区目录：绑定了外部代码仓库就用它，否则用数据目录里的默认工作区 */
export function workspaceDirFor(conversationId: string): string {
  return conversationWorkspaceDir(conversationId) || join(workspaceRoot, conversationId);
}

/** 某个智能体在会话里的工作目录：绑定外部仓库后所有智能体共用该目录 */
export function agentWorkspaceDir(conversationId: string, agentId: string): string {
  return conversationWorkspaceDir(conversationId) || join(workspaceRoot, conversationId, agentId);
}

export interface OpencodeStatus {
  available: boolean;
  running: boolean;
  bin?: string;
  version?: string;
  url?: string;
  error?: string;
  /** 扫到了引擎但版本太低时的实际版本号 */
  tooLowVersion?: string;
  /** 需要的最低版本 */
  minVersion?: string;
  /** 系统版本过低（缺少 ConPTY），内置引擎无法运行 */
  incompatibleOs?: string;
  /** 最近一次探测执行引擎失败的原因 */
  probeError?: string;
  dataDir?: string;
  sidecarDir?: string;
  configFile?: string;
}

type Client = ReturnType<typeof OpenCode.make>;

let proc: ChildProcess | null = null;
let client: Client | null = null;
let started: OpencodeStatus = { available: false, running: false };
let binCache: { bin: string; version: string } | null | undefined;
let starting: Promise<boolean> | null = null;
/** 只用来让 opencode 加载 skill 的作用域，第一次列技能时创建 */
let inventorySessionId: string | null = null;
/** 每个 opencode 会话最近一次显式切换到的 S-BOT 模型 ID，避免重复切换 */
const sessionModelIds = new Map<string, string>();
/** 每个 opencode 会话最近一次同步给引擎的权限规则指纹，避免每次发言都重复更新 */
const sessionPermissionKeys = new Map<string, string>();

function pathCandidates(): string[] {
  const list: string[] = [];
  const add = (p?: string | null) => { if (p) list.push(p); };
  add(process.env.SBOT_OPENCODE_BIN);
  add(getSettings().opencodeBin);
  // 安装包内置的引擎优先于数据目录里旧版本下载的 sidecar：
  // 旧引擎可能缺插件 API（例如 ctx.permission.assert），会让 Office 工具全部报错
  const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) add(join(resourcesPath, 'sidecar', exeName));
  add(join(sidecarDir, exeName));
  // 开发态：仓库根目录的 node_modules
  add(resolve(process.cwd(), 'node_modules/@opencode/cli/bin', exeName));
  add(resolve(process.cwd(), '../../node_modules/@opencode/cli/bin', exeName));
  add(resolve(process.cwd(), '../node_modules/@opencode/cli/bin', exeName));

  const pathSep = isWin ? ';' : ':';
  for (const dir of (process.env.PATH ?? '').split(pathSep)) {
    if (dir.trim()) add(join(dir.trim(), exeName));
  }

  if (isWin) {
    const local = process.env.LOCALAPPDATA ?? '';
    const programDirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], local && join(local, 'Programs')]
      .filter(Boolean) as string[];

    // opencode 桌面版自带 CLI
    add(join(local, 'Programs', '@opencode', 'desktop', 'resources', 'opencode-cli.exe'));
    add(join(local, 'Programs', '@opencode', 'resources', 'opencode-cli.exe'));
    add(join(local, 'Programs', '@opencodedesktop', 'resources', 'opencode-cli.exe'));
    add(join(local, 'Programs', 'OpenCode', 'resources', 'opencode-cli.exe'));
    add(join(local, 'Programs', 'opencode', 'resources', 'opencode-cli.exe'));
    for (const dir of programDirs) {
      add(join(dir, 'OpenCode', 'resources', 'opencode-cli.exe'));
      add(join(dir, '@opencode', 'desktop', 'resources', 'opencode-cli.exe'));
      add(join(dir, '@opencodedesktop', 'resources', 'opencode-cli.exe'));
    }
    // 扫描 %LOCALAPPDATA%\Programs\*（桌面版装在哪一层都能找到）
    try {
      for (const entry of readdirSync(join(local, 'Programs'), { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const base = join(local, 'Programs', entry.name);
        add(join(base, 'resources', 'opencode-cli.exe'));
        add(join(base, 'desktop', 'resources', 'opencode-cli.exe'));
      }
    } catch { /* ignore */ }

    add(join(process.env.USERPROFILE ?? '', '.opencode', 'bin', 'opencode.exe'));
    add(join(local, 'Programs', 'opencode', 'opencode.exe'));
  } else {
    add('/Applications/OpenCode.app/Contents/Resources/opencode-cli');
    add(join(process.env.HOME ?? '', 'Applications/OpenCode.app/Contents/Resources/opencode-cli'));
    add('/opt/OpenCode/resources/opencode-cli');
    add(join(process.env.HOME ?? '', '.opencode', 'bin', 'opencode'));
    add('/usr/local/bin/opencode');
  }
  return [...new Set(list)];
}

/** 执行引擎最低要求版本：低于这个主版本 API 完全不兼容 */
export const MIN_OPENCODE_VERSION = '2.0.0';

interface ProbeResult {
  version: string;
  tooLow: boolean;
}

/** 读版本号；返回 null 表示文件本身跑不起来/读不到版本 */
function probeVersion(bin: string): ProbeResult | null {
  try {
    const out = execFileSync(bin, ['--version'], { timeout: 8000, encoding: 'utf8' }).trim();
    lastProbeError = null;
    lastIncompatibleOs = null;
    const m = out.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!m) return null;
    return { version: m[0], tooLow: Number(m[1]) < 2 };
  } catch (e) {
    const err = e as { message?: string; stderr?: Buffer | string; stdout?: Buffer | string; status?: number };
    const text = [err.message, err.stderr?.toString(), err.stdout?.toString()].filter(Boolean).join('\n');
    lastProbeError = text.slice(0, 400) || '执行引擎启动失败';
    // ClosePseudoConsole 是 ConPTY 的入口点：Windows 10 1809 / Server 2019 之前没有。
    // 老系统上进程会直接以 0xC0000139（找不到入口点）/ 0xC0000135（找不到 DLL）退出，
    // 系统版本也能直接判断，两个条件任一命中都算系统版本过低。
    const entryPointMissing = err.status === -1073741511 || err.status === 3221225785 || err.status === -1073741515;
    if (entryPointMissing || /ClosePseudoConsole|ConPTY|CreatePseudoConsole|entry point|入口点|0xc0000139/i.test(text) || osTooOldForConpty()) {
      lastIncompatibleOs = 'conpty';
    }
    return null;
  }
}

/** Windows 10 1809（build 17763）之前没有 ConPTY */
function osTooOldForConpty(): boolean {
  if (process.platform !== 'win32') return false;
  const m = release().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return false;
  const major = Number(m[1]);
  const build = Number(m[3]);
  return major < 10 || (major === 10 && build < 17763);
}

function probe(bin: string): { version: string } | null {
  const r = probeVersion(bin);
  if (!r || r.tooLow) return null;
  return { version: r.version };
}

/** 最近一次扫描里发现的「版本太低」的引擎，用于给用户明确提示 */
let lastTooLowVersion: string | null = null;
/** 最近一次探测失败的原因（例如系统缺 ClosePseudoConsole/ConPTY），用于给用户明确提示 */
let lastProbeError: string | null = null;
/** 系统版本过低、缺少 ConPTY 时记录，设置页单独提示 */
let lastIncompatibleOs: string | null = null;


/** 上次进程如果崩了，按 pid 文件把残留的 sidecar 收掉 */
function killStaleSidecar() {
  try {
    const info = JSON.parse(readFileSync(pidFile, 'utf8')) as { pid?: number };
    if (info.pid) {
      try { process.kill(info.pid); } catch { /* 已经没了 */ }
    }
  } catch { /* 没有 pid 文件 */ }
  try { rmSync(pidFile, { force: true }); } catch { /* ignore */ }
}

function rememberSidecar(pid: number | undefined, port: number) {
  if (!pid) return;
  mkdirSync(runtimeDir, { recursive: true });
  writeFileSync(pidFile, JSON.stringify({ pid, port, startedAt: Date.now() }), 'utf8');
}

function forgetSidecar() {
  try { rmSync(pidFile, { force: true }); } catch { /* ignore */ }
}

/** 找一个可用的 opencode v2 可执行文件 */
export function detectBinary(force = false): { bin: string; version: string } | null {
  if (!force && binCache !== undefined) return binCache;
  let tooLow: string | null = null;
  for (const candidate of pathCandidates()) {
    if (!existsSync(candidate)) continue;
    const r = probeVersion(candidate);
    if (!r) continue;
    if (r.tooLow) {
      tooLow = tooLow ?? r.version;
      continue;
    }
    lastTooLowVersion = null;
    binCache = { bin: candidate, version: r.version };
    return binCache;
  }
  lastTooLowVersion = tooLow;
  binCache = null;
  return null;
}

export interface OpencodePaths {
  dataDir: string;
  sidecarDir: string;
  runtimeDir: string;
  configFile: string;
}

export function getOpencodePaths(): OpencodePaths {
  return { dataDir, sidecarDir, runtimeDir, configFile: configFilePath() };
}

function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

function isDirectory(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

const BIN_NAMES = isWin ? ['opencode.exe', 'opencode-cli.exe'] : ['opencode', 'opencode-cli'];

/** 在一个安装目录里按 opencode 常见的目录结构找可执行文件 */
function binariesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of BIN_NAMES) out.push(join(dir, name));
  for (const sub of ['bin', 'resources', 'desktop/resources', 'OpenCode/resources', 'resources/app.asar.unpacked']) {
    for (const name of BIN_NAMES) out.push(join(dir, sub, name));
  }
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const base = join(dir, entry.name);
      for (const name of BIN_NAMES) out.push(join(base, name));
      for (const sub of ['bin', 'resources', 'desktop/resources']) {
        for (const name of BIN_NAMES) out.push(join(base, sub, name));
      }
    }
  } catch {
    /* 目录不可读就算了 */
  }
  return out;
}

export interface BinaryCandidate {
  bin: string;
  version: string;
  /** 版本低于最低要求（界面要提示「版本太低，请升级」） */
  tooLow?: boolean;
}

/**
 * 扫描可用的 opencode：默认扫常见位置；传了目录/文件就优先检查它。
 * 用于设置页「自动检测」和「使用这个安装目录」。
 */
export function scanBinaryCandidates(extra?: string, limit = 8): BinaryCandidate[] {
  const input = (extra ?? '').trim().replace(/^"|"$/g, '');
  const extraPaths = input ? (isDirectory(input) ? binariesUnder(input) : [input]) : [];
  const seen = new Set<string>();
  const result: BinaryCandidate[] = [];

  for (const candidate of [...extraPaths, ...pathCandidates()]) {
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (!isFile(candidate)) continue;
    const r = probeVersion(candidate);
    if (!r) continue;
    result.push({ bin: candidate, version: r.version, tooLow: r.tooLow });
    if (result.length >= limit) break;
  }
  return result;
}

/** 设置页手动指定安装目录 / 可执行文件；成功后立即生效 */
export function applyBinaryPath(input: string): { ok: boolean; bin?: string; error?: string; status: OpencodeStatus } {
  const value = input.trim().replace(/^"|"$/g, '');
  if (!value) {
    saveSettings({ opencodeBin: '' });
    resetBinaryCache();
    return { ok: true, status: getStatus() };
  }

  let bin = value;
  if (isDirectory(value)) {
    let foundBin: string | null = null;
    let tooLowFound: string | null = null;
    for (const candidate of binariesUnder(value)) {
      if (!isFile(candidate)) continue;
      const r = probeVersion(candidate);
      if (!r) continue;
      if (r.tooLow) { tooLowFound = tooLowFound ?? r.version; continue; }
      foundBin = candidate;
      break;
    }
    if (!foundBin) {
      if (tooLowFound) {
        return {
          ok: false,
          error: `这个目录里的执行引擎是 ${tooLowFound}，版本太低（需要 ${MIN_OPENCODE_VERSION} 及以上），请升级后再试`,
          status: getStatus(),
        };
      }
      return { ok: false, error: '这个目录里没找到执行引擎程序', status: getStatus() };
    }
    bin = foundBin;
  } else if (!isFile(value)) {
    return { ok: false, error: '路径不存在，或者不是一个文件/目录', status: getStatus() };
  } else {
    const r = probeVersion(value);
    if (!r) {
      return { ok: false, error: '这个文件跑不起来 opencode --version，可能不是 v2 的 CLI', status: getStatus() };
    }
    if (r.tooLow) {
      return {
        ok: false,
        error: `检测到执行引擎 ${r.version}，版本太低（需要 ${MIN_OPENCODE_VERSION} 及以上），请升级后再试`,
        status: getStatus(),
      };
    }
  }

  saveSettings({ opencodeBin: bin });
  resetBinaryCache();
  // 换程序后让旧的 sidecar 退出，下次调用时用新版本重启
  if (proc) shutdown();
  const status = getStatus();
  return { ok: true, bin, status };
}

/** 打开数据目录（Windows 资源管理器 / Finder / xdg-open） */
export function openDataDir(): { ok: boolean; path: string; error?: string } {
  try {
    mkdirSync(dataDir, { recursive: true });
    const cmd = isWin ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    spawn(cmd, [dataDir], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, path: dataDir };
  } catch (e) {
    return { ok: false, path: dataDir, error: String((e as Error).message ?? e) };
  }
}

function freePort(): Promise<number> {  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      s.close(() => res(port));
    });
  });
}

let lastConfig = '';

/** 仓库/项目根目录：优先找 .git / workspace 根，避免落到 packages/server */
function projectRoot(): string {
  let cur = process.cwd();
  let firstPkg: string | null = null;
  for (let i = 0; i < 10; i++) {
    if (existsSync(join(cur, '.git'))) return cur;
    const pkgFile = join(cur, 'package.json');
    if (existsSync(pkgFile)) {
      if (!firstPkg) firstPkg = cur;
      try {
        const pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) as { workspaces?: unknown };
        if (pkg.workspaces) return cur;
      } catch { /* 继续往上找 */ }
    }
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return firstPkg ?? process.cwd();
}

/** 本机 opencode 会去找的技能目录（sidecar 用独立 XDG，得显式挂进来） */
function localSkillDirs(): string[] {
  const root = projectRoot();
  const dirs = [
    join(homedir(), '.config', 'opencode', 'skills'),
    join(homedir(), '.claude', 'skills'),
    join(homedir(), '.agents', 'skills'),
    join(root, '.opencode', 'skills'),
    join(root, '.claude', 'skills'),
    join(root, '.agents', 'skills'),
  ];
  return [...new Set(dirs)].filter((d) => existsSync(d));
}

/** 不启动引擎，直接读本地技能目录（上报技术组件中心用） */
export function readLocalSkills(): Array<{ id: string; name: string; description: string; content: string }> {
  const out: Array<{ id: string; name: string; description: string; content: string }> = [];
  for (const dir of localSkillDirs()) {
    let entries: Array<{ name: string; isDirectory: () => boolean }> = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = join(dir, entry.name, 'SKILL.md');
      if (!existsSync(file)) continue;
      let content = '';
      try {
        content = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      const nameMatch = content.match(/^name:\s*(.+)$/m);
      const descMatch = content.match(/^description:\s*(.+)$/m);
      out.push({
        id: entry.name,
        name: (nameMatch?.[1] ?? entry.name).trim(),
        description: (descMatch?.[1] ?? '').trim(),
        content,
      });
    }
  }
  return out;
}

function agentModelVariantId(model: ModelInfo, agentId: string): string {
  return `${model.model}__sbot_${agentId}`;
}

/** 把 S-BOT 里的模型全部写进 sidecar 的 opencode 配置：同一个 baseUrl 一个 provider（providerID 按 baseUrl 稳定分配） */
function providerConfigFor(models: ModelInfo[], agents: Agent[] = []) {
  const buckets = new Map<string, { baseUrl: string; apiKey: string; models: Record<string, any> }>();
  for (const m of models) {
    const baseUrl = m.baseUrl.trim();
    if (!baseUrl || baseUrl === 'opencode://') continue;
    const key = baseUrl.replace(/\/+$/, '');
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { baseUrl, apiKey: m.apiKey, models: {} };
      buckets.set(key, bucket);
    }
    if (!bucket.apiKey && m.apiKey) bucket.apiKey = m.apiKey;
    bucket.models[m.model] = { name: m.name };
  }

  // 为配置了模型参数的智能体生成同源模型的专属条目：同一个真实模型，按智能体注入
  // temperature / top_p / max_tokens，既不污染模型原始条目，也不会串到别的智能体。
  for (const m of models) {
    const baseUrl = m.baseUrl.trim();
    if (!baseUrl || baseUrl === 'opencode://') continue;
    const bucket = buckets.get(baseUrl.replace(/\/+$/, ''));
    if (!bucket) continue;
    for (const agent of agents) {
      const params = normalizeModelParams(agent.modelParams);
      if (!Object.keys(params).length) continue;
      if (agent.modelId && agent.modelId !== m.id) continue;
      const body: Record<string, unknown> = {};
      if (params.temperature !== undefined) body.temperature = params.temperature;
      if (params.topP !== undefined) body.top_p = params.topP;
      if (params.maxTokens !== undefined) body.max_tokens = params.maxTokens;
      bucket.models[agentModelVariantId(m, agent.id)] = {
        name: `${m.name} · ${agent.name}`,
        modelID: m.model,
        ...(params.maxTokens !== undefined ? { compatibility: { maxTokensField: 'max_tokens' } } : {}),
        ...(params.temperature !== undefined ? { capabilities: { temperature: true } } : {}),
        body,
      };
    }
  }

  const entries = [...buckets.entries()].sort((a, b) => a[0].localeCompare(b[0]));

  const providers: Record<string, any> = {};
  const providerIdByUrl = new Map<string, string>();
  entries.forEach(([key, bucket], i) => {
    const id = i === 0 ? 'sbot' : `sbot-${i + 1}`;
    providerIdByUrl.set(key, id);
    providers[id] = {
      name: i === 0 ? 'S-BOT' : `S-BOT ${i + 1}`,
      package: '@opencode/ai/providers/openai-compatible',
      settings: { baseURL: bucket.baseUrl, apiKey: bucket.apiKey },
      models: bucket.models,
    };
  });

  return { providers, providerIdByUrl };
}

/** 计算某个 S-BOT 模型在 opencode 配置里的 providerID/modelID（用于按会话显式切换模型） */
export function providerRefForModel(model: ModelInfo | null | undefined): { providerID: string; id: string } | null {
  if (!model) return null;
  if (model.baseUrl === 'opencode://') {
    const raw = String(model.model ?? '').trim();
    const slash = raw.indexOf('/');
    if (slash > 0 && slash < raw.length - 1) {
      return { providerID: raw.slice(0, slash), id: raw.slice(slash + 1) };
    }
    return null;
  }
  const key = model.baseUrl.trim().replace(/\/+$/, '');
  if (!key) return null;
  const { providerIdByUrl } = providerConfigFor(listModels());
  const providerID = providerIdByUrl.get(key);
  return providerID ? { providerID, id: model.model } : null;
}

/** 选择某个智能体本轮应使用的 opencode 模型引用（带模型参数时使用专属模型条目） */
export function providerRefForAgent(agent: Pick<Agent, 'id' | 'modelId' | 'modelParams'>, model: ModelInfo | null | undefined): { providerID: string; id: string } | null {
  if (!model) return null;
  const params = normalizeModelParams(agent?.modelParams);
  if (!Object.keys(params).length || model.baseUrl === 'opencode://' || (agent.modelId && agent.modelId !== model.id)) {
    return providerRefForModel(model);
  }
  const key = model.baseUrl.trim().replace(/\/+$/, '');
  const { providerIdByUrl } = providerConfigFor(listModels());
  const providerID = providerIdByUrl.get(key);
  return providerID ? { providerID, id: agentModelVariantId(model, agent.id) } : null;
}

export function configFilePath(): string {
  return join(configHome, 'opencode', 'opencode.json');
}

/** 把用户填的命令拆成 argv，支持用双引号包住带空格的路径 */
function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|\S+/g) ?? []).map((s) => s.replace(/^"|"$/g, ''));
}

/** 离线包默认目录 */
export const DEFAULT_BROWSER_MCP_DIR = 'C:\\Users\\Public\\offline-kit';

export function browserMcpDir(): string {
  const configured = (getSettings().browserMcpDir ?? '').trim();
  if (configured) return configured;
  // 用户点过「加载浏览器插件」后一般会把目录记到设置里；这里再兜底一次内置解压目录
  const builtin = join(dataDir, 'offline-kit');
  if (existsSync(join(builtin, 'import.ps1'))) return builtin;
  return DEFAULT_BROWSER_MCP_DIR;
}

/** 离线包里的启动脚本（存在才用） */
export function browserMcpLauncher(): { dir: string; script: string } | null {
  const dir = browserMcpDir();
  const script = join(dir, 'import.ps1');
  return existsSync(script) ? { dir, script } : null;
}

/**
 * 浏览器操作走 Playwright MCP：
 * 1) 优先用离线包里的 node + MCP CLI + 自带 browsers；
 * 2) 设置里手填了命令就用它；
 * 3) 否则退回 npx（Edge 已装就不额外下载浏览器）。
 * Windows 下 npx 是 .cmd，必须经 cmd /c 才能被 spawn 执行。
 */
function browserMcpConfig(): Record<string, unknown> | null {
  const settings = getSettings();
  if (!settings.browserEnabled) return null;

  const explicit = (settings.browserMcpCommand ?? '').trim();
  if (explicit) {
    const parts = splitCommand(explicit);
    if (!parts.length) return null;
    const isWindows = process.platform === 'win32';
    const needsCmd = isWindows && !/\.(exe|cmd|bat)$/i.test(parts[0]!);
    return { type: 'local', command: needsCmd ? ['cmd', '/c', ...parts] : parts, enabled: true };
  }

  const kit = browserMcpLauncher();
  const browserPath = (settings.browserPath ?? '').trim();
  if (kit) {
    const node = join(kit.dir, 'node', 'node.exe');
    const cli = join(kit.dir, 'mcp', 'node_modules', '@playwright', 'mcp', 'cli.js');
    const browsers = join(kit.dir, 'browsers');
    if (existsSync(node) && existsSync(cli)) {
      // 内置引擎（opencode 2.1.4）要求 MCP 工具 inputSchema 带 type: object，
      // 而 @playwright/mcp 0.0.30 的无参工具缺这个字段，会整组工具加载失败。
      // 有垫片就走垫片，透明补齐 schema。
      const shim = ensureMcpShim(kit.dir);
      const launch = shim ? [node, shim, node, cli] : [node, cli];
      // 离线环境通常没装 Chrome：默认用离线包自带的 Chromium，找不到再退回系统 Edge
      const exe = browserPath || kitChromium(kit.dir);
      return {
        type: 'local',
        // 默认显示浏览器窗口，方便围观操作；需要无头时在自定义命令里加 --headless
        command: [
          ...launch,
          '--isolated',
          ...(exe ? ['--executable-path', exe] : ['--browser', 'msedge']),
        ],
        environment: { PLAYWRIGHT_BROWSERS_PATH: browsers },
        timeout: { startup: 60000 },
        enabled: true,
      };
    }
  }

  const parts = [
    'npx', '-y', '@playwright/mcp@latest', '--isolated',
    ...(browserPath ? ['--executable-path', browserPath] : ['--browser', 'msedge']),
  ];
  return {
    type: 'local',
    command: process.platform === 'win32' ? ['cmd', '/c', ...parts] : parts,
    enabled: true,
  };
}

/** 配置变更后重启 sidecar，让 MCP / 模型立即生效 */
export function restartSidecar(): void {
  if (proc) {
    try { proc.kill(); } catch { /* ignore */ }
  }
  proc = null;
  client = null;
  starting = null;
  forgetSidecar();
  inventorySessionId = null;
  sessionModelIds.clear();
  sessionPermissionKeys.clear();
}

function writeConfig(preferred?: ModelInfo | null) {
  const file = configFilePath();
  mkdirSync(dirname(file), { recursive: true });

  // 保留已有配置：只列技能时不能把正在用的模型抹掉
  let config: Record<string, any> = {};
  if (existsSync(file)) {
    try { config = JSON.parse(readFileSync(file, 'utf8')); } catch { config = {}; }
  }

  config.$schema = 'https://opencode.ai/config.json';

  const allModels = listModels();
  const def = preferred
    ?? allModels.find((m) => m.isDefault)
    ?? getDefaultModel()
    ?? allModels[0]
    ?? null;
  const { providers, providerIdByUrl } = providerConfigFor(allModels, listAgents());

  if (def?.baseUrl === 'opencode://') {
    // 用 opencode 内置模型（如免费 zen）：直接引用 providerID/modelID，opencode 自己管鉴权
    config.model = def.model;
    if (!Object.keys(providers).length) delete config.providers;
    else config.providers = providers;
  } else if (Object.keys(providers).length) {
    config.providers = providers;
    if (def) {
      const key = def.baseUrl.trim().replace(/\/+$/, '');
      const pid = providerIdByUrl.get(key);
      if (pid) config.model = `${pid}/${def.model}`;
    }
  } else {
    delete config.providers;
    delete config.model;
  }

  // 注意：v2 的全局审批键是 `permission`（对象），旧的 `permissions`（数组）实测被忽略，
  // 写了也不会弹审批。这里不再写假配置，保持默认放行；危险操作的确认交给智能体人设
  // （"先说目的和风险，等确认再执行"）和界面上的确认卡片。
  delete (config as any).permissions;
  delete (config as any).permission;
  // 清掉旧版本误加的自定义 agent（人设改走工作区 AGENTS.md，避免 system 把编码能力整段替换掉）
  delete config.agents;

  const skills = localSkillDirs();
  if (skills.length) config.skills = skills;
  else delete config.skills;

  // 浏览器 MCP：开启后执行引擎会多出 navigate/click/screenshot 等工具
  // 知识库 MCP：kb_search，让智能体可以自己多轮检索 RAGFlow 里的方案文档
  {
    const current = (config.mcp && typeof config.mcp === 'object') ? config.mcp as Record<string, any> : {};
    const servers = { ...(current.servers ?? {}) as Record<string, unknown> };
    const browser = browserMcpConfig();
    if (browser) servers.playwright = browser;
    else delete servers.playwright;
    const kb = kbMcpConfig();
    if (kb) servers['sbot-kb'] = kb;
    else delete servers['sbot-kb'];
    const mm = mattermostMcpConfig();
    if (mm) servers['sbot-mattermost'] = mm;
    else delete servers['sbot-mattermost'];
    const jmeter = jmeterMcpConfig();
    if (jmeter) servers['sbot-jmeter'] = jmeter;
    else delete servers['sbot-jmeter'];
    const schedule = scheduleMcpConfig();
    if (schedule) servers['sbot-schedule'] = schedule;
    else delete servers['sbot-schedule'];
    // Penpot 已迁移为默认插件：通过插件声明的 MCP 服务（serverKey=penpot）注入，保持原有 penpot_ 工具前缀
    for (const key of Object.keys(servers)) {
      if (key.startsWith('sbot-plugin-')) delete servers[key];
    }
    const pluginServers = pluginMcpServers();
    // 先清理由插件管理的保留 key（默认 penpot 插件停用时需要移除 penpot server）
    if (!('penpot' in pluginServers)) delete servers.penpot;
    Object.assign(servers, pluginServers);
    if (Object.keys(servers).length) {
      config.mcp = { ...current, servers };
      delete (config.mcp as Record<string, unknown>).browser;
    } else {
      delete config.mcp;
    }
  }

  // Office 工具：开关打开时把插件目录注册给引擎。
  // 引擎 2.1.x 只认 `plugin`（单数），且本地目录必须写成 `file:` 包规格才会被加载；
  // 直接写目录路径会被静默忽略，写包名会去 npm 拉旧版本。
  const officePlugin = officePluginDir();
  const spec = `file:${officePlugin.replace(/\\/g, '/')}`;
  const normalize = (p: string) => String(p).replace(/\\/g, '/').replace(/^file:/i, '').replace(/\/+$/, '').toLowerCase();
  const sameEntry = (p: string) => normalize(p) === normalize(officePlugin);
  const merge = (current: unknown, value: string): string[] => {
    const list = Array.isArray(current) ? (current as string[]).filter((p) => !sameEntry(p)) : [];
    if (getSettings().officeEnabled) list.push(value);
    return list;
  };
  const plugin = merge(config.plugin, spec);
  if (plugin.length) config.plugin = plugin;
  else delete config.plugin;

  const json = JSON.stringify(config, null, 2);
  if (json === lastConfig) return;
  lastConfig = json;
  writeFileSync(file, json, 'utf8');
  // 配置一变，opencode 会重建 location，旧的作用域会话不再能列出技能
  inventorySessionId = null;
}

/** 模型增删改后调用：强制重写 sidecar 配置，让 opencode 立刻看到全部模型 */
export function syncModelConfig(): { count: number; path: string } {
  lastConfig = '';
  writeConfig();
  const count = listModels().filter((m) => m.baseUrl.trim()).length;
  return { count, path: configFilePath() };
}

/** 读引擎的用量统计（token/成本），失败返回 null */
export async function engineStats(from: number, to = Date.now()): Promise<{
  models: Array<{ id: string; providerID: string; tokensIn: number; tokensOut: number; cost: number; steps: number }>;
  tokensIn: number;
  tokensOut: number;
  cost: number;
} | null> {
  if (!client) return null;
  try {
    const s = await client.session.stats({ from, to });
    return {
      models: (s.models ?? []).map((m) => ({
        id: String(m.model?.id ?? ''),
        providerID: String(m.model?.providerID ?? ''),
        tokensIn: Number(m.tokens?.input ?? 0),
        tokensOut: Number(m.tokens?.output ?? 0),
        cost: Number(m.cost ?? 0),
        steps: Number(m.steps ?? 0),
      })),
      tokensIn: Number(s.tokens?.input ?? 0),
      tokensOut: Number(s.tokens?.output ?? 0),
      cost: Number(s.cost ?? 0),
    };
  } catch {
    return null;
  }
}

export function resetBinaryCache(): void {
  binCache = undefined;
}

/** 设置变更后立即重写引擎配置（不用等下次启动） */
export function refreshConfig(): void {
  lastConfig = '';
  writeConfig();
}

/** 排错用：读取执行引擎当前加载的插件列表 */
export async function listEnginePlugins(): Promise<unknown> {
  if (!client) return { error: '执行引擎还没启动' };
  try {
    return await client.plugin.list({});
  } catch (e) {
    return { error: String((e as Error).message ?? e) };
  }
}

async function waitHealthy(baseUrl: string, authorization: string, timeout = 30000): Promise<boolean> {  const at = Date.now();
  while (Date.now() - at < timeout) {
    try {
      const res = await fetch(`${baseUrl}/api/info`, { headers: { authorization } });
      if (res.ok) return true;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}

export function getStatus(): OpencodeStatus {
  const bin = detectBinary();
  const tooLow = bin ? null : lastTooLowVersion;
  return {
    ...started,
    available: !!bin,
    bin: bin?.bin,
    version: bin?.version,
    running: !!proc && !!client,
    tooLowVersion: tooLow ?? undefined,
    minVersion: MIN_OPENCODE_VERSION,
    incompatibleOs: bin ? undefined : (lastIncompatibleOs ?? undefined),
    probeError: bin ? undefined : (lastProbeError ?? undefined),
    error: bin
      ? started.error
      : tooLow
        ? `检测到执行引擎 ${tooLow}，版本太低（需要 ${MIN_OPENCODE_VERSION} 及以上），请升级后重试`
        : lastIncompatibleOs
          ? '当前 Windows 版本过低：内置执行引擎依赖 ConPTY（ClosePseudoConsole），需要 Windows 10 1809 / Windows Server 2019 及以上'
          : started.error,
    ...getOpencodePaths(),
  };
}

export interface ImportableModel {
  provider: string;
  providerName: string;
  model: string;
  name: string;
  baseUrl: string;
  isDefault?: boolean;
}

function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  let escape = false;
  let line = false;
  let block = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (line) {
      if (c === '\n') { line = false; out += c; }
      continue;
    }
    if (block) {
      if (c === '*' && n === '/') { block = false; i++; }
      continue;
    }
    if (inString) {
      out += c;
      if (escape) escape = false;
      else if (c === '\\') escape = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { inString = true; out += c; continue; }
    if (c === '/' && n === '/') { line = true; i++; continue; }
    if (c === '/' && n === '*') { block = true; i++; continue; }
    out += c;
  }
  return out;
}

/** 读本机 opencode 的配置，把它配好的自定义模型反推给 S-BOT */
export function importableModels(): ImportableModel[] {
  const dirs = [
    process.env.XDG_CONFIG_HOME ? join(process.env.XDG_CONFIG_HOME, 'opencode') : null,
    join(homedir(), '.config', 'opencode'),
    join(process.env.APPDATA ?? '', 'opencode'),
  ].filter(Boolean) as string[];

  for (const dir of dirs) {
    for (const fileName of ['opencode.jsonc', 'opencode.json']) {
      const file = join(dir, fileName);
      if (!existsSync(file)) continue;
      try {
        const cfg = JSON.parse(stripJsonc(readFileSync(file, 'utf8')));
        const providers = cfg?.providers && typeof cfg.providers === 'object' ? cfg.providers : {};
        const list: ImportableModel[] = [];
        for (const [pid, pv] of Object.entries<any>(providers)) {
          const baseUrl = String(pv?.settings?.baseURL ?? pv?.options?.baseURL ?? pv?.baseURL ?? '').trim();
          const models = pv?.models && typeof pv.models === 'object' ? pv.models : {};
          for (const [key, mv] of Object.entries<any>(models)) {
            const mid = String(mv?.modelID ?? key);
            list.push({
              provider: pid,
              providerName: String(pv?.name ?? pid),
              model: mid,
              name: String(mv?.name ?? mid),
              baseUrl,
            });
          }
        }
        const def = String(cfg?.model ?? '');
        if (def) {
          for (const m of list) {
            if (`${m.provider}/${m.model}` === def || `${m.provider}/${m.name}` === def) m.isDefault = true;
          }
        }
        if (list.length) return list;
      } catch {
        /* 配置文件格式不对就试下一个 */
      }
    }
  }
  return [];
}

export interface OpencodeModel {
  providerID: string;
  modelID: string;
  name: string;
  /** cost 全为 0 即视为免费（如 opencode zen） */
  free: boolean;
  limit: number;
  status: string;
}

/** 读 opencode 内置模型目录（含免费模型），用于在「模型服务」里展示和导入 */
export async function listOpencodeModels(): Promise<OpencodeModel[]> {
  if (!client) await ensureStarted();
  if (!client) throw new Error('执行引擎还没启动');
  const res = await client.model.list({ location: { directory: workspaceRoot } });
  const data = (res as unknown as { data?: any[] }).data ?? [];
  return data.map((m) => ({
    providerID: String(m.providerID ?? ''),
    modelID: String(m.modelID ?? ''),
    name: String(m.name ?? m.modelID ?? ''),
    // 免费：有明确的 cost 且 input/output 都为 0（opencode zen 系列）；没有 cost 信息的不算
    free: Array.isArray(m.cost) && m.cost.length > 0 && m.cost.every((c: any) => (c?.input ?? 0) === 0 && (c?.output ?? 0) === 0),
    limit: Number(m.limit?.context ?? 0),
    status: String(m.status ?? 'active'),
  }));
}

/** 从离线 zip 安装 sidecar（内网 Artifactory） */export async function installFromZip(url: string): Promise<{ ok: boolean; version?: string; error?: string }> {
  const target = join(sidecarDir, exeName);
  try {
    if (!/^https?:\/\//i.test(url)) throw new Error('地址要以 http:// 或 https:// 开头');
    const res = await fetch(url, { signal: AbortSignal.timeout(180000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) throw new Error('下载到的文件是空的');

    const zip = new AdmZip(buf);
    const files = zip.getEntries().filter((e) => !e.isDirectory);
    const entry =
      files.find((e) => new RegExp(`(^|/)${isWin ? 'opencode\\.exe' : 'opencode'}$`, 'i').test(e.entryName)) ??
      files.find((e) => /(^|\/)opencode(\.exe)?$/i.test(e.entryName));
    if (!entry) throw new Error('压缩包里没有找到 opencode 可执行文件');

    mkdirSync(sidecarDir, { recursive: true });
    writeFileSync(target, entry.getData());
    if (!isWin) chmodSync(target, 0o755);

    binCache = undefined;
    const bin = detectBinary(true);
    if (!bin) throw new Error('安装后仍然无法运行');

    // 之前没起来的话，下一次发言会自动用新装好的这个
    return { ok: true, version: bin.version };
  } catch (e) {
    return {
      ok: false,
      error: `${String((e as Error).message ?? e)}。请联系史皓燃获取离线包，或检查内网地址是否可达。`,
    };
  }
}

/** 确保 sidecar 起来；每次都会刷新配置（运行中热加载） */
export async function ensureStarted(model?: ModelInfo | null): Promise<boolean> {
  writeConfig(model);
  if (proc && client) return true;
  if (starting) return starting;

  starting = (async () => {
    const bin = detectBinary(true);
    if (!bin) {
      started = {
        available: false,
        running: false,
        error: lastTooLowVersion
          ? `检测到执行引擎 ${lastTooLowVersion}，版本太低（需要 ${MIN_OPENCODE_VERSION} 及以上），请升级后重试`
          : '本机没有兼容的执行引擎',
      };
      return false;
    }

    mkdirSync(workspaceRoot, { recursive: true });
    mkdirSync(configHome, { recursive: true });
    mkdirSync(sidecarDir, { recursive: true });

    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;

    killStaleSidecar();
    const child = spawn(bin.bin, ['serve', '--hostname', '127.0.0.1', '--port', String(port), '--print-logs'], {
      cwd: workspaceRoot,
      windowsHide: true,
      env: {
        ...process.env,
        XDG_CONFIG_HOME: configHome,
        OPENCODE_DB: opencodeDb,
        // Windows 上让 opencode 的 shell 工具优先用 PowerShell（否则默认走 Git Bash，
        // 智能体生成的 PowerShell 命令会执行失败，表现为任务卡住）
        ...(isWin ? { SHELL: 'powershell' } : {}),
        // Penpot HTTPS 受信站点配置：自定义 CA 或忽略内网自签证书校验
        ...penpotTlsSidecarEnv(),
      },
    });
    proc = child;
    rememberSidecar(child.pid, port);

    const password = await new Promise<string | null>((res) => {
      let buf = '';
      // 首次冷启动可能较慢（杀毒扫描 / 低配磁盘），给足 45 秒，避免偶发超时后误回退到无工具的普通对话模型
      const timer = setTimeout(() => res(null), 45000);
      const onData = (d: Buffer) => {
        buf += d.toString();
        if (process.env.SBOT_OPENCODE_LOG) process.stdout.write(`[opencode] ${d.toString()}`);
        // 找到 password 后继续打印 stderr，方便排查 shell/权限等执行失败原因
        const m = buf.match(/server password (\S+)/);
        if (m) {
          clearTimeout(timer);
          res(m[1]!);
        }
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', (d: Buffer) => process.stdout.write(`[opencode:err] ${d.toString()}`));
      child.once('exit', () => { clearTimeout(timer); res(null); });
    });

    if (!password) {
      started = { available: true, running: false, bin: bin.bin, version: bin.version, error: 'sidecar 启动失败' };
      try { child.kill(); } catch { /* ignore */ }
      proc = null;
      forgetSidecar();
      return false;
    }

    const authorization = `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
    const healthy = await waitHealthy(baseUrl, authorization);
    if (!healthy) {
      started = { available: true, running: false, bin: bin.bin, version: bin.version, error: 'sidecar 健康检查失败' };
      try { child.kill(); } catch { /* ignore */ }
      proc = null;
      forgetSidecar();
      return false;
    }

    child.on('exit', () => {
      proc = null;
      client = null;
      pumpStarted = false;
      inventorySessionId = null;
      sessionModelIds.clear();
      sessionPermissionKeys.clear();
      forgetSidecar();
    });

    client = OpenCode.make({ baseUrl, headers: { authorization } });
    startPump();
    started = { available: true, running: true, bin: bin.bin, version: bin.version, url: baseUrl };
    console.log(`[s-bot] opencode ${bin.version}  ${baseUrl}`);
    return true;
  })();

  try {
    return await starting;
  } finally {
    starting = null;
  }
}

/* ---------- 事件泵：所有 session 共用一个订阅 ---------- */

class Channel {
  private queue: unknown[] = [];
  private waiters: Array<(v: unknown) => void> = [];

  push(v: unknown) {
    const w = this.waiters.shift();
    if (w) w(v);
    else this.queue.push(v);
  }

  /** 清掉上一轮残留的事件（中止后可能留下 __abort / 旧输出） */
  drain(): void {
    this.queue.length = 0;
  }

  next(timeout = 1200000): Promise<unknown> {
    const q = this.queue.shift();
    if (q !== undefined) return Promise.resolve(q);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error('等待 opencode 事件超时')), timeout);
      this.waiters.push((v) => { clearTimeout(timer); res(v); });
    });
  }
}

const channels = new Map<string, Channel>();
/** 每个会话最近一次被用户中止的时间：下次发问前等引擎收尾，避免立刻空失败 */
const lastAbortAt = new Map<string, number>();
let pumpStarted = false;

function channelOf(sessionId: string): Channel {
  let ch = channels.get(sessionId);
  if (!ch) {
    ch = new Channel();
    channels.set(sessionId, ch);
  }
  return ch;
}

function startPump() {
  if (pumpStarted || !client) return;
  pumpStarted = true;
  (async () => {
    try {
      for await (const event of client!.event.subscribe()) {
        const data = (event as { data?: { sessionID?: string; form?: { sessionID?: string }; permission?: { sessionID?: string } } }).data;
        // 表单/审批事件有时把 sessionID 放在 data.form / data.permission 里，
        // 只认 data.sessionID 会把这类事件丢掉，导致智能体问完话后一直卡着不返回。
        const sid = data?.sessionID ?? data?.form?.sessionID ?? data?.permission?.sessionID;
        if (sid) channelOf(sid).push(event);
        if (process.env.SBOT_DEBUG_EVENTS === '1' && /form|permission/i.test(String((event as { type?: string }).type ?? ''))) {
          console.log('[opencode:event]', (event as { type?: string }).type, JSON.stringify(data).slice(0, 600));
        }
      }
    } catch {
      /* sidecar 没了 */
    } finally {
      pumpStarted = false;
    }
  })();
}

/* ---------- 会话 ---------- */

export interface EnsureSessionResult {
  sessionId: string;
  workspace: string;
  /** 本次是否新建了引擎会话（新建时需要补一段历史摘要，避免换目录后失忆） */
  created?: boolean;
}

export interface AgentPermissionRule {
  action: string;
  resource: string;
  effect: 'allow' | 'ask' | 'deny';
}

/**
 * 把智能体编辑页的「文件读写 / 联网 / 执行命令」开关翻译成执行引擎的会话权限规则。
 * 引擎默认允许全部内置工具；关闭某类开关时追加 deny 规则，规则后写优先，从而真正移除对应工具
 * （read 同时覆盖 read/grep/glob/edit+write；shell 覆盖 shell；web 覆盖 webfetch/websearch）。
 * 子会话（subagent）会继承父会话的 permissions，不会绕过限制。
 */
export function agentPermissionRules(agent: Pick<Agent, 'tools' | 'subagents'> | null | undefined): AgentPermissionRule[] {
  const tools = normalizeAgentTools(agent?.tools);
  const rules: AgentPermissionRule[] = [
    { action: '*', resource: '*', effect: 'allow' },
    { action: 'read', resource: '*.env', effect: 'ask' },
    { action: 'read', resource: '*.env.*', effect: 'ask' },
    { action: 'read', resource: '*.env.example', effect: 'allow' },
    { action: 'question', resource: '*', effect: 'allow' },
  ];
  if (!tools.read) {
    for (const action of ['read', 'grep', 'glob', 'edit']) {
      rules.push({ action, resource: '*', effect: 'deny' });
    }
  }
  if (!tools.web) {
    for (const action of ['webfetch', 'websearch']) {
      rules.push({ action, resource: '*', effect: 'deny' });
    }
  }
  if (!tools.shell) {
    rules.push({ action: 'shell', resource: '*', effect: 'deny' });
  }
  if (agent?.subagents === false) {
    rules.push({ action: 'subagent', resource: '*', effect: 'deny' });
  }
  return rules;
}

async function applyAgentPermissions(sessionId: string, agent: Agent): Promise<void> {
  if (!client) throw new Error('执行引擎还没启动');
  const rules = agentPermissionRules(agent);
  const key = JSON.stringify(rules);
  if (sessionPermissionKeys.get(sessionId) === key) return;
  try {
    await client.session.update({ sessionID: sessionId, permissions: rules });
    sessionPermissionKeys.set(sessionId, key);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    throw new Error(`应用智能体「${agent.name}」的工具权限失败：${msg}`);
  }
}

export async function ensureSession(conversationId: string, agent: Agent, preferred?: ModelInfo | null): Promise<EnsureSessionResult> {
  if (!client) throw new Error('执行引擎还没启动');
  const existing = getAgentSession(conversationId, agent.id);
  const bound = conversationWorkspaceDir(conversationId);
  const workspace = bound || existing?.workspace || agentWorkspaceDir(conversationId, agent.id);
  mkdirSync(workspace, { recursive: true });
  // 会话工作区初始化成 git 仓库并提交 baseline，代码面板据此算「本次改了什么」。
  // 绑定外部目录时基线在后台建（可能较大），绝不能阻塞智能体开会话和回复。
  if (bound) {
    void ensureGitBaseline(bound).catch(() => { /* ignore */ });
  } else {
    await ensureGitBaseline(dirname(workspace));
  }

  // 人设写进工作区 AGENTS.md：opencode 会把它作为「项目指令」追加到系统提示，
  // 而不是像 agent.system 那样把开放的编码能力整段替换掉（那会让人设把工具用废）。
  // 绑定的是用户自己的仓库时不要往里写文件。
  const persona = bound ? '' : agent.systemPrompt?.trim();
  if (persona) {
    try {
      const personaFile = join(workspace, 'AGENTS.md');
      if (!existsSync(personaFile) || readFileSync(personaFile, 'utf8') !== persona) {
        writeFileSync(personaFile, persona, 'utf8');
      }
    } catch { /* ignore */ }
  }

  // 复用引擎会话（引擎自己保存上下文）。绑定目录后只要目录没变，也必须复用，
  // 否则每条消息都会新开会话，上一轮给的方案/结论就丢了。
  const sameDir = !!existing && existsSync(existing.workspace)
    && (!bound || resolve(existing.workspace).toLowerCase() === resolve(bound).toLowerCase());
  let sessionId: string;
  let workspaceOut: string;
  let created = false;
  if (existing && sameDir) {
    sessionId = existing.sessionId;
    workspaceOut = existing.workspace;
  } else {
    const session = await client.session.create({
      location: { directory: workspace },
      title: `${agent.name} · ${conversationId}`,
    });
    saveAgentSession({
      conversationId,
      agentId: agent.id,
      sessionId: session.id,
      workspace,
    });
    sessionId = session.id;
    workspaceOut = workspace;
    created = true;
    sessionModelIds.delete(sessionId);
  }

  // 每次取会话时同步智能体的工具权限；编辑页改开关后，下一次回复立即按新权限执行。
  await applyAgentPermissions(sessionId, agent);

  // 路由对齐：opencode 会话支持显式切换模型（session.switchModel）。
  // 每次拿到路由结果后，把当前会话切到该模型（已切过则跳过），避免「界面显示新模型、实际还在用旧模型」。
  if (preferred) {
    const ref = providerRefForAgent(agent, preferred);
    const modelKey = `${preferred.id}|${JSON.stringify(normalizeModelParams(agent.modelParams))}`;
    if (ref && sessionModelIds.get(sessionId) !== modelKey) {
      try {
        await client.session.switchModel({ sessionID: sessionId, model: ref });
        sessionModelIds.set(sessionId, modelKey);
      } catch (e) {
        const msg = String((e as Error)?.message ?? e);
        if (preferred.baseUrl === 'opencode://') {
          // 内置模型由引擎配置兜底，切换失败不阻断已有路径
          console.warn(`[s-bot] opencode switchModel skipped for ${preferred.name}: ${msg}`);
        } else {
          throw new Error(`执行引擎切换模型失败（${preferred.name}）：${msg}`);
        }
      }
    }
  }
  return { sessionId, workspace: workspaceOut, created };
}

export async function resetSession(conversationId: string, agentId: string): Promise<void> {
  if (!client) return;
  const existing = getAgentSession(conversationId, agentId);
  if (existing) {
    try { await client.session.remove({ sessionID: existing.sessionId }); } catch { /* ignore */ }
    sessionModelIds.delete(existing.sessionId);
    sessionPermissionKeys.delete(existing.sessionId);
  }
  saveAgentSession({
    conversationId,
    agentId,
    sessionId: `pending_${Date.now()}`,
    workspace: existing?.workspace ?? agentWorkspaceDir(conversationId, agentId),
  });
}

/* ---------- 技能 ---------- */

export interface OpencodeSkill {
  id: string;
  name: string;
  description?: string;
  autoinvoke?: boolean;
  path: string;
  content: string;
}

/**
 * 列出 opencode 当前能看到的技能。
 * opencode 只有在某个目录建过 session 后才会加载这个 location 的技能，
 * 所以复用一个「技能清单」session 触发加载，而不是每次建新的。
 */
export async function listSkills(): Promise<OpencodeSkill[]> {
  const oc = client;
  if (!oc) throw new Error('执行引擎还没启动');
  const directory = workspaceRoot;

  const fetchList = async () => {
    const res = await oc.skill.list({ location: { directory } });
    return res.data as OpencodeSkill[];
  };

  const warm = async () => {
    const session = await oc.session.create({
      location: { directory },
      title: 'S-BOT · 技能清单',
    });
    inventorySessionId = session.id;
  };

  // 建完 session 后 location 是异步加载的，第一次通常拿不到，轮询一下
  const waitForSkills = async () => {
    for (let i = 0; i < 12; i++) {
      const data = await fetchList();
      if (data.length) return data;
      await new Promise((r) => setTimeout(r, 250));
    }
    return fetchList();
  };

  if (!inventorySessionId) {
    await warm();
    return waitForSkills();
  }

  const data = await fetchList();
  if (data.length) return data;

  // location 被卸载过（比如配置热更新），重建一次作用域
  await warm();
  return waitForSkills();
}

export interface SkillDraftInput {
  id?: string;
  name: string;
  description: string;
  content: string;
  scope?: 'global' | 'project';
  overwrite?: boolean;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

function stripFrontmatter(text: string): string {
  return text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trimStart();
}

function yamlString(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, ' ').trim());
}

/**
 * 把确认过的草案写成 SKILL.md。
 * 默认写到 ~/.config/opencode/skills/<id>/，也可以写到项目的 .opencode/skills/。
 */
export function createSkill(input: SkillDraftInput): { id: string; path: string; scope: 'global' | 'project'; reloaded: boolean } {
  const name = input.name.trim();
  const description = input.description.trim();
  if (!name) throw new Error('技能名称不能为空');
  if (!description) throw new Error('技能描述不能为空，模型靠它判断什么时候加载');

  const scope: 'global' | 'project' = input.scope === 'project' ? 'project' : 'global';
  const root = scope === 'project'
    ? join(projectRoot(), '.opencode', 'skills')
    : join(homedir(), '.config', 'opencode', 'skills');

  let id = slugify(input.id?.trim() || name);
  if (!id) id = `skill-${Date.now().toString(36)}`;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('技能 ID 只能用小写字母、数字、- 和 _');

  const dir = join(root, id);
  const file = join(dir, 'SKILL.md');
  if (existsSync(file) && !input.overwrite) {
    throw new Error(`技能「${id}」已存在，换个 ID 或确认覆盖`);
  }

  const body = stripFrontmatter(input.content ?? '');
  const content = [
    '---',
    `name: ${yamlString(name)}`,
    `description: ${yamlString(description)}`,
    '---',
    '',
    body || '## 说明\n\n待补充。',
    '',
  ].join('\n');

  mkdirSync(dir, { recursive: true });
  writeFileSync(file, content, 'utf8');

  // 新目录要挂进 sidecar 配置，下一次列技能时重建作用域
  writeConfig();
  inventorySessionId = null;
  return { id, path: file, scope, reloaded: true };
}

/** 技能落盘后强制让下一次列表重新加载，避免 opencode 缓存 */
export function resetSkillInventory(): void {
  inventorySessionId = null;
}

/** 找到某个本机技能的目录（用于结构化定义读写） */
export function skillDirOf(id: string): string | null {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) return null;
  for (const root of localSkillDirs()) {
    const dir = join(root, id);
    if (existsSync(join(dir, 'SKILL.md'))) return dir;
  }
  return null;
}

/**
 * 导入外部 SKILL.md：按原文件写入 ~/.config/opencode/skills/<id>/SKILL.md。
 * 与 createSkill 不同，这里保留原 front matter 和正文格式，方便从服务端下载后原样导回。
 */
export function importSkill(input: { id?: string; content: string; overwrite?: boolean }): { id: string; path: string; reloaded: boolean } {
  let content = String(input.content ?? '').replace(/\r\n/g, '\n').trim();
  if (!content) throw new Error('技能内容为空');

  const fm = content.match(/^---\n([\s\S]*?)\n---/);
  const fmText = fm?.[1] ?? '';
  const nameLine = fmText.match(/^name:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '').trim();
  const descLine = fmText.match(/^description:\s*(.+)$/m)?.[1]?.replace(/^["']|["']$/g, '').trim();

  let id = slugify(String(input.id ?? '').trim() || nameLine || '');
  if (!id) id = `skill-${Date.now().toString(36)}`;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error('技能 ID 只能用小写字母、数字、- 和 _');

  if (!fm) {
    const name = nameLine || id;
    const desc = descLine || '导入的技能';
    content = ['---', `name: ${yamlString(name)}`, `description: ${yamlString(desc)}`, '---', '', content, ''].join('\n');
  }

  const dir = join(homedir(), '.config', 'opencode', 'skills', id);
  const file = join(dir, 'SKILL.md');
  if (existsSync(file) && !input.overwrite) {
    throw new Error(`技能「${id}」已存在，确认覆盖后再导入`);
  }

  mkdirSync(dir, { recursive: true });
  writeFileSync(file, content.endsWith('\n') ? content : `${content}\n`, 'utf8');
  writeConfig();
  inventorySessionId = null;
  return { id, path: file, reloaded: true };
}

/* ---------- 审批 ---------- */

const pendingPermissions = new Map<string, { sessionId: string; resolve: (d: 'once' | 'always' | 'reject') => void }>();

export function resolvePermission(requestID: string, decision: 'once' | 'always' | 'reject'): boolean {
  const entry = pendingPermissions.get(requestID);
  if (!entry) return false;
  pendingPermissions.delete(requestID);
  entry.resolve(decision);
  return true;
}

/** 审批最长等 3 分钟：没人应答就拒绝，免得把整个会话挂住半小时 */
function waitPermission(sessionId: string, requestID: string, timeout = 10 * 60 * 1000): Promise<'once' | 'always' | 'reject'> {
  return new Promise((res) => {
    const timer = setTimeout(() => {
      pendingPermissions.delete(requestID);
      res('reject');
    }, timeout);
    pendingPermissions.set(requestID, {
      sessionId,
      resolve: (decision) => {
        clearTimeout(timer);
        res(decision);
      },
    });
  });
}

/* ---------- 提问表单 ---------- */

const pendingForms = new Map<string, { sessionId: string; form: any; resolve: (answer: Record<string, any>) => void }>();

export function resolveForm(formID: string, answer: Record<string, any>): boolean {
  const entry = pendingForms.get(formID);
  if (!entry) return false;
  pendingForms.delete(formID);
  entry.resolve(answer);
  return true;
}

function waitForm(sessionId: string, formID: string, form: any, timeout = 10 * 60 * 1000): Promise<Record<string, any>> {
  return new Promise((res) => {
    const timer = setTimeout(() => {
      pendingForms.delete(formID);
      res(buildFormAnswer(form)); // 超时：默认选第一个选项继续，不卡流程
    }, timeout);
    pendingForms.set(formID, {
      sessionId,
      form,
      resolve: (answer) => {
        clearTimeout(timer);
        res(answer);
      },
    });
  });
}

/** 已送达但还没跑完的「中途插话」次数：run 结束时要继续等它的输出 */
const pendingSteers = new Map<string, number>();

/**
 * 往正在执行的会话里插一句话（steer）：模型会在下一步看到，
 * 用来中途纠正方向，不用等这一轮结束。
 */
export async function steerSession(sessionId: string, text: string): Promise<boolean> {
  if (!client) return false;
  try {
    await client.session.prompt({ sessionID: sessionId, text, delivery: 'steer' } as never);
    pendingSteers.set(sessionId, (pendingSteers.get(sessionId) ?? 0) + 1);
    return true;
  } catch {
    return false;
  }
}

/** 还有没有未消费的插话（内部给 runAgent 判断要不要继续等） */
function takePendingSteer(sessionId: string): boolean {
  const n = pendingSteers.get(sessionId) ?? 0;
  if (!n) return false;
  if (n <= 1) pendingSteers.delete(sessionId);
  else pendingSteers.set(sessionId, n - 1);
  return true;
}


export function abortPendingForSession(sessionId: string): void {
  for (const [id, entry] of [...pendingPermissions]) {
    if (entry.sessionId !== sessionId) continue;
    pendingPermissions.delete(id);
    entry.resolve('reject');
  }
  for (const [id, entry] of [...pendingForms]) {
    if (entry.sessionId !== sessionId) continue;
    pendingForms.delete(id);
    entry.resolve(buildFormAnswer(entry.form));
  }
}

export async function interruptSession(sessionId: string): Promise<void> {
  if (!client) return;
  try { await client.session.interrupt({ sessionID: sessionId }); } catch { /* ignore */ }
}

/* ---------- 单次发言 ---------- */

export type OpencodeEvent =
  | { type: 'delta'; text: string }
  | { type: 'tool'; id: string; name: string; detail?: string; file?: string | null }
  | { type: 'tool-end'; id: string; ok: boolean; output?: string }
  | { type: 'permission'; requestID: string; action: string; resources: string[] }
  | { type: 'form'; formID: string; title: string; fields: any[] }
  /** 执行引擎在整理记忆（compaction），界面要提示一下 */
  | { type: 'compacting'; on: boolean }
  | { type: 'done'; interrupted?: boolean }
  /** 命中循环保护（重复输出 / 工具循环 / 超时 / 输出过长），引擎已请求中断当前会话 */
  | { type: 'loop-stop'; reason: string }
  | { type: 'error'; message: string };

interface RunInput {
  sessionId: string;
  prompt: string;
  signal: AbortSignal;
  /** 本次任务始终允许工具操作，不再逐次等待审批（内部实现计划用，等价于 full） */
  autoApprove?: boolean;
  /** 执行权限模式：严格审批 / 自动编辑 / 全自动 */
  permissionMode?: PermissionMode;
  /** opencode 的自定义 agent 名（sbot-<agentId>），用它的 system prompt 作为人设 */
  opencodeAgent?: string;
}

/** 自动回答 opencode 弹出的表单（question 工具）：每个字段取第一个选项/默认值 */
function buildFormAnswer(form: any): Record<string, any> {
  const answer: Record<string, any> = {};
  for (const f of form?.fields ?? []) {
    const key = f?.key;
    if (!key) continue;
    const options = Array.isArray(f?.options) ? f.options : [];
    if (f?.type === 'multiselect') {
      answer[key] = options.length ? [String(options[0]?.value ?? options[0]?.label ?? '')] : [];
    } else if (f?.type === 'boolean') {
      answer[key] = f?.default ?? true;
    } else if (f?.type === 'number' || f?.type === 'integer') {
      answer[key] = f?.default ?? 0;
    } else {
      answer[key] = options.length ? String(options[0]?.value ?? options[0]?.label ?? '') : (f?.default ?? '');
    }
  }
  return answer;
}

export async function* runAgent(input: RunInput): AsyncGenerator<OpencodeEvent> {
  if (!client) throw new Error('执行引擎还没启动');
  startPump();
  const { sessionId, prompt, signal, opencodeAgent } = input;
  const ch = channelOf(sessionId);
  /** 本轮的标识：中止事件带 token，丢弃上一轮残留的 __abort */
  const runToken = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  // 上一轮被中断后可能还有没消费完的事件，先清掉，避免这一轮刚起步就收到旧的 __abort
  ch.drain();

  let aborted = false;
  /** 插话后等待续跑输出的事件超时（毫秒）；0 表示用默认 */
  let steerGrace = 0;
  /** 循环保护：流式重复 / 输出过长 / 工具重复调用 / 单轮超时 */
  const textGuard = new TextLoopGuard();
  const toolGuard = new ToolLoopGuard();
  const durationTimer = setTimeout(() => {
    void interruptSession(sessionId);
    ch.push({ type: '__loop_timeout', token: runToken });
  }, LOOP_LIMITS.maxRunMs);
  durationTimer.unref?.();
  const onAbort = () => {
    if (aborted) return;
    aborted = true;
    // 先把还在等审批 / 等表单的挂起请求放掉，否则生成器会卡在 await 上，
    // __abort 读不到，会话一直被占用（表现就是"停止后卡住 + 下一条立刻失败"）
    abortPendingForSession(sessionId);
    void interruptSession(sessionId);
    lastAbortAt.set(sessionId, Date.now());
    ch.push({ type: '__abort', token: runToken });
  };
  signal.addEventListener('abort', onAbort);

  const toolNames = new Map<string, string>();
  const toolInputDetail = new Map<string, string>();
  /** 已计入循环保护的工具调用 id，避免执行引擎重复推送同一 tool.called 事件造成误判 */
  const guardedToolCallIds = new Set<string>();

  try {
    const sendPrompt = () =>
      client!.session.prompt({ sessionID: sessionId, text: prompt, ...(opencodeAgent ? { agent: opencodeAgent } : {}) });

    // 上一轮刚被用户中止：先等引擎把中断收尾，再发新问题（否则容易立刻空失败）
    const abortedAt = lastAbortAt.get(sessionId);
    if (abortedAt) {
      const wait = 2500 - (Date.now() - abortedAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }

    try {
      await sendPrompt();
    } catch (err) {
      const msg = String((err as Error)?.message ?? err);
      // 上一轮（被中止的长命令）还占着会话：先请求中断，等它收尾，再重发一次。
      // 否则就会立刻空失败，界面上只能看到「这次没生成成功，稍后再试。」
      if (/busy|running|in ?progress|already|执行中|正在/i.test(msg)) {
        await interruptSession(sessionId);
        await new Promise((r) => setTimeout(r, 2000));
        await sendPrompt();
      } else {
        throw err;
      }
    }

    while (true) {
      let raw: { type: string; data?: any };
      try {
        raw = await ch.next(steerGrace || undefined) as { type: string; data?: any };
      } catch (err) {
        // 插话后等续跑：一段时间没动静就收尾，别把这条 run 一直挂着
        if (steerGrace) {
          yield { type: 'done' };
          return;
        }
        throw err;
      }
      steerGrace = 0;

      if (raw.type === '__abort') {
        // 只认本轮的中止信号，忽略上一轮残留的
        if ((raw as { token?: string }).token !== runToken) continue;
        yield { type: 'done', interrupted: true };
        return;
      }
      if (raw.type === '__loop_timeout') {
        if ((raw as { token?: string }).token !== runToken) continue;
        yield { type: 'loop-stop', reason: `单轮运行超过 ${Math.round(LOOP_LIMITS.maxRunMs / 60_000)} 分钟上限` };
        return;
      }
      if (raw.data?.sessionID !== sessionId && raw.data?.form?.sessionID !== sessionId) continue;

      switch (raw.type) {
        case 'session.text.delta': {
          if (!raw.data.delta) break;
          const delta = String(raw.data.delta);
          const hit = textGuard.push(delta);
          if (hit.loop) {
            void interruptSession(sessionId);
            yield { type: 'loop-stop', reason: hit.reason || '模型重复输出' };
            return;
          }
          yield { type: 'delta', text: delta };
          break;
        }
        case 'session.tool.input.started': {
          toolNames.set(String(raw.data.id), String(raw.data.name));
          yield { type: 'tool', id: String(raw.data.id), name: String(raw.data.name) };
          break;
        }
        case 'session.tool.input.ended': {
          const id = String(raw.data.id);
          const text = String(raw.data.text ?? '');
          toolInputDetail.set(id, text);
          const detail = describeInput(text);
          const file = extractFile(text);
          if (detail || file) {
            yield { type: 'tool', id, name: toolNames.get(id) ?? 'tool', detail, file };
          }
          break;
        }
        case 'session.tool.called': {
          // 工具真正开始执行：入参最完整，用它覆盖摘要（比解析流式片段可靠）
          const id = String(raw.data.id);
          const name = toolNames.get(id) ?? String(raw.data.name ?? 'tool');
          const rawInput = raw.data.input ?? raw.data.args;
          const streamedInputText = toolInputDetail.get(id) ?? '';
          const parsedStreamed = (() => {
            if (!streamedInputText) return undefined;
            try { return JSON.parse(streamedInputText) as unknown; } catch { return { text: streamedInputText }; }
          })();
          const hasRawInput = rawInput !== undefined && rawInput !== null
            && !(typeof rawInput === 'object' && !Array.isArray(rawInput) && Object.keys(rawInput as Record<string, unknown>).length === 0);
          const input = hasRawInput ? rawInput : parsedStreamed;

          // 工具循环保护：同一工具+相同参数反复调用，或单轮工具次数超限。
          // - 同一 tool call id 被引擎重复推送时去重后只计一次；
          // - 没拿到入参时只计总调用次数，不把不同调用误判成“相同参数”；
          // - execute / execute_code（Code Mode 包装器）与浏览器工具正常操作中可能连续重复相近步骤
          //   （等待页面变化、反复快照等），放宽相同参数阈值，仍受单轮工具总调用上限约束。
          if (!id || !guardedToolCallIds.has(id)) {
            if (id) guardedToolCallIds.add(id);
            const automationTool = name === 'execute' || name === 'execute_code' || /browser|playwright/i.test(name);
            const guardFp = input === undefined ? '' : toolFingerprint(input);
            const toolHit = toolGuard.record(name, guardFp, {
              skipIdentical: input === undefined || !guardFp,
              maxIdenticalConsecutive: automationTool ? 6 : undefined,
              maxIdenticalTotal: automationTool ? 12 : undefined,
            });
            if (toolHit.loop) {
              void interruptSession(sessionId);
              yield { type: 'tool-end', id, ok: false, output: '检测到工具调用循环，已自动中止' };
              yield { type: 'loop-stop', reason: toolHit.reason || '工具调用循环' };
              return;
            }
          }
          const detail = summarizeInput(input);
          const file = extractFile(input);
          if (detail || file) {
            yield { type: 'tool', id, name, detail, file };
          }
          break;
        }
        case 'session.tool.success': {
          const output = toolOutputText(raw.data);
          yield { type: 'tool-end', id: String(raw.data.id), ok: true, output: output || undefined };
          break;
        }
        case 'session.tool.failed': {
          const output = toolOutputText(raw.data) || toolErrorText(raw.data?.error);
          yield { type: 'tool-end', id: String(raw.data.id), ok: false, output: output || undefined };
          break;
        }
        case 'session.tool.input.delta': {
          // 工具入参的流式增量：只累积，等 input.ended / tool.called 再给摘要，
          // 避免把半截 JSON 当描述显示（之前界面上的 {"shellID":...} 就是这么来的）
          const id = String(raw.data.id);
          const delta = String(raw.data.delta ?? '');
          if (delta) {
            toolInputDetail.set(id, (toolInputDetail.get(id) ?? '') + delta);
          }
          break;
        }
        case 'session.tool.progress': {
          // 工具进度（比如浏览器插件的操作过程）：提取可读信息实时展示
          const id = String(raw.data.id);
          const msg = describeProgress(raw.data.metadata);
          if (msg) {
            yield { type: 'tool', id, name: toolNames.get(id) ?? 'tool', detail: msg };
          }
          break;
        }
        case 'permission.asked': {
          const requestID = String(raw.data.id);
          const permAction = String(raw.data.action ?? '');
          const permMode: PermissionMode = input.permissionMode ?? (input.autoApprove ? 'full' : 'supervised');
          const isEditAction = /(edit|write|patch|create|apply|file)/i.test(permAction)
            && !/(bash|shell|command|exec|delete|remove|web|fetch)/i.test(permAction);
          const autoAllow = permMode === 'full' || (permMode === 'auto-edit' && isEditAction) || !!input.autoApprove;
          if (autoAllow) {
            try {
              await client.permission.reply({ sessionID: sessionId, requestID, decision: 'always' });
            } catch { /* 请求可能已超时 */ }
          } else {
            // 先登记等待再发事件：用户如果秒回审批，也能立刻命中
            const decisionPromise = waitPermission(sessionId, requestID);
            yield {
              type: 'permission',
              requestID,
              action: String(raw.data.action),
              resources: Array.isArray(raw.data.resources) ? raw.data.resources.map(String) : [],
            };
            const decision = await decisionPromise;
            try {
              await client.permission.reply({ sessionID: sessionId, requestID, decision });
            } catch { /* 请求可能已超时 */ }
          }
          break;
        }
        case 'session.compaction.started':
          yield { type: 'compacting', on: true };
          break;
        case 'session.compaction.ended':
        case 'session.compaction.failed':
          yield { type: 'compacting', on: false };
          break;
        case 'session.execution.succeeded':
          if (takePendingSteer(sessionId)) {
            steerGrace = 10000;
            break;
          }
          yield { type: 'done' };
          return;
        case 'session.execution.interrupted':
          yield { type: 'done', interrupted: true };
          return;
        case 'session.execution.failed':
          yield { type: 'error', message: String(raw.data?.error?.message ?? 'opencode 执行失败') };
          return;
        case 'form.created': {
          // 智能体弹了问题表单（question 工具）：把表单推到界面让用户回答
          const form = raw.data?.form;
          if (form?.id) {
            const formID = String(form.id);
            // 先登记等待再发事件：界面弹出后用户可能很快选完提交，
            // 如果这时 waitForm 还没登记，答案会被丢掉，执行就永远卡在“正在提问”
            const answerPromise = waitForm(sessionId, formID, form);
            yield {
              type: 'form',
              formID,
              title: String(form.title ?? ''),
              fields: Array.isArray(form.fields) ? form.fields : [],
            };
            const answer = await answerPromise;
            let replied = false;
            try {
              await client.session.form.reply({ sessionID: sessionId, formID, answer });
              replied = true;
            } catch (e1) {
              try {
                await new Promise((r) => setTimeout(r, 600));
                await client.session.form.reply({ sessionID: sessionId, formID, answer });
                replied = true;
              } catch (e2) {
                console.error('[sbot] 提交提问答案失败：', String((e2 as Error)?.message ?? e2 ?? e1));
              }
            }
            if (!replied) {
              yield { type: 'error', message: '提交提问答案失败，请重新发起或重试' };
              return;
            }
          }
          break;
        }
        default:
          break;
      }
    }
  } finally {
    clearTimeout(durationTimer);
    signal.removeEventListener('abort', onAbort);
  }
}

/** 工具入参指纹：稳定序列化后哈希，用来判断是否以相同参数重复调用 */
function toolFingerprint(input: unknown): string {
  const stable = (v: unknown): string => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    const obj = v as Record<string, unknown>;
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${stable(obj[k])}`).join(',')}}`;
  };
  try {
    return createHash('sha256').update(stable(input ?? null)).digest('hex').slice(0, 16);
  } catch {
    return createHash('sha256').update(String(input ?? '')).digest('hex').slice(0, 16);
  }
}

/** 用 opencode 引擎做一次纯文本生成（不走 agent/工具），适合教练这类单次对话 */
export async function generateText(prompt: string): Promise<string> {
  if (!client) throw new Error('执行引擎还没启动');
  const m = getDefaultModel();
  return withModelSlot(
    { modelId: m?.id ?? 'opencode', modelName: m?.name ?? '执行引擎', kind: 'opencode', label: '引擎文本生成' },
    async () => {
      const res = (await client!.generate.text({ prompt })) as { data?: { text?: string } };
      const text = res?.data?.text;
      if (typeof text === 'string') return text;
      throw new Error('opencode 没有返回文本');
    },
  );
}

function describeProgress(metadata: any): string {
  if (!metadata || typeof metadata !== 'object') return '';
  const m = metadata as Record<string, any>;
  // 只取人能看懂的业务字段；shellID / id / status 这类内部信息不再当摘要显示
  for (const k of ['message', 'title', 'label', 'action', 'step', 'text', 'url']) {
    const v = m[k];
    if (typeof v === 'string' && v.trim()) return clip(v, 120);
  }
  return '';
}

function clip(text: string, max: number): string {
  const one = String(text).replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, Math.max(0, max - 1))}…` : one;
}

/** 从工具入参对象里提炼一句人能看懂的话 */
function summarizeInput(input: any): string {
  if (!input || typeof input !== 'object') return '';
  const file = input.filePath ?? input.path ?? input.file ?? input.target;
  if (typeof file === 'string' && file.trim() && !/^https?:\/\//i.test(file.trim())) {
    return clip(file, 160);
  }
  if (typeof input.command === 'string' && input.command.trim()) return clipBlock(input.command, 4000);
  if (typeof input.pattern === 'string' && input.pattern.trim()) return clip(input.pattern, 80);
  if (typeof input.query === 'string' && input.query.trim()) return clip(input.query, 100);
  if (typeof input.url === 'string' && input.url.trim()) return clip(input.url, 140);
  // Code Mode 的 execute：只给代码第一行，够判断在干什么
  if (typeof input.code === 'string' && input.code.trim()) return clip(input.code.split('\n')[0], 140);
  if (typeof input.description === 'string' && input.description.trim()) return clip(input.description, 120);
  if (typeof input.title === 'string' && input.title.trim()) return clip(input.title, 120);
  return '';
}

/** 去掉终端 ANSI 控制符，保留可读输出 */
function stripAnsi(text: string): string {
  return String(text ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
}

function clipBlock(text: string, max: number): string {
  const s = stripAnsi(String(text ?? '').replace(/\r\n/g, '\n')).trimEnd();
  return s.length > max ? `${s.slice(0, max)}\n…（内容较长，已截断）` : s;
}

/** 工具执行完成/失败时的输出：优先 content.text，其次 metadata 的 stdout/output 等 */
function toolOutputText(data: any): string {
  const parts = Array.isArray(data?.content) ? data.content : [];
  const texts: string[] = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    if (typeof part.text === 'string' && part.text.trim()) texts.push(part.text);
    else if (part.type === 'file') texts.push(`[文件] ${part.name || part.uri || ''}`.trim());
  }
  if (texts.length) return clipBlock(texts.join('\n'), 16000);
  const meta = data?.metadata;
  if (meta && typeof meta === 'object') {
    for (const key of ['output', 'stdout', 'stderr', 'result', 'message', 'error']) {
      const v = meta[key];
      if (typeof v === 'string' && v.trim()) return clipBlock(v, 16000);
    }
  }
  return '';
}

function toolErrorText(err: any): string {
  if (!err) return '';
  if (typeof err === 'string') return clipBlock(err, 16000);
  if (typeof err === 'object') {
    for (const key of ['message', 'data', 'name']) {
      if (typeof err[key] === 'string' && err[key].trim()) return clipBlock(err[key], 16000);
    }
    try { return clipBlock(JSON.stringify(err), 16000); } catch { return String(err); }
  }
  return String(err);
}

function describeInput(text: string): string {
  if (!text) return '';
  try {
    return summarizeInput(JSON.parse(text));
  } catch {
    return clip(text, 80);
  }
}

/** 从工具入参里提取文件路径（读/写/改文件类工具），不是文件返回 null */
function extractFile(text: string | any): string | null {
  if (!text) return null;
  try {
    const input = typeof text === 'string' ? JSON.parse(text) : text;
    const file = input.filePath ?? input.path ?? input.file ?? input.target;
    if (typeof file === 'string' && file.trim() && !/^https?:\/\//i.test(file.trim())) {
      return file.trim();
    }
    return null;
  } catch {
    return null;
  }
}

export function shutdown(): void {
  if (proc) {
    try { proc.kill(); } catch { /* ignore */ }
  }
  proc = null;
  client = null;
  pumpStarted = false;
  forgetSidecar();
}
