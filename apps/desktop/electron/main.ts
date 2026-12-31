import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron';
import path from 'node:path';
import net from 'node:net';
import { createWriteStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { copyFile, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isDev = !app.isPackaged;

const iconPath = path.join(__dirname, '../assets/icon.png');
const trayIconPath = path.join(__dirname, '../assets/tray.png');

let mainWindow: BrowserWindow | null = null;
/** 独立于主窗口的状态宠物悬浮窗 */
let petWindow: BrowserWindow | null = null;
let latestPetState: Record<string, unknown> = { state: 'idle' };
/** 当前渲染页面的基础地址（打包时是内置服务的 127.0.0.1 端口），独立代码窗口复用 */
let appBaseUrl = 'http://localhost:5173';
let tray: Tray | null = null;
let isQuitting = false;
/** 从 sbot:// 协议唤起时暂存的加入链接，等待渲染进程读取 */
let pendingDeepLink: string | null = null;

app.setAppUserModelId('com.sbot.desktop');

function extractDeepLink(argv: string[]): string | null {
  for (const arg of argv) {
    const s = String(arg ?? '').trim();
    if (/^sbot:\/\//i.test(s)) return s;
  }
  return null;
}

function deliverDeepLink(url: string): void {
  const clean = String(url ?? '').trim();
  if (!/^sbot:\/\//i.test(clean)) return;
  pendingDeepLink = clean;
  showWindow();
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('app:deep-link', clean);
    }
  } catch { /* ignore */ }
}

function registerSbotProtocol(): void {
  try {
    if (isDev) {
      const script = process.argv[1] ? path.resolve(process.argv[1]) : '';
      if (script) app.setAsDefaultProtocolClient('sbot', process.execPath, [script]);
    } else {
      app.setAsDefaultProtocolClient('sbot');
    }
  } catch { /* 某些环境无法写注册表时不影响启动，仍可手动复制链接 */ }
}

registerSbotProtocol();
const initialDeepLink = extractDeepLink(process.argv);
if (initialDeepLink) pendingDeepLink = initialDeepLink;
app.on('open-url', (event, url) => {
  event.preventDefault();
  deliverDeepLink(url);
});

// 单实例锁：重复启动时直接唤起已运行实例的主窗口，避免端口占用报错
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    // 用户再次启动时（含点击 sbot:// 邀请链接），把已运行实例的主窗口唤到前台
    const link = extractDeepLink(argv);
    if (link) deliverDeepLink(link);
    else showWindow();
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 8787;
      srv.close(() => resolve(port));
    });
  });
}

/** 内置服务固定端口：同事之间只报 IP 就能互通，避免每次启动端口漂移 */
const DEFAULT_HTTP_PORT = 17070;

function tryPort(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(null));
    srv.listen(port, '0.0.0.0', () => {
      srv.close(() => resolve(port));
    });
  });
}

async function startServer(): Promise<number> {
  // 优先用固定端口 17070；被占用时退回随机端口（此时需在设置里指定对方真实端口）
  let port = await tryPort(DEFAULT_HTTP_PORT);
  if (!port) port = await freePort();
  process.env.PORT = String(port);
  process.env.SBOT_STATIC_DIR = path.join(__dirname, '../web');
  process.env.SBOT_DB = path.join(app.getPath('userData'), 'sbot.db');
  // 上报技术组件中心时显示真实版本
  process.env.SBOT_APP_VERSION = app.getVersion();
  // Office 工具资源（插件/内置 Python/wheels/技能）
  // 安装包只带 office.zip；解压到用户数据目录，点「加载并安装」时才释放
  process.env.SBOT_OFFICE_DIR = isDev
    ? path.join(__dirname, '../resources/office')
    : path.join(app.getPath('userData'), 'office');

  const require = createRequire(import.meta.url);
  require('../server/index.cjs');

  await new Promise((r) => setTimeout(r, 400));
  return port;
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function buildTrayMenu() {
  const st = autoLaunchStatus();
  const autoLaunchEnabled = st.supported !== false && !st.dev;
  const petVisible = !!petWindow && !petWindow.isDestroyed() && petWindow.isVisible();
  return Menu.buildFromTemplate([
    { label: '显示 S-BOT', click: showWindow },
    {
      label: '显示状态宠物',
      type: 'checkbox',
      checked: petVisible,
      click: (item) => { setPetWindowVisible(!!item.checked); },
    },
    { type: 'separator' },
    {
      label: '开机自启',
      type: 'checkbox',
      checked: !!st.enabled,
      enabled: autoLaunchEnabled,
      click: (item) => { toggleAutoLaunchFromTray(!!item.checked); },
    },
    { type: 'separator' },
    { label: '退出', click: () => quitApp() },
  ]);
}

function refreshTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(buildTrayMenu());
}

function createTray() {
  if (tray) return;
  const icon = nativeImage.createFromPath(trayIconPath);
  tray = new Tray(icon);
  tray.setToolTip('S-BOT');
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
}

function quitApp() {
  if (isQuitting) return;
  isQuitting = true;
  try { mainWindow?.webContents.send('app:abort'); } catch { /* ignore */ }
  // 给前端 300ms 中断当前流，再退出
  setTimeout(() => app.quit(), 300);
}

function createWindow(url: string, hidden = false) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    show: !hidden,
    backgroundColor: '#0A0C10',
    icon: iconPath,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: 'rgba(0,0,0,0)', symbolColor: '#8A93A6', height: 38 },
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      // 关闭渲染进程节流：窗口缩到托盘/后台时 rAF 和定时器不会被暂停，
      // 避免恢复窗口或弹桌面通知时 UI 卡顿、动画卡在不可见状态
      backgroundThrottling: false,
    },
  });
  mainWindow = win;

  win.webContents.setWindowOpenHandler(({ url: target }) => {
    shell.openExternal(target);
    return { action: 'deny' };
  });

  win.on('close', (event) => {
    if (isQuitting) return;
    // 点关闭直接缩到托盘，不退出；退出走托盘菜单
    event.preventDefault();
    win.hide();
    win.webContents.send('app:minimized-to-tray');
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  void win.loadURL(url);
}

/** 创建独立的状态宠物悬浮窗：透明、无边框、置顶、不进任务栏，加载同一 Web 应用的 ?pet=1 入口 */
function createPetWindow(url = appBaseUrl): void {
  if (petWindow && !petWindow.isDestroyed()) return;
  const { workArea } = screen.getPrimaryDisplay();
  const width = 320;
  const height = 340;
  const x = Math.round(workArea.x + workArea.width - width - 18);
  const y = Math.round(workArea.y + workArea.height - height - 18);
  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    hasShadow: false,
    focusable: true,
    show: false,
    icon: iconPath,
    title: 'S-BOT 状态宠物',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
    },
  });
  petWindow = win;
  win.setAlwaysOnTop(true, 'screen-saver');
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* ignore */ }
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    shell.openExternal(target);
    return { action: 'deny' };
  });
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return;
    win.showInactive();
    win.webContents.send('pet:state', latestPetState);
  });
  win.on('closed', () => {
    stopPetDrag();
    petWindow = null;
    refreshTrayMenu();
  });
  try {
    const target = new URL(url);
    target.searchParams.set('pet', '1');
    void win.loadURL(target.toString());
  } catch { /* ignore */ }
}

function setPetWindowVisible(visible: boolean): void {
  if (visible) {
    if (!petWindow || petWindow.isDestroyed()) createPetWindow();
    else {
      petWindow.showInactive();
      if (latestPetState) {
        try { petWindow.webContents.send('pet:state', latestPetState); } catch { /* ignore */ }
      }
    }
  } else if (petWindow && !petWindow.isDestroyed()) {
    petWindow.hide();
  }
  refreshTrayMenu();
}

ipcMain.on('pet:update', (_event, state: unknown) => {
  latestPetState = state && typeof state === 'object' ? state as Record<string, unknown> : { state: 'idle' };
  if (petWindow && !petWindow.isDestroyed()) {
    try { petWindow.webContents.send('pet:state', latestPetState); } catch { /* ignore */ }
  }
});

ipcMain.on('pet:action', (_event, action: unknown) => {
  const act = String(action ?? '');
  if (act !== 'stop') showWindow();
  try { mainWindow?.webContents.send('pet:action', act); } catch { /* ignore */ }
});

/** 独立宠物窗拖动：按主进程光标位移实时移动窗口，避免依赖窗口内鼠标事件 */
let petDrag: { timer: ReturnType<typeof setInterval>; startCursor: Electron.Point; startBounds: Electron.Rectangle } | null = null;

function stopPetDrag(): void {
  if (petDrag) {
    clearInterval(petDrag.timer);
    petDrag = null;
  }
}

ipcMain.on('pet:drag-start', () => {
  if (!petWindow || petWindow.isDestroyed()) return;
  stopPetDrag();
  const startCursor = screen.getCursorScreenPoint();
  const startBounds = petWindow.getBounds();
  const timer = setInterval(() => {
    if (!petWindow || petWindow.isDestroyed()) {
      stopPetDrag();
      return;
    }
    const cur = screen.getCursorScreenPoint();
    const nextX = startBounds.x + (cur.x - startCursor.x);
    const nextY = startBounds.y + (cur.y - startCursor.y);
    petWindow.setPosition(Math.round(nextX), Math.round(nextY), false);
  }, 16);
  petDrag = { timer, startCursor, startBounds };
});

ipcMain.on('pet:drag-end', () => {
  stopPetDrag();
});

let notifyWindow: BrowserWindow | null = null;
let notifyTimer: ReturnType<typeof setTimeout> | null = null;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 自绘通知窗口：颜色跟随 App 主题，不用系统通知（系统通知无法控制配色） */
function showThemedNotification(payload: { title?: string; body?: string; theme?: 'dark' | 'light' }) {
  const theme = payload.theme === 'light' ? 'light' : 'dark';
  const palette = theme === 'light'
    ? { bg: '#ffffff', border: '#d7dfeb', text: '#1b2333', muted: '#59657c', accent: '#3b6ef0', shadow: 'rgba(24, 38, 65, 0.18)' }
    : { bg: '#161a21', border: '#2e394b', text: '#e6eaf2', muted: '#8a94a8', accent: '#5b8cff', shadow: 'rgba(0, 0, 0, 0.45)' };

  const title = escapeHtml(payload.title || 'S-BOT');
  const body = escapeHtml(payload.body || '有新消息');
  const width = 360;
  const height = 108;

  try {
    const area = screen.getPrimaryDisplay().workArea;
    if (notifyWindow && !notifyWindow.isDestroyed()) notifyWindow.destroy();
    notifyWindow = new BrowserWindow({
      width,
      height,
      x: area.x + area.width - width - 20,
      y: area.y + area.height - height - 20,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      show: false,
      webPreferences: { sandbox: true },
    });
    notifyWindow.setAlwaysOnTop(true, 'screen-saver');
    const win = notifyWindow;
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
      .card{box-sizing:border-box;margin:6px;padding:13px 15px;border-radius:14px;background:${palette.bg};border:1px solid ${palette.border};color:${palette.text};box-shadow:0 14px 36px ${palette.shadow};display:flex;gap:11px;align-items:flex-start}
      .dot{width:8px;height:8px;flex:0 0 8px;border-radius:50%;background:${palette.accent};box-shadow:0 0 9px ${palette.accent};margin-top:6px}
      .content{min-width:0;flex:1}
      .title{font-size:13px;font-weight:600;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .body{margin-top:4px;font-size:11.5px;line-height:1.55;color:${palette.muted};display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
      .brand{position:absolute;right:16px;bottom:10px;font-size:9px;letter-spacing:.12em;color:${palette.muted};opacity:.75}
    </style></head><body><div class="card"><span class="dot"></span><div class="content">
      <div class="title">${title}</div><div class="body">${body}</div>
    </div><span class="brand">S-BOT</span></div></body></html>`;
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
    win.on('focus', () => {
      showWindow();
      if (!win.isDestroyed()) win.close();
    });
    win.on('closed', () => {
      if (notifyWindow === win) {
        notifyWindow = null;
        if (notifyTimer) {
          clearTimeout(notifyTimer);
          notifyTimer = null;
        }
      }
    });
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      if (!win.isDestroyed()) win.close();
    }, 6500);
  } catch {
    // 自绘窗口失败时退回系统通知
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: payload?.title || 'S-BOT',
      body: payload?.body || '有新消息',
      icon: iconPath,
    });
    n.on('click', showWindow);
    n.show();
  }
}

ipcMain.on('notify', (_event, payload: { title?: string; body?: string; theme?: 'dark' | 'light' }) => {
  showThemedNotification(payload ?? {});
});

const TITLEBAR_THEME = {
  dark: { color: 'rgba(0,0,0,0)', symbolColor: '#8A93A6' },
  light: { color: 'rgba(0,0,0,0)', symbolColor: '#59657C' },
};
let currentTheme: 'dark' | 'light' = 'dark';

/** 前端主题切换时同步标题栏（右上角窗口控制按钮）配色 */
ipcMain.on('titlebar-theme', (_event, theme: 'dark' | 'light') => {
  console.log('[titlebar-theme] received', theme);
  currentTheme = theme === 'light' ? 'light' : 'dark';
  const t = TITLEBAR_THEME[currentTheme] ?? TITLEBAR_THEME.dark;
  mainWindow?.setTitleBarOverlay({ ...t, height: 38 });
  console.log('[titlebar-theme] applied', JSON.stringify(t), 'mainWindow?', !!mainWindow);
});

/** 保存文件：弹出系统保存对话框，写入用户选的位置（真人互传接收用） */
ipcMain.handle('sbot:save-file', async (event, payload: { name?: string; bytes?: ArrayBuffer }) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
  const name = String(payload?.name ?? 'file').replace(/[\\/:*?"<>|]/g, '_') || 'file';
  const bytes = payload?.bytes;
  if (!bytes) return false;
  const options = { defaultPath: path.join(app.getPath('downloads'), name) };
  const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return false;
  await writeFile(result.filePath, Buffer.from(bytes));
  return true;
});

/** 保存本机已有文件（接收完成的大文件走这里，避免把内容读进渲染进程） */
ipcMain.handle('sbot:save-local-file', async (event, payload: { srcPath?: string; name?: string }) => {
  const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow ?? undefined;
  const src = String(payload?.srcPath ?? '');
  if (!src) return false;
  const name = String(payload?.name ?? path.basename(src)).replace(/[\\/:*?"<>|]/g, '_') || 'file';
  const options = { defaultPath: path.join(app.getPath('downloads'), name) };
  const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
  if (result.canceled || !result.filePath) return false;
  if (src === result.filePath) return true;
  await copyFile(src, result.filePath);
  return true;
});

/* ---------- 检查更新 / 下载安装 ---------- */

/** 更新包目录（Artifactory）。可用 SBOT_UPDATE_BASE 覆盖，打包时也能改。 */
const UPDATE_BASE = (process.env.SBOT_UPDATE_BASE || 'http://10.201.1.19:80/artifactory/installer/sbot').replace(/\/+$/, '');

function parseVersion(v: string): number[] {
  return String(v).replace(/^v/i, '').split(/[.\-+]/).map((n) => Number(n) || 0);
}

function compareVersion(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** 当前版本对应的更新说明（打包时把 CHANGELOG.md 放进了 resources） */
function currentChangelog(): string {
  const candidates = [
    path.join(process.resourcesPath ?? '', 'CHANGELOG.md'),
    path.join(app.getAppPath(), 'CHANGELOG.md'),
    path.resolve(__dirname, '../../../CHANGELOG.md'),
  ];
  for (const file of candidates) {
    try {
      if (!file || !existsSync(file)) continue;
      const md = readFileSync(file, 'utf8');
      const v = app.getVersion().replace(/\./g, '\\.');
      const m = md.match(new RegExp(`^##\\s+v?${v}[^\\n]*\\n([\\s\\S]*?)(?=^##\\s|(?![\\s\\S]))`, 'm'));
      if (m?.[1]) return m[1].trim();
    } catch {
      /* 换下一个候选 */
    }
  }
  return '';
}

interface LatestInfo {
  version: string;
  url: string;
  notes?: string;
  size?: number;
  sha256?: string;
  releasedAt?: number;
  minVersion?: string;
}

async function fetchLatest(): Promise<LatestInfo | null> {
  // 1) 优先读构建时生成的 latest.json（带更新说明和校验值）
  try {
    const res = await fetch(`${UPDATE_BASE}/latest.json`, { signal: AbortSignal.timeout(8000) });
    if (res.ok) {
      const data = (await res.json()) as LatestInfo;
      if (data?.version) {
        return { ...data, url: data.url || `${UPDATE_BASE}/S-BOT%20Setup%20${data.version}.exe` };
      }
    }
  } catch {
    /* 没放 latest.json 就走目录列表 */
  }
  // 2) 兜底：解析 Artifactory 目录列表里的安装包名，取最高版本
  try {
    const res = await fetch(`${UPDATE_BASE}/`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return null;
    const html = await res.text();
    const versions = [...html.matchAll(/S-BOT(?:%20|\s)Setup(?:%20|\s)(\d+\.\d+\.\d+)\.exe/gi)].map((m) => m[1]);
    if (!versions.length) return null;
    versions.sort((a, b) => compareVersion(a, b));
    const version = versions[versions.length - 1];
    return { version, url: `${UPDATE_BASE}/S-BOT%20Setup%20${version}.exe` };
  } catch {
    return null;
  }
}

ipcMain.handle('sbot:app-info', () => ({
  version: app.getVersion(),
  changelog: currentChangelog(),
}));

ipcMain.handle('sbot:update-check', async () => {
  const current = app.getVersion();
  const latest = await fetchLatest();
  if (!latest) {
    return { current, error: `连不上更新服务器（${UPDATE_BASE}），确认内网能访问后重试` };
  }
  return {
    current,
    latest: latest.version,
    hasUpdate: compareVersion(latest.version, current) > 0,
    notes: latest.notes ?? '',
    url: latest.url,
    size: latest.size ?? 0,
    releasedAt: latest.releasedAt ?? 0,
    minVersion: latest.minVersion ?? '',
    belowMin: !!latest.minVersion && compareVersion(current, latest.minVersion) < 0,
  };
});

ipcMain.handle('sbot:update-download', async (event, payload: { url?: string; version?: string }) => {
  const url = String(payload?.url ?? '');
  const version = String(payload?.version ?? '');
  if (!url) return { ok: false, error: '缺少下载地址' };
  const target = path.join(app.getPath('temp'), `S-BOT Setup ${version || 'latest'}.exe`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!res.ok || !res.body) return { ok: false, error: `下载失败 ${res.status}` };
    const total = Number(res.headers.get('content-length') ?? 0);
    const readable = Readable.fromWeb(res.body as any);
    let received = 0;
    let lastAt = 0;
    readable.on('data', (chunk: Buffer | Uint8Array) => {
      received += chunk.length;
      const now = Date.now();
      if (now - lastAt < 200 && received !== total) return;
      lastAt = now;
      if (!event.sender.isDestroyed()) {
        event.sender.send('update:progress', { received, total });
      }
    });
    await pipeline(readable, createWriteStream(target));
    return { ok: true, path: target, size: received };
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e) };
  }
});

/** 渲染进程读取并清空待处理的 sbot:// 深链 */
ipcMain.handle('sbot:consume-deep-link', () => {
  const url = pendingDeepLink;
  pendingDeepLink = null;
  return url;
});

/** 用系统默认浏览器打开外部链接（单点登录授权页等） */
ipcMain.handle('sbot:open-external', async (_event, url: string) => {
  try {
    const u = new URL(String(url ?? ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: '只支持 http/https 链接' };
    await shell.openExternal(u.toString());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
});

ipcMain.handle('sbot:open-code-window', async (_event, payload: { conversationId?: string; title?: string }) => {
  const conversationId = String(payload?.conversationId ?? '').trim();
  if (!conversationId) return { ok: false, error: '缺少会话 ID' };
  try {
    const target = new URL(appBaseUrl);
    target.searchParams.set('detached', 'code');
    target.searchParams.set('conv', conversationId);
    const win = new BrowserWindow({
      width: 1100,
      height: 760,
      minWidth: 720,
      minHeight: 480,
      backgroundColor: '#0A0C10',
      title: payload?.title || 'S-BOT 代码',
      icon: iconPath,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        preload: path.join(__dirname, 'preload.cjs'),
        backgroundThrottling: false,
      },
    });
    win.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
      shell.openExternal(targetUrl);
      return { action: 'deny' };
    });
    void win.loadURL(target.toString());
    return { ok: true };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e) };
  }
});

ipcMain.handle('sbot:update-install', async (_event, payload: { filePath?: string }) => {
  const file = String(payload?.filePath ?? '');
  if (!file || !existsSync(file)) return { ok: false, error: '安装包不存在，请重新下载' };
  const err = await shell.openPath(file);
  if (err) return { ok: false, error: err };
  setTimeout(() => app.quit(), 800);
  return { ok: true };
});

/* ---------- 开机自启（Windows / macOS，安装版默认开启；登录后直接显示首页） ---------- */
const AUTO_LAUNCH_ARGS: string[] = [];

function autoLaunchPrefFile(): string {
  return path.join(app.getPath('userData'), 'auto-launch-pref.json');
}

function readAutoLaunchPref(): { initialized?: boolean; enabled?: boolean } | null {
  try {
    const file = autoLaunchPrefFile();
    if (!existsSync(file)) return null;
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed as { initialized?: boolean; enabled?: boolean } : null;
  } catch {
    return null;
  }
}

function writeAutoLaunchPref(enabled: boolean): void {
  try {
    writeFileSync(autoLaunchPrefFile(), JSON.stringify({ initialized: true, enabled: !!enabled, updatedAt: Date.now() }, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function autoLaunchSupported(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin';
}

function autoLaunchStatus(): { supported: boolean; enabled: boolean; dev?: boolean; error?: string } {
  if (!autoLaunchSupported()) return { supported: false, enabled: false };
  if (!app.isPackaged) return { supported: false, enabled: false, dev: true };
  try {
    const st = app.getLoginItemSettings({ path: process.execPath, args: AUTO_LAUNCH_ARGS });
    return { supported: true, enabled: !!st.openAtLogin };
  } catch (e) {
    return { supported: true, enabled: false, error: String((e as Error)?.message ?? e) };
  }
}

function setAutoLaunchEnabled(enabled: boolean): { ok: boolean; supported?: boolean; enabled?: boolean; dev?: boolean; error?: string } {
  if (!autoLaunchSupported()) return { ok: false, supported: false, enabled: false, error: '当前系统不支持开机自启' };
  if (!app.isPackaged) return { ok: false, supported: false, enabled: false, dev: true, error: '开发模式不支持开机自启，请使用安装版 S-BOT' };
  try {
    app.setLoginItemSettings({
      openAtLogin: !!enabled,
      path: process.execPath,
      args: enabled ? AUTO_LAUNCH_ARGS : [],
    });
    const st = autoLaunchStatus();
    const ok = st.enabled === !!enabled;
    return { ok, ...st, error: ok ? undefined : '设置未生效，请检查系统启动项权限' };
  } catch (e) {
    return { ok: false, supported: true, enabled: false, error: String((e as Error)?.message ?? e) };
  }
}

function notifyAutoLaunchChanged() {
  try { mainWindow?.webContents.send('app:auto-launch-changed', autoLaunchStatus()); } catch { /* ignore */ }
}

/**
 * 开机自启默认开启：
 * - 首次运行（或从旧版升级且没有偏好记录）自动写入系统登录项；
 * - 之后尊重用户在托盘/设置里的显式开关；
 * - 已开启时每次启动重新写入空参数，迁移旧版 `--hidden` 开机参数，保证登录后直接显示首页。
 */
function ensureAutoLaunchDefault(): void {
  if (!autoLaunchSupported() || !app.isPackaged) return;
  const pref = readAutoLaunchPref();
  if (!pref || pref.initialized !== true) {
    const r = setAutoLaunchEnabled(true);
    writeAutoLaunchPref(r.ok && r.enabled === true);
    return;
  }
  if (pref.enabled === true) {
    const r = setAutoLaunchEnabled(true);
    if (!r.ok) writeAutoLaunchPref(false);
  }
}

function toggleAutoLaunchFromTray(enabled: boolean) {
  const r = setAutoLaunchEnabled(enabled);
  if (r.ok) writeAutoLaunchPref(!!enabled);
  refreshTrayMenu();
  notifyAutoLaunchChanged();
  if (r.ok) {
    showThemedNotification({
      title: 'S-BOT',
      body: r.enabled ? '开机自启已开启，下次登录系统后将直接显示首页' : '开机自启已关闭',
      theme: currentTheme,
    });
  } else {
    showThemedNotification({
      title: 'S-BOT',
      body: `开机自启设置失败：${r.error || '未知错误'}`,
      theme: currentTheme,
    });
  }
}

ipcMain.handle('sbot:auto-launch-get', () => autoLaunchStatus());

ipcMain.handle('sbot:auto-launch-set', (_event, enabled: boolean) => {
  const r = setAutoLaunchEnabled(!!enabled);
  if (r.ok) writeAutoLaunchPref(!!enabled);
  refreshTrayMenu();
  notifyAutoLaunchChanged();
  return r;
});

if (gotSingleInstanceLock) {
  app.whenReady().then(async () => {
    ensureAutoLaunchDefault();
    let url = 'http://localhost:5173';
    if (!isDev) {
      const port = await startServer();
      url = `http://127.0.0.1:${port}`;
    }
    appBaseUrl = url;
    createTray();
    createWindow(url);
    // 主窗口隐藏到托盘或关闭后，宠物悬浮窗仍独立显示在桌面上
    createPetWindow(url);

    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow(url);
      else showWindow();
    });
  });

  app.on('before-quit', () => {
    isQuitting = true;
    try { mainWindow?.webContents.send('app:abort'); } catch { /* ignore */ }
  });

  app.on('window-all-closed', () => {
    // 有托盘时，关掉窗口不退出应用
    if (!tray && process.platform !== 'darwin') app.quit();
  });
}
