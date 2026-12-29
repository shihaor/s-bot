/**
 * XABP 低代码应用：模板拉取、应用创建、目录裁剪、settings.gradle / gradle.properties 改写。
 */
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import {
  BASE_ALLOWED_DIRS,
  CORE_SERVER_DIR,
  BACKEND_MAIN_CLASS,
  appDirFor,
  existsDir,
  existsFile,
  expandHome,
  formatDuration,
  frontendDirName,
  getConfig,
  listApps,
  mergeEnv,
  normalizeAppId,
  normalizeDescription,
  normalizeTitle,
  readUtf8,
  redactSecrets,
  requireApp,
  resolveArchitecture,
  resolveGit,
  runCommand,
  tailText,
} from './core.mjs';

function buildAuth(config) {
  const prefix = [];
  const secrets = [];
  if (config.gitUsername || config.gitPassword) {
    const token = Buffer.from(`${config.gitUsername}:${config.gitPassword}`, 'utf8').toString('base64');
    prefix.push('-c', `http.extraHeader=Authorization: Basic ${token}`);
    secrets.push(token, config.gitPassword);
  }
  return { prefix, secrets };
}

export async function runGit(config, args, options = {}) {
  const git = resolveGit(config);
  const auth = buildAuth(config);
  const env = mergeEnv(process.env, {
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'Never',
  });
  const res = await runCommand(git, [...auth.prefix, ...args], {
    cwd: options.cwd,
    env,
    timeoutMs: options.timeoutMs ?? config.gitTimeoutMs,
    maxBytes: options.maxBytes,
  });
  res.stdout = redactSecrets(res.stdout, auth.secrets);
  res.stderr = redactSecrets(res.stderr, auth.secrets);
  return res;
}

function gitFailureText(res, action) {
  if (res.spawnError) {
    const msg = String(res.spawnError?.message ?? res.spawnError);
    const hint = /ENOENT|EACCES|EPERM/i.test(msg)
      ? '请检查 gitPath 配置与 Git 是否已安装且可执行。'
      : '请检查 Git 配置。';
    return `无法执行 Git（${action}）：${msg}。${hint}`;
  }
  if (res.timedOut) {
    return `${action}超时（${formatDuration(res.durationMs)}），已终止 Git 进程。请检查模板仓库地址、内网/VPN 连接、账号密码或 gitTimeoutMs 配置。`;
  }
  const detail = `${res.stderr || ''}\n${res.stdout || ''}`.trim();
  return `${action}失败（退出码 ${res.code ?? '未知'}）：\n${tailText(detail || '(Git 没有输出错误信息)', 4000)}`;
}

export function validateTemplateRepoUrl(url) {
  const s = String(url ?? '').trim();
  if (!s) throw new Error('模板仓库地址为空，请检查插件配置 templateRepoUrl。');
  if (/[\r\n\0]/.test(s)) throw new Error('模板仓库地址包含非法换行/空字符。');
  if (s.startsWith('-')) throw new Error('模板仓库地址不能以 - 开头。');
  const looksUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^[^@\s]+@[^:\s]+:/.test(s) || isAbsolute(s) || /^[A-Za-z]:[\\/]/.test(s) || s.startsWith('.') || s.startsWith('/') || s.startsWith('\\');
  if (!looksUrl) {
    throw new Error(`模板仓库地址格式不正确：${s}。应为 http(s)://、ssh://、git@host:path、本地绝对路径（如 J:\\shr\\platform\\businessitem）或 file:// 地址。`);
  }
  return s;
}

export function validateGitBranch(branch) {
  const s = String(branch ?? '').trim();
  if (!s) return '';
  if (/[\s~^:?*[\]\\]/.test(s) || s.startsWith('-') || s.startsWith('/') || s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock') || s.includes('..') || s.includes('@{') || s.includes('//')) {
    throw new Error(`gitBranch 分支名不合法：${s}`);
  }
  return s;
}

/** 检查模板仓库是否可达（ls-remote HEAD），不会克隆代码。 */
export async function checkTemplateRepo(config, options = {}) {
  const url = validateTemplateRepoUrl(config.templateRepoUrl);
  const timeoutMs = options.timeoutMs ?? Math.min(config.gitTimeoutMs, 15000);
  const res = await runGit(config, ['ls-remote', url, 'HEAD'], { timeoutMs, maxBytes: 256 * 1024 });
  if (res.spawnError || res.timedOut || res.code !== 0) {
    const err = new Error(gitFailureText(res, '检查模板仓库'));
    err.gitResult = res;
    throw err;
  }
  const first = (res.stdout || '').split(/\r?\n/).find((l) => l.trim());
  const hash = first ? first.split(/\s+/)[0] : '';
  return {
    ok: true,
    head: hash,
    detail: hash ? `可达，HEAD ${hash.slice(0, 12)}` : '可达',
  };
}

/** 改写 settings.gradle：替换 rootProject.name 为应用标识，并移除已被裁剪模块的 include。 */
export function rewriteSettingsGradle(file, appId, appDir) {
  const raw = readUtf8(file, '');
  if (!raw.trim()) throw new Error('settings.gradle 不存在或为空');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  let content = raw.replace(/\r\n/g, '\n');
  const rootRe = /^(\s*rootProject\.name\s*=\s*)(['"])[^'"]*\2/m;
  if (!rootRe.test(content)) {
    throw new Error('settings.gradle 中未找到 rootProject.name，无法按模板规则改写项目名');
  }
  content = content.replace(rootRe, (m, prefix, quote) => `${prefix}${quote}${appId}${quote}`);

  const removedIncludes = [];
  const lines = content.split('\n');
  const includeRe = /^(\s*)include\s+(.+)$/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(includeRe);
    if (!m) continue;
    const names = [];
    const tokenRe = /['"]([^'"]+)['"]/g;
    let t;
    while ((t = tokenRe.exec(m[2]))) names.push(t[1]);
    if (!names.length) continue;
    const kept = [];
    for (const name of names) {
      const top = name.replace(/^:/, '').split(':')[0];
      if (top && existsDir(join(appDir, top))) kept.push(name);
      else removedIncludes.push(name);
    }
    if (kept.length === names.length) continue;
    lines[i] = kept.length ? `${m[1]}include ${kept.map((n) => `'${n}'`).join(', ')}` : '';
  }
  writeFileSync(file, lines.join('\n').replace(/\n/g, eol), 'utf8');
  return { removedIncludes };
}

/** 改写 business-basic-core-server/gradle.properties 的 POM_NAME / POM_DESCRIPTION。 */
export function rewriteCoreGradleProperties(file, title, description) {
  if (!existsFile(file)) throw new Error(`缺少 ${CORE_SERVER_DIR}/gradle.properties，无法写入应用名称与描述`);
  let content = readUtf8(file, '');
  const hadNamePlaceholder = content.includes('${POM_NAME}');
  const hadDescPlaceholder = content.includes('${POM_DESCRIPTION}');
  content = content.replace(/\$\{POM_NAME\}/g, () => title);
  content = content.replace(/\$\{POM_DESCRIPTION\}/g, () => description);
  if (!hadNamePlaceholder) {
    if (/^\s*POM_NAME\s*=.*$/m.test(content)) content = content.replace(/^\s*POM_NAME\s*=.*$/m, () => `POM_NAME=${title}`);
    else content = `${content.replace(/\s*$/, '')}\nPOM_NAME=${title}\n`;
  }
  if (!hadDescPlaceholder) {
    if (/^\s*POM_DESCRIPTION\s*=.*$/m.test(content)) content = content.replace(/^\s*POM_DESCRIPTION\s*=.*$/m, () => `POM_DESCRIPTION=${description}`);
    else content = `${content.replace(/\s*$/, '')}\nPOM_DESCRIPTION=${description}\n`;
  }
  writeFileSync(file, content, 'utf8');
}

function buildIdeaGuide({ appDir, appId, arch, frontendDir, config }) {
  const gradleHint = config.gradlePath || '<本地 Gradle 路径>';
  const frontendUrl = `http://127.0.0.1:${config.frontendPort}`;
  const lines = [];
  lines.push('后续请用 IntelliJ IDEA 打开并配置开发环境：');
  lines.push(`1. 打开 IDEA，选择 File → Open，打开根目录：${appDir}`);
  lines.push('2. 设置 JDK 8：File → Project Structure → Project SDK 选择 JDK 8；Settings → Build, Execution, Deployment → Build Tools → Gradle 中，将 Gradle JVM 设置为 JDK 8。');
  lines.push(`3. Gradle 使用本地 Gradle，不要使用模板里的 gradlew：Settings → Build Tools → Gradle → Use Gradle from 选择 Specified location / Local installation，填写 ${gradleHint}（Gradle 6.7.1）。`);
  lines.push('4. 等待 Gradle 同步完成；首次编译/同步需能访问模板 gradle.properties 中的 NEXUS_URL（默认 http://10.201.1.15:8081/nexus/...）。');
  lines.push(`5. 后端启动配置：运行主类 ${BACKEND_MAIN_CLASS}，并在 Run Configuration 中配置环境变量：`);
  lines.push('   DB_DIALECT=org.hibernate.dialect.MySQL8Dialect');
  lines.push('   DB_DRIVER=com.mysql.cj.jdbc.Driver');
  lines.push('   DB_URL=jdbc:mysql://127.0.0.1:3306/<你的数据库名>?useUnicode=true&characterEncoding=UTF-8&useSSL=false&serverTimezone=UTC&allowPublicKeyRetrieval=true');
  lines.push('   DB_USER=<数据库用户>');
  lines.push('   DB_PASSWORD=<数据库密码>');
  lines.push('   RBAC_ADDRESS=<RBAC 服务地址，例如 127.0.0.1:8083>');
  lines.push(`   后端默认端口 ${config.backendPort}（application.yml 中 server.port）。`);
  lines.push(`6. 前端开发：在 IDEA Terminal 进入 ${frontendDir} 目录，执行 npm install，再执行 npm run dev，访问 ${frontendUrl}（如端口被占用或被修改，请同步调整 vite.config.ts）。`);
  lines.push('   前端代理目标在对应目录的 .env.development 中（VITE_SERVER_BASE_API=127.0.0.1:8090），如修改后端端口需同步调整。');
  lines.push('7. 也可以在 IDEA 配好后直接回到对话，让我调用 lowcode_check_env → lowcode_build_app → lowcode_start_app 完成环境检查、编译和启动；每次启动都会单独询问数据库连接信息与 RBAC_ADDRESS，不会写入插件配置或代码。');
  lines.push(`8. Git 远程 origin 当前指向模板仓库；请按需改名为 template 并添加你自己的代码仓库 remote，避免误推到模板仓库。`);
  lines.push(`9. 应用标识 rootProject.name 已设置为 '${appId}'；不要随意改回模板名。`);
  return lines.join('\n');
}

export async function createApp(args = {}) {
  const config = getConfig();
  const appId = normalizeAppId(args.appId ?? args.name);
  const title = normalizeTitle(args.title);
  const description = normalizeDescription(args.description, title);
  const arch = resolveArchitecture(args.frontend, args.backend);
  const branch = validateGitBranch(args.gitBranch ?? config.gitBranch);
  const repoUrl = validateTemplateRepoUrl(config.templateRepoUrl);
  const appDir = appDirFor(config, appId);

  if (existsSync(appDir)) {
    throw new Error(`应用目录已存在：${appDir}。为避免覆盖已有代码，插件不会在已有目录上创建应用；请更换 appId，或手动确认/移走已有目录。`);
  }
  mkdirSync(config.appsRootDir, { recursive: true });

  const cloneArgs = ['clone'];
  if (branch) cloneArgs.push('--branch', branch);
  cloneArgs.push('--', repoUrl, appDir);
  const res = await runGit(config, cloneArgs, { timeoutMs: config.gitTimeoutMs });
  if (res.spawnError || res.timedOut || res.code !== 0) {
    try { rmSync(appDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw new Error(`${gitFailureText(res, '拉取应用模板')}\n目标目录：${appDir}\n提示：请确认模板仓库地址、分支、Git 账号密码/Token、内网可达性，以及本机是否已安装 Git。`);
  }
  if (!existsDir(appDir)) {
    throw new Error(`Git 命令已结束，但没有创建应用目录：${appDir}`);
  }

  let removed = [];
  let kept = [];
  let removedIncludes = [];
  try {
    // 精确白名单裁剪顶层目录/文件
    const allowed = arch.allowedDirs;
    const entries = readdirSync(appDir);
    for (const name of entries) {
      if (allowed.has(name)) {
        kept.push(name);
        continue;
      }
      rmSync(join(appDir, name), { recursive: true, force: true });
      removed.push(name);
    }

    const requiredDirs = [...arch.backendDirs, ...arch.frontendDirs];
    const missing = requiredDirs.filter((d) => !existsDir(join(appDir, d)));
    if (missing.length) {
      throw new Error(`模板仓库缺少所选架构需要的目录：${missing.join('、')}。请确认模板仓库版本是否与插件匹配，或检查 gitBranch。`);
    }
    if (!existsFile(join(appDir, 'settings.gradle'))) {
      throw new Error('模板仓库根目录缺少 settings.gradle，无法继续创建应用。');
    }

    const settingsFile = join(appDir, 'settings.gradle');
    const settingsResult = rewriteSettingsGradle(settingsFile, appId, appDir);
    removedIncludes = settingsResult.removedIncludes;

    const propsFile = join(appDir, CORE_SERVER_DIR, 'gradle.properties');
    rewriteCoreGradleProperties(propsFile, title, description);
  } catch (e) {
    try { rmSync(appDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw new Error(`创建应用后处理失败，已回滚删除 ${appDir}：${String(e?.message ?? e)}`);
  }

  const sortedKept = [...kept].sort((a, b) => a.localeCompare(b));
  const sortedRemoved = [...removed].sort((a, b) => a.localeCompare(b));
  const frontendDir = frontendDirName(arch.frontendId);
  const lines = [];
  lines.push('✅ 应用创建成功');
  lines.push('');
  lines.push(`- 应用名称：${title}`);
  lines.push(`- 应用标识：${appId}`);
  lines.push(`- 应用描述：${description}`);
  lines.push(`- 前端架构：${arch.frontendName}（保留 ${frontendDir}）`);
  lines.push(`- 后端架构：${arch.backendName}（保留 ${arch.backendDirs.join('、')}）`);
  lines.push(`- 本地代码路径：${appDir}`);
  lines.push(`- 已保留顶层文件/目录：${sortedKept.join('、') || '(无)'}`);
  lines.push(`- 已清理顶层文件/目录：${sortedRemoved.join('、') || '(无)'}`);
  if (removedIncludes.length) lines.push(`- settings.gradle 中同步移除的模块 include：${removedIncludes.join('、')}`);
  lines.push(`- settings.gradle：rootProject.name 已设置为 '${appId}'`);
  lines.push('- business-basic-core-server/gradle.properties：POM_NAME / POM_DESCRIPTION 已更新为应用名称与描述');
  lines.push('');
  lines.push(buildIdeaGuide({ appDir, appId, arch, frontendDir, config }));
  lines.push('');
  lines.push('下一步：可先调用 lowcode_check_env 检查 JDK 8 / Gradle / Node / npm / 模板仓库 / 数据库 / RBAC / Maven 仓库是否就绪，再调用 lowcode_build_app 编译、lowcode_start_app 启动。');
  return lines.join('\n');
}

export function listAppsText(args = {}) {
  const config = getConfig();
  if (args.appId) {
    const { appId, appDir, meta } = requireApp(config, args.appId);
    const lines = [
      `应用：${meta.title || '(未写入名称)'}（${appId}）`,
      `本地代码路径：${appDir}`,
      `前端架构：${meta.frontendName || '(无)'}${meta.frontend ? `（${frontendDirName(meta.frontend)}）` : ''}`,
      `后端架构：${meta.backendName || '(无)'}`,
      `rootProject.name：${meta.rootProjectName || '(未知)'}`,
      `描述：${meta.description || '(未写入)'}`,
    ];
    return lines.join('\n');
  }
  const apps = listApps(config);
  if (!apps.length) {
    return `应用存放根目录 ${config.appsRootDir} 下还没有低代码应用。\n可调用 lowcode_create_app 新建应用。`;
  }
  const lines = [`应用存放根目录：${config.appsRootDir}`, `共 ${apps.length} 个应用：`, ''];
  for (const app of apps) {
    const fe = app.frontend ? `${app.frontendName}（${frontendDirName(app.frontend)}）` : '无前端';
    lines.push(`- ${app.appId}：${app.title || '(未命名)'}`);
    lines.push(`  路径：${app.appDir}`);
    lines.push(`  架构：前端 ${fe} / 后端 ${app.backendName || '无'}`);
  }
  return lines.join('\n');
}

export function suggestedRemoteUrl(appId) {
  const safe = normalizeAppId(appId);
  return `请改用你自己的应用仓库地址（不要把 ${safe} 的代码推回模板仓库）`;
}
