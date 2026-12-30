import { useEffect, useRef, useState } from 'react';
import ServerTerminal from './ServerTerminal';
import {
  createServer,
  deleteServer,
  fetchServers,
  installAgentKey,
  openSshTerminal,
  testServerConnection,
  updateServer,
  type ServerInfo,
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
  password: string;
  passphrase: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
  clearPassword: boolean;
  clearPassphrase: boolean;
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
  password: '',
  passphrase: '',
  hasPassword: false,
  hasPassphrase: false,
  clearPassword: false,
  clearPassphrase: false,
};

export default function ServersPage({ onToast }: Props) {
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [form, setForm] = useState<Form>({ ...EMPTY });
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [terminalFor, setTerminalFor] = useState<ServerInfo | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pick(s: ServerInfo) {
    setTerminalFor((cur) => (cur && cur.id !== s.id ? null : cur));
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
      password: '',
      passphrase: '',
      hasPassword: s.hasPassword,
      hasPassphrase: s.hasPassphrase,
      clearPassword: false,
      clearPassphrase: false,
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
        password: form.password ? form.password : undefined,
        passphrase: form.passphrase ? form.passphrase : undefined,
        clearPassword: form.clearPassword,
        clearPassphrase: form.clearPassphrase,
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
      const removedId = form.id;
      await deleteServer(removedId);
      onToast('已删除');
      setTerminalFor((cur) => (cur && cur.id === removedId ? null : cur));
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
      onToast('已打开 SSH 终端');
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  function toggleEmbeddedTerminal() {
    if (!form.id) {
      onToast('先保存服务器，再打开内嵌终端');
      return;
    }
    if (terminalFor?.id === form.id) {
      setTerminalFor(null);
      return;
    }
    const target = servers.find((s) => s.id === form.id);
    if (!target) {
      onToast('找不到服务器记录，请刷新后重试');
      return;
    }
    setTerminalFor(target);
  }

  async function installKey() {
    if (!form.id) {
      onToast('先保存服务器');
      return;
    }
    if (!form.password && !form.hasPassword && !form.keyPath && !form.keyContent) {
      onToast('先填密码或上传私钥，再给智能体配置密钥');
      return;
    }
    if (!window.confirm('会用保存的密码登录一次，把公钥写入服务器 ~/.ssh/authorized_keys，之后智能体就能非交互连接。继续？')) return;
    setBusy(true);
    try {
      // 刚填的密码还没保存：先落库，否则装密钥时用的还是旧密码
      if (form.password || form.passphrase || form.clearPassword || form.clearPassphrase) {
        await updateServer(form.id, {
          password: form.password || undefined,
          passphrase: form.passphrase || undefined,
          clearPassword: form.clearPassword,
          clearPassphrase: form.clearPassphrase,
        });
        setForm((f) => ({ ...f, hasPassword: f.hasPassword || !!f.password, password: '', passphrase: '', clearPassword: false, clearPassphrase: false }));
      }
      const s = await installAgentKey(form.id);
      onToast('已给智能体配置密钥');
      await refresh(s.id);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {    if (!form.host.trim()) {
      onToast('先填服务器地址');
      return;
    }
    setTesting(true);
    try {
      const r = await testServerConnection({
        serverId: form.id,
        host: form.host.trim(),
        port: Number(form.port) || 22,
        user: form.username.trim(),
        password: form.password || undefined,
        passphrase: form.passphrase || undefined,
        keyPath: form.clearKey ? '' : form.keyPath,
        keyContent: form.keyContent,
      });
      onToast(r.ok ? '连接成功，可以保存了' : '连接失败：' + (r.error || '未知错误'));
    } catch (e) {
      onToast('连接失败：' + String((e as Error).message ?? e));
    } finally {
      setTesting(false);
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
                    {s.hasPassword ? ' · 密码' : ''}
                    {s.keyPath ? ' · 智能体可连接' : ' · 智能体不可用（未配密钥）'}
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
                    : '未上传（用密码连接）'}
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
              <button
                className="btn"
                type="button"
                disabled={busy || !form.id}
                onClick={() => void installKey()}
                title="用保存的密码登录一次，把公钥写到服务器，之后智能体可非交互连接"
              >
                为智能体配置密钥
              </button>
            </div>
          </label>
          <div className="two">
            <label className="field">
              <span>密码（保存后可直接连接）</span>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  className="input"
                  type="password"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value, clearPassword: false })}
                  placeholder={form.hasPassword && !form.clearPassword ? '已保存密码，留空不修改' : '服务器登录密码'}
                />
                {form.hasPassword && !form.clearPassword && (
                  <button
                    className="btn"
                    type="button"
                    onClick={() => setForm({ ...form, clearPassword: true, password: '' })}
                  >
                    清除
                  </button>
                )}
              </div>
            </label>
            <label className="field">
              <span>私钥口令（可选）</span>
              <input
                className="input"
                type="password"
                value={form.passphrase}
                onChange={(e) => setForm({ ...form, passphrase: e.target.value, clearPassphrase: false })}
                placeholder={form.hasPassphrase && !form.clearPassphrase ? '已保存口令，留空不修改' : '私钥有口令时填写'}
              />
            </label>
          </div>

          {!form.keyPath && !form.keyContent && (
            <p className="sub" style={{ margin: '6px 0 0', color: 'var(--warn)' }}>
              智能体还连不了这台服务器：上传私钥，或保存密码后点「为智能体配置密钥」。
            </p>
          )}
          <p className="sub" style={{ margin: '6px 0 0' }}>
            私钥只保存在本机数据目录，不会上传到服务端。只有密码的服务器：保存密码后点「为智能体配置密钥」，会用密码登录一次、自动把公钥写进服务器的 ~/.ssh/authorized_keys，之后智能体就能非交互连接（密码不会给模型）。
          </p>

          <div className="settings-actions">
            <button className="btn" disabled={testing || busy} onClick={() => void testConnection()}>
              {testing ? '测试中…' : '测试连接'}
            </button>
            <button className="btn primary" disabled={busy || testing} onClick={() => void save()}>
              {busy ? '保存中…' : form.id ? '保存修改' : '保存'}
            </button>
            <button className="btn" disabled={busy || !form.id} onClick={() => void connect()}>打开 SSH 终端</button>
            <button className="btn" disabled={busy || !form.id} onClick={toggleEmbeddedTerminal}>
              {terminalFor?.id === form.id ? '关闭内嵌终端' : '内嵌终端'}
            </button>
            <button className="btn" disabled={busy || !form.id} onClick={() => void remove()}>删除</button>
          </div>
          <p className="sub" style={{ margin: '8px 0 0' }}>
            保存前可以先点「测试连接」验证密码/私钥；「打开 SSH 终端」会用独立终端进程直接连接；「内嵌终端」在当前页面内打开交互式终端（xterm.js + ssh2），保存了密码或私钥即可直接登录。智能体连接仍需要私钥。
          </p>
        </div>
      </div>
      {terminalFor && (
        <ServerTerminal
          key={terminalFor.id}
          serverId={terminalFor.id}
          serverLabel={`${terminalFor.name || terminalFor.host} · ${terminalFor.username ? `${terminalFor.username}@` : ''}${terminalFor.host}:${terminalFor.port}`}
          onClose={() => setTerminalFor(null)}
          onToast={onToast}
        />
      )}
    </div>
  );
}
