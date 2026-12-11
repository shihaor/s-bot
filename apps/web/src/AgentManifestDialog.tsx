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
  const [versions, setVersions] = useState<AgentVersionInfo[]>([]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetchAgentManifest(agent.id);
      setYaml(r.yaml);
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

  async function rollback(v: AgentVersionInfo) {
    setBusy(true);
    setError('');
    try {
      await rollbackAgentVersion(agent.id, v.id);
      await load();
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
    <div className="sheet-mask" onClick={onClose}>
      <div className="sheet manifest-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h3>结构化定义 · {agent.name}</h3>
          <p>基础信息 / 能力 / 执行约束 / 输入输出规范 / 评价标准。保存后生成一个本地版本，可随时回滚。</p>
        </div>

        <div className="manifest-actions">
          <button className="btn" onClick={() => fileRef.current?.click()}>导入 YAML</button>
          <button className="btn" onClick={exportYaml}>导出 YAML</button>
          <input ref={fileRef} type="file" accept=".yaml,.yml,.json" hidden onChange={(e) => { void importYaml(e.target.files?.[0] ?? null); e.target.value = ''; }} />
          <span className="spacer" />
          <input className="input manifest-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="这次改了什么（版本备注）" />
          <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存并生成版本'}</button>
        </div>

        {error && <div className="office-error">{error}</div>}

        <textarea
          className="manifest-editor"
          value={yaml}
          onChange={(e) => setYaml(e.target.value)}
          spellCheck={false}
        />

        <div className="manifest-versions">
          <div className="manifest-versions-head">版本历史（本地）</div>
          {versions.length === 0 && <div className="sub">还没有版本记录，保存一次就会生成。</div>}
          {versions.map((v) => (
            <div key={v.id} className="manifest-version">
              <b>v{v.version}</b>
              <span className="note">{v.note || '（无备注）'}</span>
              <span className="time">{new Date(v.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
              <button className="btn" disabled={busy} onClick={() => void rollback(v)}>回滚</button>
            </div>
          ))}
        </div>

        <div className="sheet-foot">
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>
    </div>
  );
}
