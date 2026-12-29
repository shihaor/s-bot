import { useRef, useState } from 'react';
import type { Agent, ModelInfo } from '@sbot/shared';
import type { AgentCoachDraft, KbDataset } from './api';
import AgentCoach from './AgentCoach';
import { AgentManifestDialog } from './AgentManifestDialog';
import { AgentMemoryDialog } from './AgentMemoryDialog';
import { AgentDiagnosisDialog } from './AgentDiagnosisDialog';
import { AgentUsageDrawer } from './AgentUsageDrawer';

const COLORS = ['#5B8CFF', '#3DDC97', '#F5A524', '#C77DFF', '#FF7A9C', '#37C3D6', '#A0E85C', '#FF9F5A'];

export interface AgentInput {
  name: string;
  role: string;
  color: string;
  description: string;
  skills: string[];
  systemPrompt: string;
  modelId: string | null;
  /** bound=强绑定上面的模型；auto=没有绑定时参与智能路由 */
  routeMode?: 'bound' | 'auto';
  visibility: 'team' | 'private';
  tools: { read?: boolean; web?: boolean; shell?: boolean };
  kbIds: string[];
  group?: string;
  tags?: string[];
  /** 共享到技术组件中心 */
  shared?: boolean;
  /** 共享到技术组件中心时是否同时共享私聊记忆 */
  shareMemory?: boolean;
}

interface FormState extends AgentInput {
  id?: string;
  skillsText: string;
  tagsText: string;
}

const EMPTY: FormState = {
  name: '',
  role: '',
  color: COLORS[0]!,
  description: '',
  skills: [],
  skillsText: '',
  tags: [],
  tagsText: '',
  systemPrompt: '',
  modelId: null,
  routeMode: 'bound',
  visibility: 'team',
  tools: { read: true, web: false, shell: false },
  kbIds: [],
  group: '',
  shared: false,
  shareMemory: true,
};

interface Props {
  agents: Agent[];
  models: ModelInfo[];
  kbs: KbDataset[];
  userId?: string;
  onOpen: (id: string) => void;
  onCreate: (input: AgentInput, opts?: { openChat?: boolean }) => Promise<boolean | void>;
  onImportPack: (base64: string) => Promise<{ ok: boolean; duplicate?: boolean; name?: string }>;
  onCreateBatch: (inputs: AgentInput[]) => Promise<void>;
  onUpdate: (id: string, input: AgentInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onDuplicate: (agent: Agent) => Promise<void>;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
  onToast?: (msg: string) => void;
}

export default function AgentsPage({ agents, models, kbs, userId, onOpen, onCreate, onImportPack, onCreateBatch, onUpdate, onDelete, onDuplicate, onConfirm, onToast }: Props) {
  const [form, setForm] = useState<FormState | null>(null);
  const [manifestFor, setManifestFor] = useState<Agent | null>(null);
  const [usageFor, setUsageFor] = useState<Agent | null>(null);
  const [memoryFor, setMemoryFor] = useState<Agent | null>(null);
  const [diagnosisFor, setDiagnosisFor] = useState<Agent | null>(null);
  const [busy, setBusy] = useState(false);
  const [coachOpen, setCoachOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [groupFilter, setGroupFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');

  const manifestAgent = manifestFor ? (agents.find((a) => a.id === manifestFor.id) ?? manifestFor) : null;
  const usageAgent = usageFor ? (agents.find((a) => a.id === usageFor.id) ?? usageFor) : null;
  const groups = Array.from(new Set(agents.map((a) => a.group ?? '').filter(Boolean)));
  const allTags = Array.from(new Set(agents.flatMap((a) => a.tags ?? [])));
  const visibleAgents = agents.filter((a) => {
    if (groupFilter && (a.group ?? '') !== groupFilter) return false;
    if (tagFilter && !(a.tags ?? []).includes(tagFilter)) return false;
    return true;
  });

  function useCoachDraft(draft: AgentCoachDraft) {
    const color = COLORS.includes(draft.color) ? draft.color : COLORS[0]!;
    setForm({
      ...EMPTY,
      name: draft.name,
      role: draft.role,
      color,
      description: draft.description,
      skills: draft.skills,
      skillsText: draft.skills.join('，'),
      systemPrompt: draft.systemPrompt,
      group: draft.group ?? '',
      tags: draft.tags ?? [],
      tagsText: (draft.tags ?? []).join('，'),
    });
    setCoachOpen(false);
  }

  /** 教练产出：单个走表单，多个直接批量创建 */
  function useCoachDrafts(drafts: AgentCoachDraft[]) {
    setCoachOpen(false);
    if (drafts.length <= 1) {
      if (drafts[0]) useCoachDraft(drafts[0]);
      return;
    }
    void onCreateBatch(drafts.map((d) => ({
      name: d.name,
      role: d.role,
      color: COLORS.includes(d.color) ? d.color : COLORS[0]!,
      description: d.description,
      skills: d.skills,
      systemPrompt: d.systemPrompt,
      modelId: null,
      routeMode: 'bound',
      visibility: 'team' as const,
      tools: { read: true, web: false, shell: false },
      kbIds: [],
      group: d.group ?? '',
      tags: d.tags ?? [],
    })));
  }

  function edit(a: Agent) {
    setForm({
      id: a.id,
      name: a.name,
      role: a.role,
      color: a.color,
      description: a.description,
      skills: a.skills,
      skillsText: a.skills.join('，'),
      systemPrompt: a.systemPrompt,
      modelId: a.modelId,
      routeMode: a.routeMode ?? 'bound',
      visibility: a.visibility,
      tools: a.tools ?? {},
      kbIds: a.kbIds ?? [],
      group: a.group ?? '',
      tags: a.tags ?? [],
      tagsText: (a.tags ?? []).join('，'),
      shared: a.shared === true,
      shareMemory: a.shareMemory !== false,
    });
  }

  async function submit() {
    if (!form || busy) return;
    if (!form.name.trim() || !form.role.trim()) return;
    setBusy(true);
    const payload: AgentInput = {
      name: form.name.trim(),
      role: form.role.trim(),
      color: form.color,
      description: form.description.trim(),
      skills: form.skillsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      systemPrompt: form.systemPrompt.trim(),
      modelId: form.modelId,
      routeMode: form.routeMode ?? 'bound',
      visibility: form.visibility,
      tools: form.tools,
      kbIds: form.kbIds,
      group: form.group?.trim() ?? '',
      tags: form.tagsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      shared: form.shared === true,
      shareMemory: form.shareMemory !== false,
    };
    try {
      if (form.id) await onUpdate(form.id, payload);
      else await onCreate(payload);
      setForm(null);
    } finally {
      setBusy(false);
    }
  }

  async function importAgentFile(file: File) {
    setImporting(true);
    setImportMsg('');
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const a = parsed?.agent ?? parsed;
      if (!a || typeof a !== 'object') throw new Error('不是有效的智能体文件');
      const name = String(a.name ?? '').trim();
      const role = String(a.role ?? '').trim();
      if (!name) throw new Error('缺少智能体名称');
      if (!role) throw new Error('缺少岗位');
      if (agents.some((x) => x.name.trim() === name && x.role.trim() === role)) {
        setImportMsg(`智能体「${name}」已存在于本地，已跳过重复导入`);
        return;
      }
      const tools = Array.isArray(a.tools) ? a.tools.map(String) : [];
      const modelId = typeof a.modelId === 'string' && models.some((m) => m.id === a.modelId) ? a.modelId : null;
      const color = typeof a.color === 'string' && COLORS.includes(a.color) ? a.color : COLORS[0]!;
      const ok = await onCreate({
        name,
        role,
        color,
        description: String(a.description ?? ''),
        skills: Array.isArray(a.skills) ? a.skills.map(String) : [],
        systemPrompt: String(a.systemPrompt ?? ''),
        modelId,
        visibility: a.visibility === 'private' ? 'private' : 'team',
        tools: {
          read: tools.includes('read'),
          web: tools.includes('web'),
          shell: tools.includes('shell'),
        },
        kbIds: Array.isArray(a.kbIds) ? a.kbIds.map((k: unknown) => String(k)).filter((k: string) => kbs.some((x) => x.id === k)) : [],
        group: String(a.group ?? ''),
        tags: Array.isArray(a.tags) ? a.tags.map(String) : [],
        shared: false,
      }, { openChat: false });
      if (ok === false) throw new Error('创建失败，请查看提示');
      setImportMsg(`已导入智能体「${name}」`);
    } catch (e) {
      setImportMsg('导入失败：' + String((e as Error).message ?? e));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
      window.setTimeout(() => setImportMsg(''), 5000);
    }
  }

  async function importAgentPackFile(file: File) {
    setImporting(true);
    setImportMsg('');
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      }
      const r = await onImportPack(btoa(bin));
      if (!r.ok) throw new Error('请查看上方提示');
      setImportMsg(r.duplicate
        ? `智能体「${r.name || ''}」已存在于本地，已跳过重复导入`
        : '已导入智能体包' + (file.name.includes('记忆') ? '（含记忆）' : ''));
    } catch (e) {
      setImportMsg('导入失败：' + String((e as Error).message ?? e));
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = '';
      window.setTimeout(() => setImportMsg(''), 5000);
    }
  }

  const modelName = (id: string | null) => models.find((m) => m.id === id)?.name ?? '跟随默认';

  return (
    <div className="page agents">
      <div className="page-head">
        <div>
          <h2>智能体库</h2>
          <p>每个智能体 = 人设 + 模型 + 擅长。点卡片直接开单聊。</p>
        </div>
        <div className="head-actions">
          <button className="btn" data-tour="agents-coach" onClick={() => setCoachOpen(true)}>✦ 对话生成</button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,.zip,application/json,application/zip"
            style={{display: 'none'}}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              if (/\.zip$/i.test(f.name)) void importAgentPackFile(f);
              else void importAgentFile(f);
            }}
          />
          <button className="btn" disabled={importing} onClick={() => fileRef.current?.click()}>
            {importing ? '导入中…' : '导入智能体'}
          </button>
          <button className="btn primary" data-tour="agents-new" onClick={() => setForm({ ...EMPTY })}>+ 新建智能体</button>
        </div>
      </div>

      {importMsg && <div className="skill-notice">{importMsg}</div>}

      {(groups.length > 0 || allTags.length > 0) && (
        <div className="agent-filters">
          {groups.length > 0 && (
            <div className="filter-group">
              <span className="filter-label">分组</span>
              <button className={`chip ${groupFilter === '' ? 'on' : ''}`} onClick={() => setGroupFilter('')}>全部</button>
              {groups.map((g) => (
                <button key={g} className={`chip ${groupFilter === g ? 'on' : ''}`} onClick={() => setGroupFilter(groupFilter === g ? '' : g)}>{g}</button>
              ))}
            </div>
          )}
          {allTags.length > 0 && (
            <div className="filter-group">
              <span className="filter-label">标签</span>
              <button className={`chip ${tagFilter === '' ? 'on' : ''}`} onClick={() => setTagFilter('')}>全部</button>
              {allTags.map((t) => (
                <button key={t} className={`chip ${tagFilter === t ? 'on' : ''}`} onClick={() => setTagFilter(tagFilter === t ? '' : t)}>{t}</button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="agent-grid">
        {visibleAgents.map((a) => (
          <div key={a.id} className="card" title="点击查看智能体使用情况" onClick={() => setUsageFor(a)}>
            <div className="card-actions" onClick={(e) => e.stopPropagation()}>
              <button className="mini" title="发起会话" onClick={() => onOpen(a.id)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 1 1 16.1-3.8z" /></svg>
              </button>
              <button className="mini" title="结构化定义 / 版本" onClick={() => setManifestFor(a)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3v5h5" /><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M9 13h6M9 17h4" /></svg>
              </button>
              <button className="mini" title="编辑" onClick={() => edit(a)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
              </button>
              <button className="mini" title="复制" onClick={() => void onDuplicate(a)}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></svg>
              </button>
              <button className="mini danger" title="删除" onClick={() => onConfirm({ title: '删除智能体', message: `删除「${a.name}」？`, danger: true, onConfirm: () => void onDelete(a.id) })}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13" /><path d="M9 7V4h6v3" /></svg>
              </button>
            </div>
            <div className="card-top">
              <div className="av" style={{ width: 30, height: 30, flexBasis: 30, fontSize: 11.5, background: `${a.color}22`, border: `2px solid ${a.color}`, color: a.color }}>{a.initial}</div>
              <div>
                <h3>{a.name}</h3>
                <div className="role">{a.role}</div>
              </div>
            </div>
            <p>{a.description || '还没有简介'}</p>
            <div className="kb-tags">
              {(a.tags ?? []).slice(0, 4).map((t) => <span key={t} className="tag-tag">{t}</span>)}
              {a.skills.slice(0, 3).map((s) => <span key={s} className="skill-tag">{s}</span>)}
              {a.kbIds.length > 0 && <span className="kb-tag">{a.kbIds.length} 个知识库</span>}
              {a.shared && a.shareMemory === false && <span className="kb-tag" title="共享到技术组件中心时不共享私聊记忆，其他人同步时无法拉取记忆">共享不包含记忆</span>}
              {String(a.systemPrompt ?? '').includes('sbot:efficiency-optimizations') && (
                <span className="kb-tag" title={`已采纳效能中心优化建议并写入系统提示词与结构化定义（当前版本 v${a.version ?? '1.0.0'}），可点「结构化定义 / 版本」查看完整内容与历史版本`}>效能优化已应用</span>
              )}
            </div>
            <div className="card-foot">
              <span className="tag">{modelName(a.modelId)}</span>
              <span className="tag">v{a.version ?? '1.0.0'}</span>
              {a.group && <span className="group-tag">{a.group}</span>}
              <span className="visibility">{a.ownerId && a.ownerId === userId ? '我创建的' : a.visibility === 'private' ? '仅自己' : '团队可见'}</span>
              <button
                className="agent-memory-btn diag-btn"
                title="效能诊断与 AI 优化（基于任务 / 评审 / 反馈 / Token 数据）"
                onClick={(e) => { e.stopPropagation(); setDiagnosisFor(a); }}
              >
                📊 诊断
              </button>
              <button
                className="agent-memory-btn"
                title="查看它记住的对话内容（私聊记忆 / 跨会话记忆）"
                onClick={(e) => { e.stopPropagation(); setMemoryFor(a); }}
              >
                🧠 记忆
              </button>
            </div>
          </div>
        ))}
      </div>

      {coachOpen && (
        <AgentCoach
          onClose={() => setCoachOpen(false)}
          onUse={useCoachDrafts}
        />
      )}

      {form && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setForm(null); }}>
          <div className="sheet">
            <div className="sheet-head"><h3>{form.id ? '编辑智能体' : '新建智能体'}</h3><p>人设、模型、权限都会用在群聊发言里。</p></div>
            <div className="sheet-body">
              <div className="two">
                <label className="field"><span>名字 *</span><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="比如 老周" /></label>
                <label className="field"><span>职位 *</span><input className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="比如 产品经理" /></label>
              </div>
              <label className="field"><span>头像颜色</span>
                <div className="swatches">
                  {COLORS.map((c) => (
                    <button key={c} type="button" className={`swatch ${form.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setForm({ ...form, color: c })} />
                  ))}
                </div>
              </label>
              <label className="field"><span>一句话简介</span><input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="它会怎么参与讨论" /></label>
              <div className="two">
                <label className="field"><span>分组</span><input className="input" value={form.group ?? ''} onChange={(e) => setForm({ ...form, group: e.target.value })} placeholder="比如 电商团队（留空=未分组）" /></label>
                <label className="field"><span>标签（逗号分隔）</span><input className="input" value={form.tagsText} onChange={(e) => setForm({ ...form, tagsText: e.target.value })} placeholder="前端，后端" /></label>
              </div>
              <label className="field"><span>擅长（逗号分隔）</span><input className="input" value={form.skillsText} onChange={(e) => setForm({ ...form, skillsText: e.target.value })} placeholder="需求拆解，优先级排序" /></label>
              <label className="field"><span>人设 / system prompt</span><textarea className="input" rows={4} value={form.systemPrompt} onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })} placeholder="你是老周，产品经理。只谈用户价值、场景和优先级。" /></label>
              <div className="two">
                <label className="field"><span>模型</span>
                  <select className="input" value={form.modelId ?? ''} onChange={(e) => setForm({ ...form, modelId: e.target.value || null })}>
                    <option value="">跟随默认</option>
                    {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                  <span className="sub" style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="checkbox"
                      checked={(form.routeMode ?? 'bound') === 'auto'}
                      disabled={!!form.modelId}
                      onChange={(e) => setForm({ ...form, routeMode: e.target.checked ? 'auto' : 'bound' })}
                    />
                    自动路由（没绑定模型时按任务挑）
                  </span>
                </label>
                <label className="field"><span>可见性</span>
                  <select className="input" value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as 'team' | 'private' })}>
                    <option value="team">团队可见</option>
                    <option value="private">仅自己</option>
                  </select>
                </label>
              </div>
              <div className="form-row">
                <div>
                  <div className="k">共享到技术组件中心</div>
                  <div className="d">打开后，这个智能体会出现在服务端的「S-BOT 终端」里，供同事查看和下载</div>
                </div>
                <div
                  className={`sw ${form.shared ? 'on' : ''}`}
                  onClick={() => setForm({ ...form, shared: !form.shared })}
                />
              </div>
              {form.shared && (
                <div className="form-row">
                  <div>
                    <div className="k">共享私聊记忆</div>
                    <div className="d">打开后，其他人从技术组件中心同步这个智能体时可以拉取你与它的私聊记忆；关闭后只共享智能体本体和提示词，别人无法拉取记忆</div>
                  </div>
                  <div
                    className={`sw ${form.shareMemory !== false ? 'on' : ''}`}
                    onClick={() => setForm({ ...form, shareMemory: form.shareMemory === false })}
                  />
                </div>
              )}
              <div className="field">
                <span>知识库（可多选，绑定的才会检索）</span>
                {kbs.length === 0 ? (
                  <div className="kb-empty" style={{ padding: '10px 0' }}>还没有启用的知识库，去设置里添加</div>
                ) : (
                  <div className="kb-pick">
                    {kbs.map((k) => {
                      const on = form.kbIds.includes(k.id);
                      return (
                        <button
                          key={k.id}
                          type="button"
                          className={`kb-pick-item ${on ? 'on' : ''}`}
                          onClick={() => setForm({
                            ...form,
                            kbIds: on ? form.kbIds.filter((x) => x !== k.id) : [...form.kbIds, k.id],
                          })}
                        >
                          <span className="kb-pick-name">{k.name}</span>
                          <span className="kb-pick-meta">{k.documentCount} 文档 · {k.chunkCount} chunks</span>
                          <span className="tick">{on ? '✓' : ''}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              <div className="field"><span>权限</span>
                <div className="form-row"><div><div className="k">读文件</div><div className="d">允许读取工作区文件</div></div><div className={`sw ${form.tools.read ? 'on' : ''}`} onClick={() => setForm({ ...form, tools: { ...form.tools, read: !form.tools.read } })} /></div>
                <div className="form-row"><div><div className="k">联网</div><div className="d">webfetch / websearch</div></div><div className={`sw ${form.tools.web ? 'on' : ''}`} onClick={() => setForm({ ...form, tools: { ...form.tools, web: !form.tools.web } })} /></div>
                <div className="form-row"><div><div className="k">执行命令</div><div className="d">允许跑 shell，慎开</div></div><div className={`sw ${form.tools.shell ? 'on' : ''}`} onClick={() => setForm({ ...form, tools: { ...form.tools, shell: !form.tools.shell } })} /></div>
              </div>
            </div>
            <div className="sheet-foot">
              {form.id && (
                <button
                  className="btn"
                  onClick={() => {
                    const target = agents.find((x) => x.id === form.id);
                    if (target) setManifestFor(target);
                  }}
                >
                  结构化定义 / 版本
                </button>
              )}
              <button className="btn" onClick={() => setForm(null)}>取消</button>
              <button className="btn primary" disabled={busy || !form.name.trim() || !form.role.trim()} onClick={() => void submit()}>{form.id ? '保存' : '创建'}</button>
            </div>
          </div>
        </div>
      )}

      {manifestAgent && (
        <AgentManifestDialog
          key={`${manifestAgent.id}:${manifestAgent.version ?? ''}`}
          agent={manifestAgent}
          onClose={() => setManifestFor(null)}
          onSaved={() => { /* 服务端广播 agents 更新，列表会自动刷新 */ }}
          onToast={onToast ?? (() => { /* ignore */ })}
        />
      )}

      {usageAgent && (
        <AgentUsageDrawer
          key={usageAgent.id}
          agent={usageAgent}
          onClose={() => setUsageFor(null)}
          onOpenChat={(id) => { setUsageFor(null); onOpen(id); }}
          onEdit={(a) => { setUsageFor(null); edit(a); }}
          onVersions={(a) => { setUsageFor(null); setManifestFor(a); }}
          onDiagnose={(a) => { setUsageFor(null); setDiagnosisFor(a); }}
        />
      )}

      {memoryFor && (
        <AgentMemoryDialog agent={memoryFor} onClose={() => setMemoryFor(null)} />
      )}

      {diagnosisFor && (
        <AgentDiagnosisDialog
          agent={diagnosisFor}
          onClose={() => setDiagnosisFor(null)}
          onToast={onToast ?? (() => { /* ignore */ })}
        />
      )}
    </div>
  );
}
