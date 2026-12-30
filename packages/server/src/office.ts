import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm as rmAsync } from 'node:fs/promises';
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

/**
 * 与 opencode-office-core 的 PINNED 保持一致（顺序即指纹文件的顺序）——插件侧 ensureVenv 用它判断
 * ~/.cache/opencode-office/venv 是否可复用；离线环境下必须保持原样，不能随意改动。
 */
const CORE_PINNED = ['pillow==11.3.0', 'pymupdf==1.26.3', 'python-docx==1.2.0', 'python-pptx==1.0.2'];
/**
 * S-BOT 额外内置的离线依赖（随安装包 wheels 分发，内网无网络也能安装）：
 * - msoffcrypto-tool + olefile + cryptography(cffi/pycparser)：识别并解密带打开密码的 Office 文档（docx/xlsx/pptx/doc/xls/ppt）
 * - PDF 解密复用已有的 PyMuPDF（pymupdf）。
 */
const EXTRA_PINNED = ['cffi==2.1.1', 'cryptography==51.0.1', 'msoffcrypto-tool==6.1.2', 'olefile==0.47', 'pycparser==3.12'];
const PINNED = [...CORE_PINNED, ...EXTRA_PINNED];
/** wheels 目录里必须存在的额外 wheel（文件名词干，小写） */
const EXTRA_WHEEL_PACKAGES = ['cffi', 'cryptography', 'msoffcrypto_tool', 'olefile', 'pycparser'];
const CORE_FINGERPRINT = CORE_PINNED.join('\n');
const SBOT_FINGERPRINT = PINNED.join('\n');
const VENV_PACKAGES_MARKER = '.sbot-office-packages';
const VENV_IMPORT_CHECK = 'import docx, pptx, PIL, fitz, msoffcrypto';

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

/** 现有 venv 是否仍被 opencode-office-core 认可（核心指纹未变） */
function venvHasCoreFingerprint(): boolean {
  try {
    const marker = join(venvDir(), '.fingerprint');
    return existsSync(venvPython()) && existsSync(marker) && readFileSync(marker, 'utf8') === CORE_FINGERPRINT;
  } catch {
    return false;
  }
}

/** venv 是否同时具备核心依赖与 S-BOT 额外内置的离线依赖（Office 解密等） */
function venvReady(): boolean {
  if (!venvHasCoreFingerprint()) return false;
  try {
    return readFileSync(join(venvDir(), VENV_PACKAGES_MARKER), 'utf8') === SBOT_FINGERPRINT;
  } catch {
    return false;
  }
}

/** wheels 目录里是否已有全部额外内置包的 wheel */
function hasBundledWheels(dir: string): boolean {
  try {
    const wheels = join(dir, 'wheels');
    if (!existsSync(wheels)) return false;
    const names = readdirSync(wheels).map((n) => n.toLowerCase());
    return EXTRA_WHEEL_PACKAGES.every((pkg) => names.some((n) => n.startsWith(`${pkg}-`) && n.endsWith('.whl')));
  } catch {
    return false;
  }
}

/**
 * 已启用 Office 且旧环境缺少 S-BOT 新内置的离线依赖（例如升级后缺 msoffcrypto-tool）时，需要后台原地补齐。
 * 仅当安装包 office.zip 或本地 wheels 确实带新依赖时才返回 true。
 */
export function officeNeedsRepair(): boolean {
  try {
    if (!getSettings().officeEnabled) return false;
    const dir = officeDir();
    if (!existsSync(join(dir, 'plugin', 'package.json')) || !existsSync(join(dir, 'python', 'python.exe'))) return false;
    if (venvReady()) return false;
    const zip = officeZipPath();
    return (!!zip && existsSync(zip)) || hasBundledWheels(dir);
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

/**
 * 所有会修改 Office 资源/venv 的操作（启动自动修复 installOffice、Seafile 解密按需准备 ensureDecryptPython）
 * 共用同一把异步锁，避免并发解压/安装互相踩踏（曾导致 office.syncing 目录 ENOTEMPTY、同步反复失败甚至卡死主进程）。
 */
let officeSetupQueue: Promise<unknown> = Promise.resolve();
function withOfficeSetupLock<T>(fn: () => Promise<T>): Promise<T> {
  const runNext = officeSetupQueue.then(fn, fn);
  officeSetupQueue = runNext.then(() => undefined, () => undefined);
  return runNext;
}

/** 异步清理上次异常退出遗留的临时目录（不阻塞 Electron 主进程事件循环） */
async function cleanupStaleOfficeTemp(dir: string): Promise<void> {
  for (const suffix of ['.syncing', '.extracting']) {
    const p = `${dir}${suffix}`;
    if (!existsSync(p)) continue;
    try {
      await rmAsync(p, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
    } catch { /* 清不掉也不影响后续流程 */ }
  }
}

/**
 * 从新版 office.zip 只解压离线 wheels 与技能到已解压目录（不覆盖正在使用的 plugin/python）。
 * 直接让 tar 只解压 ./wheels 和 ./skill（十几个文件），不再整包解压 2 万多个文件再复制——
 * 旧写法既慢，又会在删除中间目录时长时间阻塞主进程，并可能与启动自动修复并发导致 ENOTEMPTY。
 */
async function syncBundledAssets(zip: string, dir: string): Promise<{ ok: boolean; detail?: string }> {
  mkdirSync(dir, { recursive: true });
  const attempts: string[][] = [
    ['./wheels', './skill'],
    ['./wheels'],
    ['wheels', 'skill'],
    ['wheels'],
  ];
  let lastOut = '';
  for (const patterns of attempts) {
    const res = await run('tar', ['-xf', zip, '-C', dir, ...patterns], 120_000);
    lastOut = res.out || lastOut;
    if (res.code === 0 && hasBundledWheels(dir)) {
      return { ok: true, detail: patterns.includes('./skill') || patterns.includes('skill') ? '已同步离线依赖与技能' : '已同步离线依赖' };
    }
  }
  return { ok: false, detail: tail(lastOut || 'office.zip 中缺少离线依赖 wheels') };
}

async function createOfficeVenv(dir: string): Promise<{ ok: boolean; out: string }> {
  rmSync(venvDir(), { recursive: true, force: true });
  mkdirSync(dirname(venvDir()), { recursive: true });
  const created = await run(join(dir, 'python', 'python.exe'), ['-m', 'venv', venvDir()], 180_000);
  return { ok: created.code === 0, out: created.out };
}

async function installOfficePinned(dir: string): Promise<{ ok: boolean; out: string }> {
  const wheels = join(dir, 'wheels');
  const py = venvPython();
  // 完全离线安装：只用本地 wheels，不访问 PyPI，也不做 pip 版本联网检查
  const installArgs = ['install', '--no-index', '--disable-pip-version-check', '--no-input', '--find-links', wheels, ...PINNED];
  const errors: string[] = [];
  const basePython = join(dir, 'python', 'python.exe');

  // 1) opencode-office-core 在 Windows 上会用 `uv venv` 创建环境，uv 生成的 venv 默认不带 pip，
  //    直接 `venv\Scripts\python.exe -m pip` 会报 `No module named pip`。
  //    优先用安装包内置 Python 的 pip，通过 `--python` 指定目标 venv 安装，不依赖 venv 自己带 pip。
  if (existsSync(basePython)) {
    const viaBase = await run(basePython, ['-m', 'pip', '--python', py, ...installArgs], 300_000);
    if (viaBase.code === 0) return { ok: true, out: viaBase.out };
    errors.push(viaBase.out);

    // 2) 兜底：给 venv 自举 pip 后用 venv 内的 pip 再试一次（内置 Python 不支持 --python 时仍可恢复）
    const boot = await run(py, ['-m', 'ensurepip', '--upgrade'], 180_000);
    if (boot.code === 0) {
      const retry = await run(py, ['-m', 'pip', ...installArgs], 300_000);
      if (retry.code === 0) return { ok: true, out: retry.out };
      errors.push(retry.out);
    } else {
      errors.push(boot.out);
    }
  } else {
    const direct = await run(py, ['-m', 'pip', ...installArgs], 300_000);
    if (direct.code === 0) return { ok: true, out: direct.out };
    errors.push(direct.out);
  }
  return { ok: false, out: errors.filter(Boolean).join('\n') };
}

async function verifyOfficeVenv(): Promise<{ ok: boolean; out: string }> {
  const check = await run(venvPython(), ['-c', VENV_IMPORT_CHECK], 60_000);
  return { ok: check.code === 0, out: check.out };
}

function writeVenvMarkers(): void {
  // 先写插件内核认可的指纹（保持离线可复用），再写 S-BOT 额外依赖标记
  writeFileSync(join(venvDir(), '.fingerprint'), CORE_FINGERPRINT, 'utf8');
  writeFileSync(join(venvDir(), VENV_PACKAGES_MARKER), SBOT_FINGERPRINT, 'utf8');
}

/** 确保离线解密所需的 Python 资源（内置 Python + wheels）在位，缺什么从 office.zip 补什么 */
async function ensureDecryptAssets(dir: string): Promise<void> {
  const zip = officeZipPath();
  if (!existsSync(join(dir, 'python', 'python.exe')) || !existsSync(join(dir, 'plugin', 'package.json'))) {
    if (!zip || !existsSync(zip)) throw new Error('缺少 Office/解密离线资源（office.zip），无法解密带密码的文件');
    const r = await extractAssets(zip, dir);
    if (!r.ok) throw new Error('准备解密环境失败：' + (r.detail || '解压 Office 资源失败'));
  }
  if (!hasBundledWheels(dir) && zip && existsSync(zip)) {
    const r = await syncBundledAssets(zip, dir);
    if (!r.ok) throw new Error('同步解密离线依赖失败：' + (r.detail || '未知错误'));
  }
  if (!hasBundledWheels(dir)) {
    const names = existsSync(join(dir, 'wheels')) ? readdirSync(join(dir, 'wheels')).map((n) => n.toLowerCase()) : [];
    const missing = EXTRA_WHEEL_PACKAGES.filter((pkg) => !names.some((n) => n.startsWith(`${pkg}-`) && n.endsWith('.whl')));
    throw new Error(`解密离线依赖不完整：缺少 ${missing.join('、')} 的 wheel，请确认安装包内 office.zip 已更新`);
  }
}

/**
 * 供 Seafile 同步识别/解密加密文件使用：复用 Office 工具的内置 Python venv（离线安装，不联网）。
 * 若 Office 工具尚未启用，会按需解压 office.zip 并创建 venv；不会自动打开 Office 工具开关。
 */
let decryptEnvPromise: Promise<string> | null = null;
let decryptSetupFailure: { at: number; message: string } | null = null;
export function ensureDecryptPython(): Promise<string> {
  if (decryptEnvPromise) return decryptEnvPromise;
  decryptEnvPromise = withOfficeSetupLock(async () => {
    if (venvReady()) return venvPython();
    // 环境准备失败后 30 秒内不重复尝试，避免每个待检测文件都触发一次漫长的解压/安装（会卡住同步与界面）
    if (decryptSetupFailure && Date.now() - decryptSetupFailure.at < 30_000) {
      throw new Error(decryptSetupFailure.message);
    }
    try {
      const dir = officeDir();
      await cleanupStaleOfficeTemp(dir);
      if (!existsSync(join(dir, 'python', 'python.exe')) || !hasBundledWheels(dir)) {
        await ensureDecryptAssets(dir);
      }
      const reuse = venvHasCoreFingerprint();
      if (!reuse) {
        const created = await createOfficeVenv(dir);
        if (!created.ok) throw new Error('创建解密 Python 环境失败：' + tail(created.out));
      }
      const installed = await installOfficePinned(dir);
      if (!installed.ok) throw new Error('安装解密离线依赖失败：' + tail(installed.out));
      const verified = await verifyOfficeVenv();
      if (!verified.ok) throw new Error('解密依赖校验失败：' + tail(verified.out));
      writeVenvMarkers();
      decryptSetupFailure = null;
      return venvPython();
    } catch (e) {
      const msg = `解密环境准备失败：${String((e as Error)?.message ?? e)}`;
      decryptSetupFailure = { at: Date.now(), message: msg };
      throw new Error(msg);
    }
  }).finally(() => {
    decryptEnvPromise = null;
  });
  return decryptEnvPromise;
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

  void withOfficeSetupLock(async () => {
    const state = installState!;
    const dir = officeDir();
    const fail = (error: string) => {
      state.error = error;
      log('[error] ' + error);
    };

    try {
      await cleanupStaleOfficeTemp(dir);
      step('check', 'running');
      const hasPlugin = existsSync(join(officePluginDir(), 'package.json'));
      const hasPython = existsSync(join(dir, 'python', 'python.exe'));
      if (!hasPlugin && !(zip && existsSync(zip))) {
        fail(`安装包缺少 Office 资源（既没有 ${officePluginDir()}，也没有 ${zip || 'office.zip'}）`);
        step('check', 'failed', '缺少资源');
        throw new Error(state.error);
      }
      step('check', 'done', hasPlugin ? '资源已解压' : '安装包内已有 office.zip');

      const bundleMissing = !hasBundledWheels(dir);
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
      } else if (bundleMissing && zip && existsSync(zip)) {
        // 旧版本已解压目录缺少新版离线依赖（msoffcrypto-tool 等）：只同步 wheels/技能，不覆盖插件与 Python
        step('extract', 'running');
        const r = await syncBundledAssets(zip, dir);
        if (!r.ok) {
          step('extract', 'failed', r.detail ?? '同步失败');
          throw new Error('同步 Office 离线依赖失败：' + (r.detail ?? ''));
        }
        step('extract', 'done', r.detail);
      } else {
        step('extract', 'done', '已存在，跳过');
      }

      if (!existsSync(join(dir, 'python', 'python.exe'))) {
        throw new Error('解压后仍找不到内置 Python');
      }
      if (!hasBundledWheels(dir)) {
        const names = existsSync(join(dir, 'wheels')) ? readdirSync(join(dir, 'wheels')).map((n) => n.toLowerCase()) : [];
        const missing = EXTRA_WHEEL_PACKAGES.filter((pkg) => !names.some((n) => n.startsWith(`${pkg}-`) && n.endsWith('.whl')));
        step('deps', 'failed', '缺少离线 wheel：' + missing.join('、'));
        throw new Error(
          `Office 离线依赖不完整：${join(dir, 'wheels')} 缺少 ${missing.join('、')} 的 wheel。` +
          '请确认安装包内的 office.zip 已更新（而不是旧版 office.zip）。',
        );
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
        // 旧版 venv 的核心指纹未变（插件仍认可）时原地 pip 补齐额外内置依赖，不删除重建
        const reuseVenv = venvHasCoreFingerprint();
        if (reuseVenv) {
          step('venv', 'done', '复用已有环境，原地补齐离线依赖');
        } else {
          step('venv', 'running');
          const created = await createOfficeVenv(dir);
          if (!created.ok) {
            step('venv', 'failed', tail(created.out));
            throw new Error('创建 Python 环境失败：' + tail(created.out));
          }
          step('venv', 'done');
        }

        step('deps', 'running');
        const installed = await installOfficePinned(dir);
        if (!installed.ok) {
          step('deps', 'failed', tail(installed.out));
          throw new Error('安装 Office 依赖失败：' + tail(installed.out));
        }
        step('deps', 'done', reuseVenv ? '已补齐内置离线依赖' : undefined);

        step('verify', 'running');
        const check = await verifyOfficeVenv();
        if (!check.ok) {
          step('verify', 'failed', tail(check.out));
          throw new Error('依赖校验失败：' + tail(check.out));
        }
        writeVenvMarkers();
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
  });

  return { ok: true, started: true, state: installState, status: officeStatus() };
}
