export type ConvType = 'group' | 'dm';
export type MemberType = 'agent' | 'human';
export type AuthorType = 'user' | 'agent' | 'human' | 'system';

export type AgentActivity = 'mention' | 'interval' | 'realtime';
export type AgentSpeakingStyle = 'balanced' | 'direct' | 'analytical' | 'creative' | 'structured';
export type AgentReplyLength = 'short' | 'medium' | 'long';
export type AgentTone = 'neutral' | 'friendly' | 'professional' | 'casual' | 'strict';

export interface AgentModelParams {
  /** 采样温度 0~2，留空使用模型默认 */
  temperature?: number;
  /** 核采样 top_p 0~1，留空使用模型默认 */
  topP?: number;
  /** 最大输出 token 数，留空使用模型默认 */
  maxTokens?: number;
}

export interface Agent {
  id: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  /** 自定义头像（data URL 或图片地址），为空时显示首字头像 */
  avatar?: string;
  modelId: string | null;
  /** bound=强绑定上面的模型；auto=没有强绑定时参与智能路由 */
  routeMode?: 'bound' | 'auto';
  systemPrompt: string;
  description: string;
  /** 私聊开场白（留空使用系统自动生成） */
  greeting?: string;
  /** 推荐问题 / 快捷问题（留空使用系统自动生成） */
  starterQuestions?: string[];
  speakingStyle?: AgentSpeakingStyle;
  replyLength?: AgentReplyLength;
  tone?: AgentTone;
  /** 新加入群聊时的默认活跃度 */
  defaultActivity?: AgentActivity;
  /** interval 活跃度的默认合并窗口（秒） */
  defaultIntervalSecs?: number;
  /** 是否允许使用子代理（subagent）工具 */
  subagents?: boolean;
  /** 模型参数（温度 / top_p / 最大输出 token） */
  modelParams?: AgentModelParams;
  visibility: 'team' | 'private';
  ownerId?: string | null;
  tools: { read?: boolean; web?: boolean; shell?: boolean };
  skills: string[];
  kbIds: string[];
  /** 分组（用于智能体库组织，如「开发组」「产品组」） */
  group?: string;
  /** 标签（如「前端」「后端」「评审」） */
  tags?: string[];
  /** 是否共享到技术组件中心（服务端只展示共享的） */
  shared?: boolean;
  /** 共享到技术组件中心时是否同时共享私聊记忆（关闭后其他人同步时无法拉取记忆） */
  shareMemory?: boolean;
  /** 结构化定义版本（如 1.2.0）与负责人 */
  version?: string;
  owner?: string;
  /** 结构化定义原文（解析后的对象） */
  manifest?: Record<string, unknown> | null;
  /** 同步/导入自其他终端的智能体时记录原始归属（用于中心端去重与归属统计） */
  originAgentId?: string;
  originInstanceId?: string;
  originOwner?: string;
  createdAt: number;
}

export interface Member {
  conversationId: string;
  memberId: string;
  memberType: MemberType;
  name: string;
  role: string;
  color: string;
  initial: string;
  /** 自定义头像（data URL 或图片地址），为空时显示首字头像 */
  avatar?: string;
  muted: boolean;
  /** 活跃度：mention=仅@，interval=间隔（合并窗口），realtime=实时 */
  activity: 'mention' | 'interval' | 'realtime';
  /** interval 模式的合并窗口秒数 */
  intervalSecs: number;
  online: boolean;
}

export interface LastMessage {
  text: string;
  authorName: string;
  at: number;
}

export interface Conversation {
  id: string;
  type: ConvType;
  title: string;
  modelId: string | null;
  pinned: boolean;
  muted: boolean;
  autoReply: boolean;
  supModel: string | null;
  maxTurns: number;
  /** 执行权限模式：严格审批 / 自动编辑 / 全自动 */
  permissionMode?: PermissionMode;
  /** 群聊真人数量上限（0 表示不限制，默认 10） */
  maxHumans?: number;
  /** 群聊模式：workflow=按聊天逻辑图执行；free=自由讨论（多智能体持续对话） */
  discussionMode: 'workflow' | 'free';
  /** 流程是否已跑完/已出结论：为 true 时后续消息走自由对话，不再按聊天逻辑重跑 */
  workflowDone?: boolean;
  createdAt: number;
  updatedAt: number;
  p2pGroupId?: string | null;
  p2pHostId?: string | null;
  p2pPeerCount?: number;
  /** 会话绑定的外部代码目录（拖入仓库目录时设置）；空表示默认工作区 */
  workspaceDir?: string;
  /** 非空表示这是某个智能体的分身会话（同一智能体的多个独立并发会话） */
  cloneOfAgentId?: string | null;
  members: Member[];
  lastMessage: LastMessage | null;
}

export interface Message {
  id: string;
  conversationId: string;
  authorType: AuthorType;
  authorId: string | null;
  authorName?: string | null;
  authorColor?: string | null;
  authorInitial?: string | null;
  role: 'user' | 'assistant' | 'system';
  text: string;
  parts: unknown[];
  modelId: string | null;
  status: 'streaming' | 'done' | 'error' | 'interrupted';
  createdAt: number;
}

/** 群聊交接包：导出后可在另一个群导入，带着上下文和任务继续做。 */
export interface HandoffPackage {
  kind: 's-bot-handoff';
  version: 1;
  exportedAt: number;
  conversation: {
    title: string;
    type: string;
    members: Array<{ name: string; role: string; color: string; initial: string }>;
  };
  messages: Array<{
    authorType: AuthorType;
    authorName: string | null;
    authorColor: string | null;
    authorInitial: string | null;
    role: 'user' | 'assistant' | 'system';
    text: string;
    parts: unknown[];
    status: string;
    createdAt: number;
  }>;
  tasks: Array<{
    title: string;
    description: string;
    priority: 'high' | 'mid' | 'low';
    status: TaskStatus;
    creatorName: string;
    createdAt: number;
  }>;
}

export interface ModelMeta {
  /** 测评/推断出的标签，如「代码」「工具调用」「长上下文」「快」 */
  tags?: string[];
  contextWindow?: number;
  latencyMs?: number;
  toolsOk?: boolean;
  probedAt?: number;
  note?: string;
  /** 能力测评画像（结构化，由服务端 runtime 写入） */
  capabilities?: unknown;
}

export interface ModelInfo {
  id: string;
  name: string;
  model: string;
  baseUrl: string;
  apiKey: string;
  tools: boolean;
  stream: boolean;
  isDefault: boolean;
  createdAt: number;
  /** 能力画像（测评结果、上下文长度、标签） */
  meta?: ModelMeta;
  /** 每百万 token 的美元价格（用于估算成本） */
  inputPrice?: number;
  outputPrice?: number;
}

export type TaskStatus = 'todo' | 'doing' | 'awaiting' | 'done' | 'canceled';
export type TaskSource = 'manual' | 'suggestion' | 'gitlab' | 'center' | 'import';
export type PermissionMode = 'supervised' | 'auto-edit' | 'full';

export interface TaskChecklistItem {
  id: string;
  text: string;
  done: boolean;
}

/** 群聊的聊天逻辑图：节点 + 条件连线 */
export type WorkflowNodeType = 'start' | 'agent' | 'human' | 'parallel' | 'accept' | 'end';
export type WorkflowWhen = 'always' | 'pass' | 'changes' | 'timeout';

export interface WorkflowParallelChild {
  id: string;
  agentId: string;
  label: string;
  prompt?: string;
}

export interface WorkflowNode {
  id: string;
  type: WorkflowNodeType;
  label: string;
  agentId?: string;
  /** 同一节点里多个智能体（依次发言，任一评审说「要改」即整体要改） */
  agentIds?: string[];
  /** 勾选后该节点额外需要真人拍板 */
  withHuman?: boolean;
  prompt?: string;
  producesVerdict?: boolean;
  /** 并行节点下的子任务（各由一个智能体同时执行） */
  children?: WorkflowParallelChild[];
  x?: number;
  y?: number;
}

export interface WorkflowEdge {
  id: string;
  from: string;
  to: string;
  when?: WorkflowWhen;
  label?: string;
  maxLoops?: number;
}

export interface GroupWorkflow {
  version: number;
  enabled: boolean;
  maxLoops: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  updatedAt?: number;
}

/** 首次进入会话时的开场白 + 推荐问题 */
export interface ChatIntro {
  kind: 'dm' | 'group';
  title: string;
  greeting: string;
  suggestions: string[];
}

export interface Task {
  id: string;
  title: string;
  description: string;
  conversationId: string | null;
  creatorName: string;
  status: TaskStatus;
  priority: 'high' | 'mid' | 'low';
  /** 指派给哪个智能体（可选） */
  assigneeId?: string | null;
  /** 截止时间（毫秒时间戳，可空） */
  dueDate?: number | null;
  /** 技术组件中心登记信息 */
  projectId?: string | null;
  projectTitle?: string;
  centerTaskId?: string | null;
  centerTaskUrl?: string;
  /** 任务来源 */
  source?: TaskSource;
  /** 任务主类型：代码开发 / 代码审查 / 测试验证 / 方案与文档 / 数据分析 / 运维与其他 */
  category?: string;
  /** 关联的 GitLab MR 链接与标题 */
  mrUrl?: string;
  mrTitle?: string;
  /** 任务管理增强：置顶、稍后提醒、归档、父子任务、检查清单 */
  pinned?: boolean;
  snoozedUntil?: number | null;
  archivedAt?: number | null;
  parentTaskId?: string | null;
  checklist?: TaskChecklistItem[];
  /** 独立代码工作区（Worktree） */
  workspaceMode?: 'shared' | 'worktree';
  repoDir?: string;
  worktreePath?: string;
  baseBranch?: string;
  branchName?: string;
  baseCommit?: string;
  createdAt: number;
  completedAt: number | null;
}
