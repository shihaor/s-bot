import { useEffect, useState } from 'react';
import { fetchSshStatus, openSshTerminal, type SshStatus } from './api';

interface Props {
  open: boolean;
  onClose: () => void;
  onToast: (message: string) => void;
}

/**
 * Windows 下智能体的 shell 工具没法处理交互式密码提示。
 * 这里给用户开一个真实的 SSH 终端（系统自带的 ssh.exe），密码在终端里输入；
 * 连上后可以配置 SSH 密钥，后续智能体就能用非交互方式执行命令。
 */
export default function SshConnect({ open, onClose, onToast }: Props) {
  const [host, setHost] = useState('');
  const [port, setPort] = useState('22');
  const [user, setUser] = useState('');
  const [keyPath, setKeyPath] = useState('');
  const [status, setStatus] = useState<SshStatus | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    void fetchSshStatus().then(setStatus).catch(() => { /* ignore */ });
  }, [open]);

  if (!open) return null;

  async function connect() {
    if (!host.trim()) {
      onToast('先填服务器地址');
      return;
    }
    setBusy(true);
    try {
      await openSshTerminal({
        host: host.trim(),
        port: Number(port) || 22,
        user: user.trim(),
        keyPath: keyPath.trim(),
      });
      onToast('已打开 SSH 终端，密码请在终端窗口里输入');
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet">
        <div className="sheet-head">
          <h3>连接服务器（SSH 终端）</h3>
          <p>会在这台电脑上打开一个真实终端窗口，密码在窗口里输入。连上后建议配置 SSH 密钥，之后智能体就能用非交互方式执行命令。</p>
        </div>
        <div className="sheet-body">
          <div className="two">
            <label className="field">
              <span>服务器地址</span>
              <input
                className="input"
                value={host}
                onChange={(e) => setHost(e.target.value)}
                placeholder="10.201.2.38 或 example.com"
              />
            </label>
            <label className="field">
              <span>端口</span>
              <input className="input" value={port} onChange={(e) => setPort(e.target.value)} placeholder="22" />
            </label>
          </div>
          <label className="field">
            <span>用户名</span>
            <input className="input" value={user} onChange={(e) => setUser(e.target.value)} placeholder="root" />
          </label>
          <label className="field">
            <span>私钥文件（可选，留空用密码登录）</span>
            <input
              className="input"
              list="sbot-ssh-keys"
              value={keyPath}
              onChange={(e) => setKeyPath(e.target.value)}
              placeholder="C:\Users\你\.ssh\id_rsa"
            />
            <datalist id="sbot-ssh-keys">
              {(status?.keys ?? []).map((k) => <option key={k} value={k} />)}
            </datalist>
          </label>

          {status && !status.available && (
            <p className="sub" style={{ margin: '8px 0 0', color: 'var(--warn)' }}>
              没有检测到 ssh 命令：Windows 10 需要在「设置 → 应用 → 可选功能」里安装 OpenSSH 客户端。
            </p>
          )}
          {status?.version && (
            <p className="sub" style={{ margin: '8px 0 0', wordBreak: 'break-all' }}>{status.version}</p>
          )}
          <p className="sub" style={{ margin: '10px 0 0' }}>
            提示：智能体在 Windows 上无法替你做交互式密码登录，所以需要先用这个终端连上；配置好密钥后，智能体的 shell 命令就可以直接 `ssh` 执行了。
          </p>
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy} onClick={() => void connect()}>
            {busy ? '打开中…' : '打开 SSH 终端'}
          </button>
        </div>
      </div>
    </div>
  );
}
