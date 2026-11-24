import { useEffect, useRef, useState } from 'react';
import {
  createServer,
  deleteServer,
  fetchServers,
  fetchSshStatus,
  openSshTerminal,
  updateServer,
  type ServerInfo,
  type SshStatus,
} from './api';

interface Props {
  onToast: (message: string) => void;
}

interface Form {
  id?: string;
  name: string;
  host: string;
  port: string;
  username: string;
  note: string;
  keyPath: string;
  keyName: string;
  keyContent?: string;
  clearKey: boolean;
}

const EMPTY: Form = {
  name: '',
  host: '',
  port: '22',
  username: 'root',
  note: '',
  keyPath: '',
  keyName: '',
  keyContent: undefined,
  clearKey: false,
};

export default function ServersPage({ onToast }: Props) {
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [form, setForm] = useState<Form>({ ...EMPTY });
  const [busy, setBusy] = useState(false);
  const [ssh, setSsh] = useState<SshStatus | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refresh();
    void fetchSshStatus().then(setSsh).catch(() => { /* ignore */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(s: ServerInfo) {
    setForm({
      id: s.id,
      name: s.name,
      host: s.host,
      port: String(s.port),
      username: s.username,
      note: s.note,
      keyPath: s.keyPath,
      keyName: s.keyName,
      keyContent: undefined,
      clearKey: false,
    });
  }

  async function refresh(selectId?: string) {
    try {
      const list = await fetchServers();
      setServers(list);
      if (selectId) {
        const s = list.find((x) => x.id === selectId);
        if (s) pick(s);
      }
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  async function uploadKey(file: File | null) {
    if (!file) return;
    if (file.size > 200_000) {
      onToast('私钥文件太大');
      return;
    }
    const text = await file.text();
    if (!/PRIVATE KEY/.test(text)) {
      onToast('这不是有效的私钥文件（缺少 PRIVATE KEY）');
      return;
    }
    setForm((f) => ({ ...f, keyContent: text, keyName: file.name, clearKey: false }));
  }

  async function save() {
    if (!form.host.trim()) {
      onToast('先填服务器地址');
      return;
    }
    setBusy(true);
    try {
      const base = {
        name: form.name.trim() || form.host.trim(),
        host: form.host.trim(),
        port: Number(form.port) || 22,
        username: form.username.trim(),
        note: form.note.trim(),
        keyContent: form.keyContent,
        keyName: form.keyName || undefined,
        clearKey: form.clearKey,
      };
      const saved = form.id ? await updateServer(form.id, base) : await createServer(base);
      onToast(form.id ? '已保存' : '已添加服务器');
      await refresh(saved.id);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function remove() {
    if (!form.id) return;
    if (!window.confirm(`删除「${form.name || form.host}」？私钥文件也会一并删除。`)) return;
    setBusy(true);
    try {
      await deleteServer(form.id);
      onToast('已删除');
      setForm({ ...EMPTY });
      await refresh();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    if (!form.id) {
      onToast('先保存服务器，再打开终端');
      return;
    }
    try {
      await openSshTerminal({ serverId: form.id });
      onToast('已打开 SSH 终端，密码在终端窗口里输入');
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  return (
    <div className="page servers">
      <div className="page-head">
        <div>
          <h2>服务器维护</h2>
          <p>保存常用服务器和私钥；智能体会按这里的密钥非交互连接，临时登录可以用「打开 SSH 终端」。</p>
        </div>
        <div className="head-actions">
          <button className="btn primary" onClick={() => setForm({ ...EMPTY })}>+ 新增服务器</button>
        </div>
      </div>

      {ssh && !ssh.available && (
        <div className="skill-error">
          <span>没有检测到 ssh：Windows 10 需要在「设置 → 应用 → 可选功能」里安装 OpenSSH 客户端。</span>
        </div>
      )}

      <div style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
        <div style={{ width: 290, flex: '0 0 290px' }}>
          {servers.length === 0 ? (
            <div className="kb-empty">还没有服务器，右边填好信息后保存</div>
          ) : (
            servers.map((s) => (
              <button
                key={s.id}
                className={`kb-item ${form.id === s.id ? 'sel' : ''}`}
                style={{ width: '100%', marginBottom: 8, textAlign: 'left' }}
                onClick={() => pick(s)}
              >
                <span className="kb-meta">
                  <span className="kb-name">{s.name || s.host}</span>
                  <span className="kb-sub">
                    {s.username ? `${s.username}@` : ''}{s.host}:{s.port}
                    {s.keyName ? ' · 密钥' : ''}
                  </span>
                </span>
                <span className="tick">{form.id === s.id ? '✓' : ''}</span>
              </button>
            ))
          )}
        </div>

        <div className="set-card" style={{ flex: 1, margin: 0 }}>
          <div className="two">
            <label className="field">
              <span>名称</span>
              <input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="堡垒机 / 测试服" />
            </label>
            <label className="field">
              <span>服务器地址</span>
              <input className="input" value={form.host} onChange={(e) => setForm({ ...form, host: e.target.value })} placeholder="10.201.2.38 或 example.com" />
            </label>
          </div>
          <div className="two">
            <label className="field">
              <span>端口</span>
              <input className="input" value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} placeholder="22" />
            </label>
            <label className="field">
              <span>用户名</span>
              <input className="input" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} placeholder="root" />
            </label>
          </div>
          <label className="field">
            <span>备注</span>
            <input className="input" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="用途 / 负责人" />
          </label>

          <label className="field">
            <span>私钥文件（上传后保存在本机，供智能体非交互连接）</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input
                ref={fileRef}
                type="file"
                style={{ display: 'none' }}
                onChange={(e) => void uploadKey(e.target.files?.[0] ?? null)}
              />
              <button className="btn" type="button" onClick={() => fileRef.current?.click()}>上传私钥</button>
              <span className="sub" style={{ margin: 0 }}>
                {form.keyContent
                  ? `待保存：${form.keyName}`
                  : form.keyPath
                    ? `已有：${form.keyName || '私钥'}`
                    : '未上传（只能手动用密码登录）'}
              </span>
              {(form.keyPath || form.keyContent) && (
                <button
                  className="btn"
                  type="button"
                  onClick={() => setForm({ ...form, keyContent: undefined, keyName: '', keyPath: '', clearKey: true })}
                >
                  移除
                </button>
              )}
            </div>
          </label>
          <p className="sub" style={{ margin: '6px 0 0' }}>
            私钥只保存在本机数据目录，不会上传到服务端。智能体连接时会自动带上 `StrictHostKeyChecking=accept-new` 和 `BatchMode=yes`，不会卡在交互提示。
          </p>

          <div className="settings-actions">
            <button className="btn primary" disabled={busy} onClick={() => void save()}>
              {busy ? '保存中…' : form.id ? '保存修改' : '保存'}
            </button>
            <button className="btn" disabled={busy || !form.id} onClick={() => void connect()}>打开 SSH 终端</button>
            <button className="btn" disabled={busy || !form.id} onClick={() => void remove()}>删除</button>
          </div>
          <p className="sub" style={{ margin: '8px 0 0' }}>
            「打开 SSH 终端」会在这台电脑上弹出系统终端窗口，**密码在窗口里输入**（输入时不显示）；没有私钥的服务器只能这样手动登录，智能体连接需要私钥。
          </p>
        </div>
      </div>
    </div>
  );
}
