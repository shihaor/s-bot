import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Empty,
  Flex,
  Input,
  List,
  Modal,
  Space,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { CopyOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import { LogoLoading } from './LogoLoading';
import { Markdown } from './markdown';
import {
  fetchCloudTerminal,
  fetchCloudTerminals,
  syncCloudAgent,
  syncCloudSkill,
  type CloudSharedAgent,
  type CloudSharedSkill,
  type CloudTerminal,
  type CloudTerminalView,
} from './api';
import { EfficiencyShareCard, normalizeEfficiencyCard } from './EfficiencyShareCard';

interface Props {
  onToast: (msg: string) => void;
  onSynced: () => void;
}

function ago(ts?: number): string {
  if (!ts) return '-';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function terminalName(t: CloudTerminal): string {
  return t.name || t.instanceId || `终端 ${t.id}`;
}

function CloudPageContent({ onToast, onSynced }: Props) {
  const [center, setCenter] = useState('');
  const [terminals, setTerminals] = useState<CloudTerminal[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [view, setView] = useState<CloudTerminalView | null>(null);
  const [viewBusy, setViewBusy] = useState(false);
  const [tab, setTab] = useState<'agents' | 'skills'>('agents');
  const [withMemory, setWithMemory] = useState(true);
  const [syncKey, setSyncKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [detailAsset, setDetailAsset] = useState<{ kind: 'agent' | 'skill'; data: CloudSharedAgent | CloudSharedSkill } | null>(null);

  const loadTerminals = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetchCloudTerminals();
      setCenter(r.center);
      setTerminals(r.terminals);
      setError('');
      setSelectedId((cur) => cur ?? r.terminals[0]?.id ?? null);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTerminals();
    const timer = window.setInterval(() => { void loadTerminals(); }, 15000);
    return () => window.clearInterval(timer);
  }, [loadTerminals]);

  useEffect(() => {
    if (selectedId == null) { setView(null); return; }
    let cancelled = false;
    setViewBusy(true);
    void fetchCloudTerminal(selectedId)
      .then((v) => { if (!cancelled) setView(v); })
      .catch((e) => { if (!cancelled) { setView(null); onToast(String((e as Error)?.message ?? e)); } })
      .finally(() => { if (!cancelled) setViewBusy(false); });
    return () => { cancelled = true; };
  }, [selectedId, onToast]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return terminals;
    return terminals.filter((t) => [t.name, t.ip, t.version].some((x) => String(x ?? '').toLowerCase().includes(q)));
  }, [terminals, query]);

  const selected = terminals.find((t) => t.id === selectedId) ?? view?.terminal ?? null;
  const detailAgent = detailAsset?.kind === 'agent' ? detailAsset.data as CloudSharedAgent : null;
  const detailEfficiency = detailAgent ? normalizeEfficiencyCard(detailAgent.efficiency) : null;

  async function doSyncSkill(s: CloudSharedSkill) {
    if (!selectedId) return;
    const key = `skill:${s.id}`;
    setSyncKey(key);
    try {
      const r = await syncCloudSkill(selectedId, s.id, false);
      onToast(r.duplicate ? `技能「${s.name}」已存在于本地，已跳过重复同步` : `已同步技能「${s.name}」`);
      onSynced();
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setSyncKey(null);
    }
  }

  async function doSyncAgent(a: CloudSharedAgent) {
    if (!selectedId) return;
    const key = `agent:${a.id}`;
    setSyncKey(key);
    try {
      const r = await syncCloudAgent(selectedId, a.id, withMemory);
      onToast(r.duplicate
        ? `智能体「${a.name}」已存在于本地，已跳过重复同步`
        : (r.warning ? `已同步「${a.name}」，但${r.warning}` : `已同步智能体「${a.name}」${r.messages ? `（含 ${r.messages} 条记忆）` : ''}`));
      onSynced();
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setSyncKey(null);
    }
  }

  function openDetail(kind: 'agent' | 'skill', data: CloudSharedAgent | CloudSharedSkill) {
    setDetailAsset({ kind, data });
  }

  function copyDetailText() {
    if (!detailAsset) return;
    const text = detailAsset.kind === 'agent'
      ? (detailAsset.data as CloudSharedAgent).systemPrompt ?? ''
      : (detailAsset.data as CloudSharedSkill).content ?? '';
    void navigator.clipboard?.writeText(text);
    onToast('已复制到剪贴板');
  }

  const renderAgentItem = (a: CloudSharedAgent) => {
    const eff = normalizeEfficiencyCard(a.efficiency);
    const syncing = syncKey === `agent:${a.id}`;
    const hasTags = a.shareMemory === false || (a.skills ?? []).length > 0 || (a.tags ?? []).length > 0;
    return (
      <List.Item key={a.id} className="cloud-asset-item">
        <Tooltip title="点击查看提示词">
          <Card
            hoverable
            size="small"
            className={`cloud-asset${eff ? ' cloud-asset-eff' : ''}`}
            role="button"
            tabIndex={0}
            onClick={() => openDetail('agent', a)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openDetail('agent', a);
              }
            }}
          >
            <Flex className="cloud-asset-row" gap={12} align="flex-start">
              <div className="cloud-asset-main">
                {eff ? (
                  <EfficiencyShareCard agent={eff} />
                ) : (
                  <Flex gap={6} wrap align="center">
                    <Typography.Text strong className="cloud-asset-name">{a.name}</Typography.Text>
                    {a.role && <Tag className="cloud-role-tag">{a.role}</Tag>}
                  </Flex>
                )}
                {eff ? (
                  a.description && (
                    <Typography.Paragraph type="secondary" className="cloud-asset-desc" ellipsis={{ rows: 2 }}>
                      {a.description}
                    </Typography.Paragraph>
                  )
                ) : (
                  <Typography.Paragraph type="secondary" className="cloud-asset-desc" ellipsis={{ rows: 2 }}>
                    {a.description || a.systemPrompt?.slice(0, 120) || '没有描述'}
                  </Typography.Paragraph>
                )}
                {hasTags && (
                  <Flex gap={4} wrap className="cloud-asset-tags">
                    {a.shareMemory === false && <Tag color="warning" className="cloud-mini-tag">不共享记忆</Tag>}
                    {(a.skills ?? []).slice(0, 6).map((s) => <Tag key={`s-${s}`} className="cloud-mini-tag">{s}</Tag>)}
                    {(a.tags ?? []).slice(0, 4).map((s) => <Tag key={`t-${s}`} className="cloud-mini-tag">{s}</Tag>)}
                  </Flex>
                )}
              </div>
              <Button
                type="primary"
                className="cloud-sync-btn"
                loading={syncing}
                disabled={!!syncKey}
                onClick={(e) => { e.stopPropagation(); void doSyncAgent(a); }}
              >
                {syncing ? '同步中…' : '同步到本机'}
              </Button>
            </Flex>
          </Card>
        </Tooltip>
      </List.Item>
    );
  };

  const renderSkillItem = (s: CloudSharedSkill) => {
    const syncing = syncKey === `skill:${s.id}`;
    return (
      <List.Item key={s.id} className="cloud-asset-item">
        <Tooltip title="点击查看技能内容">
          <Card
            hoverable
            size="small"
            className="cloud-asset"
            role="button"
            tabIndex={0}
            onClick={() => openDetail('skill', s)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openDetail('skill', s);
              }
            }}
          >
            <Flex className="cloud-asset-row" gap={12} align="flex-start">
              <div className="cloud-asset-main">
                <Flex gap={6} wrap align="center">
                  <Typography.Text strong className="cloud-asset-name">{s.name}</Typography.Text>
                  <Tag className="cloud-role-tag">{s.id}</Tag>
                </Flex>
                <Typography.Paragraph type="secondary" className="cloud-asset-desc" ellipsis={{ rows: 2 }}>
                  {s.description || '没有描述'}
                </Typography.Paragraph>
              </div>
              <Tooltip title={s.content ? '把技能正文写到本机技能目录' : '对方没有共享技能正文'}>
                <span className="cloud-sync-wrap" onClick={(e) => e.stopPropagation()}>
                  <Button
                    type="primary"
                    className="cloud-sync-btn"
                    loading={syncing}
                    disabled={!!syncKey || !s.content}
                    onClick={() => void doSyncSkill(s)}
                  >
                    {syncing ? '同步中…' : '同步到本机'}
                  </Button>
                </span>
              </Tooltip>
            </Flex>
          </Card>
        </Tooltip>
      </List.Item>
    );
  };

  const agentsEmpty = (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这台终端没有共享智能体" />
  );
  const skillsEmpty = (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这台终端没有共享技能" />
  );
  const viewingLoading = (
    <LogoLoading className="cloud-view-loading" text="正在读取共享内容…" />
  );

  return (
    <div className="page cloud-page cloud-ui-page">
      <Flex className="cloud-head" justify="space-between" align="flex-start" gap={12} wrap>
        <div>
          <Typography.Title level={4} className="cloud-title">云端终端</Typography.Title>
          <Typography.Text type="secondary" className="cloud-head-sub">
            {center ? `技术组件中心：${center}` : '还没配置技术组件中心（设置 → 服务端）'}
          </Typography.Text>
        </div>
        <Flex className="cloud-actions" gap={8} align="center" wrap>
          <Input
            className="cloud-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索终端名称 / IP"
            aria-label="搜索终端名称 / IP"
            prefix={<SearchOutlined />}
            allowClear
          />
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void loadTerminals()}>
            {loading ? '刷新中…' : '刷新'}
          </Button>
        </Flex>
      </Flex>

      {error && <Alert className="cloud-error" type="error" showIcon message={error} />}

      <div className="cloud-wrap">
        <Card className="cloud-panel-card cloud-list-card">
          {shown.length === 0 ? (
            loading ? (
              <LogoLoading className="cloud-list-empty" text="正在读取终端列表…" />
            ) : (
              <Empty
                className="cloud-list-empty"
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="还没有终端上报"
              />
            )
          ) : (
            <List
              className="cloud-terminal-list"
              dataSource={shown}
              split={false}
              renderItem={(t) => {
                const active = t.id === selectedId;
                const online = !!t.online;
                return (
                  <List.Item
                    key={t.id}
                    className={`cloud-terminal-item${active ? ' on' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-current={active ? 'true' : undefined}
                    onClick={() => setSelectedId(t.id)}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setSelectedId(t.id);
                      }
                    }}
                  >
                    <Badge status={online ? 'success' : 'default'} />
                    <Flex vertical className="cloud-terminal-main" gap={2}>
                      <Typography.Text strong={active} ellipsis className="cloud-terminal-name">
                        {terminalName(t)}
                      </Typography.Text>
                      <Typography.Text type="secondary" ellipsis className="cloud-terminal-sub">
                        {t.ip ? `${t.ip}${t.port ? `:${t.port}` : ''}` : '-'}
                        {t.version ? ` · v${t.version}` : ''}
                      </Typography.Text>
                    </Flex>
                    <Flex vertical align="flex-end" className="cloud-terminal-meta" gap={3}>
                      <Tag color={online ? 'success' : 'default'}>{online ? '在线' : ago(t.lastSeen)}</Tag>
                      <Typography.Text type="secondary" className="cloud-terminal-counts">
                        {t.agentCount ?? 0} 智能体 · {t.skillCount ?? 0} 技能
                      </Typography.Text>
                    </Flex>
                  </List.Item>
                );
              }}
            />
          )}
        </Card>

        <Card className="cloud-panel-card cloud-detail-card">
          {!selected ? (
            <Empty
              className="cloud-detail-empty"
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="选一台终端查看共享内容"
            />
          ) : (
            <>
              <Flex className="cloud-detail-head" justify="space-between" align="flex-start" gap={12} wrap>
                <div className="cloud-detail-meta">
                  <Typography.Title level={5} className="cloud-terminal-title">
                    <Badge status={selected.online ? 'success' : 'default'} />
                    <span>{terminalName(selected)}</span>
                  </Typography.Title>
                  <Typography.Text type="secondary" className="cloud-terminal-info">
                    {selected.ip ? `${selected.ip}${selected.port ? `:${selected.port}` : ''}` : '没有上报地址'}
                    {selected.version ? ` · v${selected.version}` : ''}
                    {selected.os ? ` · ${selected.os}` : ''}
                    {` · ${selected.online ? '在线' : `最后上报 ${ago(selected.lastSeen)}`}`}
                  </Typography.Text>
                </div>
                <Tooltip title="终端在线且对方允许共享记忆时，可以从对方拉取带私聊记忆的智能体包；对方关闭记忆共享时只能同步智能体本体">
                  <Checkbox
                    className="cloud-memory"
                    checked={withMemory}
                    onChange={(e) => setWithMemory(e.target.checked)}
                  >
                    带私聊记忆
                  </Checkbox>
                </Tooltip>
              </Flex>

              <Tabs
                className="cloud-tabs"
                activeKey={tab}
                onChange={(key) => setTab(key as 'agents' | 'skills')}
                items={[
                  {
                    key: 'agents',
                    label: `智能体 ${view?.agents.length ?? selected.agentCount ?? 0}`,
                    children: (
                      <div className="cloud-assets">
                        {view ? (
                          <List
                            className="cloud-asset-list"
                            dataSource={view.agents}
                            split={false}
                            locale={{ emptyText: agentsEmpty }}
                            renderItem={renderAgentItem}
                          />
                        ) : viewingLoading}
                      </div>
                    ),
                  },
                  {
                    key: 'skills',
                    label: `技能 ${view?.skills.length ?? selected.skillCount ?? 0}`,
                    children: (
                      <div className="cloud-assets">
                        {view ? (
                          <List
                            className="cloud-asset-list"
                            dataSource={view.skills}
                            split={false}
                            locale={{ emptyText: skillsEmpty }}
                            renderItem={renderSkillItem}
                          />
                        ) : viewingLoading}
                      </div>
                    ),
                  },
                ]}
                tabBarExtraContent={viewBusy ? (
                  <LogoLoading inline size="xs" text="读取中…" className="cloud-busy" />
                ) : null}
              />
            </>
          )}
        </Card>
      </div>

      <Modal
        open={!!detailAsset}
        onCancel={() => setDetailAsset(null)}
        width={760}
        centered
        destroyOnHidden
        className="cloud-asset-modal"
        title={detailAsset ? (
          <Flex vertical gap={2} className="cloud-detail-title">
            <Typography.Title level={5}>{detailAsset.data.name}</Typography.Title>
            <Typography.Text type="secondary">
              {detailAsset.kind === 'agent'
                ? [(detailAsset.data as CloudSharedAgent).role, (detailAsset.data as CloudSharedAgent).model].filter(Boolean).join(' · ')
                : `技能 · ${(detailAsset.data as CloudSharedSkill).id}`}
            </Typography.Text>
          </Flex>
        ) : null}
        footer={detailAsset ? (
          <Flex justify="flex-end">
            <Space size={8}>
              <Button icon={<CopyOutlined />} onClick={copyDetailText}>复制</Button>
              <Button type="primary" onClick={() => setDetailAsset(null)}>关闭</Button>
            </Space>
          </Flex>
        ) : null}
      >
        {detailAsset && (
          <div className="cloud-asset-body">
            {detailAsset.kind === 'agent' && detailAgent && (
              <>
                <Flex align="baseline" gap={6} className="cloud-modal-section-title">
                  <Typography.Title level={5}>效能评分</Typography.Title>
                  <Typography.Text type="secondary" className="cloud-eff-sub">来自对方终端最近上报</Typography.Text>
                </Flex>
                {detailEfficiency ? (
                  <div className="cloud-eff-block"><EfficiencyShareCard agent={detailEfficiency} /></div>
                ) : (
                  <Alert
                    className="cloud-eff-empty"
                    type="info"
                    showIcon
                    message="该智能体尚未上报效能评分"
                    description="对方在效能中心生成评分并上报后，这里会自动显示分享卡片。"
                  />
                )}
                {detailAgent.description && (
                  <Typography.Paragraph className="cloud-asset-note">{detailAgent.description}</Typography.Paragraph>
                )}
                {detailAgent.shareMemory === false && (
                  <Alert
                    className="cloud-eff-empty"
                    type="warning"
                    showIcon
                    message="对方已关闭记忆共享"
                    description="同步到本机时只能获取智能体本体、提示词和技能，无法拉取私聊记忆。"
                  />
                )}
                <Typography.Title level={5} className="cloud-fields-title">系统提示词</Typography.Title>
                <div className="cloud-code cloud-md"><Markdown text={detailAgent.systemPrompt || '（对方没有共享系统提示词）'} /></div>
                <Typography.Title level={5} className="cloud-fields-title">关联技能</Typography.Title>
                <Typography.Paragraph className="cloud-asset-note">
                  {(detailAgent.skills ?? []).join('、') || '无'}
                </Typography.Paragraph>
              </>
            )}
            {detailAsset.kind === 'skill' && (
              <>
                <Typography.Title level={5} className="cloud-fields-title">技能内容</Typography.Title>
                <Input.TextArea
                  className="cloud-skill-content"
                  aria-label="技能内容"
                  value={(detailAsset.data as CloudSharedSkill).content || '（对方没有共享技能正文）'}
                  readOnly
                  variant="outlined"
                  autoSize={{ minRows: 6, maxRows: 18 }}
                />
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}

export default function CloudPage(props: Props) {
  return (
    <AntdThemeProvider>
      <CloudPageContent {...props} />
    </AntdThemeProvider>
  );
}
