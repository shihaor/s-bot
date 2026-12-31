import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('sbot', {
  platform: process.platform,
  version: process.versions.electron,
  // 拿到拖进来文件的本地绝对路径（Electron 32+ 的 File.path 被移除，改用 webUtils）
  getPathForFile: (file: File) => {
    try { return webUtils.getPathForFile(file); } catch { return ''; }
  },
  notify: (title: string, body: string, theme?: 'dark' | 'light') => ipcRenderer.send('notify', { title, body, theme }),
  // 保存文件到磁盘（弹系统保存对话框）；返回是否真的保存了
  saveFile: (name: string, bytes: ArrayBuffer) => ipcRenderer.invoke('sbot:save-file', { name, bytes }) as Promise<boolean>,
  // 保存本机已有文件（大文件避免走渲染进程内存）
  saveLocalFile: (srcPath: string, name: string) =>
    ipcRenderer.invoke('sbot:save-local-file', { srcPath, name }) as Promise<boolean>,
  // 应用信息（版本 + 本版本更新说明）
  appInfo: () => ipcRenderer.invoke('sbot:app-info') as Promise<{ version: string; changelog: string }>,
  // 检查更新
  checkUpdate: () => ipcRenderer.invoke('sbot:update-check') as Promise<{
    current: string;
    latest?: string;
    hasUpdate?: boolean;
    notes?: string;
    url?: string;
    size?: number;
    releasedAt?: number;
    minVersion?: string;
    belowMin?: boolean;
    error?: string;
  }>,
  // 下载安装包（进度通过 onUpdateProgress 回传）
  downloadUpdate: (url: string, version: string) =>
    ipcRenderer.invoke('sbot:update-download', { url, version }) as Promise<{ ok: boolean; path?: string; size?: number; error?: string }>,
  // 启动安装包并退出（自动更新）
  installUpdate: (filePath: string) =>
    ipcRenderer.invoke('sbot:update-install', { filePath }) as Promise<{ ok: boolean; error?: string }>,
  onUpdateProgress: (cb: (p: { received: number; total: number }) => void) => {
    const handler = (_e: unknown, p: { received: number; total: number }) => cb(p);
    ipcRenderer.on('update:progress', handler);
    return () => ipcRenderer.removeListener('update:progress', handler);
  },
  onAbort: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('app:abort', handler);
    return () => ipcRenderer.removeListener('app:abort', handler);
  },
  onMinimizedToTray: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('app:minimized-to-tray', handler);
    return () => ipcRenderer.removeListener('app:minimized-to-tray', handler);
  },
  setTitleBarTheme: (theme: 'dark' | 'light') => ipcRenderer.send('titlebar-theme', theme),
  /** 状态宠物（独立悬浮窗）状态同步 */
  petUpdate: (state: unknown) => ipcRenderer.send('pet:update', state),
  onPetState: (cb: (state: any) => void) => {
    const handler = (_e: unknown, state: any) => cb(state);
    ipcRenderer.on('pet:state', handler);
    return () => ipcRenderer.removeListener('pet:state', handler);
  },
  /** 宠物悬浮窗上的操作（停止、查看未读等）回传给主窗口 */
  petAction: (action: string) => ipcRenderer.send('pet:action', action),
  /** 独立宠物悬浮窗拖动 */
  petDragStart: () => ipcRenderer.send('pet:drag-start'),
  petDragEnd: () => ipcRenderer.send('pet:drag-end'),
  onPetAction: (cb: (action: string) => void) => {
    const handler = (_e: unknown, action: string) => cb(String(action ?? ''));
    ipcRenderer.on('pet:action', handler);
    return () => ipcRenderer.removeListener('pet:action', handler);
  },
  /** 用系统默认浏览器打开外部链接（单点登录授权页等） */
  openExternal: (url: string) =>
    ipcRenderer.invoke('sbot:open-external', url) as Promise<{ ok: boolean; error?: string }>,
  /** 把代码面板脱离主窗口，在独立窗口打开 */
  openCodeWindow: (payload: { conversationId: string; title?: string }) =>
    ipcRenderer.invoke('sbot:open-code-window', payload) as Promise<{ ok: boolean; error?: string }>,
  /** 监听 sbot:// 深链（如群聊邀请加入链接） */
  onDeepLink: (cb: (url: string) => void) => {
    const handler = (_e: unknown, url: string) => cb(String(url ?? ''));
    ipcRenderer.on('app:deep-link', handler);
    return () => ipcRenderer.removeListener('app:deep-link', handler);
  },
  /** 读取启动时携带的 sbot:// 深链（只返回一次） */
  consumeDeepLink: () => ipcRenderer.invoke('sbot:consume-deep-link') as Promise<string | null>,
  /** 开机自启状态 / 开关（安装版生效） */
  getAutoLaunch: () => ipcRenderer.invoke('sbot:auto-launch-get') as Promise<{ supported: boolean; enabled: boolean; dev?: boolean; error?: string }>,
  setAutoLaunch: (enabled: boolean) =>
    ipcRenderer.invoke('sbot:auto-launch-set', enabled) as Promise<{ ok: boolean; supported?: boolean; enabled?: boolean; dev?: boolean; error?: string }>,
  onAutoLaunchChanged: (cb: (st: { supported: boolean; enabled: boolean; dev?: boolean; error?: string }) => void) => {
    const handler = (_e: unknown, st: { supported: boolean; enabled: boolean; dev?: boolean; error?: string }) => cb(st);
    ipcRenderer.on('app:auto-launch-changed', handler);
    return () => ipcRenderer.removeListener('app:auto-launch-changed', handler);
  },
});
