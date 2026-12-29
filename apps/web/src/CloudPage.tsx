import { useCallback, useEffect, useMemo, useState } from 'react';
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

export default function CloudPage({ onToast, onSynced }: Props) {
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

  return (
    <div className="page cloud-page">
      <div className="cloud-head">
        <div>
          <h2>云端终端</h2>
          <p>{center ? `技术组件中心：${center}` : '还没配置技术组件中心（设置 → 服务端）'}</p>
        </div>
        <div className="cloud-actions">
          <input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索终端名称 / IP" />
          <button className="btn" disabled={loading} onClick={() => void loadTerminals()}>{loading ? '刷新中…' : '刷新'}</button>
        </div>
      </div>

      {error && <div className="cloud-error">{error}</div>}

      <div className="cloud-wrap">
        <div className="cloud-list">
          {shown.length === 0 && <div className="cloud-empty">{loading ? '读取中…' : '还没有终端上报'}</div>}
          {shown.map((t) => (
            <button
              key={t.id}
              className={`cloud-item ${t.id === selectedId ? 'on' : ''}`}
              onClick={() => setSelectedId(t.id)}
            >
              <span className={`cloud-dot ${t.online ? 'online' : ''}`} title={t.online ? '在线' : '离线'} />
              <span className="cloud-item-main">
                <span className="cloud-item-name">{t.name || t.instanceId || `终端 ${t.id}`}</span>
                <span className="cloud-item-sub">
                  {t.ip ? `${t.ip}${t.port ? `:${t.port}` : ''}` : '-'}
                  {t.version ? ` · v${t.version}` : ''}
                </span>
              </span>
              <span className="cloud-item-meta">
                <span>{t.online ? '在线' : ago(t.lastSeen)}</span>
                <span>{t.agentCount ?? 0} 智能体 · {t.skillCount ?? 0} 技能</span>
              </span>
            </button>
          ))}
        </div>

        <div className="cloud-detail">
          {!selected ? (
            <div className="cloud-empty">选一台终端查看共享内容</div>
          ) : (
            <>
              <div className="cloud-detail-head">
                <div>
                  <h3>{selected.name} <span className={`cloud-dot ${selected.online ? 'online' : ''}`} /></h3>
                  <p>
                    {selected.ip ? `${selected.ip}${selected.port ? `:${selected.port}` : ''}` : '没有上报地址'}
                    {selected.version ? ` · v${selected.version}` : ''}
                    {selected.os ? ` · ${selected.os}` : ''}
                    {` · ${selected.online ? '在线' : `最后上报 ${ago(selected.lastSeen)}`}`}
                  </p>
                </div>
                <label className="cloud-memory" title="终端在线且对方允许共享记忆时，可以从对方拉取带私聊记忆的智能体包；对方关闭记忆共享时只能同步智能体本体">
                  <input type="checkbox" checked={withMemory} onChange={(e) => setWithMemory(e.target.checked)} />
                  带私聊记忆
                </label>
              </div>

              <div className="cloud-tabs">
                <button className={tab === 'agents' ? 'on' : ''} onClick={() => setTab('agents')}>
                  智能体 {view?.agents.length ?? selected.agentCount ?? 0}
                </button>
                <button className={tab === 'skills' ? 'on' : ''} onClick={() => setTab('skills')}>
                  技能 {view?.skills.length ?? selected.skillCount ?? 0}
                </button>
                {viewBusy && <span className="cloud-busy">读取中…</span>}
              </div>

              <div className="cloud-assets">
                {!view && viewBusy && <div className="cloud-empty">读取中…</div>}
                {view && tab === 'agents' && (
                  view.agents.length === 0
                    ? <div className="cloud-empty">这台终端没有共享智能体</div>
                    : view.agents.map((a) => {
                      const eff = normalizeEfficiencyCard(a.efficiency);
                      const syncBtn = (
                        <button
                          className="btn primary"
                          disabled={!!syncKey}
                          onClick={(e) => { e.stopPropagation(); void doSyncAgent(a); }}
                        >
                          {syncKey === `agent:${a.id}` ? '同步中…' : '同步到本机'}
                        </button>
                      );
                      if (eff) {
                        return (
                          <div
                            key={a.id}
                            className="cloud-asset clickable cloud-asset-eff"
                            onClick={() => setDetailAsset({ kind: 'agent', data: a })}
                            title="点击查看提示词"
                          >
                            <div className="cloud-asset-main">
                              <EfficiencyShareCard agent={eff} />
                              {a.description && <div className="cloud-asset-desc">{a.description}</div>}
                              {((a.skills ?? []).length > 0 || (a.tags ?? []).length > 0 || a.shareMemory === false) && (
                                <div className="cloud-asset-tags">
                                  {a.shareMemory === false && <i className="tag">不共享记忆</i>}
                                  {(a.skills ?? []).slice(0, 6).map((s) => <i key={s}>{s}</i>)}
                                  {(a.tags ?? []).slice(0, 4).map((s) => <i key={`t-${s}`} className="tag">{s}</i>)}
                                </div>
                              )}
                            </div>
                            {syncBtn}
                          </div>
                        );
                      }
                      return (
                        <div
                          key={a.id}
                          className="cloud-asset clickable"
                          onClick={() => setDetailAsset({ kind: 'agent', data: a })}
                          title="点击查看提示词"
                        >
                          <div className="cloud-asset-main">
                            <div className="cloud-asset-title">
                              {a.name} <span className="cloud-asset-role">{a.role}</span>
                            </div>
                            <div className="cloud-asset-desc">{a.description || a.systemPrompt?.slice(0, 120) || '没有描述'}</div>
                            <div className="cloud-asset-tags">
                              {a.shareMemory === false && <i className="tag">不共享记忆</i>}
                              {(a.skills ?? []).slice(0, 6).map((s) => <i key={s}>{s}</i>)}
                              {(a.tags ?? []).slice(0, 4).map((s) => <i key={`t-${s}`} className="tag">{s}</i>)}
                            </div>
                          </div>
                          {syncBtn}
                        </div>
                      );
                    })
                )}
                {view && tab === 'skills' && (
                  view.skills.length === 0
                    ? <div className="cloud-empty">这台终端没有共享技能</div>
                    : view.skills.map((s) => (
                      <div
                        key={s.id}
                        className="cloud-asset clickable"
                        onClick={() => setDetailAsset({ kind: 'skill', data: s })}
                        title="点击查看技能内容"
                      >
                        <div className="cloud-asset-main">
                          <div className="cloud-asset-title">{s.name} <span className="cloud-asset-role">{s.id}</span></div>
                          <div className="cloud-asset-desc">{s.description || '没有描述'}</div>
                        </div>
                        <button
                          className="btn primary"
                          disabled={!!syncKey || !s.content}
                          onClick={(e) => { e.stopPropagation(); void doSyncSkill(s); }}
                          title={s.content ? '把技能正文写到本机技能目录' : '对方没有共享技能正文'}
                        >
                          {syncKey === `skill:${s.id}` ? '同步中…' : '同步到本机'}
                        </button>
                      </div>
                    ))
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {detailAsset && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setDetailAsset(null); }}>
          <div className="sheet cloud-asset-sheet">
            <div className="sheet-head">
              <h3>{detailAsset.data.name}</h3>
              <p>
                {detailAsset.kind === 'agent'
                  ? [ (detailAsset.data as CloudSharedAgent).role, (detailAsset.data as CloudSharedAgent).model].filter(Boolean).join(' · ')
                  : `技能 · ${(detailAsset.data as CloudSharedSkill).id}`}
              </p>
            </div>
            <div className="sheet-body cloud-asset-body">
              {detailAsset.kind === 'agent' && detailAgent && (
                <>
                  <h4>效能评分 <span className="cloud-eff-sub">来自对方终端最近上报</span></h4>
                  {detailEfficiency
                    ? <div className="cloud-eff-block"><EfficiencyShareCard agent={detailEfficiency} /></div>
                    : <p className="cloud-asset-note cloud-eff-empty">该智能体尚未上报效能评分；对方在效能中心生成评分并上报后，这里会自动显示分享卡片。</p>}
                  {detailAgent.description && (
                    <p className="cloud-asset-note">{detailAgent.description}</p>
                  )}
                  {detailAgent.shareMemory === false && (
                    <p className="cloud-asset-note cloud-eff-empty">对方已关闭记忆共享：同步到本机时只能获取智能体本体、提示词和技能，无法拉取私聊记忆。</p>
                  )}
                  <h4>系统提示词</h4>
                  <pre>{detailAgent.systemPrompt || '（对方没有共享系统提示词）'}</pre>
                  <h4>关联技能</h4>
                  <p className="cloud-asset-note">
                    {(detailAgent.skills ?? []).join('、') || '无'}
                  </p>
                </>
              )}
              {detailAsset.kind === 'skill' && (
                <>
                  <h4>技能内容</h4>
                  <pre>{(detailAsset.data as CloudSharedSkill).content || '（对方没有共享技能正文）'}</pre>
                </>
              )}
            </div>
            <div className="sheet-foot">
              <button
                className="btn"
                onClick={() => {
                  const text = detailAsset.kind === 'agent'
                    ? (detailAsset.data as CloudSharedAgent).systemPrompt ?? ''
                    : (detailAsset.data as CloudSharedSkill).content ?? '';
                  void navigator.clipboard?.writeText(text);
                  onToast('已复制到剪贴板');
                }}
              >
                复制
              </button>
              <button className="btn primary" onClick={() => setDetailAsset(null)}>关闭</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
