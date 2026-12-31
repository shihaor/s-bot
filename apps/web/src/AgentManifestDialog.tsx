import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Agent } from '@sbot/shared';
import { Button, Input } from 'antd';
import {
  fetchAgentManifest,
  rejectAgentVersion,
  releaseAgentVersion,
  rollbackAgentVersion,
  saveAgentManifest,
  type AgentReleaseInfo,
  type AgentVersionInfo,
} from './api';

const VERSION_STATUS_LABEL: Record<string, string> = {
  released: '生产',
  archived: '历史',
  candidate: '候选',
  draft: '草稿',
  rejected: '已拒绝',
};
const RELEASE_ACTION_LABEL: Record<string, string> = {
  create: '创建',
  edit: '编辑保存',
  release: '发布',
  rollback: '回滚',
  import: '导入',
};

type DiffLine = { type: ' ' | '+' | '-'; text: string };

/** 轻量行级 LCS Diff，用于对比版本 YAML 与当前配置 */
function lineDiff(aText: string, bText: string): DiffLine[] {
  const a = aText.replace(/\r\n/g, '\n').split('\n');
  const b = bText.replace(/\r\n/g, '\n').split('\n');
  const n = a.length;
  const m = b.length;
  if (n * m > 400000) {
    return [
      ...a.map((text) => ({ type: '-' as const, text })),
      ...b.map((text) => ({ type: '+' as const, text })),
    ];
  }
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ type: ' ', text: a[i]! });
      i++; j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ type: '-', text: a[i]! });
      i++;
    } else {
      out.push({ type: '+', text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ type: '-', text: a[i++]! });
  while (j < m) out.push({ type: '+', text: b[j++]! });
  return out;
}

/**
 * 智能体结构化定义编辑器：YAML + 本地版本历史（每次保存生成一个版本，可回滚）。
 * 改的是「定义」而不是客户端代码。
 */
export function AgentManifestDialog({
  agent,
  onClose,
  onSaved,
  onToast,
}: {
  agent: Agent;
  onClose: () => void;
  onSaved: () => void;
  onToast: (msg: string) => void;
}) {
  const [yaml, setYaml] = useState('');
  const [lastYaml, setLastYaml] = useState('');
  const [versions, setVersions] = useState<AgentVersionInfo[]>([]);
  const [releases, setReleases] = useState<AgentReleaseInfo[]>([]);
  const [configHash, setConfigHash] = useState('');
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<AgentVersionInfo | null>(null);
  const [diffMode, setDiffMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetchAgentManifest(agent.id);
      setYaml(r.yaml);
      setLastYaml(r.yaml);
      setVersions(r.versions);
      setReleases(r.releases ?? []);
      setConfigHash(r.configHash ?? '');
      setError('');
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }, [agent.id, agent.version]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => { setDiffMode(false); }, [preview?.id]);

  const previewDiff = useMemo(() => {
    if (!preview) return [];
    return lineDiff(preview.yaml ?? '', lastYaml);
  }, [preview, lastYaml]);

  async function save() {
    setBusy(true);
    setError('');
    try {
      const r = await saveAgentManifest(agent.id, yaml, note);
      setYaml(r.yaml);
      setLastYaml(r.yaml);
      setNote('');
      await load();
      onToast(`已保存并生成版本 ${r.version.version}`);
      onSaved();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function release(v: AgentVersionInfo) {
    setBusy(true);
    setError('');
    try {
      await releaseAgentVersion(agent.id, v.id, v.note || `发布 ${v.version}`);
      await load();
      setPreview(null);
      onToast(`已发布 v${v.version}`);
      onSaved();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function reject(v: AgentVersionInfo) {
    setBusy(true);
    setError('');
    try {
      await rejectAgentVersion(agent.id, v.id);
      await load();
      setPreview(null);
      onToast(`已拒绝候选版本 v${v.version}`);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  /** 根据和上一版的差异，自动生成一句变更备注 */
  function autoNote() {
    if (yaml.trim() === lastYaml.trim()) {
      setNote('内容未变化');
      return;
    }
    const parseSections = (text: string) => {
      const map = new Map<string, string[]>();
      let current = '(头部)';
      for (const line of text.split('\n')) {
        const m = line.match(/^([a-zA-Z][\w]*):/);
        if (m) current = m[1]!;
        const list = map.get(current) ?? [];
        list.push(line.trim());
        map.set(current, list);
      }
      return map;
    };
    const a = parseSections(lastYaml);
    const b = parseSections(yaml);
    const changed: string[] = [];
    for (const key of new Set([...a.keys(), ...b.keys()])) {
      if ((a.get(key) ?? []).join('\n') !== (b.get(key) ?? []).join('\n')) changed.push(key);
    }
    const oldLines = lastYaml.split('\n');
    const newLines = yaml.split('\n');
    const added = newLines.filter((l) => !oldLines.includes(l)).length;
    const removed = oldLines.filter((l) => !newLines.includes(l)).length;
    const ver = (yaml.match(/^\s*version:\s*(\S+)/m) ?? [])[1] ?? '';
    const prevVer = (lastYaml.match(/^\s*version:\s*(\S+)/m) ?? [])[1] ?? '';
    const parts: string[] = [];
    if (ver && prevVer && ver !== prevVer) parts.push(`版本 ${prevVer} → ${ver}`);
    if (changed.length) parts.push(`修改 ${changed.slice(0, 4).join('、')}${changed.length > 4 ? ' 等' : ''}`);
    parts.push(`+${added}/-${removed} 行`);
    setNote(parts.join('，'));
  }

  async function rollback(v: AgentVersionInfo) {
    setBusy(true);
    setError('');
    try {
      await rollbackAgentVersion(agent.id, v.id);
      await load();
      setPreview(null);
      onToast(`已回滚到 ${v.version}`);
      onSaved();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  function exportYaml() {
    const blob = new Blob([yaml], { type: 'text/yaml;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${agent.name.replace(/[\\/:*?"<>|]/g, '_')}.yaml`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function importYaml(file: File | null) {
    if (!file) return;
    try {
      setYaml(await file.text());
      onToast('已载入文件，检查后点「保存并生成版本」');
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet manifest-sheet">
        <div className="sheet-head">
          <h3>结构化定义 · {agent.name} <span className="eff-tag">当前 v{agent.version ?? '1.0.0'}</span></h3>
          <p>
            System Prompt / 基础信息 / 能力（含技能版本）/ 约束 / 输入输出规范 / 评价标准。
            保存生成完整配置快照版本（{configHash ? `当前指纹 ${configHash.slice(0, 10)}` : '自动计算配置指纹'}），可对比与回滚。
          </p>
        </div>

        <div className="sheet-body manifest-body">
          <div className="manifest-toolbar">
            <Button className="btn" onClick={() => fileRef.current?.click()}>导入 YAML</Button>
            <Button className="btn" onClick={exportYaml}>导出 YAML</Button>
            <input ref={fileRef} type="file" accept=".yaml,.yml,.json" hidden onChange={(e) => { void importYaml(e.target.files?.[0] ?? null); e.target.value = ''; }} />
            <span className="spacer" />
            <Button className="btn" onClick={autoNote} title="根据和上一版的差异生成备注">自动生成备注</Button>
            <Input className="input manifest-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="这次改了什么（版本备注）" />
            <Button type="primary" className="btn primary manifest-save" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存并生成版本'}</Button>
          </div>

          {error && <div className="office-error">{error}</div>}

          <Input.TextArea
            className="manifest-editor"
            value={yaml}
            onChange={(e) => setYaml(e.target.value)}
            spellCheck={false}
          />

          <div className="manifest-versions">
            <div className="manifest-versions-head">版本历史（完整配置快照 · 点一条看详情与 Diff）</div>
            {versions.length === 0 && <div className="sub">还没有版本记录，保存一次就会生成。</div>}
            {versions.map((v) => {
              const st = v.status ?? 'released';
              const isCandidate = st === 'candidate' || st === 'draft';
              const canRollback = st !== 'released' && st !== 'candidate' && st !== 'draft' && st !== 'rejected';
              return (
                <div
                  key={v.id}
                  className={`manifest-version clickable ${preview?.id === v.id ? 'on' : ''}`}
                  onClick={() => setPreview(v)}
                  title="点击查看该版本的完整定义 / Diff"
                >
                  <b>v{v.version}</b>
                  <span className={`manifest-status ${st}`}>{VERSION_STATUS_LABEL[st] ?? st}</span>
                  <span className="note">{v.note || '（无备注）'}</span>
                  <span className="time">{new Date(v.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
                  {isCandidate ? (
                    <>
                      <Button type="primary"
                        className="btn primary"
                        disabled={busy}
                        onClick={(e) => { e.stopPropagation(); void release(v); }}
                      >
                        发布
                      </Button>
                      <Button
                        className="btn"
                        disabled={busy}
                        onClick={(e) => { e.stopPropagation(); void reject(v); }}
                      >
                        拒绝
                      </Button>
                    </>
                  ) : canRollback ? (
                    <Button
                      className="btn"
                      disabled={busy}
                      onClick={(e) => { e.stopPropagation(); void rollback(v); }}
                    >
                      回滚
                    </Button>
                  ) : (
                    <span className="manifest-version-tag">{st === 'released' ? '当前' : st === 'rejected' ? '已拒绝' : ''}</span>
                  )}
                </div>
              );
            })}
          </div>

          <div className="manifest-releases">
            <div className="manifest-versions-head">发布 / 回滚记录</div>
            {releases.length === 0 && <div className="sub">暂无发布或回滚记录。</div>}
            {releases.slice(0, 12).map((r) => {
              const ver = versions.find((v) => v.id === r.versionId);
              return (
                <div key={r.id} className="manifest-release-row">
                  <span className={`manifest-release-action ${r.action}`}>{RELEASE_ACTION_LABEL[r.action] ?? r.action}</span>
                  <b>v{ver?.version ?? r.versionId.slice(0, 8)}</b>
                  <span className="note">{r.reason || '—'}</span>
                  <span className="time">
                    {r.actor ? `${r.actor} · ` : ''}{new Date(r.createdAt).toLocaleString('zh-CN', { hour12: false })}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <div className="sheet-foot manifest-foot">
          <span className="manifest-foot-hint">每次保存 / 编辑 / 回滚都会生成完整配置快照并记录发布审计；效能中心采纳 AI 优化后会自动写入系统提示词并发布新的补丁版本，可在此查看完整内容与历史版本。</span>
          <Button className="btn" onClick={onClose}>关闭</Button>
        </div>
      </div>

      {preview && (
        <aside className="manifest-drawer" onClick={(e) => e.stopPropagation()}>
          <div className="manifest-drawer-head">
            <div>
              <h3>
                版本 v{preview.version}
                <span className={`manifest-status ${preview.status ?? 'released'}`}>{VERSION_STATUS_LABEL[preview.status ?? 'released'] ?? preview.status}</span>
              </h3>
              <p>
                {preview.note || '（无备注）'} · {new Date(preview.createdAt).toLocaleString('zh-CN', { hour12: false })}
                {preview.author ? ` · ${preview.author}` : ''}
                {preview.source ? ` · 来源 ${preview.source}` : ''}
                {preview.configHash ? ` · 指纹 ${preview.configHash.slice(0, 10)}` : ''}
              </p>
            </div>
            <Button className="icon-btn" title="收起" onClick={() => setPreview(null)}>×</Button>
          </div>
          <div className="manifest-drawer-actions">
            <Button
              className="btn"
              onClick={() => {
                setYaml(preview.yaml ?? '');
                onToast('已载入编辑器，检查后点「保存并生成版本」');
              }}
            >
              载入编辑器
            </Button>
            <Button type="primary" className={`btn ${diffMode ? 'primary' : ''}`} onClick={() => setDiffMode((v) => !v)}>
              {diffMode ? '查看完整 YAML' : '与当前对比'}
            </Button>
            {(preview.status === 'candidate' || preview.status === 'draft') && (
              <>
                <Button type="primary" className="btn primary" disabled={busy} onClick={() => void release(preview)}>发布此候选</Button>
                <Button className="btn" disabled={busy} onClick={() => void reject(preview)}>拒绝</Button>
              </>
            )}
            {preview.status !== 'released' && preview.status !== 'candidate' && preview.status !== 'draft' && preview.status !== 'rejected' && (
              <Button type="primary" className="btn primary" disabled={busy} onClick={() => void rollback(preview)}>回滚到此版本</Button>
            )}
          </div>
          {diffMode ? (
            <div className="manifest-drawer-body manifest-diff">
              <div className="manifest-diff-hint">左侧红 `-` 为版本 v{preview.version}，右侧绿 `+` 为当前编辑器内容</div>
              {previewDiff.map((line, idx) => (
                <div key={idx} className={`mdiff-line ${line.type === '+' ? 'add' : line.type === '-' ? 'del' : 'eq'}`}>
                  <span className="mdiff-sign">{line.type === ' ' ? ' ' : line.type}</span>
                  <span className="mdiff-text">{line.text || ' '}</span>
                </div>
              ))}
            </div>
          ) : (
            <pre className="manifest-drawer-body">{preview.yaml ?? JSON.stringify(preview.manifest, null, 2)}</pre>
          )}
        </aside>
      )}
    </div>
  );
}
