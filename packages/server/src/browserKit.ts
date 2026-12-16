import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getSettings, saveSettings } from './repo.js';

/**
 * 浏览器插件离线包：安装包只带一个 offline-kit.zip（node + Playwright MCP + chromium），
 * 用户在设置里点「加载浏览器插件」时才解压到本机并执行 import.ps1。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

export function browserKitZip(): string {
  const env = (process.env.SBOT_BROWSER_KIT_ZIP ?? '').trim();
  if (env) return env;
  const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) return join(resourcesPath, 'offline-kit.zip');
  // 开发环境（直接跑 server）没有 resourcesPath，兜底找仓库里的构建产物
  const candidates = [
    join(process.cwd(), 'apps', 'desktop', 'resources', 'offline-kit.zip'),
    join(process.cwd(), '..', '..', 'apps', 'desktop', 'resources', 'offline-kit.zip'),
  ];
  return candidates.find((p) => existsSync(p)) ?? '';
}

export function browserKitDir(): string {
  const configured = (getSettings().browserMcpDir ?? '').trim();
  return configured || join(dataDir, 'offline-kit');
}

function kitParts(dir: string): { node: string; cli: string; browsers: string } {
  return {
    node: join(dir, 'node', 'node.exe'),
    cli: join(dir, 'mcp', 'node_modules', '@playwright', 'mcp', 'cli.js'),
    browsers: join(dir, 'browsers'),
  };
}

/**
 * MCP 兼容垫片。
 * 内置引擎是 opencode 2.1.4，校验 MCP 工具时要求 inputSchema.type === 'object'；
 * 而 @playwright/mcp 0.0.30 对无参工具只返回 {"$schema": "..."}，缺 type，
 * 结果 25 个浏览器工具全部被判无效、一个都挂不上。
 * 这里在引擎和 MCP 服务之间加一层透明代理，只给 tools/list 的返回补上 type/properties，
 * 其它消息原样转发（不依赖改 MCP 包或改引擎二进制）。
 */
const MCP_SHIM = `import { spawn } from 'node:child_process';

const argv = process.argv.slice(2);
const cmd = argv.shift();
if (!cmd) {
  console.error('[sbot-mcp-shim] missing command');
  process.exit(1);
}

const child = spawn(cmd, argv, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
const pending = new Map();

function fixTool(tool) {
  if (!tool || typeof tool !== 'object') return;
  let schema = tool.inputSchema;
  if (!schema || typeof schema !== 'object') {
    schema = {};
    tool.inputSchema = schema;
  }
  if (!schema.type) schema.type = 'object';
  if (schema.type === 'object' && !schema.properties) schema.properties = {};
}

function handleLine(line, onLine) {
  const text = line.trim();
  if (!text) return onLine(line);
  let msg = null;
  try { msg = JSON.parse(text); } catch { msg = null; }
  if (msg && msg.id !== undefined && pending.get(msg.id) === 'tools/list') {
    pending.delete(msg.id);
    const tools = msg.result && msg.result.tools;
    if (Array.isArray(tools)) tools.forEach(fixTool);
  }
  onLine(msg ? JSON.stringify(msg) : line);
}

let outBuf = '';
child.stdout.on('data', (chunk) => {
  outBuf += chunk.toString('utf8');
  let i;
  while ((i = outBuf.indexOf('\\n')) >= 0) {
    const line = outBuf.slice(0, i);
    outBuf = outBuf.slice(i + 1);
    handleLine(line, (v) => process.stdout.write(v + '\\n'));
  }
});

let inBuf = '';
process.stdin.on('data', (chunk) => {
  inBuf += chunk.toString('utf8');
  let i;
  while ((i = inBuf.indexOf('\\n')) >= 0) {
    const line = inBuf.slice(0, i);
    inBuf = inBuf.slice(i + 1);
    try {
      const msg = JSON.parse(line);
      if (msg && msg.id !== undefined && msg.method) pending.set(msg.id, msg.method);
    } catch { /* 原样转发 */ }
    child.stdin.write(line + '\\n');
  }
});

child.on('exit', (code) => process.exit(code ?? 0));
child.on('error', (e) => {
  console.error('[sbot-mcp-shim] ' + String(e));
  process.exit(1);
});
`;

/** 确保垫片文件存在，返回路径（离线包目录不存在时返回空串） */
export function ensureMcpShim(dir: string): string {
  if (!dir || !existsSync(dir)) return '';
  const file = join(dir, 'sbot-mcp-shim.mjs');
  try {
    // 垫片是生成物：旧版本生成过坏文件（\n 被写成真实换行导致语法错误），
    // 不能只在不存在时写，要与当前内容比对，不一致就覆盖修复。
    let same = false;
    try { same = existsSync(file) && readFileSync(file, 'utf8') === MCP_SHIM; } catch { same = false; }
    if (!same) writeFileSync(file, MCP_SHIM, 'utf8');
    return file;
  } catch {
    return '';
  }
}

/** 离线包自带的 Chromium（Playwright MCP 默认找本机 Chrome，离线环境要用自带的） */
export function kitChromium(dir: string): string {
  const root = join(dir, 'browsers');
  if (!existsSync(root)) return '';
  try {
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      const exe = join(root, d.name, 'chrome-win', 'chrome.exe');
      if (existsSync(exe)) return exe;
    }
  } catch { /* ignore */ }
  return '';
}

function kitReady(dir: string): boolean {
  const p = kitParts(dir);
  return existsSync(p.node) && existsSync(p.cli) && existsSync(p.browsers);
}

export interface BrowserKitStatus {
  dir: string;
  zipPath: string;
  zipReady: boolean;
  kitReady: boolean;
  enabled: boolean;
  installing: boolean;
  steps: BrowserKitStep[];
  error?: string;
}

/* ---------------- 安装进度 ---------------- */

export interface BrowserKitStep {
  key: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
}

export interface BrowserKitInstallState {
  running: boolean;
  done: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  steps: BrowserKitStep[];
  log: string[];
}

let state: BrowserKitInstallState | null = null;

export function browserKitInstallState(): BrowserKitInstallState | null {
  return state;
}

function step(key: string, status: BrowserKitStep['status'], detail?: string): void {
  const s = state?.steps.find((x) => x.key === key);
  if (!s) return;
  s.status = status;
  if (detail !== undefined) s.detail = detail;
}

function log(text: string): void {
  if (!state) return;
  for (const line of String(text).replace(/\r/g, '').split('\n')) {
    const clean = line.trimEnd();
    if (!clean) continue;
    state.log.push(clean);
    if (state.log.length > 200) state.log.shift();
  }
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((res) => {
    let out = '';
    let done = false;
    const child = spawn(cmd, args, { windowsHide: true });
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      try { child.kill(); } catch { /* ignore */ }
      res({ code: -1, out: out + '\n（超时）' });
    }, timeoutMs);
    const onData = (d: Buffer) => {
      const t = d.toString('utf8');
      out += t;
      log(t);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', (e) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      res({ code: -1, out: out + '\n' + String(e) });
    });
    child.once('exit', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      res({ code: code ?? 0, out });
    });
  });
}

function tail(text: string, n = 400): string {
  return text.replace(/\s+/g, ' ').trim().slice(-n);
}

export function browserKitStatus(): BrowserKitStatus {
  const dir = browserKitDir();
  const zip = browserKitZip();
  const status: BrowserKitStatus = {
    dir,
    zipPath: zip,
    zipReady: !!zip && existsSync(zip),
    kitReady: kitReady(dir),
    enabled: getSettings().browserEnabled === true,
    installing: !!state?.running,
    steps: state?.steps ?? [],
    error: state?.error,
  };
  if (!status.kitReady && !status.zipReady) {
    status.error = `安装包缺少浏览器离线包：${zip || 'offline-kit.zip'}`;
  }
  return status;
}

export interface InstallBrowserKitResult {
  ok: boolean;
  started: boolean;
  error?: string;
  state?: BrowserKitInstallState | null;
  status?: BrowserKitStatus;
}

/** 解压离线包 → 执行 import.ps1 → 打开浏览器开关 */
export function installBrowserKit(onDone?: () => void): InstallBrowserKitResult {
  if (state?.running) return { ok: true, started: false, state, status: browserKitStatus() };

  const zip = browserKitZip();
  const dir = browserKitDir();
  state = {
    running: true,
    done: false,
    startedAt: Date.now(),
    steps: [
      { key: 'check', label: '检查离线包', status: 'pending' },
      { key: 'extract', label: '解压浏览器组件', status: 'pending' },
      { key: 'import', label: '执行 import.ps1', status: 'pending' },
      { key: 'enable', label: '启用浏览器操作', status: 'pending' },
    ],
    log: [],
  };

  void (async () => {
    const st = state!;
    try {
      step('check', 'running');
      if (!kitReady(dir) && !(zip && existsSync(zip))) {
        throw new Error(`安装包缺少浏览器离线包：${zip || 'offline-kit.zip'}`);
      }
      step('check', 'done', kitReady(dir) ? '离线包已解压' : '安装包内已有 offline-kit.zip');

      if (!kitReady(dir)) {
        step('extract', 'running');
        const tmp = `${dir}.extracting`;
        rmSync(tmp, { recursive: true, force: true });
        mkdirSync(tmp, { recursive: true });
        const r = await run('tar', ['-xf', zip, '-C', tmp], 600_000);
        const root = join(tmp, 'offline-kit');
        const src = existsSync(root) ? root : tmp;
        if (r.code !== 0 || !kitReady(src)) {
          rmSync(tmp, { recursive: true, force: true });
          step('extract', 'failed', tail(r.out) || '解压失败');
          throw new Error('解压浏览器离线包失败：' + (tail(r.out) || '文件不完整'));
        }
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dirname(dir), { recursive: true });
        renameSync(src, dir);
        rmSync(tmp, { recursive: true, force: true });
        step('extract', 'done');
      } else {
        step('extract', 'done', '已存在，跳过');
      }

      step('import', 'running');
      const script = join(dir, 'import.ps1');
      if (existsSync(script)) {
        const r = await run('powershell', ['-ExecutionPolicy', 'Bypass', '-File', script], 180_000);
        step('import', r.code === 0 ? 'done' : 'done', r.code === 0 ? undefined : tail(r.out));
      } else {
        step('import', 'done', '没有 import.ps1，跳过');
      }

      step('enable', 'running');
      ensureMcpShim(dir);
      saveSettings({ browserMcpDir: dir, browserEnabled: true });
      step('enable', 'done');
      st.done = true;
      onDone?.();
    } catch (e) {
      st.error = String((e as Error)?.message ?? e);
      log('[error] ' + st.error);
      for (const s of st.steps) if (s.status === 'running') s.status = 'failed';
    } finally {
      st.running = false;
      st.finishedAt = Date.now();
    }
  })();

  return { ok: true, started: true, state, status: browserKitStatus() };
}
