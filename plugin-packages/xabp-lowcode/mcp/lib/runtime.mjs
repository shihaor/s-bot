/**
 * XABP 低代码应用：后台启动、停止、状态、日志。
 * 数据库账号密码只通过本次启动的环境变量传给后端进程，不写入状态文件/日志/插件配置。
 */
import { join } from 'node:path';
import {
  BACKEND_MAIN_CLASS,
  CORE_SERVER_DIR,
  buildProcessEnv,
  checkPortOpen,
  clampInt,
  existsDir,
  existsFile,
  formatDuration,
  frontendDirName,
  getConfig,
  isPidAlive,
  isStateEntryAlive,
  listApps,
  normalizeAppId,
  npmInvocation,
  parseBool,
  parseJdbcUrl,
  prepareLogFile,
  readState,
  requireApp,
  resolveNpm,
  resolveNode,
  signalProcessTree,
  sleep,
  spawnBackground,
  tailFileLines,
  waitForPidExit,
  waitForPort,
  writeState,
} from './core.mjs';
import { ensureJava8ForTools, readClasspathCache, resolveBackendClasspath } from './build.mjs';

function backendLogPath(config, appId) {
  return join(config.dataDir, 'logs', `${appId}-backend.log`);
}

function frontendLogPath(config, appId) {
  return join(config.dataDir, 'logs', `${appId}-frontend.log`);
}

async function killAndWait(pid, timeoutMs = 5000) {
  if (!isPidAlive(pid)) return true;
  signalProcessTree(pid, 'SIGKILL');
  return waitForPidExit(pid, timeoutMs);
}

async function stopPidQuietly(pid) {
  try {
    if (isPidAlive(pid)) {
      signalProcessTree(pid, 'SIGKILL');
      await waitForPidExit(pid, 4000);
    }
  } catch { /* ignore */ }
}

function validateBackendStartArgs(args) {
  const dbUrl = String(args.dbUrl ?? '').trim();
  if (!dbUrl) {
    throw new Error('启动后端需要在对话中提供数据库连接：缺少 dbUrl（完整 JDBC URL，例如 jdbc:mysql://127.0.0.1:3306/item?useUnicode=true&characterEncoding=UTF-8&useSSL=false&serverTimezone=UTC&allowPublicKeyRetrieval=true）。');
  }
  if (!/^jdbc:/i.test(dbUrl) || /[\r\n\0]/.test(dbUrl)) {
    throw new Error('dbUrl 格式不正确：必须是以 jdbc: 开头的 JDBC URL，且不能包含换行或空字符。');
  }
  const dbUser = String(args.dbUser ?? '').trim();
  if (!dbUser) throw new Error('启动后端缺少数据库用户名 dbUser，请在对话中提供。');
  if (/[\r\n\0]/.test(dbUser)) throw new Error('dbUser 不能包含换行或空字符。');
  if (args.dbPassword === undefined || args.dbPassword === null) {
    throw new Error('启动后端缺少数据库密码 dbPassword；请在对话中提供（如果数据库无密码，可显式传入空字符串）。');
  }
  const dbPassword = String(args.dbPassword);
  if (/[\0\r\n]/.test(dbPassword)) throw new Error('dbPassword 不能包含换行或空字符。');
  const dbDialect = String(args.dbDialect ?? '').trim() || 'org.hibernate.dialect.MySQL8Dialect';
  const dbDriver = String(args.dbDriver ?? '').trim() || 'com.mysql.cj.jdbc.Driver';
  if (/[\r\n\0]/.test(dbDialect) || /[\r\n\0]/.test(dbDriver)) throw new Error('dbDialect / dbDriver 不能包含换行或空字符。');
  let rbacAddress = String(args.rbacAddress ?? '').trim();
  rbacAddress = rbacAddress.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (/[\r\n\0]/.test(rbacAddress)) throw new Error('rbacAddress 不能包含换行或空字符。');
  return { dbUrl, dbUser, dbPassword, dbDialect, dbDriver, rbacAddress };
}

export async function startApp(args = {}) {
  const config = getConfig();
  const app = requireApp(config, args.appId ?? args.app_id);
  const { appId, appDir, meta } = app;

  const backendFlag = parseBool(args.backend, true);
  const frontendFlag = parseBool(args.frontend, true);
  const startBackend = backendFlag && meta.backend === 'java';
  const startFrontend = frontendFlag && !!meta.frontend;
  if (backendFlag && meta.backend !== 'java') throw new Error(`应用 ${appId} 不包含 Java 后端，无法启动后端。`);
  if (frontendFlag && !meta.frontend) throw new Error(`应用 ${appId} 不包含前端模板目录，无法启动前端。`);
  if (!startBackend && !startFrontend) throw new Error('未选择任何要启动的服务：请在调用时至少保留 backend 或 frontend 之一为 true。');
  if (startBackend && startFrontend && config.backendPort === config.frontendPort) {
    throw new Error(`后端端口与前端端口配置相同（${config.backendPort}），无法同时启动。请检查插件配置 backendPort / frontendPort。`);
  }

  const state = readState(config, appId);
  if (startBackend && isStateEntryAlive(state.backend)) {
    throw new Error(`后端已在运行（PID ${state.backend.pid}，地址 ${state.backend.url || `http://127.0.0.1:${config.backendPort}`}）。如需重启，请先调用 lowcode_stop_app 停止。`);
  }
  if (startFrontend && isStateEntryAlive(state.frontend)) {
    throw new Error(`前端已在运行（PID ${state.frontend.pid}，地址 ${state.frontend.url || `http://127.0.0.1:${config.frontendPort}/`}）。如需重启，请先调用 lowcode_stop_app 停止。`);
  }
  if (startBackend && state.backend && !isStateEntryAlive(state.backend)) state.backend = null;
  if (startFrontend && state.frontend && !isStateEntryAlive(state.frontend)) state.frontend = null;

  if (startBackend && await checkPortOpen('127.0.0.1', config.backendPort, 1500)) {
    throw new Error(`后端端口 ${config.backendPort} 已被其他进程占用，无法启动。请释放该端口，或确认没有其他实例在运行后再试。`);
  }
  if (startFrontend && await checkPortOpen('127.0.0.1', config.frontendPort, 1500)) {
    throw new Error(`前端端口 ${config.frontendPort} 已被其他进程占用，无法启动。请释放该端口（模板 vite 默认 strictPort=true，不会自动换端口），或停止占用进程后再试。`);
  }

  let backendParams = null;
  let java = null;
  let classpath = '';
  let npm = '';
  let nodeExe = '';
  let frontendDir = '';

  if (startBackend) {
    backendParams = validateBackendStartArgs(args);
    java = await ensureJava8ForTools(config);
    const mainClassFile = join(
      appDir, CORE_SERVER_DIR, 'build', 'classes', 'java', 'main',
      ...BACKEND_MAIN_CLASS.split('.').slice(0, -1),
      `${BACKEND_MAIN_CLASS.split('.').pop()}.class`,
    );
    if (!existsFile(mainClassFile)) {
      throw new Error(`后端尚未编译（未找到 ${BACKEND_MAIN_CLASS}.class）。请先调用 lowcode_build_app（appId=${appId}，target=backend 或 all），再启动应用。`);
    }
    classpath = readClasspathCache(config, appId, appDir);
    if (!classpath) {
      classpath = await resolveBackendClasspath(config, appId, appDir, { java });
    }
  }

  if (startFrontend) {
    frontendDir = join(appDir, frontendDirName(meta.frontend));
    if (!existsDir(frontendDir)) throw new Error(`前端模板目录不存在：${frontendDir}`);
    if (!existsDir(join(frontendDir, 'node_modules'))) {
      throw new Error(`前端依赖尚未安装（缺少 ${join(frontendDir, 'node_modules')}）。请先调用 lowcode_build_app（appId=${appId}，target=frontend 或 all），再启动应用。`);
    }
    nodeExe = resolveNode(config);
    npm = resolveNpm(config, nodeExe);
  }

  let backendPid = 0;
  let frontendPid = 0;
  const backendStartedAt = new Date().toISOString();
  const frontendStartedAt = new Date().toISOString();
  const logBackend = backendLogPath(config, appId);
  const logFrontend = frontendLogPath(config, appId);

  try {
    if (startBackend) {
      prepareLogFile(logBackend, `后端启动 ${meta.title || appId}（${appId}）`);
      const env = buildProcessEnv({
        java,
        extra: {
          DB_DIALECT: backendParams.dbDialect,
          DB_DRIVER: backendParams.dbDriver,
          DB_URL: backendParams.dbUrl,
          DB_USER: backendParams.dbUser,
          DB_PASSWORD: backendParams.dbPassword,
          RBAC_ADDRESS: backendParams.rbacAddress,
          SERVER_PORT: String(config.backendPort),
        },
      });
      let spawned;
      try {
        spawned = await spawnBackground(java.exe, ['-cp', classpath, BACKEND_MAIN_CLASS], {
          cwd: appDir,
          env,
          logPath: logBackend,
        });
      } catch (e) {
        throw new Error(`无法启动后端 Java 进程（${java.exe}）：${String(e?.message ?? e)}\n日志文件：${logBackend}`);
      }
      backendPid = spawned.pid;
      const wait = await waitForPort('127.0.0.1', config.backendPort, {
        timeoutMs: config.startWaitMs,
        isAlive: () => isPidAlive(backendPid),
      });
      if (!wait.ok) {
        const logTail = tailFileLines(logBackend, 70);
        const wasAlive = isPidAlive(backendPid);
        if (wasAlive) await stopPidQuietly(backendPid);
        backendPid = 0;
        const reason = wait.exited
          ? '后端 Java 进程已退出'
          : `等待后端端口 ${config.backendPort} 就绪超时（${formatDuration(config.startWaitMs)}）`;
        const dbInfo = parseJdbcUrl(backendParams.dbUrl);
        throw new Error(
          `后端启动失败：${reason}。\n数据库目标：${dbInfo ? dbInfo.display : '(无法解析 dbUrl)'}\n日志文件：${logBackend}\n` +
          `--- 日志末尾 ---\n${logTail || '(暂无日志输出)'}\n--- 日志结束 ---\n` +
          '常见原因：数据库地址/端口/库名错误、数据库未启动或未创建、数据库账号密码错误、数据库不允许本机访问、JDK 版本不符、端口被占用、缺少 RBAC_ADDRESS 等。\n' +
          '修复后可重新调用 lowcode_start_app（数据库信息每次都需在对话中提供）。',
        );
      }
      state.backend = {
        pid: backendPid,
        port: config.backendPort,
        host: '127.0.0.1',
        url: `http://127.0.0.1:${config.backendPort}`,
        logPath: logBackend,
        cwd: appDir,
        startedAt: backendStartedAt,
        command: BACKEND_MAIN_CLASS,
      };
      writeState(config, appId, state);
    }

    if (startFrontend) {
      prepareLogFile(logFrontend, `前端启动 ${meta.title || appId}（${appId}，${meta.frontendName}）`);
      const env = buildProcessEnv({ node: nodeExe });
      const inv = npmInvocation(npm, nodeExe, ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(config.frontendPort)]);
      let spawned;
      try {
        spawned = await spawnBackground(inv.command, inv.args, { cwd: frontendDir, env, logPath: logFrontend });
      } catch (e) {
        throw new Error(`无法启动前端 npm 进程（${npm}）：${String(e?.message ?? e)}\n日志文件：${logFrontend}`);
      }
      frontendPid = spawned.pid;
      const wait = await waitForPort('127.0.0.1', config.frontendPort, {
        timeoutMs: config.startWaitMs,
        isAlive: () => isPidAlive(frontendPid),
      });
      if (!wait.ok) {
        const logTail = tailFileLines(logFrontend, 70);
        const wasAlive = isPidAlive(frontendPid);
        if (wasAlive) await stopPidQuietly(frontendPid);
        frontendPid = 0;
        const reason = wait.exited
          ? '前端 npm/vite 进程已退出'
          : `等待前端端口 ${config.frontendPort} 就绪超时（${formatDuration(config.startWaitMs)}）`;
        throw new Error(
          `前端启动失败：${reason}。\n日志文件：${logFrontend}\n` +
          `--- 日志末尾 ---\n${logTail || '(暂无日志输出)'}\n--- 日志结束 ---\n` +
          '常见原因：未执行 npm install 或依赖不完整、Node.js 版本过低、端口被占用、vite.config.ts 配置错误、npm registry 不可达。',
        );
      }
      state.frontend = {
        pid: frontendPid,
        port: config.frontendPort,
        host: '127.0.0.1',
        url: `http://127.0.0.1:${config.frontendPort}/`,
        logPath: logFrontend,
        cwd: frontendDir,
        startedAt: frontendStartedAt,
        command: 'npm run dev',
        framework: meta.frontend,
      };
      writeState(config, appId, state);
    }
  } catch (e) {
    // 原子回滚本次启动已经拉起的进程，避免只启动了一半；不影响本次未参与启动的已有服务
    if (startFrontend && (frontendPid || state.frontend)) {
      if (frontendPid) {
        await stopPidQuietly(frontendPid);
        frontendPid = 0;
      }
      state.frontend = null;
    }
    if (startBackend && (backendPid || state.backend)) {
      const pid = backendPid || Number(state.backend?.pid);
      if (pid) await stopPidQuietly(pid);
      state.backend = null;
      backendPid = 0;
    }
    try { writeState(config, appId, state); } catch { /* ignore */ }
    throw e;
  }

  const lines = [];
  lines.push('✅ 应用启动成功');
  lines.push('');
  lines.push(`- 应用：${meta.title || appId}（${appId}）`);
  lines.push(`- 本地代码路径：${appDir}`);
  if (state.backend) {
    lines.push(`- 后端服务：运行中，PID ${state.backend.pid}，地址 http://127.0.0.1:${config.backendPort}`);
    lines.push(`  日志文件：${logBackend}`);
    const dbInfo = backendParams ? parseJdbcUrl(backendParams.dbUrl) : null;
    if (dbInfo) lines.push(`  数据库目标：${dbInfo.display}（${dbInfo.dbType}）`);
    lines.push(`  RBAC_ADDRESS：${backendParams?.rbacAddress || '(未提供/空)'}`);
  } else {
    lines.push('- 后端服务：本次未启动');
  }
  if (state.frontend) {
    lines.push(`- 前端服务：运行中，PID ${state.frontend.pid}，访问地址 ${state.frontend.url}`);
    lines.push(`  前端目录：${state.frontend.cwd}`);
    lines.push(`  日志文件：${logFrontend}`);
    if (state.backend && config.backendPort !== 8090) {
      lines.push(`  注意：后端端口配置为 ${config.backendPort}，请确认前端 .env.development 的 VITE_SERVER_BASE_API 已同步修改（默认 127.0.0.1:8090）。`);
    }
  } else {
    lines.push('- 前端服务：本次未启动');
  }
  lines.push('');
  lines.push('安全说明：数据库账号、密码和 RBAC_ADDRESS 仅注入本次后端进程的环境变量，没有写入插件配置、应用代码或状态文件。');
  lines.push('常用操作：lowcode_status 查看状态；lowcode_logs 查看日志；lowcode_stop_app 停止服务。');
  lines.push('提示：首次启动 Spring Boot 可能需要初始化数据库表结构（JPA ddl-auto=update），请结合日志确认启动完成。');
  return lines.join('\n');
}

export async function stopApp(args = {}) {
  const config = getConfig();
  const appId = normalizeAppId(args.appId ?? args.app_id);
  const target = String(args.target ?? 'all').trim().toLowerCase();
  if (!['all', 'backend', 'frontend'].includes(target)) {
    throw new Error(`target 参数不合法：${args.target}。可选：all、backend、frontend。`);
  }
  const state = readState(config, appId);
  const lines = [`停止应用服务：${appId}`, ''];
  let changed = false;
  let failed = false;

  for (const key of ['backend', 'frontend']) {
    if (target !== 'all' && target !== key) continue;
    const label = key === 'backend' ? '后端' : '前端';
    const entry = state[key];
    if (!entry || !entry.pid) {
      lines.push(`- ${label}：未记录运行中的进程`);
      continue;
    }
    const pid = Number(entry.pid);
    if (!isPidAlive(pid)) {
      lines.push(`- ${label}：进程已不在运行（PID ${pid}），已清理过期状态`);
      state[key] = null;
      changed = true;
      continue;
    }
    signalProcessTree(pid, 'SIGKILL');
    const exited = await waitForPidExit(pid, 5000);
    if (exited) {
      lines.push(`- ${label}：已停止（PID ${pid}）`);
      const port = Number(entry.port);
      if (port) {
        // 进程退出后端口可能晚几百毫秒才释放，短暂等待以便调用方立即检查端口/重启
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && await checkPortOpen('127.0.0.1', port, 200)) await sleep(120);
        if (await checkPortOpen('127.0.0.1', port, 200)) {
          lines.push(`- ${label}：进程已结束（PID ${pid}），但端口 ${port} 仍在监听，可能还有未结束的子进程或其他程序占用该端口，请手动检查`);
        }
      }
      state[key] = null;
      changed = true;
    } else {
      lines.push(`- ${label}：停止失败（PID ${pid} 仍存在），可能需要管理员权限；请手动结束该进程后重试`);
      failed = true;
    }
  }

  if (changed) writeState(config, appId, state);
  lines.push('');
  if (failed) {
    lines.push('部分服务未能停止，请根据上方提示处理。');
    throw new Error(lines.join('\n'));
  }
  lines.push('停止操作完成。');
  return lines.join('\n');
}

async function describeEntry(entry, fallbackPort) {
  if (!entry) return '未启动';
  const pid = Number(entry.pid);
  const port = Number(entry.port) || fallbackPort;
  if (!isStateEntryAlive(entry)) {
    return `未运行（上次记录 PID ${pid} 已退出；状态文件会在下次启动/停止时清理）`;
  }
  const listening = await checkPortOpen('127.0.0.1', port, 1200);
  if (listening) {
    return `运行中，PID ${pid}，端口 ${port} 正在监听，地址 ${entry.url || `http://127.0.0.1:${port}`}，启动时间 ${entry.startedAt || '未知'}`;
  }
  return `进程存活但端口 ${port} 尚未监听，PID ${pid}（可能仍在启动中），请查看日志 ${entry.logPath || ''}`;
}

export async function statusApp(args = {}) {
  const config = getConfig();
  const lines = [];
  if (args.appId) {
    const app = requireApp(config, args.appId);
    const { appId, appDir, meta } = app;
    const state = readState(config, appId);
    lines.push(`应用状态：${meta.title || appId}（${appId}）`);
    lines.push(`本地代码路径：${appDir}`);
    lines.push(`架构：前端 ${meta.frontendName || '无'} / 后端 ${meta.backendName || '无'}`);
    lines.push(`后端：${meta.backend ? await describeEntry(state.backend, config.backendPort) : '该应用不包含后端'}`);
    if (meta.backend) lines.push(`  日志：${state.backend?.logPath || backendLogPath(config, appId)}`);
    lines.push(`前端：${meta.frontend ? await describeEntry(state.frontend, config.frontendPort) : '该应用不包含前端'}`);
    if (meta.frontend) lines.push(`  日志：${state.frontend?.logPath || frontendLogPath(config, appId)}`);
    return lines.join('\n');
  }

  const apps = listApps(config);
  if (!apps.length) {
    return `应用存放根目录 ${config.appsRootDir} 下还没有低代码应用。`;
  }
  lines.push(`应用状态总览（存放根目录：${config.appsRootDir}）`);
  lines.push('');
  for (const app of apps) {
    const state = readState(config, app.appId);
    const backendText = app.backend ? await describeEntry(state.backend, config.backendPort) : '无后端';
    const frontendText = app.frontend ? await describeEntry(state.frontend, config.frontendPort) : '无前端';
    lines.push(`- ${app.appId}（${app.title || '未命名'}）`);
    lines.push(`  后端：${backendText}`);
    lines.push(`  前端：${frontendText}`);
  }
  return lines.join('\n');
}

export function logsApp(args = {}) {
  const config = getConfig();
  const appId = normalizeAppId(args.appId ?? args.app_id);
  const target = String(args.target ?? 'all').trim().toLowerCase();
  if (!['all', 'backend', 'frontend'].includes(target)) {
    throw new Error(`target 参数不合法：${args.target}。可选：all、backend、frontend。`);
  }
  const maxLines = clampInt(args.lines, 80, 1, 500);
  const state = readState(config, appId);
  const parts = [`应用日志：${appId}（每个日志最多显示末尾 ${maxLines} 行）`, ''];
  for (const key of ['backend', 'frontend']) {
    if (target !== 'all' && target !== key) continue;
    const label = key === 'backend' ? '后端' : '前端';
    const logPath = state[key]?.logPath || (key === 'backend' ? backendLogPath(config, appId) : frontendLogPath(config, appId));
    if (!existsFile(logPath)) {
      parts.push(`--- ${label}日志：${logPath} ---`);
      parts.push('(尚无日志文件，服务可能还未启动过)');
      parts.push('');
      continue;
    }
    const content = tailFileLines(logPath, maxLines);
    parts.push(`--- ${label}日志：${logPath} ---`);
    parts.push(content || '(日志文件为空)');
    parts.push('');
  }
  const text = parts.join('\n');
  return text.length > config.maxOutputChars ? text.slice(text.length - config.maxOutputChars) : text;
}
