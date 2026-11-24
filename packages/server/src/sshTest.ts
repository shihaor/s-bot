import { readFileSync } from 'node:fs';
import ssh2 from 'ssh2';

const { Client, utils: sshUtils } = ssh2;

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

/** 用密码/私钥连上去执行一条非交互命令（用于给智能体装公钥） */
export function runSshCommand(
  input: {
    host: string;
    port: number;
    username: string;
    password?: string;
    privateKeyPath?: string;
    privateKeyContent?: string;
    passphrase?: string;
  },
  command: string,
  timeoutMs = 25000,
): Promise<{ ok: boolean; error?: string; output?: string }> {
  return new Promise((resolve) => {
    const conn = new Client();
    let settled = false;
    const finish = (result: { ok: boolean; error?: string; output?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { conn.end(); } catch { /* ignore */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, error: '执行超时' }), timeoutMs);

    conn.on('ready', () => {
      conn.exec(command, (err, stream) => {
        if (err) {
          finish({ ok: false, error: err.message });
          return;
        }
        let out = '';
        stream.on('data', (d: Buffer) => { out += d.toString(); });
        stream.stderr.on('data', (d: Buffer) => { out += d.toString(); });
        stream.on('close', (code: number | null) => {
          finish({ ok: code === 0, output: out.slice(0, 2000), error: code === 0 ? undefined : `退出码 ${code}` });
        });
      });
    });
    conn.on('error', (e) => finish({ ok: false, error: e.message }));

    const opts: Record<string, unknown> = { host: input.host, port: input.port, username: input.username, readyTimeout: timeoutMs };
    if (input.privateKeyContent && input.privateKeyContent.trim()) opts.privateKey = Buffer.from(input.privateKeyContent);
    else if (input.privateKeyPath) opts.privateKey = readFileSync(input.privateKeyPath);
    else if (input.password) { opts.password = input.password; opts.tryKeyboard = true; }
    else { finish({ ok: false, error: '请填写密码或上传私钥' }); return; }
    if (input.passphrase) opts.passphrase = input.passphrase;
    try { conn.connect(opts); } catch (e) { finish({ ok: false, error: String((e as Error).message ?? e) }); }
  });
}

/** 生成一对 ed25519 密钥（OpenSSH 格式） */
export function generateAgentKeyPair(): { publicKey: string; privateKey: string } {
  const pair = sshUtils.generateKeyPairSync('ed25519');
  return { publicKey: pair.public, privateKey: pair.private };
}
