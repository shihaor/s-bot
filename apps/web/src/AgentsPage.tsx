import { useLayoutEffect, useRef, useState } from 'react';
import type {
  Agent, AgentActivity, AgentModelParams, AgentReplyLength, AgentSpeakingStyle, AgentTone, ModelInfo,
} from '@sbot/shared';
import { Button, Card, Checkbox, Empty, Input, Modal, Select, Switch, Tag } from 'antd';
import type { AgentCoachDraft, KbDataset } from './api';
import AgentAvatar from './AgentAvatar';
import AntdThemeProvider from './AntdThemeProvider';
import AgentCoach from './AgentCoach';
import { AgentManifestDialog } from './AgentManifestDialog';
import { AgentMemoryDialog } from './AgentMemoryDialog';
import { AgentDiagnosisDialog } from './AgentDiagnosisDialog';
import { AgentUsageDrawer } from './AgentUsageDrawer';

const COLORS = ['#5B8CFF', '#3DDC97', '#F5A524', '#C77DFF', '#FF7A9C', '#37C3D6', '#A0E85C', '#FF9F5A'];
const HOT_FILTER_LIMIT = 5;
const WORD_CLOUD_COLORS = ['#7aa2ff', '#7fe3b8', '#ffd08a', '#d6a4ff', '#ff9eb5', '#7fdbe8', '#b8e986', '#ffb27a'];

export interface AgentInput {
  name: string;
  role: string;
  color: string;
  /** 自定义头像（data URL），为空时显示首字头像 */
  avatar?: string;
  description: string;
  greeting?: string;
  starterQuestions?: string[];
  speakingStyle?: AgentSpeakingStyle;
  replyLength?: AgentReplyLength;
  tone?: AgentTone;
  defaultActivity?: AgentActivity;
  defaultIntervalSecs?: number;
  subagents?: boolean;
  modelParams?: AgentModelParams;
  version?: string;
  owner?: string;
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
  starterQuestionsText: string;
}

const EMPTY: FormState = {
  name: '',
  role: '',
  color: COLORS[0]!,
  avatar: '',
  description: '',
  greeting: '',
  starterQuestions: [],
  starterQuestionsText: '',
  speakingStyle: 'balanced',
  replyLength: 'medium',
  tone: 'neutral',
  defaultActivity: 'realtime',
  defaultIntervalSecs: 30,
  subagents: true,
  modelParams: {},
  version: '1.0.0',
  owner: '',
  skills: [],
  skillsText: '',
  tags: [],
  tagsText: '',
  systemPrompt: '',
  modelId: null,
  routeMode: 'bound',
  visibility: 'team',
  tools: { read: true, web: false, shell: true },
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
  creatorName?: string;
  onOpen: (id: string) => void;
  onCreate: (input: AgentInput, opts?: { openChat?: boolean }) => Promise<boolean | void>;
  onImportPack: (base64: string) => Promise<{ ok: boolean; duplicate?: boolean; name?: string }>;
  onCreateBatch: (inputs: AgentInput[]) => Promise<void>;
  onUpdate: (id: string, input: AgentInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onDuplicate: (agent: Agent) => Promise<void>;
  onConfirm: (opts: { title: string; message: string; danger?: boolean; onConfirm: () => void }) => void;
  onToast?: (msg: string) => void;
  /** 发起分身对话：新建一个独立分身会话并跳转到消息列表 */
  onClone?: (agentId: string) => void | Promise<void>;
}

function parseTags(text: string): string[] {
  return Array.from(new Set(text.split(/[,，]/).map((s) => s.trim()).filter(Boolean)));
}

function parseStarterQuestions(text: string): string[] {
  return Array.from(new Set(text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))).slice(0, 6);
}

function parseOptionalNumber(raw: string): number | undefined {
  if (raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function AgentLibraryCard({
  agent: a,
  modelLabel,
  userId,
  onUsage,
  onOpen,
  onManifest,
  onEdit,
  onDuplicate,
  onDelete,
  onDiagnose,
  onMemory,
  onClone,
  onConfirm,
}: {
  agent: Agent;
  modelLabel: string;
  userId?: string;
  onUsage: (agent: Agent) => void;
  onOpen: (id: string) => void;
  onManifest: (agent: Agent) => void;
  onEdit: (agent: Agent) => void;
  onDuplicate: (agent: Agent) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
  onDiagnose: (agent: Agent) => void;
  onMemory: (agent: Agent) => void;
  onClone: (agentId: string) => void | Promise<void>;
  onConfirm: Props['onConfirm'];
}) {
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);

  const tags = Array.from(new Set(a.tags ?? []));
  const skills = Array.from(new Set(a.skills ?? [])).filter((s) => !tags.includes(s));
  const kbCount = a.kbIds.length;
  const showSharedMemoryHint = a.shared && a.shareMemory === false;
  const efficiencyApplied = String(a.systemPrompt ?? '').includes('sbot:efficiency-optimizations');
  const tagsKey = [a.id, tags.join('\u0001'), skills.join('\u0001'), kbCount, showSharedMemoryHint, efficiencyApplied].join('\u0002');

  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const measure = measureRef.current;
    if (!wrap || !measure) return;
    const check = () => {
      setOverflow(measure.getBoundingClientRect().height > 26);
    };
    check();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(check);
    ro.observe(wrap);
    return () => ro.disconnect();
  }, [tagsKey]);

  const renderTagSpans = () => (
    <>
      {tags.map((t) => <Tag key={`tag:${t}`} className="tag-tag" title={`标签：${t}`}>{t}</Tag>)}
      {skills.map((s) => <Tag key={`skill:${s}`} className="skill-tag" title={`擅长：${s}`}>{s}</Tag>)}
      {kbCount > 0 && <Tag className="kb-tag">{kbCount} 个知识库</Tag>}
      {showSharedMemoryHint && (
        <Tag className="kb-tag" title="共享到技术组件中心时不共享私聊记忆，其他人同步时无法拉取记忆">共享不包含记忆</Tag>
      )}
      {efficiencyApplied && (
        <Tag
          className="kb-tag"
          title={`已采纳效能中心优化建议并写入系统提示词与结构化定义（当前版本 v${a.version ?? '1.0.0'}），可点「结构化定义 / 版本」查看完整内容与历史版本`}
        >
          效能优化已应用
        </Tag>
      )}
    </>
  );

  return (
    <Card className="card agent-lib-card" onClick={() => onUsage(a)} hoverable size="small">
      <div className="card-top">
        <AgentAvatar agent={a} size={38} />
        <div>
          <h3 title={a.name}>{a.name}</h3>
          <div className="role" title={a.role}>{a.role}</div>
        </div>
      </div>
      <p title={a.description || ''}>{a.description || '还没有简介'}</p>
      <div className="agent-card-tags">
        <div ref={wrapRef} className="agent-tags-wrap">
          <div className={`kb-tags ${expanded ? 'expanded' : 'collapsed'}`}>
            {renderTagSpans()}
          </div>
          <div ref={measureRef} className="kb-tags kb-tags-measure" aria-hidden="true">
            {renderTagSpans()}
          </div>
        </div>
        {(overflow || expanded) && (
          <Button
            className="agent-tags-toggle"
            aria-expanded={expanded}
            onClick={(e) => { e.stopPropagation(); setExpanded((v) => !v); }}
          >
            {expanded ? '收起 ▴' : '展开全部 ▾'}
          </Button>
        )}
      </div>
      <div className="agent-card-meta">
        <span className="tag" title={`模型：${modelLabel}`}>{modelLabel}</span>
        <span className="tag">v{a.version ?? '1.0.0'}</span>
        {a.group && <span className="group-tag" title={`分组：${a.group}`}>{a.group}</span>}
        <span className="visibility">{a.ownerId && a.ownerId === userId ? '我创建的' : a.visibility === 'private' ? '仅自己' : '团队可见'}</span>
      </div>
      <div className="card-foot" onClick={(e) => e.stopPropagation()}>
        <div className="card-actions">
          <Button size="small" type="text" className="mini" title="发起会话" onClick={() => onOpen(a.id)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-8.5 8.5 8.5 8.5 0 0 1-3.8-.9L3 21l1.9-5.7a8.5 8.5 0 1 1 16.1-3.8z" /></svg>
          </Button>
          <Button size="small" type="text" className="mini" title="结构化定义 / 版本" onClick={() => onManifest(a)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3v5h5" /><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M9 13h6M9 17h4" /></svg>
          </Button>
          <Button size="small" type="text" className="mini" title="编辑" onClick={() => onEdit(a)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
          </Button>
          <Button size="small" type="text" className="mini" title="复制" onClick={() => void onDuplicate(a)}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></svg>
          </Button>
          <Button size="small" danger type="text" className="mini danger" title="删除" onClick={() => onConfirm({ title: '删除智能体', message: `删除「${a.name}」？`, danger: true, onConfirm: () => void onDelete(a.id) })}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M4 7h16M10 11v6M14 11v6" /><path d="M6 7l1 13h10l1-13" /><path d="M9 7V4h6v3" /></svg>
          </Button>
        </div>
        <div className="agent-card-foot-btns">
          <Button
            className="agent-memory-btn"
            title="发起分身对话：新建一个独立会话并跳转到消息列表，可多次点击创建多个分身"
            onClick={() => void onClone(a.id)}
          >
            🧬 分身
          </Button>
          <Button
            className="agent-memory-btn diag-btn"
            title="效能诊断与 AI 优化（基于任务 / 评审 / 反馈 / Token 数据）"
            onClick={() => onDiagnose(a)}
          >
            📊 诊断
          </Button>
          <Button
            className="agent-memory-btn"
            title="查看它记住的对话内容（私聊记忆 / 跨会话记忆）"
            onClick={() => onMemory(a)}
          >
            🧠 记忆
          </Button>
        </div>
      </div>
    </Card>
  );
}

export default function AgentsPage({ agents, models, kbs, userId, creatorName, onOpen, onCreate, onImportPack, onCreateBatch, onUpdate, onDelete, onDuplicate, onConfirm, onToast, onClone }: Props) {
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
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [groupFilter, setGroupFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [filterModal, setFilterModal] = useState<'group' | 'tag' | null>(null);
  const [query, setQuery] = useState('');

  const manifestAgent = manifestFor ? (agents.find((a) => a.id === manifestFor.id) ?? manifestFor) : null;
  const usageAgent = usageFor ? (agents.find((a) => a.id === usageFor.id) ?? usageFor) : null;
  const groupCounts = new Map<string, number>();
  for (const a of agents) {
    const g = a.group ?? '';
    if (g) groupCounts.set(g, (groupCounts.get(g) ?? 0) + 1);
  }
  const groups = [...groupCounts.keys()].sort((a, b) => (groupCounts.get(b) ?? 0) - (groupCounts.get(a) ?? 0) || a.localeCompare(b, 'zh-CN'));
  const tagCounts = new Map<string, number>();
  for (const a of agents) {
    for (const t of new Set(a.tags ?? [])) {
      if (t) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1);
    }
  }
  const allTags = [...tagCounts.keys()].sort((a, b) => (tagCounts.get(b) ?? 0) - (tagCounts.get(a) ?? 0) || a.localeCompare(b, 'zh-CN'));
  const hotGroups = groups.slice(0, HOT_FILTER_LIMIT);
  const hotTags = allTags.slice(0, HOT_FILTER_LIMIT);
  const shownGroups = groupFilter && !hotGroups.includes(groupFilter) ? [...hotGroups, groupFilter] : hotGroups;
  const shownTags = tagFilter && !hotTags.includes(tagFilter) ? [...hotTags, tagFilter] : hotTags;
  const modelName = (id: string | null) => models.find((m) => m.id === id)?.name ?? '跟随默认';
  const keywordParts = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const visibleAgents = agents.filter((a) => {
    if (groupFilter && (a.group ?? '') !== groupFilter) return false;
    if (tagFilter && !(a.tags ?? []).includes(tagFilter)) return false;
    if (keywordParts.length === 0) return true;
    const haystack = [
      a.name,
      a.role,
      a.description,
      a.group ?? '',
      ...(a.tags ?? []),
      ...(a.skills ?? []),
      modelName(a.modelId),
      a.owner ?? '',
      `v${a.version ?? '1.0.0'}`,
    ].join(' ').toLowerCase();
    return keywordParts.every((part) => haystack.includes(part));
  });
  const hasActiveFilter = Boolean(query.trim() || groupFilter || tagFilter);
  const resetFilters = () => { setQuery(''); setGroupFilter(''); setTagFilter(''); };

  function chooseFilter(kind: 'group' | 'tag', value: string) {
    if (kind === 'group') setGroupFilter((cur) => (cur === value ? '' : value));
    else setTagFilter((cur) => (cur === value ? '' : value));
    setFilterModal(null);
  }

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
      tools: { read: true, web: false, shell: true },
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
      avatar: a.avatar ?? '',
      description: a.description,
      greeting: a.greeting ?? '',
      starterQuestions: a.starterQuestions ?? [],
      starterQuestionsText: (a.starterQuestions ?? []).join('\n'),
      speakingStyle: a.speakingStyle ?? 'balanced',
      replyLength: a.replyLength ?? 'medium',
      tone: a.tone ?? 'neutral',
      defaultActivity: a.defaultActivity ?? 'realtime',
      defaultIntervalSecs: a.defaultIntervalSecs ?? 30,
      subagents: a.subagents !== false,
      modelParams: { ...(a.modelParams ?? {}) },
      version: a.version ?? '1.0.0',
      owner: a.owner || (a.ownerId && a.ownerId === userId ? (creatorName ?? '') : ''),
      skills: a.skills,
      skillsText: a.skills.join('，'),
      systemPrompt: a.systemPrompt,
      modelId: a.modelId,
      routeMode: a.routeMode ?? 'bound',
      visibility: a.visibility,
      tools: { read: a.tools?.read !== false, web: a.tools?.web === true, shell: a.tools?.shell !== false },
      kbIds: a.kbIds ?? [],
      group: a.group ?? '',
      tags: a.tags ?? [],
      tagsText: (a.tags ?? []).join('，'),
      shared: a.shared === true,
      shareMemory: a.shareMemory !== false,
    });
  }

  /** 选头像图片：居中裁剪成正方形并缩放到 160px，压成 JPEG/PNG data URL，避免图片过大 */
  function pickAvatar(file: File) {
    if (!file.type.startsWith('image/')) {
      onToast?.('请选择图片文件（png / jpg / webp 等）');
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      onToast?.('图片不要超过 12MB');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => onToast?.('读取图片失败');
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => onToast?.('无法解析这张图片');
      img.onload = () => {
        try {
          const size = 160;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) { onToast?.('浏览器不支持图片裁剪'); return; }
          const side = Math.min(img.width, img.height);
          const sx = (img.width - side) / 2;
          const sy = (img.height - side) / 2;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          const dataUrl = file.type === 'image/png' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86);
          const finalUrl = dataUrl.length > 300_000 ? canvas.toDataURL('image/jpeg', 0.7) : dataUrl;
          setForm((f) => (f ? { ...f, avatar: finalUrl } : f));
        } catch {
          onToast?.('处理图片失败，换一张试试');
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  }

  async function submit() {
    if (!form || busy) return;
    if (!form.name.trim() || !form.role.trim()) return;
    setBusy(true);
    const tags = parseTags(form.tagsText);
    const payload: AgentInput = {
      name: form.name.trim(),
      role: form.role.trim(),
      color: form.color,
      avatar: form.avatar || '',
      description: form.description.trim(),
      greeting: (form.greeting ?? '').trim(),
      starterQuestions: parseStarterQuestions(form.starterQuestionsText),
      speakingStyle: form.speakingStyle ?? 'balanced',
      replyLength: form.replyLength ?? 'medium',
      tone: form.tone ?? 'neutral',
      defaultActivity: form.defaultActivity ?? 'realtime',
      defaultIntervalSecs: form.defaultIntervalSecs ?? 30,
      subagents: form.subagents !== false,
      modelParams: form.modelParams ?? {},
      version: (form.version ?? '1.0.0').trim() || '1.0.0',
      skills: form.skillsText.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      systemPrompt: form.systemPrompt.trim(),
      modelId: form.modelId,
      routeMode: form.routeMode ?? 'bound',
      visibility: form.visibility,
      tools: form.tools,
      kbIds: form.kbIds,
      group: form.group?.trim() ?? '',
      tags,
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
      const toolsArr = Array.isArray(a.tools) ? a.tools.map(String) : [];
      const toolsObj = a.tools && typeof a.tools === 'object' && !Array.isArray(a.tools) ? a.tools as Record<string, unknown> : null;
      const toolRead = toolsObj ? toolsObj.read !== false : toolsArr.length ? toolsArr.includes('read') : true;
      const toolWeb = toolsObj ? toolsObj.web === true : toolsArr.includes('web');
      const toolShell = toolsObj ? toolsObj.shell !== false : toolsArr.length ? toolsArr.includes('shell') : true;
      const modelId = typeof a.modelId === 'string' && models.some((m) => m.id === a.modelId) ? a.modelId : null;
      const color = typeof a.color === 'string' && COLORS.includes(a.color) ? a.color : COLORS[0]!;
      const ok = await onCreate({
        name,
        role,
        color,
        avatar: typeof a.avatar === 'string' ? a.avatar : '',
        description: String(a.description ?? ''),
        skills: Array.isArray(a.skills) ? a.skills.map(String) : [],
        systemPrompt: String(a.systemPrompt ?? ''),
        modelId,
        visibility: a.visibility === 'private' ? 'private' : 'team',
        tools: {
          read: toolRead,
          web: toolWeb,
          shell: toolShell,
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

  const formTags = form ? parseTags(form.tagsText) : [];
  const visibilityScope = form ? (form.shared ? 'center' : form.visibility === 'private' ? 'private' : 'team') : 'team';

  return (
    <AntdThemeProvider>
    <div className="page agents">
      <div className="page-head">
        <div>
          <h2>智能体库</h2>
          <p>每个智能体 = 人设 + 模型 + 擅长。点卡片查看使用情况。</p>
        </div>
        <div className="head-actions">
          <Button className="btn" data-tour="agents-coach" onClick={() => setCoachOpen(true)}>✦ 对话生成</Button>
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
          <Button className="btn" disabled={importing} onClick={() => fileRef.current?.click()}>
            {importing ? '导入中…' : '导入智能体'}
          </Button>
          <Button type="primary" className="btn primary" data-tour="agents-new" onClick={() => setForm({ ...EMPTY, owner: creatorName ?? '' })}>+ 新建智能体</Button>
        </div>
      </div>

      {importMsg && <div className="skill-notice">{importMsg}</div>}

      <div className="agent-toolbar">
        <div className="agent-search">
          <span className="agent-search-ico" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          </span>
          <Input
            className="input"
            placeholder="搜索智能体（名称 / 职位 / 标签 / 擅长 / 简介 / 分组）"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索智能体"
          />
          {query && (
            <Button className="agent-search-clear" title="清空搜索" onClick={() => setQuery('')}>×</Button>
          )}
        </div>
        <span className="agent-count">
          共 {agents.length} 个{hasActiveFilter ? ` · 匹配 ${visibleAgents.length} 个` : ''}
        </span>
        {hasActiveFilter && (
          <Button className="btn agent-filter-reset" onClick={resetFilters}>清空筛选</Button>
        )}
      </div>

      {(groups.length > 0 || allTags.length > 0) && (
        <div className="agent-filters">
          {groups.length > 0 && (
            <div className="filter-group">
              <span className="filter-label">分组</span>
              <Button size="small" className={`chip ${groupFilter === '' ? 'on' : ''}`} onClick={() => setGroupFilter('')}>全部</Button>
              {shownGroups.map((g) => (
                <Button size="small"
                  key={g}
                  className={`chip ${groupFilter === g ? 'on' : ''}`}
                  title={`${g} · ${groupCounts.get(g) ?? 0} 个智能体`}
                  onClick={() => setGroupFilter(groupFilter === g ? '' : g)}
                >
                  {g}
                </Button>
              ))}
              {groups.length > HOT_FILTER_LIMIT && (
                <Button size="small" className="chip agent-more-chip" title="查看全部分组和词图" onClick={() => setFilterModal('group')}>
                  更多 ({groups.length})
                </Button>
              )}
            </div>
          )}
          {allTags.length > 0 && (
            <div className="filter-group">
              <span className="filter-label">标签</span>
              <Button size="small" className={`chip ${tagFilter === '' ? 'on' : ''}`} onClick={() => setTagFilter('')}>全部</Button>
              {shownTags.map((t) => (
                <Button size="small"
                  key={t}
                  className={`chip ${tagFilter === t ? 'on' : ''}`}
                  title={`${t} · ${tagCounts.get(t) ?? 0} 个智能体`}
                  onClick={() => setTagFilter(tagFilter === t ? '' : t)}
                >
                  {t}
                </Button>
              ))}
              {allTags.length > HOT_FILTER_LIMIT && (
                <Button size="small" className="chip agent-more-chip" title="查看全部标签和词图" onClick={() => setFilterModal('tag')}>
                  更多 ({allTags.length})
                </Button>
              )}
            </div>
          )}
        </div>
      )}

      {visibleAgents.length === 0 ? (
        <div className="agent-empty">
          <h3>{agents.length === 0 ? '还没有智能体' : '没有匹配的智能体'}</h3>
          <p>{agents.length === 0 ? '点击右上角「新建智能体」或「对话生成」创建第一个智能体。' : '换个关键词，或清空搜索与筛选条件再试试。'}</p>
          {hasActiveFilter && (
            <Button className="btn" onClick={resetFilters}>清空搜索与筛选</Button>
          )}
        </div>
      ) : (
        <div className="agent-grid agent-lib-grid">
          {visibleAgents.map((a) => (
            <AgentLibraryCard
              key={a.id}
              agent={a}
              modelLabel={modelName(a.modelId)}
              userId={userId}
              onUsage={setUsageFor}
              onOpen={onOpen}
              onManifest={setManifestFor}
              onEdit={edit}
              onDuplicate={onDuplicate}
              onDelete={onDelete}
              onDiagnose={setDiagnosisFor}
              onMemory={setMemoryFor}
              onClone={onClone ?? (() => {})}
              onConfirm={onConfirm}
            />
          ))}
        </div>
      )}

      {coachOpen && (
        <AgentCoach
          onClose={() => setCoachOpen(false)}
          onUse={useCoachDrafts}
        />
      )}

      {form && (
        <Modal
          open
          width={720}
          footer={null}
          className="agents-edit-modal"
          maskClosable={!busy}
          onCancel={() => { if (!busy) setForm(null); }}
          title={form.id ? '编辑智能体' : '新建智能体'}
        >
          <p className="agents-modal-desc">人设、模型、权限都会用在群聊发言里。</p>
          <div className="agents-edit-form">
              <div className="two">
                <label className="field"><span>名字 *</span><Input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="比如 老周" /></label>
                <label className="field"><span>职位 *</span><Input className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} placeholder="比如 产品经理" /></label>
              </div>
              <div className="field">
                <span>头像</span>
                <div className="profile-avatar-edit agent-avatar-edit">
                  <div
                    className={`profile-avatar profile-avatar-preview${form.avatar ? ' has-img' : ''}`}
                    style={{ background: `${form.color}22`, borderColor: form.color, color: form.color }}
                  >
                    {form.avatar
                      ? <img className="profile-avatar-img" src={form.avatar} alt="" draggable={false} />
                      : (form.name.trim().slice(0, 1) || 'AI')}
                  </div>
                  <div className="profile-avatar-tools">
                    <div className="profile-avatar-title">智能体头像</div>
                    <div className="profile-avatar-desc">上传图片会居中裁剪成正方形；不上传则使用下方颜色 + 名字首字。</div>
                    <div className="profile-avatar-btns">
                      <Button className="btn" onClick={() => avatarInputRef.current?.click()}>上传头像</Button>
                      {form.avatar && (
                        <Button className="btn" onClick={() => setForm({ ...form, avatar: '' })}>恢复首字头像</Button>
                      )}
                    </div>
                  </div>
                  <input
                    ref={avatarInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,image/*"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) pickAvatar(f);
                      e.target.value = '';
                    }}
                  />
                </div>
                <div className="swatches">
                  {COLORS.map((c) => (
                    <Button size="small" key={c} title={`头像底色 ${c}`} className={`swatch ${form.color === c ? 'on' : ''}`} style={{ background: c }} onClick={() => setForm({ ...form, color: c })} />
                  ))}
                </div>
              </div>
              <label className="field"><span>一句话简介</span><Input className="input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="它会怎么参与讨论" /></label>
              <div className="two">
                <label className="field"><span>开场白（私聊首次进入显示，留空自动生成）</span><Input.TextArea className="input" rows={2} value={form.greeting ?? ''} onChange={(e) => setForm({ ...form, greeting: e.target.value })} placeholder="比如：Hi，我是老周，专注需求拆解和优先级判断。有问题直接问我。" /></label>
                <label className="field"><span>推荐问题（每行一条，最多 6 条，留空自动生成）</span><Input.TextArea className="input" rows={2} value={form.starterQuestionsText} onChange={(e) => setForm({ ...form, starterQuestionsText: e.target.value, starterQuestions: parseStarterQuestions(e.target.value) })} placeholder={'帮我梳理这周的需求优先级\n这个方案最大的风险是什么'} /></label>
              </div>
              <div className="two">
                <label className="field"><span>分组</span><Input className="input" value={form.group ?? ''} onChange={(e) => setForm({ ...form, group: e.target.value })} placeholder="比如 电商团队（留空=未分组）" /></label>
                <div className="field"><span>标签（可搜索多选，可新增）</span>
                  <Select
                    mode="tags"
                    showSearch
                    allowClear
                    optionFilterProp="label"
                    className="agents-multi-select"
                    style={{ width: '100%' }}
                    value={formTags}
                    options={allTags.map((t) => ({ value: t, label: t }))}
                    tokenSeparators={[',', '，']}
                    placeholder="选择或输入标签，回车新增"
                    onChange={(next) => setForm({ ...form, tags: next, tagsText: (next ?? []).join('，') })}
                  />
                </div>
              </div>
              <label className="field"><span>擅长（逗号分隔）</span><Input className="input" value={form.skillsText} onChange={(e) => setForm({ ...form, skillsText: e.target.value })} placeholder="需求拆解，优先级排序" /></label>
              <label className="field"><span>人设 / system prompt</span><Input.TextArea className="input" rows={4} value={form.systemPrompt} onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })} placeholder="你是老周，产品经理。只谈用户价值、场景和优先级。" /></label>
              <div className="three">
                <label className="field"><span>发言风格</span>
                  <Select
                    className="input"
                    style={{ width: '100%' }}
                    value={form.speakingStyle ?? 'balanced'}
                    options={[
                      { value: 'balanced', label: '均衡自然' },
                      { value: 'direct', label: '结论先行' },
                      { value: 'analytical', label: '分析论证' },
                      { value: 'creative', label: '发散创意' },
                      { value: 'structured', label: '分点条理' },
                    ]}
                    onChange={(value) => setForm({ ...form, speakingStyle: value as AgentSpeakingStyle })}
                  />
                </label>
                <label className="field"><span>回复长度</span>
                  <Select
                    className="input"
                    style={{ width: '100%' }}
                    value={form.replyLength ?? 'medium'}
                    options={[
                      { value: 'short', label: '简短（约 80 字内）' },
                      { value: 'medium', label: '适中' },
                      { value: 'long', label: '详细完整' },
                    ]}
                    onChange={(value) => setForm({ ...form, replyLength: value as AgentReplyLength })}
                  />
                </label>
                <label className="field"><span>默认语气</span>
                  <Select
                    className="input"
                    style={{ width: '100%' }}
                    value={form.tone ?? 'neutral'}
                    options={[
                      { value: 'neutral', label: '中性客观' },
                      { value: 'friendly', label: '亲切自然' },
                      { value: 'professional', label: '专业严谨' },
                      { value: 'casual', label: '口语轻松' },
                      { value: 'strict', label: '直接犀利' },
                    ]}
                    onChange={(value) => setForm({ ...form, tone: value as AgentTone })}
                  />
                </label>
              </div>
              <div className="two">
                <label className="field"><span>模型</span>
                  <Select
                    className="input"
                    style={{ width: '100%' }}
                    value={form.modelId ?? ''}
                    options={[
                      { value: '', label: '跟随默认' },
                      ...models.map((m) => ({ value: m.id, label: m.name })),
                    ]}
                    onChange={(value) => setForm({ ...form, modelId: value ? String(value) : null })}
                  />
                  <span className="sub" style={{ marginTop: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Checkbox
                      checked={(form.routeMode ?? 'bound') === 'auto'}
                      disabled={!!form.modelId}
                      onChange={(e) => setForm({ ...form, routeMode: e.target.checked ? 'auto' : 'bound' })}
                    />
                    自动路由（没绑定模型时按任务挑）
                  </span>
                </label>
                <label className="field"><span>可见范围</span>
                  <Select
                    className="input"
                    style={{ width: '100%' }}
                    value={visibilityScope}
                    options={[
                      { value: 'private', label: '仅自己（不共享）' },
                      { value: 'team', label: '团队可见（本机 / 局域网）' },
                      { value: 'center', label: '共享到技术组件中心' },
                    ]}
                    onChange={(value) => {
                      const scope = value as 'private' | 'team' | 'center';
                      setForm({ ...form, visibility: scope === 'private' ? 'private' : 'team', shared: scope === 'center' });
                    }}
                  />
                  <span className="sub" style={{ marginTop: 6 }}>可见性与共享已合并：只有选择「共享到技术组件中心」才会出现在服务端供同事查看和下载。</span>
                </label>
              </div>
              <div className="three">
                <label className="field"><span>模型温度（0~2，留空默认）</span>
                  <Input
                    className="input"
                    type="number"
                    min={0}
                    max={2}
                    step={0.1}
                    value={form.modelParams?.temperature ?? ''}
                    onChange={(e) => setForm({ ...form, modelParams: { ...form.modelParams, temperature: parseOptionalNumber(e.target.value) } })}
                    placeholder="如 0.7"
                  />
                </label>
                <label className="field"><span>Top P（0~1，留空默认）</span>
                  <Input
                    className="input"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={form.modelParams?.topP ?? ''}
                    onChange={(e) => setForm({ ...form, modelParams: { ...form.modelParams, topP: parseOptionalNumber(e.target.value) } })}
                    placeholder="如 0.9"
                  />
                </label>
                <label className="field"><span>最大输出 Token（留空默认）</span>
                  <Input
                    className="input"
                    type="number"
                    min={1}
                    max={200000}
                    step={1}
                    value={form.modelParams?.maxTokens ?? ''}
                    onChange={(e) => setForm({ ...form, modelParams: { ...form.modelParams, maxTokens: parseOptionalNumber(e.target.value) } })}
                    placeholder="如 4096"
                  />
                </label>
              </div>
              <div className="two">
                <label className="field"><span>默认群聊活跃度（加入新群时生效）</span>
                  <Select
                    className="input"
                    style={{ width: '100%' }}
                    value={form.defaultActivity ?? 'realtime'}
                    options={[
                      { value: 'realtime', label: '实时参与：每条消息都回复' },
                      { value: 'mention', label: '仅 @ 时回复' },
                      { value: 'interval', label: '按间隔合并回复' },
                    ]}
                    onChange={(value) => setForm({ ...form, defaultActivity: value as AgentActivity })}
                  />
                </label>
                <label className="field"><span>合并间隔（秒，仅间隔模式生效）</span>
                  <Input
                    className="input"
                    type="number"
                    min={5}
                    max={3600}
                    step={1}
                    disabled={(form.defaultActivity ?? 'realtime') !== 'interval'}
                    value={form.defaultIntervalSecs ?? 30}
                    onChange={(e) => setForm({ ...form, defaultIntervalSecs: Math.max(5, Math.min(3600, Math.round(Number(e.target.value) || 30))) })}
                  />
                </label>
              </div>
              {form.shared && (
                <div className="form-row">
                  <div>
                    <div className="k">共享私聊记忆</div>
                    <div className="d">打开后，其他人从技术组件中心同步这个智能体时可以拉取你与它的私聊记忆；关闭后只共享智能体本体和提示词，别人无法拉取记忆</div>
                  </div>
                  <Switch size="small" checked={form.shareMemory !== false} onChange={(checked) => setForm({ ...form, shareMemory: checked })} />
                </div>
              )}
              <div className="field">
                <span>知识库（可搜索多选，绑定的才会检索）</span>
                <Select
                  mode="multiple"
                  showSearch
                  allowClear
                  optionFilterProp="label"
                  className="agents-multi-select"
                  style={{ width: '100%' }}
                  value={form.kbIds}
                  options={kbs.map((k) => ({ value: k.id, label: `${k.name}（${k.documentCount} 文档 · ${k.chunkCount} chunks）` }))}
                  placeholder={kbs.length === 0 ? '还没有启用的知识库，去设置里添加' : '选择要绑定的知识库'}
                  disabled={kbs.length === 0}
                  onChange={(next) => setForm({ ...form, kbIds: next ?? [] })}
                />
              </div>
              <div className="two">
                <label className="field"><span>版本号（形如 1.0.0）</span><Input className="input" value={form.version ?? '1.0.0'} onChange={(e) => setForm({ ...form, version: e.target.value })} placeholder="1.0.0" /></label>
                <label className="field"><span>负责人（创建者，不可修改）</span><Input className="input" value={form.owner ?? ''} disabled placeholder="创建者" /></label>
              </div>
              <div className="field"><span>权限（保存后对后续回复生效）</span>
                <div className="form-row"><div><div className="k">文件读写</div><div className="d">允许读取、搜索和修改工作区文件；关闭后执行引擎会拒绝对应的文件类工具调用</div></div><Switch size="small" checked={!!form.tools.read} onChange={(checked) => setForm({ ...form, tools: { ...form.tools, read: checked } })} /></div>
                <div className="form-row"><div><div className="k">联网</div><div className="d">关闭后拒绝 webfetch / websearch 联网工具</div></div><Switch size="small" checked={!!form.tools.web} onChange={(checked) => setForm({ ...form, tools: { ...form.tools, web: checked } })} /></div>
                <div className="form-row"><div><div className="k">执行命令</div><div className="d">关闭后拒绝 shell 命令执行工具，慎开</div></div><Switch size="small" checked={!!form.tools.shell} onChange={(checked) => setForm({ ...form, tools: { ...form.tools, shell: checked } })} /></div>
                <div className="form-row"><div><div className="k">子代理</div><div className="d">允许使用 subagent 拆分子任务并行执行；关闭后移除子代理工具</div></div><Switch size="small" checked={form.subagents !== false} onChange={(checked) => setForm({ ...form, subagents: checked })} /></div>
              </div>
            </div>
            <div className="sheet-foot">
              {form.id && (
                <Button
                  className="btn"
                  onClick={() => {
                    const target = agents.find((x) => x.id === form.id);
                    if (target) setManifestFor(target);
                  }}
                >
                  结构化定义 / 版本
                </Button>
              )}
              <Button className="btn" onClick={() => setForm(null)}>取消</Button>
              <Button type="primary" className="btn primary" disabled={busy || !form.name.trim() || !form.role.trim()} onClick={() => void submit()}>{form.id ? '保存' : '创建'}</Button>
            </div>
        </Modal>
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

      {filterModal && (() => {
        const kind = filterModal;
        const items = kind === 'group' ? groups : allTags;
        const counts = kind === 'group' ? groupCounts : tagCounts;
        const active = kind === 'group' ? groupFilter : tagFilter;
        const maxCount = Math.max(1, ...items.map((x) => counts.get(x) ?? 0));
        const minCount = Math.min(...items.map((x) => counts.get(x) ?? 0));
        const clearActive = () => {
          if (kind === 'group') setGroupFilter('');
          else setTagFilter('');
          setFilterModal(null);
        };
        return (
          <Modal
            open
            width={760}
            className="agents-filter-modal"
            onCancel={() => setFilterModal(null)}
            title={`${kind === 'group' ? '全部分组' : '全部标签'}（${items.length}）`}
            footer={[
              <Button key="clear" onClick={clearActive}>清除{kind === 'group' ? '分组' : '标签'}筛选</Button>,
              <Button key="close" type="primary" onClick={() => setFilterModal(null)}>关闭</Button>,
            ]}
          >
              <p className="agents-modal-desc">按智能体使用热度排序；词图字号越大表示使用该{kind === 'group' ? '分组' : '标签'}的智能体越多，点击词或标签即可筛选。</p>
                <div className="agent-wordcloud" aria-label={kind === 'group' ? '分组词图' : '标签词图'}>
                  {items.map((name, i) => {
                    const count = counts.get(name) ?? 0;
                    const ratio = maxCount === minCount ? 0.45 : (count - minCount) / (maxCount - minCount);
                    const fontSize = Math.round(12 + ratio * 18);
                    return (
                      <Button size="small"
                        key={`wc:${name}`}
                        className={`agent-wordcloud-item ${active === name ? 'on' : ''}`}
                        style={{ fontSize, color: WORD_CLOUD_COLORS[i % WORD_CLOUD_COLORS.length] }}
                        title={`${name}：${count} 个智能体`}
                        onClick={() => chooseFilter(kind, name)}
                      >
                        {name}<small>{count}</small>
                      </Button>
                    );
                  })}
                </div>
                <div className="agent-filter-all">
                  <Button size="small" className={`chip ${active === '' ? 'on' : ''}`} onClick={clearActive}>全部</Button>
                  {items.map((name) => {
                    const count = counts.get(name) ?? 0;
                    return (
                      <Button size="small"
                        key={`chip:${name}`}
                        className={`chip ${active === name ? 'on' : ''}`}
                        title={`${count} 个智能体`}
                        onClick={() => chooseFilter(kind, name)}
                      >
                        {name}<span className="chip-count">{count}</span>
                      </Button>
                    );
                  })}
                </div>
          </Modal>
        );
      })()}
    </div>
    </AntdThemeProvider>
  );
}
