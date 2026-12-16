import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { getSettings, saveSettings } from './repo.js';

/**
 * Office 工具：把随安装包附带的 opencode 插件、Python、wheels 装到本机，
 * 让执行引擎能读写 docx/pptx（不做渲染，不需要 LibreOffice）。
 *
 * 安装包只带一个 office.zip：安装 S-BOT 时不用解压几万个小文件，
 * 用户点「加载并安装」时才解压到用户数据目录并建 venv。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

/** 与 opencode-office-core 的 PINNED 保持一致（顺序即指纹文件的顺序） */
const PINNED = ['pillow==11.3.0', 'pymupdf==1.26.3', 'python-docx==1.2.0', 'python-pptx==1.0.2'];

export function officeDir(): string {
  const env = (process.env.SBOT_OFFICE_DIR ?? '').trim();
  if (env) return env;
  // 开发态：packages/server 的 cwd → <repo>/apps/desktop/resources/office
  return resolve(process.cwd(), '..', '..', 'apps', 'desktop', 'resources', 'office');
}

/**
 * 修补已解压的 Office 插件 worker.ts / _worker.py：
 * - Bun 启动 Python 时强制 UTF-8 管道，避免中文乱码；
 * - 把 python 脚本目录加进 PYTHONPATH，确保 `from _worker import ...` 等同目录模块始终可导入。
 * 资源解压到用户数据目录后，升级安装包不会重新解压，所以每次挂插件前都要检查兜底。
 */
export function ensureOfficeWorkerPatched(): void {
  try {
    const core = join(officeDir(), 'plugin/node_modules/opencode-office-core/src');
    const workerTs = join(core, 'worker.ts');
    if (existsSync(workerTs)) {
      let t = readFileSync(workerTs, 'utf8');
      const envLine = '    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8", PYTHONPATH: [PYTHON_DIR, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) },\n';
      const oldEnv = '    env: { ...process.env, PYTHONUTF8: "1", PYTHONIOENCODING: "utf-8" },\n';
      let changed = false;
      if (t.includes(oldEnv)) {
        t = t.replace(oldEnv, envLine);
        changed = true;
      } else if (!t.includes('PYTHONPATH')) {
        const orig = '    stdin: "pipe",\n';
        if (t.includes(orig)) {
          t = t.replace(orig, orig + envLine);
          changed = true;
        }
      }
      if (changed) writeFileSync(workerTs, t, 'utf8');
    }
    const workerPy = join(core, 'python/_worker.py');
    if (existsSync(workerPy)) {
      let py = readFileSync(workerPy, 'utf8');
      if (!py.includes('reconfigure(encoding="utf-8")')) {
        py = py.replace(
          'import traceback\n',
          'import traceback\n\ntry:\n    sys.stdin.reconfigure(encoding="utf-8")\n    sys.stdout.reconfigure(encoding="utf-8")\nexcept Exception:\n    pass\n',
        );
        writeFileSync(workerPy, py, 'utf8');
      }
    }
  } catch { /* 修补失败不影响插件加载 */ }
}

export function officePluginDir(): string {
  ensureOfficeWorkerPatched();
  return join(officeDir(), 'plugin');
}

export function officeSkillPath(): string {
  return join(dataDir, 'opencode', 'config', 'opencode', 'skills', 'office-tools', 'SKILL.md');
}

/** 安装包里的 Office 资源压缩包 */
export function officeZipPath(): string {
  const env = (process.env.SBOT_OFFICE_ZIP ?? '').trim();
  if (env) return env;
  const resourcesPath = (process as unknown as { resourcesPath?: string }).resourcesPath;
  return resourcesPath ? join(resourcesPath, 'office.zip') : '';
}

function venvDir(): string {
  return join(homedir(), '.cache', 'opencode-office', 'venv');
}

function venvPython(): string {
  return join(venvDir(), 'Scripts', 'python.exe');
}

function venvReady(): boolean {
  const marker = join(venvDir(), '.fingerprint');
  if (!existsSync(venvPython()) || !existsSync(marker)) return false;
  try {
    return readFileSync(marker, 'utf8') === PINNED.join('\n');
  } catch {
    return false;
  }
}

export interface OfficeStatus {
  enabled: boolean;
  officeDir: string;
  pluginPath: string;
  pluginReady: boolean;
  pythonReady: boolean;
  venvReady: boolean;
  skillReady: boolean;
  /** 安装包里是否带 office.zip（还没解压） */
  zipReady: boolean;
  error?: string;
}

export function officeStatus(): OfficeStatus {
  const dir = officeDir();
  const python = join(dir, 'python', 'python.exe');
  const zip = officeZipPath();
  const status: OfficeStatus = {
    enabled: getSettings().officeEnabled,
    officeDir: dir,
    pluginPath: officePluginDir(),
    pluginReady: existsSync(join(officePluginDir(), 'package.json')),
    pythonReady: existsSync(python),
    venvReady: venvReady(),
    skillReady: existsSync(officeSkillPath()),
    zipReady: !!zip && existsSync(zip),
  };
  if (!status.pluginReady) {
    status.error = status.zipReady
      ? 'Office 资源还没解压：点下面的「加载并安装」会自动释放（约 1 分钟）'
      : `安装包缺少 Office 插件资源：${officePluginDir()}`;
  } else if (!status.pythonReady) {
    status.error = `安装包缺少内置 Python：${python}`;
  }
  return status;
}

/* ---------------- 安装进度 ---------------- */

export interface OfficeInstallStep {
  key: string;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed';
  detail?: string;
}

export interface OfficeInstallState {
  running: boolean;
  done: boolean;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  steps: OfficeInstallStep[];
  log: string[];
}

let installState: OfficeInstallState | null = null;

export function officeInstallState(): OfficeInstallState | null {
  return installState;
}

function step(key: string, status: OfficeInstallStep['status'], detail?: string): void {
  if (!installState) return;
  const s = installState.steps.find((x) => x.key === key);
  if (!s) return;
  s.status = status;
  if (detail !== undefined) s.detail = detail;
}

function log(line: string): void {
  if (!installState) return;
  const text = line.replace(/\r/g, '').trimEnd();
  if (!text) return;
  for (const part of text.split('\n')) {
    installState.log.push(part);
    if (installState.log.length > 200) installState.log.shift();
  }
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  return new Promise((resolvePromise) => {
    let out = '';
    let finished = false;
    const child = spawn(cmd, args, { windowsHide: true });
    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { child.kill(); } catch { /* ignore */ }
      resolvePromise({ code: -1, out: out + '\n（超时）' });
    }, timeoutMs);
    const onData = (d: Buffer) => {
      const text = d.toString('utf8');
      out += text;
      log(text);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('error', (e) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolvePromise({ code: -1, out: out + '\n' + String(e) });
    });
    child.once('exit', (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolvePromise({ code: code ?? 0, out });
    });
  });
}

function tail(text: string, n = 400): string {
  return text.replace(/\s+/g, ' ').trim().slice(-n);
}

/** 解压资源：优先用系统自带 tar（Win10 1809+），失败再退回 adm-zip。
 *  先解压到临时目录并校验，成功后再整体替换，避免解压失败留下半套文件。 */
async function extractAssets(zip: string, dir: string): Promise<{ ok: boolean; detail?: string }> {
  const tmp = `${dir}.extracting`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  const valid = () => existsSync(join(tmp, 'plugin', 'package.json')) && existsSync(join(tmp, 'python', 'python.exe'));
  const swap = () => {
    rmSync(dir, { recursive: true, force: true });
    renameSync(tmp, dir);
  };

  const tar = await run('tar', ['-xf', zip, '-C', tmp], 300_000);
  if (tar.code === 0 && valid()) {
    swap();
    return { ok: true, detail: '已解压' };
  }
  log('[extract] tar 解压失败，改用 adm-zip 再试一次…');
  try {
    const mod = await import('adm-zip');
    const AdmZip = (mod as unknown as { default: new (p: string) => { extractAllTo: (to: string, overwrite: boolean) => void } }).default;
    new AdmZip(zip).extractAllTo(tmp, true);
    if (!valid()) throw new Error('解压后缺少 plugin 或 python');
    swap();
    return { ok: true, detail: '已用 adm-zip 解压' };
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    return { ok: false, detail: tail(`${tar.out}\n${String(e)}`) };
  }
}

export interface InstallOfficeResult {
  ok: boolean;
  started: boolean;
  error?: string;
  state?: OfficeInstallState | null;
  status?: OfficeStatus;
}

/** 安装/修复（异步）：解压资源 → 复制技能 → 建 venv → 装依赖 → 校验 → 打开开关 */
export function installOffice(onDone?: () => void): InstallOfficeResult {
  if (installState?.running) {
    return { ok: true, started: false, state: installState, status: officeStatus() };
  }

  const zip = officeZipPath();
  installState = {
    running: true,
    done: false,
    startedAt: Date.now(),
    steps: [
      { key: 'check', label: '检查安装包资源', status: 'pending' },
      { key: 'extract', label: '解压 Office 资源', status: 'pending' },
      { key: 'skill', label: '写入 Office 技能', status: 'pending' },
      { key: 'venv', label: '创建 Python 环境', status: 'pending' },
      { key: 'deps', label: '安装离线依赖', status: 'pending' },
      { key: 'verify', label: '校验依赖', status: 'pending' },
      { key: 'enable', label: '启用插件', status: 'pending' },
    ],
    log: [],
  };

  void (async () => {
    const state = installState!;
    const dir = officeDir();
    const fail = (error: string) => {
      state.error = error;
      log('[error] ' + error);
    };

    try {
      step('check', 'running');
      const hasPlugin = existsSync(join(officePluginDir(), 'package.json'));
      const hasPython = existsSync(join(dir, 'python', 'python.exe'));
      if (!hasPlugin && !(zip && existsSync(zip))) {
        fail(`安装包缺少 Office 资源（既没有 ${officePluginDir()}，也没有 ${zip || 'office.zip'}）`);
        step('check', 'failed', '缺少资源');
        throw new Error(state.error);
      }
      step('check', 'done', hasPlugin ? '资源已解压' : '安装包内已有 office.zip');

      if (!hasPlugin || !hasPython) {
        step('extract', 'running');
        if (zip && existsSync(zip)) {
          const r = await extractAssets(zip, dir);
          if (!r.ok) {
            step('extract', 'failed', r.detail ?? '解压失败');
            throw new Error('解压 Office 资源失败：' + (r.detail ?? ''));
          }
          step('extract', 'done', r.detail);
        } else {
          step('extract', 'failed', '没有可解压的资源');
          throw new Error('安装包缺少 Office 资源');
        }
      } else {
        step('extract', 'done', '已存在，跳过');
      }

      if (!existsSync(join(dir, 'python', 'python.exe'))) {
        throw new Error('解压后仍找不到内置 Python');
      }

      step('skill', 'running');
      const skillSrc = [join(dir, 'skill', 'SKILL.md'), join(officePluginDir(), 'skill', 'SKILL.md')].find((p) => existsSync(p));
      if (skillSrc) {
        const target = officeSkillPath();
        mkdirSync(dirname(target), { recursive: true });
        cpSync(skillSrc, target);
        try {
          const text = readFileSync(target, 'utf8');
          const note = '\n\n## S-BOT 约定\n- 生成/修改的文件默认保存到当前会话工作区（当前目录）或用户文档目录；不要写到 Program Files、C:\\ 根目录、其他用户目录等需要管理员权限的位置。\n- 如果写入失败并提示 Permission denied / 拒绝访问，先换到工作区路径重试，再向用户说明是文件位置没有写权限。\n';
          if (!text.includes('## S-BOT 约定')) writeFileSync(target, text + note, 'utf8');
        } catch { /* ignore */ }
        step('skill', 'done');
      } else {
        step('skill', 'done', '插件自带技能，跳过');
      }

      if (!venvReady()) {
        step('venv', 'running');
        rmSync(venvDir(), { recursive: true, force: true });
        mkdirSync(dirname(venvDir()), { recursive: true });
        const created = await run(join(dir, 'python', 'python.exe'), ['-m', 'venv', venvDir()], 180_000);
        if (created.code !== 0) {
          step('venv', 'failed', tail(created.out));
          throw new Error('创建 Python 环境失败：' + tail(created.out));
        }
        step('venv', 'done');

        step('deps', 'running');
        const wheels = join(dir, 'wheels');
        const installed = await run(
          venvPython(),
          ['-m', 'pip', 'install', '--no-index', '--find-links', wheels, ...PINNED],
          300_000,
        );
        if (installed.code !== 0) {
          step('deps', 'failed', tail(installed.out));
          throw new Error('安装 Office 依赖失败：' + tail(installed.out));
        }
        writeFileSync(join(venvDir(), '.fingerprint'), PINNED.join('\n'), 'utf8');
        step('deps', 'done');

        step('verify', 'running');
        const check = await run(venvPython(), ['-c', 'import docx, pptx, PIL, fitz'], 60_000);
        if (check.code !== 0) {
          step('verify', 'failed', tail(check.out));
          throw new Error('依赖校验失败：' + tail(check.out));
        }
        step('verify', 'done');
      } else {
        step('venv', 'done', '已存在，跳过');
        step('deps', 'done', '已存在，跳过');
        step('verify', 'done', '已存在，跳过');
      }

      step('enable', 'running');
      saveSettings({ officeEnabled: true });
      step('enable', 'done');
      state.done = true;
      onDone?.();
    } catch (e) {
      fail(String((e as Error)?.message ?? e));
      for (const s of state.steps) if (s.status === 'running') s.status = 'failed';
    } finally {
      state.running = false;
      state.finishedAt = Date.now();
    }
  })();

  return { ok: true, started: true, state: installState, status: officeStatus() };
}
