import { readFileSync } from 'node:fs';
import { Client } from 'ssh2';

/**
 * 独立的 SSH 终端进程：由 S-BOT 服务端用保存的密码/私钥拉起，
 * 不依赖 Windows 自带的 ssh.exe。在新控制台里跑，就是用户看到的终端窗口。
 */

const host = process.env.SSH_HOST ?? '';
const port = Number(process.env.SSH_PORT || 22);
const username = process.env.SSH_USER ?? '';
const password = process.env.SSH_PASSWORD ?? '';
const keyPath = process.env.SSH_KEY ?? '';
const passphrase = process.env.SSH_PASSPHRASE ?? '';

if (!host) {
  console.error('缺少服务器地址 (SSH_HOST)');
  process.exit(1);
}

const conn = new Client();

conn.on('ready', () => {
  conn.shell(
    { term: 'xterm-256color', cols: process.stdout.columns || 120, rows: process.stdout.rows || 30 },
    (err, stream) => {
      if (err) {
        console.error('打开终端失败:', err.message);
        setTimeout(() => process.exit(1), 3000);
        return;
      }
      stream.on('close', () => {
        conn.end();
        setTimeout(() => process.exit(0), 200);
      });
      stream.on('data', (d: Buffer) => process.stdout.write(d));
      stream.stderr.on('data', (d: Buffer) => process.stderr.write(d));

      if (process.stdin.isTTY) process.stdin.setRawMode(true);
      process.stdin.resume();
      process.stdin.on('data', (d: Buffer) => stream.write(d));
      process.stdout.on('resize', () => {
        try { stream.setWindow(process.stdout.rows || 30, process.stdout.columns || 120, 0, 0); } catch { /* ignore */ }
      });
    },
  );
});

conn.on('keyboard-interactive', (_name, _instructions, _lang, _prompts, finish) => {
  finish([password]);
});

conn.on('error', (e) => {
  console.error('连接失败:', e.message);
  setTimeout(() => process.exit(1), 3000);
});

const opts: Record<string, unknown> = { host, port, username, readyTimeout: 20000 };
if (keyPath) {
  try {
    opts.privateKey = readFileSync(keyPath);
  } catch (e) {
    console.error('读取私钥失败:', String((e as Error).message ?? e));
    setTimeout(() => process.exit(1), 3000);
    process.exitCode = 1;
  }
  if (passphrase) opts.passphrase = passphrase;
} else if (password) {
  opts.password = password;
  opts.tryKeyboard = true;
} else {
  console.error('没有保存密码或私钥，无法连接');
  setTimeout(() => process.exit(1), 3000);
  process.exitCode = 1;
}

if (!process.exitCode) conn.connect(opts);
