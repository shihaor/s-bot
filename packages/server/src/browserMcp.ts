import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { browserMcpLauncher, DEFAULT_BROWSER_MCP_DIR } from './opencode.js';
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
