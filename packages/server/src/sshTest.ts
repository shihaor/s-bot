import { readFileSync } from 'node:fs';
import { Client } from 'ssh2';

/**
 * 保存前试连：用保存/填写的密码或私钥连一下服务器，连上就立刻断开。
 * 不依赖 Windows 自带的 ssh.exe。
 */
export function testSshConnection(input: {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKeyPath?: string;
  privateKeyContent?: string;
  passphrase?: string;
  timeoutMs?: number;
}): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    const timeoutMs = input.timeoutMs ?? 12000;
    const conn = new Client();
    let settled = false;
    const finish = (result: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { conn.end(); } catch { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: '连接超时（12 秒）' }), timeoutMs);

    conn.on('ready', () => finish({ ok: true }));
    conn.on('error', (e) => finish({ ok: false, error: e.message }));

    const opts: Record<string, unknown> = {
      host: input.host,
      port: input.port,
      username: input.username,
      readyTimeout: timeoutMs,
    };

    if (input.privateKeyContent && input.privateKeyContent.trim()) {
      opts.privateKey = Buffer.from(input.privateKeyContent);
    } else if (input.privateKeyPath) {
      try {
        opts.privateKey = readFileSync(input.privateKeyPath);
      } catch (e) {
        finish({ ok: false, error: '读取私钥失败：' + String((e as Error).message ?? e) });
        return;
      }
    } else if (input.password) {
      opts.password = input.password;
      opts.tryKeyboard = true;
    } else {
      finish({ ok: false, error: '请填写密码或上传私钥' });
      return;
    }
    if (input.passphrase) opts.passphrase = input.passphrase;

    try {
      conn.connect(opts);
    } catch (e) {
      finish({ ok: false, error: String((e as Error).message ?? e) });
    }
  });
}
