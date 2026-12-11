import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Agent, ModelInfo } from '@sbot/shared';
import { fetchAgents, fetchModels, fetchUsageSummary, probeModel, setDefaultModel, type UsageModelRow, type UsageSummary } from './api';

/**
 * 模型拓扑：左边是客户端，右边是已连接的模型；
 * 悬浮模型看元数据和用量，可以测评、设为默认；下面是智能体的绑定/自动路由情况。
 */

function fmtNum(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
}

function fmtCost(n: number): string {
  if (!n) return '$0';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}

const TAG_LABEL: Record<string, string> = {
  code: '代码',
  tools: '工具调用',
  fast: '快',
  zh: '中文',
  long: '长上下文',
};

export function ModelTopology({ onToast }: { onToast: (msg: string) => void }) {
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [usage, setUsage] = useState<UsageSummary | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const [ms, us, ag] = await Promise.all([
        fetchModels(),
        fetchUsageSummary(30).catch(() => null),
        fetchAgents().catch(() => [] as Agent[]),
      ]);
      setModels(ms);
      if (us) setUsage(us);
      setAgents(ag);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, [onToast]);

  useEffect(() => { void load(); }, [load]);

  const usageById = useMemo(() => {
    const m = new Map<string, UsageModelRow>();
    for (const r of usage?.models ?? []) m.set(r.id, r);
    return m;
  }, [usage]);

  const boundAgents = useMemo(() => {
    const m = new Map<string, Agent[]>();
    for (const a of agents) {
      if (!a.modelId) continue;
      const list = m.get(a.modelId) ?? [];
      list.push(a);
      m.set(a.modelId, list);
    }
    return m;
  }, [agents]);

  const autoAgents = agents.filter((a) => !a.modelId && a.routeMode === 'auto');

  async function probe(id: string) {
    setBusy(id);
    try {
      const r = await probeModel(id);
      const tags = ((r.meta?.tags as string[]) ?? []).map((t) => TAG_LABEL[t] ?? t).join(' / ');
      onToast(`测评完成：${r.latencyMs}ms，工具调用${r.toolsOk ? '正常' : '不支持'}${tags ? `，标签：${tags}` : ''}`);
      await load();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function makeDefault(id: string) {
    try {
      await setDefaultModel(id);
      onToast('已设为默认模型');
      await load();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  const hovered = hover ? models.find((m) => m.id === hover.id) ?? null : null;

  return (
    <div className="page model-page">
      <div className="mt-head">
        <div>
          <h2>模型拓扑</h2>
          <p>
            共 {models.length} 个模型 · 最近 {usage?.days ?? 30} 天用量 {fmtNum(usage?.totals.tokensIn ?? 0)} 输入 / {fmtNum(usage?.totals.tokensOut ?? 0)} 输出 · 成本 {fmtCost(usage?.totals.cost ?? 0)}
            {usage && !usage.engine ? '（引擎未运行，仅统计直连用量）' : ''}
          </p>
        </div>
        <div className="mt-actions">
          <button className="btn" onClick={() => void load()} disabled={loading}>{loading ? '读取中…' : '刷新'}</button>
        </div>
      </div>

      <div className="mt-canvas">
        <div className="mt-client">
          <div className="mt-client-dot" />
          <div className="mt-client-name">S-BOT 客户端</div>
          <div className="mt-client-sub">{agents.length} 个智能体</div>
          <div className="mt-client-sub">{autoAgents.length} 个自动路由</div>
        </div>

        <div className="mt-bus" />

        <div className="mt-models">
          {models.length === 0 && !loading && (
            <div className="mt-empty">还没有配置模型，去「设置 → 模型服务」添加。</div>
          )}
          {models.map((m) => {
            const u = usageById.get(m.id);
            const bound = boundAgents.get(m.id) ?? [];
            const tags = m.meta?.tags ?? [];
            return (
              <div
                key={m.id}
                className={`mt-card ${m.isDefault ? 'default' : ''}`}
                onMouseEnter={(e) => setHover({ id: m.id, x: e.clientX, y: e.clientY })}
                onMouseMove={(e) => setHover((prev) => (prev && prev.id === m.id ? { id: m.id, x: e.clientX, y: e.clientY } : prev))}
                onMouseLeave={() => setHover(null)}
              >
                <div className="mt-card-head">
                  <span className={`mt-dot ${m.meta?.probedAt ? 'ok' : ''}`} />
                  <b>{m.name}</b>
                  {m.isDefault && <span className="mt-badge">默认</span>}
                  {bound.length > 0 && <span className="mt-badge bound">{bound.length} 绑定</span>}
                </div>
                <div className="mt-model-id">{m.model}</div>
                <div className="mt-card-foot">
                  <span>今日 {fmtNum((u?.todayTokensIn ?? 0) + (u?.todayTokensOut ?? 0))} tok</span>
                  <span>{fmtCost(u?.todayCost ?? 0)}</span>
                  {m.meta?.latencyMs ? <span>{m.meta.latencyMs}ms</span> : null}
                </div>
                <div className="mt-tags">
                  {tags.slice(0, 4).map((t) => <span key={t} className="mt-tag">{TAG_LABEL[t] ?? t}</span>)}
                  {m.tools ? <span className="mt-tag">tools</span> : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-agents">
        <h3>智能体路由</h3>
        <div className="mt-agent-grid">
          {agents.filter((a) => a.modelId || a.routeMode === 'auto').map((a) => {
            const m = a.modelId ? models.find((x) => x.id === a.modelId) : null;
            return (
              <div key={a.id} className="mt-agent">
                <span className="nm" style={{ color: a.color }}>{a.name}</span>
                {m ? <span className="as">强绑定 · {m.name}</span> : <span className="as auto">自动路由</span>}
              </div>
            );
          })}
          {agents.every((a) => !a.modelId && a.routeMode !== 'auto') && (
            <div className="mt-empty">所有智能体都跟随默认模型。可以在智能体编辑里绑定模型或勾选「自动路由」。</div>
          )}
        </div>
      </div>

      {hovered && hover && (
        <div
          className="mt-pop"
          style={{
            left: Math.min(hover.x + 16, window.innerWidth - 320),
            top: Math.min(hover.y + 12, window.innerHeight - 260),
          }}
        >
          <div className="mt-pop-head">
            <b>{hovered.name}</b>
            {hovered.isDefault && <span className="mt-badge">默认</span>}
          </div>
          <div className="mt-pop-row"><span>模型</span><code>{hovered.model}</code></div>
          <div className="mt-pop-row"><span>地址</span><code>{hovered.baseUrl}</code></div>
          <div className="mt-pop-row"><span>上下文</span><span>{hovered.meta?.contextWindow ? fmtNum(hovered.meta.contextWindow) : '未知'}</span></div>
          <div className="mt-pop-row"><span>工具调用</span><span>{hovered.meta?.toolsOk === undefined ? '未测评' : hovered.meta.toolsOk ? '支持' : '不支持'}</span></div>
          <div className="mt-pop-row"><span>延迟</span><span>{hovered.meta?.latencyMs ? `${hovered.meta.latencyMs}ms` : '未测评'}</span></div>
          <div className="mt-pop-row"><span>今日</span><span>{fmtNum(usageById.get(hovered.id)?.todayTokensIn ?? 0)} 输入 / {fmtNum(usageById.get(hovered.id)?.todayTokensOut ?? 0)} 输出</span></div>
          <div className="mt-pop-row"><span>30 天</span><span>{fmtNum(usageById.get(hovered.id)?.tokensIn ?? 0)} 输入 / {fmtNum(usageById.get(hovered.id)?.tokensOut ?? 0)} 输出</span></div>
          <div className="mt-pop-row"><span>成本</span><span>{fmtCost(usageById.get(hovered.id)?.cost ?? 0)}</span></div>
          <div className="mt-pop-row"><span>绑定智能体</span><span>{(boundAgents.get(hovered.id) ?? []).map((a) => a.name).join('、') || '—'}</span></div>
          <div className="mt-pop-actions">
            <button className="btn" disabled={busy === hovered.id} onClick={() => void probe(hovered.id)}>
              {busy === hovered.id ? '测评中…' : '测评'}
            </button>
            {!hovered.isDefault && <button className="btn" onClick={() => void makeDefault(hovered.id)}>设为默认</button>}
          </div>
        </div>
      )}
    </div>
  );
}
