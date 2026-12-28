import { useEffect, useRef, useState } from 'react';
import {
  fetchPlugins,
  fetchSettings,
  patchSettings,
  savePluginConfig,
  sharePluginToCenter,
  testPlugin,
  uninstallPlugin,
  type PluginConfigField,
  type PluginSummary,
} from './api';

interface Props {
  onToast: (msg: string) => void;
  onSaved: () => void;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
  /** 从插件市场加载插件后跳转过来，滚动并高亮对应插件卡片 */
  focusPluginId?: string | null;
  onPluginFocusHandled?: () => void;
}

type FormValue = string | boolean;

function initialForms(list: PluginSummary[]): Record<string, Record<string, FormValue>> {
  const out: Record<string, Record<string, FormValue>> = {};
  for (const p of list) {
    const values: Record<string, FormValue> = {};
    for (const f of p.fields) {
      if (f.secret) values[f.key] = '';
      else if (f.type === 'switch') values[f.key] = p.values[f.key] === true;
      else values[f.key] = String(p.values[f.key] ?? f.default ?? '');
    }
    out[p.id] = values;
  }
  return out;
}

function statusOf(p: PluginSummary): { text: string; cls: string } {
  if (!p.enabled) return p.configured ? { text: '已停用', cls: 'off' } : { text: '待配置', cls: 'warn' };
  return p.configured ? { text: '已启用', cls: 'on' } : { text: '待补全配置', cls: 'warn' };
}

/** 设置页「扩展插件」：上传插件包 → 动态配置面板 → 安装插件自带智能体/技能/MCP */
export function PluginSettingsCard({ onToast, onSaved, onConfirm, focusPluginId, onPluginFocusHandled }: Props) {
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [forms, setForms] = useState<Record<string, Record<string, FormValue>>>({});
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [sharingId, setSharingId] = useState('');
  const [testMsg, setTestMsg] = useState<Record<string, string>>({});
  const [shareMsg, setShareMsg] = useState<Record<string, string>>({});
  const [marketUrl, setMarketUrl] = useState('');
  const [marketBusy, setMarketBusy] = useState(false);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  async function reload(init = true) {
    setLoading(true);
    try {
      const list = await fetchPlugins();
      setPlugins(list);
      if (init) setForms(initialForms(list));
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void reload(true);
    void fetchSettings().then((s) => setMarketUrl(s.pluginMarketUrl ?? '')).catch(() => { /* ignore */ });
  }, []);

  // 从插件面板跳转过来：等插件列表和配置卡片渲染后滚动到目标插件并短暂高亮
  useEffect(() => {
    if (!focusPluginId || !plugins.some((p) => p.id === focusPluginId)) return;
    const timer = window.setTimeout(() => {
      const el = listRef.current?.querySelector<HTMLElement>(`[data-plugin-id="${focusPluginId}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setHighlightId(focusPluginId);
      onPluginFocusHandled?.();
      window.setTimeout(() => setHighlightId((cur) => (cur === focusPluginId ? null : cur)), 3200);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusPluginId, plugins]);

  async function saveMarketUrl() {
    if (marketBusy) return;
    const url = marketUrl.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      onToast('插件市场地址需要以 http:// 或 https:// 开头');
      return;
    }
    setMarketBusy(true);
    try {
      await patchSettings({ pluginMarketUrl: url });
      setMarketUrl(url);
      onToast(url ? '插件市场地址已保存，可在左侧「插件」菜单中浏览' : '已清空插件市场地址');
      onSaved();
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setMarketBusy(false);
    }
  }

  function replacePlugin(next: PluginSummary) {
    setPlugins((prev) => {
      const exists = prev.some((p) => p.id === next.id);
      const list = exists ? prev.map((p) => (p.id === next.id ? next : p)) : [...prev, next];
      return list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    });
    setForms((prev) => ({
      ...prev,
      [next.id]: {
        ...initialForms([next])[next.id],
        // 保存后保留用户刚填的密钥输入？密钥不回显，清空以免误以为还能看到
        ...(prev[next.id] ? Object.fromEntries(Object.entries(prev[next.id]!).filter(([k]) => {
          const f = next.fields.find((x) => x.key === k);
          return !!f && !f.secret;
        })) : {}),
      },
    }));
  }

  async function saveConfig(p: PluginSummary, enable?: boolean) {
    if (busyId) return;
    setBusyId(p.id);
    try {
      const values = forms[p.id] ?? {};
      const next = await savePluginConfig(p.id, {
        values,
        ...(enable === undefined ? {} : { enabled: enable }),
      });
      replacePlugin(next);
      if (enable === true) onToast(`插件「${p.name}」配置已保存并启用，执行引擎已重载`);
      else if (enable === false) onToast(`插件「${p.name}」已停用`);
      else onToast(next.enabled ? `插件「${p.name}」配置已保存，执行引擎已重载` : `插件「${p.name}」配置已保存，启用后生效`);
      onSaved();
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setBusyId('');
    }
  }

  async function sharePlugin(p: PluginSummary) {
    if (sharingId) return;
    setSharingId(p.id);
    try {
      const r = await sharePluginToCenter(p.id);
      if (r.ok) {
        const text = `已共享到技术组件中心 v${r.version || p.version}${r.notified ? '，已发布消息中心通知' : ''}${r.marketUrl ? `；插件市场地址可填 ${r.marketUrl}` : ''}`;
        setShareMsg((s) => ({ ...s, [p.id]: text }));
        onToast(`插件「${p.name}」已共享到技术组件中心${r.notified ? '并触发发布通知' : ''}`);
      } else {
        const text = `共享失败：${r.error || '未知错误'}`;
        setShareMsg((s) => ({ ...s, [p.id]: text }));
        onToast(text);
      }
    } catch (e) {
      const text = `共享失败：${String((e as Error)?.message ?? e)}`;
      setShareMsg((s) => ({ ...s, [p.id]: text }));
      onToast(text);
    } finally {
      setSharingId('');
    }
  }

  async function runTest(p: PluginSummary) {
    if (busyId) return;
    setBusyId(p.id);
    setTestMsg((s) => ({ ...s, [p.id]: '检测中…' }));
    try {
      const r = await testPlugin(p.id);
      const text = r.ok ? `检测通过：${r.detail || '配置完整'}` : `检测失败：${r.error || '未知错误'}`;
      setTestMsg((s) => ({ ...s, [p.id]: text }));
      onToast(text);
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      setTestMsg((s) => ({ ...s, [p.id]: `检测失败：${msg}` }));
      onToast(msg);
    } finally {
      setBusyId('');
    }
  }

  function removePlugin(p: PluginSummary) {
    onConfirm({
      title: '卸载插件',
      message: `确定卸载「${p.name}」？会同时删除插件自带的 ${p.agents.length} 个智能体、${p.skills.length} 个技能和插件配置文件，执行引擎将重载。`,
      danger: true,
      onConfirm: async () => {
        setBusyId(p.id);
        try {
          await uninstallPlugin(p.id);
          setPlugins((prev) => prev.filter((x) => x.id !== p.id));
          setForms((prev) => {
            const next = { ...prev };
            delete next[p.id];
            return next;
          });
          onToast(`插件「${p.name}」已卸载`);
          onSaved();
        } catch (e) {
          onToast(String((e as Error)?.message ?? e));
        } finally {
          setBusyId('');
        }
      },
    });
  }

  function setValue(pluginId: string, key: string, value: FormValue) {
    setForms((prev) => ({
      ...prev,
      [pluginId]: { ...(prev[pluginId] ?? {}), [key]: value },
    }));
  }

  function renderField(p: PluginSummary, f: PluginConfigField) {
    const val = forms[p.id]?.[f.key] ?? (f.secret ? '' : f.type === 'switch' ? false : String(f.default ?? ''));
    const set = (v: FormValue) => setValue(p.id, f.key, v);
    if (f.type === 'switch') {
      return (
        <div className="field plugin-field-switch" key={f.key}>
          <label className="plugin-toggle">
            <span className={`sw ${val === true ? 'on' : ''}`} onClick={() => set(val !== true)} />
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
          <select className="input" value={String(val)} onChange={(e) => set(e.target.value)}>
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
            onChange={(e) => set(e.target.value)}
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
          onChange={(e) => set(e.target.value)}
          placeholder={isSecret && p.secretsSet[f.key] ? '已设置（不回显，留空保持不变）' : (f.placeholder || '')}
          autoComplete={isSecret ? 'new-password' : 'off'}
        />
        {isSecret && p.secretsSet[f.key] && <p className="sub plugin-field-help">密钥已加密保存，界面不会回显；留空表示不修改。</p>}
        {f.help && <p className="sub plugin-field-help">{f.help}</p>}
      </div>
    );
  }

  return (
    <div className="set-card" data-tour="settings-plugins">
      <div className="card-head">
        <div>
          <h3>扩展插件</h3>
          <p className="sub" style={{ marginBottom: 0 }}>
            已安装插件的配置与启停也可以在这里管理。插件加载（从插件市场加载或上传本地插件包）请到左侧菜单「插件」面板操作；加载后插件卡片会直接出现在插件面板的「已加载插件」区域，点击卡片查看插件详情，点击「配置」会从右侧弹出配置抽屉。保存并启用后，插件自带的智能体模板、技能、提示词和 MCP 服务会自动安装并接入执行引擎。当前为声明式插件（不执行任意前端脚本），配置项由插件包内的 plugin.json 描述。
          </p>
        </div>
        <div className="plugin-head-actions">
          <button className="btn" disabled={loading} onClick={() => void reload(false)}>{loading ? '刷新中…' : '刷新'}</button>
        </div>
      </div>

      <div className="plugin-market-row">
        <div className="field" style={{ margin: 0, flex: 1 }}>
          <span>插件市场地址（客户端左侧「插件」菜单从该地址加载插件列表）</span>
          <input
            className="input"
            value={marketUrl}
            onChange={(e) => setMarketUrl(e.target.value)}
            placeholder="例如 http://10.201.2.38:8090/plugins/index.json 或 http://10.201.2.38:8090/plugins"
          />
        </div>
        <button className="btn" disabled={marketBusy} onClick={() => void saveMarketUrl()}>
          {marketBusy ? '保存中…' : '保存市场地址'}
        </button>
      </div>

      {plugins.length === 0 && !loading && (
        <div className="plugin-empty">
          还没有安装插件。请到左侧菜单「插件」面板，从插件市场加载插件或上传本地插件包；加载完成后插件卡片会直接显示在插件面板中，点击卡片上的「配置」即可弹出配置抽屉。
        </div>
      )}

      <div className="plugin-list" ref={listRef}>
        {plugins.map((p) => {
          const st = statusOf(p);
          const busy = busyId === p.id;
          return (
            <div
              className={`plugin-card ${p.enabled ? 'enabled' : ''} ${highlightId === p.id ? 'focus' : ''}`}
              key={p.id}
              data-plugin-id={p.id}
            >
              <div className="plugin-card-head">
                <div className="plugin-title">
                  <span className="plugin-icon">{p.icon || '🧩'}</span>
                  <div>
                    <div className="plugin-name-row">
                      <b>{p.name}</b>
                      <span className="plugin-version">v{p.version}</span>
                      <span className={`plugin-status ${st.cls}`}>{st.text}</span>
                    </div>
                    <div className="plugin-desc">{p.description || '（插件没有填写描述）'}</div>
                    <div className="plugin-tags">
                      {p.author && <i>作者 {p.author}</i>}
                      {p.fields.length > 0 && <i>配置 {p.fields.length} 项</i>}
                      {p.agents.length > 0 && <i>智能体 {p.agents.length}</i>}
                      {p.skills.length > 0 && <i>技能 {p.skills.length}</i>}
                      {p.prompts > 0 && <i>提示词 {p.prompts}</i>}
                      {p.mcpServers.length > 0 && <i>MCP {p.mcpServers.length}</i>}
                      {p.minSbotVersion && <i>要求 S-BOT ≥ {p.minSbotVersion}</i>}
                    </div>
                  </div>
                </div>
                <div className="plugin-card-btns">
                  <button className="btn" disabled={busy || !!sharingId} onClick={() => void sharePlugin(p)}>
                    {sharingId === p.id ? '共享中…' : '共享到中心'}
                  </button>
                  <button className="btn" disabled={busy} onClick={() => void runTest(p)}>测试</button>
                  {p.enabled ? (
                    <button className="btn" disabled={busy} onClick={() => void saveConfig(p, false)}>停用</button>
                  ) : (
                    <button className="btn primary" disabled={busy} onClick={() => void saveConfig(p, true)}>保存并启用</button>
                  )}
                  <button className="btn danger" disabled={busy} onClick={() => removePlugin(p)}>卸载</button>
                </div>
              </div>

              {p.agents.length > 0 && (
                <div className="plugin-agents">
                  <span className="sub">自带智能体：</span>
                  {p.agents.map((a) => (
                    <span key={a.id} className="plugin-agent-chip" title={a.description || a.role}>
                      {a.name}<em>{a.role}</em>
                    </span>
                  ))}
                </div>
              )}

              {p.fields.length > 0 ? (
                <div className="plugin-form">
                  {p.fields.map((f) => renderField(p, f))}
                </div>
              ) : (
                <p className="sub plugin-no-config">该插件没有需要填写的配置项，点击「保存并启用」即可生效。</p>
              )}

              {!p.configured && (
                <p className="plugin-missing">待填写必填配置：{p.missingFields.join('、')}</p>
              )}
              {shareMsg[p.id] && (
                <p className={`plugin-test ${shareMsg[p.id].startsWith('已共享') ? 'ok' : 'bad'}`}>{shareMsg[p.id]}</p>
              )}
              {testMsg[p.id] && (
                <p className={`plugin-test ${testMsg[p.id].startsWith('检测通过') ? 'ok' : 'bad'}`}>{testMsg[p.id]}</p>
              )}

              <div className="plugin-foot">
                <span className="sub">
                  安装于 {new Date(p.installedAt).toLocaleString('zh-CN')} · 更新于 {new Date(p.updatedAt).toLocaleString('zh-CN')}
                </span>
                <button className="btn" disabled={busy} onClick={() => void saveConfig(p)}>
                  {busy ? '处理中…' : '保存配置'}
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
