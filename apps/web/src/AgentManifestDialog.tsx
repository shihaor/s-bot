import { useCallback, useEffect, useRef, useState } from 'react';
import type { Agent } from '@sbot/shared';
import { fetchAgentManifest, rollbackAgentVersion, saveAgentManifest, type AgentVersionInfo } from './api';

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
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<AgentVersionInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetchAgentManifest(agent.id);
      setYaml(r.yaml);
      setLastYaml(r.yaml);
      setVersions(r.versions);
      setError('');
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }, [agent.id]);

  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy(true);
    setError('');
    try {
      const r = await saveAgentManifest(agent.id, yaml, note);
      setYaml(r.yaml);
      setLastYaml(r.yaml);
      setNote('');
      setVersions(await fetchAgentManifest(agent.id).then((x) => x.versions));
      onToast(`已保存并生成版本 ${r.version.version}`);
      onSaved();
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
          <h3>结构化定义 · {agent.name}</h3>
          <p>基础信息 / 能力 / 执行约束 / 输入输出规范 / 评价标准。保存后生成一个本地版本，可随时回滚。</p>
        </div>

        <div className="sheet-body manifest-body">
          <div className="manifest-toolbar">
            <button className="btn" onClick={() => fileRef.current?.click()}>导入 YAML</button>
            <button className="btn" onClick={exportYaml}>导出 YAML</button>
            <input ref={fileRef} type="file" accept=".yaml,.yml,.json" hidden onChange={(e) => { void importYaml(e.target.files?.[0] ?? null); e.target.value = ''; }} />
            <span className="spacer" />
            <button className="btn" onClick={autoNote} title="根据和上一版的差异生成备注">自动生成备注</button>
            <input className="input manifest-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="这次改了什么（版本备注）" />
            <button className="btn primary manifest-save" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存并生成版本'}</button>
          </div>

          {error && <div className="office-error">{error}</div>}

          <textarea
            className="manifest-editor"
            value={yaml}
            onChange={(e) => setYaml(e.target.value)}
            spellCheck={false}
          />

          <div className="manifest-versions">
            <div className="manifest-versions-head">版本历史（本地，点一条看详情）</div>
            {versions.length === 0 && <div className="sub">还没有版本记录，保存一次就会生成。</div>}
            {versions.map((v) => (
              <div
                key={v.id}
                className={`manifest-version clickable ${preview?.id === v.id ? 'on' : ''}`}
                onClick={() => setPreview(preview?.id === v.id ? null : v)}
                title="点击查看该版本的完整定义"
              >
                <b>v{v.version}</b>
                <span className="note">{v.note || '（无备注）'}</span>
                <span className="time">{new Date(v.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
                <button
                  className="btn"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    void rollback(v);
                  }}
                >
                  回滚
                </button>
              </div>
            ))}
          </div>

          {preview && (
            <div className="manifest-preview">
              <div className="manifest-preview-head">
                <b>v{preview.version}</b>
                <span className="meta">
                  {preview.note || '（无备注）'} · {new Date(preview.createdAt).toLocaleString('zh-CN', { hour12: false })}
                  {preview.author ? ` · ${preview.author}` : ''}
                </span>
                <span className="spacer" />
                <button
                  className="btn"
                  onClick={() => {
                    setYaml(preview.yaml ?? '');
                    onToast('已载入编辑器，检查后点「保存并生成版本」');
                  }}
                >
                  载入编辑器
                </button>
                <button className="btn" disabled={busy} onClick={() => void rollback(preview)}>回滚到此版本</button>
                <button className="btn" onClick={() => setPreview(null)}>收起</button>
              </div>
              <pre className="manifest-preview-body">{preview.yaml ?? JSON.stringify(preview.manifest, null, 2)}</pre>
            </div>
          )}
        </div>

        <div className="sheet-foot manifest-foot">
          <span className="manifest-foot-hint">每次保存都会生成一个本地版本，改动可随时回滚。</span>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
