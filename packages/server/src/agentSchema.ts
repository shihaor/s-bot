import YAML from 'yaml';
import type { AgentActivity, AgentModelParams, AgentReplyLength, AgentSpeakingStyle, AgentTone } from '@sbot/shared';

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
  /** 对话入口展示：开场白与推荐问题 */
  presentation: {
    greeting: string;
    starterQuestions: string[];
  };
  /** 对话生成行为：风格 / 长度 / 语气 / 默认活跃度 / 子代理 / 模型参数 */
  behavior: {
    speakingStyle: AgentSpeakingStyle;
    replyLength: AgentReplyLength;
    tone: AgentTone;
    defaultActivity: AgentActivity;
    defaultIntervalSecs: number;
    subagents: boolean;
    modelParams: AgentModelParams;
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

/** 统一的智能体工具权限口径：默认开启文件读写与执行命令，联网默认关闭 */
export function normalizeAgentTools(raw: unknown): NormalizedAgentTools {
  const tools = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  return {
    read: tools.read !== false,
    web: tools.web === true,
    shell: tools.shell !== false,
  };
}

export function normalizeGreeting(raw: unknown): string {
  return str(raw).slice(0, 1000);
}

export function normalizeStarterQuestions(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw.map((x) => String(x ?? ''))
    : typeof raw === 'string'
      ? raw.split(/\r?\n|[，,]/)
      : [];
  return Array.from(new Set(list.map((x) => x.trim().slice(0, 80)).filter(Boolean))).slice(0, 6);
}

export function normalizeAgentSpeakingStyle(raw: unknown): AgentSpeakingStyle {
  const v = str(raw);
  return (['balanced', 'direct', 'analytical', 'creative', 'structured'] as const).includes(v as AgentSpeakingStyle)
    ? v as AgentSpeakingStyle
    : 'balanced';
}

export function normalizeAgentReplyLength(raw: unknown): AgentReplyLength {
  const v = str(raw);
  return (['short', 'medium', 'long'] as const).includes(v as AgentReplyLength)
    ? v as AgentReplyLength
    : 'medium';
}

export function normalizeAgentTone(raw: unknown): AgentTone {
  const v = str(raw);
  return (['neutral', 'friendly', 'professional', 'casual', 'strict'] as const).includes(v as AgentTone)
    ? v as AgentTone
    : 'neutral';
}

export function normalizeAgentActivity(raw: unknown): AgentActivity {
  const v = str(raw);
  return (['mention', 'interval', 'realtime'] as const).includes(v as AgentActivity)
    ? v as AgentActivity
    : 'realtime';
}

export function normalizeAgentIntervalSecs(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 30;
  return Math.round(Math.max(5, Math.min(3600, n)));
}

export function normalizeAgentVersion(raw: unknown): string {
  const v = str(raw);
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(v) ? v.slice(0, 40) : '1.0.0';
}

export function normalizeAgentOwner(raw: unknown): string {
  return str(raw).slice(0, 80);
}

export function normalizeModelParams(raw: unknown): AgentModelParams {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const out: AgentModelParams = {};
  const has = (v: unknown) => v !== undefined && v !== null && v !== '';
  if (has(o.temperature)) {
    const n = Number(o.temperature);
    if (Number.isFinite(n)) out.temperature = Math.round(Math.max(0, Math.min(2, n)) * 100) / 100;
  }
  if (has(o.topP)) {
    const n = Number(o.topP);
    if (Number.isFinite(n)) out.topP = Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
  }
  if (has(o.maxTokens)) {
    const n = Number(o.maxTokens);
    if (Number.isFinite(n)) out.maxTokens = Math.round(Math.max(1, Math.min(200000, n)));
  }
  return out;
}

export const EMPTY_MANIFEST: AgentManifest = {
  kind: 'sbot-agent',
  schemaVersion: 1,
  basic: { name: '', role: '', description: '', version: '1.0.0', owner: '' },
  prompt: { system: '' },
  presentation: { greeting: '', starterQuestions: [] },
  behavior: {
    speakingStyle: 'balanced',
    replyLength: 'medium',
    tone: 'neutral',
    defaultActivity: 'realtime',
    defaultIntervalSecs: 30,
    subagents: true,
    modelParams: {},
  },
  capabilities: { skills: [], tools: { read: true, web: false, shell: true }, kbIds: [], model: { mode: 'bound', modelId: null } },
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
  const pres = raw?.presentation ?? {};
  const beh = raw?.behavior ?? {};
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
    presentation: {
      greeting: normalizeGreeting(pres.greeting),
      starterQuestions: normalizeStarterQuestions(pres.starterQuestions),
    },
    behavior: {
      speakingStyle: normalizeAgentSpeakingStyle(beh.speakingStyle),
      replyLength: normalizeAgentReplyLength(beh.replyLength),
      tone: normalizeAgentTone(beh.tone),
      defaultActivity: normalizeAgentActivity(beh.defaultActivity),
      defaultIntervalSecs: normalizeAgentIntervalSecs(beh.defaultIntervalSecs),
      subagents: beh.subagents !== false,
      modelParams: normalizeModelParams(beh.modelParams),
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
  greeting?: string; starterQuestions?: string[]; speakingStyle?: AgentSpeakingStyle; replyLength?: AgentReplyLength;
  tone?: AgentTone; defaultActivity?: AgentActivity; defaultIntervalSecs?: number; subagents?: boolean;
  modelParams?: AgentModelParams;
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
      version: normalizeAgentVersion(agent.version ?? base.basic.version),
      owner: agent.owner !== undefined ? normalizeAgentOwner(agent.owner) : base.basic.owner,
      color: agent.color ?? base.basic.color,
      initial: agent.initial ?? base.basic.initial,
    },
    prompt: { system: typeof agent.systemPrompt === 'string' ? agent.systemPrompt : base.prompt.system },
    presentation: {
      greeting: agent.greeting !== undefined ? normalizeGreeting(agent.greeting) : base.presentation.greeting,
      starterQuestions: agent.starterQuestions !== undefined ? normalizeStarterQuestions(agent.starterQuestions) : base.presentation.starterQuestions,
    },
    behavior: {
      speakingStyle: agent.speakingStyle !== undefined ? normalizeAgentSpeakingStyle(agent.speakingStyle) : base.behavior.speakingStyle,
      replyLength: agent.replyLength !== undefined ? normalizeAgentReplyLength(agent.replyLength) : base.behavior.replyLength,
      tone: agent.tone !== undefined ? normalizeAgentTone(agent.tone) : base.behavior.tone,
      defaultActivity: agent.defaultActivity !== undefined ? normalizeAgentActivity(agent.defaultActivity) : base.behavior.defaultActivity,
      defaultIntervalSecs: agent.defaultIntervalSecs !== undefined ? normalizeAgentIntervalSecs(agent.defaultIntervalSecs) : base.behavior.defaultIntervalSecs,
      subagents: agent.subagents !== undefined ? agent.subagents !== false : base.behavior.subagents,
      modelParams: agent.modelParams !== undefined ? normalizeModelParams(agent.modelParams) : base.behavior.modelParams,
    },
    capabilities: {
      skills: agent.skills ?? base.capabilities.skills ?? [],
      tools: normalizeAgentTools(tools),
      kbIds: agent.kbIds ?? base.capabilities.kbIds ?? [],
      model: {
        mode: agent.routeMode === 'auto' ? 'auto' : 'bound',
        modelId: agent.modelId !== undefined ? agent.modelId : (base.capabilities.model?.modelId ?? null),
      },
    },
  };
}

/** 对话生成时附加在智能体人设后面的发言风格 / 长度 / 语气要求 */
export function agentBehaviorPrompt(agent: {
  speakingStyle?: unknown;
  replyLength?: unknown;
  tone?: unknown;
}): string {
  const style = normalizeAgentSpeakingStyle(agent.speakingStyle);
  const length = normalizeAgentReplyLength(agent.replyLength);
  const tone = normalizeAgentTone(agent.tone);
  const styleLine: Record<AgentSpeakingStyle, string> = {
    balanced: '- 发言风格：均衡自然，兼顾结论与必要说明。',
    direct: '- 发言风格：结论先行，直接给出判断和下一步，少铺垫。',
    analytical: '- 发言风格：先给依据和分析过程，再落到明确结论。',
    creative: '- 发言风格：多给发散思路和备选方案，鼓励提出新角度。',
    structured: '- 发言风格：用清晰的分点、步骤或表格组织内容。',
  };
  const lengthLine: Record<AgentReplyLength, string> = {
    short: '- 回复长度：尽量简短，控制在约 80 字内；除非任务必须展开，不要长篇大论。',
    medium: '- 回复长度：适中，简单问题用 1~3 段说清，复杂任务按需展开。',
    long: '- 回复长度：详细完整，给出背景、步骤、示例和注意事项，不要省略关键细节。',
  };
  const toneLine: Record<AgentTone, string> = {
    neutral: '- 默认语气：中性客观。',
    friendly: '- 默认语气：亲切自然、有温度。',
    professional: '- 默认语气：专业严谨、术语准确。',
    casual: '- 默认语气：口语轻松、像同事聊天。',
    strict: '- 默认语气：直接犀利、少客套，直指问题与风险。',
  };
  return ['【发言风格与回复要求】', styleLine[style], lengthLine[length], toneLine[tone]].join('\n');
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
