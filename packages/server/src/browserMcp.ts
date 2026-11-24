import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { browserMcpDir, browserMcpLauncher, DEFAULT_BROWSER_MCP_DIR } from './opencode.js';
import { getSettings } from './repo.js';

/**
 * 启动 S-BOT 时确保浏览器 MCP 已经在跑：
 * 在离线包目录下执行 `powershell -ExecutionPolicy Bypass -File .\import.ps1`。
 * 上一次由本进程拉起的实例还活着就跳过，避免重复启动。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const markerFile = join(dataDir, 'browser-mcp.json');

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 离线包 / 本机浏览器的检测信息，设置页用来给出可选项 */
export function browserToolkitInfo(): {
  dir: string;
  node: string;
  cli: string;
  browsers: string;
  kitReady: boolean;
  candidates: Array<{ name: string; path: string }>;
} {
  const dir = browserMcpDir();
  const node = join(dir, 'node', 'node.exe');
  const cli = join(dir, 'mcp', 'node_modules', '@playwright', 'mcp', 'cli.js');
  const browsers = join(dir, 'browsers');

  const candidates: Array<{ name: string; path: string }> = [];
  const add = (name: string, file?: string) => {
    if (!file || !existsSync(file)) return;
    if (candidates.some((c) => c.path.toLowerCase() === file.toLowerCase())) return;
    candidates.push({ name, path: file });
  };
  const pf = process.env['ProgramFiles'] ?? 'C:\\Program Files';
  const pf86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const local = process.env['LOCALAPPDATA'] ?? '';
  add('Microsoft Edge', join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  add('Microsoft Edge', join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
  add('Google Chrome', join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  add('Google Chrome', join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'));
  add('Google Chrome', local ? join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : undefined);

  if (existsSync(browsers)) {
    try {
      for (const d of readdirSync(browsers, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        add(`离线包 ${d.name}`, join(browsers, d.name, 'chrome-win', 'chrome.exe'));
      }
    } catch { /* ignore */ }
  }

  return {
    dir,
    node,
    cli,
    browsers,
    kitReady: existsSync(node) && existsSync(cli),
    candidates,
  };
}

/** 在资源管理器里打开离线包目录 */
export function openBrowserDir(): boolean {
  const dir = browserMcpDir();
  if (!existsSync(dir)) return false;
  try {
    spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
    return true;
  } catch {
    return false;
  }
}

export function ensureBrowserMcpStarted(): void {
  const settings = getSettings();
  if (!settings.browserEnabled) return;

  const kit = browserMcpLauncher();
  if (!kit) {
    const dir = (settings.browserMcpDir ?? '').trim() || DEFAULT_BROWSER_MCP_DIR;
    console.log(`[s-bot] 浏览器离线包未找到（${dir}），跳过启动`);
    return;
  }

  try {
    const prev = JSON.parse(readFileSync(markerFile, 'utf8')) as { pid?: number };
    if (prev?.pid && alive(prev.pid)) return;
  } catch { /* 没有标记或已失效 */ }

  try {
    const child = spawn('powershell', ['-ExecutionPolicy', 'Bypass', '-File', 'import.ps1'], {
      cwd: kit.dir,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    mkdirSync(dirname(markerFile), { recursive: true });
    writeFileSync(markerFile, JSON.stringify({ pid: child.pid, dir: kit.dir, at: Date.now() }), 'utf8');
    console.log(`[s-bot] 已启动浏览器 MCP：${kit.script}`);
  } catch (e) {
    console.warn('[s-bot] 浏览器 MCP 启动失败:', String((e as Error).message ?? e));
  }
}
