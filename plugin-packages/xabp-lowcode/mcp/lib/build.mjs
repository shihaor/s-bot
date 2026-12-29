/**
 * XABP 低代码应用：环境检查、Gradle 编译、前端 npm 构建、后端运行时 classpath 缓存。
 */
import { mkdirSync, readFileSync, writeFileSync, accessSync, constants as fsConstants } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BACKEND_MAIN_CLASS,
  CORE_SERVER_DIR,
  appDirFor,
  buildProcessEnv,
  gradleInvocation,
  npmInvocation,
  checkTcpForUrl,
  checkPortOpen,
  clampInt,
  existsDir,
  existsFile,
  formatDuration,
  frontendDirName,
  getConfig,
  parseHostPort,
  parseJavaMajor,
  parseJdbcUrl,
  parseNexusGradleProperties,
  readUtf8,
  requireApp,
  resolveGit,
  resolveGradle,
  resolveJava,
  resolveNode,
  resolveNpm,
  runCommand,
  tailText,
  truncateText,
} from './core.mjs';
import { checkTemplateRepo, validateTemplateRepoUrl } from './git.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const INIT_SCRIPT_PATH = join(HERE, '..', 'print-classpath.init.gradle');
const CP_BEGIN = '___SBOT_CP_BEGIN___';
const CP_END = '___SBOT_CP_END___';

/* ---------------- Java / Gradle 检查 ---------------- */

export async function inspectJavaInfo(config) {
  let java;
  try {
    java = resolveJava(config);
  } catch (e) {
    return { java: null, error: e, res: null, major: null, text: '' };
  }
  const res = await runCommand(java.exe, ['-version'], {
    env: buildProcessEnv({ java }),
    timeoutMs: 30000,
    maxBytes: 256 * 1024,
  });
  const text = `${res.stderr || ''}\n${res.stdout || ''}`.trim();
  return { java, error: null, res, major: parseJavaMajor(text), text };
}

export function javaInfoFailure(info) {
  if (info.error) return String(info.error?.message ?? info.error);
  if (!info.java) return '未找到 Java';
  const res = info.res;
  if (!res) return '执行 java -version 失败';
  if (res.spawnError) return `无法执行 Java（${info.java.exe}）：${String(res.spawnError?.message ?? res.spawnError)}`;
  if (res.timedOut) return '执行 java -version 超时';
  if (!info.major) return `无法识别 Java 版本：${tailText((info.text || '').split('\n')[0] || '(无输出)', 300)}`;
  if (!info.java.isJdk) {
    return `配置的 Java 是 JRE 而不是 JDK（${info.java.home} 下缺少 bin/javac）：模板编译需要 JDK 8，请将 javaHome 指向 JDK 8 根目录，例如 C:\\Program Files\\Java\\jdk1.8.0_392。`;
  }
  if (info.major !== 8) {
    return `检测到 Java ${info.major}（${info.java.home}），当前 XABP 应用模板要求 JDK 8（Gradle 6.7.1 + Spring Boot 2.3.4，sourceCompatibility=1.8）。请将 javaHome 或 JAVA_HOME 指向 JDK 8。`;
  }
  return '';
}

export async function ensureJava8ForTools(config) {
  const info = await inspectJavaInfo(config);
  const failure = javaInfoFailure(info);
  if (failure) throw new Error(failure);
  return info.java;
}

async function checkJava(config) {
  const info = await inspectJavaInfo(config);
  const failure = javaInfoFailure(info);
  if (failure) return { name: 'Java（JDK 8）', status: 'fail', detail: failure };
  const firstLine = (info.text || '').split(/\r?\n/).find((l) => l.trim()) || '';
  return {
    name: 'Java（JDK 8）',
    status: 'ok',
    detail: `${firstLine.trim()}；JAVA_HOME=${info.java.home}（${info.java.source}）`,
  };
}

async function checkGradle(config) {
  let gradle;
  try {
    gradle = resolveGradle(config);
  } catch (e) {
    return { name: '本地 Gradle', status: 'fail', detail: String(e?.message ?? e) };
  }
  let java = null;
  try { java = resolveJava(config); } catch { /* Java 检查会单独报错 */ }
  const inv = gradleInvocation(gradle, ['--version'], { java });
  const res = await runCommand(inv.command, inv.args, {
    env: inv.env,
    timeoutMs: 60000,
    maxBytes: 512 * 1024,
  });
  const text = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (res.spawnError) {
    return { name: '本地 Gradle', status: 'fail', detail: `无法执行 ${gradle}：${String(res.spawnError?.message ?? res.spawnError)}` };
  }
  if (res.timedOut) {
    return { name: '本地 Gradle', status: 'fail', detail: `执行 ${gradle} --version 超时` };
  }
  if (res.code !== 0) {
    const detail = tailText(text.trim() || `退出码 ${res.code}`, 1200);
    return { name: '本地 Gradle', status: 'fail', detail: `执行 ${gradle} --version 失败（退出码 ${res.code}）：\n${detail}` };
  }
  const m = text.match(/Gradle\s+([0-9][^\s\r\n]*)/);
  const version = m ? m[1] : '';
  if (!version) {
    return { name: '本地 Gradle', status: 'fail', detail: `无法从 ${gradle} --version 输出识别 Gradle 版本：${tailText(text.trim(), 600)}` };
  }
  if (version === '6.7.1') {
    return { name: '本地 Gradle', status: 'ok', detail: `Gradle ${version}（${gradle}）` };
  }
  return { name: '本地 Gradle', status: 'warn', detail: `检测到 Gradle ${version}（${gradle}），模板推荐 Gradle 6.7.1，其他版本可能存在兼容性问题` };
}

async function checkGitTool(config) {
  try {
    const git = resolveGit(config);
    const res = await runCommand(git, ['--version'], {
      env: buildProcessEnv({}),
      timeoutMs: 15000,
      maxBytes: 64 * 1024,
    });
    if (res.spawnError) return { name: 'Git', status: 'fail', detail: `无法执行 ${git}：${String(res.spawnError?.message ?? res.spawnError)}` };
    if (res.timedOut) return { name: 'Git', status: 'fail', detail: `执行 ${git} --version 超时` };
    if (res.code !== 0) return { name: 'Git', status: 'fail', detail: `执行 ${git} --version 失败（退出码 ${res.code}）：${tailText(`${res.stderr || ''}\n${res.stdout || ''}`.trim(), 600)}` };
    return { name: 'Git', status: 'ok', detail: `${(res.stdout || '').trim() || 'git'}（${git}）` };
  } catch (e) {
    return { name: 'Git', status: 'fail', detail: String(e?.message ?? e) };
  }
}

async function checkNode(config) {
  let nodeExe;
  try { nodeExe = resolveNode(config); } catch (e) {
    return { name: 'Node.js', status: 'fail', detail: String(e?.message ?? e), nodeExe: '' };
  }
  const res = await runCommand(nodeExe, ['-v'], {
    env: buildProcessEnv({ node: nodeExe }),
    timeoutMs: 30000,
    maxBytes: 64 * 1024,
  });
  if (res.spawnError) return { name: 'Node.js', status: 'fail', detail: `无法执行 ${nodeExe}：${String(res.spawnError?.message ?? res.spawnError)}`, nodeExe };
  if (res.timedOut) return { name: 'Node.js', status: 'fail', detail: '执行 node -v 超时', nodeExe };
  if (res.code !== 0) return { name: 'Node.js', status: 'fail', detail: `执行 node -v 失败（退出码 ${res.code}）`, nodeExe };
  const ver = (res.stdout || '').trim();
  const major = Number((ver.match(/^v?(\d+)/) || [])[1] || 0);
  if (!major) return { name: 'Node.js', status: 'fail', detail: `无法识别 Node.js 版本：${ver}`, nodeExe };
  if (major < 18) {
    return { name: 'Node.js', status: 'fail', detail: `检测到 Node.js ${ver}（${nodeExe}），当前前端模板需要 Node.js 18 及以上（推荐 Node.js 20/22 LTS）`, nodeExe };
  }
  return { name: 'Node.js', status: 'ok', detail: `Node.js ${ver}（${nodeExe}）`, nodeExe };
}

async function checkNpm(config, nodeExe) {
  let npm;
  try { npm = resolveNpm(config, nodeExe); } catch (e) {
    return { name: 'npm', status: 'fail', detail: String(e?.message ?? e) };
  }
  const res = await runCommand(npm, ['-v'], {
    env: buildProcessEnv({ node: nodeExe || null }),
    timeoutMs: 30000,
    maxBytes: 64 * 1024,
  });
  if (res.spawnError) return { name: 'npm', status: 'fail', detail: `无法执行 ${npm}：${String(res.spawnError?.message ?? res.spawnError)}` };
  if (res.timedOut) return { name: 'npm', status: 'fail', detail: `执行 ${npm} -v 超时` };
  if (res.code !== 0) return { name: 'npm', status: 'fail', detail: `执行 ${npm} -v 失败（退出码 ${res.code}）：${tailText(`${res.stderr || ''}\n${res.stdout || ''}`.trim(), 600)}` };
  return { name: 'npm', status: 'ok', detail: `npm ${(res.stdout || '').trim()}（${npm}）` };
}

async function checkAppRoot(config) {
  try {
    mkdirSync(config.appsRootDir, { recursive: true });
    accessSync(config.appsRootDir, fsConstants.W_OK);
    return { name: '应用存放目录', status: 'ok', detail: `${config.appsRootDir}（可写）` };
  } catch (e) {
    return { name: '应用存放目录', status: 'fail', detail: `无法创建或写入 ${config.appsRootDir}：${String(e?.message ?? e)}` };
  }
}

async function checkNexus(config, appDir) {
  let url = config.nexusUrl;
  if (appDir) {
    const fromApp = parseNexusGradleProperties(appDir);
    if (fromApp) url = fromApp;
  }
  let check;
  try {
    check = await checkTcpForUrl(url, 80, 5000);
  } catch (e) {
    return { name: 'Maven 仓库（Nexus）', status: 'warn', detail: `检查 ${url} 失败：${String(e?.message ?? e)}` };
  }
  if (!check.parsed) {
    return { name: 'Maven 仓库（Nexus）', status: 'warn', detail: `无法解析 Maven 仓库地址：${url}` };
  }
  if (check.ok) {
    return { name: 'Maven 仓库（Nexus）', status: 'ok', detail: `TCP 可达 ${check.target}（${url}）` };
  }
  return {
    name: 'Maven 仓库（Nexus）',
    status: 'warn',
    detail: `TCP 无法连接 ${check.target}（${url}）。若本机已缓存依赖可继续编译；否则 Gradle 同步/编译可能失败`,
  };
}

async function checkDb(dbUrl) {
  const raw = String(dbUrl ?? '').trim();
  if (!raw) {
    return { name: '数据库', status: 'skip', detail: '未提供 dbUrl，跳过连通性检查（每次启动前会在对话中询问）' };
  }
  const parsed = parseJdbcUrl(raw);
  if (!parsed || !parsed.host || !parsed.port) {
    return { name: '数据库', status: 'fail', detail: `无法解析 JDBC URL：${raw}。示例：jdbc:mysql://127.0.0.1:3306/item?useUnicode=true&characterEncoding=UTF-8&useSSL=false&serverTimezone=UTC` };
  }
  const ok = await checkPortOpen(parsed.host, parsed.port, 5000);
  if (ok) return { name: '数据库', status: 'ok', detail: `TCP 可达 ${parsed.display}（${parsed.dbType}，仅检查连通性，不校验账号密码）` };
  return {
    name: '数据库',
    status: 'fail',
    detail: `TCP 无法连接 ${parsed.display}（${parsed.dbType}）。请确认数据库已启动、地址端口正确、库已创建并允许本机访问`,
  };
}

async function checkRbac(rbacAddress) {
  const raw = String(rbacAddress ?? '').trim();
  if (!raw) {
    return { name: 'RBAC 服务', status: 'skip', detail: '未提供 rbacAddress，跳过检查（开发阶段可不配置，联调/启动时建议提供）' };
  }
  const hp = parseHostPort(raw, 0);
  if (!hp) {
    return { name: 'RBAC 服务', status: 'warn', detail: `无法解析 rbacAddress：${raw}。应为 host:port，例如 127.0.0.1:8083` };
  }
  const ok = await checkPortOpen(hp.host, hp.port, 4000);
  if (ok) return { name: 'RBAC 服务', status: 'ok', detail: `TCP 可达 ${hp.host}:${hp.port}` };
  return {
    name: 'RBAC 服务',
    status: 'warn',
    detail: `TCP 无法连接 ${hp.host}:${hp.port}。RBAC_ADDRESS 为启动环境变量；若未启动中台/联调环境，仅在使用用户权限相关接口时可能受影响`,
  };
}

const STATUS_MARK = {
  ok: '✅ 通过',
  warn: '⚠️ 警告',
  fail: '❌ 失败',
  skip: '⏭️ 跳过',
};

export async function checkEnv(args = {}) {
  const config = getConfig();
  let appDir = '';
  let appId = '';
  if (args.appId) {
    const app = requireApp(config, args.appId);
    appDir = app.appDir;
    appId = app.appId;
  }

  let templateUrl;
  try { templateUrl = validateTemplateRepoUrl(config.templateRepoUrl); } catch (e) {
    const checks = [{ name: '模板仓库', status: 'fail', detail: String(e?.message ?? e) }];
    return `❌ 环境检查未通过：1 项失败\n\n${checks.map((c) => `${STATUS_MARK[c.status]} ${c.name}：${c.detail}`).join('\n')}`;
  }

  const javaPromise = checkJava(config);
  const gradlePromise = checkGradle(config);
  const gitPromise = checkGitTool(config);
  const templatePromise = checkTemplateRepo(config).then(
    (r) => ({ name: '模板仓库', status: 'ok', detail: `${templateUrl} 可达（${r.detail}）` }),
    (e) => ({ name: '模板仓库', status: 'fail', detail: `${templateUrl} 不可达：${truncateText(String(e?.message ?? e), 1500)}` }),
  );
  const nodePromise = checkNode(config);
  const appRootPromise = checkAppRoot(config);
  const nexusPromise = checkNexus(config, appDir);
  const dbPromise = checkDb(args.dbUrl);
  const rbacPromise = checkRbac(args.rbacAddress);
  const npmPromise = nodePromise.then((node) => checkNpm(config, node.nodeExe || ''));

  const [template, git, java, gradle, node, npm, appRoot, nexus, db, rbac] = await Promise.all([
    templatePromise, gitPromise, javaPromise, gradlePromise, nodePromise, npmPromise, appRootPromise, nexusPromise, dbPromise, rbacPromise,
  ]);

  const checks = [template, git, java, gradle, node, npm, appRoot, nexus, db, rbac];
  const failed = checks.filter((c) => c.status === 'fail').length;
  const warned = checks.filter((c) => c.status === 'warn').length;
  const lines = [];
  if (failed) {
    lines.push(`❌ 环境检查未通过：${failed} 项失败${warned ? `，${warned} 项警告` : ''}`);
  } else if (warned) {
    lines.push(`⚠️ 环境检查基本通过：0 项失败，${warned} 项警告`);
  } else {
    lines.push('✅ 环境检查通过：所有已检查项均正常');
  }
  lines.push('');
  if (appId) lines.push(`检查对象应用：${appId}（${appDir}）`, '');
  for (const c of checks) {
    lines.push(`${STATUS_MARK[c.status] || c.status} ${c.name}：${c.detail}`);
  }
  lines.push('');
  if (failed) {
    lines.push('建议先修复所有「失败」项，再调用 lowcode_build_app 编译、lowcode_start_app 启动。');
  } else {
    lines.push('可以继续调用 lowcode_build_app 编译/构建；启动前会再次在对话中询问数据库连接信息和 RBAC_ADDRESS（不会保存到插件配置）。');
  }
  lines.push('说明：环境检查只校验可执行文件版本、模板仓库可达性与 TCP 连通性，不校验数据库/RBAC 账号密码。');
  return lines.join('\n');
}

/* ---------------- 运行时 classpath ---------------- */

function classpathCacheFile(config, appId) {
  return join(config.dataDir, 'classpath', `${appId}.json`);
}

export function readClasspathCache(config, appId, appDir) {
  try {
    const parsed = JSON.parse(readFileSync(classpathCacheFile(config, appId), 'utf8'));
    if (parsed && parsed.appDir === appDir && typeof parsed.classpath === 'string' && parsed.classpath.trim()) {
      return parsed.classpath.trim();
    }
  } catch { /* ignore */ }
  return '';
}

function parseClasspathOutput(stdout) {
  const begin = stdout.indexOf(CP_BEGIN);
  const end = stdout.indexOf(CP_END, begin + CP_BEGIN.length);
  if (begin < 0 || end < 0) return '';
  const cp = stdout.slice(begin + CP_BEGIN.length, end).trim();
  return cp && !cp.includes('\n') ? cp : '';
}

export async function resolveBackendClasspath(config, appId, appDir, options = {}) {
  if (!existsFile(INIT_SCRIPT_PATH)) throw new Error(`插件文件缺失：${INIT_SCRIPT_PATH}`);
  const gradle = options.gradle || resolveGradle(config);
  const java = options.java || await ensureJava8ForTools(config);
  const args = ['-q', '-I', INIT_SCRIPT_PATH, ':business-basic-core-server:sbotPrintRuntimeClasspath', '--console=plain'];
  const inv = gradleInvocation(gradle, args, { java });
  const res = await runCommand(inv.command, inv.args, {
    cwd: appDir,
    env: inv.env,
    timeoutMs: Math.min(config.commandTimeoutMs, 300000),
    maxBytes: 4 * 1024 * 1024,
  });
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  if (res.spawnError) throw new Error(`无法执行 Gradle（${gradle}）：${String(res.spawnError?.message ?? res.spawnError)}`);
  if (res.timedOut) throw new Error('解析后端运行时类路径超时（Gradle printRuntimeClasspath）');
  if (res.code !== 0) {
    throw new Error(`解析后端运行时类路径失败（退出码 ${res.code}）：\n${tailText(combined.trim(), 3000)}`);
  }
  const cp = parseClasspathOutput(res.stdout || '');
  if (!cp) {
    throw new Error(`Gradle 没有返回运行时类路径标记（${CP_BEGIN}/${CP_END}）。可能是模板 build.gradle 结构变化或 init 脚本不兼容。\n${tailText(combined.trim(), 3000)}`);
  }
  mkdirSync(dirname(classpathCacheFile(config, appId)), { recursive: true });
  writeFileSync(
    classpathCacheFile(config, appId),
    `${JSON.stringify({ appId, appDir, classpath: cp, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    'utf8',
  );
  return cp;
}

/* ---------------- 构建 ---------------- */

function commandFailure(res, label) {
  if (res.spawnError) return `无法执行${label}：${String(res.spawnError?.message ?? res.spawnError)}`;
  if (res.timedOut) return `${label}超时（${formatDuration(res.durationMs)}），已终止进程。可调大 commandTimeoutMs，或检查网络/Maven 仓库/依赖安装源`;
  return `${label}失败（退出码 ${res.code ?? '未知'}）`;
}

function outputOf(res) {
  return `${res.stdout || ''}\n${res.stderr || ''}`.replace(/\r\n/g, '\n').trim();
}

async function buildBackendSteps(config, appId, appDir, steps) {
  let gradle;
  let java;
  try {
    gradle = resolveGradle(config);
    java = await ensureJava8ForTools(config);
  } catch (e) {
    steps.push({ label: '后端编译（Gradle）', ok: false, error: String(e?.message ?? e), output: '' });
    return;
  }
  const compileArgs = [':business-basic-core-server:classes', '--console=plain'];
  const inv = gradleInvocation(gradle, compileArgs, { java });
  const res = await runCommand(inv.command, inv.args, {
    cwd: appDir,
    env: inv.env,
    timeoutMs: config.commandTimeoutMs,
    maxBytes: 4 * 1024 * 1024,
  });
  const ok = !res.spawnError && !res.timedOut && res.code === 0;
  steps.push({
    label: `后端编译（Gradle ${compileArgs.slice(0, 1).join(' ')}）`,
    ok,
    durationMs: res.durationMs,
    error: ok ? '' : commandFailure(res, 'Gradle 编译'),
    output: ok ? '' : outputOf(res),
  });
  if (!ok) return;

  const started = Date.now();
  try {
    await resolveBackendClasspath(config, appId, appDir, { gradle, java });
    steps.push({ label: '解析并缓存后端运行时类路径', ok: true, durationMs: Date.now() - started, error: '', output: '' });
  } catch (e) {
    steps.push({ label: '解析并缓存后端运行时类路径', ok: false, error: String(e?.message ?? e), output: '' });
  }
}

async function runNpmCommand(config, phase, npm, npmArgs, cwd, env, nodeExe = '') {
  if (!existsDir(cwd)) throw new Error(`前端模板目录不存在：${cwd}`);
  const inv = npmInvocation(npm, nodeExe, npmArgs);
  const res = await runCommand(inv.command, inv.args, {
    cwd,
    env,
    timeoutMs: config.commandTimeoutMs,
    maxBytes: 4 * 1024 * 1024,
  });
  const ok = !res.spawnError && !res.timedOut && res.code === 0;
  return {
    label: `前端${phase}（npm ${npmArgs.filter((a) => a !== '--no-audit' && a !== '--no-fund' && a !== '--legacy-peer-deps').join(' ')}）`,
    ok,
    durationMs: res.durationMs,
    error: ok ? '' : commandFailure(res, `npm ${phase}`),
    output: ok ? '' : outputOf(res),
    res,
  };
}

async function buildFrontendSteps(config, appDir, meta, steps) {
  let npm;
  let nodeExe = '';
  try {
    nodeExe = resolveNode(config);
    npm = resolveNpm(config, nodeExe);
  } catch (e) {
    steps.push({ label: '前端构建（npm）', ok: false, error: String(e?.message ?? e), output: '' });
    return;
  }
  const cwd = join(appDir, frontendDirName(meta.frontend));
  const env = buildProcessEnv({ node: nodeExe });

  const installArgs = ['install', '--no-audit', '--no-fund'];
  let install = await runNpmCommand(config, '依赖安装', npm, installArgs, cwd, env, nodeExe);
  // npm 7+ 对部分模板依赖可能报 ERESOLVE peer 冲突，自动用 --legacy-peer-deps 重试一次
  if (!install.ok && !install.res?.timedOut && !install.res?.spawnError && /ERESOLVE|peer dep|peerDependencies/i.test(install.output || '')) {
    const retry = await runNpmCommand(config, '依赖安装（兼容 peer 依赖）', npm, [...installArgs, '--legacy-peer-deps'], cwd, env, nodeExe);
    if (retry.ok) {
      retry.label = '前端依赖安装（npm install --legacy-peer-deps，首次因 peer 依赖冲突重试成功）';
      install = retry;
    } else {
      // 报告重试后的完整错误，同时说明首次错误
      install = retry;
      install.output = `首次 npm install 因 peer 依赖冲突失败，使用 --legacy-peer-deps 重试仍失败。\n${retry.output}`;
    }
  }
  steps.push({ label: install.label, ok: install.ok, durationMs: install.durationMs, error: install.error, output: install.output });
  if (!install.ok) return;

  const build = await runNpmCommand(config, '构建', npm, ['run', 'build'], cwd, env, nodeExe);
  steps.push({ label: build.label, ok: build.ok, durationMs: build.durationMs, error: build.error, output: build.output });
}

export async function buildApp(args = {}) {
  const config = getConfig();
  const app = requireApp(config, args.appId ?? args.app_id);
  const meta = app.meta;
  const targetRaw = String(args.target ?? 'all').trim().toLowerCase();
  if (!['all', 'backend', 'frontend'].includes(targetRaw)) {
    throw new Error(`target 参数不合法：${args.target}。可选：all（前后端都编译）、backend（仅后端）、frontend（仅前端构建）。`);
  }
  const wantBackend = targetRaw === 'all' || targetRaw === 'backend';
  const wantFrontend = targetRaw === 'all' || targetRaw === 'frontend';
  if (wantBackend && meta.backend !== 'java') {
    throw new Error(`应用 ${app.appId} 未包含 Java 后端目录，无法执行后端编译。`);
  }
  if (wantFrontend && !meta.frontend) {
    throw new Error(`应用 ${app.appId} 未包含前端目录，无法执行前端构建。`);
  }

  const steps = [];
  if (wantBackend) await buildBackendSteps(config, app.appId, app.appDir, steps);
  if (wantFrontend) await buildFrontendSteps(config, app.appDir, meta, steps);

  const failed = steps.filter((s) => !s.ok);
  const lines = [];
  lines.push(failed.length ? `❌ 编译/构建未全部成功（${failed.length}/${steps.length} 项失败）` : '✅ 编译/构建完成');
  lines.push('');
  lines.push(`- 应用：${meta.title || app.appId}（${app.appId}）`);
  lines.push(`- 本地代码路径：${app.appDir}`);
  lines.push(`- 编译目标：${targetRaw}`);
  lines.push('');
  const maxOut = Math.min(config.maxOutputChars, 8000);
  for (const s of steps) {
    if (s.ok) {
      lines.push(`✅ ${s.label}：成功（${formatDuration(s.durationMs || 0)}）`);
    } else {
      lines.push(`❌ ${s.label}：${s.error || '失败'}（耗时 ${formatDuration(s.durationMs || 0)}）`);
      if (s.output) {
        lines.push('--- 错误输出（末尾片段） ---');
        lines.push(tailText(s.output, maxOut));
        lines.push('--- 输出结束 ---');
      }
    }
  }
  lines.push('');
  if (failed.length) {
    lines.push('排查建议：');
    lines.push('- 后端失败：确认 javaHome/java_version 为 JDK 8、gradlePath 指向 Gradle 6.7.1，且能访问模板 gradle.properties 中的 NEXUS_URL；网络代理/私有仓库证书问题也会导致依赖下载失败。');
    lines.push('- 前端失败：确认 Node.js 18+ 与 npm 可用、npm registry 可达、前端目录与 package.json 完整；依赖安装网络失败可重试 lowcode_build_app。');
    lines.push('- 完整输出可能因长度被截断；可查看 IDEA 或手动在对应目录执行 Gradle/npm 命令复现。');
  } else {
    lines.push('下一步：调用 lowcode_start_app 启动应用。每次启动都需要在对话中提供数据库连接信息（DB_URL / DB_USER / DB_PASSWORD 等）与 RBAC_ADDRESS，插件不会保存这些凭据。');
  }
  const report = lines.join('\n');
  if (failed.length) throw new Error(report);
  return report;
}
