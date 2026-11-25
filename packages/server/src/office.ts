import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { getSettings, saveSettings } from './repo.js';

/**
 * Office 工具：把随安装包附带的 opencode 插件、Python、wheels 装到本机，
 * 让执行引擎能读写 docx/pptx（不做渲染，不需要 LibreOffice）。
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

export function officePluginDir(): string {
  return join(officeDir(), 'plugin');
}

export function officeSkillPath(): string {
  return join(dataDir, 'opencode', 'config', 'opencode', 'skills', 'office-tools', 'SKILL.md');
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
  error?: string;
}

export function officeStatus(): OfficeStatus {
  const dir = officeDir();
  const python = join(dir, 'python', 'python.exe');
  const status: OfficeStatus = {
    enabled: getSettings().officeEnabled,
    officeDir: dir,
    pluginPath: officePluginDir(),
    pluginReady: existsSync(join(officePluginDir(), 'package.json')),
    pythonReady: existsSync(python),
    venvReady: venvReady(),
    skillReady: existsSync(officeSkillPath()),
  };
  if (!status.pluginReady) status.error = `安装包缺少 Office 插件资源：${officePluginDir()}`;
  else if (!status.pythonReady) status.error = `安装包缺少内置 Python：${python}`;
  return status;
}

/** 安装/修复：复制技能、建 venv、装依赖、打开开关 */
export function installOffice(): { ok: boolean; error?: string; status?: OfficeStatus } {
  const dir = officeDir();
  if (!existsSync(join(officePluginDir(), 'package.json'))) {
    return { ok: false, error: `安装包缺少 Office 插件资源：${officePluginDir()}` };
  }
  if (!existsSync(join(dir, 'python', 'python.exe'))) {
    return { ok: false, error: `安装包缺少内置 Python：${join(dir, 'python', 'python.exe')}` };
  }

  // 1. 技能（优先用单独复制的，缺失时回落到插件自带的）
  const skillSrc = [join(dir, 'skill', 'SKILL.md'), join(officePluginDir(), 'skill', 'SKILL.md')].find((p) => existsSync(p));
  if (skillSrc) {
    const target = officeSkillPath();
    mkdirSync(dirname(target), { recursive: true });
    cpSync(skillSrc, target);
    // 补一条 Windows 权限约定：写到受保护目录会被系统拒绝，看起来像“没权限调用工具”
    try {
      const text = readFileSync(target, 'utf8');
      const note = '\n\n## S-BOT 约定\n- 生成/修改的文件默认保存到当前会话工作区（当前目录）或用户文档目录；不要写到 Program Files、C:\\ 根目录、其他用户目录等需要管理员权限的位置。\n- 如果写入失败并提示 Permission denied / 拒绝访问，先换到工作区路径重试，再向用户说明是文件位置没有写权限。\n';
      if (!text.includes('## S-BOT 约定')) writeFileSync(target, text + note, 'utf8');
    } catch { /* ignore */ }
  }

  // 2. venv
  if (!venvReady()) {
    rmSync(venvDir(), { recursive: true, force: true });
    mkdirSync(dirname(venvDir()), { recursive: true });

    const created = spawnSync(join(dir, 'python', 'python.exe'), ['-m', 'venv', venvDir()], {
      encoding: 'utf8',
      timeout: 180_000,
      windowsHide: true,
    });
    if (created.status !== 0) {
      return { ok: false, error: '创建 Python 环境失败：' + (created.stderr || created.stdout || '').slice(0, 300) };
    }

    const wheels = join(dir, 'wheels');
    const installed = spawnSync(
      venvPython(),
      ['-m', 'pip', 'install', '--no-index', '--find-links', wheels, ...PINNED],
      { encoding: 'utf8', timeout: 300_000, windowsHide: true },
    );
    if (installed.status !== 0) {
      return { ok: false, error: '安装 Office 依赖失败：' + (installed.stderr || installed.stdout || '').slice(0, 300) };
    }
    writeFileSync(join(venvDir(), '.fingerprint'), PINNED.join('\n'), 'utf8');

    const check = spawnSync(venvPython(), ['-c', 'import docx, pptx, PIL, fitz'], {
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
    });
    if (check.status !== 0) {
      return { ok: false, error: '依赖校验失败：' + (check.stderr || '').slice(0, 300) };
    }
  }

  saveSettings({ officeEnabled: true });
  return { ok: true, status: officeStatus() };
}
