import YAML from 'yaml';

/**
 * 智能体结构化定义（Agent Manifest）。
 * 目标：AI 同事 = 结构化配置 + 版本历史，而不是一段 prompt；
 * 改能力/约束/输入输出规范时只改定义，不用改客户端代码。
 */

export interface AgentManifest {
  kind: 'sbot-agent';
  schemaVersion: 1;
  basic: {
    name: string;
    role: string;
    description?: string;
    /** 语义化版本，如 1.2.0 */
    version: string;
    owner?: string;
    color?: string;
    initial?: string;
  };
  /** System Prompt（核心提示词，纳入版本快照） */
  prompt: {
    system: string;
  };
  capabilities: {
    skills?: string[];
    tools?: { read?: boolean; web?: boolean; shell?: boolean };
    kbIds?: string[];
    model?: { mode: 'bound' | 'auto'; modelId?: string | null };
  };
  constraints: {
    allowed?: string[];
    denied?: string[];
    /** 权限范围说明，如「只读代码，不改生产库」 */
    permissionScope?: string;
  };
  input: {
    taskTypes?: string[];
    projects?: string[];
    context?: string[];
    acceptance?: string[];
  };
  output: {
    report?: boolean;
    code?: boolean;
    tests?: boolean;
    citations?: boolean;
    /** 额外的输出格式要求 */
    template?: string;
  };
  metrics: {
    successRate?: number;
    adoptionRate?: number;
    reworkRate?: number;
    notes?: string;
  };
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const arr = (v: unknown): string[] => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

export interface NormalizedAgentTools {
  read: boolean;
  web: boolean;
  shell: boolean;
}

/** 统一的智能体工具权限口径：历史数据缺省视为「可读文件、不联网、不执行命令」 */
export function normalizeAgentTools(raw: unknown): NormalizedAgentTools {
  const tools = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    read: tools.read !== false,
    web: tools.web === true,
    shell: tools.shell === true,
  };
}

export const EMPTY_MANIFEST: AgentManifest = {
  kind: 'sbot-agent',
  schemaVersion: 1,
  basic: { name: '', role: '', description: '', version: '1.0.0', owner: '' },
  prompt: { system: '' },
  capabilities: { skills: [], tools: { read: true, web: false, shell: false }, kbIds: [], model: { mode: 'bound', modelId: null } },
  constraints: { allowed: [], denied: [], permissionScope: '' },
  input: { taskTypes: [], projects: [], context: [], acceptance: [] },
  output: { report: true, code: false, tests: false, citations: true, template: '' },
  metrics: {},
};

export function normalizeAgentManifest(raw: any): AgentManifest {
  return normalize(raw);
}

function normalize(raw: any): AgentManifest {
  const cap = raw?.capabilities ?? {};
  const tools = cap.tools ?? {};
  return {
    kind: 'sbot-agent',
    schemaVersion: 1,
    basic: {
      name: str(raw?.basic?.name),
      role: str(raw?.basic?.role),
      description: str(raw?.basic?.description),
      version: str(raw?.basic?.version) || '1.0.0',
      owner: str(raw?.basic?.owner),
      color: str(raw?.basic?.color) || undefined,
      initial: str(raw?.basic?.initial) || undefined,
    },
    prompt: {
      system: str(raw?.prompt?.system ?? raw?.basic?.systemPrompt ?? raw?.systemPrompt),
    },
    capabilities: {
      skills: arr(cap.skills),
      tools: normalizeAgentTools(tools),
      kbIds: arr(cap.kbIds),
      model: {
        mode: cap.model?.mode === 'auto' ? 'auto' : 'bound',
        modelId: cap.model?.modelId ? String(cap.model.modelId) : null,
      },
    },
    constraints: {
      allowed: arr(raw?.constraints?.allowed),
      denied: arr(raw?.constraints?.denied),
      permissionScope: str(raw?.constraints?.permissionScope),
    },
    input: {
      taskTypes: arr(raw?.input?.taskTypes),
      projects: arr(raw?.input?.projects),
      context: arr(raw?.input?.context),
      acceptance: arr(raw?.input?.acceptance),
    },
    output: {
      report: raw?.output?.report !== false,
      code: raw?.output?.code === true,
      tests: raw?.output?.tests === true,
      citations: raw?.output?.citations !== false,
      template: str(raw?.output?.template),
    },
    metrics: {
      successRate: num(raw?.metrics?.successRate),
      adoptionRate: num(raw?.metrics?.adoptionRate),
      reworkRate: num(raw?.metrics?.reworkRate),
      notes: str(raw?.metrics?.notes),
    },
  };
}

export function parseManifest(text: string): { manifest: AgentManifest | null; errors: string[] } {
  let raw: any;
  try {
    raw = YAML.parse(text);
  } catch (e) {
    return { manifest: null, errors: [`YAML 解析失败：${String((e as Error).message ?? e)}`] };
  }
  if (!raw || typeof raw !== 'object') return { manifest: null, errors: ['内容不是有效的对象'] };
  const errors: string[] = [];
  if (raw.kind && raw.kind !== 'sbot-agent') errors.push('kind 必须是 sbot-agent');
  if (raw.schemaVersion !== undefined && Number(raw.schemaVersion) !== 1) errors.push('只支持 schemaVersion: 1');
  const manifest = normalize(raw);
  if (!manifest.basic.name) errors.push('缺少 basic.name');
  if (!manifest.basic.role) errors.push('缺少 basic.role');
  if (!/^\d+\.\d+\.\d+/.test(manifest.basic.version)) errors.push('basic.version 需要形如 1.0.0');
  return { manifest: errors.length ? null : manifest, errors };
}

export function manifestToYaml(manifest: AgentManifest): string {
  return YAML.stringify(manifest, { lineWidth: 0 });
}

/** 从现有智能体字段生成结构化定义（兼容老数据） */
export function manifestFromAgent(agent: {
  name: string; role: string; description?: string; color?: string; initial?: string; systemPrompt?: string;
  skills?: string[]; tools?: { read?: boolean; web?: boolean; shell?: boolean }; kbIds?: string[];
  modelId?: string | null; routeMode?: 'bound' | 'auto'; version?: string; owner?: string;
  manifest?: AgentManifest | null;
}): AgentManifest {
  const stored = agent.manifest ? normalize(agent.manifest) : null;
  const base = stored ?? EMPTY_MANIFEST;
  const tools = agent.tools ?? base.capabilities.tools ?? {};
  // 基础信息和能力以 agents 表当前字段为准（编辑表单改的是这些列），
  // 约束 / 输入输出 / 评价标准来自结构化定义；systemPrompt 也以当前值为准。
  return {
    ...base,
    basic: {
      name: typeof agent.name === 'string' && agent.name ? agent.name : base.basic.name,
      role: typeof agent.role === 'string' && agent.role ? agent.role : base.basic.role,
      description: typeof agent.description === 'string' ? agent.description : base.basic.description,
      version: typeof agent.version === 'string' && agent.version ? agent.version : base.basic.version,
      owner: typeof agent.owner === 'string' ? agent.owner : base.basic.owner,
      color: agent.color ?? base.basic.color,
      initial: agent.initial ?? base.basic.initial,
    },
    prompt: { system: typeof agent.systemPrompt === 'string' ? agent.systemPrompt : base.prompt.system },
    capabilities: {
      skills: agent.skills ?? base.capabilities.skills ?? [],
      tools: { read: tools.read !== false, web: tools.web === true, shell: tools.shell === true },
      kbIds: agent.kbIds ?? base.capabilities.kbIds ?? [],
      model: {
        mode: agent.routeMode === 'auto' ? 'auto' : 'bound',
        modelId: agent.modelId !== undefined ? agent.modelId : (base.capabilities.model?.modelId ?? null),
      },
    },
  };
}

/** 结构化定义 → prompt 里的行为约束（附加在人设后面） */
export function manifestToPrompt(manifest: AgentManifest): string {
  const c = manifest.constraints;
  const i = manifest.input;
  const o = manifest.output;
  const m = manifest.metrics;
  const lines: string[] = [];
  if (c.allowed?.length) lines.push(`- 允许的操作：${c.allowed.join('；')}`);
  if (c.denied?.length) lines.push(`- 禁止的操作：${c.denied.join('；')}`);
  if (c.permissionScope) lines.push(`- 权限范围：${c.permissionScope}`);
  if (i.taskTypes?.length) lines.push(`- 接手的任务类型：${i.taskTypes.join('、')}`);
  if (i.projects?.length) lines.push(`- 涉及的项目：${i.projects.join('、')}`);
  if (i.context?.length) lines.push(`- 需要先了解的上下文：${i.context.join('；')}`);
  if (i.acceptance?.length) lines.push(`- 验收要求：${i.acceptance.join('；')}`);
  if (o.report) lines.push('- 输出必须包含结论和依据');
  if (o.code) lines.push('- 需要给出可运行的代码，并说明改动位置');
  if (o.tests) lines.push('- 需要给出测试方法或测试结果');
  if (o.citations) lines.push('- 引用资料时用 [n] 标注来源');
  if (o.template) lines.push(`- 输出格式：${o.template}`);
  if (m.successRate !== undefined || m.adoptionRate !== undefined || m.reworkRate !== undefined) {
    const parts: string[] = [];
    if (m.successRate !== undefined) parts.push(`任务成功率目标 ${m.successRate}%`);
    if (m.adoptionRate !== undefined) parts.push(`人工采纳率目标 ${m.adoptionRate}%`);
    if (m.reworkRate !== undefined) parts.push(`返工率目标 ≤ ${m.reworkRate}%`);
    lines.push(`- 评价标准：${parts.join('，')}`);
  }
  if (!lines.length) return '';
  return ['【执行约束与交付标准】', ...lines].join('\n');
}
