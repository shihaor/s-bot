/**
 * S-BOT XABP 低代码应用插件：公共工具（配置、进程、环境变量、端口、路径）。
 * 仅使用 Node.js 标准库。
 */
import { spawn, spawnSync } from 'node:child_process';
import {
  accessSync,
  appendFileSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { createConnection } from 'node:net';

export const DEFAULT_TEMPLATE_REPO = 'http://10.100.254.65:30180/xabp/businessitem.git';
export const DEFAULT_NEXUS_URL = 'http://10.201.1.15:8081/nexus/content/groups/public/';
export const DEFAULT_BACKEND_PORT = 8090;
export const DEFAULT_FRONTEND_PORT = 3002;
export const DEFAULT_GIT_TIMEOUT_MS = 180000;
export const DEFAULT_COMMAND_TIMEOUT_MS = 600000;
export const DEFAULT_START_WAIT_MS = 120000;
export const DEFAULT_MAX_OUTPUT_CHARS = 12000;
export const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
export const BACKEND_PORTAL_URL = 'http://127.0.0.1:8080';

export const TEMPLATE_ROOT_PROJECT = 'xabp-base-business-template';
export const CORE_SERVER_DIR = 'business-basic-core-server';
export const MANAGER_TEMPLATE_DIR = 'business-basic-manager-template';
export const SAFE_PLUGINS_DIR = 'business-safe-operator-plugins';
export const REACT_DIR = 'business-fronted-react-template';
export const VUE3_DIR = 'business-fronted-vue3-template';
export const BACKEND_MAIN_CLASS = 'com.sdt.basic.business.BasicBusinessServer';

export const BASE_ALLOWED_DIRS = [
  '.git',
  'scripts',
  '.gitignore',
  '.gitlab-ci.yml',
  'build.gradle',
  'gradle.properties',
  'gradlew',
  'gradlew.bat',
  'publish.gradle',
  'Readme.md',
  'settings.gradle',
];

export const BACKENDS = {
  java: {
    id: 'java',
    name: 'Java',
    description: 'Spring Boot 后端（核心服务 business-basic-core-server + 业务模块模板 business-basic-manager-template + 认证插件 business-safe-operator-plugins）',
    directories: [CORE_SERVER_DIR, MANAGER_TEMPLATE_DIR, SAFE_PLUGINS_DIR],
  },
};

export const FRONTENDS = {
  react: {
    id: 'react',
    name: 'React',
    description: 'React 18 + TypeScript + Vite + Ant Design 前端模板',
    directories: [REACT_DIR],
  },
  vue3: {
    id: 'vue3',
    name: 'Vue 3',
    description: 'Vue 3 + TypeScript + Vite + Ant Design Vue 前端模板',
    directories: [VUE3_DIR],
  },
};

function envStr(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === null ? fallback : String(v).trim();
}

function envInt(name, fallback, min, max) {
  const raw = envStr(name, '');
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function clampInt(v, fallback, min, max) {
  if (v === undefined || v === null || String(v).trim() === '') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export function parseBool(v, fallback = false) {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

export function expandHome(raw) {
  let s = String(raw ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return '';
  if (s === '~') return homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) return join(homedir(), s.slice(2));
  return s;
}

export function getConfig() {
  const appsRootRaw = envStr('LOWCODE_APPS_ROOT', '');
  const dataDirRaw = envStr('LOWCODE_DATA_DIR', '');
  return {
    templateRepoUrl: envStr('LOWCODE_TEMPLATE_REPO', '') || DEFAULT_TEMPLATE_REPO,
    appsRootDir: resolve(expandHome(appsRootRaw) || join(homedir(), 'xabp-apps')),
    dataDir: resolve(expandHome(dataDirRaw) || join(homedir(), '.sbot-lowcode')),
    gitPath: expandHome(envStr('LOWCODE_GIT_PATH', '')),
    gitUsername: envStr('LOWCODE_GIT_USERNAME', ''),
    gitPassword: String(process.env.LOWCODE_GIT_PASSWORD ?? ''),
    gitBranch: envStr('LOWCODE_GIT_BRANCH', ''),
    gradlePath: expandHome(envStr('LOWCODE_GRADLE_PATH', '')),
    javaHome: expandHome(envStr('LOWCODE_JAVA_HOME', '')),
    nodePath: expandHome(envStr('LOWCODE_NODE_PATH', '')),
    npmPath: expandHome(envStr('LOWCODE_NPM_PATH', '')),
    nexusUrl: envStr('LOWCODE_NEXUS_URL', '') || DEFAULT_NEXUS_URL,
    backendPort: envInt('LOWCODE_BACKEND_PORT', DEFAULT_BACKEND_PORT, 1, 65535),
    frontendPort: envInt('LOWCODE_FRONTEND_PORT', DEFAULT_FRONTEND_PORT, 1, 65535),
    gitTimeoutMs: envInt('LOWCODE_GIT_TIMEOUT_MS', DEFAULT_GIT_TIMEOUT_MS, 5000, 1800000),
    commandTimeoutMs: envInt('LOWCODE_COMMAND_TIMEOUT_MS', DEFAULT_COMMAND_TIMEOUT_MS, 10000, 3600000),
    startWaitMs: envInt('LOWCODE_START_WAIT_MS', DEFAULT_START_WAIT_MS, 5000, 600000),
    maxOutputChars: envInt('LOWCODE_MAX_OUTPUT_CHARS', DEFAULT_MAX_OUTPUT_CHARS, 1000, 100000),
  };
}

export function getMaxOutputChars(override) {
  return clampInt(override, getConfig().maxOutputChars, 500, 100000);
}

export function truncateText(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 60))}\n……（内容过长，已截断，完整长度 ${s.length} 字符）`;
}

export function tailText(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `……（前部已截断，仅显示末尾 ${max} 字符）\n${s.slice(s.length - max)}`;
}

export function redactSecrets(text, secrets = []) {
  let out = String(text ?? '');
  for (const secret of secrets) {
    const s = String(secret ?? '');
    if (s.length < 2) continue;
    out = out.split(s).join('***');
  }
  return out;
}

export function formatDuration(ms) {
  const n = Number(ms) || 0;
  if (n < 1000) return `${n} ms`;
  if (n < 60000) return `${(n / 1000).toFixed(1)} 秒`;
  return `${Math.floor(n / 60000)} 分 ${Math.round((n % 60000) / 1000)} 秒`;
}

/* ---------------- 架构与路径 ---------------- */

export function resolveArchitecture(frontend, backend) {
  const f = String(frontend ?? '').trim().toLowerCase();
  const b = String(backend ?? '').trim().toLowerCase();
  if (!BACKENDS[b]) {
    throw new Error(`不支持的后端架构：${backend || '(空)'}。当前内置可选后端架构只有：java（Java）`);
  }
  if (!FRONTENDS[f]) {
    throw new Error(`不支持的前端架构：${frontend || '(空)'}。当前内置可选前端架构：react（React）、vue3（Vue 3）`);
  }
  const backendSpec = BACKENDS[b];
  const frontendSpec = FRONTENDS[f];
  const allowedDirs = new Set([...BASE_ALLOWED_DIRS, ...backendSpec.directories, ...frontendSpec.directories]);
  return {
    frontendId: f,
    frontendName: frontendSpec.name,
    frontendDescription: frontendSpec.description,
    frontendDirs: [...frontendSpec.directories],
    backendId: b,
    backendName: backendSpec.name,
    backendDescription: backendSpec.description,
    backendDirs: [...backendSpec.directories],
    allowedDirs,
  };
}

export function listArchitectureText() {
  const lines = ['可选架构（内置）', '', '前端架构（二选一）：'];
  for (const f of Object.values(FRONTENDS)) {
    lines.push(`- ${f.id}（${f.name}）：${f.description}`);
    lines.push(`  保留目录：${f.directories.join('、')}`);
  }
  lines.push('', '后端架构（当前只有一项）：');
  for (const b of Object.values(BACKENDS)) {
    lines.push(`- ${b.id}（${b.name}）：${b.description}`);
    lines.push(`  保留目录：${b.directories.join('、')}`);
  }
  lines.push('', '通用保留的根目录文件/目录：');
  lines.push(`- ${BASE_ALLOWED_DIRS.join('、')}`);
  lines.push('', '说明：新建应用时前后端都需要选择；未选择的前端模板目录和其他多余顶层目录会自动清理。');
  return lines.join('\n');
}

export function normalizeAppId(raw) {
  const s = String(raw ?? '').trim();
  if (!s) throw new Error('缺少 appId（应用标识）');
  if (s.length > 80) throw new Error('appId（应用标识）过长，不能超过 80 个字符');
  if (!/^[A-Za-z0-9_]+(?:-[A-Za-z0-9_]+){3}$/.test(s)) {
    throw new Error(
      `appId（应用标识）格式不正确：${s}。\n` +
      '应用标识必须为四段 xxxx-xxxx-xxxx-xxxx 格式，只能包含英文字母、数字、下划线和连字符（-），例如 demo-order-service-app。',
    );
  }
  return s;
}

export function normalizeTitle(raw) {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) throw new Error('缺少 title（应用名称）');
  if (s.length > 80) throw new Error('应用名称过长，不能超过 80 个字符');
  return s;
}

export function normalizeDescription(raw, fallback = '') {
  const s = String(raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() || String(fallback ?? '').trim();
  if (!s) throw new Error('缺少 description（应用描述）');
  if (s.length > 500) throw new Error('应用描述过长，不能超过 500 个字符');
  return s;
}

export function appDirFor(config, appId) {
  const dir = resolve(config.appsRootDir, appId);
  const root = resolve(config.appsRootDir);
  if (dir !== root && !dir.startsWith(root.endsWith('/') || root.endsWith('\\') ? root : root + (process.platform === 'win32' ? '\\' : '/'))) {
    throw new Error(`应用目录越界：${dir}`);
  }
  return dir;
}

export function existsFile(p) {
  try { return statSync(p).isFile(); } catch { return false; }
}

export function existsDir(p) {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export function readUtf8(file, fallback = '') {
  try { return readFileSync(file, 'utf8').replace(/^\uFEFF/, ''); } catch { return fallback; }
}

export function readAppMeta(appDir) {
  if (!existsDir(appDir)) return null;
  const has = (name) => existsDir(join(appDir, name));
  const frontend = has(REACT_DIR) ? 'react' : has(VUE3_DIR) ? 'vue3' : '';
  const backend = has(CORE_SERVER_DIR) ? 'java' : '';
  if (!frontend && !backend) return null;
  const settings = readUtf8(join(appDir, 'settings.gradle'), '');
  const rootMatch = settings.match(/rootProject\.name\s*=\s*['"]([^'"]+)['"]/);
  const props = readUtf8(join(appDir, CORE_SERVER_DIR, 'gradle.properties'), '');
  const nameMatch = props.match(/^\s*POM_NAME\s*=\s*(.*)$/m);
  const descMatch = props.match(/^\s*POM_DESCRIPTION\s*=\s*(.*)$/m);
  const cleanProp = (v) => {
    const s = String(v ?? '').trim();
    return /\$\{POM_/.test(s) ? '' : s;
  };
  return {
    appDir,
    frontend,
    frontendName: frontend ? FRONTENDS[frontend]?.name ?? frontend : '',
    backend,
    backendName: backend ? BACKENDS[backend]?.name ?? backend : '',
    title: cleanProp(nameMatch?.[1]),
    description: cleanProp(descMatch?.[1]),
    rootProjectName: rootMatch?.[1] ?? '',
  };
}

export function requireApp(config, rawAppId) {
  const appId = normalizeAppId(rawAppId);
  const appDir = appDirFor(config, appId);
  if (!existsDir(appDir)) {
    throw new Error(`应用不存在：${appDir}。可先调用 lowcode_list_apps 查看已有应用，或调用 lowcode_create_app 新建应用。`);
  }
  if (!existsFile(join(appDir, 'settings.gradle'))) {
    throw new Error(`目录 ${appDir} 不是有效的低代码应用目录（缺少 settings.gradle）。`);
  }
  const meta = readAppMeta(appDir);
  if (!meta) throw new Error(`目录 ${appDir} 中没有识别到前后端架构目录。`);
  return { appId, appDir, meta };
}

export function listApps(config) {
  if (!existsDir(config.appsRootDir)) return [];
  const out = [];
  for (const entry of readdirSync(config.appsRootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const appDir = join(config.appsRootDir, entry.name);
    const meta = readAppMeta(appDir);
    if (!meta) continue;
    out.push({
      appId: entry.name,
      appDir,
      title: meta.title,
      description: meta.description,
      frontend: meta.frontend,
      frontendName: meta.frontendName,
      backend: meta.backend,
      backendName: meta.backendName,
      rootProjectName: meta.rootProjectName,
    });
  }
  out.sort((a, b) => a.appId.localeCompare(b.appId));
  return out;
}

export function frontendDirName(frontendId) {
  return frontendId === 'vue3' ? VUE3_DIR : REACT_DIR;
}

export function frontendPackageManagerHint() {
  return 'npm';
}

/* ---------------- 可执行文件定位 ---------------- */

function isPathLike(s) {
  return isAbsolute(s) || /^[A-Za-z]:/.test(s) || s.startsWith('.') || s.includes('/') || s.includes('\\');
}

function pathVariants(name) {
  if (process.platform !== 'win32') return [name];
  if (/\.(exe|cmd|bat|com)$/i.test(name)) return [name];
  return [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`, `${name}.com`];
}

export function findInPath(names) {
  const dirs = String(process.env.PATH || process.env.Path || '').split(delimiter).map((s) => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const candidates = [];
  for (const n of names) candidates.push(...pathVariants(n));
  for (const dir of dirs) {
    for (const name of candidates) {
      const full = join(dir, name);
      if (existsFile(full)) return full;
    }
  }
  return '';
}

export function resolveExecutable(raw, { label, fallbackNames = [], dirCandidates = null } = {}) {
  const name = label || '程序';
  let clean = expandHome(raw);
  if (!clean) {
    const found = fallbackNames.length ? findInPath(fallbackNames) : '';
    if (found) return found;
    throw new Error(`未配置${name}路径，且系统 PATH 中未找到（${fallbackNames.join(' / ') || name}）。`);
  }
  if (existsFile(clean)) return resolve(clean);
  if (existsDir(clean)) {
    const dir = resolve(clean);
    const candidates = dirCandidates ? dirCandidates(dir) : [];
    for (const c of candidates) {
      if (existsFile(c)) return resolve(c);
    }
    throw new Error(`在${name}目录 ${dir} 下未找到可执行文件${candidates.length ? `（已尝试：${candidates.join('、')}）` : ''}。`);
  }
  if (!isPathLike(clean)) {
    const found = findInPath([clean, ...fallbackNames]);
    if (found) return found;
    throw new Error(`未找到${name}：${clean}（已尝试在系统 PATH 中查找）。`);
  }
  throw new Error(`配置的${name}路径不存在：${resolve(clean)}`);
}

export function resolveGit(config) {
  if (config.gitPath) {
    return resolveExecutable(config.gitPath, {
      label: 'Git',
      dirCandidates: (dir) => process.platform === 'win32'
        ? [join(dir, 'git.exe'), join(dir, 'cmd', 'git.exe'), join(dir, 'bin', 'git.exe'), join(dir, 'git.cmd'), join(dir, 'git')]
        : [join(dir, 'git'), join(dir, 'bin', 'git')],
    });
  }
  const found = findInPath(['git']);
  if (!found) {
    throw new Error('未找到 Git。请在插件配置中填写 gitPath（如 C:\\Program Files\\Git\\cmd\\git.exe），或将 git 加入系统 PATH。');
  }
  return found;
}

export function resolveGradle(config) {
  if (!config.gradlePath) {
    throw new Error('尚未配置本地 Gradle 路径。请在左侧「插件」面板打开「XABP 低代码应用」卡片的「配置」，填写 gradlePath（例如 J:\\shr\\gradle-6.7.1\\bin\\gradle.bat，或 Gradle 安装根目录 J:\\shr\\gradle-6.7.1）。');
  }
  const isWin = process.platform === 'win32';
  return resolveExecutable(config.gradlePath, {
    label: '本地 Gradle',
    dirCandidates: (dir) => isWin
      ? [join(dir, 'gradle.bat'), join(dir, 'bin', 'gradle.bat'), join(dir, 'gradle.cmd'), join(dir, 'gradle'), join(dir, 'bin', 'gradle')]
      : [join(dir, 'gradle'), join(dir, 'bin', 'gradle'), join(dir, 'gradle.bat'), join(dir, 'bin', 'gradle.bat')],
  });
}

/**
 * 查找 Gradle 安装目录下的 launcher jar。
 * 优先用 `java -classpath <gradle-launcher.jar> org.gradle.launcher.GradleMain` 启动 Gradle：
 * 不经过 gradle.bat/cmd.exe，避免批处理引号/空格与自定义 DEFAULT_JVM_OPTS 导致的启动问题（等价于官方脚本干的最后一件事）。
 */
export function resolveGradleLauncher(gradleExe) {
  if (!gradleExe) return null;
  try {
    const dir = dirname(gradleExe);
    const home = basename(dir).toLowerCase() === 'bin' ? dirname(dir) : dir;
    const lib = join(home, 'lib');
    if (!existsDir(lib)) return null;
    const jars = readdirSync(lib).filter((n) => /^gradle-launcher-.*\.jar$/i.test(n)).sort();
    if (!jars.length) return null;
    return { gradleHome: home, launcherJar: join(lib, jars[jars.length - 1]) };
  } catch {
    return null;
  }
}

/**
 * 生成 Gradle 调用参数：能拿到 JDK 且找到 gradle-launcher jar 时直接由 java 启动 GradleMain，否则回退到 gradle 脚本/bat。
 * 返回 { command, args, env, label }。
 */
export function gradleInvocation(gradleExe, gradleArgs, { java = null } = {}) {
  const launcher = java ? resolveGradleLauncher(gradleExe) : null;
  if (launcher) {
    return {
      command: java.exe,
      args: ['-Dorg.gradle.appname=gradle', '-classpath', launcher.launcherJar, 'org.gradle.launcher.GradleMain', ...gradleArgs],
      env: buildProcessEnv({ java }),
      label: `gradle ${gradleArgs.join(' ')}（经 ${launcher.launcherJar}）`,
    };
  }
  return {
    command: gradleExe,
    args: gradleArgs,
    env: buildProcessEnv({ java }),
    label: `gradle ${gradleArgs.join(' ')}`,
  };
}

function javaExeInHome(home) {
  const bin = join(home, 'bin');
  return process.platform === 'win32' ? join(bin, 'java.exe') : join(bin, 'java');
}

function javacInHome(home) {
  const bin = join(home, 'bin');
  return process.platform === 'win32' ? join(bin, 'javac.exe') : join(bin, 'javac');
}

export function isJdkHome(home) {
  return !!home && existsFile(javaExeInHome(home)) && existsFile(javacInHome(home));
}

function javaFromPath() {
  const found = findInPath(['java']);
  if (!found) return null;
  let exe = resolve(found);
  try { exe = realpathSync(exe); } catch { /* ignore */ }
  const home = dirname(dirname(exe));
  return { home, exe: existsFile(javaExeInHome(home)) ? javaExeInHome(home) : exe, source: 'PATH' };
}

export function resolveJava(config) {
  const configured = expandHome(config.javaHome);
  if (configured) {
    if (existsFile(configured)) {
      const exe = resolve(configured);
      const home = dirname(dirname(exe));
      return { home, exe, source: '配置 javaHome', isJdk: isJdkHome(home) };
    }
    if (existsDir(configured)) {
      let dir = resolve(configured);
      if (existsFile(join(dir, process.platform === 'win32' ? 'java.exe' : 'java'))) {
        // 允许直接配置到 JDK 的 bin 目录
        dir = dirname(dir);
      }
      const exe = javaExeInHome(dir);
      if (!existsFile(exe)) {
        throw new Error(`配置的 javaHome 目录无效：${dir}，未找到 ${exe}。请填写 JDK 根目录（其下应有 bin\\java.exe），例如 C:\\Program Files\\Java\\jdk1.8.0_392。`);
      }
      return { home: dir, exe, source: '配置 javaHome', isJdk: isJdkHome(dir) };
    }
    throw new Error(`配置的 javaHome 路径不存在：${resolve(configured)}。请填写 JDK 8 根目录。`);
  }
  const envHome = expandHome(process.env.JAVA_HOME || '');
  if (envHome && existsDir(envHome) && existsFile(javaExeInHome(resolve(envHome)))) {
    const home = resolve(envHome);
    return { home, exe: javaExeInHome(home), source: 'JAVA_HOME 环境变量', isJdk: isJdkHome(home) };
  }
  const fromPath = javaFromPath();
  if (fromPath) return { ...fromPath, isJdk: isJdkHome(fromPath.home) };
  throw new Error('未找到 JDK。请在插件配置中填写 javaHome（JDK 8 根目录，例如 C:\\Program Files\\Java\\jdk1.8.0_392），或将 JDK 8 写入 JAVA_HOME / PATH。');
}

export function resolveNode(config) {
  if (config.nodePath) {
    return resolveExecutable(config.nodePath, {
      label: 'Node.js',
      dirCandidates: (dir) => process.platform === 'win32'
        ? [join(dir, 'node.exe'), join(dir, 'bin', 'node.exe')]
        : [join(dir, 'bin', 'node'), join(dir, 'node')],
    });
  }
  const found = findInPath(['node']);
  if (!found) throw new Error('未找到 Node.js。请在插件配置中填写 nodePath，或将 node 加入系统 PATH。');
  return found;
}

export function resolveNpm(config, nodeExe = '') {
  const isWin = process.platform === 'win32';
  const dirCandidates = (dir) => isWin
    ? [join(dir, 'npm.cmd'), join(dir, 'npm.bat'), join(dir, 'npm'), join(dir, 'bin', 'npm.cmd'), join(dir, 'bin', 'npm')]
    : [join(dir, 'bin', 'npm'), join(dir, 'npm')];
  if (config.npmPath) {
    return resolveExecutable(config.npmPath, { label: 'npm', dirCandidates });
  }
  if (nodeExe) {
    const nodeDir = dirname(nodeExe);
    for (const c of [join(nodeDir, isWin ? 'npm.cmd' : 'npm'), join(nodeDir, 'bin', isWin ? 'npm.cmd' : 'npm')]) {
      if (existsFile(c)) return c;
    }
  }
  const found = findInPath(['npm']);
  if (!found) throw new Error('未找到 npm。请在插件配置中填写 npmPath，或将 Node.js/npm 加入系统 PATH。');
  return found;
}

/**
 * 定位 npm-cli.js：Windows 下 npm 实际是 npm.cmd，直接经 cmd.exe 后台启动会出现
 * cmd 包装进程提前退出、子进程输出丢失和进程树难以跟踪的问题；改为用 node.exe 直接运行 npm-cli.js。
 */
export function resolveNpmCli(npmExe, nodeExe) {
  if (!npmExe || !nodeExe) return '';
  const dir = dirname(npmExe);
  const candidates = [
    join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    join(dir, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ];
  for (const c of candidates) {
    if (existsFile(c)) return resolve(c);
  }
  return '';
}

/** 生成 npm 调用：Windows 且能找到 npm-cli.js 时直接用 node.exe 执行 npm-cli.js，否则回退到 npm 可执行文件本身。 */
export function npmInvocation(npmExe, nodeExe, npmArgs) {
  if (process.platform === 'win32' && nodeExe) {
    const cli = resolveNpmCli(npmExe, nodeExe);
    if (cli) return { command: nodeExe, args: [cli, ...npmArgs], viaCli: true };
  }
  return { command: npmExe, args: npmArgs, viaCli: false };
}

export function parseJavaMajor(versionText) {
  const s = String(versionText ?? '');
  const m = s.match(/version\s+"([^"]+)"/i) || s.match(/openjdk\s+([0-9][^\s]*)/i);
  if (!m) return null;
  const v = m[1];
  if (v.startsWith('1.')) {
    const parts = v.split('.');
    return Number(parts[1]) || null;
  }
  const major = parseInt(v, 10);
  return Number.isFinite(major) ? major : null;
}

/* ---------------- 进程与环境变量 ---------------- */

export function lookupEnv(env, key) {
  const lower = key.toLowerCase();
  for (const k of Object.keys(env || {})) {
    if (k.toLowerCase() === lower) return env[k];
  }
  return undefined;
}

export function mergeEnv(base, updates) {
  const out = { ...(base || {}) };
  for (const [key, value] of Object.entries(updates || {})) {
    if (value === undefined || value === null) continue;
    const lower = key.toLowerCase();
    for (const k of Object.keys(out)) {
      if (k.toLowerCase() === lower) delete out[k];
    }
    out[key] = String(value);
  }
  return out;
}

/** 构造执行 Java/Gradle/npm 所需的环境变量：JAVA_HOME、PATH 前置 JDK/Node 目录，并安全覆盖 extra 中的键。 */
export function buildProcessEnv({ java = null, node = null, extra = {} } = {}) {
  const basePath = String(lookupEnv(process.env, 'PATH') || '');
  const prefix = [];
  if (java?.home) prefix.push(join(java.home, 'bin'));
  if (node) prefix.push(dirname(node));
  const updates = { ...extra };
  if (prefix.length) updates.PATH = [...prefix, basePath].filter(Boolean).join(delimiter);
  if (java?.home) updates.JAVA_HOME = java.home;
  return mergeEnv(process.env, updates);
}

function decodeBuffer(buf) {
  if (!buf || !buf.length) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try { return new TextDecoder('gb18030').decode(buf); } catch { return Buffer.from(buf).toString('utf8'); }
  }
}

export { decodeBuffer };

function quoteCmdArg(value) {
  const s = String(value ?? '');
  if (/["\r\n\0]/.test(s)) throw new Error('命令参数包含非法字符（双引号或换行），请检查路径配置。');
  if (!s) return '""';
  if (/^[A-Za-z0-9_./:=+@%,-]+$/.test(s)) return s;
  return `"${s.replace(/%/g, '%%')}"`;
}

export function spawnPlan(command, args = []) {
  if (process.platform === 'win32' && /\.(bat|cmd)$/i.test(command)) {
    const comspec = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
    const line = [command, ...args].map(quoteCmdArg).join(' ');
    return {
      exe: comspec,
      args: ['/d', '/s', '/c', `"${line}"`],
      windowsVerbatimArguments: true,
    };
  }
  return {
    exe: command,
    args: args.map((a) => String(a)),
    windowsVerbatimArguments: false,
  };
}

export function isPidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return e?.code === 'EPERM';
  }
}

export function signalProcessTree(pid, signal = 'SIGTERM') {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  if (process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/PID', String(n), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return res.status === 0;
  }
  try {
    process.kill(-n, signal);
    return true;
  } catch {
    try { process.kill(n, signal); return true; } catch { return false; }
  }
}

export function killProcessTree(pid) {
  return signalProcessTree(pid, 'SIGKILL');
}

export function runCommand(command, args = [], options = {}) {
  const started = Date.now();
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 0;
  const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : MAX_CAPTURE_BYTES;
  const cwd = options.cwd || undefined;
  const env = options.env || process.env;

  return new Promise((resolvePromise) => {
    let plan;
    try {
      plan = spawnPlan(command, args);
    } catch (e) {
      resolvePromise({
        code: null, signal: null, stdout: '', stderr: String(e?.message ?? e),
        timedOut: false, spawnError: e, durationMs: Date.now() - started,
        stdoutTruncated: false, stderrTruncated: false,
      });
      return;
    }

    let child;
    try {
      child = spawn(plan.exe, plan.args, {
        cwd,
        env,
        windowsHide: true,
        windowsVerbatimArguments: plan.windowsVerbatimArguments,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (e) {
      resolvePromise({
        code: null, signal: null, stdout: '', stderr: String(e?.message ?? e),
        timedOut: false, spawnError: e, durationMs: Date.now() - started,
        stdoutTruncated: false, stderrTruncated: false,
      });
      return;
    }

    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let outTruncated = false;
    let errTruncated = false;
    let settled = false;
    let timedOut = false;
    let killFallback = null;

    const finish = (code, signal, spawnError) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killFallback) clearTimeout(killFallback);
      resolvePromise({
        code,
        signal,
        stdout: decodeBuffer(Buffer.concat(outChunks)),
        stderr: decodeBuffer(Buffer.concat(errChunks)),
        timedOut,
        spawnError: spawnError || null,
        durationMs: Date.now() - started,
        stdoutTruncated: outTruncated,
        stderrTruncated: errTruncated,
      });
    };

    const collect = (chunk, chunks, kind) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const used = kind === 'out' ? outBytes : errBytes;
      if (used >= maxBytes) {
        if (kind === 'out') outTruncated = true; else errTruncated = true;
        return;
      }
      const remain = maxBytes - used;
      const part = buf.length <= remain ? buf : buf.subarray(0, remain);
      chunks.push(part);
      if (kind === 'out') outBytes += part.length; else errBytes += part.length;
      if (part.length < buf.length) {
        if (kind === 'out') outTruncated = true; else errTruncated = true;
      }
    };

    child.stdout?.on('data', (chunk) => collect(chunk, outChunks, 'out'));
    child.stderr?.on('data', (chunk) => collect(chunk, errChunks, 'err'));
    child.on('error', (err) => finish(null, null, err));

    const timer = timeoutMs > 0
      ? setTimeout(() => {
        timedOut = true;
        if (child.pid) signalProcessTree(child.pid, 'SIGKILL');
        else { try { child.kill(); } catch { /* ignore */ } }
        killFallback = setTimeout(() => finish(null, 'SIGKILL', null), 4000);
      }, timeoutMs)
      : null;

    child.on('close', (code, signal) => finish(code, signal, null));
  });
}

/** 启动后台进程：独立进程组/无窗口，日志重定向到文件，返回 pid。 */
export async function spawnBackground(command, args = [], options = {}) {
  if (!options.logPath) throw new Error('内部错误：后台启动缺少日志文件路径');
  mkdirSync(dirname(options.logPath), { recursive: true });
  const plan = spawnPlan(command, args);
  const logFd = openSync(options.logPath, 'a');
  let child;
  try {
    child = spawn(plan.exe, plan.args, {
      cwd: options.cwd || undefined,
      env: options.env || process.env,
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    closeSync(logFd);
  }

  await new Promise((resolvePromise, rejectPromise) => {
    let done = false;
    const cleanup = () => {
      child.off('spawn', onSpawn);
      child.off('error', onError);
    };
    const onSpawn = () => {
      if (done) return;
      done = true;
      cleanup();
      resolvePromise();
    };
    const onError = (err) => {
      if (done) return;
      done = true;
      cleanup();
      rejectPromise(err);
    };
    child.on('spawn', onSpawn);
    child.on('error', onError);
  });

  child.unref();
  return { pid: child.pid, child };
}

export function prepareLogFile(logPath, title) {
  mkdirSync(dirname(logPath), { recursive: true });
  try {
    if (existsFile(logPath) && statSync(logPath).size > 5 * 1024 * 1024) {
      const old = `${logPath}.1`;
      rmSync(old, { force: true });
      renameSync(logPath, old);
    }
  } catch { /* ignore rotation errors */ }
  appendFileSync(logPath, `\n===== ${title} ${new Date().toISOString()} =====\n`, 'utf8');
}

export function tailFileLines(logPath, maxLines = 80) {
  if (!existsFile(logPath)) return '';
  let fd;
  try {
    const size = statSync(logPath).size;
    const maxBytes = 256 * 1024;
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    if (len <= 0) return '';
    const buf = Buffer.alloc(len);
    fd = openSync(logPath, 'r');
    readSync(fd, buf, 0, len, start);
    const text = decodeBuffer(buf).replace(/\r\n/g, '\n');
    const lines = text.split('\n');
    const sliced = lines.slice(-Math.max(1, maxLines));
    const prefix = start > 0 ? '……（日志较长，仅显示末尾内容）\n' : '';
    return `${prefix}${sliced.join('\n')}`.trimEnd();
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

/* ---------------- 端口检测 ---------------- */

export function checkPortOpen(host, port, timeoutMs = 1500) {
  return new Promise((resolvePromise) => {
    let done = false;
    const socket = createConnection({ host: host || '127.0.0.1', port: Number(port) });
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch { /* ignore */ }
      resolvePromise(ok);
    };
    const timer = setTimeout(() => finish(false), Math.max(100, Number(timeoutMs) || 1500));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.once('timeout', () => finish(false));
  });
}

export function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export async function waitForPort(host, port, { timeoutMs = 120000, isAlive = null } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (isAlive && !isAlive()) {
      return { ok: false, exited: true, elapsedMs: Date.now() - started };
    }
    if (await checkPortOpen(host, port, Math.min(1200, Math.max(300, timeoutMs - (Date.now() - started))))) {
      return { ok: true, elapsedMs: Date.now() - started };
    }
    await sleep(400);
  }
  return { ok: false, timedOut: true, elapsedMs: Date.now() - started };
}

export async function waitForPidExit(pid, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (!isPidAlive(pid)) return true;
    await sleep(150);
  }
  return !isPidAlive(pid);
}

/* ---------------- 运行状态（不含任何数据库密码） ---------------- */

export function stateFileFor(config, appId) {
  return join(config.dataDir, 'state', `${appId}.json`);
}

export function readState(config, appId) {
  const file = stateFileFor(config, appId);
  try {
    const parsed = JSON.parse(readUtf8(file, '{}'));
    return {
      appId,
      backend: parsed && typeof parsed.backend === 'object' ? parsed.backend : null,
      frontend: parsed && typeof parsed.frontend === 'object' ? parsed.frontend : null,
      updatedAt: parsed?.updatedAt || '',
    };
  } catch {
    return { appId, backend: null, frontend: null, updatedAt: '' };
  }
}

export function writeState(config, appId, state) {
  const file = stateFileFor(config, appId);
  mkdirSync(dirname(file), { recursive: true });
  const data = {
    appId,
    backend: state.backend || null,
    frontend: state.frontend || null,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

export function isStateEntryAlive(entry) {
  return !!(entry && Number.isInteger(Number(entry.pid)) && isPidAlive(Number(entry.pid)));
}

/* ---------------- 连接地址解析 ---------------- */

export function parseJdbcUrl(raw) {
  const s = String(raw ?? '').trim();
  const m = s.match(/^jdbc:([a-z0-9]+):\/\/(?:[^@/?#]+@)?(\[[^\]]+\]|[^/:?#;]+)(?::(\d+))?(?:[/:]([^?;#]*))?/i);
  if (!m) return null;
  const dbType = m[1].toLowerCase();
  const defaults = { mysql: 3306, mariadb: 3306, dm: 5236, postgresql: 5432, oracle: 1521, sqlserver: 1433 };
  const host = m[2].replace(/^\[|\]$/g, '');
  const port = Number(m[3]) || defaults[dbType] || 0;
  const database = (m[4] || '').replace(/^\/+/, '').split('/')[0] || '';
  return { dbType, host, port, database, display: `${host}${port ? `:${port}` : ''}${database ? `/${database}` : ''}` };
}

export function parseHostPort(raw, defaultPort = 0) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/\/.*$/, '');
  if (s.startsWith('[')) {
    const end = s.indexOf(']');
    if (end < 0) return null;
    const host = s.slice(1, end);
    const rest = s.slice(end + 1);
    const port = rest.startsWith(':') ? Number(rest.slice(1)) : defaultPort;
    return host && port ? { host, port } : null;
  }
  const idx = s.lastIndexOf(':');
  if (idx > 0) {
    const host = s.slice(0, idx);
    const port = Number(s.slice(idx + 1));
    if (host && Number.isInteger(port) && port > 0) return { host, port };
  }
  const port = Number(defaultPort);
  return s && Number.isInteger(port) && port > 0 ? { host: s, port } : null;
}

export function checkTcpForUrl(rawUrl, defaultPort = 0, timeoutMs = 4000) {
  const hp = parseHostPort(rawUrl, defaultPort);
  if (!hp) return Promise.resolve({ ok: false, parsed: false, target: String(rawUrl ?? '') });
  return checkPortOpen(hp.host, hp.port, timeoutMs).then((ok) => ({ ok, parsed: true, target: `${hp.host}:${hp.port}` }));
}

export function parseNexusGradleProperties(appDir) {
  const props = readUtf8(join(appDir, 'gradle.properties'), '');
  const m = props.match(/^\s*NEXUS_URL\s*=\s*(.*)$/m);
  return m ? m[1].trim() : '';
}
