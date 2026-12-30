/**
 * Seafile 同步：带打开密码的文件（PDF / Office）识别与解密。
 *
 * 实现方式：
 * - 文件格式/是否加密通过内置 Python 辅助脚本检测（PDF 用 PyMuPDF，Office 用 msoffcrypto-tool），
 *   依赖 S-BOT Office 离线运行时（office.zip 内的 Python 3.12 + 离线 wheels，内网无需联网）；
 * - 本模块只接收 Buffer、返回解密后的 Buffer；密码只通过子进程 stdin 的 JSON 传递，
 *   不出现在命令行参数、日志或错误信息里；
 * - 不负责写入同步状态（由 seafileSync.ts 管理）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ensureDecryptPython } from './office.js';

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const tempDir = join(dataDir, 'seafile-sync-tmp');

export type SeafileEncryptionKind = '' | 'pdf' | 'office';

export interface SeafileDetectResult {
  container: 'pdf' | 'ole2' | 'zip' | 'other';
  /** 识别出的真实格式（小写扩展名），如 pdf / docx / xlsx / xls / doc / ppt / pptx */
  format: string;
  encrypted: boolean;
  encryptionKind: SeafileEncryptionKind;
}

export interface SeafileDecryptResult {
  buffer: Buffer;
  format: string;
  encryptionKind: SeafileEncryptionKind;
}

export class SeafileCryptoError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'SeafileCryptoError';
    this.code = code;
  }
}

const OFFICE_FORMATS = new Set(['docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt']);
export const KNOWN_REAL_FORMATS = new Set(['pdf', ...OFFICE_FORMATS]);

function extOf(name: string): string {
  const idx = String(name ?? '').lastIndexOf('.');
  return idx > 0 ? String(name).slice(idx + 1).toLowerCase() : '';
}

/**
 * 内置 Python 辅助脚本（通过 stdin JSON 通信；stdout 只输出一行 JSON）。
 * 注意：不要在这里打印任何 payload 内容，避免密码进入日志/错误信息。
 */
const CRYPTO_HELPER_PY = String.raw`import sys
import os
import json
import zipfile


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False))
    sys.stdout.flush()


def sniff_container(path):
    try:
        with open(path, 'rb') as f:
            head = f.read(8)
    except Exception:
        return 'other'
    if head.startswith(b'%PDF-'):
        return 'pdf'
    if head.startswith(b'PK\x03\x04') or head.startswith(b'PK\x05\x06'):
        return 'zip'
    if head == b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1':
        return 'ole2'
    return 'other'


def zip_format(path):
    try:
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
        if any(n.startswith('word/') for n in names):
            return 'docx'
        if any(n.startswith('xl/') for n in names):
            return 'xlsx'
        if any(n.startswith('ppt/') for n in names):
            return 'pptx'
    except Exception:
        pass
    return ''


def ole_streams(path):
    try:
        import olefile
        with olefile.OleFileIO(path) as ole:
            return ['/'.join(parts) for parts in ole.listdir()]
    except Exception:
        return []


def ole_format(streams, ext=''):
    low = {s.lower() for s in streams}
    if 'worddocument' in low:
        return 'doc'
    if 'workbook' in low or 'book' in low:
        return 'xls'
    if 'powerpoint document' in low:
        return 'ppt'
    if 'encryptedpackage' in low or 'encryptioninfo' in low:
        return ext if ext in ('docx', 'xlsx', 'pptx') else ''
    return ''


def detect_office(path, ext):
    streams = ole_streams(path)
    fmt = ole_format(streams, ext)
    try:
        import msoffcrypto
        with open(path, 'rb') as f:
            office = msoffcrypto.OfficeFile(f)
            enc = bool(office.is_encrypted())
        if not fmt:
            fmt = ext if ext in ('docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt') else ''
        return enc, fmt
    except Exception:
        low = {s.lower() for s in streams}
        enc = ('encryptedpackage' in low) or ('encryptioninfo' in low)
        if not fmt:
            fmt = ext if ext in ('docx', 'xlsx', 'pptx', 'doc', 'xls', 'ppt') else ''
        return enc, fmt


def real_format_after_decrypt(path, fallback_ext):
    c = sniff_container(path)
    if c == 'pdf':
        return 'pdf'
    if c == 'zip':
        f = zip_format(path)
        return f if f else (fallback_ext or 'zip')
    if c == 'ole2':
        f = ole_format(ole_streams(path), '')
        return f if f else fallback_ext
    return fallback_ext


def op_detect(payload):
    path = payload.get('path')
    ext = (payload.get('ext') or '').lower()
    c = sniff_container(path)
    if c == 'pdf':
        import fitz
        doc = fitz.open(path)
        try:
            enc = bool(doc.needs_pass)
            if enc and doc.authenticate(''):
                enc = False  # 仅所有者密码限制，空密码即可打开，无需用户输入
        finally:
            doc.close()
        return {'ok': True, 'container': 'pdf', 'format': 'pdf', 'encrypted': enc, 'kind': 'pdf' if enc else ''}
    if c == 'ole2':
        enc, fmt = detect_office(path, ext)
        return {'ok': True, 'container': 'ole2', 'format': fmt, 'encrypted': enc, 'kind': 'office' if enc else ''}
    if c == 'zip':
        fmt = zip_format(path) or (ext if ext in ('docx', 'xlsx', 'pptx') else '')
        return {'ok': True, 'container': 'zip', 'format': fmt, 'encrypted': False, 'kind': ''}
    return {'ok': True, 'container': 'other', 'format': ext, 'encrypted': False, 'kind': ''}


def op_decrypt(payload):
    path = payload.get('path')
    out = payload.get('outPath')
    password = payload.get('password') or ''
    ext = (payload.get('ext') or '').lower()
    c = sniff_container(path)
    if c == 'pdf':
        import fitz
        doc = fitz.open(path)
        try:
            if doc.needs_pass and not doc.authenticate(password):
                return {'ok': False, 'code': 'BAD_PASSWORD', 'message': 'PDF 文件密码不正确'}
            doc.save(out, encryption=fitz.PDF_ENCRYPT_NONE, garbage=1, deflate=True)
        finally:
            doc.close()
        fmt = 'pdf'
        kind = 'pdf'
    elif c == 'ole2':
        import msoffcrypto
        try:
            with open(path, 'rb') as f:
                office = msoffcrypto.OfficeFile(f)
                if not office.is_encrypted():
                    return {'ok': False, 'code': 'NOT_ENCRYPTED', 'message': '文件未加密，无需解密'}
                office.load_key(password=password)
                with open(out, 'wb') as of:
                    office.decrypt(of)
        except Exception as e:
            name = type(e).__name__
            low = str(e).lower()
            if 'invalidkey' in name.lower() or 'password' in low or 'key' in name.lower():
                return {'ok': False, 'code': 'BAD_PASSWORD', 'message': 'Office 文件密码不正确'}
            if 'decrypt' in name.lower():
                return {'ok': False, 'code': 'BAD_PASSWORD', 'message': 'Office 文件密码不正确或文件已损坏'}
            return {'ok': False, 'code': 'UNSUPPORTED', 'message': '该 Office 文件的加密方式暂不支持自动解密（' + name + '）'}
        fmt = real_format_after_decrypt(out, ext)
        kind = 'office'
    else:
        return {'ok': False, 'code': 'UNSUPPORTED', 'message': '该文件不是受支持的带密码 PDF / Office 文档'}
    try:
        size = os.path.getsize(out)
    except Exception:
        size = 0
    if size <= 0:
        return {'ok': False, 'code': 'DECRYPT_FAILED', 'message': '解密后输出为空，文件可能已损坏'}
    return {'ok': True, 'format': fmt, 'kind': kind}


def main():
    try:
        payload = json.load(sys.stdin)
        op = payload.get('op')
        if op == 'detect':
            res = op_detect(payload)
        elif op == 'decrypt':
            res = op_decrypt(payload)
        else:
            res = {'ok': False, 'code': 'BAD_OP', 'message': 'unknown op'}
    except Exception as e:
        res = {'ok': False, 'code': 'PYTHON_ERROR', 'message': '解密辅助脚本异常：' + type(e).__name__ + ': ' + str(e)[:240]}
    emit(res)


if __name__ == '__main__':
    main()
`;

interface HelperResponse {
  ok: boolean;
  code?: string;
  message?: string;
  container?: SeafileDetectResult['container'];
  format?: string;
  encrypted?: boolean;
  kind?: SeafileEncryptionKind;
}

function helperScriptPath(): string {
  mkdirSync(tempDir, { recursive: true });
  const p = join(tempDir, '_crypto_helper.py');
  try {
    if (!existsSync(p) || readFileSync(p, 'utf8') !== CRYPTO_HELPER_PY) writeFileSync(p, CRYPTO_HELPER_PY, 'utf8');
  } catch { /* 写入失败时 spawn 会报明确错误 */ }
  return p;
}

async function runCryptoHelper(payload: Record<string, unknown>, timeoutMs = 120_000): Promise<HelperResponse> {
  const python = await ensureDecryptPython();
  const script = helperScriptPath();
  return new Promise<HelperResponse>((resolvePromise, rejectPromise) => {
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    const cap = (text: string, chunk: Buffer | string) => (text + chunk.toString()).slice(-64 * 1024);
    let child;
    try {
      child = spawn(python, [script], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      });
    } catch (e) {
      rejectPromise(new Error(`无法启动解密辅助脚本：${String((e as Error)?.message ?? e)}`));
      return;
    }
    const done = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill(); } catch { /* ignore */ }
      done(() => rejectPromise(new SeafileCryptoError('DECRYPT_TIMEOUT', '解密处理超时，文件可能过大或已损坏')));
    }, timeoutMs);
    // 子进程提前退出时 stdin 可能异步触发 EPIPE error；没有监听器会变成未捕获异常导致主进程退出
    child.stdin?.on('error', () => { /* ignore EPIPE */ });
    child.stdout?.on('data', (d: Buffer) => { stdout = cap(stdout, d); });
    child.stderr?.on('data', (d: Buffer) => { stderr = cap(stderr, d); });
    child.on('error', (e) => done(() => rejectPromise(new Error(`无法执行解密辅助脚本：${e.message}`))));
    child.on('close', (code) => {
      done(() => {
        if (timedOut) return;
        const lines = stdout.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        const last = lines[lines.length - 1] ?? '';
        let parsed: HelperResponse | null = null;
        try { parsed = last ? JSON.parse(last) as HelperResponse : null; } catch { /* invalid */ }
        if (!parsed) {
          // 不把完整 stdout/stderr 回传，避免任何潜在敏感信息进入日志或界面；只给退出码与截断后的末段
          const hint = (stderr || stdout).replace(/\s+/g, ' ').trim().slice(-300);
          rejectPromise(new SeafileCryptoError('HELPER_FAILED', `解密辅助脚本执行失败（退出码 ${code ?? '未知'}）${hint ? `：${hint}` : ''}`));
          return;
        }
        if (!parsed.ok) {
          rejectPromise(new SeafileCryptoError(parsed.code || 'DECRYPT_FAILED', parsed.message || '解密失败'));
          return;
        }
        resolvePromise(parsed);
      });
    });
    try {
      child.stdin?.write(JSON.stringify(payload));
      child.stdin?.end();
    } catch { /* 子进程提前退出时由 close/error 处理 */ }
  });
}

function randomTmpName(prefix: string): string {
  return join(tempDir, `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}.bin`);
}

function safeUnlink(p: string): void {
  try { if (existsSync(p)) unlinkSync(p); } catch { /* ignore */ }
}

async function zipFormatOfBuffer(buffer: Buffer): Promise<string> {
  try {
    const mod = await import('adm-zip');
    const AdmZip = (mod as unknown as { default: new (p: Buffer) => { getEntries: () => Array<{ entryName: string }> } }).default;
    const names = new AdmZip(buffer).getEntries().map((e) => e.entryName.replace(/\\/g, '/'));
    if (names.some((n) => n.startsWith('word/'))) return 'docx';
    if (names.some((n) => n.startsWith('xl/'))) return 'xlsx';
    if (names.some((n) => n.startsWith('ppt/'))) return 'pptx';
  } catch { /* 不是合法 zip 或无法读取 */ }
  return '';
}

function sniffMagic(buffer: Buffer): 'pdf' | 'zip' | 'ole2' | 'other' {
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05)) return 'zip';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'ole2';
  return 'other';
}

/**
 * 识别文件真实格式及是否带打开密码。
 * - PDF / OLE2 Office 交给内置 Python 辅助脚本检测；
 * - ZIP 容器（OOXML、或普通压缩包）在 Node 侧用 adm-zip 查看条目判断 docx/xlsx/pptx；
 * - 其他按扩展名处理。
 */
export async function detectSeafileFile(buffer: Buffer, name: string): Promise<SeafileDetectResult> {
  const ext = extOf(name);
  const magic = sniffMagic(buffer);
  if (magic === 'zip') {
    const fmt = (await zipFormatOfBuffer(buffer)) || (['docx', 'xlsx', 'pptx'].includes(ext) ? ext : '');
    return { container: 'zip', format: fmt, encrypted: false, encryptionKind: '' };
  }
  if (magic === 'other') {
    return { container: 'other', format: ext, encrypted: false, encryptionKind: '' };
  }
  mkdirSync(tempDir, { recursive: true });
  const tmp = randomTmpName('det');
  try {
    writeFileSync(tmp, buffer);
    const res = await runCryptoHelper({ op: 'detect', path: tmp, ext }, 60_000);
    const container: SeafileDetectResult['container'] = magic === 'pdf' ? 'pdf' : 'ole2';
    const format = String(res.format || '').toLowerCase() || (container === 'pdf' ? 'pdf' : ext);
    return {
      container,
      format,
      encrypted: !!res.encrypted,
      encryptionKind: (res.kind || '') as SeafileEncryptionKind,
    };
  } finally {
    safeUnlink(tmp);
  }
}

/** 使用用户本次提供的密码解密带密码的 PDF / Office 文件，返回解密后的 Buffer 与真实格式 */
export async function decryptSeafileBuffer(buffer: Buffer, name: string, password: string): Promise<SeafileDecryptResult> {
  const ext = extOf(name);
  mkdirSync(tempDir, { recursive: true });
  const tmpIn = randomTmpName('enc');
  const tmpOut = randomTmpName('dec');
  try {
    writeFileSync(tmpIn, buffer);
    const res = await runCryptoHelper({ op: 'decrypt', path: tmpIn, outPath: tmpOut, ext, password }, 180_000);
    if (!existsSync(tmpOut)) throw new SeafileCryptoError('DECRYPT_FAILED', '解密后未生成输出文件');
    const out = readFileSync(tmpOut);
    if (!out.length) throw new SeafileCryptoError('DECRYPT_FAILED', '解密后输出为空');
    const kind = (res.kind || '') as SeafileEncryptionKind;
    let format = String(res.format || '').toLowerCase();
    if (!format) {
      // 兜底：按解密后内容再识别一次（帮助处理扩展名不准确的场景）
      if (out.length >= 5 && out.subarray(0, 5).toString('latin1') === '%PDF-') format = 'pdf';
      else {
        const m = sniffMagic(out);
        if (m === 'zip') format = (await zipFormatOfBuffer(out)) || ext;
        else if (m === 'ole2') {
          // 旧版 OLE2 输出：借助 helper detect 获取真实格式
          try {
            const det = await detectSeafileFile(out, name);
            format = det.format || ext;
          } catch { format = ext; }
        } else format = ext;
      }
    }
    return { buffer: out, format, encryptionKind: kind };
  } finally {
    safeUnlink(tmpIn);
    safeUnlink(tmpOut);
  }
}

/** 把真实格式映射为用于 RAGFlow 上传/文档名的扩展名（扩展名与真实格式不一致时修正；原 Seafile 文件名不动） */
export function uploadExtFor(originalName: string, realFormat: string): string {
  const orig = extOf(originalName);
  const fmt = String(realFormat || '').toLowerCase();
  if (KNOWN_REAL_FORMATS.has(fmt) && fmt !== orig) return fmt;
  return orig;
}

/** 替换路径末尾的扩展名（用于上传给 RAGFlow 的文档名；只改显示名，不改 Seafile 实际路径） */
export function replacePathExt(filePath: string, newExt: string): string {
  const ext = String(newExt || '').replace(/^\./, '').toLowerCase();
  if (!ext) return filePath;
  const slash = filePath.lastIndexOf('/');
  const dot = filePath.lastIndexOf('.');
  if (dot > slash) return `${filePath.slice(0, dot)}.${ext}`;
  return `${filePath}.${ext}`;
}

export function mimeForExt(ext: string): string {
  switch (String(ext || '').toLowerCase()) {
    case 'pdf': return 'application/pdf';
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case 'doc': return 'application/msword';
    case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'xls': return 'application/vnd.ms-excel';
    case 'pptx': return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    case 'ppt': return 'application/vnd.ms-powerpoint';
    case 'md': return 'text/markdown';
    case 'txt': return 'text/plain';
    case 'html': case 'htm': return 'text/html';
    case 'csv': return 'text/csv';
    default: return 'application/octet-stream';
  }
}

export function encryptionLabel(kind: string, format?: string): string {
  const fmt = String(format || '').toLowerCase();
  if (kind === 'pdf') return 'PDF 已加密';
  if (kind === 'office') {
    if (fmt === 'doc' || fmt === 'xls' || fmt === 'ppt') return `旧版 Office（.${fmt}）已加密`;
    if (fmt === 'docx' || fmt === 'xlsx' || fmt === 'pptx') return `Office（.${fmt}）已加密`;
    return 'Office 文档已加密';
  }
  return '文件已加密';
}
