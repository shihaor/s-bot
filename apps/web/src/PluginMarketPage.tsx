import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  Flex,
  Input,
  List,
  Modal,
  Space,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import {
  DownloadOutlined,
  InboxOutlined,
  LinkOutlined,
  ReloadOutlined,
  SearchOutlined,
  SettingOutlined,
  SyncOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading, LogoSpin } from './LogoLoading';
import { Markdown } from './markdown';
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

function pluginStatus(p: PluginSummary): { text: string; color: string } {
  if (!p.enabled) {
    return p.configured ? { text: '已停用', color: 'default' } : { text: '待配置', color: 'warning' };
  }
  return p.configured ? { text: '已启用', color: 'success' } : { text: '待补全配置', color: 'warning' };
}

function PluginMarketPageContent({ onToast, onInstalled, onOpenSettings, onConfirm }: Props) {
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

  // 关闭动画期间保留上一次的内容，避免弹窗/抽屉内容闪烁为空
  const lastDetailRef = useRef<PluginSummary | null>(null);
  if (detailPlugin) lastDetailRef.current = detailPlugin;
  const detailView = detailPlugin ?? lastDetailRef.current;
  const lastSelectedRef = useRef<MarketPluginItem | null>(null);
  if (selected) lastSelectedRef.current = selected;
  const selectedView = selected ?? lastSelectedRef.current;

  const current = selectedView ? installedById.get(selectedView.id) : null;
  const currentRelation = current && selectedView ? pluginVersionRelation(current.version, selectedView.version) : 'same';
  const currentMismatch = !!current && currentRelation !== 'same';
  const detailRemote = detailView ? marketById.get(detailView.id) ?? null : null;
  const detailRelation = detailView && detailRemote ? pluginVersionRelation(detailView.version, detailRemote.version) : 'same';
  const detailHasUpdate = !!detailRemote && detailRelation !== 'same';
  const marketReady = market?.configured === true && !market.error && !market.urlError;

  return (
    <div
      className={`page plugin-market-page plugin-ui-page${dragOver ? ' drag-over' : ''}`}
      onDragEnter={onPageDragEnter}
      onDragOver={onPageDragOver}
      onDragLeave={onPageDragLeave}
      onDrop={(e) => void onPageDrop(e)}
    >
      {dragOver && (
        <div className="plugin-drop-overlay">
          <div className="plugin-drop-card">
            <InboxOutlined className="plugin-drop-icon" />
            <Typography.Title level={4}>松开立即导入插件包</Typography.Title>
            <Typography.Paragraph>
              支持同时拖入一个或多个插件 .zip；导入后插件卡片会直接显示在「已加载插件」区域
            </Typography.Paragraph>
          </div>
        </div>
      )}

      <div className="market-head">
        <div>
          <Typography.Title level={4}>插件</Typography.Title>
          <Typography.Text type="secondary" className="market-head-sub">
            {market?.configured
              ? (market.name || '插件市场')
              : '还没有配置插件市场地址，请到「设置 → 扩展插件」配置'}
          </Typography.Text>
        </div>
        <Flex className="market-head-actions" gap={8} wrap align="center">
          <Input
            className="market-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索插件名称 / 作者 / 标签"
            aria-label="搜索插件"
            prefix={<SearchOutlined />}
            allowClear
          />
          <input
            ref={fileRef}
            type="file"
            accept=".zip,application/zip"
            style={{ display: 'none' }}
            onChange={(e) => void handleUpload(e.target.files?.[0])}
          />
          <Button icon={<DownloadOutlined />} onClick={() => void downloadSample()}>下载示例插件</Button>
          <Tooltip title="也可以把插件 .zip 直接拖到本页面导入">
            <Button icon={<UploadOutlined />} loading={uploading} onClick={() => fileRef.current?.click()}>
              {uploading ? '导入中…' : '上传插件包'}
            </Button>
          </Tooltip>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void loadMarket(true)}>
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </Flex>
      </div>

      <Alert
        className="plugin-drag-hint"
        type="info"
        showIcon
        message="提示：把本地插件包（.zip）直接拖到这个页面任意位置即可导入，导入后点击卡片上的「配置」完成配置。"
      />

      {market && (market.urlError || market.error) && (
        <Alert
          className="plugin-market-error"
          type="error"
          showIcon
          message={market.urlError || '读取插件市场失败'}
          description={market.urlError ? undefined : `${market.error}。请检查市场地址或网络后点刷新重试。`}
        />
      )}

      {localPlugins.length > 0 && (
        <section className="market-local-section">
          <div className="market-section-head">
            <div>
              <Typography.Title level={5}>已加载插件</Typography.Title>
              <Typography.Paragraph type="secondary">
                上传或从市场加载的插件会直接显示在这里；点击卡片查看插件详情，点击「配置」打开配置抽屉，保存并启用后智能体、技能和 MCP 工具自动生效。
              </Typography.Paragraph>
            </div>
            <Tag className="market-local-count">{localPlugins.length} 个</Tag>
          </div>
          <div className="market-grid">
            {localPlugins.map((p) => {
              const st = pluginStatus(p);
              const remote = marketById.get(p.id);
              const relation = remote ? pluginVersionRelation(p.version, remote.version) : 'same';
              const hasUpdate = !!remote && relation !== 'same';
              return (
                <Card
                  key={p.id}
                  hoverable
                  className={`plugin-ui-card local${configPlugin?.id === p.id ? ' active' : ''}`}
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
                      <Typography.Text type="secondary" className="market-version">
                        v{p.version}{hasUpdate && remote ? ` · 市场 v${remote.version}` : ''}
                      </Typography.Text>
                    </div>
                    <Flex vertical align="flex-end" gap={4} className="market-badges">
                      <Tag color={st.color} className="plugin-status-tag">{st.text}</Tag>
                      {hasUpdate && (
                        <Tag color={relation === 'update' ? 'processing' : 'warning'} className="plugin-status-tag">
                          {relation === 'update' ? '可更新' : '版本不一致'}
                        </Tag>
                      )}
                    </Flex>
                  </div>
                  <Typography.Paragraph type="secondary" className="market-card-desc" ellipsis={{ rows: 3 }}>
                    {p.description || '暂无描述'}
                  </Typography.Paragraph>
                  <Flex className="market-card-tags" gap={4} wrap>
                    {p.builtin && <Tag className="plugin-mini-tag">默认插件</Tag>}
                    {p.fields.length > 0 && <Tag className="plugin-mini-tag">配置 {p.fields.length} 项</Tag>}
                    {p.agents.length > 0 && <Tag className="plugin-mini-tag">智能体 {p.agents.length}</Tag>}
                    {p.skills.length > 0 && <Tag className="plugin-mini-tag">技能 {p.skills.length}</Tag>}
                    {p.mcpServers.length > 0 && <Tag className="plugin-mini-tag">MCP {p.mcpServers.length}</Tag>}
                  </Flex>
                  {!p.configured && p.missingFields.length > 0 && (
                    <Typography.Text type="warning" className="market-card-missing">
                      待填写：{p.missingFields.join('、')}
                    </Typography.Text>
                  )}
                  <div className="market-card-meta">
                    <Typography.Text type="secondary">{p.author || '本地插件'}</Typography.Text>
                    <Space size={6} wrap className="market-card-actions">
                      {hasUpdate && remote && (
                        <Tooltip title={`本地 v${p.version}，插件市场 v${remote.version}`}>
                          <Button
                            size="small"
                            icon={<SyncOutlined />}
                            loading={installingId === p.id}
                            onClick={(e) => { e.stopPropagation(); void install(remote); }}
                          >
                            {installingId === p.id ? '更新中…' : `更新到 v${remote.version}`}
                          </Button>
                        </Tooltip>
                      )}
                      <Button
                        size="small"
                        type="primary"
                        icon={<SettingOutlined />}
                        onClick={(e) => { e.stopPropagation(); setConfigPlugin(p); }}
                      >
                        配置
                      </Button>
                    </Space>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      )}

      {localPlugins.length > 0 && (
        <div className="market-section-title">
          <Typography.Title level={5}>插件市场</Typography.Title>
        </div>
      )}

      {!market && loading && (
        <LogoLoading className="market-empty plugin-ui-empty" text="正在读取插件市场…" />
      )}

      {!market?.configured && !loading && (
        <div className="market-empty plugin-ui-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={(
              <div className="plugin-empty-copy">
                <Typography.Title level={5}>先配置插件市场地址</Typography.Title>
                <Typography.Paragraph type="secondary">
                  请到「设置 → 扩展插件」配置插件市场地址后回到本页面刷新，即可浏览和加载插件；也可以点右上角「上传插件包」或把插件 zip 拖到本页面直接导入。
                </Typography.Paragraph>
              </div>
            )}
          >
            <Space wrap>
              <Button type="primary" icon={<UploadOutlined />} loading={uploading} onClick={() => fileRef.current?.click()}>
                {uploading ? '导入中…' : '上传本地插件包'}
              </Button>
              {onOpenSettings && <Button icon={<SettingOutlined />} onClick={onOpenSettings}>去设置配置市场地址</Button>}
            </Space>
          </Empty>
        </div>
      )}

      {marketReady && plugins.length === 0 && !loading && (
        <div className="market-empty plugin-ui-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={(
              <div className="plugin-empty-copy">
                <Typography.Title level={5}>{query.trim() ? '没有匹配的插件' : '市场里还没有插件'}</Typography.Title>
                <Typography.Paragraph type="secondary">
                  {query.trim() ? '换个关键词试试。' : '市场索引已连通，但暂时没有可加载的插件。'}
                </Typography.Paragraph>
              </div>
            )}
          >
            {query.trim() && <Button onClick={() => setQuery('')}>清空搜索</Button>}
          </Empty>
        </div>
      )}

      {marketReady && plugins.length > 0 && (
        <LogoSpin spinning={loading} tip="正在读取插件市场…" className="plugin-market-spin">
          <div className="market-grid">
            {plugins.map((item) => {
              const installed = installedById.get(item.id);
              const relation = installed ? pluginVersionRelation(installed.version, item.version) : null;
              const mismatch = !!relation && relation !== 'same';
              return (
                <Card
                  key={item.id}
                  hoverable
                  className="plugin-ui-card"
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
                      <Typography.Text type="secondary" className="market-version">
                        {installed && mismatch ? `本地 v${installed.version} → 远程 v${item.version}` : `v${item.version}`}
                      </Typography.Text>
                    </div>
                    <Flex vertical align="flex-end" gap={4} className="market-badges">
                      {installed && (
                        <Tag color={installed.enabled ? 'success' : 'default'} className="plugin-status-tag">
                          {installed.enabled ? '已启用' : '已安装'}
                        </Tag>
                      )}
                      {mismatch && (
                        <Tag color={relation === 'update' ? 'processing' : 'warning'} className="plugin-status-tag">
                          {relation === 'update' ? '可更新' : '版本不一致'}
                        </Tag>
                      )}
                    </Flex>
                  </div>
                  <Typography.Paragraph type="secondary" className="market-card-desc" ellipsis={{ rows: 3 }}>
                    {item.description || '暂无描述'}
                  </Typography.Paragraph>
                  <Flex className="market-card-tags" gap={4} wrap>
                    {(item.tags ?? []).slice(0, 4).map((t) => <Tag key={t} className="plugin-mini-tag">{t}</Tag>)}
                  </Flex>
                  <div className="market-card-meta">
                    <Typography.Text type="secondary" ellipsis>
                      {item.author || '未知作者'}{item.publishedAt ? ` · ${formatTime(item.publishedAt)}` : ''}
                    </Typography.Text>
                    <Space size={6} wrap className="market-card-actions">
                      {installed && mismatch && (
                        <Tooltip title={`本地 v${installed.version}，插件市场 v${item.version}`}>
                          <Button
                            size="small"
                            type="primary"
                            ghost
                            icon={<SyncOutlined />}
                            loading={installingId === item.id}
                            onClick={(e) => { e.stopPropagation(); void install(item); }}
                          >
                            {installingId === item.id ? '更新中…' : `更新到 v${item.version}`}
                          </Button>
                        </Tooltip>
                      )}
                    </Space>
                  </div>
                </Card>
              );
            })}
          </div>
        </LogoSpin>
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

      <Modal
        open={!!detailPlugin}
        onCancel={() => setDetailPlugin(null)}
        width={720}
        centered
        destroyOnHidden
        classNames={{ root: 'plugin-detail-modal' }}
        title={detailView ? (
          <div className="market-detail-title">
            <span className="market-icon big">{detailView.icon || '🧩'}</span>
            <div className="market-detail-title-main">
              <Flex align="center" gap={8} wrap>
                <Typography.Title level={5}>{detailView.name}</Typography.Title>
                <Tag className="plugin-mini-tag">v{detailView.version}</Tag>
              </Flex>
              <Typography.Paragraph type="secondary" className="market-detail-desc" ellipsis={{ rows: 2 }}>
                {detailView.description || '暂无描述'}
              </Typography.Paragraph>
            </div>
          </div>
        ) : null}
        footer={detailView ? (
          <Flex className="market-detail-foot" justify="space-between" align="center" gap={10} wrap>
            <Typography.Text type="secondary" className="plugin-detail-note">
              {detailHasUpdate
                ? `本地 v${detailView.version} 与市场 v${detailRemote?.version} 不一致，可直接从远程更新（保留已填配置）。`
                : '点击「配置」打开右侧抽屉填写插件配置并启用。'}
            </Typography.Text>
            <Space size={8} wrap className="market-detail-foot-actions">
              <Button onClick={() => setDetailPlugin(null)}>关闭</Button>
              {detailHasUpdate && detailRemote && (
                <Button
                  icon={<SyncOutlined />}
                  loading={installingId === detailView.id}
                  onClick={() => void install(detailRemote)}
                >
                  {installingId === detailView.id ? '更新中…' : `更新到 v${detailRemote.version}`}
                </Button>
              )}
              <Button
                type={detailHasUpdate ? 'default' : 'primary'}
                icon={<SettingOutlined />}
                onClick={() => {
                  const p = detailView;
                  setDetailPlugin(null);
                  setConfigPlugin(p);
                }}
              >
                配置
              </Button>
            </Space>
          </Flex>
        ) : null}
      >
        {detailView && (
          <>
            <Descriptions
              className="plugin-meta-desc"
              size="small"
              bordered
              column={2}
              items={[
                { key: 'author', label: '作者', children: detailView.author || '—' },
                { key: 'status', label: '本地状态', children: pluginStatus(detailView).text },
                { key: 'localVersion', label: '本地版本', children: `v${detailView.version}` },
                { key: 'marketVersion', label: '市场版本', children: detailRemote ? `v${detailRemote.version}` : '未获取' },
                ...(detailRemote && detailRelation !== 'same'
                  ? [{ key: 'relation', label: '版本状态', children: <Typography.Text type="warning">{versionRelationText(detailRelation)}</Typography.Text> }]
                  : []),
                { key: 'installedAt', label: '安装时间', children: formatTime(detailView.installedAt) },
                { key: 'updatedAt', label: '更新时间', children: formatTime(detailView.updatedAt) },
                { key: 'minSbot', label: '要求 S-BOT', children: detailView.minSbotVersion ? `≥ ${detailView.minSbotVersion}` : '不限' },
                { key: 'id', label: '插件 ID', children: detailView.id },
              ]}
            />
            {(detailView.tags ?? []).length > 0 && (
              <Flex className="market-detail-tags" gap={4} wrap>
                {(detailView.tags ?? []).map((t) => <Tag key={t} className="plugin-mini-tag">{t}</Tag>)}
              </Flex>
            )}
            <section className="market-section">
              <Typography.Title level={5} className="plugin-section-title">插件组成</Typography.Title>
              <Typography.Paragraph type="secondary" className="market-text">
                配置项 {detailView.fields.length} 个 · 自带智能体 {detailView.agents.length} 个 · 技能 {detailView.skills.length} 个 · 提示词 {detailView.prompts} 个 · MCP 服务 {detailView.mcpServers.length} 个
              </Typography.Paragraph>
              {detailView.agents.length > 0 && (
                <Typography.Paragraph type="secondary" className="market-text">
                  自带智能体：{detailView.agents.map((a) => `${a.name}（${a.role}）`).join('、')}
                </Typography.Paragraph>
              )}
            </section>
            {(detailView.features ?? []).length > 0 && (
              <section className="market-section">
                <Typography.Title level={5} className="plugin-section-title">包含能力</Typography.Title>
                <List
                  className="plugin-feature-list"
                  size="small"
                  split={false}
                  dataSource={detailView.features ?? []}
                  renderItem={(f, i) => <List.Item key={`${i}-${f}`}>{f}</List.Item>}
                />
              </section>
            )}
            <section className="market-section">
              <Typography.Title level={5} className="plugin-section-title">配置方式</Typography.Title>
              <div className="market-text market-rich">
                <Markdown text={detailView.configGuide || '点击「配置」打开右侧配置抽屉，填写必填项并点击「保存并启用」即可；若插件声明了 MCP 服务，填写地址/密钥后会自动注入执行引擎。'} />
              </div>
            </section>
            {detailView.readme && (
              <section className="market-section">
                <Typography.Title level={5} className="plugin-section-title">插件详情</Typography.Title>
                <div className="market-readme market-rich"><Markdown text={detailView.readme} /></div>
              </section>
            )}
            {detailView.homepage && (
              <section className="market-section">
                <Typography.Title level={5} className="plugin-section-title">主页</Typography.Title>
                <Typography.Link className="market-link" href={detailView.homepage} target="_blank" rel="noreferrer">
                  <LinkOutlined /> {detailView.homepage}
                </Typography.Link>
              </section>
            )}
          </>
        )}
      </Modal>

      <Modal
        open={!!selected}
        onCancel={() => setSelected(null)}
        width={720}
        centered
        destroyOnHidden
        classNames={{ root: 'plugin-detail-modal' }}
        title={selectedView ? (
          <div className="market-detail-title">
            <span className="market-icon big">{selectedView.icon || '🧩'}</span>
            <div className="market-detail-title-main">
              <Flex align="center" gap={8} wrap>
                <Typography.Title level={5}>{selectedView.name}</Typography.Title>
                <Tag className="plugin-mini-tag">v{selectedView.version}</Tag>
              </Flex>
              <Typography.Paragraph type="secondary" className="market-detail-desc" ellipsis={{ rows: 2 }}>
                {selectedView.description || '暂无描述'}
              </Typography.Paragraph>
            </div>
          </div>
        ) : null}
        footer={selectedView ? (
          <Flex className="market-detail-foot" justify="space-between" align="center" gap={10} wrap>
            <Typography.Text type="secondary" className="plugin-detail-note">
              加载后插件卡片会显示在插件面板「已加载插件」区域；点击卡片上的「配置」在右侧抽屉中填写并启用插件，启用后自带的智能体、技能和 MCP 工具会自动安装。
            </Typography.Text>
            <Space size={8} wrap className="market-detail-foot-actions">
              <Button onClick={() => setSelected(null)}>关闭</Button>
              <Button
                type="primary"
                icon={<DownloadOutlined />}
                loading={installingId === selectedView.id}
                disabled={!!installingId && installingId !== selectedView.id}
                onClick={() => void install(selectedView)}
              >
                {installingId === selectedView.id
                  ? (currentMismatch ? '正在更新…' : '正在加载…')
                  : !current
                    ? '加载插件'
                    : currentRelation === 'same'
                      ? '重新加载（覆盖安装）'
                      : currentRelation === 'update'
                        ? `从远程更新到 v${selectedView.version}`
                        : `以远程 v${selectedView.version} 覆盖本地 v${current.version}`}
              </Button>
            </Space>
          </Flex>
        ) : null}
      >
        {selectedView && (
          <>
            <Descriptions
              className="plugin-meta-desc"
              size="small"
              bordered
              column={2}
              items={[
                { key: 'author', label: '作者', children: selectedView.author || '—' },
                { key: 'publishedAt', label: '发布时间', children: formatTime(selectedView.publishedAt) },
                { key: 'updatedAt', label: '更新时间', children: formatTime(selectedView.updatedAt) },
                { key: 'size', label: '插件大小', children: formatSize(selectedView.size) },
                { key: 'minSbot', label: '要求 S-BOT', children: selectedView.minSbotVersion ? `≥ ${selectedView.minSbotVersion}` : '不限' },
                { key: 'remoteVersion', label: '远程版本', children: `v${selectedView.version}` },
                { key: 'localVersion', label: '本地版本', children: current ? `v${current.version}` : '未安装' },
                { key: 'localStatus', label: '本地状态', children: current ? pluginStatus(current).text : '未安装' },
                ...(current
                  ? [{
                    key: 'relation',
                    label: '版本状态',
                    children: <Typography.Text type={currentMismatch ? 'warning' : undefined}>{versionRelationText(currentRelation)}</Typography.Text>,
                  }]
                  : []),
              ]}
            />

            {(selectedView.tags ?? []).length > 0 && (
              <Flex className="market-detail-tags" gap={4} wrap>
                {selectedView.tags.map((t) => <Tag key={t} className="plugin-mini-tag">{t}</Tag>)}
              </Flex>
            )}

            {selectedView.features.length > 0 && (
              <section className="market-section">
                <Typography.Title level={5} className="plugin-section-title">包含能力</Typography.Title>
                <List
                  className="plugin-feature-list"
                  size="small"
                  split={false}
                  dataSource={selectedView.features}
                  renderItem={(f, i) => <List.Item key={`${i}-${f}`}>{f}</List.Item>}
                />
              </section>
            )}

            <section className="market-section">
              <Typography.Title level={5} className="plugin-section-title">配置方式</Typography.Title>
              <div className="market-text market-rich">
                <Markdown
                  text={selectedView.configGuide
                    || '加载后插件卡片会直接显示在插件面板的「已加载插件」区域；点击卡片查看插件详情，点击「配置」从右侧弹出配置抽屉，填写必填项并点击「保存并启用」即可。若插件还声明了 MCP 服务，填写相应地址/密钥后会自动注入执行引擎。'}
                />
              </div>
            </section>

            {selectedView.readme && (
              <section className="market-section">
                <Typography.Title level={5} className="plugin-section-title">插件详情</Typography.Title>
                <div className="market-readme market-rich"><Markdown text={selectedView.readme} /></div>
              </section>
            )}

            {selectedView.homepage && (
              <section className="market-section">
                <Typography.Title level={5} className="plugin-section-title">主页</Typography.Title>
                <Typography.Link className="market-link" href={selectedView.homepage} target="_blank" rel="noreferrer">
                  <LinkOutlined /> {selectedView.homepage}
                </Typography.Link>
              </section>
            )}
          </>
        )}
      </Modal>
    </div>
  );
}

export default function PluginMarketPage(props: Props) {
  return (
    <AntdThemeProvider>
      <PluginMarketPageContent {...props} />
    </AntdThemeProvider>
  );
}
