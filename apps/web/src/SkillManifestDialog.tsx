import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchSkillManifest, rollbackSkillVersion, saveSkillManifest, type SkillVersionInfo,
} from './api';

/**
 * 技能结构化定义编辑器：YAML（场景/步骤/资料/规范/工具/输出模板/测试样例）
 * + 本地版本历史（点开右侧抽屉看详情、可回滚）。
 */
export function SkillManifestDialog({
  skill,
  onClose,
  onSaved,
  onToast,
}: {
  skill: { id: string; name: string };
  onClose: () => void;
  onSaved: () => void;
  onToast: (msg: string) => void;
}) {
  const [yaml, setYaml] = useState('');
  const [lastYaml, setLastYaml] = useState('');
  const [versions, setVersions] = useState<SkillVersionInfo[]>([]);
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState<SkillVersionInfo | null>(null);
  const [legacy, setLegacy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetchSkillManifest(skill.id);
      setYaml(r.yaml);
      setLastYaml(r.yaml);
      setVersions(r.versions);
      setLegacy(r.legacy === true);
      setError('');
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }, [skill.id]);

  useEffect(() => { void load(); }, [load]);

  async function save() {
    setBusy(true);
    setError('');
    try {
      const r = await saveSkillManifest(skill.id, yaml, note);
      setYaml(r.yaml);
      setLastYaml(r.yaml);
      setNote('');
      setVersions(await fetchSkillManifest(skill.id).then((x) => x.versions));
      onToast(`已保存并生成版本 ${r.version.version}`);
      onSaved();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  async function rollback(v: SkillVersionInfo) {
    setBusy(true);
    setError('');
    try {
      await rollbackSkillVersion(skill.id, v.id);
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

  function autoNote() {
    if (yaml.trim() === lastYaml.trim()) { setNote('内容未变化'); return; }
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
    const added = yaml.split('\n').filter((l) => !lastYaml.split('\n').includes(l)).length;
    const removed = lastYaml.split('\n').filter((l) => !yaml.split('\n').includes(l)).length;
    const ver = (yaml.match(/^\s*version:\s*(\S+)/m) ?? [])[1] ?? '';
    const prevVer = (lastYaml.match(/^\s*version:\s*(\S+)/m) ?? [])[1] ?? '';
    const parts: string[] = [];
    if (ver && prevVer && ver !== prevVer) parts.push(`版本 ${prevVer} → ${ver}`);
    if (changed.length) parts.push(`修改 ${changed.slice(0, 4).join('、')}${changed.length > 4 ? ' 等' : ''}`);
    parts.push(`+${added}/-${removed} 行`);
    setNote(parts.join('，'));
  }

  function exportYaml() {
    const blob = new Blob([yaml], { type: 'text/yaml;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${skill.id}.yaml`;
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
          <h3>技能定义 · {skill.name}</h3>
          <p>适用场景 / 操作步骤 / 参考资料 / 必须遵守的规范 / 工具调用方式 / 输出模板 / 测试样例。保存后生成 SKILL.md 和本地版本。</p>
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
          {legacy && (
            <div className="gl-error" style={{ marginBottom: 0 }}>
              这是旧格式技能（只有 SKILL.md）。保存后会按「适用场景 / 步骤 / 资料 / 规范 / 工具 / 输出模板 / 测试样例」重写 SKILL.md，原正文里不在这些小节里的说明会丢失。建议先点「导出 YAML」备份。
            </div>
          )}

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
                onClick={() => setPreview(v)}
                title="点击查看该版本的完整定义"
              >
                <b>v{v.version}</b>
                <span className="note">{v.note || '（无备注）'}</span>
                <span className="time">{new Date(v.createdAt).toLocaleString('zh-CN', { hour12: false })}</span>
                <button className="btn" disabled={busy} onClick={(e) => { e.stopPropagation(); void rollback(v); }}>回滚</button>
              </div>
            ))}
          </div>
        </div>

        <div className="sheet-foot manifest-foot">
          <span className="manifest-foot-hint">保存后会同时更新 SKILL.md，模型加载的就是这份定义。</span>
          <button className="btn" onClick={onClose}>关闭</button>
        </div>
      </div>

      {preview && (
        <aside className="manifest-drawer" onClick={(e) => e.stopPropagation()}>
          <div className="manifest-drawer-head">
            <div>
              <h3>版本 v{preview.version}</h3>
              <p>
                {preview.note || '（无备注）'} · {new Date(preview.createdAt).toLocaleString('zh-CN', { hour12: false })}
                {preview.author ? ` · ${preview.author}` : ''}
              </p>
            </div>
            <button className="icon-btn" title="收起" onClick={() => setPreview(null)}>×</button>
          </div>
          <div className="manifest-drawer-actions">
            <button className="btn" onClick={() => { setYaml(preview.yaml ?? ''); onToast('已载入编辑器，检查后点「保存并生成版本」'); }}>载入编辑器</button>
            <button className="btn primary" disabled={busy} onClick={() => void rollback(preview)}>回滚到此版本</button>
          </div>
          <pre className="manifest-drawer-body">{preview.yaml ?? JSON.stringify(preview.manifest, null, 2)}</pre>
        </aside>
      )}
    </div>
  );
}
