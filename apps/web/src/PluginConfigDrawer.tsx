import { useEffect, useState } from 'react';
import {
  savePluginConfig,
  sharePluginToCenter,
  testPlugin,
  uninstallPlugin,
  type PluginConfigField,
  type PluginSummary,
} from './api';

interface Props {
  plugin: PluginSummary | null;
  onClose: () => void;
  onUpdated: (plugin: PluginSummary) => void;
  onRemoved: (id: string) => void;
  onToast: (msg: string) => void;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
}

type FormValue = string | boolean;

function buildForm(plugin: PluginSummary): Record<string, FormValue> {
  const values: Record<string, FormValue> = {};
  for (const f of plugin.fields) {
    if (f.secret) values[f.key] = '';
    else if (f.type === 'switch') values[f.key] = plugin.values[f.key] === true;
    else values[f.key] = String(plugin.values[f.key] ?? f.default ?? '');
  }
  return values;
}

/** 插件配置抽屉：在插件面板点击本地插件卡片/配置按钮后从右侧滑出，动态渲染 plugin.json 配置项 */
export function PluginConfigDrawer({ plugin, onClose, onUpdated, onRemoved, onToast, onConfirm }: Props) {
  const [form, setForm] = useState<Record<string, FormValue>>({});
  const [busy, setBusy] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [shareMsg, setShareMsg] = useState('');

  useEffect(() => {
    if (plugin) {
      setForm(buildForm(plugin));
      setTestMsg('');
      setShareMsg('');
    }
  }, [plugin?.id, plugin?.updatedAt]);

  if (!plugin) return null;

  const status = !plugin.enabled
    ? (plugin.configured ? { text: '已停用', cls: 'off' } : { text: '待配置', cls: 'warn' })
    : (plugin.configured ? { text: '已启用', cls: 'on' } : { text: '待补全配置', cls: 'warn' });

  function setValue(key: string, value: FormValue) {
    setForm((prev) => ({ ...prev, [key]: value }));
  }

  async function save(enable?: boolean) {
    if (!plugin || busy) return;
    setBusy(enable === false ? 'disable' : 'save');
    try {
      const next = await savePluginConfig(plugin.id, {
        values: form,
        ...(enable === undefined ? {} : { enabled: enable }),
      });
      onUpdated(next);
      if (enable === true) onToast(`插件「${plugin.name}」配置已保存并启用，执行引擎已重载`);
      else if (enable === false) onToast(`插件「${plugin.name}」已停用`);
      else onToast(next.enabled ? `插件「${plugin.name}」配置已保存，执行引擎已重载` : `插件「${plugin.name}」配置已保存，启用后生效`);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusy('');
    }
  }

  async function runTest() {
    if (!plugin || busy) return;
    setBusy('test');
    setTestMsg('检测中…');
    try {
      const r = await testPlugin(plugin.id);
      const text = r.ok ? `检测通过：${r.detail || '配置完整'}` : `检测失败：${r.error || '未知错误'}`;
      setTestMsg(text);
      onToast(text);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setTestMsg(`检测失败：${msg}`);
      onToast(msg);
    } finally {
      setBusy('');
    }
  }

  async function share() {
    if (!plugin || busy) return;
    setBusy('share');
    try {
      const r = await sharePluginToCenter(plugin.id);
      if (r.ok) {
        const text = `已共享到技术组件中心 v${r.version || plugin.version}${r.notified ? '，已发布消息中心通知' : ''}${r.marketUrl ? `；市场地址 ${r.marketUrl}` : ''}`;
        setShareMsg(text);
        onToast(`插件「${plugin.name}」已共享到技术组件中心${r.notified ? '并触发发布通知' : ''}`);
      } else {
        const text = `共享失败：${r.error || '未知错误'}`;
        setShareMsg(text);
        onToast(text);
      }
    } catch (e) {
      const text = `共享失败：${String((e as Error)?.message ?? e)}`;
      setShareMsg(text);
      onToast(text);
    } finally {
      setBusy('');
    }
  }

  function remove() {
    if (!plugin || busy) return;
    const p = plugin;
    onConfirm({
      title: '卸载插件',
      message: `确定卸载「${p.name}」？会同时删除插件自带的 ${p.agents.length} 个智能体、${p.skills.length} 个技能和插件配置文件，执行引擎将重载。`,
      danger: true,
      onConfirm: async () => {
        setBusy('remove');
        try {
          await uninstallPlugin(p.id);
          onRemoved(p.id);
          onClose();
          onToast(`插件「${p.name}」已卸载`);
        } catch (e) {
          onToast(String((e as Error)?.message ?? e));
        } finally {
          setBusy('');
        }
      },
    });
  }

  function renderField(f: PluginConfigField) {
    if (!plugin) return null;
    const val = form[f.key] ?? (f.secret ? '' : f.type === 'switch' ? false : String(f.default ?? ''));
    if (f.type === 'switch') {
      return (
        <div className="field plugin-field-switch" key={f.key}>
          <label className="plugin-toggle">
            <span className={`sw ${val === true ? 'on' : ''}`} onClick={() => setValue(f.key, val !== true)} />
            <span>{f.label}</span>
            {f.required && <em className="plugin-required">*</em>}
          </label>
          {f.help && <p className="sub plugin-field-help">{f.help}</p>}
        </div>
      );
    }
    if (f.type === 'select') {
      return (
        <div className="field" key={f.key}>
          <span>{f.label}{f.required && <em className="plugin-required"> *</em>}</span>
          <select className="input" value={String(val)} onChange={(e) => setValue(f.key, e.target.value)}>
            {(f.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          {f.help && <p className="sub plugin-field-help">{f.help}</p>}
        </div>
      );
    }
    if (f.type === 'textarea') {
      return (
        <div className="field" key={f.key}>
          <span>{f.label}{f.required && <em className="plugin-required"> *</em>}</span>
          <textarea
            className="input"
            rows={3}
            value={String(val)}
            onChange={(e) => setValue(f.key, e.target.value)}
            placeholder={f.placeholder || ''}
          />
          {f.help && <p className="sub plugin-field-help">{f.help}</p>}
        </div>
      );
    }
    const isSecret = f.secret === true || f.type === 'password';
    return (
      <div className="field" key={f.key}>
        <span>{f.label}{f.required && <em className="plugin-required"> *</em>}</span>
        <input
          className="input"
          type={isSecret ? 'password' : f.type === 'number' ? 'number' : 'text'}
          value={String(val)}
          onChange={(e) => setValue(f.key, e.target.value)}
          placeholder={isSecret && plugin.secretsSet[f.key] ? '已设置（不回显，留空保持不变）' : (f.placeholder || '')}
          autoComplete={isSecret ? 'new-password' : 'off'}
        />
        {isSecret && plugin.secretsSet[f.key] && <p className="sub plugin-field-help">密钥已加密保存，界面不会回显；留空表示不修改。</p>}
        {f.help && <p className="sub plugin-field-help">{f.help}</p>}
      </div>
    );
  }

  return (
    <div className="overlay plugin-drawer-mask" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="plugin-drawer">
        <div className="plugin-drawer-head">
          <div className="plugin-title">
            <span className="plugin-icon">{plugin.icon || '🧩'}</span>
            <div>
              <div className="plugin-name-row">
                <b>{plugin.name}</b>
                <span className="plugin-version">v{plugin.version}</span>
                <span className={`plugin-status ${status.cls}`}>{status.text}</span>
              </div>
              <div className="plugin-desc">{plugin.description || '（插件没有填写描述）'}</div>
              <div className="plugin-tags">
                {plugin.builtin && <i>默认插件</i>}
                {plugin.author && <i>作者 {plugin.author}</i>}
                {plugin.agents.length > 0 && <i>智能体 {plugin.agents.length}</i>}
                {plugin.skills.length > 0 && <i>技能 {plugin.skills.length}</i>}
                {plugin.mcpServers.length > 0 && <i>MCP {plugin.mcpServers.length}</i>}
              </div>
            </div>
          </div>
          <button className="plugin-drawer-close" onClick={onClose} title="关闭" aria-label="关闭">✕</button>
        </div>

        <div className="plugin-drawer-body">
          {plugin.agents.length > 0 && (
            <div className="plugin-agents">
              <span className="sub">自带智能体：</span>
              {plugin.agents.map((a) => (
                <span key={a.id} className="plugin-agent-chip" title={a.description || a.role}>
                  {a.name}<em>{a.role}</em>
                </span>
              ))}
            </div>
          )}

          {plugin.fields.length > 0 ? (
            <div className="plugin-form plugin-drawer-form">
              {plugin.fields.map((f) => renderField(f))}
            </div>
          ) : (
            <p className="sub plugin-no-config">该插件没有需要填写的配置项，点击「保存并启用」即可生效。</p>
          )}

          {!plugin.configured && (
            <p className="plugin-missing">待填写必填配置：{plugin.missingFields.join('、')}</p>
          )}
          {shareMsg && <p className={`plugin-test ${shareMsg.startsWith('已共享') ? 'ok' : 'bad'}`}>{shareMsg}</p>}
          {testMsg && <p className={`plugin-test ${testMsg.startsWith('检测通过') ? 'ok' : 'bad'}`}>{testMsg}</p>}

          <p className="sub plugin-drawer-foot-note">
            安装于 {new Date(plugin.installedAt).toLocaleString('zh-CN')} · 更新于 {new Date(plugin.updatedAt).toLocaleString('zh-CN')}
          </p>
        </div>

        <div className="plugin-drawer-foot">
          <div className="plugin-drawer-foot-actions">
            <button className="btn" disabled={!!busy} onClick={runTest}>{busy === 'test' ? '检测中…' : '测试'}</button>
            <button className="btn" disabled={!!busy} onClick={share}>{busy === 'share' ? '共享中…' : '共享到中心'}</button>
            {!plugin.builtin && (
              <button className="btn danger" disabled={!!busy} onClick={remove}>{busy === 'remove' ? '卸载中…' : '卸载'}</button>
            )}
          </div>
          <div className="plugin-drawer-foot-actions main">
            <button className="btn" disabled={!!busy} onClick={() => void save()}>{busy === 'save' ? '保存中…' : '保存配置'}</button>
            {plugin.enabled ? (
              <button className="btn" disabled={!!busy} onClick={() => void save(false)}>{busy === 'disable' ? '处理中…' : '停用'}</button>
            ) : (
              <button className="btn primary" disabled={!!busy} onClick={() => void save(true)}>保存并启用</button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
