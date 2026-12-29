import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  downloadSamplePluginZip,
  fetchPluginMarket,
  fetchPlugins,
  installPluginFile,
  installPluginFromMarket,
  type MarketPluginItem,
  type PluginMarketIndex,
  type PluginSummary,
} from './api';
import { PluginConfigDrawer } from './PluginConfigDrawer';

interface Props {
  onToast: (msg: string) => void;
  /** 插件下载安装/上传完成后的回调（刷新智能体列表等） */
  onInstalled: (plugin: PluginSummary) => void;
  onOpenSettings?: () => void;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
}

function formatTime(v: number | string | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number' && Number.isFinite(v)) {
    const ms = v < 1e12 ? v * 1000 : v;
    return new Date(ms).toLocaleString('zh-CN');
  }
  const n = Date.parse(String(v));
  if (Number.isFinite(n)) return new Date(n).toLocaleString('zh-CN');
  return String(v);
}

function formatSize(n: number): string {
  if (!n || !Number.isFinite(n)) return '—';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function normalizePluginVersion(v: unknown): string {
  return String(v ?? '').trim().replace(/^v/i, '');
}

function comparePluginVersions(a: string, b: string): number {
  const parts = (v: string) => normalizePluginVersion(v).split(/[.\-+_]/).map((x) => {
    const n = Number.parseInt(x, 10);
    return Number.isFinite(n) ? n : 0;
  });
  const pa = parts(a);
  const pb = parts(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return normalizePluginVersion(a).localeCompare(normalizePluginVersion(b));
}

type PluginVersionRelation = 'same' | 'update' | 'different';

function pluginVersionRelation(localVersion: string, remoteVersion: string): PluginVersionRelation {
  const local = normalizePluginVersion(localVersion);
  const remote = normalizePluginVersion(remoteVersion);
  if (!remote) return 'same';
  if (local === remote) return 'same';
  return comparePluginVersions(remote, local) > 0 ? 'update' : 'different';
}

function versionRelationText(rel: PluginVersionRelation): string {
  if (rel === 'update') return '有可用更新';
  if (rel === 'different') return '版本不一致';
  return '已是最新';
}

export default function PluginMarketPage({ onToast, onInstalled, onOpenSettings, onConfirm }: Props) {
  const [market, setMarket] = useState<PluginMarketIndex | null>(null);
  const [localPlugins, setLocalPlugins] = useState<PluginSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<MarketPluginItem | null>(null);
  const [detailPlugin, setDetailPlugin] = useState<PluginSummary | null>(null);
  const [installingId, setInstallingId] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);
  const [configPlugin, setConfigPlugin] = useState<PluginSummary | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadLocal = useCallback(async () => {
    try { setLocalPlugins(await fetchPlugins()); } catch { /* ignore */ }
  }, []);

  const loadMarket = useCallback(async (showToast = false) => {
    setLoading(true);
    try {
      const data = await fetchPluginMarket();
      setMarket(data);
      if (showToast) {
        if (data.error) onToast(`读取插件市场失败：${data.error}`);
        else if (data.urlError) onToast(data.urlError);
        else if (data.configured) onToast(`插件市场已刷新，共 ${data.plugins.length} 个插件`);
      }
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadMarket();
    void loadLocal();
  }, [loadLocal, loadMarket]);

  const installedById = useMemo(() => new Map(localPlugins.map((p) => [p.id, p])), [localPlugins]);
  const marketById = useMemo(() => new Map((market?.plugins ?? []).map((p) => [p.id, p])), [market]);

  const plugins = useMemo(() => {
    const list = market?.plugins ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((p) => [p.name, p.id, p.description, p.author, ...(p.tags ?? [])]
      .some((x) => String(x ?? '').toLowerCase().includes(q)));
  }, [market, query]);

  async function install(item: MarketPluginItem) {
    if (installingId) return;
    const previous = installedById.get(item.id);
    const previousVersion = previous?.version ?? '';
    const relation = previous ? pluginVersionRelation(previous.version, item.version) : null;
    setInstallingId(item.id);
    try {
      const plugin = await installPluginFromMarket(item.id);
      setLocalPlugins((prev) => {
        const exists = prev.some((p) => p.id === plugin.id);
        return exists ? prev.map((p) => (p.id === plugin.id ? plugin : p)) : [...prev, plugin];
      });
      onToast(relation && relation !== 'same'
        ? `已从远程更新插件「${plugin.name}」：v${previousVersion} → v${plugin.version}`
        : previous
          ? `已重新加载插件「${plugin.name}」v${plugin.version}`
          : `已加载插件「${plugin.name}」v${plugin.version}，点击卡片上的「配置」完成配置`);
      setSelected(null);
      setDetailPlugin((cur) => (cur && cur.id === plugin.id ? null : cur));
      onInstalled(plugin);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setInstallingId('');
    }
  }

  async function handleUpload(file: File | null | undefined) {
    if (!file) return;
    if (!/\.zip$/i.test(file.name)) { onToast('请选择 .zip 插件包'); return; }
    setUploading(true);
    try {
      const plugin = await installPluginFile(file);
      setLocalPlugins((prev) => {
        const exists = prev.some((p) => p.id === plugin.id);
        return exists ? prev.map((p) => (p.id === plugin.id ? plugin : p)) : [...prev, plugin];
      });
      onToast(`已导入插件「${plugin.name}」v${plugin.version}，点击卡片上的「配置」完成配置`);
      onInstalled(plugin);
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  function isFileDrag(e: React.DragEvent): boolean {
    const dt = e.dataTransfer;
    if (!dt) return false;
    return Array.from(dt.types ?? []).includes('Files');
  }

  function onPageDragEnter(e: React.DragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  }

  function onPageDragOver(e: React.DragEvent) {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }

  function onPageDragLeave(e: React.DragEvent) {
    if (!isFileDrag(e) && !dragOver) return;
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  }

  async function onPageDrop(e: React.DragEvent) {
    e.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) {
      onToast('没有读取到拖入的文件，请直接拖入插件 .zip 文件');
      return;
    }
    const zips = files.filter((f) => /\.zip$/i.test(f.name));
    if (!zips.length) {
      onToast('请拖入 .zip 格式的插件包');
      return;
    }
    if (zips.length > 1) onToast(`检测到 ${zips.length} 个插件包，将依次导入`);
    for (const zip of zips) {
      await handleUpload(zip);
    }
  }

  async function downloadSample() {
    try {
      const blob = await downloadSamplePluginZip();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'sbot-plugin-example.zip';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 3000);
      onToast('示例插件包已下载，可直接上传试用');
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    }
  }

  const current = selected ? installedById.get(selected.id) : null;
  const currentRelation = current && selected ? pluginVersionRelation(current.version, selected.version) : 'same';
  const currentMismatch = !!current && currentRelation !== 'same';
  const detailRemote = detailPlugin ? marketById.get(detailPlugin.id) ?? null : null;
  const detailRelation = detailPlugin && detailRemote ? pluginVersionRelation(detailPlugin.version, detailRemote.version) : 'same';
  const marketReady = market?.configured === true && !market.error && !market.urlError;

  return (
    <div
      className={`page plugin-market-page${dragOver ? ' drag-over' : ''}`}
      onDragEnter={onPageDragEnter}
      onDragOver={onPageDragOver}
      onDragLeave={onPageDragLeave}
      onDrop={(e) => void onPageDrop(e)}
    >
      {dragOver && (
        <div className="plugin-drop-overlay">
          <div className="plugin-drop-card">
            <div className="plugin-drop-icon">📦</div>
            <h3>松开立即导入插件包</h3>
            <p>支持同时拖入一个或多个插件 .zip；导入后插件卡片会直接显示在「已加载插件」区域</p>
          </div>
        </div>
      )}
      <div className="market-head">
        <div>
          <h2>插件</h2>
          <p>
            {market?.configured
              ? (market.name || '插件市场')
              : '还没有配置插件市场地址，请到「设置 → 扩展插件」配置'}
          </p>
        </div>
        <div className="market-head-actions">
          <label className="settings-search market-search">
            <span aria-hidden="true">🔍</span>
            <input
              className="input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索插件名称 / 作者 / 标签"
              aria-label="搜索插件"
            />
          </label>
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            onChange={(e) => void handleUpload(e.target.files?.[0])}
          />
          <button className="btn" onClick={() => void downloadSample()}>下载示例插件</button>
          <button className="btn" disabled={uploading} onClick={() => fileRef.current?.click()} title="也可以把插件 .zip 直接拖到本页面导入">
            {uploading ? '导入中…' : '上传插件包'}
          </button>
          <button className="btn" disabled={loading} onClick={() => void loadMarket(true)}>{loading ? '刷新中…' : '刷新'}</button>
        </div>
      </div>
      <p className="plugin-drag-hint">提示：把本地插件包（.zip）直接拖到这个页面任意位置即可导入，导入后点击卡片上的「配置」完成配置。</p>

      {market && (market.urlError || market.error) && (
        <div className="cloud-error">
          {market.urlError || `读取插件市场失败：${market.error}。请检查市场地址或网络后点刷新重试。`}
        </div>
      )}

      {localPlugins.length > 0 && (
        <section className="market-local-section">
          <div className="market-section-head">
            <div>
              <h3>已加载插件</h3>
              <p>上传或从市场加载的插件会直接显示在这里；点击卡片查看插件详情，点击「配置」打开配置抽屉，保存并启用后智能体、技能和 MCP 工具自动生效。</p>
            </div>
            <span className="market-local-count">{localPlugins.length} 个</span>
          </div>
          <div className="market-grid">
            {localPlugins.map((p) => {
              const st = !p.enabled
                ? (p.configured ? { text: '已停用', cls: 'off' } : { text: '待配置', cls: 'warn' })
                : (p.configured ? { text: '已启用', cls: 'on' } : { text: '待补全配置', cls: 'warn' });
              const remote = marketById.get(p.id);
              const relation = remote ? pluginVersionRelation(p.version, remote.version) : 'same';
              const hasUpdate = !!remote && relation !== 'same';
              return (
                <div
                  key={p.id}
                  className={`market-card local ${configPlugin?.id === p.id ? 'active' : ''}`}
                  onClick={() => setDetailPlugin(p)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetailPlugin(p); } }}
                  title="点击查看插件详情"
                >
                  <div className="market-card-top">
                    <span className="market-icon">{p.icon || '🧩'}</span>
                    <div className="market-card-title">
                      <b>{p.name}</b>
                      <span className="market-version">v{p.version}{hasUpdate && remote ? ` · 市场 v${remote.version}` : ''}</span>
                    </div>
                    <span className="market-badges">
                      <span className={`market-installed ${st.cls}`}>{st.text}</span>
                      {hasUpdate && (
                        <span className={`market-installed ${relation === 'update' ? 'update' : 'warn'}`}>
                          {relation === 'update' ? '可更新' : '版本不一致'}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="market-card-desc">{p.description || '暂无描述'}</div>
                  <div className="market-card-tags">
                    {p.builtin && <i>默认插件</i>}
                    {p.fields.length > 0 && <i>配置 {p.fields.length} 项</i>}
                    {p.agents.length > 0 && <i>智能体 {p.agents.length}</i>}
                    {p.skills.length > 0 && <i>技能 {p.skills.length}</i>}
                    {p.mcpServers.length > 0 && <i>MCP {p.mcpServers.length}</i>}
                  </div>
                  {!p.configured && p.missingFields.length > 0 && (
                    <div className="market-card-missing">待填写：{p.missingFields.join('、')}</div>
                  )}
                  <div className="market-card-meta">
                    <span>{p.author || '本地插件'}</span>
                    <div className="market-card-actions">
                      {hasUpdate && remote && (
                        <button
                          type="button"
                          className="btn market-update-btn"
                          disabled={installingId === p.id}
                          onClick={(e) => { e.stopPropagation(); void install(remote); }}
                          title={`本地 v${p.version}，插件市场 v${remote.version}`}
                        >
                          {installingId === p.id ? '更新中…' : `更新到 v${remote.version}`}
                        </button>
                      )}
                      <button
                        className="btn primary market-config-btn"
                        onClick={(e) => { e.stopPropagation(); setConfigPlugin(p); }}
                      >
                        配置
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {localPlugins.length > 0 && <div className="market-section-title"><h3>插件市场</h3></div>}

      {!market?.configured && !loading && (
        <div className="market-empty">
          <div className="market-empty-icon">🧩</div>
          <h3>先配置插件市场地址</h3>
          <p>请到「设置 → 扩展插件」配置插件市场地址后回到本页面刷新，即可浏览和加载插件；也可以点右上角「上传插件包」或把插件 zip 拖到本页面直接导入。</p>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
            <button className="btn primary" disabled={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? '导入中…' : '上传本地插件包'}
            </button>
            {onOpenSettings && <button className="btn" onClick={onOpenSettings}>去设置配置市场地址</button>}
          </div>
        </div>
      )}

      {marketReady && plugins.length === 0 && !loading && (
        <div className="market-empty">
          <div className="market-empty-icon">📭</div>
          <h3>{query.trim() ? '没有匹配的插件' : '市场里还没有插件'}</h3>
          <p>{query.trim() ? '换个关键词试试。' : '市场索引已连通，但暂时没有可加载的插件。'}</p>
        </div>
      )}

      {marketReady && plugins.length > 0 && (
        <div className="market-grid">
          {plugins.map((item) => {
            const installed = installedById.get(item.id);
            const relation = installed ? pluginVersionRelation(installed.version, item.version) : null;
            const mismatch = !!relation && relation !== 'same';
            return (
              <div
                key={item.id}
                className="market-card"
                role="button"
                tabIndex={0}
                onClick={() => setSelected(item)}
                onKeyDown={(e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(item); } }}
                title="点击查看插件详情"
              >
                <div className="market-card-top">
                  <span className="market-icon">{item.icon || '🧩'}</span>
                  <div className="market-card-title">
                    <b>{item.name}</b>
                    <span className="market-version">
                      {installed && mismatch ? `本地 v${installed.version} → 远程 v${item.version}` : `v${item.version}`}
                    </span>
                  </div>
                  <span className="market-badges">
                    {installed && <span className={`market-installed ${installed.enabled ? 'on' : ''}`}>{installed.enabled ? '已启用' : '已安装'}</span>}
                    {mismatch && (
                      <span className={`market-installed ${relation === 'update' ? 'update' : 'warn'}`}>
                        {relation === 'update' ? '可更新' : '版本不一致'}
                      </span>
                    )}
                  </span>
                </div>
                <div className="market-card-desc">{item.description || '暂无描述'}</div>
                <div className="market-card-tags">
                  {(item.tags ?? []).slice(0, 4).map((t) => <i key={t}>{t}</i>)}
                </div>
                <div className="market-card-meta">
                  <span>{item.author || '未知作者'}{item.publishedAt ? ` · ${formatTime(item.publishedAt)}` : ''}</span>
                  <div className="market-card-actions">
                    {installed && mismatch && (
                      <button
                        type="button"
                        className="btn market-update-btn"
                        disabled={installingId === item.id}
                        onClick={(e) => { e.stopPropagation(); void install(item); }}
                        title={`本地 v${installed.version}，插件市场 v${item.version}`}
                      >
                        {installingId === item.id ? '更新中…' : `更新到 v${item.version}`}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <PluginConfigDrawer
        plugin={configPlugin}
        onClose={() => setConfigPlugin(null)}
        onUpdated={(next) => {
          setLocalPlugins((prev) => {
            const exists = prev.some((p) => p.id === next.id);
            return exists ? prev.map((p) => (p.id === next.id ? next : p)) : [...prev, next];
          });
          setConfigPlugin(next);
        }}
        onRemoved={(id) => {
          setLocalPlugins((prev) => prev.filter((p) => p.id !== id));
          setConfigPlugin((cur) => (cur?.id === id ? null : cur));
        }}
        onToast={onToast}
        onConfirm={onConfirm}
      />

      {detailPlugin && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setDetailPlugin(null); }}>
          <div className="sheet market-detail-sheet">
            <div className="sheet-head market-detail-head">
              <div className="market-detail-title">
                <span className="market-icon big">{detailPlugin.icon || '🧩'}</span>
                <div>
                  <h3>{detailPlugin.name} <span className="market-version">v{detailPlugin.version}</span></h3>
                  <p>{detailPlugin.description || '暂无描述'}</p>
                </div>
              </div>
            </div>
            <div className="sheet-body market-detail-body">
              <div className="market-meta-grid">
                <div><span>作者</span><b>{detailPlugin.author || '—'}</b></div>
                <div><span>本地状态</span><b>{detailPlugin.enabled ? '已启用' : detailPlugin.configured ? '已停用' : '待配置'}</b></div>
                <div><span>本地版本</span><b>v{detailPlugin.version}</b></div>
                <div><span>市场版本</span><b>{detailRemote ? `v${detailRemote.version}` : '未获取'}</b></div>
                {detailRemote && detailRelation !== 'same' && (
                  <div><span>版本状态</span><b style={{ color: '#f5a524' }}>{versionRelationText(detailRelation)}</b></div>
                )}
                <div><span>安装时间</span><b>{formatTime(detailPlugin.installedAt)}</b></div>
                <div><span>更新时间</span><b>{formatTime(detailPlugin.updatedAt)}</b></div>
                <div><span>要求 S-BOT</span><b>{detailPlugin.minSbotVersion ? `≥ ${detailPlugin.minSbotVersion}` : '不限'}</b></div>
                <div><span>插件 ID</span><b>{detailPlugin.id}</b></div>
              </div>
              {(detailPlugin.tags ?? []).length > 0 && (
                <div className="market-detail-tags">
                  {(detailPlugin.tags ?? []).map((t) => <i key={t}>{t}</i>)}
                </div>
              )}
              <div className="market-section">
                <h4>插件组成</h4>
                <p className="market-text">
                  配置项 {detailPlugin.fields.length} 个 · 自带智能体 {detailPlugin.agents.length} 个 · 技能 {detailPlugin.skills.length} 个 · 提示词 {detailPlugin.prompts} 个 · MCP 服务 {detailPlugin.mcpServers.length} 个
                </p>
                {detailPlugin.agents.length > 0 && (
                  <p className="market-text">自带智能体：{detailPlugin.agents.map((a) => `${a.name}（${a.role}）`).join('、')}</p>
                )}
              </div>
              {(detailPlugin.features ?? []).length > 0 && (
                <section className="market-section">
                  <h4>包含能力</h4>
                  <ul className="market-feature-list">
                    {(detailPlugin.features ?? []).map((f, i) => <li key={`${i}-${f}`}>{f}</li>)}
                  </ul>
                </section>
              )}
              <section className="market-section">
                <h4>配置方式</h4>
                <p className="market-text">
                  {detailPlugin.configGuide || '点击「配置」打开右侧配置抽屉，填写必填项并点击「保存并启用」即可；若插件声明了 MCP 服务，填写地址/密钥后会自动注入执行引擎。'}
                </p>
              </section>
              {detailPlugin.readme && (
                <section className="market-section">
                  <h4>插件详情</h4>
                  <pre className="market-readme">{detailPlugin.readme}</pre>
                </section>
              )}
              {detailPlugin.homepage && (
                <section className="market-section">
                  <h4>主页</h4>
                  <a className="market-link" href={detailPlugin.homepage} target="_blank" rel="noreferrer">{detailPlugin.homepage}</a>
                </section>
              )}
            </div>
            <div className="sheet-foot market-detail-foot">
              <span className="sub" style={{ marginRight: 'auto' }}>
                {detailRemote && detailRelation !== 'same'
                  ? `本地 v${detailPlugin.version} 与市场 v${detailRemote.version} 不一致，可直接从远程更新（保留已填配置）。`
                  : '点击「配置」打开右侧抽屉填写插件配置并启用。'}
              </span>
              <button className="btn" onClick={() => setDetailPlugin(null)}>关闭</button>
              {detailRemote && detailRelation !== 'same' && (
                <button
                  className="btn primary"
                  disabled={installingId === detailPlugin.id}
                  onClick={() => void install(detailRemote)}
                >
                  {installingId === detailPlugin.id ? '更新中…' : `更新到 v${detailRemote.version}`}
                </button>
              )}
              <button
                className={`btn${detailRemote && detailRelation !== 'same' ? '' : ' primary'}`}
                onClick={() => {
                  const p = detailPlugin;
                  setDetailPlugin(null);
                  setConfigPlugin(p);
                }}
              >
                配置
              </button>
            </div>
          </div>
        </div>
      )}

      {selected && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setSelected(null); }}>
          <div className="sheet market-detail-sheet">
            <div className="sheet-head market-detail-head">
              <div className="market-detail-title">
                <span className="market-icon big">{selected.icon || '🧩'}</span>
                <div>
                  <h3>{selected.name} <span className="market-version">v{selected.version}</span></h3>
                  <p>{selected.description || '暂无描述'}</p>
                </div>
              </div>
            </div>
            <div className="sheet-body market-detail-body">
              <div className="market-meta-grid">
                <div><span>作者</span><b>{selected.author || '—'}</b></div>
                <div><span>发布时间</span><b>{formatTime(selected.publishedAt)}</b></div>
                <div><span>更新时间</span><b>{formatTime(selected.updatedAt)}</b></div>
                <div><span>插件大小</span><b>{formatSize(selected.size)}</b></div>
                <div><span>要求 S-BOT</span><b>{selected.minSbotVersion ? `≥ ${selected.minSbotVersion}` : '不限'}</b></div>
                <div><span>远程版本</span><b>v{selected.version}</b></div>
                <div><span>本地版本</span><b>{current ? `v${current.version}` : '未安装'}</b></div>
                <div><span>本地状态</span><b>{current ? (current.enabled ? '已启用' : current.configured ? '已停用' : '待配置') : '未安装'}</b></div>
                {current && (
                  <div>
                    <span>版本状态</span>
                    <b style={currentMismatch ? { color: '#f5a524' } : undefined}>{versionRelationText(currentRelation)}</b>
                  </div>
                )}
              </div>

              {(selected.tags ?? []).length > 0 && (
                <div className="market-detail-tags">
                  {selected.tags.map((t) => <i key={t}>{t}</i>)}
                </div>
              )}

              {selected.features.length > 0 && (
                <section className="market-section">
                  <h4>包含能力</h4>
                  <ul className="market-feature-list">
                    {selected.features.map((f, i) => <li key={`${i}-${f}`}>{f}</li>)}
                  </ul>
                </section>
              )}

              <section className="market-section">
                <h4>配置方式</h4>
                <p className="market-text">
                  {selected.configGuide
                    || '加载后插件卡片会直接显示在插件面板的「已加载插件」区域；点击卡片查看插件详情，点击「配置」从右侧弹出配置抽屉，填写必填项并点击「保存并启用」即可。若插件还声明了 MCP 服务，填写相应地址/密钥后会自动注入执行引擎。'}
                </p>
              </section>

              {selected.readme && (
                <section className="market-section">
                  <h4>插件详情</h4>
                  <pre className="market-readme">{selected.readme}</pre>
                </section>
              )}

              {selected.homepage && (
                <section className="market-section">
                  <h4>主页</h4>
                  <a className="market-link" href={selected.homepage} target="_blank" rel="noreferrer">{selected.homepage}</a>
                </section>
              )}
            </div>
            <div className="sheet-foot market-detail-foot">
              <span className="sub" style={{ marginRight: 'auto' }}>
                加载后插件卡片会显示在插件面板「已加载插件」区域；点击卡片上的「配置」在右侧抽屉中填写并启用插件，启用后自带的智能体、技能和 MCP 工具会自动安装。
              </span>
              <button className="btn" onClick={() => setSelected(null)}>关闭</button>
              <button className="btn primary" disabled={!!installingId} onClick={() => void install(selected)}>
                {installingId === selected.id
                  ? (currentMismatch ? '正在更新…' : '正在加载…')
                  : !current
                    ? '加载插件'
                    : currentRelation === 'same'
                      ? '重新加载（覆盖安装）'
                      : currentRelation === 'update'
                        ? `从远程更新到 v${selected.version}`
                        : `以远程 v${selected.version} 覆盖本地 v${current.version}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
