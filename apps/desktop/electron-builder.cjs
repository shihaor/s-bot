const { existsSync } = require('node:fs');
const path = require('node:path');

/**
 * electron-builder 配置。
 * Office 工具资源 / 浏览器离线包不在 git 里，没准备时不要让打包直接失败：
 * 只把本机实际存在的资源放进安装包，prepare.mjs 已经会打印缺哪些能力。
 */
const extraResources = [
  { from: 'resources/manual', to: 'manual' },
  ...(existsSync(path.join(__dirname, 'resources/office.zip'))
    ? [{ from: 'resources/office.zip', to: 'office.zip' }]
    : []),
  ...(existsSync(path.join(__dirname, 'resources/offline-kit.zip'))
    ? [{ from: 'resources/offline-kit.zip', to: 'offline-kit.zip' }]
    : []),
  { from: 'resources/sidecar', to: 'sidecar' },
  { from: '../../CHANGELOG.md', to: 'CHANGELOG.md' },
];

module.exports = {
  appId: 'com.sbot.desktop',
  productName: 'S-BOT',
  directories: { output: 'release' },
  // 使用本机已安装的 Electron 运行时，避免离线/内网构建时再去下载 Electron
  electronDist: 'node_modules/electron/dist',
  files: ['dist/**/*', 'server/**/*', 'web/**/*', 'assets/**/*', 'package.json'],
  extraResources,
  asar: true,
  win: { target: ['nsis'], icon: 'assets/icon.png' },
  linux: { target: ['AppImage'], icon: 'assets/icon.png' },
  nsis: {
    oneClick: false,
    allowToChangeInstallationDirectory: true,
    include: 'build/installer.nsh',
  },
};
