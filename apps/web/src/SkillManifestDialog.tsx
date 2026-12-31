import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Empty, Input, List, Modal, Typography } from 'antd';
import type { InputRef } from 'antd';
import {
  fetchSkillManifest, rollbackSkillVersion, saveSkillManifest, type SkillVersionInfo,
} from './api';
import AntdThemeProvider from './AntdThemeProvider';
import './skills-antd.css';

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
  const fileRef = useRef<InputRef | null>(null);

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
    <AntdThemeProvider>
      <Modal
        open
        onCancel={onClose}
        footer={null}
        width={880}
        centered
        destroyOnHidden
        title={<Typography.Title level={5} style={{ margin: 0, fontSize: 15 }}>技能定义 · {skill.name}</Typography.Title>}
        styles={{
          header: { marginBottom: 0, padding: '16px 22px 12px', borderBottom: '1px solid var(--border-soft)' },
          body: { padding: 0, display: 'flex', flexDirection: 'column' },
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', maxHeight: 'calc(100vh - 160px)' }}>
          <div className="sheet-body manifest-body" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 11.5 }}>
              适用场景 / 操作步骤 / 参考资料 / 必须遵守的规范 / 工具调用方式 / 输出模板 / 测试样例。保存后生成 SKILL.md 和本地版本。
            </Typography.Paragraph>

            <div className="manifest-toolbar">
              <Button className="btn" onClick={() => fileRef.current?.input?.click()}>导入 YAML</Button>
              <Button className="btn" onClick={exportYaml}>导出 YAML</Button>
              <Input
                ref={fileRef}
                type="file"
                accept=".yaml,.yml,.json"
                style={{ display: 'none' }}
                onChange={(e) => { void importYaml(e.target.files?.[0] ?? null); e.target.value = ''; }}
              />
              <span className="spacer" />
              <Button className="btn" onClick={autoNote} title="根据和上一版的差异生成备注">自动生成备注</Button>
              <Input className="input manifest-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="这次改了什么（版本备注）" />
              <Button type="primary" className="btn primary manifest-save" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存并生成版本'}</Button>
            </div>

            {error && <Alert type="error" showIcon title={error} />}
            {legacy && (
              <Alert
                type="warning"
                showIcon
                style={{ marginBottom: 0 }}
                title="这是旧格式技能（只有 SKILL.md）。保存后会按「适用场景 / 步骤 / 资料 / 规范 / 工具 / 输出模板 / 测试样例」重写 SKILL.md，原正文里不在这些小节里的说明会丢失。建议先点「导出 YAML」备份。"
              />
            )}

            <Input.TextArea
              className="manifest-editor"
              value={yaml}
              onChange={(e) => setYaml(e.target.value)}
              spellCheck={false}
            />

            <div className="manifest-versions">
              <Typography.Text className="manifest-versions-head" style={{ display: 'block' }}>版本历史（本地，点一条看详情）</Typography.Text>
              {versions.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有版本记录，保存一次就会生成。" />
              ) : (
                <List
                  className="manifest-version-list"
                  split={false}
                  dataSource={versions}
                  renderItem={(v) => (
                    <List.Item key={v.id}>
                      <div
                        className={`manifest-version clickable ${preview?.id === v.id ? 'on' : ''}`}
                        onClick={() => setPreview(v)}
                        title="点击查看该版本的完整定义"
                      >
                        <b>v{v.version}</b>
                        <Typography.Text className="note">{v.note || '（无备注）'}</Typography.Text>
                        <Typography.Text className="time">{new Date(v.createdAt).toLocaleString('zh-CN', { hour12: false })}</Typography.Text>
                        <Button className="btn" disabled={busy} onClick={(e) => { e.stopPropagation(); void rollback(v); }}>回滚</Button>
                      </div>
                    </List.Item>
                  )}
                />
              )}
            </div>
          </div>

          <div className="sheet-foot manifest-foot">
            <Typography.Text className="manifest-foot-hint">保存后会同时更新 SKILL.md，模型加载的就是这份定义。</Typography.Text>
            <Button className="btn" onClick={onClose}>关闭</Button>
          </div>
        </div>
      </Modal>

      <Drawer
        open={!!preview}
        onClose={() => setPreview(null)}
        size="min(540px, 94vw)"
        zIndex={1100}
        closable={false}
        destroyOnHidden
        title={preview ? <Typography.Text strong style={{ fontSize: 14 }}>版本 v{preview.version}</Typography.Text> : ''}
        extra={<Button className="icon-btn" title="收起" onClick={() => setPreview(null)}>×</Button>}
        styles={{ root: { top: 'var(--titlebar-h)' }, body: { padding: 0, display: 'flex', flexDirection: 'column' } }}
      >
        {preview && (
          <>
            <div className="manifest-drawer-head">
              <div>
                <Typography.Paragraph type="secondary" style={{ margin: 0, fontSize: 11.5 }}>
                  {preview.note || '（无备注）'} · {new Date(preview.createdAt).toLocaleString('zh-CN', { hour12: false })}
                  {preview.author ? ` · ${preview.author}` : ''}
                </Typography.Paragraph>
              </div>
            </div>
            <div className="manifest-drawer-actions">
              <Button className="btn" onClick={() => { setYaml(preview.yaml ?? ''); onToast('已载入编辑器，检查后点「保存并生成版本」'); }}>载入编辑器</Button>
              <Button type="primary" className="btn primary" disabled={busy} onClick={() => void rollback(preview)}>回滚到此版本</Button>
            </div>
            <pre className="manifest-drawer-body">{preview.yaml ?? JSON.stringify(preview.manifest, null, 2)}</pre>
          </>
        )}
      </Drawer>
    </AntdThemeProvider>
  );
}
