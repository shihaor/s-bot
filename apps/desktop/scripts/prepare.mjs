import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// 修补 Office 插件的中文编码问题：Windows 管道默认 GBK，Node/Bun 写的是 UTF-8，
// 不强制 UTF-8 时 office_create/edit 里的中文会变成乱码或直接报代理字符错误。
try {
  const core = path.join(officeDir, 'plugin/node_modules/opencode-office-core/src');
  const workerTs = path.join(core, 'worker.ts');
  if (existsSync(workerTs)) {
    let t = readFileSync(workerTs, 'utf8');
    if (!t.includes('PYTHONUTF8')) {
      t = t.replace(
        '    stdin: "pipe",\n',
        '    stdin: "pipe",\n    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },\n',
      );
      writeFileSync(workerTs, t, 'utf8');
      console.log('[prepare] office: 已修补 worker.ts 的 UTF-8 管道');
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
  external: ['node:*'],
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
  external: ['node:*'],
  logLevel: 'info',
});

console.log('[prepare] copy web dist');
rmSync(path.join(desktop, 'web'), { recursive: true, force: true });
cpSync(path.join(repo, 'apps/web/dist'), path.join(desktop, 'web'), { recursive: true });

console.log('[prepare] done');
