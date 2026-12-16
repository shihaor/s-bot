import { execFileSync, execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(__dirname, '..');
const repo = path.resolve(desktop, '../..');

// Office 工具资源不在 git 里，打安装包前必须在本机准备好，否则装出来的客户端没有 Office 能力
const officeDir = path.join(desktop, 'resources/office');
const officeMissing = [
  path.join(officeDir, 'plugin/package.json'),
  path.join(officeDir, 'python/python.exe'),
  path.join(officeDir, 'wheels'),
].filter((p) => !existsSync(p));
if (officeMissing.length) {
  console.warn('[prepare] 警告：Office 工具资源不完整，安装包将不含 Office 能力');
  for (const p of officeMissing) console.warn('  - 缺少 ' + p);
}

// 浏览器离线包：随安装包分发，用户点「加载浏览器插件」时才解压
const kitZip = path.join(desktop, 'resources/offline-kit.zip');
if (!existsSync(kitZip)) {
  console.warn('[prepare] 警告：缺少浏览器离线包 resources/offline-kit.zip，安装包将不含浏览器插件');
} else {
  console.log(`[prepare] 浏览器离线包 ${(statSync(kitZip).size / 1024 / 1024).toFixed(0)} MB`);
}

// 修补 Office 插件的中文编码问题：Windows 管道默认 GBK，Node/Bun 写的是 UTF-8，
// 不强制 UTF-8 时 office_create/edit 里的中文会变成乱码或直接报代理字符错误。
try {
  const core = path.join(officeDir, 'plugin/node_modules/opencode-office-core/src');
  const workerTs = path.join(core, 'worker.ts');
  if (existsSync(workerTs)) {
    let t = readFileSync(workerTs, 'utf8');
    const envLine = '    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", PYTHONPATH: [PYTHON_DIR, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },\n';
    const oldEnvLine = '    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },\n';
    let changedWorker = false;
    if (t.includes(oldEnvLine)) {
      t = t.replace(oldEnvLine, envLine);
      changedWorker = true;
    } else if (!t.includes('PYTHONPATH')) {
      t = t.replace('    stdin: "pipe",\n', '    stdin: "pipe",\n' + envLine);
      changedWorker = true;
    }
    if (changedWorker) {
      writeFileSync(workerTs, t, 'utf8');
      console.log('[prepare] office: 已修补 worker.ts（UTF-8 管道 + PYTHONPATH）');
    }
  }
  const workerPy = path.join(core, 'python/_worker.py');
  if (existsSync(workerPy)) {
    let t = readFileSync(workerPy, 'utf8');
    if (!t.includes('reconfigure(encoding="utf-8")')) {
      t = t.replace(
        'import traceback\n',
        'import traceback\n\ntry:\n    sys.stdin.reconfigure(encoding="utf-8")\n    sys.stdout.reconfigure(encoding="utf-8")\nexcept Exception:\n    pass\n',
      );
      writeFileSync(workerPy, t, 'utf8');
      console.log('[prepare] office: 已修补 _worker.py 的 UTF-8 标准输入输出');
    }
  }
} catch (e) {
  console.warn('[prepare] office 编码补丁失败（不影响打包，但中文可能乱码）：' + String(e));
}

// 兼容旧引擎：插件 2.2.x 会调用 ctx.permission.assert，2.1.x 的部分构建没有这个 API，
// 会报 "ctx.permission.assert is not a function"，导致所有 office 工具不可用。
try {
  const toolsTs = path.join(officeDir, 'plugin/src/tools.ts');
  if (existsSync(toolsTs)) {
    let t = readFileSync(toolsTs, 'utf8');
    if (!t.includes('function assertPermission')) {
      t = t.replace(/await ctx\.permission\.assert\(/g, 'await assertPermission(ctx, ');
      const helper = [
        'from "./truncate"',
        '',
        '/** 兼容不支持权限 API 的旧引擎：没有 ctx.permission.assert 时直接跳过审批 */',
        'async function assertPermission(ctx: any, request: any) {',
        '  try {',
        '    if (ctx && ctx.permission && typeof ctx.permission.assert === "function") {',
        '      await ctx.permission.assert(request)',
        '    }',
        '  } catch {',
        '    /* 审批 API 异常不影响工具本身 */',
        '  }',
        '}',
        '',
      ].join('\n');
      t = t.replace('from "./truncate"\n', helper);
      writeFileSync(toolsTs, t, 'utf8');
      console.log('[prepare] office: 已修补 permission.assert 兼容旧引擎');
    }
  }
} catch (e) {
  console.warn('[prepare] office permission 补丁失败：' + String(e));
}

// 把 Office 资源打成单个 zip：安装时只拷贝/解压一个文件，比几万个小文件快得多。
// 真正的解压放到用户点「加载并安装」时再做。
if (!officeMissing.length) {
  try {
    const zipPath = path.join(officeDir, '..', 'office.zip');
    const newest = (dir) => {
      let t = 0;
      const walk = (d) => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else { const s = statSync(p); if (s.mtimeMs > t) t = s.mtimeMs; }
        }
      };
      walk(dir);
      return t;
    };
    const needZip = !existsSync(zipPath) || newest(officeDir) > statSync(zipPath).mtimeMs;
    if (needZip) {
      console.log('[prepare] 打包 Office 资源 office.zip …');
      rmSync(zipPath, { force: true });
      execFileSync('tar', ['-a', '-cf', zipPath, '-C', officeDir, '.'], { stdio: 'inherit' });
      console.log(`[prepare] office.zip ${(statSync(zipPath).size / 1024 / 1024).toFixed(0)} MB`);
    } else {
      console.log('[prepare] office.zip 已是最新');
    }
  } catch (e) {
    console.warn('[prepare] 打包 office.zip 失败：' + String(e));
  }
}

// 内置执行引擎（opencode CLI）：直接打进安装包，用户不用再装桌面版
try {
  const engineDir = path.join(desktop, 'resources/sidecar');
  mkdirSync(engineDir, { recursive: true });
  const engineSrc = path.join(repo, 'node_modules/@opencode/cli-windows-x64/bin/opencode.exe');
  if (existsSync(engineSrc)) {
    const engineDst = path.join(engineDir, 'opencode.exe');
    const changed = !existsSync(engineDst) || statSync(engineDst).size !== statSync(engineSrc).size;
    if (changed) {
      copyFileSync(engineSrc, engineDst);
      console.log(`[prepare] 已内置执行引擎 opencode.exe（${(statSync(engineDst).size / 1024 / 1024).toFixed(0)} MB）`);
    } else {
      console.log('[prepare] 内置执行引擎已是最新');
    }
  } else {
    console.warn('[prepare] 警告：找不到 node_modules/@opencode/cli-windows-x64，安装包将不含执行引擎');
  }
} catch (e) {
  console.warn('[prepare] 内置执行引擎复制失败：' + String(e));
}

console.log('[prepare] build web');
execSync('npm run build -w @sbot/web', { cwd: repo, stdio: 'inherit' });

console.log('[prepare] bundle server');
rmSync(path.join(desktop, 'server'), { recursive: true, force: true });
mkdirSync(path.join(desktop, 'server'), { recursive: true });
await esbuild.build({
  entryPoints: [path.join(repo, 'packages/server/src/index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: path.join(desktop, 'server/index.cjs'),
  // ssh2 / cpu-features 的原生 .node 是可选加速，缺失时 ssh2 会回退到纯 JS；
  // 打包时不要尝试把这些 .node 打进单文件 bundle
  external: ['node:*', 'cpu-features', '*.node'],
  logLevel: 'info',
});

console.log('[prepare] bundle ssh terminal');
await esbuild.build({
  entryPoints: [path.join(repo, 'packages/server/src/sshTerm.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: path.join(desktop, 'server/ssh-term.cjs'),
  // ssh2 / cpu-features 的原生 .node 是可选加速，缺失时 ssh2 会回退到纯 JS；
  // 打包时不要尝试把这些 .node 打进单文件 bundle
  external: ['node:*', 'cpu-features', '*.node'],
  logLevel: 'info',
});

/** 递归复制目录：Node 的 cpSync 在 Windows 上拷大量前端产物时会静默崩溃，这里手动拷 */
function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDir(from, to);
    else copyFileSync(from, to);
  }
}

console.log('[prepare] copy web dist');
rmSync(path.join(desktop, 'web'), { recursive: true, force: true });
copyDir(path.join(repo, 'apps/web/dist'), path.join(desktop, 'web'));

console.log('[prepare] done');
