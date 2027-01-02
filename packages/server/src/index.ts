import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createConnection } from 'node:net';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { homedir, networkInterfaces } from 'node:os';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import AdmZip from 'adm-zip';
import type { ChatIntro, Conversation, GroupWorkflow, Member, Message } from '@sbot/shared';
import {
  addMember,
  addMessage,
  clearAgentSessions,
  createAgent,
  createServer,
  findConversationByP2PGroup,
  getP2PState,
  setP2PState,
  messageExists,
  upsertP2PAgent,
  upsertP2PHuman,
  createGroup,
  createAgentClone,
  listAgentClones,
  createModel,
  createTask,
  deleteAgent,
  deleteServer,
  deleteConversation,
  deleteModel,
  deleteTask,
  ensureDm,
  ensureHumanDm,
  ensureP2PDm,
  getP2PDmPeer,
  p2pPeerHosts,
  agentCrossMemory,
  agentMemoryMeta,
  searchAgentMemoryMessages,
  lastAgentMessageAt,
  getAgent,
  getOrCreateInstanceId,
  getServer,
  getServerConnectionDetail,
  getServerCredentials,
  getConversation,
  getDefaultModel,
  getModel,
  getSettings,
  getTask,
  getHuman,
  getWorkflow,
  saveWorkflow,
  deleteWorkflow,
  upsertHuman,
  updateHumanProfile,
  listAgents,
  listConversations,
  listHumans,
  touchHumanSeen,
  listMessages,
  searchAll,
  listServers,
  listServerConnections,
  listModels,
  listTasks,
  listTaskChains,
  getTaskChain,
  upsertTaskChain,
  deleteTaskChain,
  removeMember,
  saveSettings,
  setDefaultModel,
  setHumanRemark,
  setWorkflowDone,
  DEFAULT_OPENCODE_URL,
  DEFAULT_OPENCODE_EXTERNAL_URL,
  DEFAULT_PENPOT_URL,
  DEFAULT_PLUGIN_MARKET_URL,
  tasksForConversation,
  touchAgentSession,
  updateAgent,
  migrateLegacyAgentShellDefault,
  updateServer,
  updateConversation,
  updateMember,
  updateModel,
  updateTask,
  addUsageEvent,
  usageTotals,
  addAgentRun,
  getGitlabLink,
  listGitlabLinks,
  saveGitlabLink,
  removeGitlabLink,
  addGitlabMessage,
  listGitlabMessages,
  gitlabUnreadCount,
  markGitlabMessageRead,
  markAllGitlabMessagesRead,
  hasGitlabMessage,
  setTaskMr,
  getGitlabMessage,
  patchGitlabMessageMeta,
  upsertGitlabReview,
  getCenterNotice,
  patchCenterNoticeMeta,
  centerNoticesUnreadCount,
  markCenterNoticeRead,
  markAllCenterNoticesRead,
  addAgentVersion,
  getAgentVersion,
  listAgentVersions,
  addAgentRelease,
  listAgentReleases,
  recordAgentVersion,
  applyAgentManifestVersion,
  createCandidateAgentVersion,
  setAgentVersionStatus,
  buildAgentSnapshot,
  addAgentFeedback,
  listAgentFeedback,
  addSkillVersion,
  getSkillVersion,
  listSkillVersions,
  conversationWorkspaceDir,
  setConversationWorkspaceDir,
  resetAgentSessions,
  rewindMessages,
} from './repo.js';
import { generateReply, completeChat, probeModelCapabilities, type ChatTurn, type ModelCapabilities, type ModelConfig } from './runtime.js';
import { loopStopNotice } from './loopGuard.js';
import { pickModelFor, markModelFailure, isCooling, listCoolingModels, listRouteLog, recordRouteEvent } from './router.js';
import { modelSchedulerStatus, notifyModelSchedulerChange, withModelSlot } from './modelScheduler.js';
import {
  applyBinaryPath,
  createSkill,
  ensureSession,
  ensureStarted as ensureOpencode,
  generateText,
  engineStats,
  getStatus as getOpencodeStatus,
  importableModels,
  importSkill,
  installFromZip,
  listOpencodeModels,
  listEnginePlugins,
  listSkills,
  readLocalSkills,
  openDataDir,
  resetBinaryCache,
  refreshConfig,
  resetSession,
  resetSkillInventory,
  restartSidecar,
  resolveForm,
  resolvePermission,
  runAgent,
  scanBinaryCandidates,
  browserMcpLauncher,
  skillDirOf,
  shutdown as shutdownOpencode,
  steerSession,
  syncModelConfig,
  workspaceDirFor,
} from './opencode.js';
import { createDataset, deleteDatasets, deleteDocuments, kbNameOf, listChunks, listDatasets, listDocuments, ragflowLastError, ragflowStatus, retrieve, updateChunk, uploadDocuments } from './ragflow.js';
import { getLanIdentity, getLanPeers, registerPeer, setLanIdentity, setLanPaused, setLanPort } from './lan.js';
import { ensureCenterSession, getCenterStatus, getCenterTaskDetail, listCenterMyTasks, listCenterProjects, listWorkReports, publishAgentShareNotice, publishAgentVersionNotice, registerCenterTask, reporterStatus, reportToCenter, startReporter } from './sbotCenter.js';
import { centerNoticeStatus, startNoticePoller, syncCenterNotices, triggerNoticeSyncSoon } from './centerNotices.js';
import { listUnifiedMessages } from './messageCenter.js';
import {
  analyzeEfficiencyAgent,
  applyAllEfficiencySuggestions,
  applyEfficiencySuggestion,
  getEfficiencyAgentDetail,
  getEfficiencyOverview,
  repairEfficiencyVersions,
} from './efficiency.js';
import type { AgentRunStep } from './repo.js';
import { inferTaskCategory, normalizeTaskCategory } from './taskCategory.js';
import {
  generateAutoWorkReports,
  buildAutoWorkPeriodDetails,
  buildAutoWorkAiPrompt,
  mergeAutoWorkAiSummary,
  type AutoWorkPeriod,
  type AutoWorkReports,
} from './workReportAuto.js';
import { browserToolkitInfo, ensureBrowserMcpStarted, openBrowserDir } from './browserMcp.js';
import { browserKitInstallState, browserKitStatus, installBrowserKit } from './browserKit.js';
import { ensureGitBaseline, hasReadyBaseline, listDir, listTree, originalFile, readWorkspaceFile, refreshGitBaseline, safeRel, searchFiles, workspaceChanges } from './workspace.js';
import { checkJmeter, resolveJmeterBin } from './jmeterMcp.js';
import {
  cancelGitNetwork, gitBranches, gitCachedDiff, gitCommit, gitCommitDetail, gitConflictFile, gitCreateBranch, gitDiscardFile, gitFetch,
  gitFileDiff, gitLog, gitMarkResolved, gitMergeAbort, gitMergeContinue, gitPull, gitPush, gitResolveConflict,
  gitStage, gitStageHunks, gitStashDrop, gitStashFinish, gitStashList, gitStashPop, gitStashSave, gitStatus, gitSwitchBranch, gitUndoLastCommit,
  gitWorktreeAdd, gitWorktreeRemove, gitRevParse, gitResetHard,
} from './git.js';
import {
  diffToPrompt, createMr, extractReviewNote, getMr, getMrDiff, getProject, gitlabConfigured, listBranches, listCommits, listProjectMembers,
  listMrNotes, listMrs, postMrNote, searchProjects, setCommitStatus,
} from './gitlab.js';
import {
  agentBehaviorPrompt, manifestFromAgent, manifestToPrompt, manifestToYaml, normalizeAgentActivity,
  normalizeAgentIntervalSecs, normalizeAgentManifest, normalizeAgentOwner, normalizeAgentReplyLength,
  normalizeAgentSpeakingStyle, normalizeAgentTone, normalizeAgentTools, normalizeAgentVersion,
  normalizeGreeting, normalizeModelParams, normalizeStarterQuestions, parseManifest,
  type AgentManifest,
} from './agentSchema.js';
import { buildAgentUsage } from './agentUsage.js';
import { parsePenpotInput, penpotStatusSnapshot, testPenpotMcpConnection } from './penpot.js';
import { listPluginSummaries, pluginGlobalPromptSections, pluginPromptForAgent, samplePluginZip } from './plugins.js';
import { ensureDefaultPlugins, installPluginFromZip, savePluginConfig, testPluginById, uninstallPluginById } from './pluginManager.js';
import { fetchPluginMarket, installPluginFromMarket } from './pluginMarket.js';
import { sharePluginToCenter } from './pluginShare.js';
import {
  addOptimizationProposal,
  buildAgentDiagnosis,
  createOptimizationTask,
  getOptimizationProposal,
  getOptimizationTask,
  listOptimizationProposals,
  listOptimizationTasks,
  setOptimizationProposalStatus,
  updateOptimizationTask,
  type OptimizationProposal,
} from './agentEvolution.js';
import {
  parseSkillManifest, skillManifestFromMarkdown, skillManifestToMarkdown, skillManifestToYaml,
  slugifySkill, type SkillManifest,
} from './skillSchema.js';
import { generateAgentKeyPair, runSshCommand, testSshConnection } from './sshTest.js';
import { closeTerminalSession, closeTerminalSessionsForServer, createTerminalSession, getTerminalRecentOutput, getTerminalSessionInfo, resizeTerminalSession, subscribeTerminal, writeTerminalInput } from './sshTerminal.js';
import { installOffice, officeInstallState, officeNeedsRepair, officeStatus } from './office.js';
import { downloadCloudAgent, listCloudTerminals, viewCloudTerminal } from './cloud.js';
import { clearPackets, listPackets, netStatus, packetDetail, startCapture, stopCapture } from './network.js';
import { MAX_FILE_BYTES, fileBlobPath, getFileMeta, openFileStream, saveFromResponse, saveUpload } from './files.js';
import {
  getMattermostStatus,
  getMockMattermostPosts,
  listMattermostChannels,
  listMattermostUsers,
  searchMattermostUsers,
  sendMattermostChannel,
  sendMattermostDm,
} from './mattermost.js';
import {
  completeMattermostAuth,
  getMattermostFlow,
  markMattermostAuthError,
  mattermostAuthConfig,
  mattermostAuthLogout,
  mattermostAuthSession,
  startMattermostAuth,
} from './mattermostAuth.js';
import { forwardSbotMessageToMattermost, linkedMattermostChannelId, mattermostBridgeStatus, mattermostHumanId, openMattermostDmForUser, refreshMattermostBridge, startMattermostBridge } from './mattermostBridge.js';
import { dismissSeafileLockedFiles, getSeafileStatus, refreshSeafileSync, seafileReposForUi, startSeafileSync, testSeafileConnection, triggerSeafileSync, unlockSeafileFiles } from './seafileSync.js';
import { cancelScheduledJob, createScheduledJob, listScheduledJobs, parseScheduleTime, startScheduler } from './scheduler.js';
import { detectHomeActionKind, parseMattermostSendText, type HomeActionKind } from './homeActionIntent.js';
import { broadcast, bus } from './events.js';
import { generateWorkflow, validateWorkflow } from './workflow.js';
import { resolveWorkflowApproval, runWorkflow } from './workflowRunner.js';
import { S_BOT_MANUAL } from './manual.js';

const app = new Hono();
app.use('*', cors());

/** 工作流产物目录：实现完成的 HTML 放这里，通过 /api/artifacts 预览 */
const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const artifactRoot = join(dataDir, 'artifacts');

/**
 * 智能体发起、还在等用户回答的提问 / 审批。
 * 以前只通过「发起这条消息的那条 SSE」推给前端：切走会话、后台任务或刷新页面就看不到了。
 * 现在存一份在服务端，同时广播到所有客户端，前端重连后还能补拉。
 */
interface PendingForm {
  formID: string;
  conversationId: string;
  agentId: string;
  messageId?: string;
  title: string;
  fields: unknown;
  at: number;
}
interface PendingPermission {
  requestID: string;
  conversationId: string;
  agentId: string;
  messageId?: string;
  action: string;
  resources: string[];
  at: number;
}
const pendingForms = new Map<string, PendingForm>();
const pendingPermissions = new Map<string, PendingPermission>();
const PENDING_TTL = 30 * 60 * 1000;

function listPendingForms(): PendingForm[] {
  const now = Date.now();
  for (const [k, v] of pendingForms) if (now - v.at > PENDING_TTL) pendingForms.delete(k);
  return [...pendingForms.values()];
}

function listPendingPermissions(): PendingPermission[] {
  const now = Date.now();
  for (const [k, v] of pendingPermissions) if (now - v.at > PENDING_TTL) pendingPermissions.delete(k);
  return [...pendingPermissions.values()];
}

const toConfig = (m: ReturnType<typeof getModel>): ModelConfig | null =>
  m ? { baseUrl: m.baseUrl, apiKey: m.apiKey, model: m.model, modelId: m.id, modelName: m.name } : null;

/** 教练对话：opencode 内置模型（baseUrl=opencode://）走执行引擎的纯文本生成，普通模型走 HTTP */
async function coachReply(
  systemPrompt: string,
  turns: ChatTurn[],
  opts: { temperature?: number; maxTokens?: number; model?: ReturnType<typeof getModel> } = {},
): Promise<string> {
  const model = opts.model ?? getDefaultModel();
  if (!model) throw new Error('还没有可用的模型，请先在设置里添加模型并填写 API Key');

  if (model.baseUrl === 'opencode://') {
    const ok = await ensureOpencode(model);
    if (!ok) throw new Error('执行引擎不可用，无法使用 opencode 模型，请先安装并启动执行引擎');
    const prompt = [
      '以下是你的系统指令：',
      systemPrompt,
      '',
      ...turns.map((t) => `${t.role === 'user' ? '用户' : '助手'}：${t.content}`),
    ].join('\n');
    return generateText(prompt);
  }

  const cfg = toConfig(model);
  if (!cfg || !cfg.baseUrl.trim() || !cfg.apiKey.trim()) {
    throw new Error('还没有可用的模型，请先在设置里添加模型并填写 API Key');
  }
  return completeChat(cfg, [{ role: 'system', content: systemPrompt }, ...turns], {
    temperature: opts.temperature,
    maxTokens: opts.maxTokens,
  });
}

app.get('/api/health', (c) => c.json({ ok: true }));

/** 使用手册：给界面上的「使用手册」查看 */
app.get('/api/manual', (c) => c.json({ data: { title: 'S-BOT 使用手册', content: S_BOT_MANUAL } }));

app.get('/api/runtime', (c) => {
  const d = getDefaultModel();
  const oc = getOpencodeStatus();
  const mode = process.env.SBOT_RUNTIME?.toLowerCase();
  // opencode 内置模型（baseUrl=opencode://）走引擎鉴权，无需 apiKey
  const isOpencodeModel = !!d && d.baseUrl === 'opencode://';
  const ready = !!(d && d.baseUrl && (d.apiKey || isOpencodeModel));
  if (ready && oc.available && mode !== 'llm' && mode !== 'mock') {
    return c.json({ mode: 'opencode', label: d!.name });
  }
  // opencode 模型已配好，但执行引擎没起来：给准确提示而不是「未配置模型」
  if (isOpencodeModel && !oc.available) {
    return c.json({ mode: 'unset', label: '执行引擎不可用' });
  }
  return c.json({ mode: ready ? 'llm' : 'unset', label: ready ? d!.name : '未配置模型' });
});

app.get('/api/opencode/status', (c) => c.json({ data: getOpencodeStatus() }));

/** 扫描常见安装位置；传 path 就直接检测这个目录/文件 */
app.post('/api/opencode/detect', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const path = String(b?.path ?? '').trim();

  if (b?.save === true) {
    const r = applyBinaryPath(path);
    return c.json({ data: { ...r, candidates: scanBinaryCandidates() } }, r.ok ? 200 : 400);
  }

  const candidates = scanBinaryCandidates(path || undefined);
  return c.json({
    data: {
      ok: candidates.length > 0,
      candidates,
      status: getOpencodeStatus(),
      error: candidates.length ? undefined : path ? '这个位置没找到可用的执行引擎' : '常见位置都没找到执行引擎',
    },
  });
});

app.post('/api/opencode/open-data', (c) => c.json(openDataDir()));

app.get('/api/opencode/importable', (c) => c.json({ data: importableModels() }));

/** opencode 内置模型目录（含免费模型，如 zen）：用于「模型服务」展示和导入 */
app.get('/api/opencode/models', async (c) => {
  try {
    const list = await listOpencodeModels();
    return c.json({ data: list });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

/* ---------- 技能 ---------- */

const SKILL_COACH_PROMPT = `你是 S-BOT 的技能教练，负责帮用户把一段可重复的操作流程整理成技能（SKILL.md）。

工作方式：
1. 用中文多轮对话。先弄清目标、触发场景、前置条件、具体步骤、验证成功的方法、失败处理。
2. 每次最多问 2~3 个关键问题，不要一次列一长串清单，也不要编造用户没提供的信息。
3. 用户给出堡垒机 / 内网地址时，你可以请求做连通性验证。请求格式必须单独放在一个代码块里：
\`\`\`verify
{"host":"10.1.2.3","port":22}
\`\`\`
服务端会做 TCP 连接测试，并把结果返回给你。端口不确定时先问用户，默认 SSH 是 22。
4. 安全红线：绝对不要在技能文档里写明文密码、密钥或 token。需要凭据时，写成环境变量或占位符（例如 \${BASTION_PASSWORD}），并在「前置条件」里说明怎么配置。
5. 只有信息足够时才输出完整草案。草案必须放在一个 \`\`\`skill 代码块里，内容就是最终要写入磁盘的 SKILL.md：
\`\`\`skill
---
name: 技能名称
description: 一句话说明什么时候该用这个技能
---

## 适用场景
...
## 前置条件
...
## 操作步骤
1. ...
## 验证
...
## 常见问题
...
\`\`\`
6. 输出草案后，用一句话请用户确认；用户确认前不要声称已经保存或已经生效。
7. 普通回复保持简洁，不要重复整份草案，除非用户要求修改。

当前环境：${process.platform}，日期 ${new Date().toISOString().slice(0, 10)}。
全局技能会写入 ~/.config/opencode/skills/<id>/SKILL.md，项目技能会写入仓库的 .opencode/skills/<id>/SKILL.md。`;

function probeTcp(host: string, port: number, timeoutMs = 5000): Promise<{
  ok: boolean;
  host: string;
  port: number;
  ms: number;
  error?: string;
}> {
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const socket = createConnection({ host, port });
    const finish = (ok: boolean, error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok, host, port, ms: Date.now() - started, error });
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, `连接超时（${timeoutMs}ms）`));
    socket.once('error', (e) => finish(false, String((e as Error).message ?? e)));
  });
}

function parseEndpoint(input: any): { host: string; port: number } | null {
  let host = String(input?.host ?? '').trim();
  let port = Number(input?.port ?? 0);
  const raw = String(input?.address ?? input?.url ?? '').trim();

  if (!host && raw) {
    const withoutScheme = raw.replace(/^[a-z]+:\/\//i, '');
    const v6 = withoutScheme.match(/^\[([^\]]+)\](?::(\d+))?/);
    if (v6) {
      host = v6[1] ?? '';
      port = Number(v6[2] ?? port);
    } else {
      const m = withoutScheme.match(/^([^/:]+)(?::(\d+))?/);
      host = m?.[1] ?? '';
      port = Number(m?.[2] ?? port);
    }
  }

  if (!host) return null;
  if (!port) port = 22;
  if (!Number.isFinite(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/** 对话式创建技能：多轮追问 + 自动做 TCP 连通性验证 */
app.post('/api/skills/coach', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const raw = Array.isArray(b?.messages) ? b.messages : [];
  const turns: ChatTurn[] = raw
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string')
    .slice(-40)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, 12000) }));

  if (!turns.length || turns[turns.length - 1]!.role !== 'user') {
    return c.json({ error: '需要一条用户消息' }, 400);
  }

  const picked = b?.modelId ? getModel(String(b.modelId)) : null;

  let reply = '';
  try {
    reply = await coachReply(SKILL_COACH_PROMPT, turns, {
      temperature: 0.35,
      maxTokens: 2600,
      model: picked ?? undefined,
    });
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    const status = /还没有可用的模型/.test(msg) ? 400 : 502;
    return c.json({ error: msg }, status);
  }

  // 模型想看某个地址通不通，服务端代跑一次 TCP 测试
  let verification: Awaited<ReturnType<typeof probeTcp>> | null = null;
  const verifyBlock = reply.match(/```(?:verify|json:verify)\s*\r?\n([\s\S]*?)```/i);
  if (verifyBlock && b?.autoVerify !== false) {
    try {
      const endpoint = parseEndpoint(JSON.parse(verifyBlock[1]!));
      if (endpoint) verification = await probeTcp(endpoint.host, endpoint.port);
    } catch {
      /* 模型给的验证块不是合法 JSON，忽略即可 */
    }
  }

  return c.json({ data: { reply, verification } });
});

app.post('/api/skills/verify', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const endpoint = parseEndpoint(b);
  if (!endpoint) return c.json({ ok: false, error: '地址或端口不合法' }, 400);
  const timeoutMs = Math.min(Math.max(Number(b?.timeoutMs ?? 5000), 1000), 15000);
  return c.json(await probeTcp(endpoint.host, endpoint.port, timeoutMs));
});

/** 用户确认草案后写入磁盘，并同步到 opencode 的技能目录 */
app.post('/api/skills', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  try {
    const data = createSkill({
      id: typeof b?.id === 'string' ? b.id : undefined,
      name: String(b?.name ?? ''),
      description: String(b?.description ?? ''),
      content: String(b?.content ?? ''),
      scope: b?.scope === 'project' ? 'project' : 'global',
      overwrite: b?.overwrite === true,
    });
    resetSkillInventory();
    return c.json({ data }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 400);
  }
});

/** 导入外部 SKILL.md（从服务端下载的原始文件），按原样写回技能目录；本地已有同 ID/同名称/同内容技能时判重 */
app.post('/api/skills/import', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  try {
    const content = String(b?.content ?? '');
    const existing = findDuplicateLocalSkill({ id: typeof b?.id === 'string' ? b.id : undefined, content });
    if (existing && b?.overwrite !== true) {
      const same = existing.content.replace(/\r\n/g, '\n').trim() === content.replace(/\r\n/g, '\n').trim();
      if (same) {
        return c.json({ data: { id: existing.id, path: '', reloaded: false, duplicate: true } }, 200);
      }
      return c.json({ error: `技能「${existing.name}」已存在（ID: ${existing.id}），确认覆盖后再导入`, duplicate: true, existingId: existing.id }, 409);
    }
    const data = importSkill({
      id: existing?.id || (typeof b?.id === 'string' ? b.id : undefined),
      content,
      overwrite: b?.overwrite === true || !!existing,
    });
    resetSkillInventory();
    return c.json({ data }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 400);
  }
});

/** opencode 当前可用的技能：内置 + 本机 ~/.config/opencode/skills + 项目 .opencode/skills */
app.get('/api/skills', async (c) => {
  const model = getDefaultModel();
  const ok = await ensureOpencode(model ?? null).catch(() => false);
  if (!ok) {
    const status = getOpencodeStatus();
    return c.json({ data: [], error: status.error ?? '执行引擎不可用', status }, 503);
  }
  try {
    const data = await listSkills();
    return c.json({ data, status: getOpencodeStatus() });
  } catch (e) {
    return c.json({ data: [], error: String((e as Error).message ?? e), status: getOpencodeStatus() }, 500);
  }
});

/* ---------- 技能结构化定义（版本管理） ---------- */

const withSkillYaml = <T extends { manifest: Record<string, unknown> }>(v: T) => ({
  ...v,
  yaml: skillManifestToYaml(v.manifest as unknown as SkillManifest),
});

function writeSkillFiles(dir: string, m: SkillManifest): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'skill.yaml'), skillManifestToYaml(m), 'utf8');
  writeFileSync(join(dir, 'SKILL.md'), skillManifestToMarkdown(m), 'utf8');
}

app.get('/api/skills/:id/manifest', (c) => {
  const id = c.req.param('id');
  const dir = skillDirOf(id);
  if (!dir) return c.json({ error: 'skill not found（只支持本机技能目录里的技能）' }, 404);
  try {
    const yamlFile = join(dir, 'skill.yaml');
    let manifest: SkillManifest;
    const legacy = !existsSync(yamlFile);
    if (!legacy) {
      const parsed = parseSkillManifest(readFileSync(yamlFile, 'utf8'));
      manifest = parsed.manifest ?? skillManifestFromMarkdown(id, readFileSync(join(dir, 'SKILL.md'), 'utf8'));
    } else {
      manifest = skillManifestFromMarkdown(id, readFileSync(join(dir, 'SKILL.md'), 'utf8'));
    }
    manifest.basic.id = id;
    return c.json({
      data: {
        manifest,
        legacy,
        yaml: skillManifestToYaml(manifest),
        versions: listSkillVersions(id).map(withSkillYaml),
      },
    });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

app.put('/api/skills/:id/manifest', async (c) => {
  const id = c.req.param('id');
  const dir = skillDirOf(id);
  if (!dir) return c.json({ error: 'skill not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const parsed = parseSkillManifest(String(b?.yaml ?? ''));
  if (!parsed.manifest) return c.json({ error: parsed.errors.join('；') || '定义不合法' }, 400);
  const m = parsed.manifest;
  m.basic.id = id;
  try {
    writeSkillFiles(dir, m);
    const v = addSkillVersion({
      skillId: id,
      version: m.basic.version,
      manifest: m as unknown as Record<string, unknown>,
      note: String(b?.note ?? ''),
      author: String(b?.author ?? ''),
    });
    resetSkillInventory();
    return c.json({ data: { version: v, yaml: skillManifestToYaml(m) } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

app.get('/api/skills/:id/versions', (c) => {
  const id = c.req.param('id');
  if (!skillDirOf(id)) return c.json({ error: 'skill not found' }, 404);
  return c.json({ data: listSkillVersions(id).map(withSkillYaml) });
});

app.post('/api/skills/:id/versions/:versionId/rollback', (c) => {
  const id = c.req.param('id');
  const dir = skillDirOf(id);
  if (!dir) return c.json({ error: 'skill not found' }, 404);
  const v = getSkillVersion(c.req.param('versionId'));
  if (!v || v.skillId !== id) return c.json({ error: 'version not found' }, 404);
  const m = v.manifest as unknown as SkillManifest;
  m.basic.id = id;
  try {
    writeSkillFiles(dir, m);
    const saved = addSkillVersion({
      skillId: id,
      version: m.basic.version,
      manifest: v.manifest,
      note: `回滚到 ${v.version}`,
      author: 'rollback',
    });
    resetSkillInventory();
    return c.json({ data: { version: saved, yaml: skillManifestToYaml(m) } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

app.post('/api/skills/import-manifest', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const parsed = parseSkillManifest(String(b?.yaml ?? ''));
  if (!parsed.manifest) return c.json({ error: parsed.errors.join('；') || '定义不合法' }, 400);
  const m = parsed.manifest;
  const id = m.basic.id || slugifySkill(m.basic.name);
  try {
    if (skillDirOf(id) && b?.overwrite !== true) {
      return c.json({ error: `技能「${id}」已存在，传 overwrite: true 覆盖` }, 409);
    }
    createSkill({
      id,
      name: m.basic.name,
      description: m.basic.description,
      content: skillManifestToMarkdown(m),
      overwrite: true,
    });
    const dir = skillDirOf(id);
    if (dir) writeSkillFiles(dir, m);
    addSkillVersion({
      skillId: id,
      version: m.basic.version,
      manifest: m as unknown as Record<string, unknown>,
      note: String(b?.note ?? '导入'),
      author: String(b?.author ?? ''),
    });
    resetSkillInventory();
    return c.json({ data: { id, manifest: m } }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 400);
  }
});

/** 前端在审批卡片上点「允许一次 / 总是允许 / 拒绝」 */
app.post('/api/permissions/:requestID', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const decision = b?.decision === 'once' || b?.decision === 'always' || b?.decision === 'reject' ? b.decision : 'reject';
  const ok = resolvePermission(c.req.param('requestID'), decision);
  if (ok) {
    pendingPermissions.delete(c.req.param('requestID'));
    broadcast('permission.resolved', { requestID: c.req.param('requestID') });
  }
  return c.json({ ok });
});

/** 前端回答 opencode 弹出的提问表单 */
app.post('/api/forms/:formID', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const answer = b?.answer && typeof b.answer === 'object' ? b.answer : {};
  const ok = resolveForm(c.req.param('formID'), answer);
  if (ok) {
    pendingForms.delete(c.req.param('formID'));
    broadcast('form.resolved', { formID: c.req.param('formID') });
    return c.json({ ok: true });
  }
  return c.json({ ok: false, error: '这个提问已失效或已回答，请等待智能体重新提问' }, 404);
});

/** 还没处理的提问 / 审批：前端启动或重连时补拉，避免弹窗丢失 */
app.get('/api/pending/interactions', (c) => c.json({
  data: {
    forms: listPendingForms(),
    permissions: listPendingPermissions(),
  },
}));

/* ---------- 设置 / 运行时安装 / 知识库 ---------- */

/** 返回给客户端的设置：Penpot MCP Key 不回显明文，只告知是否已保存 */
function settingsForClient() {
  const s = getSettings();
  return {
    ...s,
    opencodeUrl: s.opencodeUrl || DEFAULT_OPENCODE_URL,
    opencodeExternalUrl: DEFAULT_OPENCODE_EXTERNAL_URL,
    penpotMcpKey: '',
    penpotMcpKeySet: !!s.penpotMcpKey,
  };
}

app.get('/api/settings', (c) => c.json({ data: settingsForClient() }));

app.patch('/api/settings', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const tlsExceptionsPatch: Array<{ id: string; origin: string; mode: 'ca' | 'insecure'; ca: string }> | undefined = Array.isArray(b?.tlsExceptions)
    ? (() => {
      const seen = new Set<string>();
      const list: Array<{ id: string; origin: string; mode: 'ca' | 'insecure'; ca: string }> = [];
      for (const item of b.tlsExceptions) {
        if (!item || typeof item !== 'object') continue;
        const mode: 'ca' | 'insecure' = item.mode === 'ca' ? 'ca' : 'insecure';
        const ca = typeof item.ca === 'string' ? item.ca.trim() : '';
        if (mode === 'ca' && !ca) continue;
        let origin = String(item.origin ?? '').trim();
        if (!origin) continue;
        if (!/^https?:\/\//i.test(origin)) origin = `https://${origin}`;
        try {
          const u = new URL(origin);
          if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
          origin = u.origin;
        } catch { continue; }
        if (seen.has(origin)) continue;
        seen.add(origin);
        list.push({ id: String(item.id ?? '').trim() || `tls_${Date.now().toString(36)}_${list.length}`, origin, mode, ca });
      }
      return list;
    })()
    : undefined;
  const currentForPenpot = getSettings();
  let penpotUrlPatch = typeof b?.penpotUrl === 'string' ? b.penpotUrl.trim() : undefined;
  let penpotKeyPatch = typeof b?.penpotMcpKey === 'string' && b.penpotMcpKey.trim() ? b.penpotMcpKey.trim() : undefined;
  if (penpotUrlPatch || penpotKeyPatch) {
    const parsed = parsePenpotInput(penpotUrlPatch ?? currentForPenpot.penpotUrl, penpotKeyPatch ?? '');
    if (penpotUrlPatch || (penpotKeyPatch && /^https?:\/\//i.test(penpotKeyPatch))) penpotUrlPatch = parsed.url;
    if (penpotKeyPatch) penpotKeyPatch = parsed.key || penpotKeyPatch;
  }
  saveSettings({
    baseUrl: typeof b?.baseUrl === 'string' ? b.baseUrl.trim() : undefined,
    apiKey: typeof b?.apiKey === 'string' ? b.apiKey.trim() : undefined,
    model: typeof b?.model === 'string' ? b.model.trim() : undefined,
    opencodeUrl: typeof b?.opencodeUrl === 'string' ? b.opencodeUrl.trim() : undefined,
    opencodeBin: typeof b?.opencodeBin === 'string' ? b.opencodeBin.trim() : undefined,
    ragflowBaseUrl: typeof b?.ragflowBaseUrl === 'string' ? b.ragflowBaseUrl.trim() : undefined,
    ragflowApiKey: typeof b?.ragflowApiKey === 'string' ? b.ragflowApiKey.trim() : undefined,
    ragflowEnabledKbs: Array.isArray(b?.ragflowEnabledKbs) ? b.ragflowEnabledKbs.map(String) : undefined,
    mattermostUrl: typeof b?.mattermostUrl === 'string' ? b.mattermostUrl.trim() : undefined,
    mattermostToken: typeof b?.mattermostToken === 'string' ? b.mattermostToken.trim() : undefined,
    mattermostClientId: typeof b?.mattermostClientId === 'string' ? b.mattermostClientId.trim() : undefined,
    mattermostClientSecret: typeof b?.mattermostClientSecret === 'string' ? b.mattermostClientSecret.trim() : undefined,
    mattermostBridgeEnabled: typeof b?.mattermostBridgeEnabled === 'boolean' ? b.mattermostBridgeEnabled : undefined,
    mattermostAutoReplyPolicy: ['off', 'all', 'allowlist', 'keywords'].includes(String(b?.mattermostAutoReplyPolicy ?? ''))
      ? (String(b.mattermostAutoReplyPolicy) as 'off' | 'all' | 'allowlist' | 'keywords')
      : undefined,
    mattermostAutoReplyPersona: typeof b?.mattermostAutoReplyPersona === 'string' ? b.mattermostAutoReplyPersona : undefined,
    mattermostAutoReplyAllowList: typeof b?.mattermostAutoReplyAllowList === 'string' ? b.mattermostAutoReplyAllowList : undefined,
    mattermostAutoReplyKeywords: typeof b?.mattermostAutoReplyKeywords === 'string' ? b.mattermostAutoReplyKeywords : undefined,
    seafileUrl: typeof b?.seafileUrl === 'string' ? b.seafileUrl.trim() : undefined,
    seafileUsername: typeof b?.seafileUsername === 'string' ? b.seafileUsername.trim() : undefined,
    seafilePassword: typeof b?.seafilePassword === 'string' ? b.seafilePassword : undefined,
    seafileMappings: Array.isArray(b?.seafileMappings)
      ? b.seafileMappings
          .filter((m: any) => m && typeof m === 'object')
          .map((m: any, i: number) => ({
            id: String(m.id ?? `mp_${i}_${Date.now().toString(36)}`),
            repo: String(m.repo ?? '').trim(),
            path: String(m.path ?? '').trim(),
            dataset: String(m.dataset ?? '').trim(),
          }))
          .filter((m: any) => m.repo && m.dataset)
      : undefined,
    seafileSyncEnabled: typeof b?.seafileSyncEnabled === 'boolean' ? b.seafileSyncEnabled : undefined,
    seafileSyncMinutes: Number.isFinite(Number(b?.seafileSyncMinutes))
      ? Math.min(1440, Math.max(1, Math.round(Number(b.seafileSyncMinutes))))
      : undefined,
    seafileIncludeExts: typeof b?.seafileIncludeExts === 'string' ? b.seafileIncludeExts : undefined,
    seafileMaxFileMb: Number.isFinite(Number(b?.seafileMaxFileMb))
      ? Math.min(10240, Math.max(1, Math.round(Number(b.seafileMaxFileMb))))
      : undefined,
    seafileDedupByHash: typeof b?.seafileDedupByHash === 'boolean' ? b.seafileDedupByHash : undefined,
    mattermostChannelId: typeof b?.mattermostChannelId === 'string' ? b.mattermostChannelId.trim() : undefined,
    mattermostChannelName: typeof b?.mattermostChannelName === 'string' ? b.mattermostChannelName.trim() : undefined,
    gitCredentialUsername: typeof b?.gitCredentialUsername === 'string' ? b.gitCredentialUsername.trim() : undefined,
    gitCredentialToken: typeof b?.gitCredentialToken === 'string' ? b.gitCredentialToken.trim() : undefined,
    sbotCenterUrl: typeof b?.sbotCenterUrl === 'string' ? b.sbotCenterUrl.trim() : undefined,
    sbotSharedSkills: Array.isArray(b?.sbotSharedSkills) ? b.sbotSharedSkills.map(String) : undefined,
    browserEnabled: typeof b?.browserEnabled === 'boolean' ? b.browserEnabled : undefined,
    browserMcpCommand: typeof b?.browserMcpCommand === 'string' ? b.browserMcpCommand.trim() : undefined,
    browserMcpDir: typeof b?.browserMcpDir === 'string' ? b.browserMcpDir.trim() : undefined,
    browserPath: typeof b?.browserPath === 'string' ? b.browserPath.trim() : undefined,
    gitlabBaseUrl: typeof b?.gitlabBaseUrl === 'string' ? b.gitlabBaseUrl.trim() : undefined,
    gitlabToken: typeof b?.gitlabToken === 'string' ? b.gitlabToken.trim() : undefined,
    jmeterEnabled: typeof b?.jmeterEnabled === 'boolean' ? b.jmeterEnabled : undefined,
    jmeterPath: typeof b?.jmeterPath === 'string' ? b.jmeterPath.trim() : undefined,
    jmeterJavaHome: typeof b?.jmeterJavaHome === 'string' ? b.jmeterJavaHome.trim() : undefined,
    penpotEnabled: typeof b?.penpotEnabled === 'boolean' ? b.penpotEnabled : undefined,
    penpotUrl: penpotUrlPatch,
    // Key 留空表示保持原值；只有明确传入非空字符串才替换
    penpotMcpKey: penpotKeyPatch,
    tlsExceptions: tlsExceptionsPatch,
    pluginMarketUrl: typeof b?.pluginMarketUrl === 'string'
      ? (b.pluginMarketUrl.trim() || DEFAULT_PLUGIN_MARKET_URL)
      : undefined,
    modelMaxConcurrency: Number.isFinite(Number(b?.modelMaxConcurrency))
      ? Math.min(32, Math.max(1, Math.round(Number(b.modelMaxConcurrency))))
      : undefined,
    modelPerModelConcurrency: Number.isFinite(Number(b?.modelPerModelConcurrency))
      ? Math.min(16, Math.max(1, Math.round(Number(b.modelPerModelConcurrency))))
      : undefined,
  });
  if (b?.modelMaxConcurrency !== undefined || b?.modelPerModelConcurrency !== undefined) {
    notifyModelSchedulerChange();
  }
  if (b?.browserEnabled !== undefined || b?.browserMcpCommand !== undefined || b?.browserMcpDir !== undefined || b?.browserPath !== undefined) {
    restartSidecar();
    ensureBrowserMcpStarted();
  }
  if (b?.jmeterEnabled !== undefined || b?.jmeterPath !== undefined || b?.jmeterJavaHome !== undefined) {
    // JMeter 配置变化后重启执行引擎，让智能体拿到最新的 JMeter MCP 工具与路径
    restartSidecar();
  }
  if (b?.penpotEnabled !== undefined || b?.penpotUrl !== undefined || (typeof b?.penpotMcpKey === 'string' && b.penpotMcpKey.trim()) || b?.tlsExceptions !== undefined) {
    // Penpot / HTTPS 受信站点配置变化后立即写入执行引擎配置并重启，让智能体拿到最新的 Penpot MCP 工具与证书信任配置
    refreshConfig();
    restartSidecar();
  }
  if (b?.sbotCenterUrl !== undefined) {
    // 技术组件中心地址改了：立即按新地址拉一次公告
    triggerNoticeSyncSoon();
  }
  // RAGFlow 配置变了：重写引擎配置，让 kb_search 工具按新地址/密钥生效
  if (b?.ragflowBaseUrl !== undefined || b?.ragflowApiKey !== undefined || b?.ragflowEnabledKbs !== undefined) {
    refreshConfig();
  }
  if (
    b?.mattermostUrl !== undefined ||
    b?.mattermostBridgeEnabled !== undefined ||
    b?.mattermostAutoReplyPolicy !== undefined ||
    b?.mattermostAutoReplyPersona !== undefined ||
    b?.mattermostAutoReplyAllowList !== undefined ||
    b?.mattermostAutoReplyKeywords !== undefined
  ) {
    refreshMattermostBridge();
  }
  if (
    b?.mattermostUrl !== undefined ||
    b?.mattermostToken !== undefined ||
    b?.mattermostClientId !== undefined ||
    b?.mattermostClientSecret !== undefined
  ) {
    // Mattermost 配置变化后立即重写引擎配置并重启，让智能体拿到最新的 Mattermost MCP 凭据/工具
    try { refreshConfig(); } catch { /* ignore */ }
    restartSidecar();
  }
  if (
    b?.seafileUrl !== undefined ||
    b?.seafileUsername !== undefined ||
    b?.seafilePassword !== undefined ||
    b?.seafileMappings !== undefined ||
    b?.seafileSyncEnabled !== undefined ||
    b?.seafileSyncMinutes !== undefined ||
    b?.seafileIncludeExts !== undefined ||
    b?.seafileMaxFileMb !== undefined ||
    b?.seafileDedupByHash !== undefined
  ) {
    refreshSeafileSync();
  }
  resetBinaryCache();
  return c.json({ data: settingsForClient() });
});

/** 测试 Penpot MCP 连接（先验证 MCP 服务和工具列表，再用只读 execute_code 探测设计文件会话；不修改设计文件） */
app.post('/api/penpot/test', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const result = await testPenpotMcpConnection({
    url: typeof b?.url === 'string' ? b.url : undefined,
    key: typeof b?.key === 'string' && b.key.trim() ? b.key.trim() : undefined,
  });
  return c.json({ data: result });
});

/** 最近一次 Penpot 连接检测快照（设置页 / 连接拓扑共用） */
app.get('/api/penpot/status', (c) => c.json({ data: penpotStatusSnapshot() }));

/* ---------- 定时任务（定时发送 Mattermost 频道消息等） ---------- */
app.get('/api/scheduled-jobs', (c) => c.json({ data: listScheduledJobs() }));

app.post('/api/scheduled-jobs/parse-time', async (c) => {
  try {
    const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const when = String((b as any)?.when ?? '');
    const at = parseScheduleTime(when);
    return c.json({ data: { when, at, text: new Date(at).toLocaleString('zh-CN', { hour12: false }) } });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

app.post('/api/scheduled-jobs', async (c) => {
  try {
    const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const data = await createScheduledJob((b ?? {}) as any);
    return c.json({ data }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

app.delete('/api/scheduled-jobs/:id', (c) => {
  const data = cancelScheduledJob(c.req.param('id'));
  if (!data) return c.json({ error: '定时任务不存在' }, 404);
  return c.json({ data });
});

/* ---------- 插件模式（声明式插件包） ---------- */
app.get('/api/plugins', (c) => c.json({ data: listPluginSummaries() }));

/** 下载示例插件包，便于快速了解 plugin.json / 智能体模板 / 技能 / 提示词格式 */
app.get('/api/plugins/sample', (c) => {
  const buf = samplePluginZip();
  const body = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  return c.body(body, 200, {
    'content-type': 'application/zip',
    'content-disposition': 'attachment; filename="sbot-plugin-example.zip"',
  });
});

/** 上传并安装/升级插件包：支持 multipart 文件或 JSON { base64 } */
app.post('/api/plugins/install', async (c) => {
  try {
    let buffer: Buffer | null = null;
    const ct = c.req.header('content-type') ?? '';
    if (ct.includes('multipart/form-data')) {
      const body = await c.req.parseBody({ all: true }) as Record<string, unknown>;
      const raw = body.file ?? body.plugin ?? Object.values(body)[0];
      const file = Array.isArray(raw) ? raw[0] : raw;
      if (
        file
        && typeof file === 'object'
        && typeof (file as File).arrayBuffer === 'function'
      ) {
        buffer = Buffer.from(await (file as File).arrayBuffer());
      }
    } else {
      const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
      const base64 = String((b as { base64?: string })?.base64 ?? '');
      if (base64) buffer = Buffer.from(base64, 'base64');
    }
    if (!buffer || !buffer.length) return c.json({ error: '没有收到插件包文件' }, 400);
    const data = installPluginFromZip(buffer);
    topologyCache = null;
    return c.json({ data }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 保存插件配置 / 启用停用 */
app.patch('/api/plugins/:id/config', async (c) => {
  try {
    const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const data = savePluginConfig(c.req.param('id'), {
      enabled: typeof (b as any)?.enabled === 'boolean' ? (b as any).enabled : undefined,
      values: (b as any)?.values && typeof (b as any).values === 'object' ? (b as any).values : undefined,
    });
    topologyCache = null;
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 卸载插件（删除插件自带智能体、技能与插件文件） */
app.delete('/api/plugins/:id', (c) => {
  try {
    const data = uninstallPluginById(c.req.param('id'));
    topologyCache = null;
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 测试插件：校验必填配置与 MCP 声明，并探测远程 MCP 入口 */
app.post('/api/plugins/:id/test', async (c) => {
  const data = await testPluginById(c.req.param('id'));
  return c.json({ data });
});

/** 共享本地插件到技术组件中心插件库（其他客户端可在插件市场看到） */
app.post('/api/plugins/:id/share', async (c) => {
  const data = await sharePluginToCenter(c.req.param('id'));
  return c.json({ data });
});

/* ---------- 插件市场（客户端插件面板） ---------- */
app.get('/api/plugin-market/list', async (c) => c.json({ data: await fetchPluginMarket() }));

app.post('/api/plugin-market/install', async (c) => {
  try {
    const b = await c.req.json().catch(() => ({} as Record<string, unknown>));
    const id = String((b as { id?: string })?.id ?? '').trim();
    const data = await installPluginFromMarket(id);
    topologyCache = null;
    return c.json({ data }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 浏览器离线包 / 本机浏览器检测（设置页给出可选项） */
app.get('/api/browser/info', (c) => c.json({ data: browserToolkitInfo() }));

/** 在资源管理器里打开离线包目录 */
app.post('/api/browser/open-dir', (c) => c.json({ data: { ok: openBrowserDir() } }));

/** 设置页「检测 JMeter」：传入当前表单里的路径/Java 路径，调用 jmeter --version 验证 */
app.post('/api/jmeter/check', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const s = getSettings();
  const path = String(b?.path ?? s.jmeterPath ?? '').trim();
  const javaHome = String(b?.javaHome ?? s.jmeterJavaHome ?? '').trim();
  const result = await checkJmeter(path, javaHome);
  return c.json({ data: result });
});

/* ---------- 浏览器离线包（按需解压） ---------- */

app.get('/api/browser/kit/status', (c) => c.json({ data: browserKitStatus() }));

app.get('/api/browser/kit/install/status', (c) => c.json({ data: browserKitInstallState() }));

app.post('/api/browser/kit/install', (c) => {
  const r = installBrowserKit(() => {
    refreshConfig();
    restartSidecar();
  });
  if (!r.ok) return c.json({ error: r.error ?? '安装失败', data: r.status }, 500);
  return c.json({ data: { status: r.status, install: r.state } }, r.started ? 202 : 200);
});

/* ---------- Office 工具（docx/pptx，不用 LibreOffice 渲染） ---------- */

app.get('/api/office/status', (c) => c.json({ data: officeStatus() }));

app.get('/api/office/engine-plugins', async (c) => c.json({ data: await listEnginePlugins() }));

app.get('/api/office/install/status', (c) => c.json({ data: officeInstallState() }));

app.post('/api/office/install', (c) => {
  const result = installOffice(() => {
    // 安装完成后再把插件注册给引擎并重启，避免装到一半就把引擎拉起来
    refreshConfig();
    restartSidecar();
  });
  if (!result.ok) return c.json({ error: result.error ?? '安装失败', data: result.status }, 500);
  return c.json({ data: { status: result.status, install: result.state } }, result.started ? 202 : 200);
});

app.post('/api/office/disable', (c) => {
  saveSettings({ officeEnabled: false });
  refreshConfig();
  restartSidecar();
  return c.json({ data: officeStatus() });
});

/* ---------- 网络监控（pktmon，需管理员授权） ---------- */

app.get('/api/network/status', (c) => c.json({ data: netStatus() }));

app.post('/api/network/start', async (c) => {
  const r = await startCapture();
  if (!r.ok) return c.json({ error: r.error ?? '抓包启动失败', data: r.status }, 500);
  return c.json({ data: r.status });
});

app.post('/api/network/stop', async (c) => c.json({ data: await stopCapture() }));

app.post('/api/network/clear', (c) => {
  clearPackets();
  return c.json({ data: netStatus() });
});

app.get('/api/network/packets', (c) => {
  const after = Number(c.req.query('after') ?? 0) || 0;
  const limit = Number(c.req.query('limit') ?? 200) || 200;
  return c.json({ data: listPackets(after, limit) });
});

app.get('/api/network/packets/:id', (c) => {
  const detail = packetDetail(Number(c.req.param('id')));
  if (!detail) return c.json({ error: '报文不存在或已被清空' }, 404);
  return c.json({ data: detail });
});

/* ---------- SSH 终端（Windows 上智能体做不了交互式登录，给用户开个真实终端） ---------- */

app.get('/api/ssh/status', (c) => {
  let available = false;
  let version = '';
  try {
    const r = spawnSync('ssh', ['-V'], { encoding: 'utf8' });
    version = `${r.stderr || ''}${r.stdout || ''}`.trim();
    available = r.status === 0 || !!version;
  } catch { /* ignore */ }
  if (!available) {
    try {
      spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ssh'], { stdio: 'ignore' });
      available = true;
    } catch { /* ignore */ }
  }
  let keys: string[] = [];
  try {
    const dir = join(homedir(), '.ssh');
    if (existsSync(dir)) {
      keys = readdirSync(dir)
        .filter((n) => /^id_[^/\\]+$/.test(n) && !n.endsWith('.pub'))
        .map((n) => join(dir, n));
    }
  } catch { /* ignore */ }
  return c.json({ data: { available, version, keys } });
});

/* ---------- 服务器维护（保存的服务器 + 私钥） ---------- */

const sbotDataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const sshKeyDir = join(sbotDataDir, 'ssh-keys');

function saveSshKey(name: string, content: string): { path: string; name: string } {
  const text = String(content ?? '');
  if (!text.trim()) throw new Error('私钥内容为空');
  if (text.length > 200_000) throw new Error('私钥文件过大');
  if (!/PRIVATE KEY/.test(text)) throw new Error('不是有效的私钥文件（缺少 PRIVATE KEY）');
  mkdirSync(sshKeyDir, { recursive: true });
  const safe = String(name || 'key.pem').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'key.pem';
  const file = join(sshKeyDir, `${Date.now().toString(36)}_${safe}`);
  writeFileSync(file, text, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* ignore */ }
  return { path: file, name: safe };
}

function validServerInput(b: any): { host: string; port: number; username: string } | { error: string } {
  const host = String(b?.host ?? '').trim();
  const username = String(b?.username ?? '').trim();
  const port = Number(b?.port ?? 22);
  if (!/^[A-Za-z0-9._:-]+$/.test(host)) return { error: '服务器地址不合法（只支持 IP / 域名）' };
  if (username && !/^[A-Za-z0-9._-]+$/.test(username)) return { error: '用户名不合法' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { error: '端口不合法' };
  return { host, port, username };
}

function validServerAgentId(raw: unknown): string | { error: string } {
  const id = typeof raw === 'string' ? raw.trim() : '';
  if (!id) return '';
  if (!getAgent(id)) return { error: '关联智能体不存在' };
  return id;
}

app.get('/api/servers', (c) => c.json({ data: listServers() }));

app.post('/api/servers', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const v = validServerInput(b);
  if ('error' in v) return c.json({ error: v.error }, 400);
  const agentV = validServerAgentId(b?.agentId);
  if (typeof agentV !== 'string') return c.json({ error: agentV.error }, 400);
  let keyPath = '';
  let keyName = '';
  if (typeof b?.keyContent === 'string' && b.keyContent.trim()) {
    try {
      const k = saveSshKey(String(b?.keyName ?? 'key.pem'), b.keyContent);
      keyPath = k.path;
      keyName = k.name;
    } catch (e) {
      return c.json({ error: String((e as Error).message ?? e) }, 400);
    }
  }
  const server = createServer({
    name: String(b?.name ?? '').trim() || v.host,
    host: v.host,
    port: v.port,
    username: v.username,
    keyPath,
    keyName,
    keyGenerated: false,
    password: typeof b?.password === 'string' ? b.password : undefined,
    passphrase: typeof b?.passphrase === 'string' ? b.passphrase : undefined,
    agentId: agentV,
    note: String(b?.note ?? ''),
  });
  return c.json({ data: server }, 201);
});

app.patch('/api/servers/:id', async (c) => {
  const id = c.req.param('id');
  const old = getServer(id);
  if (!old) return c.json({ error: '服务器不存在' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const v = validServerInput({ host: b?.host ?? old.host, port: b?.port ?? old.port, username: b?.username ?? old.username });
  if ('error' in v) return c.json({ error: v.error }, 400);

  let keyPath: string | undefined;
  let keyName: string | undefined;
  if (typeof b?.keyContent === 'string' && b.keyContent.trim()) {
    try {
      const k = saveSshKey(String(b?.keyName ?? 'key.pem'), b.keyContent);
      keyPath = k.path;
      keyName = k.name;
    } catch (e) {
      return c.json({ error: String((e as Error).message ?? e) }, 400);
    }
  } else if (b?.clearKey === true) {
    keyPath = '';
    keyName = '';
  }
  let agentId: string | undefined;
  if (b?.agentId !== undefined) {
    const av = validServerAgentId(b.agentId);
    if (typeof av !== 'string') return c.json({ error: av.error }, 400);
    agentId = av;
  }

  updateServer(id, {
    name: typeof b?.name === 'string' ? b.name.trim() || v.host : undefined,
    host: v.host,
    port: v.port,
    username: v.username,
    note: typeof b?.note === 'string' ? b.note : undefined,
    keyPath,
    keyName,
    keyGenerated: keyPath !== undefined ? false : undefined,
    password: b?.clearPassword === true ? '' : typeof b?.password === 'string' && b.password ? b.password : undefined,
    passphrase: b?.clearPassphrase === true ? '' : typeof b?.passphrase === 'string' && b.passphrase ? b.passphrase : undefined,
    agentId,
  });
  if (keyPath && old.keyPath && old.keyPath !== keyPath && old.keyPath.startsWith(sshKeyDir)) {
    try { unlinkSync(old.keyPath); } catch { /* ignore */ }
  }
  return c.json({ data: getServer(id) });
});

app.delete('/api/servers/:id', (c) => {
  const id = c.req.param('id');
  const old = getServer(id);
  if (!old) return c.json({ error: '服务器不存在' }, 404);
  deleteServer(id);
  closeTerminalSessionsForServer(id, '服务器已删除');
  if (old.keyPath && old.keyPath.startsWith(sshKeyDir)) {
    try { unlinkSync(old.keyPath); } catch { /* ignore */ }
  }
  return c.json({ data: true });
});

/**
 * 只有密码的服务器：用密码登录一次，自动生成密钥对并把公钥写进 authorized_keys，
 * 这样智能体就能用私钥非交互连接（密码不会交给模型）。
 */
async function installAgentKeyForServer(id: string): Promise<{ ok: true; server: NonNullable<ReturnType<typeof getServer>> } | { ok: false; status: number; error: string }> {
  const server = getServer(id);
  if (!server) return { ok: false, status: 404, error: '服务器不存在' };
  const creds = getServerCredentials(id);
  if (!creds.password && !server.keyPath) {
    return { ok: false, status: 400, error: '需要先保存密码或私钥，才能给智能体配置密钥' };
  }

  const pair = generateAgentKeyPair();
  const pub = pair.publicKey.replace(/'/g, '');
  const command = [
    'mkdir -p ~/.ssh',
    'chmod 700 ~/.ssh',
    'touch ~/.ssh/authorized_keys',
    'chmod 600 ~/.ssh/authorized_keys',
    `grep -qF '${pub}' ~/.ssh/authorized_keys 2>/dev/null || printf '%s\\n' '${pub}' >> ~/.ssh/authorized_keys`,
  ].join(' && ');

  const installed = await runSshCommand(
    {
      host: server.host,
      port: server.port,
      username: server.username,
      password: creds.password,
      privateKeyPath: server.keyPath || undefined,
      passphrase: creds.passphrase,
    },
    command,
  );
  if (!installed.ok) {
    return { ok: false, status: 502, error: '写入公钥失败：' + (installed.error || installed.output || '未知错误') };
  }

  mkdirSync(sshKeyDir, { recursive: true });
  const file = join(sshKeyDir, `${Date.now().toString(36)}_${server.host}_agent_ed25519`);
  writeFileSync(file, pair.privateKey, { mode: 0o600 });
  try { chmodSync(file, 0o600); } catch { /* ignore */ }

  const check = await testSshConnection({
    host: server.host,
    port: server.port,
    username: server.username,
    privateKeyPath: file,
  });
  if (!check.ok) {
    try { unlinkSync(file); } catch { /* ignore */ }
    return { ok: false, status: 502, error: '公钥已写入，但用新私钥连接失败：' + (check.error || '未知错误') };
  }

  updateServer(id, { keyPath: file, keyName: `${server.host}_agent_ed25519`, keyGenerated: true });
  return { ok: true, server: getServer(id)! };
}

app.post('/api/servers/:id/agent-key', async (c) => {
  const result = await installAgentKeyForServer(c.req.param('id'));
  if (!result.ok) return c.json({ error: result.error }, result.status as any);
  return c.json({ data: result.server });
});

app.post('/api/ssh/test', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const serverId = String(b?.serverId ?? '').trim();
  let host = String(b?.host ?? '').trim();
  let user = String(b?.user ?? '').trim();
  let port = Number(b?.port ?? 22);
  let password = typeof b?.password === 'string' ? b.password : '';
  let passphrase = typeof b?.passphrase === 'string' ? b.passphrase : '';
  let keyPath = typeof b?.keyPath === 'string' ? b.keyPath : '';
  const keyContent = typeof b?.keyContent === 'string' ? String(b.keyContent) : '';

  if (serverId) {
    const saved = getServer(serverId);
    if (!saved) return c.json({ error: '服务器不存在' }, 404);
    const creds = getServerCredentials(serverId);
    if (!host) host = saved.host;
    if (!user) user = saved.username;
    if (!b?.port) port = saved.port;
    if (!password) password = creds.password;
    if (!passphrase) passphrase = creds.passphrase;
    if (!keyPath) keyPath = saved.keyPath;
  }
  if (!/^[A-Za-z0-9._:-]+$/.test(host)) return c.json({ error: '主机地址不合法（只支持 IP / 域名）' }, 400);
  if (user && !/^[A-Za-z0-9._-]+$/.test(user)) return c.json({ error: '用户名不合法' }, 400);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return c.json({ error: '端口不合法' }, 400);
  if (!keyContent && keyPath && !existsSync(keyPath)) return c.json({ error: '密钥文件不存在' }, 400);

  const result = await testSshConnection({
    host,
    port,
    username: user,
    password,
    privateKeyContent: keyContent || undefined,
    privateKeyPath: keyContent ? undefined : keyPath,
    passphrase,
  });
  return c.json({ data: result }, result.ok ? 200 : 400);
});

/* ---------- 服务器维护：页面内嵌 SSH 终端（xterm.js + ssh2） ---------- */

function serverConnectionOperator(c: any): string {
  const uid = String(c.req.header('x-sbot-user') ?? '').trim();
  if (uid) {
    const human = getHuman(uid);
    if (human?.name) return human.name;
  }
  return '本机用户';
}

app.get('/api/servers/:id/connections', (c) => {
  const id = c.req.param('id');
  if (!getServer(id)) return c.json({ error: '服务器不存在' }, 404);
  const limit = Number(c.req.query('limit')) || 100;
  return c.json({ data: listServerConnections(id, limit) });
});

app.get('/api/servers/:id/connections/:cid', (c) => {
  const id = c.req.param('id');
  if (!getServer(id)) return c.json({ error: '服务器不存在' }, 404);
  const detail = getServerConnectionDetail(id, c.req.param('cid'));
  if (!detail) return c.json({ error: '连接记录不存在' }, 404);
  return c.json({ data: detail });
});

app.post('/api/servers/:id/terminal', async (c) => {
  const id = c.req.param('id');
  const b = await c.req.json().catch(() => ({} as any));
  try {
    const info = await createTerminalSession(id, b?.cols, b?.rows, serverConnectionOperator(c));
    return c.json({ data: info }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

app.get('/api/servers/:id/terminal/:sid/stream', (c) => {
  const serverId = c.req.param('id');
  const sid = c.req.param('sid');
  const info = getTerminalSessionInfo(sid, serverId);
  if (!info) return c.json({ error: '终端会话不存在或已关闭' }, 404);
  return streamSSE(c, async (stream) => {
    let finished = false;
    let ping: NodeJS.Timeout | null = null;
    let unsubscribe: () => void = () => { /* noop */ };
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => { resolveDone = resolve; });
    let chain: Promise<void> = Promise.resolve();
    const sendEvent = (event: string, data: unknown) => {
      chain = chain.then(() => stream.writeSSE({ event, data: JSON.stringify(data) })).catch(() => { /* 连接已断开 */ });
      return chain;
    };
    const cleanup = () => {
      if (ping) { clearInterval(ping); ping = null; }
      try { unsubscribe(); } catch { /* ignore */ }
    };
    const finish = (reason: string) => {
      if (finished) return;
      finished = true;
      cleanup();
      void sendEvent('close', { reason }).finally(() => resolveDone());
    };

    await sendEvent('ready', info);
    if (!finished) {
      unsubscribe = subscribeTerminal(sid, (chunk) => {
        if (!finished) void sendEvent('data', { b64: chunk.toString('base64') });
      }, (reason) => { finish(reason); });
      if (!getTerminalSessionInfo(sid, serverId)) {
        finish('终端会话不存在或已关闭');
      } else {
        ping = setInterval(() => { if (!finished) void sendEvent('ping', {}); }, 15000);
        ping.unref?.();
      }
    }
    stream.onAbort(() => {
      if (finished) return;
      finished = true;
      cleanup();
      closeTerminalSession(sid, '页面已断开');
      resolveDone();
    });
    await done;
    cleanup();
    await chain.catch(() => { /* ignore */ });
  });
});

app.post('/api/servers/:id/terminal/:sid/input', async (c) => {
  const serverId = c.req.param('id');
  const sid = c.req.param('sid');
  if (!getTerminalSessionInfo(sid, serverId)) return c.json({ error: '终端会话不存在或已关闭' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const data = typeof b?.data === 'string' ? b.data : '';
  const source = b?.source === 'ai' ? 'ai' : 'keyboard';
  const ok = writeTerminalInput(sid, data, source);
  if (!ok) return c.json({ error: '写入终端失败，会话可能已断开' }, 404);
  return c.json({ data: { ok: true } });
});

app.post('/api/servers/:id/terminal/:sid/resize', async (c) => {
  const serverId = c.req.param('id');
  const sid = c.req.param('sid');
  if (!getTerminalSessionInfo(sid, serverId)) return c.json({ error: '终端会话不存在或已关闭' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const ok = resizeTerminalSession(sid, b?.cols, b?.rows);
  if (!ok) return c.json({ error: '调整终端大小失败' }, 404);
  return c.json({ data: { ok: true } });
});

app.delete('/api/servers/:id/terminal/:sid', (c) => {
  const sid = c.req.param('sid');
  const serverId = c.req.param('id');
  if (!getTerminalSessionInfo(sid, serverId)) return c.json({ error: '终端会话不存在或已关闭' }, 404);
  closeTerminalSession(sid, '用户关闭终端');
  return c.json({ data: { ok: true } });
});

/* ---------- 内嵌终端 AI 指令：自然语言 → 生成命令预览 → 用户确认后执行 ---------- */

type TerminalAiRisk = 'low' | 'medium' | 'high';
interface TerminalAiPlan {
  command: string;
  explanation: string;
  riskLevel: TerminalAiRisk;
  warning?: string;
}

const TERMINAL_AI_SYSTEM_PROMPT = [
  '你是 S-BOT 的远程服务器终端操作助手。根据用户用自然语言提出的需求，以及最近一段终端输出，生成一条可以直接写入交互式终端的 shell 命令。',
  '只输出一个 JSON 对象（不要 markdown 代码块、不要任何额外文字），格式：',
  '{"command":"要执行的命令","explanation":"一句话说明这条命令做什么","riskLevel":"low|medium|high","warning":"可选风险提示"}',
  '要求：',
  '1. command 只写一条命令；确实需要连续多个步骤时用 && 连接，或写成非交互式命令序列；不要使用会进入全屏或等待输入的交互命令（如 vim、nano、top、less、more、man、交互式 passwd、需要确认的 apt/yum 交互），必要时使用 -y、--no-pager 等非交互参数。',
  '2. 只读查询（ls/cat/tail/head/df/du/ps/systemctl status/journalctl/docker ps 等）标记 low；修改文件/配置、启动停止或重启服务、安装卸载软件、kill 进程等标记 medium；删除或覆盖大量文件、磁盘分区、用户权限、防火墙、网络、关机重启等危险操作标记 high。',
  '3. 不确定目标路径、服务名或环境时不要猜：command 返回空字符串，在 explanation 中说明需要用户补充什么信息。',
  '4. 不要编造不存在的路径或命令；不要输出任何密码或密钥，也不要把用户提到的密码/Token 写进命令。',
  '5. 结合最近终端输出理解上下文（例如用户说“继续”“看下这个报错”时参考最近输出）；不要在回复中复述最近输出里的敏感信息。',
  '6. explanation 和 warning 使用中文。',
].join('\n');

function redactTerminalContextForModel(text: string): string {
  return String(text ?? '')
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[私钥内容已脱敏]')
    .replace(/((?:password|passwd|pwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*)\S+/gi, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1***')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1***:***@')
    .replace(/((?:密码|口令)\s*[:：=]\s*)\S+/g, '$1***');
}

function normalizeTerminalRisk(value: unknown): TerminalAiRisk {
  const v = String(value ?? '').trim().toLowerCase();
  if (v === 'high' || v === '高' || v === '高风险') return 'high';
  if (v === 'medium' || v === '中' || v === '中风险') return 'medium';
  return 'low';
}

function ruleRiskOfTerminalCommand(command: string): TerminalAiRisk {
  const s = String(command ?? '');
  if (!s.trim()) return 'low';
  // 高危：递归删除、磁盘/分区、关机重启、用户/权限/防火墙/关键配置覆盖等
  if (/(^|[;&|]\s*)(?:sudo\s+)?(?:rm\s+-[^\s]*[rRfF]|rm\s+-[rR]\s+-[fF]|rm\s+-[fF]\s+-[rR]|shutdown|reboot|poweroff|halt|init\s+[06]|mkfs(?:\.[a-z0-9]+)?|fdisk|parted|wipefs|dd\s+|userdel|groupdel|visudo|iptables\s+-F|nft\s+flush|ufw\s+disable|crontab\s+-r)\b/i.test(s)) return 'high';
  if (/(^|[;&|]\s*)(?:sudo\s+)?(?:chmod\s+-R\s+[0-7]*7|chown\s+-R\s+root|>\s*\/(?:etc|boot|usr|bin|sbin|lib|dev|var\/lib)\/)/i.test(s)) return 'high';
  // 中危：修改文件、服务启停、安装卸载、kill、重定向写入等（排除 >/dev/null 和 2>&1）
  if (/(^|[;&|]\s*)(?:sudo\s+)?(?:mv|cp|rm|chmod|chown|tee|truncate|kill|pkill|killall)\b/i.test(s)) return 'medium';
  if (/(^|[;&|]\s*)(?:sudo\s+)?(?:systemctl\s+(?:restart|stop|start|reload|enable|disable|mask)|service\s+\S+\s+(?:restart|stop|start|reload)|docker\s+(?:rm|rmi|stop|restart|kill|compose\s+(?:down|up|restart))|kubectl\s+(?:delete|apply|scale|rollout|drain|cordon)|apt(?:-get)?\s+(?:install|remove|purge|upgrade|dist-upgrade)|yum\s+(?:install|remove|update|upgrade)|dnf\s+(?:install|remove|update|upgrade)|pip\s+install|npm\s+install)\b/i.test(s)) return 'medium';
  if (/(^|[^0-9&])>>?\s*(?!\/dev\/null\b|&)/.test(s)) return 'medium';
  if (/(?:curl|wget)\b[^\n|]*\|\s*(?:ba)?sh\b/i.test(s)) return 'medium';
  if (/sed\s+-i\b/i.test(s)) return 'medium';
  return 'low';
}

function maxTerminalRisk(a: TerminalAiRisk, b: TerminalAiRisk): TerminalAiRisk {
  const order: Record<TerminalAiRisk, number> = { low: 0, medium: 1, high: 2 };
  return order[a] >= order[b] ? a : b;
}

function parseTerminalAiPlan(raw: string): TerminalAiPlan | null {
  let text = String(raw ?? '').trim();
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) text = fence[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let obj: any;
  try {
    obj = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
  const command = String(obj?.command ?? '').trim().replace(/^\$\s+/, '').slice(0, 4000);
  const explanation = String(obj?.explanation ?? '').trim().slice(0, 500);
  const warning = String(obj?.warning ?? '').trim().slice(0, 300);
  const modelRisk = normalizeTerminalRisk(obj?.riskLevel ?? obj?.risk);
  const riskLevel = maxTerminalRisk(modelRisk, ruleRiskOfTerminalCommand(command));
  return {
    command,
    explanation,
    riskLevel,
    ...(warning ? { warning } : {}),
  };
}

app.post('/api/servers/:id/terminal/:sid/ai-command', async (c) => {
  const serverId = c.req.param('id');
  const sid = c.req.param('sid');
  const info = getTerminalSessionInfo(sid, serverId);
  if (!info) return c.json({ error: '终端会话不存在或已关闭，请先重新打开终端' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const instruction = String(b?.instruction ?? '').trim().slice(0, 2000);
  if (!instruction) return c.json({ error: '请输入要执行的指令' }, 400);
  const recent = redactTerminalContextForModel(getTerminalRecentOutput(sid, 12000));
  try {
    const raw = await coachReply(
      TERMINAL_AI_SYSTEM_PROMPT,
      [{
        role: 'user',
        content: [
          `目标服务器：${info.username}@${info.host}:${info.port}`,
          `最近终端输出（已脱敏并截断，仅作上下文参考）：`,
          recent || '（暂无输出）',
          '',
          `用户指令：${instruction}`,
        ].join('\n'),
      }],
      { temperature: 0.1, maxTokens: 800 },
    );
    const plan = parseTerminalAiPlan(raw);
    if (!plan) return c.json({ error: '模型返回的内容不是合法的命令格式，请重试或换一种说法' }, 502);
    if (!plan.command) return c.json({ error: plan.explanation || '模型没有生成可执行的命令，请补充更明确的目标（路径、服务名等）' }, 422);
    return c.json({ data: plan });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 502);
  }
});

app.post('/api/opencode/install', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const url = String(b?.url ?? '').trim() || getSettings().opencodeUrl || DEFAULT_OPENCODE_URL;
  const result = await installFromZip(url);
  if (result.ok) saveSettings({ opencodeUrl: url });
  return c.json({ ...result, status: getOpencodeStatus() }, result.ok ? 200 : 400);
});

app.get('/api/kb/status', async (c) => c.json({ data: await ragflowStatus() }));

/* ---------- Seafile → RAGFlow 定时同步 ---------- */
app.get('/api/seafile/status', (c) => c.json({ data: getSeafileStatus() }));
app.post('/api/seafile/test', async (c) => {
  const result = await testSeafileConnection();
  return c.json({ data: result, error: result.error }, result.ok ? 200 : 400);
});
app.get('/api/seafile/repos', async (c) => {
  try {
    return c.json({ data: await seafileReposForUi() });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e), data: [] }, 400);
  }
});
app.post('/api/seafile/sync-now', (c) => {
  const started = triggerSeafileSync('manual');
  return c.json({ data: { started, status: getSeafileStatus() } }, started ? 202 : 409);
});
app.post('/api/seafile/unlock', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const keys = Array.isArray(b?.keys)
    ? (b.keys as unknown[]).map((k) => String(k ?? '').trim()).filter(Boolean)
    : typeof b?.key === 'string' && b.key.trim() ? [b.key.trim()] : [];
  const password = typeof b?.password === 'string' ? b.password : '';
  if (!keys.length) return c.json({ error: '请选择要解除密码的文件', data: { results: [], status: getSeafileStatus() } }, 400);
  if (!password) return c.json({ error: '请输入文件密码', data: { results: [], status: getSeafileStatus() } }, 400);
  try {
    const results = await unlockSeafileFiles(keys, password);
    return c.json({ data: { results, status: getSeafileStatus() } });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e), data: { results: [], status: getSeafileStatus() } }, 400);
  }
});
app.post('/api/seafile/locked/delete', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const keys = Array.isArray(b?.keys)
    ? (b.keys as unknown[]).map((k) => String(k ?? '').trim()).filter(Boolean)
    : typeof b?.key === 'string' && b.key.trim() ? [b.key.trim()] : [];
  if (!keys.length) return c.json({ error: '请选择要删除的文件', data: { removed: 0, keys: [], status: getSeafileStatus() } }, 400);
  try {
    return c.json({ data: dismissSeafileLockedFiles(keys) });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e), data: { removed: 0, keys: [], status: getSeafileStatus() } }, 400);
  }
});

app.get('/api/kb/datasets', async (c) => {
  try {
    return c.json({ data: await listDatasets(true) });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e), data: [] }, 502);
  }
});

app.post('/api/kb/datasets', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim();
  if (!name) return c.json({ error: '知识库名称不能为空' }, 400);
  try {
    const data = await createDataset(name, String(b?.description ?? ''));
    return c.json({ data }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.delete('/api/kb/datasets/:id', async (c) => {
  try {
    await deleteDatasets([c.req.param('id')]);
    return c.json({ data: { ok: true } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.patch('/api/kb/enabled', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const ids = Array.isArray(b?.ids) ? b.ids.map(String) : [];
  saveSettings({ ragflowEnabledKbs: ids });
  return c.json({ data: ids });
});

/** 某个知识库（数据集）里的文件列表 */
app.get('/api/kb/datasets/:id/documents', async (c) => {
  try {
    return c.json({ data: await listDocuments(c.req.param('id')) });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e), data: [] }, 502);
  }
});

/** 上传文件到知识库，上传后自动触发解析 */
app.post('/api/kb/datasets/:id/documents', async (c) => {
  try {
    const body = await c.req.parseBody({ all: true });
    const raw = (body as Record<string, unknown>)['file'];
    const files = (Array.isArray(raw) ? raw : [raw]).filter(
      (f): f is File => typeof f === 'object' && f !== null && typeof (f as File).arrayBuffer === 'function',
    );
    if (!files.length) return c.json({ error: '没有收到文件' }, 400);
    const payload = await Promise.all(files.map(async (f) => ({
      name: f.name || 'upload.bin',
      type: f.type,
      buffer: Buffer.from(await f.arrayBuffer()),
    })));
    const result = await uploadDocuments(c.req.param('id'), payload);
    return c.json({ data: result }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** 删除知识库里的文件 */
app.delete('/api/kb/datasets/:id/documents', async (c) => {
  try {
    const b = await c.req.json().catch(() => ({} as any));
    const ids = Array.isArray(b?.ids) ? b.ids.map(String) : [];
    if (!ids.length) return c.json({ error: '没有指定要删除的文件' }, 400);
    await deleteDocuments(c.req.param('id'), ids);
    return c.json({ data: ids });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** 文档的分块列表 */
app.get('/api/kb/datasets/:id/documents/:docId/chunks', async (c) => {
  try {
    const data = await listChunks(c.req.param('id'), c.req.param('docId'));
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e), data: [] }, 502);
  }
});

/** 编辑分块内容 / 关键词 */
app.put('/api/kb/datasets/:id/documents/:docId/chunks/:chunkId', async (c) => {
  try {
    const b = await c.req.json().catch(() => ({} as any));
    const content = String(b?.content ?? '').trim();
    if (!content) return c.json({ error: '分块内容不能为空' }, 400);
    const keywords = Array.isArray(b?.keywords) ? b.keywords.map((k: unknown) => String(k).trim()).filter(Boolean) : [];
    await updateChunk(c.req.param('id'), c.req.param('docId'), c.req.param('chunkId'), {
      content,
      keywords,
      available: typeof b?.available === 'boolean' ? b.available : undefined,
    });
    return c.json({ data: true });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/* ---------- 真人 / 推送 ---------- */

/**
 * 真人在线状态：客户端每 30 秒打一次心跳，2 分钟没心跳就算离线。
 * 心跳时间落库（last_seen）：服务重启后不会把所有人误判成离线。
 * 模拟真人（预置的李娜/王强）始终在线，用来演示拉群和 @ 拍板。
 */
const ONLINE_TTL = 120_000;

function isHumanOnline(h: { id: string; simulated?: boolean; lastSeen?: number }): boolean {
  if (h.simulated) return true;
  return Number(h.lastSeen ?? 0) > Date.now() - ONLINE_TTL;
}

/** 上一轮广播出去的状态：只在「在线 ↔ 离线」翻转时推 presence */
const onlineMemo = new Set<string>();

function sweepPresence(): void {
  for (const h of listHumans()) {
    const on = isHumanOnline(h);
    const was = onlineMemo.has(h.id);
    if (on && !was) {
      onlineMemo.add(h.id);
      broadcast('presence', { humanId: h.id, name: h.name, online: true });
    } else if (!on && was) {
      onlineMemo.delete(h.id);
      broadcast('presence', { humanId: h.id, name: h.name, online: false });
    }
  }
}

function markHumanOnline(id: string): void {
  // 手动离线：不发心跳、不广播在线
  if (getSettings().presenceOffline) return;
  touchHumanSeen(id);
  sweepPresence();
}

// 每 20 秒扫一遍：有人超时没心跳就推一条离线，客户端不会一直挂着「在线」
(setInterval(sweepPresence, 20_000) as unknown as { unref?: () => void }).unref?.();

function humansWithPresence() {
  return listHumans().map((h) => ({ ...h, online: isHumanOnline(h) }));
}

/** 原型级登录：按名字建/找真人，不做密码校验；身份通过 x-sbot-user 头传递 */
app.post('/api/login', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim();
  if (!name) return c.json({ error: 'name required' }, 400);
  const human = upsertHuman({
    name,
    role: String(b?.role ?? ''),
    color: typeof b?.color === 'string' && b.color ? b.color : undefined,
    initial: typeof b?.initial === 'string' && b.initial ? b.initial : undefined,
    avatar: typeof b?.avatar === 'string' ? b.avatar.slice(0, 400_000) : undefined,
  });
  markHumanOnline(human.id);
  return c.json({ data: { ...human, online: true } });
});

/* ---------- Mattermost 单点登录（OAuth 2.0 授权码流程） ---------- */

function mmAuthHtml(title: string, message: string, ok: boolean): string {
  const color = ok ? '#3ddc97' : '#f5525d';
  const safeTitle = title.replace(/[<>&]/g, '');
  const safeMsg = message.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] ?? ch));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle} · S-BOT</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0c10;color:#e6eaf2;font-family:system-ui,-apple-system,'Microsoft YaHei',sans-serif}
.card{max-width:460px;margin:20px;padding:28px 30px;border:1px solid #222833;border-radius:16px;background:#11141a;box-shadow:0 18px 50px rgba(0,0,0,.35)}
h1{margin:0 0 10px;font-size:19px;color:${color}}p{margin:0;color:#8a93a6;font-size:14px;line-height:1.7}
.tip{margin-top:16px;font-size:12px;color:#5a6376}</style></head><body><div class="card"><h1>${safeTitle}</h1><p>${safeMsg}</p>
<div class="tip">${ok ? '登录已完成，S-BOT 会自动检测到登录状态。此页面可以关闭。' : '请关闭此页面并回到 S-BOT 重试。'}</div></div>
${ok ? '<script>setTimeout(function(){try{window.close()}catch(e){}},1200)</script>' : ''}</body></html>`;
}

/** 启动单点登录：返回 Mattermost 授权地址（前端打开系统浏览器） */
app.post('/api/auth/mattermost/start', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  try {
    const data = startMattermostAuth(typeof b?.redirectUri === 'string' ? b.redirectUri : undefined);
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 查询单点登录进度；完成后返回 S-BOT 本地会话令牌与用户信息 */
app.get('/api/auth/mattermost/status', (c) => {
  const state = String(c.req.query('state') ?? '');
  if (!state) return c.json({ data: { configured: mattermostAuthConfig().configured } });
  const flow = getMattermostFlow(state);
  if (!flow) return c.json({ data: { status: 'error', error: '登录请求已失效，请重新发起单点登录' } });
  if (flow.status === 'done' && flow.result) {
    return c.json({
      data: {
        status: 'done',
        token: flow.result.token,
        user: flow.result.human,
        mattermost: flow.result.mattermost,
      },
    });
  }
  if (flow.status === 'error') {
    return c.json({ data: { status: 'error', error: flow.error ?? '单点登录失败' } });
  }
  return c.json({ data: { status: 'pending' } });
});

/** Mattermost OAuth 回调：换 token、取 users/me、建立本地用户并标记在线 */
app.get('/api/auth/mattermost/callback', async (c) => {
  const state = String(c.req.query('state') ?? '');
  const err = c.req.query('error');
  const errDesc = c.req.query('error_description');
  if (err) {
    const msg = errDesc || err;
    markMattermostAuthError(state, msg);
    return c.html(mmAuthHtml('登录失败', msg, false), 400);
  }
  const code = String(c.req.query('code') ?? '');
  if (!state || !code) {
    return c.html(mmAuthHtml('登录失败', '缺少授权码或状态参数，请回到 S-BOT 重新发起单点登录。', false), 400);
  }
  try {
    const result = await completeMattermostAuth(state, code);
    // 单点登录成功后回到在线状态（之前手动切过离线也恢复）
    if (getSettings().presenceOffline) {
      saveSettings({ presenceOffline: false });
      setLanPaused(false);
    }
    markHumanOnline(result.human.id);
    broadcast('humans', {});
    refreshMattermostBridge();
    // 单点登录令牌更新后立即重写配置并重启执行引擎，让 Mattermost MCP 使用当前用户令牌
    try { refreshConfig(); } catch { /* ignore */ }
    restartSidecar();
    return c.html(mmAuthHtml('登录成功', `${result.human.name}，已通过 Mattermost 单点登录。`, true));
  } catch (e) {
    return c.html(mmAuthHtml('登录失败', String((e as Error)?.message ?? e), false), 400);
  }
});

/** 校验本地会话令牌并返回当前 Mattermost 用户（启动时恢复在线状态用） */
app.get('/api/auth/mattermost/me', (c) => {
  const auth = c.req.header('authorization') ?? '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  const sess = mattermostAuthSession(token);
  if (!sess) return c.json({ error: '未登录或登录已过期' }, 401);
  if (getSettings().presenceOffline) {
    saveSettings({ presenceOffline: false });
    setLanPaused(false);
  }
  markHumanOnline(sess.human.id);
  return c.json({
    data: {
      user: { ...sess.human, online: true },
      mattermost: { id: sess.mmUserId, username: sess.mmUsername },
    },
  });
});

app.post('/api/auth/mattermost/logout', (c) => {
  const auth = c.req.header('authorization') ?? '';
  const token = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (token) {
    mattermostAuthLogout(token);
    try { refreshConfig(); } catch { /* ignore */ }
    restartSidecar();
  }
  return c.json({ ok: true });
});

app.get('/api/humans', (c) => {
  const self = c.req.header('x-sbot-user') ?? '';
  const offline = getSettings().presenceOffline;
  const list = humansWithPresence();
  // 手动离线时，本机看到的自己立刻是离线（last_seen 已清，双保险）
  return c.json({ data: offline && self ? list.map((h) => (h.id === self ? { ...h, online: false } : h)) : list });
});

/** 给真人设置/清除备注（本机生效，聊天里的成员名也会跟着变） */
app.patch('/api/humans/:id', async (c) => {
  const id = c.req.param('id');
  const b = await c.req.json().catch(() => ({} as any));
  const hasProfile = ['role', 'color', 'initial', 'avatar'].some((k) => b?.[k] !== undefined);
  let human: ReturnType<typeof getHuman> = null;
  if (typeof b?.remark === 'string' || typeof b?.name === 'string') {
    // 备注兼容原有逻辑：只改备注；如果同时传了头像/颜色/职位，下面再更新资料
    if (typeof b?.remark === 'string') {
      human = setHumanRemark(id, b.remark, typeof b?.name === 'string' ? b.name : '');
    } else {
      human = getHuman(id);
    }
  } else {
    human = getHuman(id);
  }
  if (!human && hasProfile) {
    // 还没有真人记录时允许先补一条
    const name = typeof b?.name === 'string' && b.name.trim() ? b.name.trim() : '同事';
    human = upsertHuman({
      name,
      role: typeof b?.role === 'string' ? b.role : '',
      color: typeof b?.color === 'string' ? b.color : undefined,
      initial: typeof b?.initial === 'string' ? b.initial : undefined,
      avatar: typeof b?.avatar === 'string' ? b.avatar.slice(0, 400_000) : undefined,
    });
  }
  if (!human) return c.json({ error: 'human not found' }, 404);
  if (hasProfile) {
    const updated = updateHumanProfile(id, {
      name: typeof b?.name === 'string' ? b.name : undefined,
      role: typeof b?.role === 'string' ? b.role : undefined,
      color: typeof b?.color === 'string' ? b.color : undefined,
      initial: typeof b?.initial === 'string' ? b.initial : undefined,
      avatar: typeof b?.avatar === 'string' ? b.avatar.slice(0, 400_000) : undefined,
    });
    if (updated) human = updated;
  }
  broadcast('humans', {});
  return c.json({ data: human });
});

/* ---------- 局域网发现（飞秋式） ---------- */
app.get('/api/lan/peers', (c) => c.json({ data: getLanPeers(), self: getLanIdentity() }));

/** 供「手动添加同事」握手：对方通过 http://ip:port/api/lan/hello 确认身份 */
app.get('/api/lan/hello', (c) => c.json({ data: getLanIdentity() }));

app.post('/api/lan/identity', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  setLanIdentity({
    name: typeof b?.name === 'string' ? b.name : undefined,
    role: typeof b?.role === 'string' ? b.role : undefined,
    color: typeof b?.color === 'string' ? b.color : undefined,
    initial: typeof b?.initial === 'string' ? b.initial : undefined,
  });
  return c.json({ data: getLanIdentity() });
});

/**
 * 手动添加内网同事：广播/组播被内网屏蔽时，用户输入对方 IP:端口即可。
 * 先握手确认对方是 S-BOT，再注册进发现列表。
 */
app.post('/api/lan/peers', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const host = String(b?.host ?? '').trim().replace(/^https?:\/\//, '').split('/')[0];
  // 默认端口 17070：桌面端内置服务固定监听这个端口，同事之间只报 IP 即可
  const port = Number(b?.port) || 17070;
  if (!host) {
    return c.json({ error: '请填写对方 IP' }, 400);
  }
  const url = `http://${host}:${port}/api/lan/hello`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return c.json({ error: `对方返回 ${res.status}` }, 400);
    const body = (await res.json().catch(() => ({}))) as { data?: any };
    const self = body.data;
    if (!self?.id) return c.json({ error: '对方不是 S-BOT' }, 400);
    const peer = registerPeer({
      id: String(self.id),
      name: String(self.name ?? 'S-BOT 用户'),
      role: String(self.role ?? ''),
      color: String(self.color ?? '#5B8CFF'),
      initial: String(self.initial ?? ''),
      host,
      port,
      manual: true,
    });
    return c.json({ data: peer });
  } catch (e) {
    return c.json({ error: `连不上 ${host}:${port}（${String((e as Error).message ?? e).slice(0, 80)}）` }, 400);
  }
});

/* ---------- 文件中心（真人互传） ---------- */

/** 这个 IP 是不是认识的内网同事（防止被本机其它程序当代理打内网） */
function isKnownPeerHost(host: string): boolean {
  if (!host) return false;
  if (getLanPeers().some((p) => p.host === host)) return true;
  // 广播被屏蔽时，对端只存在于 P2P 会话的 p2p_peers 里
  return p2pPeerHosts().includes(host);
}

app.post('/api/files', async (c) => {
  const rawName = c.req.header('x-file-name') ?? '';
  let name = 'file';
  try {
    name = decodeURIComponent(rawName) || 'file';
  } catch {
    name = rawName || 'file';
  }
  const mime = c.req.header('x-file-mime') || 'application/octet-stream';
  const declared = Number(c.req.header('content-length') ?? 0);
  if (declared > MAX_FILE_BYTES) return c.json({ error: '文件超过 200MB 上限' }, 413);
  const body = c.req.raw.body;
  if (!body) return c.json({ error: '空文件' }, 400);
  try {
    const meta = await saveUpload(body, name, mime);
    return c.json({ data: meta });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 400);
  }
});

/** 下载/预览本机文件；远端同事也走这个地址回源拉取 */
app.get('/api/files/:id', (c) => {
  const id = c.req.param('id');
  const meta = getFileMeta(id);
  if (!meta) return c.json({ error: '文件不存在' }, 404);
  const ascii = meta.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return c.body(Readable.toWeb(openFileStream(id)) as unknown as ReadableStream, 200, {
    'content-type': meta.mime,
    'content-length': String(meta.size),
    // RFC 5987：中文文件名走 filename*
    'content-disposition': `attachment; filename="${ascii || 'file'}"; filename*=UTF-8''${encodeURIComponent(meta.name)}`,
    'cache-control': 'private, max-age=0',
  });
});

/** 本机文件落盘路径（Electron 保存时直接复制，不用把 200MB 读进渲染进程） */
app.get('/api/files/:id/local-path', (c) => {
  const id = c.req.param('id');
  const meta = getFileMeta(id);
  if (!meta) return c.json({ error: '文件不存在' }, 404);
  return c.json({ data: { ...meta, path: fileBlobPath(id) } });
});

/**
 * 收到远端文件卡片后点「接收」：后台拉取，进度和结果走事件总线。
 * 立刻返回 jobId，避免一个 200MB 的请求把界面卡死。
 */
app.post('/api/p2p/pull-file', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const fileId = String(b?.fileId ?? '');
  const host = String(b?.host ?? '');
  const port = Number(b?.port ?? 0);
  const token = String(b?.token ?? '');
  const conversationId = String(b?.conversationId ?? '');
  const name = String(b?.name ?? '文件');
  const mime = String(b?.mime ?? '');
  if (!fileId) return c.json({ error: '缺少文件来源信息' }, 400);
  const candidates: Array<{ host: string; port: number }> = [];
  const addCandidate = (h: string, p: number) => {
    if (!h || !p) return;
    if (candidates.some((c) => c.host === h && c.port === p)) return;
    candidates.push({ host: h, port: p });
  };
  if (host && port && isKnownPeerHost(host)) addCandidate(host, port);
  if (conversationId) {
    const state = getP2PState(conversationId);
    for (const peer of state?.peers ?? []) {
      if (isKnownPeerHost(peer.host)) addCandidate(peer.host, peer.port);
    }
  }
  if (!candidates.length) {
    if (host && port) return c.json({ error: '来源不是已识别的内网同事' }, 403);
    return c.json({ error: '缺少文件来源信息，请让对方重新发送' }, 400);
  }

  const jobId = `job_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const expected = Number(b?.size ?? 0);

  void (async () => {
    let lastError = '';
    for (const candidate of candidates) {
      try {
        const res = await fetch(`http://${candidate.host}:${candidate.port}/api/files/${encodeURIComponent(fileId)}`, {
          headers: token ? { 'x-sbot-p2p': token } : {},
          signal: AbortSignal.timeout(10 * 60 * 1000),
        });
        if (!res.ok) throw new Error(`对方返回 ${res.status}`);
        const total = Number(res.headers.get('content-length') ?? expected ?? 0);
        let lastAt = 0;
        let lastPct = -1;
        const meta = await saveFromResponse(res, name, mime, (received, declared) => {
          const totalBytes = declared || total;
          const pct = totalBytes > 0 ? Math.floor((received / totalBytes) * 100) : -1;
          const now = Date.now();
          // 节流：最多每 150ms 或每 1% 推一次
          if (now - lastAt < 150 && pct === lastPct) return;
          lastAt = now;
          lastPct = pct;
          broadcast('file.progress', { jobId, fileId, name, received, total: totalBytes });
        });
        broadcast('file.done', { jobId, fileId, name: meta.name, size: meta.size, id: meta.id, path: fileBlobPath(meta.id) });
        return;
      } catch (e) {
        lastError = String((e as Error).message ?? e);
      }
    }
    broadcast('file.failed', { jobId, fileId, name, error: lastError.slice(0, 200) });
  })();

  return c.json({ data: { jobId } });
});

/** 走 P2P 发出去时只带引用，不带内容（内容由对方按需回源拉取） */
function wireParts(parts: unknown): unknown[] {
  if (!Array.isArray(parts)) return [];
  return parts.map((raw) => {
    const p = raw as { type?: string; fileId?: string; name?: string; size?: number; mime?: string };
    if (!p || typeof p !== 'object') return raw;
    if (p.fileId && (p.type === 'file' || p.type === 'image')) {
      return {
        type: 'file',
        fileId: p.fileId,
        name: p.name ?? '文件',
        size: Number(p.size ?? 0),
        mime: p.mime ?? 'application/octet-stream',
      };
    }
    return raw;
  });
}

/** 收到远端消息：把文件标记成「在对方机器上，需要回源拉取」 */
function markRemoteParts(parts: unknown, origin: { host: string; port: number; token: string } | null): unknown[] {
  if (!Array.isArray(parts)) return [];
  return parts.map((raw) => {
    const p = raw as { type?: string; fileId?: string };
    if (!p || typeof p !== 'object' || p.type !== 'file' || !p.fileId) return raw;
    return { ...(raw as object), remote: true, origin };
  });
}

/* ---------- P2P 单聊（局域网直连 1 对 1） ---------- */

/** 打开一个和远端真人的单聊：本地建影子真人和会话，返回会话 */
app.post('/api/p2p/dm', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const peer = b?.peer as { id?: string; name?: string; role?: string; color?: string; initial?: string; host?: string; port?: number } | undefined;
  if (!peer?.id || !peer.host || !peer.port) return c.json({ error: '对方连接信息不完整' }, 400);
  const conv = ensureP2PDm({
    id: String(peer.id),
    name: String(peer.name ?? '内网同事'),
    role: String(peer.role ?? ''),
    color: String(peer.color ?? '#5B8CFF'),
    initial: String(peer.initial ?? ''),
    host: String(peer.host),
    port: Number(peer.port),
  });
  return c.json({ data: conv });
});

/** 收到远端真人的单聊消息：落到本地对应会话，推给界面 */
app.post('/api/p2p/receive-dm', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const from = b?.from as { id?: string; name?: string; role?: string; color?: string; initial?: string } | undefined;
  const text = String(b?.text ?? '').trim();
  const parts = Array.isArray(b?.parts) ? b.parts : [];
  if (!from?.id || (!text && parts.length === 0)) return c.json({ ok: false, error: '消息格式不对' }, 400);
  const host = p2pRemoteAddress(c) || String((b?.from as any)?.host ?? '');
  const port = Number((b?.from as any)?.port ?? 0);

  const conv = ensureP2PDm({
    id: String(from.id),
    name: String(from.name ?? '内网同事'),
    role: String(from.role ?? ''),
    color: String(from.color ?? '#5B8CFF'),
    initial: String(from.initial ?? ''),
    host,
    port,
  });
  const human = getHuman(String(from.id));
  addMessage({
    conversationId: conv.id,
    authorType: 'human',
    authorId: human?.id ?? null,
    authorName: human?.remark || human?.name || String(from.name ?? '内网同事'),
    authorColor: human?.color ?? String(from.color ?? '#5B8CFF'),
    authorInitial: human?.initial ?? String(from.initial ?? ''),
    role: 'user',
    text,
    parts: markRemoteParts(parts, host && port ? { host, port, token: '' } : null),
  });
  return c.json({ ok: true });
});

/* ---------- P2P 群消息同步（局域网直连） ---------- */

/** 收到远端真人在群里的发言：落到本地对应群，推给界面 */
app.post('/api/p2p/receive-message', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const groupId = String(b?.groupId ?? '');
  const token = String(b?.token ?? '');
  const from = b?.from as { id?: string; name?: string } | undefined;
  const msg = b?.message as {
    id?: string; authorType?: string; authorId?: string | null; authorName?: string | null; authorColor?: string | null; authorInitial?: string | null;
    role?: string; text?: string; parts?: unknown[]; createdAt?: number;
  } | undefined;
  if (!groupId || !from?.id || (!msg?.text && !(Array.isArray(msg?.parts) && msg.parts.length))) {
    return c.json({ ok: false, error: '消息格式不对' }, 400);
  }

  const conv = findConversationByP2PGroup(groupId);
  if (!conv) return c.json({ ok: false, error: '群不存在' }, 404);
  const state = getP2PState(conv.id);
  if (!state || state.token !== token) return c.json({ ok: false, error: '群 token 不匹配' }, 403);
  // 同一条消息可能从多个路径到达；带 id 时去重，避免重复落库
  if (msg.id && messageExists(msg.id)) return c.json({ ok: true, duplicate: true });

  // 对方在 P2P 里登记的 host/port（文件回源要用）：优先本次请求来源地址与对方上报的端口
  const peerIdForFile = String(from.id);
  const peerLink = state.peers.find((p) => p.id === peerIdForFile);
  const fromHost = String((b?.from as { host?: unknown } | undefined)?.host ?? '');
  const fromPort = Number((b?.from as { port?: unknown } | undefined)?.port ?? 0);
  const fileOrigin = {
    host: p2pRemoteAddress(c) || fromHost || peerLink?.host || '',
    port: fromPort || Number(peerLink?.port ?? 0),
    token: state.token,
  };
  // 对方 IP / 端口变化时同步刷新，避免之后发消息或回源拉文件仍用旧地址
  if (peerLink && fileOrigin.host && fileOrigin.port
    && (peerLink.host !== fileOrigin.host || peerLink.port !== fileOrigin.port)) {
    peerLink.host = fileOrigin.host;
    peerLink.port = fileOrigin.port;
    setP2PState(conv.id, { peers: state.peers });
  }

  // 把发送方的成员 id 映射到本地成员：
  // - 普通本地 id → p_<peerId>_<memberId> 影子
  // - 已经是 p_ 开头的全局 id → 原样保留
  // - 如果是本机自己的前缀 → 还原成本地成员 id，显示成本机智能体
  const peerId = String(from.id);
  const ownId = p2pOwnId();
  const authorLocalId = String(msg.authorId ?? '');
  let shadowId: string | null = authorLocalId
    ? authorLocalId.startsWith('p_')
      ? (authorLocalId.startsWith(`p_${ownId}_`) ? authorLocalId.slice(`p_${ownId}_`.length) : authorLocalId)
      : `p_${peerId}_${authorLocalId}`
    : null;
  let shadow: ReturnType<typeof getAgent> | ReturnType<typeof getHuman> = shadowId ? (getAgent(shadowId) ?? getHuman(shadowId)) : null;
  // 远端智能体第一次发言时，本地可能还没有它的影子成员
  if (!shadow && shadowId && shadowId.startsWith('p_') && msg.authorName) {
    if (msg.authorType === 'agent') {
      upsertP2PAgent({
        id: shadowId,
        name: String(msg.authorName),
        color: msg.authorColor ?? undefined,
        initial: msg.authorInitial ?? undefined,
      });
      shadow = getAgent(shadowId);
    } else {
      upsertP2PHuman({
        id: shadowId,
        name: String(msg.authorName),
        color: msg.authorColor ?? undefined,
        initial: msg.authorInitial ?? undefined,
      });
      shadow = getHuman(shadowId);
    }
    if (shadow) addMember(conv.id, shadowId, msg.authorType === 'agent' ? 'agent' : 'human');
  }
  // 对方没登录、没有本地成员 id 时：按名字匹配同名的影子真人，保证这边能认出发送者
  if (!shadow) {
    const name = String(msg.authorName ?? from.name ?? '').trim();
    const match = name && Array.isArray(conv.members)
      ? conv.members.find((m) => m.memberType === 'human' && m.name === name && m.memberId.startsWith(`p_${peerId}`))
      : null;
    if (match) {
      shadowId = match.memberId;
      shadow = getHuman(match.memberId) ?? getAgent(match.memberId);
    }
  }

  const saved = addMessage({
    id: msg.id,
    conversationId: conv.id,
    // 远端来的一律按「真人」处理：对方没登录时 authorType 可能是 user，但在这边不能当成「我本人」
    authorType: msg.authorType === 'agent' ? 'agent' : 'human',
    authorId: shadowId,
    authorName: (shadow && 'remark' in shadow ? shadow.remark : '') || shadow?.name || msg.authorName || String(from.name ?? '内网同事'),
    authorColor: shadow?.color ?? msg.authorColor ?? null,
    authorInitial: shadow?.initial ?? msg.authorInitial ?? null,
    role: msg.role === 'assistant' ? 'assistant' : 'user',
    text: String(msg.text ?? ''),
    parts: markRemoteParts(msg.parts, fileOrigin && fileOrigin.host && fileOrigin.port ? fileOrigin : null),
    createdAt: Number(msg.createdAt ?? Date.now()),
  });

  // 群主端跑智能体：远端真人 A 在群里 @ 了智能体，群主要接着讨论，结果再转发回远端
  const isHost = !state.hostId || state.hostId === p2pOwnId();
  if (isHost && conv.type === 'group' && saved.authorType !== 'agent') {
    const port = Number(process.env.PORT ?? 8787);
    void (async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/conversations/${conv.id}/messages`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text: String(msg.text),
            parts: Array.isArray(msg.parts) ? msg.parts : [],
            skipUserMessage: true,
            userMessageId: saved.id,
            userMessageAt: saved.createdAt,
          }),
        });
        // 消费完 SSE，避免连接提前断开导致 run 被 abort
        if (res.body) {
          const reader = res.body.getReader();
          for (;;) {
            const { done } = await reader.read();
            if (done) break;
          }
        }
      } catch {
        /* 触发失败不影响消息落库 */
      }
    })();
  }

  return c.json({ ok: true });
});

/* ---------- P2P 邀请 / 接受（局域网直连） ---------- */

interface P2PMemberCard {
  p2pId: string;
  kind: 'human' | 'agent';
  memberId: string;
  name: string;
  role: string;
  color: string;
  initial: string;
  skills?: string[];
}

interface P2PInvite {
  inviteId: string;
  groupId: string;
  title: string;
  token: string;
  summary: string;
  host: { id: string; name: string; host: string; port: number };
  members: P2PMemberCard[];
}

const p2pInvites = new Map<string, P2PInvite>();

/* ---------- P2P 群邀请链接（发到 Mattermost 频道，7 天内可重复加入） ---------- */

const P2P_LINK_INVITES_FILE = join(dataDir, 'p2p-link-invites.json');
const P2P_LINK_TTL = 7 * 24 * 60 * 60 * 1000;

interface P2PLinkInviteRecord {
  convId: string;
  createdAt: number;
  expiresAt: number;
}

function loadP2PLinkInvites(): Record<string, P2PLinkInviteRecord> {
  try {
    if (!existsSync(P2P_LINK_INVITES_FILE)) return {};
    const raw = JSON.parse(readFileSync(P2P_LINK_INVITES_FILE, 'utf8')) as Record<string, P2PLinkInviteRecord>;
    const now = Date.now();
    const out: Record<string, P2PLinkInviteRecord> = {};
    for (const [token, rec] of Object.entries(raw || {})) {
      if (rec && rec.convId && Number(rec.expiresAt) > now) out[token] = rec;
    }
    return out;
  } catch {
    return {};
  }
}

const p2pLinkInvites: Record<string, P2PLinkInviteRecord> = loadP2PLinkInvites();
const p2pLinkSummaryCache = new Map<string, { text: string; at: number }>();

function saveP2PLinkInvites(): void {
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(P2P_LINK_INVITES_FILE, JSON.stringify(p2pLinkInvites, null, 2), 'utf8');
  } catch { /* ignore */ }
}

function pruneP2PLinkInvites(): void {
  const now = Date.now();
  let changed = false;
  for (const [token, rec] of Object.entries(p2pLinkInvites)) {
    if (!rec || rec.expiresAt <= now) {
      delete p2pLinkInvites[token];
      p2pLinkSummaryCache.delete(token);
      changed = true;
    }
  }
  if (changed) saveP2PLinkInvites();
}

function p2pHostAddress(): string {
  const candidates: Array<{ addr: string; name: string }> = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      if (ni.address.startsWith('169.254.')) continue;
      candidates.push({ addr: ni.address, name: name.toLowerCase() });
    }
  }
  const isVirtual = (name: string) => /(docker|vethernet|wsl|vmware|virtualbox|vbox|hyper-v|tailscale|zerotier|loopback|bluetooth|tun|tap)/.test(name);
  const score = (c: { addr: string; name: string }) => {
    let s = 0;
    if (isVirtual(c.name)) s += 20;
    if (c.addr.startsWith('10.')) s += 0;
    else if (c.addr.startsWith('192.168.')) s += 1;
    else if (/^172\.(1[6-9]|2\d|3[01])\./.test(c.addr)) s += 2;
    else s += 5;
    if (/^172\.(17|18|19|2[0-4])\./.test(c.addr)) s += 8;
    return s;
  };
  candidates.sort((a, b) => score(a) - score(b));
  return candidates[0]?.addr || getLanIdentity().addrs[0] || '127.0.0.1';
}

function p2pHostPort(): number {
  return Number(getLanIdentity().port || process.env.PORT || 8787);
}

function ensureHostP2PState(conv: Conversation): { ok: true; state: NonNullable<ReturnType<typeof getP2PState>> } | { ok: false; error: string; status: number } {
  if (conv.type !== 'group') return { ok: false, error: '只能邀请到群聊', status: 400 };
  const own = getLanIdentity();
  let state = getP2PState(conv.id);
  if (!state) {
    state = {
      groupId: `pg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      hostId: own.id,
      token: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
      peers: [],
    };
    setP2PState(conv.id, state);
  }
  if (state.hostId !== own.id) return { ok: false, error: '只有群主能发送群邀请', status: 403 };
  return { ok: true, state };
}

function createP2PLinkInvite(conv: Conversation): { ok: true; token: string; url: string; deepLink: string; host: string; port: number; expiresAt: number } | { ok: false; error: string; status: number } {
  const ensured = ensureHostP2PState(conv);
  if (!ensured.ok) return ensured;
  pruneP2PLinkInvites();
  const now = Date.now();
  const token = `${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}${now.toString(36)}`.replace(/[^a-zA-Z0-9]/g, '').slice(0, 32);
  p2pLinkInvites[token] = { convId: conv.id, createdAt: now, expiresAt: now + P2P_LINK_TTL };
  saveP2PLinkInvites();
  const host = p2pHostAddress();
  const port = p2pHostPort();
  const url = `http://${host}:${port}/join/${encodeURIComponent(token)}`;
  const deepLink = `sbot://join?invite=${encodeURIComponent(token)}&host=${encodeURIComponent(host)}&port=${port}`;
  return { ok: true, token, url, deepLink, host, port, expiresAt: now + P2P_LINK_TTL };
}

async function p2pLinkSummary(token: string, conv: Conversation): Promise<string> {
  const cached = p2pLinkSummaryCache.get(token);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.text;
  const text = await p2pSummary(conv);
  p2pLinkSummaryCache.set(token, { text, at: Date.now() });
  return text;
}

async function buildP2PLinkInvitePayload(token: string): Promise<{ ok: true; payload: P2PInvite & { inviteToken: string; expiresAt: number; memberCount: number } } | { ok: false; error: string; status: number }> {
  pruneP2PLinkInvites();
  const rec = p2pLinkInvites[token];
  if (!rec) return { ok: false, error: '邀请链接已过期或不存在', status: 404 };
  const conv = getConversation(rec.convId);
  if (!conv) {
    delete p2pLinkInvites[token];
    saveP2PLinkInvites();
    return { ok: false, error: '群聊已不存在', status: 404 };
  }
  const state = getP2PState(conv.id);
  if (!state) return { ok: false, error: '群聊尚未准备好', status: 409 };
  const own = getLanIdentity();
  const summary = await p2pLinkSummary(token, conv);
  const members = p2pMemberCards(conv);
  return {
    ok: true,
    payload: {
      inviteId: '',
      inviteToken: token,
      groupId: state.groupId,
      title: conv.title,
      token: state.token,
      summary,
      host: { id: own.id, name: own.name, host: p2pHostAddress(), port: p2pHostPort() },
      members,
      expiresAt: rec.expiresAt,
      memberCount: members.length,
    },
  };
}

async function fetchP2PLinkPayloadFromHost(host: string, port: number, invite: string): Promise<{ ok: true; data: P2PInvite & { inviteToken?: string; expiresAt?: number; memberCount?: number }; host: string; port: number } | { ok: false; error: string; status: number }> {
  const cleanHost = String(host ?? '').trim();
  const cleanPort = Number(port);
  if (!cleanHost || !/^[a-zA-Z0-9._:\-\[\]]+$/.test(cleanHost)) return { ok: false, error: '邀请链接里的主机地址不合法', status: 400 };
  if (!Number.isFinite(cleanPort) || cleanPort <= 0 || cleanPort > 65535) return { ok: false, error: '邀请链接里的端口不合法', status: 400 };
  if (!invite) return { ok: false, error: '邀请码为空', status: 400 };
  const hostPart = cleanHost.includes(':') && !cleanHost.startsWith('[') ? `[${cleanHost}]` : cleanHost;
  const url = `http://${hostPart}:${cleanPort}/api/p2p/join-payload/${encodeURIComponent(invite)}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    const json = (await res.json().catch(() => null)) as any;
    if (!res.ok || !json?.data?.groupId || !json?.data?.token) {
      return { ok: false, error: String(json?.error ?? '邀请链接已失效或无法读取'), status: res.status === 404 ? 404 : 502 };
    }
    return { ok: true, data: json.data, host: cleanHost, port: cleanPort };
  } catch {
    return { ok: false, error: '无法连接发起人的 S-BOT（请确认在同一内网且 S-BOT 正在运行）', status: 502 };
  } finally {
    clearTimeout(timer);
  }
}

async function acceptP2PLinkPayload(invite: P2PInvite, profile: { name?: string; role?: string; color?: string; initial?: string; includeAgents?: boolean }): Promise<{ ok: true; conv: Conversation; already: boolean } | { ok: false; error: string; status: number }> {
  const existing = findConversationByP2PGroup(invite.groupId);
  if (existing) return { ok: true, conv: existing, already: true };

  const localName = String(profile?.name ?? '').trim() || '内网同事';
  const localRole = String(profile?.role ?? '');
  const localColor = String(profile?.color ?? '#5B8CFF');
  const localInitial = String(profile?.initial ?? localName.slice(0, 1));
  const self = upsertHuman({ name: localName, role: localRole });
  const own = getLanIdentity();

  const ownAgents: P2PMemberCard[] = profile?.includeAgents === true
    ? listAgents()
        .filter((a) => a.visibility !== 'private' && !a.id.startsWith('p_'))
        .slice(0, 4)
        .map((a) => ({
          p2pId: `p_${own.id}_${a.id}`,
          kind: 'agent' as const,
          memberId: a.id,
          name: a.name,
          role: a.role,
          color: a.color,
          initial: a.initial,
          skills: a.skills,
        }))
    : [];

  const memberIds: string[] = [self.id];
  for (const card of ownAgents) memberIds.push(card.memberId);
  for (const card of invite.members.slice(0, 6)) {
    if (!card?.p2pId || !card?.name) continue;
    if (card.kind === 'agent') {
      upsertP2PAgent({
        id: card.p2pId,
        name: card.name,
        role: card.role,
        color: card.color,
        initial: card.initial,
        skills: card.skills,
      });
    } else {
      upsertP2PHuman({
        id: card.p2pId,
        name: `${card.name}（内网）`,
        role: card.role,
        color: card.color,
        initial: card.initial,
      });
    }
    memberIds.push(card.p2pId);
  }

  if (memberIds.length < 2) return { ok: false, error: '邀请里没有可加入的成员', status: 400 };
  const conv = createGroup(invite.title, memberIds.slice(0, 10));
  setP2PState(conv.id, {
    groupId: invite.groupId,
    hostId: invite.host.id,
    token: invite.token,
    peers: [{
      id: invite.host.id,
      name: invite.host.name,
      host: invite.host.host,
      port: invite.host.port,
      token: invite.token,
    }],
  });

  const shadowAgent = conv.members.find((m) => m.memberType === 'agent');
  if (shadowAgent) {
    addMessage({
      conversationId: conv.id,
      authorType: 'agent',
      authorId: shadowAgent.memberId,
      role: 'assistant',
      text: invite.summary || '📋 群聊上下文摘要\n\n你已加入群聊，之前的完整记录不会同步。',
      parts: [{ type: 'context-summary' }],
    });
  }

  try {
    await p2pPost(
      invite.host.host,
      invite.host.port,
      '/api/p2p/accept',
      {
        kind: 'accept',
        groupId: invite.groupId,
        token: invite.token,
        peer: { id: own.id, name: localName, port: own.port },
        human: {
          p2pId: `p_${own.id}_${self.id}`,
          name: localName,
          role: localRole,
          color: localColor,
          initial: localInitial,
        },
        agents: ownAgents,
      },
      invite.token,
    );
  } catch {
    /* 群主暂时不可达，本地群先建好 */
  }

  const fresh = getConversation(conv.id);
  if (fresh) broadcast('conversations', fresh);
  return { ok: true, conv: fresh ?? conv, already: false };
}

function p2pJoinLandingHtml(token: string): string {
  const safeToken = encodeURIComponent(token);
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>加入 S-BOT 群聊</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0c10;color:#e6eaf2;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;padding:20px}
  .card{width:100%;max-width:520px;background:#161a21;border:1px solid #2e394b;border-radius:18px;padding:24px;box-shadow:0 18px 60px rgba(0,0,0,.45)}
  .brand{display:flex;align-items:center;gap:10px;color:#8a94a8;font-size:12px;letter-spacing:.08em;text-transform:uppercase;margin-bottom:14px}
  .dot{width:9px;height:9px;border-radius:50%;background:#5b8cff;box-shadow:0 0 12px #5b8cff}
  h1{font-size:20px;margin:0 0 8px;line-height:1.45}
  .sub{font-size:13px;color:#8a94a8;line-height:1.65;margin:0 0 16px}
  .summary{white-space:pre-wrap;word-break:break-word;font-size:13px;line-height:1.7;color:#cdd5e3;background:#0e1117;border:1px solid #252e3d;border-radius:12px;padding:12px 14px;max-height:260px;overflow:auto;margin-bottom:18px}
  .actions{display:flex;gap:10px;flex-wrap:wrap}
  button,a.btn{appearance:none;border:1px solid #2e394b;border-radius:10px;padding:10px 16px;font-size:13px;cursor:pointer;color:#e6eaf2;background:#1d2330;text-decoration:none;display:inline-flex;align-items:center;justify-content:center;gap:6px}
  button.primary{background:#3b6ef0;border-color:#3b6ef0;color:#fff;font-weight:600}
  button.primary:hover{background:#4c7cf5}
  .hint{font-size:12px;color:#6f7a8f;line-height:1.7;margin-top:14px}
  .err{color:#ffb4ba;background:rgba(245,82,93,.08);border:1px solid rgba(245,82,93,.35);border-radius:10px;padding:10px 12px;font-size:12.5px;margin-bottom:12px;display:none}
  .ok{color:#8fe3b8;background:rgba(61,220,151,.08);border:1px solid rgba(61,220,151,.35);border-radius:10px;padding:10px 12px;font-size:12.5px;margin-bottom:12px;display:none}
</style>
</head>
<body>
<div class="card">
  <div class="brand"><span class="dot"></span> S-BOT 群聊邀请</div>
  <h1 id="title">正在读取邀请信息…</h1>
  <p class="sub" id="meta"></p>
  <div class="err" id="err"></div>
  <div class="ok" id="ok">已尝试唤起 S-BOT，请在 S-BOT 弹窗中点击「接受并加入」。</div>
  <pre class="summary" id="summary"></pre>
  <div class="actions">
    <button class="primary" id="open">打开 S-BOT 加入群聊</button>
    <button id="copy">复制唤起链接</button>
  </div>
  <div class="hint">
    需要电脑已安装并启动新版 S-BOT（支持 sbot:// 协议）。如果页面没有自动唤起 S-BOT，请点击上方按钮；若仍无反应，请先启动 S-BOT 后刷新本页重试。加入后消息通过局域网 P2P 同步，需要与发起人网络互通。
  </div>
</div>
<script>
(function(){
  var token = ${JSON.stringify(safeToken)};
  var sbotLink = 'sbot://join?invite=' + encodeURIComponent(token) + '&host=' + encodeURIComponent(location.hostname) + '&port=' + encodeURIComponent(location.port || '${p2pHostPort()}');
  function deepLinkNow() { location.href = sbotLink; }
  document.getElementById('open').onclick = function(){
    document.getElementById('ok').style.display = 'block';
    deepLinkNow();
  };
  document.getElementById('copy').onclick = function(){
    var text = sbotLink;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function(){ document.getElementById('copy').textContent = '已复制'; setTimeout(function(){ document.getElementById('copy').textContent = '复制唤起链接'; }, 1800); }).catch(function(){ prompt('复制唤起链接', text); });
    } else { prompt('复制唤起链接', text); }
  };
  fetch('/api/p2p/join-info/${safeToken}').then(function(r){ return r.json().then(function(j){ return { ok: r.ok, j: j }; }); }).then(function(res){
    if (!res.ok || !res.j || !res.j.data) {
      document.getElementById('title').textContent = '邀请链接不可用';
      var e = document.getElementById('err');
      e.style.display = 'block';
      e.textContent = (res.j && res.j.error) || '邀请链接已过期或不存在';
      document.getElementById('open').disabled = true;
      document.getElementById('summary').style.display = 'none';
      return;
    }
    var d = res.j.data;
    document.getElementById('title').textContent = d.hostName + ' 邀请你加入 S-BOT 群聊「' + d.title + '」';
    var exp = d.expiresAt ? new Date(d.expiresAt).toLocaleString() : '';
    document.getElementById('meta').textContent = (d.memberCount || 0) + ' 位成员' + (exp ? ' · 链接有效期至 ' + exp : '');
    document.getElementById('summary').textContent = d.summary || '（暂无群聊摘要）';
    setTimeout(function(){
      document.getElementById('ok').style.display = 'block';
      deepLinkNow();
    }, 900);
  }).catch(function(err){
    document.getElementById('title').textContent = '读取邀请信息失败';
    var e = document.getElementById('err');
    e.style.display = 'block';
    e.textContent = '无法连接发起人的 S-BOT，请确认发起人电脑上的 S-BOT 正在运行，并与你处于同一内网。';
  });
})();
</script>
</body>
</html>`;
}

function p2pOwnId(): string {
  return getLanIdentity().id;
}

function p2pRemoteAddress(c: any): string {
  try {
    const addr = c.env?.incoming?.socket?.remoteAddress ?? c.env?.remoteAddr ?? '';
    return String(addr).replace(/^::ffff:/, '');
  } catch {
    return '';
  }
}

async function p2pPost(host: string, port: number, path: string, body: unknown, token: string): Promise<void> {
  if (!host || !port) throw new Error('对方没有可连接的 P2P 端口');
  const res = await fetch(`http://${host}:${port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-sbot-p2p': token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`对方 P2P 请求失败 ${res.status}${text ? `：${text.slice(0, 160)}` : ''}`);
  }
}

/** 把群里的一条消息转发给所有远端真人（失败忽略，不阻塞主流程） */
async function forwardGroupMessage(
  conv: Conversation,
  msg: { id: string; authorType: string; authorId: string | null; authorName?: string | null; authorColor?: string | null; authorInitial?: string | null; role: string; text: string; parts?: unknown[]; createdAt: number },
): Promise<void> {
  const state = getP2PState(conv.id);
  if (!state || !state.peers.length) return;
  const own = getLanIdentity();
  const payload = {
    groupId: state.groupId,
    token: state.token,
    from: { id: own.id, name: own.name, host: p2pHostAddress(), port: own.port || p2pHostPort() },
    message: {
      id: msg.id,
      authorType: msg.authorType,
      authorId: msg.authorId,
      authorName: msg.authorName ?? null,
      authorColor: msg.authorColor ?? null,
      authorInitial: msg.authorInitial ?? null,
      role: msg.role,
      text: msg.text,
      parts: wireParts(msg.parts),
      createdAt: msg.createdAt,
    },
  };
  for (const peer of state.peers) {
    if (!peer.host || !peer.port) continue;
    try {
      await p2pPost(peer.host, peer.port, '/api/p2p/receive-message', payload, state.token);
    } catch { /* 对方暂时不可达 */ }
  }
}

async function p2pSummary(conv: Conversation): Promise<string> {
  const context = joinContext(conv.id, 10)
    .map((m) => `${senderName(conv, m)}：${m.text}`)
    .join('\n')
    .slice(0, 2400);
  const fallback = [
    '📋 群聊上下文摘要',
    '',
    `群聊：${conv.title}`,
    '',
    '最近在讨论',
    ...(context
      ? context.split('\n').slice(-4).map((line) => `• ${line.slice(0, 100)}`)
      : ['• 群里还没有历史发言']),
    '',
    '你加入后可以直接接着聊，之前的完整记录不会同步。',
  ].join('\n');

  const cfg = toConfig(getDefaultModel());
  if (!cfg?.apiKey) return fallback;
  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content: `你是群聊助理。用 250 字以内给刚加入的同事写一份带排版的上下文摘要：第一行「📋 群聊上下文摘要」，然后「最近在讨论」「已经对齐」「还需要确认」三段，用 • 列表，不要 Markdown 符号。群名：${conv.title}。`,
        },
        { role: 'user', content: context || '（还没有历史发言）' },
      ],
      { temperature: 0.35, maxTokens: 420 },
    );
    return reply.trim() || fallback;
  } catch {
    return fallback;
  }
}

function p2pMemberCards(conv: Conversation): P2PMemberCard[] {
  const own = p2pOwnId();
  return conv.members.map((m) => ({
    // 影子成员本身已经是全局 ID，不要再套一层前缀
    p2pId: m.memberId.startsWith('p_') ? m.memberId : `p_${own}_${m.memberId}`,
    kind: m.memberType,
    memberId: m.memberId,
    name: m.name,
    role: m.role,
    color: m.color,
    initial: m.initial,
    skills: m.memberType === 'agent' ? getAgent(m.memberId)?.skills ?? [] : undefined,
  }));
}

/* ---------- P2P 成员同步 / 远程智能体执行 ---------- */

const p2pPendingTurns = new Map<
  string,
  { resolve: (msg: P2PReplyMessage | null) => void; timer: NodeJS.Timeout }
>();

interface P2PReplyMessage {
  id?: string;
  authorType?: string;
  authorId?: string | null;
  authorName?: string | null;
  authorColor?: string | null;
  authorInitial?: string | null;
  role?: string;
  text?: string;
  parts?: unknown[];
  modelId?: string | null;
  status?: string;
  createdAt?: number;
}

/** 找到某个影子成员属于哪台远端机器（p_<peerId>_<memberId>） */
function p2pRemotePeerOf(conv: Conversation, memberId: string): { id: string; name: string; host: string; port: number } | null {
  const state = getP2PState(conv.id);
  if (!state || !memberId.startsWith('p_')) return null;
  for (const peer of state.peers) {
    if (peer.id && memberId.startsWith(`p_${peer.id}_`)) return peer;
  }
  return null;
}

/** 把最新成员列表同步给所有 peer（群主调用） */
async function p2pSyncMembers(conv: Conversation): Promise<void> {
  const state = getP2PState(conv.id);
  if (!state || !state.peers.length) return;
  const payload = {
    kind: 'members',
    groupId: state.groupId,
    token: state.token,
    members: p2pMemberCards(conv),
  };
  await Promise.allSettled(
    state.peers.map((p) => p2pPost(p.host, p.port, '/api/p2p/members', payload, state.token)),
  );
}

/** 收到的成员卡片落成本地影子成员 */
function p2pApplyMemberCards(conv: Conversation, cards: P2PMemberCard[], announce = false): void {
  for (const card of cards) {
    if (!card?.p2pId || !card?.name) continue;
    if (card.kind === 'agent') {
      upsertP2PAgent({
        id: card.p2pId,
        name: card.name,
        role: card.role,
        color: card.color,
        initial: card.initial,
        skills: card.skills,
      });
    } else {
      upsertP2PHuman({
        id: card.p2pId,
        name: card.name,
        role: card.role,
        color: card.color,
        initial: card.initial,
      });
    }
    addMember(conv.id, card.p2pId, card.kind);
    if (announce) {
      addMessage({
        conversationId: conv.id,
        authorType: 'system',
        authorId: null,
        role: 'system',
        text: card.kind === 'agent' ? `${card.name}（智能体）加入了群聊` : `${card.name} 加入了群聊`,
      });
    }
  }
}

/** 群主请求智能体所在的创建者机器执行一次发言 */
async function p2pRequestAgentTurn(
  conv: Conversation,
  memberId: string,
  localAgentId: string,
  prompt: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
): Promise<P2PReplyMessage | null> {
  const state = getP2PState(conv.id);
  const peer = p2pRemotePeerOf(conv, memberId);
  if (!state || !peer) return null;

  const turnId = `turn_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const result = new Promise<P2PReplyMessage | null>((resolve) => {
    const timer = setTimeout(() => {
      p2pPendingTurns.delete(turnId);
      resolve(null);
    }, 90_000);
    p2pPendingTurns.set(turnId, { resolve, timer });
  });

  try {
    await p2pPost(
      peer.host,
      peer.port,
      '/api/p2p/agent-turn',
      {
        kind: 'agent-turn',
        groupId: state.groupId,
        token: state.token,
        turnId,
        agentId: localAgentId,
        prompt,
        history: history.slice(-12),
      },
      state.token,
    );
  } catch {
    const pending = p2pPendingTurns.get(turnId);
    if (pending) {
      clearTimeout(pending.timer);
      p2pPendingTurns.delete(turnId);
      pending.resolve(null);
    }
  }
  return result;
}

/** 群主邀请一个内网同事：生成群 ID/token、摘要，发到对方 P2P 端口 */
app.post('/api/p2p/invite', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conversationId = String(b?.conversationId ?? '');
  const peer = b?.peer as { id?: string; name?: string; host?: string; port?: number } | undefined;
  const conv = getConversation(conversationId);
  if (!conv || conv.type !== 'group') return c.json({ ok: false, error: '只能邀请到群聊' }, 400);
  if (!peer?.id || !peer.host || !peer.port) return c.json({ ok: false, error: '对方 P2P 地址不完整' }, 400);

  const own = getLanIdentity();
  let state = getP2PState(conv.id);
  if (!state) {
    state = {
      groupId: `pg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      hostId: own.id,
      token: Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2),
      peers: [],
    };
    setP2PState(conv.id, state);
  }
  if (state.hostId !== own.id) return c.json({ ok: false, error: '只有群主能邀请成员' }, 403);

  const summary = await p2pSummary(conv);
  const invite: P2PInvite = {
    inviteId: `inv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    groupId: state.groupId,
    title: conv.title,
    token: state.token,
    summary,
    host: { id: own.id, name: own.name, host: '', port: own.port },
    members: p2pMemberCards(conv),
  };

  try {
    await p2pPost(String(peer.host), Number(peer.port), '/api/p2p/receive-invite', { kind: 'invite', ...invite }, state.token);
    return c.json({ ok: true, groupId: state.groupId, summary });
  } catch (e) {
    return c.json({ ok: false, error: String((e as Error).message ?? e) }, 502);
  }
});

/** 收到邀请：先放内存，推给界面让用户接受 */
app.post('/api/p2p/receive-invite', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  if (b?.kind !== 'invite' || !b?.inviteId || !b?.groupId) return c.json({ ok: false, error: '邀请格式不对' }, 400);
  const hostAddress = p2pRemoteAddress(c) || String(b.host?.host ?? '');
  const invite: P2PInvite = {
    inviteId: String(b.inviteId),
    groupId: String(b.groupId),
    title: String(b.title ?? '内网群聊'),
    token: String(b.token ?? ''),
    summary: String(b.summary ?? ''),
    host: {
      id: String(b.host?.id ?? ''),
      name: String(b.host?.name ?? '内网同事'),
      host: hostAddress,
      port: Number(b.host?.port ?? 0),
    },
    members: Array.isArray(b.members) ? b.members : [],
  };
  p2pInvites.set(invite.inviteId, invite);
  broadcast('p2p.invite', {
    inviteId: invite.inviteId,
    groupId: invite.groupId,
    title: invite.title,
    hostName: invite.host.name,
    summary: invite.summary,
    memberCount: invite.members.length,
  });
  return c.json({ ok: true });
});

/** 接受邀请：本地建群、写影子成员与摘要，再回报群主 */
app.post('/api/p2p/invites/:inviteId/accept', async (c) => {
  const invite = p2pInvites.get(c.req.param('inviteId'));
  if (!invite) return c.json({ ok: false, error: '邀请已失效' }, 404);

  const b = await c.req.json().catch(() => ({} as any));
  const localName = String(b?.name ?? '内网同事').trim() || '内网同事';
  const localRole = String(b?.role ?? '');
  const localColor = String(b?.color ?? '#5B8CFF');
  const localInitial = String(b?.initial ?? localName.slice(0, 1));
  const self = upsertHuman({ name: localName, role: localRole });
  const own = getLanIdentity();

  // 默认只把自己加入群聊；只有用户明确勾选「带入我的智能体」时才同步智能体元数据卡片
  const includeAgents = b?.includeAgents === true;
  const ownAgents: P2PMemberCard[] = includeAgents
    ? listAgents()
        // 影子成员（p_ 开头）属于别的机器，不能再被当成自家智能体二次分享
        .filter((a) => a.visibility !== 'private' && !a.id.startsWith('p_'))
        .slice(0, 4)
        .map((a) => ({
          p2pId: `p_${own.id}_${a.id}`,
          kind: 'agent' as const,
          memberId: a.id,
          name: a.name,
          role: a.role,
          color: a.color,
          initial: a.initial,
          skills: a.skills,
        }))
    : [];

  const memberIds: string[] = [self.id];
  for (const card of ownAgents) memberIds.push(card.memberId);
  for (const card of invite.members.slice(0, 6)) {
    if (!card?.p2pId || !card?.name) continue;
    if (card.kind === 'agent') {
      upsertP2PAgent({
        id: card.p2pId,
        name: card.name,
        role: card.role,
        color: card.color,
        initial: card.initial,
        skills: card.skills,
      });
    } else {
      upsertP2PHuman({
        id: card.p2pId,
        name: `${card.name}（内网）`,
        role: card.role,
        color: card.color,
        initial: card.initial,
      });
    }
    memberIds.push(card.p2pId);
  }

  if (memberIds.length < 2) return c.json({ ok: false, error: '邀请里没有可加入的成员' }, 400);
  const conv = createGroup(invite.title, memberIds.slice(0, 10));
  setP2PState(conv.id, {
    groupId: invite.groupId,
    hostId: invite.host.id,
    token: invite.token,
    peers: [{
      id: invite.host.id,
      name: invite.host.name,
      host: invite.host.host,
      port: invite.host.port,
      token: invite.token,
    }],
  });

  const shadowAgent = conv.members.find((m) => m.memberType === 'agent');
  if (shadowAgent) {
    addMessage({
      conversationId: conv.id,
      authorType: 'agent',
      authorId: shadowAgent.memberId,
      role: 'assistant',
      text: invite.summary || '📋 群聊上下文摘要\n\n你已加入群聊，之前的完整记录不会同步。',
      parts: [{ type: 'context-summary' }],
    });
  }

  try {
    await p2pPost(
      invite.host.host,
      invite.host.port,
      '/api/p2p/accept',
      {
        kind: 'accept',
        groupId: invite.groupId,
        token: invite.token,
        peer: { id: own.id, name: localName, port: own.port },
        human: {
          p2pId: `p_${own.id}_${self.id}`,
          name: localName,
          role: localRole,
          color: localColor,
          initial: localInitial,
        },
        agents: ownAgents,
      },
      invite.token,
    );
  } catch {
    /* 群主暂时不可达，本地群先建好 */
  }

  p2pInvites.delete(invite.inviteId);
  return c.json({ data: conv });
});

app.post('/api/p2p/invites/:inviteId/decline', (c) => {
  p2pInvites.delete(c.req.param('inviteId'));
  return c.json({ ok: true });
});

/** 生成 7 天有效的群邀请链接（只有群主可以生成） */
app.post('/api/p2p/invite-link', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conv = getConversation(String(b?.conversationId ?? ''));
  if (!conv || conv.type !== 'group') return c.json({ ok: false, error: '只能从群聊生成邀请链接' }, 400);
  const link = createP2PLinkInvite(conv);
  if (!link.ok) return c.json({ ok: false, error: link.error }, link.status as any);
  return c.json({
    ok: true,
    url: link.url,
    deepLink: link.deepLink,
    inviteToken: link.token,
    host: link.host,
    port: link.port,
    expiresAt: link.expiresAt,
  });
});

/** 落地页公开信息（不含群 token） */
app.get('/api/p2p/join-info/:token', async (c) => {
  const token = c.req.param('token');
  if (!/^[a-zA-Z0-9_-]+$/.test(token)) return c.json({ ok: false, error: '邀请链接格式不正确' }, 400);
  const built = await buildP2PLinkInvitePayload(token);
  if (!built.ok) return c.json({ ok: false, error: built.error }, built.status as any);
  const p = built.payload;
  return c.json({
    data: {
      title: p.title,
      hostName: p.host.name,
      summary: p.summary,
      memberCount: p.memberCount,
      expiresAt: p.expiresAt,
    },
  });
});

/** 接收方 S-BOT 读取完整邀请载荷（含群 token，仅持有邀请链接者可读） */
app.get('/api/p2p/join-payload/:token', async (c) => {
  const token = c.req.param('token');
  if (!/^[a-zA-Z0-9_-]+$/.test(token)) return c.json({ ok: false, error: '邀请链接格式不正确' }, 400);
  const built = await buildP2PLinkInvitePayload(token);
  if (!built.ok) return c.json({ ok: false, error: built.error }, built.status as any);
  return c.json({ data: built.payload });
});

/** 在浏览器打开的邀请落地页：展示群信息并唤起 sbot:// 协议 */
app.get('/join/:token', (c) => {
  const token = c.req.param('token');
  if (!/^[a-zA-Z0-9_-]+$/.test(token)) return c.text('邀请链接格式不正确', 400);
  c.header('cache-control', 'no-store');
  return c.html(p2pJoinLandingHtml(token));
});

/** 接收方 S-BOT 通过链接读取邀请信息（用于确认弹窗） */
app.post('/api/p2p/link-invite-info', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const host = String(b?.host ?? '').trim();
  const port = Number(b?.port ?? 0);
  const invite = String(b?.invite ?? '').trim();
  if (!invite) return c.json({ ok: false, error: '邀请码为空' }, 400);
  const r = await fetchP2PLinkPayloadFromHost(host, port, invite);
  if (!r.ok) return c.json({ ok: false, error: r.error }, r.status as any);
  const d = r.data;
  return c.json({
    data: {
      title: String(d.title ?? 'S-BOT 群聊'),
      hostName: String(d.host?.name ?? '同事'),
      summary: String(d.summary ?? ''),
      memberCount: Array.isArray(d.members) ? d.members.length : 0,
      expiresAt: Number(d.expiresAt ?? 0) || null,
      host: r.host,
      port: r.port,
      invite,
    },
  });
});

/** 接收方 S-BOT 确认加入：按链接从群主拉取邀请载荷并加入群聊 */
app.post('/api/p2p/link-invites/accept', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const host = String(b?.host ?? '').trim();
  const port = Number(b?.port ?? 0);
  const invite = String(b?.invite ?? '').trim();
  if (!invite) return c.json({ ok: false, error: '邀请码为空' }, 400);
  const r = await fetchP2PLinkPayloadFromHost(host, port, invite);
  if (!r.ok) return c.json({ ok: false, error: r.error }, r.status as any);
  const d = r.data;
  const payload: P2PInvite = {
    inviteId: '',
    groupId: String(d.groupId ?? ''),
    title: String(d.title ?? 'S-BOT 群聊'),
    token: String(d.token ?? ''),
    summary: String(d.summary ?? ''),
    host: {
      id: String(d.host?.id ?? ''),
      name: String(d.host?.name ?? '内网同事'),
      host: r.host,
      port: r.port,
    },
    members: Array.isArray(d.members) ? d.members : [],
  };
  if (!payload.groupId || !payload.token || !payload.host.id) {
    return c.json({ ok: false, error: '邀请载荷不完整' }, 502);
  }
  const accepted = await acceptP2PLinkPayload(payload, {
    name: typeof b?.name === 'string' ? b.name : '',
    role: typeof b?.role === 'string' ? b.role : '',
    color: typeof b?.color === 'string' ? b.color : '',
    initial: typeof b?.initial === 'string' ? b.initial : '',
    includeAgents: b?.includeAgents === true,
  });
  if (!accepted.ok) return c.json({ ok: false, error: accepted.error }, accepted.status as any);
  return c.json({ data: accepted.conv, already: accepted.already });
});

/** 群主收到接受：把新成员写成影子真人，记下 peer */
app.post('/api/p2p/accept', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conv = findConversationByP2PGroup(String(b?.groupId ?? ''));
  if (!conv) return c.json({ ok: false, error: '群不存在' }, 404);
  const state = getP2PState(conv.id);
  if (!state || state.token !== String(b?.token ?? '')) return c.json({ ok: false, error: '群 token 不匹配' }, 403);

  const human = b?.human as { p2pId?: string; name?: string; role?: string; color?: string; initial?: string } | undefined;
  if (human?.p2pId && human.name) {
    const maxHumans = conv.maxHumans ?? 10;
    const humanCount = conv.members.filter((m) => m.memberType === 'human').length;
    if (maxHumans > 0 && humanCount >= maxHumans) {
      return c.json({ ok: false, error: `群聊真人已达上限（最多 ${maxHumans} 人）` }, 403);
    }
    upsertP2PHuman({
      id: human.p2pId,
      name: human.name,
      role: human.role,
      color: human.color,
      initial: human.initial,
    });
    addMember(conv.id, human.p2pId, 'human');
    addMessage({
      conversationId: conv.id,
      authorType: 'system',
      authorId: null,
      role: 'system',
      text: `${human.name} 加入了群聊`,
    });
  }

  // 对方接受邀请时一起带来的智能体卡片
  const agents = Array.isArray(b?.agents) ? (b.agents as P2PMemberCard[]) : [];
  if (agents.length) p2pApplyMemberCards(conv, agents.slice(0, 6), true);

  const peer = b?.peer as { id?: string; name?: string; port?: number } | undefined;
  if (peer?.id) {
    const host = p2pRemoteAddress(c);
    const peers = state.peers.filter((p) => p.id !== peer.id);
    peers.push({
      id: peer.id,
      name: String(peer.name ?? '内网同事'),
      host,
      port: Number(peer.port ?? 0),
      token: state.token,
    });
    setP2PState(conv.id, { peers });
  }

  // 新成员 / 新智能体加入后，把最新成员列表同步给所有客户端
  const fresh = getConversation(conv.id);
  if (fresh) void p2pSyncMembers(fresh);
  return c.json({ ok: true });
});

/* ---------- P2P 成员同步 / 远程智能体执行端点 ---------- */

/** 群主同步成员列表（新成员加入后调用） */
app.post('/api/p2p/members', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conv = findConversationByP2PGroup(String(b?.groupId ?? ''));
  if (!conv) return c.json({ ok: false, error: '群不存在' }, 404);
  const state = getP2PState(conv.id);
  if (!state || state.token !== String(b?.token ?? '')) return c.json({ ok: false, error: '群 token 不匹配' }, 403);
  const cards = Array.isArray(b?.members) ? (b.members as P2PMemberCard[]) : [];
  p2pApplyMemberCards(conv, cards);
  return c.json({ ok: true });
});

/** 群主请求某台机器执行它自己的智能体 */
app.post('/api/p2p/agent-turn', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conv = findConversationByP2PGroup(String(b?.groupId ?? ''));
  if (!conv) return c.json({ ok: false, error: '群不存在' }, 404);
  const state = getP2PState(conv.id);
  if (!state || state.token !== String(b?.token ?? '')) return c.json({ ok: false, error: '群 token 不匹配' }, 403);

  const agent = getAgent(String(b?.agentId ?? ''));
  if (!agent) return c.json({ ok: false, error: '本机没有这个智能体' }, 404);
  const turnId = String(b?.turnId ?? '');
  if (!turnId) return c.json({ ok: false, error: 'turnId required' }, 400);
  const prompt = String(b?.prompt ?? '');
  const history = Array.isArray(b?.history)
    ? (b.history as Array<{ role?: string; content?: string }>)
        .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .map((m) => ({ role: m.role as 'user' | 'assistant', content: String(m.content).slice(0, 12_000) }))
    : [];

  const hostPeer = state.peers.find((p) => p.id === state.hostId) ?? state.peers[0];
  if (!hostPeer) return c.json({ ok: false, error: '群主地址未知' }, 400);

  const model = (agent.modelId ? getModel(agent.modelId) : null) || getDefaultModel();
  const cfg = toConfig(model);
  let full = '';
  try {
    for await (const delta of generateReply(
      {
        agentName: agent.name,
        agentRole: agent.role,
        systemPrompt: agent.systemPrompt,
        behaviorPrompt: agentBehaviorPrompt(agent),
        modelParams: normalizeModelParams(agent.modelParams),
        skills: agent.skills,
        history,
        userText: prompt,
        modelConfig: cfg,
      },
      cfg,
    )) {
      full += delta;
    }
  } catch {
    full = '';
  }
  if (!full.trim()) full = '我这边暂时没能生成回复，稍后再试。';

  const own = p2pOwnId();
  const message: P2PReplyMessage = {
    id: `msg_${turnId}`,
    authorType: 'agent',
    authorId: `p_${own}_${agent.id}`,
    authorName: agent.name,
    authorColor: agent.color,
    authorInitial: agent.initial,
    role: 'assistant',
    text: full,
    parts: [],
    modelId: model?.id ?? null,
    status: 'done',
    createdAt: Date.now(),
  };

  try {
    await p2pPost(
      hostPeer.host,
      hostPeer.port,
      '/api/p2p/agent-reply',
      { kind: 'agent-reply', groupId: state.groupId, token: state.token, turnId, message },
      state.token,
    );
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, error: String((e as Error).message ?? e) }, 502);
  }
});

/** 创建者机器把智能体回复送回群主 */
app.post('/api/p2p/agent-reply', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conv = findConversationByP2PGroup(String(b?.groupId ?? ''));
  if (!conv) return c.json({ ok: false, error: '群不存在' }, 404);
  const state = getP2PState(conv.id);
  if (!state || state.token !== String(b?.token ?? '')) return c.json({ ok: false, error: '群 token 不匹配' }, 403);

  const turnId = String(b?.turnId ?? '');
  const pending = p2pPendingTurns.get(turnId);
  if (!pending) return c.json({ ok: false, error: '这次发言已超时' }, 404);
  clearTimeout(pending.timer);
  p2pPendingTurns.delete(turnId);
  const msg = b?.message as P2PReplyMessage | undefined;
  pending.resolve(msg?.id && typeof msg.text === 'string' ? msg : null);
  return c.json({ ok: true });
});

/** 登录客户端的心跳；带上 x-sbot-user 或 { humanId } */
app.post('/api/presence', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const id = String(c.req.header('x-sbot-user') ?? b?.humanId ?? '').trim();
  if (!id) return c.json({ ok: false, error: 'humanId required' }, 400);
  const h = getHuman(id);
  if (!h) return c.json({ ok: false, error: 'human not found' }, 404);
  if (getSettings().presenceOffline) {
    return c.json({ ok: true, data: { id, online: false, offline: true } });
  }
  markHumanOnline(id);
  return c.json({ ok: true, data: { id, online: true } });
});

/** 手动切换在线/离线：离线后不发心跳、不广播局域网身份 */
app.post('/api/presence/status', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const offline = b?.offline === true;
  const id = String(c.req.header('x-sbot-user') ?? b?.humanId ?? '').trim();
  saveSettings({ presenceOffline: offline });
  setLanPaused(offline);
  if (id) {
    const h = getHuman(id);
    if (h) {
      if (offline) {
        // 立刻把 last_seen 清掉：本机列表和后续查询都不会再显示我在线
        touchHumanSeen(id, 0);
        onlineMemo.delete(id);
        broadcast('presence', { humanId: id, name: h.name, online: false });
      } else {
        markHumanOnline(id);
        broadcast('presence', { humanId: id, name: h.name, online: true });
      }
    }
  }
  return c.json({ data: { offline, online: !offline } });
});

/** 找同事：服务端合并 S-BOT 本地真人和 Mattermost 用户，按关键字搜索 */
app.get('/api/colleagues', async (c) => {
  const q = String(c.req.query('q') ?? '').trim();
  const lower = q.toLowerCase();
  const self = c.req.header('x-sbot-user') ?? '';

  const local = humansWithPresence()
    .filter((h) => h.id !== self)
    .filter((h) => !lower || h.name.toLowerCase().includes(lower) || h.role.toLowerCase().includes(lower))
    .map((h) => ({
      source: 'local' as const,
      id: h.id,
      name: h.name,
      role: h.role,
      online: h.online,
      status: h.online ? 'online' : 'offline',
      simulated: !!h.simulated,
      username: null as string | null,
      color: h.color,
      initial: h.initial,
    }))
    .sort((a, b) => Number(b.online) - Number(a.online));

  const mm = await getMattermostStatus();
  let external: Array<{
    source: 'mattermost';
    id: string;
    name: string;
    role: string;
    online: boolean;
    status: string;
    simulated: boolean;
    username: string;
    color: string | null;
    initial: string;
  }> = [];
  let mmError = mm.error;

  if (mm.ok && (q || mm.mock)) {
    try {
      external = (await searchMattermostUsers(q)).map((u) => ({
        source: 'mattermost' as const,
        id: u.id,
        name: u.name,
        role: u.role,
        online: u.online,
        status: u.status,
        simulated: false,
        username: u.username,
        color: null,
        initial: u.name.slice(0, 1),
      }));
    } catch (e) {
      mmError = String((e as Error).message ?? e);
    }
  }

  return c.json({
    data: [...local, ...external],
    meta: { mattermost: { ...mm, error: mmError }, query: q },
  });
});

app.get('/api/mattermost/status', async (c) => c.json({ data: await getMattermostStatus() }));
app.get('/api/mattermost/bridge/status', (c) => c.json({ data: mattermostBridgeStatus() }));

/** 侧边栏「同事」目录：当前 Mattermost 账号所在团队的同事（带在线状态与本地私聊映射） */
app.get('/api/mattermost/users', async (c) => {
  const q = String(c.req.query('q') ?? '').trim();
  try {
    const list = await listMattermostUsers(q, 200);
    return c.json({
      data: list.map((u) => ({
        id: u.id,
        username: u.username,
        name: u.name,
        role: u.role,
        status: u.status,
        online: u.online,
        initial: u.name.slice(0, 1),
        humanId: mattermostHumanId(u.id),
      })),
      meta: { mattermost: await getMattermostStatus() },
    });
  } catch (e) {
    return c.json({ data: [], error: String((e as Error)?.message ?? e) }, 502);
  }
});

/** 点击 Mattermost 同事：打开/创建绑定到 Mattermost 私聊的 S-BOT 会话 */
app.post('/api/mattermost/dm', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const userId = String(b?.userId ?? '').trim();
  if (!userId) return c.json({ error: 'userId required' }, 400);
  try {
    const data = await openMattermostDmForUser(userId);
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 查看模拟 Mattermost 发出的私信（联调用） */
app.get('/api/mattermost/mock/posts', (c) => c.json({ data: getMockMattermostPosts() }));

/** 邀请更多：通过 Mattermost 给指定账号发一条私信 */
app.post('/api/mattermost/invite', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const username = String(b?.username ?? '').trim().replace(/^@/, '');
  if (!username) return c.json({ ok: false, error: '请填写 Mattermost 账号' }, 400);

  const uid = c.req.header('x-sbot-user') ?? '';
  const inviter = uid ? getHuman(uid)?.name : null;
  const message = String(b?.message ?? '').trim()
    || `${inviter ? `${inviter}邀请` : '邀请'}你来 S-BOT 一起协作，打开 S-BOT 就能看到会话。`;

  const result = await sendMattermostDm(username, message);
  return c.json(result, result.ok ? 200 : 400);
});

/** 机器人可发消息的频道列表（未配置时返回模拟频道） */
app.get('/api/mattermost/channels', async (c) => {
  try {
    const conversationId = String(c.req.query('conversationId') ?? '');
    const data = await listMattermostChannels();
    return c.json({
      data,
      meta: { defaultChannelId: conversationId ? linkedMattermostChannelId(conversationId) : null },
    });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** 把 S-BOT 群聊邀请卡片发到指定 Mattermost 频道（含 7 天有效加入链接） */
app.post('/api/mattermost/group-invite', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conversationId = String(b?.conversationId ?? '');
  const channelId = String(b?.channelId ?? '').trim();
  if (!channelId) return c.json({ ok: false, error: '请选择要发送到的 Mattermost 频道' }, 400);
  const conv = getConversation(conversationId);
  if (!conv || conv.type !== 'group') return c.json({ ok: false, error: '只能从群聊发送邀请' }, 400);
  const link = createP2PLinkInvite(conv);
  if (!link.ok) return c.json({ ok: false, error: link.error }, link.status as any);

  const uid = c.req.header('x-sbot-user') ?? '';
  const inviter = uid ? getHuman(uid)?.name : null;
  const note = String(b?.message ?? '').trim();
  const summary = (await p2pLinkSummary(link.token, conv)).replace(/\r/g, '').slice(0, 700);
  const days = Math.round(P2P_LINK_TTL / 86400000);
  const body = [
    note,
    `**${inviter ? `${inviter} ` : ''}邀请你加入 S-BOT 群聊「${conv.title}」**`,
    `成员：${conv.members.length} 位 · 链接 ${days} 天内有效`,
    summary,
    `👉 [点击加入 S-BOT 群聊](${link.url})`,
    '> 需要电脑已安装并启动 S-BOT，并与发起人网络互通。',
  ].filter(Boolean).join('\n\n');
  const result = await sendMattermostChannel(channelId, body);
  if (!result.ok) return c.json({ ...result, url: link.url, error: result.error || '发送邀请失败' }, 400);
  return c.json({
    ...result,
    url: link.url,
    deepLink: link.deepLink,
    inviteToken: link.token,
    expiresAt: link.expiresAt,
  });
});

/** 把一段信息转发到指定频道的信道（Mattermost channel） */
app.post('/api/mattermost/forward', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const channelId = String(b?.channelId ?? '').trim();
  const message = String(b?.message ?? '').trim();
  if (!channelId) return c.json({ ok: false, error: '请选择要转发到的频道' }, 400);
  if (!message) return c.json({ ok: false, error: '要转发的内容不能为空' }, 400);
  const result = await sendMattermostChannel(channelId, message);
  return c.json(result, result.ok ? 200 : 400);
});

/** 所有客户端共享的事件流：新消息、任务、成员变化 */
app.get('/api/events', (c) => {
  return streamSSE(c, async (stream) => {
    const listener = (event: unknown) => {
      const e = event as { type: string };
      void stream.writeSSE({ event: e.type, data: JSON.stringify(event) });
    };
    bus.on('event', listener);
    await stream.writeSSE({ event: 'ready', data: '{}' });

    await new Promise<void>((resolve) => {
      const ping = setInterval(() => {
        void stream.writeSSE({ event: 'ping', data: '{}' });
      }, 15000);
      stream.onAbort(() => {
        clearInterval(ping);
        resolve();
      });
    });
    bus.off('event', listener);
  });
});

/* ---------- 模型 ---------- */

app.get('/api/models', (c) => c.json({ data: listModels() }));

/** 模型服务可观测状态：并发上限、运行中/排队中明细、冷却模型、最近路由记录 */
app.get('/api/models/status', (c) => {
  const scheduler = modelSchedulerStatus();
  const routes = listRouteLog(30);
  return c.json({
    data: {
      ...scheduler,
      cooling: listCoolingModels(),
      routes,
      lastRoute: routes[0] ?? null,
      generatedAt: Date.now(),
    },
  });
});

/** 用量汇总：引擎统计（token/成本）+ 直连路径落库的用量，按模型聚合 */
app.get('/api/usage/summary', async (c) => {
  const days = Math.min(365, Math.max(1, Number(c.req.query('days') ?? 30) || 30));
  const now = Date.now();
  const from = now - days * 24 * 3600 * 1000;
  const todayFrom = new Date();
  todayFrom.setHours(0, 0, 0, 0);

  const [engineAll, engineToday] = await Promise.all([engineStats(from, now), engineStats(todayFrom.getTime(), now)]);
  const localAll = usageTotals(from);
  const localToday = usageTotals(todayFrom.getTime());

  const models = listModels();
  const findEngine = (list: typeof engineAll, m: typeof models[number]) => {
    if (!list) return null;
    return list.models.find((x) => x.id === m.model || x.id.endsWith('/' + m.model) || x.id.endsWith(m.model)) ?? null;
  };

  const rows = models.map((m) => {
    const eAll = findEngine(engineAll, m);
    const eToday = findEngine(engineToday, m);
    const lAll = localAll.find((x) => x.modelId === m.id);
    const lToday = localToday.find((x) => x.modelId === m.id);
    const tokensIn = (eAll?.tokensIn ?? 0) + (lAll?.tokensIn ?? 0);
    const tokensOut = (eAll?.tokensOut ?? 0) + (lAll?.tokensOut ?? 0);
    const cost = (eAll?.cost ?? 0) + (lAll?.cost ?? 0) + ((tokensIn / 1e6) * (m.inputPrice ?? 0) + (tokensOut / 1e6) * (m.outputPrice ?? 0));
    return {
      id: m.id,
      name: m.name,
      model: m.model,
      tokensIn,
      tokensOut,
      cost,
      todayTokensIn: (eToday?.tokensIn ?? 0) + (lToday?.tokensIn ?? 0),
      todayTokensOut: (eToday?.tokensOut ?? 0) + (lToday?.tokensOut ?? 0),
      todayCost: (eToday?.cost ?? 0) + (lToday?.cost ?? 0),
      steps: eAll?.steps ?? 0,
    };
  });

  return c.json({
    data: {
      days,
      models: rows,
      totals: {
        tokensIn: rows.reduce((n, r) => n + r.tokensIn, 0),
        tokensOut: rows.reduce((n, r) => n + r.tokensOut, 0),
        cost: rows.reduce((n, r) => n + r.cost, 0),
      },
      engine: !!engineAll,
    },
  });
});

/** 轻量测评模型：延迟 + 工具调用格式，顺便把上下文长度/价格标签写进 meta */
/** ---------- 连接拓扑（客户端 → 各服务/模型） ---------- */

let topologyCache: { at: number; data: unknown } | null = null;
/** 正在探测中的拓扑请求：并发到达的请求共享同一次结果，避免重复等 Mattermost / RAGFlow 超时 */
let topologyInFlight: Promise<unknown> | null = null;

/**
 * 各服务在「S-BOT 作为内网大脑」里的定位：
 * purpose 显示在节点卡片上，about 在右侧详情里解释 是什么 / 为什么需要 / 以什么形式存在。
 */
const SERVICE_DOCS: Record<string, { role: string; purpose: string; what: string; why: string; form: string }> = {
  client: {
    role: '大脑本体',
    purpose: '内网大脑：统一调度模型、工具与同事',
    what: '本地运行的 S-BOT 客户端，是会话、任务、模型、技能和工具的调度中心。',
    why: '把分散在内网的模型、执行引擎、文档、知识库、代码仓库和同事连成一个整体，用一套对话把事情做完。',
    form: '桌面客户端（Electron）+ 本地服务端（8787），数据留在本机和部门内，不依赖外网。',
  },
  engine: {
    role: '手脚',
    purpose: '手脚：把大脑的决策变成真实操作',
    what: '本地智能体执行引擎（OpenCode），负责读写代码、执行命令、调用 MCP 工具、维护工作区。',
    why: '模型只会输出文字；引擎让它能真正改文件、跑测试、操作本机，是 S-BOT 从「会聊」到「会做」的关键。',
    form: '随客户端启动的本机子进程，通过 HTTP 接入；智能体、技能、MCP 都跑在它上面。',
  },
  browser: {
    role: '眼睛与手',
    purpose: '眼睛与手：操作没有 API 的内网系统',
    what: '基于 Playwright 的浏览器工具，可打开页面、点击、填表、截图、读取页面内容。',
    why: '内网很多系统只有界面没有接口；有了它，S-BOT 能代你登录查询、填单、巡检页面。',
    form: '本地 MCP 服务 + 离线 Chromium（安装包自带 offline-kit），点「加载浏览器插件」后解压启用。',
  },
  office: {
    role: '办公产出',
    purpose: '办公产出：直接生成可交付的文档表格',
    what: '读写 Word / Excel / PPT / PDF 的本地能力。',
    why: '任务成果往往是要交的文档；S-BOT 可以直接产出成品，而不是只给一段文字再手工排版。',
    form: '本地 Python 虚拟环境 + Office 插件，以工具形式挂到智能体上，在设置里一键安装。',
  },
  jmeter: {
    role: '压测工具',
    purpose: '压测：按确认的接口顺序压测并输出 SLA 报告',
    what: '基于本机 Apache JMeter 的压测 MCP 工具：把确认后的接口顺序与测试方案生成 .jmx，后台异步执行压测，支持进度查询/中途停止，并解析 JTL 输出性能报告。',
    why: '业务上线前需要验证接口在并发下的 TPS、响应时间与错误率；S-BOT 把「读代码梳理接口 → 确认方案 → 生成 .jmx → 后台压测 → 分析报告」串成闭环。',
    form: '本地 MCP 服务（sbot-jmeter）+ 本机安装的 JMeter（设置 → 压测（JMeter MCP）填写 jmeter.bat 或 JMETER_HOME），S-BOT 不内置 JMeter。',
  },
  penpot: {
    role: '设计协作',
    purpose: '设计协作：在 Penpot 里设计页面、只读评审并转成代码',
    what: 'Penpot MCP 远程集成：智能体可读取/创建设计页面与组件、按现有设计规范做只读评审，并把设计稿转换为 Vue2 / Vue3 / React 代码；可配合 Playwright 做生成页面截图对比。',
    why: '把设计稿到代码的链路接进 S-BOT，复用 Penpot 里的组件和设计 token，减少手工搬运和设计走查成本。',
    form: 'Penpot 远程 MCP（设置 → 设计（Penpot MCP）填写 Penpot 地址 + MCP Key，Key 加密存储）；通过 <地址>/mcp/stream 接入，评审时强制只读，设计生成可直接写入；设计转代码用 Playwright 截图对比。',
  },
  ragflow: {
    role: '记忆',
    purpose: '记忆：回答前先查企业知识库',
    what: '检索增强（RAG）知识库，先检索文档片段，再交给模型组织答案。',
    why: '模型不知道公司制度、规范和项目资料；接上知识库，S-BOT 的回答有依据、可追溯来源。',
    form: '远程 RAGFlow 服务（地址 + API Key），启用后注册 kb_search 工具；未配置时不启用。',
  },
  seafile: {
    role: '知识库资料源',
    purpose: '资料源：把 Seafile 云盘文件增量同步进知识库',
    what: '内网 Seafile 云盘客户端，按资料库/目录读取文档并推送到 RAGFlow 数据集。',
    why: '团队资料持续更新在 Seafile 里，自动同步到 RAGFlow 后，智能体检索的内容才能保持最新，不用手工上传。',
    form: 'Seafile API（只读专用账号）+ 定时增量同步：按内容哈希去重、解析状态轮询、只删除本程序管理的 RAGFlow 文档。',
  },
  gitlab: {
    role: '代码协作',
    purpose: '代码协作：围绕真实仓库和 MR 工作',
    what: 'GitLab 集成：仓库绑定、分支与提交、MR diff、AI 审查回写、CI 审查报告同步、任务关联。',
    why: '让大脑看真实代码而不是粘贴片段；审查结论可以直接变成任务，形成「审查 → 修复 → 验证」的闭环。',
    form: 'GitLab REST API + Access Token，支持 gitlab.com 或内网自建；MR 通知实时推送到客户端。',
  },
  mattermost: {
    role: '消息出口',
    purpose: '消息出口：把结果发到团队频道',
    what: 'Mattermost 机器人集成，可把日报、告警、任务进展发到频道。',
    why: '让团队在平时用的聊天工具里直接看到 S-BOT 的产出，不用再打开客户端。',
    form: 'Mattermost Bot Token + 频道，支持内网自建；未配置时使用本地模拟。',
  },
  center: {
    role: '共享中心 + 工作台账',
    purpose: '共享中心：智能体、技能与工作台账',
    what: '创新攻坚小组技术组件维护中心（10.201.2.38:8085）：既记录组件、项目、任务、问题、评论、日报、通知公告与统计，也作为智能体和技能的服务端，统一托管大家发布的智能体、技能与提示词。',
    why: '一个人调好的智能体和技能，团队可以直接浏览、下载复用，不用各自重复配置；同时任务和日报自动登记，工作留痕可统计。',
    form: '内网 Web 服务 + 接口/MCP 工具，默认地址 10.201.2.38:8085；客户端可查看完整定义并同步到本机，也可把自己的智能体、技能上传共享；连不上时提示配置服务端。',
  },
  notice: {
    role: '公告来源',
    purpose: '公告来源：主动拉取技术组件中心通知公告',
    what: '消息中心除了 GitLab 通知外，还聚合技术组件中心的已发布通知公告：标题、正文、发布人、发布时间、置顶与浏览/点赞数。',
    why: '团队公告常发在技术组件中心，和 GitLab 通知分散在两处；聚合到消息中心后可以统一查看、标已读，还能一键让智能体解读或生成跟进任务。',
    form: '复用设置里的技术组件中心地址，服务端启动后立即拉取并每 2 分钟调用 /item/notice/listAll；首次同步最近 7 天内发布的公告标未读，之后新公告/内容更新重新标未读；只保留 status=PUBLISHED。',
  },
  lan: {
    role: '协同',
    purpose: '协同：同事之间点对点互通',
    what: '局域网同事发现与 P2P 通信，可互发消息、传文件、转交任务。',
    why: '一个大脑不够时，多台 S-BOT 可以协作：把任务转交给有相应模型或数据的同事。',
    form: 'UDP 广播 + HTTP 直连，仅局域网内可见；离线后停止广播。',
  },
};

app.get('/api/topology', async (c) => {
  const force = c.req.query('refresh') === '1';
  if (!force && topologyCache && Date.now() - topologyCache.at < 20_000) {
    return c.json({ data: topologyCache.data });
  }
  if (topologyInFlight) return c.json({ data: await topologyInFlight });
  const pending = (async () => {
  const s = getSettings();
  const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
    Promise.race([p.catch(() => null), new Promise<null>((res) => setTimeout(() => res(null), ms))]);

  const [mm, rf] = await Promise.all([
    withTimeout(getMattermostStatus(), 3000),
    s.ragflowBaseUrl && s.ragflowApiKey ? withTimeout(ragflowStatus(), 4000) : Promise.resolve(null),
  ]);

  const engine = getOpencodeStatus();
  const office = officeStatus();
  const browser = browserKitStatus();
  const center = reporterStatus();
  const notices = centerNoticeStatus();
  const peers = getLanPeers();
  const models = listModels();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const usageByModel = new Map(usageTotals(today.getTime()).map((u) => [u.modelId, u]));

  const node = (input: {
    id: string; name: string; sub: string; kind: 'infra' | 'model' | 'service' | 'data';
    status: 'online' | 'warn' | 'offline';
    icon: string; detail: string; address?: string; meta?: Record<string, unknown>;
  }) => {
    const doc = SERVICE_DOCS[input.id];
    return { ...input, meta: { ...(input.meta ?? {}), ...(doc ? { purpose: doc.purpose, about: doc } : {}) } };
  };

  const nodes = [
    node({
      id: 'client', name: 'S-BOT 客户端', sub: 'CLIENT APP', kind: 'infra', status: 'online', icon: 'client',
      detail: '本地客户端，按设置面板里的连接配置发起模型与工具调用。',
      address: '本机', meta: { version: process.env.SBOT_APP_VERSION ?? '', agents: listAgents().length, conversations: listConversations().length },
    }),
    node({
      id: 'engine', name: '执行引擎', sub: 'OPENCODE', kind: 'infra',
      status: engine.available ? (engine.running ? 'online' : 'warn') : 'offline', icon: 'engine',
      detail: engine.error || (engine.running ? '引擎正在运行，可读写文件、跑命令。' : '引擎已就绪，收到第一条消息时启动。'),
      address: engine.version ? `v${engine.version}` : '未检测到',
      meta: { running: !!engine.running, bin: engine.bin ?? '' },
    }),
    node({
      id: 'browser', name: '浏览器插件', sub: 'PLAYWRIGHT MCP', kind: 'service',
      status: s.browserEnabled && browser.kitReady ? 'online' : s.browserEnabled ? 'warn' : 'offline', icon: 'browser',
      detail: browser.kitReady ? '离线包已解压，智能体可使用浏览器工具。' : '还没加载离线包，去设置里点「加载浏览器插件」。',
      address: browser.dir || '未解压', meta: { enabled: s.browserEnabled, kitReady: browser.kitReady },
    }),
    node({
      id: 'office', name: 'Office 工具', sub: 'DOCX / PPTX', kind: 'service',
      status: office.enabled && office.pluginReady && office.pythonReady && office.venvReady && office.skillReady ? 'online' : office.enabled ? 'warn' : 'offline', icon: 'office',
      detail: office.pluginReady && office.pythonReady ? 'Python 环境和插件已就绪，可读写 Word/PPT。' : '还没安装，去设置里点「加载并安装」。',
      address: office.enabled ? '已启用' : '未启用', meta: { pythonReady: office.pythonReady, venvReady: office.venvReady, pluginReady: office.pluginReady },
    }),
    (() => {
      const jmPath = (s.jmeterPath ?? '').trim();
      let jmBin = '';
      let jmOk = false;
      if (s.jmeterEnabled && jmPath) {
        try { jmBin = resolveJmeterBin(jmPath); jmOk = true; } catch { jmOk = false; }
      }
      return node({
        id: 'jmeter', name: 'JMeter 压测', sub: 'JMETER MCP', kind: 'service', icon: 'jmeter',
        status: s.jmeterEnabled ? (jmOk ? 'online' : 'warn') : 'offline',
        detail: !s.jmeterEnabled
          ? '未启用：去「设置 → 压测（JMeter MCP）」填写本机 JMeter 地址并启用。'
          : jmOk
            ? '已配置本机 JMeter，智能体可生成 .jmx、后台异步压测并输出 SLA 分析报告。'
            : '已启用但找不到 JMeter 可执行文件，请检查设置里的 JMeter 地址。',
        address: jmPath || '未配置',
        meta: { enabled: s.jmeterEnabled, path: jmPath, bin: jmBin, ok: jmOk },
      });
    })(),
    (() => {
      const penpotUrl = s.penpotUrl || DEFAULT_PENPOT_URL;
      const configured = s.penpotEnabled && !!s.penpotMcpKey;
      const enabledNoKey = s.penpotEnabled && !s.penpotMcpKey;
      const ps = penpotStatusSnapshot();
      let penpotStatus: 'online' | 'warn' | 'offline' = configured ? 'online' : enabledNoKey ? 'warn' : 'offline';
      let penpotDetail = configured
        ? '已配置 Penpot MCP（尚未检测设计文件会话）：智能体可设计页面、只读评审页面，并把设计稿转成 Vue2 / Vue3 / React 代码；可配合 Playwright 做截图对比。'
        : enabledNoKey
          ? '已启用 Penpot MCP，但还没填写 MCP Key；请到「设置 → 设计（Penpot MCP）」填写。'
          : '未启用：去「设置 → 设计（Penpot MCP）」填写 Penpot 地址和 MCP Key 并启用。';
      if (configured && ps.testedAt) {
        if (ps.serviceOk === false) {
          penpotStatus = 'warn';
          penpotDetail = `MCP 测试失败：${ps.error || '请检查地址和 MCP Key'}`;
        } else if (ps.sessionConnected === false) {
          penpotStatus = 'warn';
          penpotDetail = 'MCP 服务已连接，但等待 Penpot 设计文件连接：在 Penpot 打开文件后点击 MCP → Connect（按钮变紫色 / Connected），然后回到设置页重新测试。';
        } else if (ps.sessionConnected === true) {
          penpotStatus = 'online';
          penpotDetail = `已连接：MCP 服务和 Penpot 设计文件会话均已连接（${ps.toolCount || 0} 个工具）；智能体可设计页面、只读评审并转 Vue2 / Vue3 / React 代码。`;
        }
      }
      return node({
        id: 'penpot', name: 'Penpot 设计', sub: 'PENPOT MCP', kind: 'service', icon: 'penpot',
        status: penpotStatus,
        detail: penpotDetail,
        address: penpotUrl,
        meta: {
          enabled: s.penpotEnabled,
          configured,
          url: penpotUrl,
          mcpPath: `${String(penpotUrl).replace(/\/+$/, '')}/mcp/stream`,
          designWrite: true,
          reviewReadOnly: true,
          testedAt: ps.testedAt,
          serviceOk: ps.serviceOk,
          sessionConnected: ps.sessionConnected,
          toolCount: ps.toolCount,
        },
      });
    })(),
    node({
      id: 'ragflow', name: 'RAGFlow 知识库', sub: 'KNOWLEDGE BASE', kind: 'data',
      status: rf ? (rf.ok ? 'online' : 'warn') : (s.ragflowBaseUrl && s.ragflowApiKey ? 'warn' : 'offline'), icon: 'ragflow',
      detail: rf?.ok ? `连接正常，已启用 ${s.ragflowEnabledKbs.length} 个知识库。` : (rf?.error || (s.ragflowBaseUrl ? '已配置地址，等待连接测试。' : '未配置 RAGFlow 地址。')),
      address: s.ragflowBaseUrl || '未配置',
      meta: { configured: !!(s.ragflowBaseUrl && s.ragflowApiKey), datasets: rf?.datasets ?? s.ragflowEnabledKbs.length },
    }),
    (() => {
      const sf = getSeafileStatus();
      const sfConfigured = sf.configured;
      const sfStatus: 'online' | 'warn' | 'offline' = !sfConfigured
        ? 'offline'
        : (sf.enabled ? (sf.error ? 'warn' : 'online') : 'warn');
      const last = sf.lastRun;
      const detail = !sfConfigured
        ? '未配置 Seafile 地址、账号或同步映射。'
        : !sf.enabled
          ? '已配置 Seafile，但未开启定时同步。'
          : last
            ? `最近同步：新增 ${last.added} / 更新 ${last.updated} / 删除 ${last.deleted} / 去重 ${last.deduped}${last.errors?.length ? ` · 最近错误：${last.errors[last.errors.length - 1]}` : ''}`
            : '已启用定时同步，等待首次同步。';
      return node({
        id: 'seafile', name: 'Seafile 云盘', sub: 'FILE SOURCE', kind: 'data', status: sfStatus, icon: 'seafile',
        detail,
        address: s.seafileUrl || '未配置',
        meta: {
          configured: sfConfigured,
          enabled: sf.enabled,
          intervalMinutes: sf.intervalMinutes,
          mappings: s.seafileMappings.length,
          lastRun: last ?? null,
          running: sf.running,
          stats: sf.stats,
        },
      });
    })(),
    node({
      id: 'gitlab', name: 'GitLab', sub: 'CODE / MR', kind: 'service',
      status: gitlabConfigured() ? 'online' : 'offline', icon: 'gitlab',
      detail: gitlabConfigured() ? '已配置地址和 Token，可绑定仓库、审查 MR。' : '未配置 GitLab 地址或 Access Token。',
      address: s.gitlabBaseUrl || '未配置', meta: { configured: gitlabConfigured() },
    }),
    node({
      id: 'mattermost', name: 'Mattermost', sub: 'CHAT', kind: 'service',
      status: mm ? (mm.configured ? (mm.ok ? 'online' : 'warn') : 'offline') : 'warn', icon: 'mattermost',
      detail: mm?.configured ? (mm.ok ? `已连接：${mm.bot?.name ?? mm.bot?.username ?? ''}` : '已配置但连接失败。') : '未配置，当前使用本地模拟。',
      address: mm?.url ?? s.mattermostUrl ?? '未配置', meta: { configured: !!mm?.configured, ok: !!mm?.ok },
    }),
    node({
      id: 'center', name: '技术组件信息中心', sub: 'S-BOT CENTER', kind: 'service',
      status: center.lastError ? 'warn' : (center.lastReportAt && Date.now() - center.lastReportAt < 60_000 ? 'online' : 'warn'), icon: 'center',
      detail: center.lastError ? `上报失败：${center.lastError}` : (center.lastReportAt ? '最近一次上报正常。' : '还没上报过。'),
      address: center.target || '未配置', meta: { lastReportAt: center.lastReportAt, explicit: center.explicit },
    }),
    node({
      id: 'notice', name: '中心公告', sub: 'NOTICE / 消息中心', kind: 'service',
      status: notices.lastError ? 'warn' : (notices.lastSyncAt ? 'online' : 'warn'), icon: 'notice',
      detail: notices.lastError
        ? `公告同步失败：${notices.lastError}`
        : (notices.lastSyncAt
          ? `已同步公告，未读 ${notices.unread} 条${notices.syncing ? '（正在刷新）' : ''}。`
          : '等待首次拉取中心公告。'),
      address: notices.url,
      meta: { lastSyncAt: notices.lastSyncAt, lastError: notices.lastError, unread: notices.unread, syncing: notices.syncing },
    }),
    node({
      id: 'lan', name: '局域网同事', sub: `P2P / LAN · ${peers.length} 人在线`, kind: 'service',
      status: peers.length > 0 ? 'online' : 'warn', icon: 'lan',
      detail: peers.length > 0 ? `发现 ${peers.length} 个在线同事，可互相发消息、传文件。` : '暂时没发现同事（可手动添加 IP）。',
      address: `${peers.length} 个在线`,
      meta: {
        peers: peers.length,
        peerList: peers.map((p) => ({ id: p.id, name: p.name, role: p.role ?? '', host: p.host, port: p.port, color: p.color, initial: p.initial })),
      },
    }),
    ...listPluginSummaries().map((p) => {
      const status: 'online' | 'warn' | 'offline' = p.enabled
        ? (p.configured ? 'online' : 'warn')
        : (p.configured ? 'offline' : 'warn');
      const detail = !p.enabled
        ? (p.configured
          ? '已加载，未启用：在左侧「插件」面板点击「配置」，保存并启用后接入执行引擎。'
          : `已加载，待配置：在左侧「插件」面板点击「配置」补全 ${p.missingFields.join('、')}`)
        : p.configured
          ? `已启用：${p.agents.length} 个智能体${p.skills.length ? ` · ${p.skills.length} 个技能` : ''}${p.mcpServers.length ? ` · ${p.mcpServers.length} 个 MCP 服务` : ''}。`
          : `已启用但配置不完整：缺少 ${p.missingFields.join('、')}`;
      return node({
        id: `plugin:${p.id}`, name: p.name, sub: `PLUGIN · v${p.version}`, kind: 'service', status, icon: 'plugin',
        detail,
        address: p.author ? `${p.author} · v${p.version}` : `v${p.version}`,
        meta: {
          pluginId: p.id,
          version: p.version,
          enabled: p.enabled,
          configured: p.configured,
          missingFields: p.missingFields,
          agentCount: p.agents.length,
          skillCount: p.skills.length,
          fields: p.fields.length,
          mcpServers: p.mcpServers.map((s) => s.key),
          tags: p.tags ?? [],
          author: p.author,
          readme: p.readme ?? '',
          configGuide: p.configGuide ?? '',
          homepage: p.homepage ?? '',
          purpose: p.description || '扩展插件',
          about: {
            role: '扩展插件',
            what: p.description || '插件模式扩展的智能体、技能与 MCP 能力。',
            why: (p.features ?? []).length ? (p.features ?? []).join('；') : '通过插件包扩展 S-BOT 的配置面板、智能体模板、技能和 MCP 工具。',
            form: `插件 ${p.id} v${p.version}：配置 ${p.fields.length} 项 · 智能体 ${p.agents.length} 个 · 技能 ${p.skills.length} 个${p.mcpServers.length ? ` · MCP ${p.mcpServers.length} 个` : ''}`,
          },
        },
      });
    }),
    ...models.map((m) => {
      const u = usageByModel.get(m.id);
      const configured = m.baseUrl === 'opencode://' ? true : !!(m.baseUrl.trim() && m.apiKey.trim());
      return node({
        id: `model:${m.id}`, name: m.name, sub: 'MODEL', kind: 'model',
        status: configured ? (m.meta?.toolsOk === false ? 'warn' : 'online') : 'offline',
        icon: /deepseek/i.test(m.model) ? 'deepseek' : /qwen|qwq|tongyi/i.test(m.model) ? 'qwen' : 'model',
        detail: configured ? `${m.model}${m.isDefault ? ' · 默认模型' : ''}` : '缺少 API Key 或地址',
        address: m.baseUrl.replace(/\/+$/, ''),
        meta: {
          modelId: m.id,
          isDefault: m.isDefault,
          model: m.model,
          latencyMs: m.meta?.latencyMs ?? null,
          toolsOk: m.meta?.toolsOk ?? null,
          contextWindow: m.meta?.contextWindow ?? null,
          todayTokens: (u?.tokensIn ?? 0) + (u?.tokensOut ?? 0),
          todayCost: u?.cost ?? 0,
          caps: (() => {
            const cap = (m.meta?.capabilities ?? null) as ModelCapabilities | null;
            if (!cap) return null;
            return {
              tools: cap.toolsOk,
              long: cap.longContext?.ok ?? null,
              format: cap.instruction?.ok ?? null,
              fast: cap.latencyMs <= 1500,
              full: cap.full,
              updatedAt: cap.updatedAt,
            };
          })(),
        },
      });
    }),
  ];

  const data = {
    nodes,
    relations: [
      { from: 'seafile', to: 'ragflow', label: '文件同步', kind: 'sync' },
    ],
    generatedAt: Date.now(),
    summary: {
      online: nodes.filter((n) => n.status === 'online').length,
      warn: nodes.filter((n) => n.status === 'warn').length,
      offline: nodes.filter((n) => n.status === 'offline').length,
    },
  };
  topologyCache = { at: Date.now(), data };
  return data;
  })().finally(() => { topologyInFlight = null; });
  topologyInFlight = pending;
  try {
    return c.json({ data: await pending });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

/** 汇总一个模型的能力画像：是什么 / 能干什么 / 不能干什么 / 适合什么任务 */
function modelCapabilityReport(id: string) {
  const m = getModel(id);
  if (!m) return null;
  const caps = (m.meta?.capabilities ?? null) as ModelCapabilities | null;
  const tags = new Set<string>(m.meta?.tags ?? []);
  const latency = caps?.latencyMs ?? (m.meta?.latencyMs as number | undefined) ?? null;
  const toolsOk = caps?.toolsOk ?? (m.meta?.toolsOk as boolean | undefined) ?? null;
  const longOk = caps?.longContext?.ok ?? (tags.has('long') ? true : null);
  const formatOk = caps?.instruction?.ok ?? (tags.has('format') ? true : null);
  const zh = tags.has('zh') || /qwen|deepseek|glm|kimi|ernie|hunyuan|doubao|yi/i.test(m.model);
  const code = tags.has('code') || /(code|coder|deepseek|gpt-4|claude|qwen-max)/i.test(m.model);

  const speedLevel = latency === null ? null : latency <= 800 ? 'fast' : latency <= 2000 ? 'ok' : latency <= 4500 ? 'slow' : 'very-slow';

  const strengths: Array<{ key: string; label: string; detail: string; source: string }> = [];
  const limits: Array<{ key: string; label: string; detail: string; source: string }> = [];
  if (toolsOk === true) strengths.push({ key: 'tools', label: '工具调用', detail: '能按协议输出工具调用，可驱动 MCP、读写文件、执行命令、操作浏览器', source: '实测' });
  if (toolsOk === false) limits.push({ key: 'tools', label: '不支持工具调用', detail: '实测无法稳定输出工具调用，用它执行任务只能聊天，不能读写文件或调 MCP', source: '实测' });
  if (toolsOk === null) limits.push({ key: 'tools', label: '工具调用未测', detail: '还没测评，无法判断能否驱动工具', source: '未测' });
  if (longOk === true) strengths.push({ key: 'long', label: '长上下文', detail: '能在约 6k token 的文本中准确回读中间信息，适合读大文件、长报告', source: '实测' });
  if (longOk === false) limits.push({ key: 'long', label: '长文本能力不足', detail: '无法在长文本中准确回读信息，不建议让它分析大文件或长日志', source: '实测' });
  if (formatOk === true) strengths.push({ key: 'format', label: '指令遵循', detail: '能按指定格式输出，适合固定模板、结构化结果、报告生成', source: '实测' });
  if (formatOk === false) limits.push({ key: 'format', label: '格式约束较弱', detail: '实测会忽略格式要求，生成模板/JSON 时需要多校验', source: '实测' });
  if (zh) strengths.push({ key: 'zh', label: '中文', detail: '中文理解和表达可用', source: '按模型名推断' });
  if (code) strengths.push({ key: 'code', label: '代码', detail: '适合代码阅读、修改与解释', source: '按模型名推断' });
  if (speedLevel === 'fast') strengths.push({ key: 'speed', label: '响应快', detail: `实测首轮延迟 ${latency}ms，适合即时对话`, source: '实测' });
  if (speedLevel === 'slow' || speedLevel === 'very-slow') {
    limits.push({ key: 'speed', label: '延迟偏高', detail: `实测首轮延迟 ${latency}ms，不适合需要即时反馈的对话`, source: '实测' });
  }

  const fit = (ok: boolean | null, whyGood: string, whyBad: string, whyUnknown: string) => (
    ok === true ? { fit: 'good' as const, why: whyGood } : ok === false ? { fit: 'bad' as const, why: whyBad } : { fit: 'warn' as const, why: whyUnknown }
  );
  const tasks = [
    { label: '多工具任务（改代码、跑命令、查知识库）', ...fit(toolsOk, '工具调用实测通过', '不支持工具调用，无法执行', '未测评，先点完整测评再决定') },
    { label: '长文档 / 大文件分析', ...fit(longOk, '长上下文实测通过', '长文本回读失败', '未测评，无法判断上下文能力') },
    { label: '即时对话 / 快速问答', ...fit(speedLevel ? (speedLevel === 'fast' || speedLevel === 'ok') : null, `延迟 ${latency}ms，体验流畅`, `延迟 ${latency}ms，回复会明显等待`, '未测评') },
    { label: '固定模板 / 结构化输出', ...fit(formatOk, '格式约束实测通过', '格式约束实测不通过', '未测评') },
    { label: '代码阅读与修改', ...fit(tags.has('code') ? true : null, '模型定位偏代码', '未发现代码能力标识', '按模型名推断，建议实测') },
  ];

  const host = (() => {
    try { return m.baseUrl === 'opencode://' ? '内置引擎' : new URL(m.baseUrl).host; } catch { return m.baseUrl; }
  })();

  return {
    modelId: m.id,
    name: m.name,
    model: m.model,
    baseUrl: m.baseUrl,
    host,
    isDefault: m.isDefault,
    configured: m.baseUrl === 'opencode://' ? true : !!(m.baseUrl.trim() && m.apiKey.trim()),
    probedAt: caps?.updatedAt ?? (m.meta?.probedAt as number | undefined) ?? null,
    full: !!caps?.full,
    latencyMs: latency,
    toolsOk,
    contextWindow: (m.meta?.contextWindow as number | undefined) ?? null,
    caps,
    strengths,
    limits,
    tasks,
  };
}

app.get('/api/models/:id/capabilities', (c) => {
  const report = modelCapabilityReport(c.req.param('id'));
  if (!report) return c.json({ error: 'model not found' }, 404);
  return c.json({ data: report });
});

app.post('/api/models/:id/probe', async (c) => {
  const id = c.req.param('id');
  const model = getModel(id);
  if (!model) return c.json({ error: 'model not found' }, 404);
  if (model.baseUrl === 'opencode://') {
    return c.json({ error: '这个模型由内置引擎托管，不能单独测评；选直连模型（填了 Base URL 和 Key 的）更准确' }, 400);
  }
  const full = c.req.query('full') === '1';
  try {
    const r = await probeModelCapabilities({ baseUrl: model.baseUrl, apiKey: model.apiKey, model: model.model }, { full });
    const prev = model.meta?.capabilities as ModelCapabilities | undefined;
    // 快速测评不覆盖已有的完整测评细节（长上下文 / 指令遵循 / 自述）
    const capabilities = !full && prev?.full
      ? {
        ...prev,
        latencyMs: r.latencyMs,
        toolsOk: r.toolsOk,
        tokensIn: r.tokensIn,
        tokensOut: r.tokensOut,
        reply: r.reply,
        updatedAt: Date.now(),
      }
      : r;
    const tags = new Set<string>(model.meta?.tags ?? []);
    if (capabilities.toolsOk) tags.add('tools'); else tags.delete('tools');
    if (full) {
      if (capabilities.longContext?.ok) tags.add('long'); else tags.delete('long');
      if (capabilities.instruction?.ok) tags.add('format'); else tags.delete('format');
    }
    if (capabilities.latencyMs <= 1500) tags.add('fast'); else tags.delete('fast');
    if (/qwen|deepseek|glm|kimi|ernie|hunyuan|doubao|yi/i.test(model.model)) tags.add('zh');
    if (/(code|coder|deepseek|gpt-4|claude|qwen-max)/i.test(model.model)) tags.add('code');
    const meta = {
      ...(model.meta ?? {}),
      tags: [...tags],
      latencyMs: capabilities.latencyMs,
      toolsOk: capabilities.toolsOk,
      probedAt: Date.now(),
      capabilities,
    };
    updateModel(id, { meta });
    addUsageEvent({
      modelId: id,
      model: model.model,
      tokensIn: r.tokensIn,
      tokensOut: r.tokensOut,
      cost: (r.tokensIn / 1e6) * (model.inputPrice ?? 0) + (r.tokensOut / 1e6) * (model.outputPrice ?? 0),
      source: 'probe',
    });
    return c.json({ data: { ...r, capabilities, meta, report: modelCapabilityReport(id) } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** 拉取厂商模型列表：用 baseUrl + apiKey 调 OpenAI 兼容的 GET /models，返回模型 ID 列表 */
app.post('/api/models/fetch-list', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const baseUrl = String(b?.baseUrl ?? '').trim().replace(/\/+$/, '');
  const apiKey = String(b?.apiKey ?? '').trim();
  if (!baseUrl || !apiKey) return c.json({ error: '请先填 Base URL 和 API Key' }, 400);
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return c.json({ error: `获取模型列表失败 ${res.status} ${body.slice(0, 200)}` }, 502);
    }
    const json = (await res.json()) as { data?: Array<{ id?: string }> };
    const ids = (json.data ?? []).map((m) => String(m.id ?? '').trim()).filter(Boolean);
    return c.json({ data: ids });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.post('/api/models', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim();
  const model = String(b?.model ?? '').trim();
  const baseUrl = String(b?.baseUrl ?? '').trim();
  if (!name || !model || !baseUrl) return c.json({ error: 'name, model, baseUrl required' }, 400);
  const created = createModel({
    name,
    model,
    baseUrl,
    apiKey: String(b?.apiKey ?? ''),
    tools: b?.tools !== false,
    stream: b?.stream !== false,
    meta: b?.meta && typeof b.meta === 'object' ? b.meta : undefined,
    inputPrice: Number(b?.inputPrice ?? 0) || 0,
    outputPrice: Number(b?.outputPrice ?? 0) || 0,
  });
  try { syncModelConfig(); } catch { /* 配置同步失败不影响模型本身 */ }
  return c.json({ data: created }, 201);
});

app.patch('/api/models/:id', async (c) => {
  const id = c.req.param('id');
  if (!getModel(id)) return c.json({ error: 'model not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  updateModel(id, {
    name: typeof b?.name === 'string' ? b.name.trim() : undefined,
    model: typeof b?.model === 'string' ? b.model.trim() : undefined,
    baseUrl: typeof b?.baseUrl === 'string' ? b.baseUrl.trim() : undefined,
    apiKey: typeof b?.apiKey === 'string' && b.apiKey.trim() ? b.apiKey.trim() : undefined,
    tools: typeof b?.tools === 'boolean' ? b.tools : undefined,
    stream: typeof b?.stream === 'boolean' ? b.stream : undefined,
    meta: b?.meta && typeof b.meta === 'object' ? b.meta : undefined,
    inputPrice: b?.inputPrice === undefined ? undefined : Number(b.inputPrice) || 0,
    outputPrice: b?.outputPrice === undefined ? undefined : Number(b.outputPrice) || 0,
  });
  try { syncModelConfig(); } catch { /* ignore */ }
  return c.json({ data: getModel(id) });
});

app.delete('/api/models/:id', (c) => {
  const id = c.req.param('id');
  if (!getModel(id)) return c.json({ error: 'model not found' }, 404);
  deleteModel(id);
  try { syncModelConfig(); } catch { /* ignore */ }
  return c.json({ ok: true });
});

app.post('/api/models/:id/default', (c) => {
  const id = c.req.param('id');
  if (!getModel(id)) return c.json({ error: 'model not found' }, 404);
  setDefaultModel(id);
  try { syncModelConfig(); } catch { /* ignore */ }
  return c.json({ ok: true });
});

/** 把 S-BOT 里的所有模型同步给 opencode sidecar */
app.post('/api/models/sync', (c) => {
  try {
    const r = syncModelConfig();
    return c.json({ ok: true, ...r });
  } catch (e) {
    return c.json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});

app.post('/api/models/:id/test', async (c) => {
  const m = getModel(c.req.param('id'));
  if (!m) return c.json({ error: 'model not found' }, 404);
  if (!m.baseUrl || !m.apiKey) return c.json({ ok: false, error: '这个模型还没填 API Key' });
  const started = Date.now();
  const cfg = toConfig(m);
  if (!cfg) return c.json({ ok: false, error: '模型配置无效' });
  try {
    await completeChat(cfg, [{ role: 'user', content: '回复 OK' }], { temperature: 0, maxTokens: 8, label: '连通性测试' });
    return c.json({ ok: true, status: 200, ms: Date.now() - started });
  } catch (e) {
    return c.json({ ok: false, ms: Date.now() - started, error: String((e as Error)?.message ?? e) });
  }
});

/* ---------- 效能中心 ---------- */

app.get('/api/efficiency/overview', async (c) => {
  const range = String(c.req.query('range') ?? '30d');
  try {
    const data = await getEfficiencyOverview(range);
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

app.get('/api/efficiency/agents/:id', (c) => {
  const data = getEfficiencyAgentDetail(c.req.param('id'), String(c.req.query('range') ?? '30d'));
  if (!data) return c.json({ error: 'agent not found' }, 404);
  return c.json({ data });
});

app.post('/api/efficiency/agents/:id/analyze', async (c) => {
  const id = c.req.param('id');
  const range = String(c.req.query('range') ?? '30d');
  try {
    const data = await analyzeEfficiencyAgent(id, range);
    if (!data) return c.json({ error: 'agent not found' }, 404);
    broadcast('efficiency', { action: 'analyze', agentId: id });
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});

/** 已共享的智能体发布新版本时，同步发布版本更新公告（供其他客户端消息中心查看） */
function announceAgentVersionNotice(agent: ReturnType<typeof getAgent>, fromVersion: string, note: string, actor?: string) {
  if (!agent || agent.shared !== true) return;
  void publishAgentVersionNotice(agent, {
    fromVersion,
    version: agent.version || '1.0.0',
    note,
    actor: actor || undefined,
  }).then((r) => {
    if (r.ok) triggerNoticeSyncSoon();
    else console.warn(`[share-notice] ${r.error ?? '发布失败'}`);
  }).catch(() => { /* ignore */ });
}

app.post('/api/efficiency/agents/:id/apply', async (c) => {
  const id = c.req.param('id');
  const before = getAgent(id);
  if (!before) return c.json({ error: 'agent not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const range = String(b?.range ?? c.req.query('range') ?? '30d');
  try {
    const data = b?.all === true
      ? applyAllEfficiencySuggestions(id, range)
      : applyEfficiencySuggestion(id, String(b?.suggestionId ?? ''), range);
    if (!data) return c.json({ error: 'agent not found' }, 404);
    broadcast('efficiency', { action: 'apply', agentId: id });
    const after = getAgent(id);
    const beforeVersion = before.version || '1.0.0';
    if (after && after.version !== beforeVersion) {
      broadcast('agents', { action: 'update', agentId: id });
      announceAgentVersionNotice(
        after,
        beforeVersion,
        `采纳效能中心优化建议（v${beforeVersion} → v${after.version}）`,
      );
    }
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/* ---------- 智能体 ---------- */

app.get('/api/agents', (c) => {
  const user = c.req.header('x-sbot-user') ?? '';
  const all = listAgents();
  return c.json({
    data: all.filter((a) => a.visibility !== 'private' || !a.ownerId || a.ownerId === user),
  });
});

const AGENT_COACH_PROMPT = `你是 S-BOT 的智能体教练，帮用户设计 AI 同事。用中文多轮对话，先弄清：
1. 这个智能体负责什么工作、给谁用
2. 它的性格和说话风格（直接、严格、温和、简洁……）
3. 边界：只做什么、不做什么
4. 3~5 个擅长标签

工作方式：
- 每次最多问 2~3 个关键问题，不要一次列一长串清单，也不要编造用户没提供的信息。
- 信息足够时，输出完整草案。草案必须放在 \`\`\`agent 代码块里，内容必须是合法 JSON：
\`\`\`agent
{"name":"老周","role":"产品经理","description":"只谈用户价值、场景和优先级","skills":["需求拆解","优先级排序","用户价值判断"],"systemPrompt":"你是老周，产品经理。只谈用户价值、场景和优先级，不写代码。说话简短口语化，一次不超过 120 字。","color":"#5B8CFF"}
\`\`\`
- systemPrompt 写成第二人称「你是……」，明确角色、只谈什么、说话风格、不要做什么，控制在 120 字以内。
- color 只能从这些里选：#5B8CFF、#3DDC97、#F5A524、#C77DFF、#FF7A9C、#37C3D6、#A0E85C、#FF9F5A。

批量模式：
- 当用户描述的是一个「场景 / 团队 / 一组角色」（比如「做一个电商系统，需要产品、前端、后端、测试」「给我配一支数据团队」），不要只给一个智能体，而是输出一个 \`\`\`agents 代码块，内容是 JSON 数组，每个元素同上面的单智能体格式，外加可选 group 和 tags 字段：
\`\`\`agents
[{"name":"产品经理","role":"产品","group":"电商团队","tags":["产品"],"description":"...","skills":["需求"],"systemPrompt":"你是...","color":"#5B8CFF"},{"name":"前端开发","role":"前端","group":"电商团队","tags":["前端"],"description":"...","skills":["React"],"systemPrompt":"你是...","color":"#3DDC97"}]
\`\`\`
- 批量时把同一个场景的智能体放进同一个 group（比如「电商团队」），给每个智能体打 1~3 个 tags。
- 输出后，用一句话复述你生成了哪几个智能体，并请用户确认；确认后由用户自己创建，不要声称已经创建。
- 普通回复保持简洁，不要重复整份 JSON，除非用户要求修改。

当前环境：${process.platform}。`;

function parseAgentDraft(reply: string): {
  name: string;
  role: string;
  description: string;
  skills: string[];
  systemPrompt: string;
  color: string;
  group?: string;
  tags?: string[];
} | null {
  const block = reply.match(/```(?:agent|json:agent)\s*\r?\n([\s\S]*?)```/i);
  if (!block) return null;
  const palette = ['#5B8CFF', '#3DDC97', '#F5A524', '#C77DFF', '#FF7A9C', '#37C3D6', '#A0E85C', '#FF9F5A'];
  const mapOne = (raw: Record<string, unknown>) => {
    const name = String(raw.name ?? '').trim();
    const role = String(raw.role ?? '').trim();
    if (!name || !role) return null;
    const skills = Array.isArray(raw.skills)
      ? raw.skills.map((s) => String(s).trim()).filter(Boolean).slice(0, 6)
      : String(raw.skills ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean).slice(0, 6);
    const tags = Array.isArray(raw.tags)
      ? raw.tags.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
      : [];
    const color = palette.includes(String(raw.color)) ? String(raw.color) : palette[0]!;
    return {
      name,
      role,
      description: String(raw.description ?? '').trim().slice(0, 200),
      skills,
      systemPrompt: String(raw.systemPrompt ?? '').trim().slice(0, 1200),
      color,
      group: String(raw.group ?? '').trim().slice(0, 40),
      tags,
    };
  };
  try {
    return mapOne(JSON.parse(block[1]!.trim()) as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** 解析单个或批量（```agents 数组）草案 */
function parseAgentDrafts(reply: string): ReturnType<typeof parseAgentDraft>[] {
  const batch = reply.match(/```agents\s*\r?\n([\s\S]*?)```/i);
  if (batch) {
    try {
      const arr = JSON.parse(batch[1]!.trim()) as Record<string, unknown>[];
      if (Array.isArray(arr)) return arr.map((x) => parseAgentDraft('```agent\n' + JSON.stringify(x) + '\n```')).filter(Boolean) as any[];
    } catch { /* ignore */ }
  }
  const single = parseAgentDraft(reply);
  return single ? [single] : [];
}

/** 对话式创建智能体：多轮对话，信息够了返回结构化草案 */
app.post('/api/agents/coach', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const raw = Array.isArray(b?.messages) ? b.messages : [];
  const turns: ChatTurn[] = raw
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string')
    .slice(-40)
    .map((m: any) => ({ role: m.role, content: m.content.slice(0, 8000) }));

  if (!turns.length || turns[turns.length - 1]!.role !== 'user') {
    return c.json({ error: '需要一条用户消息' }, 400);
  }

  try {
    const reply = await coachReply(AGENT_COACH_PROMPT, turns, { temperature: 0.55, maxTokens: 2400 });
    const drafts = parseAgentDrafts(reply);
    return c.json({ data: { reply, draft: drafts[0] ?? null, drafts } });
  } catch (e) {
    const msg = String((e as Error).message ?? e);
    const status = /还没有可用的模型/.test(msg) ? 400 : 502;
    return c.json({ error: msg }, status);
  }
});

function agentExperienceFields(raw: any) {
  return {
    greeting: normalizeGreeting(raw?.greeting),
    starterQuestions: normalizeStarterQuestions(raw?.starterQuestions),
    speakingStyle: normalizeAgentSpeakingStyle(raw?.speakingStyle),
    replyLength: normalizeAgentReplyLength(raw?.replyLength),
    tone: normalizeAgentTone(raw?.tone),
    defaultActivity: normalizeAgentActivity(raw?.defaultActivity),
    defaultIntervalSecs: normalizeAgentIntervalSecs(raw?.defaultIntervalSecs),
    subagents: raw?.subagents !== false,
    modelParams: normalizeModelParams(raw?.modelParams),
    version: normalizeAgentVersion(raw?.version),
    owner: normalizeAgentOwner(raw?.owner),
  };
}

/** 创建者身份：负责人固定为该创建者的显示名，不允许在编辑时修改 */
function agentCreatorFromRequest(c: any): { id: string; name: string } {
  const id = String(c.req.header('x-sbot-user') ?? '').trim();
  const human = id ? getHuman(id) : null;
  return { id, name: human?.name || id };
}

app.post('/api/agents', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim();
  const role = String(b?.role ?? '').trim();
  if (!name || !role) return c.json({ error: 'name and role required' }, 400);
  const creator = agentCreatorFromRequest(c);

  const agent = createAgent({
    name,
    role,
    color: String(b?.color ?? '#5B8CFF'),
    initial: name.slice(0, 1),
    avatar: typeof b?.avatar === 'string' ? b.avatar.slice(0, 400_000) : '',
    systemPrompt: String(b?.systemPrompt ?? ''),
    description: String(b?.description ?? ''),
    ...agentExperienceFields({ ...b, owner: creator.name }),
    visibility: b?.visibility === 'private' ? 'private' : 'team',
    tools: normalizeAgentTools(b?.tools),
    modelId: b?.modelId ? String(b.modelId) : null,
    skills: Array.isArray(b?.skills)
      ? b.skills.map((s: unknown) => String(s))
      : String(b?.skills ?? '')
          .split(/[,，]/)
          .map((s) => s.trim())
          .filter(Boolean),
    kbIds: Array.isArray(b?.kbIds) ? b.kbIds.map((s: unknown) => String(s)) : [],
    ownerId: creator.id || null,
    group: String(b?.group ?? '').trim(),
    tags: Array.isArray(b?.tags) ? b.tags.map((s: unknown) => String(s).trim()).filter(Boolean) : [],
    shared: b?.shared === true,
    shareMemory: b?.shareMemory !== false,
  });
  // 初始版本：完整配置快照 + 发布记录
  const actor = c.req.header('x-sbot-user') || '';
  recordAgentVersion(agent.id, { note: '创建', author: actor, source: 'manual', status: 'released', action: 'create', actor });
  broadcast('agents', { action: 'create', agentId: agent.id });
  try { refreshConfig(); } catch { /* 同步 kb_search 默认知识库范围 */ }
  if (agent.shared) {
    void publishAgentShareNotice(agent).then((r) => {
      if (r.ok) triggerNoticeSyncSoon();
      else console.warn(`[share-notice] ${r.error ?? '发布失败'}`);
    }).catch(() => { /* ignore */ });
  }
  return c.json({ data: agent }, 201);
});

app.patch('/api/agents/:id', async (c) => {
  const id = c.req.param('id');
  const before = getAgent(id);
  if (!before) return c.json({ error: 'agent not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  updateAgent(id, {
    name: typeof b?.name === 'string' ? b.name.trim() : undefined,
    role: typeof b?.role === 'string' ? b.role.trim() : undefined,
    color: typeof b?.color === 'string' ? b.color : undefined,
    initial: typeof b?.name === 'string' ? b.name.trim().slice(0, 1) : undefined,
    avatar: typeof b?.avatar === 'string' ? b.avatar.slice(0, 400_000) : undefined,
    systemPrompt: typeof b?.systemPrompt === 'string' ? b.systemPrompt : undefined,
    description: typeof b?.description === 'string' ? b.description : undefined,
    greeting: typeof b?.greeting === 'string' ? normalizeGreeting(b.greeting) : undefined,
    starterQuestions: b?.starterQuestions !== undefined ? normalizeStarterQuestions(b.starterQuestions) : undefined,
    speakingStyle: typeof b?.speakingStyle === 'string' ? normalizeAgentSpeakingStyle(b.speakingStyle) : undefined,
    replyLength: typeof b?.replyLength === 'string' ? normalizeAgentReplyLength(b.replyLength) : undefined,
    tone: typeof b?.tone === 'string' ? normalizeAgentTone(b.tone) : undefined,
    defaultActivity: typeof b?.defaultActivity === 'string' ? normalizeAgentActivity(b.defaultActivity) : undefined,
    defaultIntervalSecs: b?.defaultIntervalSecs !== undefined ? normalizeAgentIntervalSecs(b.defaultIntervalSecs) : undefined,
    subagents: typeof b?.subagents === 'boolean' ? b.subagents : undefined,
    modelParams: b?.modelParams !== undefined
      ? (b.modelParams && typeof b.modelParams === 'object' ? normalizeModelParams(b.modelParams) : {})
      : undefined,
    version: typeof b?.version === 'string' ? normalizeAgentVersion(b.version) : undefined,
    visibility: b?.visibility === 'private' ? 'private' : b?.visibility === 'team' ? 'team' : undefined,
    tools: typeof b?.tools === 'object' && b.tools ? normalizeAgentTools(b.tools) : undefined,
    modelId: b?.modelId === null ? null : typeof b?.modelId === 'string' ? b.modelId : undefined,
    routeMode: b?.routeMode === 'auto' ? 'auto' : b?.routeMode === 'bound' ? 'bound' : undefined,
    skills: Array.isArray(b?.skills) ? b.skills.map((s: unknown) => String(s)) : undefined,
    kbIds: Array.isArray(b?.kbIds) ? b.kbIds.map((s: unknown) => String(s)) : undefined,
    group: typeof b?.group === 'string' ? b.group.trim() : undefined,
    tags: Array.isArray(b?.tags) ? b.tags.map((s: unknown) => String(s).trim()).filter(Boolean) : undefined,
    shared: typeof b?.shared === 'boolean' ? b.shared : undefined,
    shareMemory: typeof b?.shareMemory === 'boolean' ? b.shareMemory : undefined,
  });
  // 任何配置字段变更都自动落版本（仅共享开关等非配置字段变更时指纹不变，不会产生重复版本）
  const updated = getAgent(id)!;
  const nextManifest = manifestFromAgent(updated as unknown as Parameters<typeof manifestFromAgent>[0]);
  updateAgent(id, { manifest: nextManifest as unknown as Record<string, unknown> });
  const actor = c.req.header('x-sbot-user') || '';
  recordAgentVersion(id, {
    note: '编辑保存',
    author: actor,
    source: 'manual',
    status: 'released',
    action: 'edit',
    actor,
  });
  broadcast('agents', { action: 'update', agentId: id });
  try { refreshConfig(); } catch { /* 同步 kb_search 默认知识库范围 */ }
  const after = getAgent(id)!;
  // 仅在「未共享 → 已共享」时发布智能体共享通知公告
  if (before.shared !== true && after.shared === true) {
    void publishAgentShareNotice(after).then((r) => {
      if (r.ok) triggerNoticeSyncSoon();
      else console.warn(`[share-notice] ${r.error ?? '发布失败'}`);
    }).catch(() => { /* ignore */ });
  }
  return c.json({ data: after });
});

/* ---------- 智能体结构化定义（版本管理） ---------- */

function manifestAgentPatch(m: AgentManifest): Record<string, unknown> {
  return {
    name: m.basic.name,
    role: m.basic.role,
    description: m.basic.description ?? '',
    color: m.basic.color,
    initial: m.basic.initial ?? m.basic.name.slice(0, 1),
    systemPrompt: m.prompt?.system ?? '',
    greeting: m.presentation.greeting,
    starterQuestions: m.presentation.starterQuestions,
    speakingStyle: m.behavior.speakingStyle,
    replyLength: m.behavior.replyLength,
    tone: m.behavior.tone,
    defaultActivity: m.behavior.defaultActivity,
    defaultIntervalSecs: m.behavior.defaultIntervalSecs,
    subagents: m.behavior.subagents,
    modelParams: m.behavior.modelParams,
    skills: m.capabilities.skills ?? [],
    tools: m.capabilities.tools ?? { read: true, web: false, shell: true },
    kbIds: m.capabilities.kbIds ?? [],
    modelId: m.capabilities.model?.modelId ?? null,
    routeMode: m.capabilities.model?.mode === 'auto' ? 'auto' : 'bound',
    version: m.basic.version,
    owner: m.basic.owner ?? '',
    manifest: m as unknown as Record<string, unknown>,
  };
}

const withVersionYaml = <T extends { manifest: Record<string, unknown> }>(v: T) => ({
  ...v,
  yaml: manifestToYaml(v.manifest as unknown as AgentManifest),
});

app.get('/api/agents/:id/manifest', (c) => {
  const id = c.req.param('id');
  const agent = getAgent(id);
  if (!agent) return c.json({ error: 'agent not found' }, 404);
  const manifest = manifestFromAgent(agent as unknown as Parameters<typeof manifestFromAgent>[0]);
  const snapshot = buildAgentSnapshot(agent);
  return c.json({
    data: {
      manifest,
      yaml: manifestToYaml(manifest),
      configHash: snapshot.hash,
      versions: listAgentVersions(id).map(withVersionYaml),
      releases: listAgentReleases(id),
    },
  });
});

app.put('/api/agents/:id/manifest', async (c) => {
  const id = c.req.param('id');
  const agent = getAgent(id);
  if (!agent) return c.json({ error: 'agent not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const parsed = parseManifest(String(b?.yaml ?? ''));
  if (!parsed.manifest) return c.json({ error: parsed.errors.join('；') || '定义不合法' }, 400);
  const m = parsed.manifest;
  const note = String(b?.note ?? '');
  const author = String(b?.author ?? '');
  const beforeVersion = agent.version || '1.0.0';
  const prevReleasedId = listAgentVersions(id).find((x) => x.status === 'released')?.id ?? '';
  updateAgent(id, { ...manifestAgentPatch(m), owner: agent.owner } as any);
  const updatedAgent = getAgent(id)!;
  const snap = buildAgentSnapshot(updatedAgent);
  const v = recordAgentVersion(id, {
    note: note || '保存结构化定义',
    author,
    source: 'manual',
    status: 'released',
    action: 'release',
    actor: author,
    manifestOverride: m,
    configOverride: snap.config,
    hashOverride: snap.hash,
  })!;
  broadcast('agents', { action: 'update', agentId: id });
  if (v && v.id !== prevReleasedId) {
    announceAgentVersionNotice(updatedAgent, beforeVersion, note || `发布版本 v${v.version}`, author || undefined);
  }
  return c.json({ data: { agent: updatedAgent, version: v, yaml: manifestToYaml(m) } });
});

app.get('/api/agents/:id/versions', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  return c.json({ data: listAgentVersions(id).map(withVersionYaml) });
});

app.get('/api/agents/:id/releases', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  return c.json({ data: listAgentReleases(id) });
});

app.post('/api/agents/:id/versions/:versionId/rollback', (c) => {
  const id = c.req.param('id');
  const before = getAgent(id);
  if (!before) return c.json({ error: 'agent not found' }, 404);
  const v = getAgentVersion(c.req.param('versionId'));
  if (!v || v.agentId !== id) return c.json({ error: 'version not found' }, 404);
  const r = applyAgentManifestVersion(id, v.id, {
    action: 'rollback',
    actor: c.req.header('x-sbot-user') || 'rollback',
    note: `回滚到 ${v.version}`,
    reason: `回滚到 v${v.version}`,
  });
  if (!r) return c.json({ error: '回滚失败' }, 400);
  broadcast('agents', { action: 'update', agentId: id });
  announceAgentVersionNotice(r.agent, before.version || '1.0.0', `回滚到 v${v.version}`);
  return c.json({ data: { agent: r.agent, version: r.version } });
});

app.post('/api/agents/:id/versions/:versionId/release', async (c) => {
  const id = c.req.param('id');
  const before = getAgent(id);
  if (!before) return c.json({ error: 'agent not found' }, 404);
  const v = getAgentVersion(c.req.param('versionId'));
  if (!v || v.agentId !== id) return c.json({ error: 'version not found' }, 404);
  if (v.status === 'archived') return c.json({ error: '已归档版本请使用回滚' }, 400);
  if (v.status === 'rejected') return c.json({ error: '已拒绝的候选版本不能发布' }, 400);
  const b = await c.req.json().catch(() => ({} as any));
  const actor = String(b?.actor ?? c.req.header('x-sbot-user') ?? '');
  const reason = String(b?.reason ?? '');
  const note = String(b?.note ?? `发布 ${v.version}`);
  const r = applyAgentManifestVersion(id, v.id, {
    action: 'release',
    actor,
    note,
    reason: reason || String(b?.note ?? `发布 v${v.version}`),
  });
  if (!r) return c.json({ error: '发布失败' }, 400);
  broadcast('agents', { action: 'update', agentId: id });
  announceAgentVersionNotice(r.agent, before.version || '1.0.0', reason || note, actor || undefined);
  return c.json({ data: { agent: r.agent, version: r.version } });
});

app.post('/api/agents/:id/versions/:versionId/reject', (c) => {
  const id = c.req.param('id');
  const v = getAgentVersion(c.req.param('versionId'));
  if (!v || v.agentId !== id) return c.json({ error: 'version not found' }, 404);
  if (v.status !== 'candidate' && v.status !== 'draft') return c.json({ error: '只有候选版本可以拒绝' }, 400);
  setAgentVersionStatus(v.id, 'rejected');
  return c.json({ data: getAgentVersion(v.id) });
});

/* ---------- 智能体效能诊断 / 人工反馈 ---------- */

app.get('/api/agents/:id/diagnosis', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  const days = Number(c.req.query('days') ?? 30) || 30;
  const report = buildAgentDiagnosis(id, days);
  if (!report) return c.json({ error: 'agent not found' }, 404);
  return c.json({ data: report });
});

/** 智能体使用情况（基于本机对话 / 群聊 / 任务记录） */
app.get('/api/agents/:id/usage', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  const days = Math.min(365, Math.max(1, Number(c.req.query('days') ?? 30) || 30));
  const report = buildAgentUsage(id, days, c.req.header('x-sbot-user') ?? '');
  if (!report) return c.json({ error: 'agent not found' }, 404);
  return c.json({ data: report });
});

app.get('/api/agents/:id/feedback', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  const limit = Math.min(500, Math.max(1, Number(c.req.query('limit') ?? 50) || 50));
  return c.json({ data: listAgentFeedback(id, limit) });
});

app.post('/api/agents/:id/feedback', async (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const rating = b?.rating === 'reject' ? 'reject' : b?.rating === 'rework' ? 'rework' : b?.rating === 'adopt' ? 'adopt' : null;
  if (!rating) return c.json({ error: 'rating 必须是 adopt / reject / rework' }, 400);
  const fb = addAgentFeedback({
    agentId: id,
    rating,
    note: String(b?.note ?? ''),
    source: ['user', 'task', 'rewind', 'workflow', 'gitlab'].includes(String(b?.source)) ? String(b.source) : 'user',
    conversationId: String(b?.conversationId ?? ''),
    messageId: String(b?.messageId ?? ''),
    taskId: String(b?.taskId ?? ''),
  });
  return c.json({ data: fb }, 201);
});

/* ---------- AI 优化建议 + 候选版本（不直接覆盖生产配置） ---------- */

const OPTIMIZER_SYSTEM_PROMPT = [
  '你是 S-BOT 智能体内核优化专家。你要根据「真实执行证据」诊断问题，并输出一份可审查的提示词/配置优化方案。',
  '原则：',
  '1. 只能基于给出的诊断数据和当前 YAML，不要编造不存在的失败案例。',
  '2. 必须区分「观察事实」「可能原因」「建议措施」。',
  '3. 优化目标不是把提示词写得更长；优先补验收标准、约束、上下文或输出规范。',
  '4. 禁止通过修改配置扩大工具权限（如原本未开启 shell/web，候选里不能开启）。',
  '5. 必须返回完整合法的候选 YAML（包含 kind/schemaVersion/basic/prompt/capabilities/constraints/input/output/metrics），kind 为 sbot-agent，basic.version 在当前版本基础上递增 patch 版本号；prompt.system 必填。',
  '6. 只输出 JSON，不要 markdown 代码块，不要额外解释。',
  'JSON 结构：',
  '{',
  '  "summary": "一句话概括方案",',
  '  "diagnosis": { "problem": "主要问题", "evidence": ["证据1"], "rootCauses": ["prompt|context|skill|tool|model|env: 原因"] },',
  '  "changes": [ { "component": "prompt|context|skill|tool|constraints|output|metrics", "operation": "add|modify|remove", "target": "prompt.system|constraints.denied|input.acceptance 等", "before": "修改前", "after": "修改后", "reason": "修改原因", "evidenceRef": "对应证据" } ],',
  '  "reasoning": "整体修改理由与依据（200字以内）",',
  '  "expectedMetrics": { "successRate": 0.8, "adoptionRate": 0.7, "note": "预期改善说明" },',
  '  "risks": ["潜在副作用或风险"],',
  '  "testCases": ["建议的验证用例1", "验证用例2"],',
  '  "candidateYaml": "完整的候选 Agent YAML 字符串"',
  '}',
].join('\n');

function parseLooseJson(text: string): any | null {
  const candidates: string[] = [text.trim()];
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const s of candidates) {
    try {
      const o = JSON.parse(s);
      if (o && typeof o === 'object') return o;
    } catch { /* try next */ }
  }
  return null;
}

function bumpPatchVersion(v: string): string {
  const m = String(v || '1.0.0').match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return '1.0.1';
  return `${m[1]}.${m[2]}.${Number(m[3]) + 1}`;
}

function enrichProposal(p: OptimizationProposal): OptimizationProposal {
  if (!p.candidateVersionId) return p;
  const v = getAgentVersion(p.candidateVersionId);
  if (!v) return p;
  return {
    ...p,
    candidateVersion: v.version,
    candidateYaml: manifestToYaml(normalizeAgentManifest(v.manifest)),
  };
}

app.post('/api/agents/:id/optimizations', async (c) => {
  const id = c.req.param('id');
  const agent = getAgent(id);
  if (!agent) return c.json({ error: 'agent not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const days = Math.min(365, Math.max(1, Number(b?.days ?? 30) || 30));
  const report = buildAgentDiagnosis(id, days);
  if (!report) return c.json({ error: 'agent not found' }, 404);
  const versions = listAgentVersions(id);
  const baseVersion = versions.find((v) => v.status === 'released') ?? versions[0] ?? null;
  const objective = {
    goal: String(b?.goal ?? '').trim(),
    focus: Array.isArray(b?.focus) ? b.focus.map(String) : [],
  };
  const task = createOptimizationTask({
    agentId: id,
    baseVersionId: baseVersion?.id ?? '',
    diagnosis: {
      generatedAt: report.generatedAt,
      rangeDays: report.rangeDays,
      totals: report.totals,
      issues: report.issues,
      evidence: report.evidence,
    },
    objective,
  });

  // 异步生成方案（不阻塞前端，前端轮询任务状态）
  void (async () => {
    try {
      const currentManifest = normalizeAgentManifest(manifestFromAgent(agent as unknown as Parameters<typeof manifestFromAgent>[0]));
      const diagnosisForPrompt = {
        rangeDays: report.rangeDays,
        totals: report.totals,
        issues: report.issues.map((it) => ({
          title: it.title,
          dimension: it.dimension,
          severity: it.severity,
          count: it.count,
          total: it.total,
          detail: it.detail,
          evidence: it.evidence.slice(0, 5),
          suggestions: it.suggestions,
        })),
        recentNegativeFeedback: report.evidence.negativeFeedback.slice(0, 5),
        changeVerdicts: report.evidence.changeVerdicts.slice(0, 5),
        failedTasks: report.evidence.failedTasks.slice(0, 5),
      };
      const userContent = [
        `智能体：${agent.name}（${agent.role}）`,
        `当前生产版本：v${currentManifest.basic.version}`,
        objective.goal ? `优化目标：${objective.goal}` : '优化目标：提高真实任务成功率与采纳率，降低返工',
        '',
        '【当前完整结构化定义 YAML】',
        manifestToYaml(currentManifest),
        '',
        '【近 ' + report.rangeDays + ' 天效能诊断数据（JSON）】',
        JSON.stringify(diagnosisForPrompt, null, 2),
        '',
        '请输出优化方案 JSON。',
      ].join('\n');
      const model = agent.modelId ? getModel(agent.modelId) ?? undefined : undefined;
      const reply = await coachReply(OPTIMIZER_SYSTEM_PROMPT, [{ role: 'user', content: userContent }], {
        temperature: 0.3,
        maxTokens: 4200,
        model,
      });
      const obj = parseLooseJson(reply);
      if (!obj) throw new Error('模型返回内容不是合法 JSON，请重试');
      let candidate: AgentManifest | null = null;
      const candidateYaml = String(obj.candidateYaml ?? obj.candidate_yaml ?? '').trim();
      if (candidateYaml) {
        const parsed = parseManifest(candidateYaml);
        if (parsed.manifest) candidate = parsed.manifest;
      }
      if (!candidate && obj.manifest && typeof obj.manifest === 'object') {
        const parsed = parseManifest(manifestToYaml(normalizeAgentManifest(obj.manifest)));
        if (parsed.manifest) candidate = parsed.manifest;
      }
      if (!candidate) throw new Error('模型没有返回合法的候选定义（candidateYaml 解析失败）');
      // 补齐与安全校验
      if (!candidate.basic.name) candidate.basic.name = currentManifest.basic.name;
      if (!candidate.basic.role) candidate.basic.role = currentManifest.basic.role;
      if (!candidate.prompt.system.trim()) candidate.prompt.system = currentManifest.prompt.system;
      if (candidate.basic.version === currentManifest.basic.version) candidate.basic.version = bumpPatchVersion(candidate.basic.version);
      const curTools = currentManifest.capabilities.tools ?? {};
      const candTools = candidate.capabilities.tools ?? {};
      if ((candTools.shell && !curTools.shell) || (candTools.web && !curTools.web)) {
        throw new Error('候选定义尝试扩大工具权限（shell / web），已拒绝生成候选版本');
      }
      const candidateVersion = createCandidateAgentVersion(id, candidate, {
        note: String(obj.summary ?? 'AI 优化候选版本').slice(0, 400),
        author: 'ai',
        source: 'ai',
        originalVersionId: baseVersion?.id ?? '',
      });
      const changes = Array.isArray(obj.changes) ? obj.changes : [];
      const risks = Array.isArray(obj.risks) ? obj.risks.map(String) : (Array.isArray(obj.riskAssessment?.risks) ? obj.riskAssessment.risks.map(String) : []);
      const testCases = Array.isArray(obj.testCases) ? obj.testCases.map(String) : [];
      addOptimizationProposal({
        taskId: task.id,
        agentId: id,
        candidateVersionId: candidateVersion?.id ?? '',
        summary: String(obj.summary ?? '').slice(0, 400),
        diagnosis: obj.diagnosis && typeof obj.diagnosis === 'object' ? obj.diagnosis : { problem: '', evidence: [], rootCauses: [] },
        changes,
        reasoning: String(obj.reasoning ?? ''),
        expectedEffect: obj.expectedMetrics && typeof obj.expectedMetrics === 'object' ? obj.expectedMetrics : {},
        riskAssessment: { risks },
        testCases,
      });
      updateOptimizationTask(task.id, { status: 'done', finishedAt: Date.now() });
      broadcast('agents', { action: 'candidate', agentId: id });
    } catch (e) {
      updateOptimizationTask(task.id, { status: 'error', error: String((e as Error)?.message ?? e).slice(0, 500), finishedAt: Date.now() });
    }
  })();

  return c.json({ data: task }, 202);
});

app.get('/api/agents/:id/optimizations', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  return c.json({
    data: {
      tasks: listOptimizationTasks(id, 20),
      proposals: listOptimizationProposals({ agentId: id, limit: 30 }).map(enrichProposal),
    },
  });
});

app.get('/api/optimizations/:id', (c) => {
  const task = getOptimizationTask(c.req.param('id'));
  if (!task) return c.json({ error: 'optimization task not found' }, 404);
  return c.json({
    data: {
      task,
      proposals: listOptimizationProposals({ taskId: task.id, limit: 10 }).map(enrichProposal),
    },
  });
});

app.post('/api/optimizations/proposals/:pid/apply', async (c) => {
  const p = getOptimizationProposal(c.req.param('pid'));
  if (!p) return c.json({ error: 'proposal not found' }, 404);
  if (p.status === 'applied') return c.json({ error: '该方案已应用' }, 400);
  if (!p.candidateVersionId) return c.json({ error: '方案没有关联候选版本' }, 400);
  const before = getAgent(p.agentId);
  const b = await c.req.json().catch(() => ({} as any));
  const actor = String(b?.actor ?? c.req.header('x-sbot-user') ?? '');
  const reason = String(b?.reason ?? `应用 AI 优化方案：${p.summary}`).slice(0, 400);
  const r = applyAgentManifestVersion(p.agentId, p.candidateVersionId, {
    action: 'release',
    actor,
    note: `应用 AI 优化方案：${p.summary || p.id}`.slice(0, 400),
    reason,
  });
  if (!r) return c.json({ error: '应用候选版本失败' }, 400);
  setOptimizationProposalStatus(p.id, 'applied');
  broadcast('agents', { action: 'update', agentId: p.agentId });
  announceAgentVersionNotice(r.agent, before?.version || '1.0.0', reason, actor || undefined);
  return c.json({ data: { proposal: getOptimizationProposal(p.id), agent: r.agent, version: r.version } });
});

app.post('/api/optimizations/proposals/:pid/ignore', (c) => {
  const p = getOptimizationProposal(c.req.param('pid'));
  if (!p) return c.json({ error: 'proposal not found' }, 404);
  if (p.status !== 'pending') return c.json({ error: '只有待处理方案可以忽略' }, 400);
  setOptimizationProposalStatus(p.id, 'ignored');
  if (p.candidateVersionId) {
    const v = getAgentVersion(p.candidateVersionId);
    if (v && (v.status === 'candidate' || v.status === 'draft')) setAgentVersionStatus(v.id, 'rejected');
  }
  return c.json({ data: getOptimizationProposal(p.id) });
});

app.post('/api/agents/import', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const parsed = parseManifest(String(b?.yaml ?? ''));
  if (!parsed.manifest) return c.json({ error: parsed.errors.join('；') || '定义不合法' }, 400);
  const m = parsed.manifest;
  const existing = listAgents().find((a) => a.name === m.basic.name);
  if (existing && b?.overwrite !== true) {
    return c.json({ error: `已存在同名智能体「${m.basic.name}」，传 overwrite: true 覆盖` }, 409);
  }
  let agentId: string;
  const creator = agentCreatorFromRequest(c);
  if (existing) {
    updateAgent(existing.id, { ...manifestAgentPatch(m), owner: existing.owner } as any);
    agentId = existing.id;
  } else {
    const created = createAgent({
      name: m.basic.name,
      role: m.basic.role,
      color: m.basic.color ?? '#5B8CFF',
      initial: m.basic.initial ?? m.basic.name.slice(0, 1),
      systemPrompt: m.prompt.system || String(b?.systemPrompt ?? ''),
      description: m.basic.description ?? '',
      greeting: m.presentation.greeting,
      starterQuestions: m.presentation.starterQuestions,
      speakingStyle: m.behavior.speakingStyle,
      replyLength: m.behavior.replyLength,
      tone: m.behavior.tone,
      defaultActivity: m.behavior.defaultActivity,
      defaultIntervalSecs: m.behavior.defaultIntervalSecs,
      subagents: m.behavior.subagents,
      modelParams: m.behavior.modelParams,
      visibility: 'team',
      tools: m.capabilities.tools ?? { read: true, web: false, shell: true },
      modelId: m.capabilities.model?.modelId ?? null,
      skills: m.capabilities.skills ?? [],
      kbIds: m.capabilities.kbIds ?? [],
      group: '',
      tags: [],
      shared: false,
      version: m.basic.version,
      owner: creator.name || m.basic.owner || '',
      ownerId: creator.id || null,
      manifest: m as unknown as Record<string, unknown>,
    });
    agentId = created.id;
  }
  const updatedAgent = getAgent(agentId)!;
  const snap = buildAgentSnapshot(updatedAgent);
  recordAgentVersion(agentId, {
    note: String(b?.note ?? '导入'),
    author: String(b?.author ?? ''),
    source: 'manual',
    status: 'released',
    action: existing ? 'release' : 'import',
    actor: String(b?.author ?? ''),
    manifestOverride: m,
    configOverride: snap.config,
    hashOverride: snap.hash,
  });
  broadcast('agents', { action: existing ? 'update' : 'create', agentId });
  return c.json({ data: getAgent(agentId) }, existing ? 200 : 201);
});

app.delete('/api/agents/:id', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: 'agent not found' }, 404);
  deleteAgent(id);
  broadcast('agents', { action: 'delete', agentId: id });
  try { refreshConfig(); } catch { /* 同步 kb_search 默认知识库范围 */ }
  return c.json({ ok: true });
});

/** 查看智能体记忆：私聊里保存的对话内容（跨会话发言时会参考最近 6 条） */
app.get('/api/agents/:id/memory', (c) => {
  const id = c.req.param('id');
  const agent = getAgent(id);
  if (!agent) return c.json({ error: '智能体不存在' }, 404);
  const q = String(c.req.query('q') ?? '').trim();
  const convs = listConversations().filter((cv) => cv.members.some((m) => m.memberType === 'agent' && m.memberId === id));
  const dm = convs
    .filter((cv) => cv.type === 'dm' && !cv.cloneOfAgentId)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
  const meta = dm ? agentMemoryMeta(dm.id, 6) : { total: 0, crossIds: [] as string[] };
  const source = dm
    ? (q ? searchAgentMemoryMessages(dm.id, q, 500) : listMessages(dm.id, 500).filter((m) => m.status === 'done' && (m.role === 'user' || m.role === 'assistant') && m.authorType !== 'system'))
    : [];
  const messages = source.map((m) => ({
    id: m.id,
    role: m.role,
    authorType: m.authorType,
    authorName: m.authorName ?? (m.role === 'user' ? '我' : agent.name),
    text: m.text,
    createdAt: m.createdAt,
  }));
  const groups = convs
    .filter((cv) => cv.type === 'group')
    .map((cv) => {
      const ownMessages = listMessages(cv.id, 300).filter((m) => m.authorType === 'agent' && m.authorId === id && m.status === 'done').length;
      return { id: cv.id, title: cv.title, updatedAt: cv.updatedAt, ownMessages };
    })
    .filter((g) => g.ownMessages > 0)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 12);
  return c.json({
    data: {
      agentId: id,
      agentName: agent.name,
      conversation: dm ? { id: dm.id, title: dm.title, createdAt: dm.createdAt, updatedAt: dm.updatedAt } : null,
      messages,
      totalMessages: meta.total,
      crossMemoryCount: meta.crossIds.length,
      crossMemoryIds: meta.crossIds,
      query: q,
      groups,
    },
  });
});

/** 导出单个智能体；withMemory=1 时把和本机用户的私聊记忆一起打成 zip */
app.get('/api/agents/:id/export', (c) => {
  const id = c.req.param('id');
  const agent = getAgent(id);
  if (!agent) return c.json({ error: '智能体不存在' }, 404);
  const requestedMemory = ['1', 'true'].includes(String(c.req.query('withMemory') ?? '').toLowerCase());
  const shareMemoryAllowed = agent.shareMemory !== false;
  // 共享设置关闭了记忆共享时，即使调用方传 withMemory=1 也只返回智能体本体
  const withMemory = requestedMemory && shareMemoryAllowed;

  const origin = {
    agentId: agent.originAgentId || agent.id,
    instanceId: agent.originInstanceId || getOrCreateInstanceId(),
    owner: agent.originOwner || agent.owner || '',
  };
  const zip = new AdmZip();
  zip.addFile('agent.json', Buffer.from(JSON.stringify({
    kind: 's-bot-agent',
    version: 1,
    exportedAt: Date.now(),
    origin,
    agent,
  }, null, 2), 'utf8'));

  let memoryCount = 0;
  let conversationId: string | null = null;
  if (withMemory) {
    const dm = listConversations()
      .filter((cv) => cv.type === 'dm' && !cv.cloneOfAgentId && cv.members.some((m) => m.memberId === id))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    const messages = dm
      ? listMessages(dm.id, 2000).filter((m) => m.status === 'done' && (m.role === 'user' || m.role === 'assistant'))
      : [];
    memoryCount = messages.length;
    conversationId = dm?.id ?? null;
    zip.addFile('memory/messages.json', Buffer.from(JSON.stringify({
      conversation: dm ? { id: dm.id, title: dm.title, createdAt: dm.createdAt, updatedAt: dm.updatedAt } : null,
      messages: messages.map((m) => ({
        role: m.role,
        text: m.text,
        createdAt: m.createdAt,
        authorName: m.authorName ?? null,
        modelId: m.modelId ?? null,
        parts: m.parts ?? [],
      })),
    }, null, 2), 'utf8'));
  }

  zip.addFile('manifest.json', Buffer.from(JSON.stringify({
    kind: 's-bot-agent-pack',
    version: 1,
    agentId: id,
    agentName: agent.name,
    hasMemory: withMemory,
    memoryCount,
    memoryWithheld: requestedMemory && !shareMemoryAllowed,
    conversationId,
    exportedAt: Date.now(),
  }, null, 2), 'utf8'));

  const buf = zip.toBuffer();
  const body = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  const name = `${agent.name}${withMemory ? '-智能体与记忆' : '-智能体'}.zip`;
  const encoded = encodeURIComponent(name);
  return c.body(body, 200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${encoded}"; filename*=UTF-8''${encoded}`,
  });
});

/** 导入/同步判重：按原始归属（origin）→ 原始 ID → 同名同岗位 依次匹配本地已有智能体 */
function findExistingAgentForImport(input: {
  originAgentId?: string;
  originInstanceId?: string;
  name?: string;
  role?: string;
  legacyId?: string;
}): ReturnType<typeof getAgent> | null {
  const agents = listAgents();
  const originId = String(input.originAgentId ?? '').trim();
  const originInst = String(input.originInstanceId ?? '').trim();
  if (originId) {
    const self = agents.find((a) => a.id === originId);
    if (self) return self;
    const strict = agents.find((a) => a.originAgentId === originId
      && (!originInst || !a.originInstanceId || a.originInstanceId === originInst));
    if (strict) return strict;
    const loose = agents.find((a) => a.originAgentId === originId);
    if (loose) return loose;
  }
  const legacyId = String(input.legacyId ?? '').trim();
  if (legacyId) {
    const direct = agents.find((a) => a.id === legacyId);
    if (direct) return direct;
  }
  const name = String(input.name ?? '').trim().toLowerCase();
  const role = String(input.role ?? '').trim().toLowerCase();
  if (name) {
    const byNameRole = agents.find((a) => a.name.trim().toLowerCase() === name
      && (!role || a.role.trim().toLowerCase() === role));
    if (byNameRole) return byNameRole;
  }
  return null;
}

function slugifySkillId(input: string): string {
  return String(input ?? '').toLowerCase().trim().replace(/[^a-z0-9_-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
}

/** 导入技能判重：同 ID、同名称或正文完全一致都视为本地已有技能 */
function findDuplicateLocalSkill(input: { id?: string; content?: string }): ReturnType<typeof readLocalSkills>[number] | null {
  const skills = readLocalSkills();
  const content = String(input.content ?? '');
  const fmName = (content.match(/^name:\s*(.+)$/m)?.[1] ?? '').replace(/^["']|["']$/g, '').trim();
  const wantedId = slugifySkillId(input.id || fmName || '');
  const wantedName = fmName.toLowerCase();
  const normalized = content.replace(/\r\n/g, '\n').trim();
  if (wantedId) {
    const byId = skills.find((s) => s.id === wantedId);
    if (byId) return byId;
  }
  if (wantedName) {
    const byName = skills.find((s) => s.name.trim().toLowerCase() === wantedName);
    if (byName) return byName;
  }
  if (normalized) {
    const byContent = skills.find((s) => s.content.replace(/\r\n/g, '\n').trim() === normalized);
    if (byContent) return byContent;
  }
  return null;
}

/** 导入智能体包（zip）：新建智能体，并把包里的私聊记忆恢复成一条新的私聊；本地已存在时直接返回已有智能体 */
function importAgentPackBuffer(buf: Buffer, fallbackOrigin?: { agentId?: string; instanceId?: string; owner?: string }): { agent: ReturnType<typeof createAgent>; conversationId: string; messages: number; duplicate?: boolean } {
  let zip: AdmZip;
  let agentEntry: AdmZip.IZipEntry | null = null;
  try {
    zip = new AdmZip(buf);
    agentEntry = zip.getEntry('agent.json') ?? null;
  } catch {
    throw new Error('不是有效的 zip 文件');
  }

  if (!agentEntry) throw new Error('不是有效的智能体包（缺少 agent.json）');

  let a: any;
  let parsedOrigin: any = null;
  try {
    const parsed = JSON.parse(zip.readAsText(agentEntry));
    a = parsed?.agent ?? parsed;
    parsedOrigin = parsed?.origin ?? parsed?.agent?.origin ?? null;
  } catch {
    throw new Error('agent.json 解析失败');
  }

  const name = String(a?.name ?? '').trim();
  const role = String(a?.role ?? '').trim();
  if (!name || !role) throw new Error('智能体包缺少名称或岗位');

  const originAgentId = String(parsedOrigin?.agentId ?? fallbackOrigin?.agentId ?? '');
  const originInstanceId = String(parsedOrigin?.instanceId ?? fallbackOrigin?.instanceId ?? '');
  const originOwner = String(parsedOrigin?.owner ?? fallbackOrigin?.owner ?? a?.owner ?? '');

  const existing = findExistingAgentForImport({
    originAgentId,
    originInstanceId,
    name,
    role,
    legacyId: typeof a?.id === 'string' ? a.id : '',
  });
  if (existing) {
    const conv = ensureDm(existing.id);
    return { agent: existing, conversationId: conv.id, messages: 0, duplicate: true };
  }

  const agent = createAgent({
    name,
    role,
    color: typeof a.color === 'string' && a.color ? a.color : '#5B8CFF',
    initial: typeof a.initial === 'string' && a.initial ? a.initial : name.slice(0, 1),
    avatar: typeof a.avatar === 'string' ? a.avatar.slice(0, 400_000) : '',
    description: String(a.description ?? ''),
    systemPrompt: String(a.systemPrompt ?? ''),
    ...agentExperienceFields(a),
    modelId: typeof a.modelId === 'string' && a.modelId ? a.modelId : null,
    visibility: a.visibility === 'private' ? 'private' : 'team',
    tools: a?.tools && typeof a.tools === 'object' ? a.tools : {},
    skills: Array.isArray(a.skills) ? a.skills.map((s: unknown) => String(s)) : [],
    kbIds: Array.isArray(a.kbIds) ? a.kbIds.map((s: unknown) => String(s)) : [],
    group: String(a.group ?? ''),
    tags: Array.isArray(a.tags) ? a.tags.map((s: unknown) => String(s)) : [],
    shared: false,
    shareMemory: a?.shareMemory !== false,
    owner: originOwner || (typeof a.owner === 'string' ? a.owner : ''),
    originAgentId,
    originInstanceId,
    originOwner,
  });

  const conv = ensureDm(agent.id);
  let count = 0;
  const memEntry = zip.getEntry('memory/messages.json');
  if (memEntry) {
    try {
      const mem = JSON.parse(zip.readAsText(memEntry));
      for (const m of (mem?.messages ?? []).slice(-2000)) {
        const text = String(m?.text ?? '').trim();
        if (!text) continue;
        const isUser = m.role === 'user';
        addMessage({
          conversationId: conv.id,
          authorType: isUser ? 'user' : 'agent',
          authorId: isUser ? null : agent.id,
          authorName: isUser ? '我' : agent.name,
          authorColor: isUser ? null : agent.color,
          authorInitial: isUser ? null : agent.initial,
          role: isUser ? 'user' : 'assistant',
          text,
          modelId: isUser ? null : (typeof m.modelId === 'string' ? m.modelId : null),
          status: 'done',
          parts: Array.isArray(m.parts) ? m.parts : [],
          createdAt: Number(m.createdAt) || Date.now(),
        });
        count++;
      }
    } catch { /* 记忆损坏就只导入智能体 */ }
  }

  broadcast('agents', { action: 'create', agentId: agent.id });
  return { agent, conversationId: conv.id, messages: count };
}

app.post('/api/agents/import-pack', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const base64 = String(b?.base64 ?? '');
  if (!base64) return c.json({ error: '缺少文件内容' }, 400);
  try {
    const data = importAgentPackBuffer(Buffer.from(base64, 'base64'));
    return c.json({ data }, data.duplicate ? 200 : 201);
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/* ---------- 云端终端（技术组件中心） ---------- */

function createAgentFromShared(a: any, origin?: { agentId?: string; instanceId?: string; owner?: string }): { agent: ReturnType<typeof createAgent>; conversationId: string; duplicate?: boolean } {
  const name = String(a?.name ?? '').trim();
  const role = String(a?.role ?? '').trim() || '智能体';
  if (!name) throw new Error('共享智能体缺少名称');
  const originAgentId = String(origin?.agentId ?? a?.originAgentId ?? a?.id ?? '');
  const originInstanceId = String(origin?.instanceId ?? a?.originInstanceId ?? '');
  const originOwner = String(origin?.owner ?? a?.originOwner ?? a?.owner ?? '');
  const existing = findExistingAgentForImport({
    originAgentId,
    originInstanceId,
    name,
    role,
    legacyId: typeof a?.id === 'string' ? a.id : '',
  });
  if (existing) {
    const conv = ensureDm(existing.id);
    return { agent: existing, conversationId: conv.id, duplicate: true };
  }
  const agent = createAgent({
    name,
    role,
    color: typeof a.color === 'string' && a.color ? a.color : '#5B8CFF',
    initial: typeof a.initial === 'string' && a.initial ? a.initial : name.slice(0, 1),
    avatar: typeof a.avatar === 'string' ? a.avatar.slice(0, 400_000) : '',
    description: String(a.description ?? ''),
    systemPrompt: String(a.systemPrompt ?? ''),
    ...agentExperienceFields({ ...a, owner: originOwner || a?.owner }),
    modelId: null,
    visibility: 'team',
    tools: {},
    skills: Array.isArray(a.skills) ? a.skills.map((s: unknown) => String(s)) : [],
    kbIds: [],
    group: String(a.group ?? ''),
    tags: Array.isArray(a.tags) ? a.tags.map((s: unknown) => String(s)) : [],
    shared: false,
    shareMemory: a?.shareMemory !== false,
    owner: originOwner,
    originAgentId,
    originInstanceId,
    originOwner,
  });
  const conv = ensureDm(agent.id);
  broadcast('agents', { action: 'create', agentId: agent.id });
  return { agent, conversationId: conv.id };
}

app.get('/api/cloud/terminals', async (c) => {
  try {
    return c.json({ data: await listCloudTerminals() });
  } catch (e) {
    return c.json({ error: `连接技术组件中心失败：${String((e as Error)?.message ?? e)}`, data: { center: '', terminals: [] } }, 502);
  }
});

app.get('/api/cloud/terminals/:id', async (c) => {
  try {
    return c.json({ data: await viewCloudTerminal(c.req.param('id')) });
  } catch (e) {
    return c.json({ error: `读取终端详情失败：${String((e as Error)?.message ?? e)}` }, 502);
  }
});

app.post('/api/cloud/sync/skill', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const terminalId = Number(b?.terminalId);
  const skillId = String(b?.skillId ?? '');
  if (!terminalId || !skillId) return c.json({ error: '缺少终端或技能 ID' }, 400);
  try {
    const view = await viewCloudTerminal(terminalId);
    const skill = view.skills.find((s) => String(s.id) === skillId || s.name === skillId);
    if (!skill?.content) return c.json({ error: '这台终端没有共享该技能的正文' }, 404);
    const existing = findDuplicateLocalSkill({ id: skill.id, content: skill.content });
    if (existing && b?.overwrite !== true) {
      return c.json({ data: { id: existing.id, path: '', duplicate: true } });
    }
    const r = importSkill({
      id: existing?.id || skill.id,
      content: skill.content,
      overwrite: b?.overwrite === true || !!existing,
    });
    resetSkillInventory();
    return c.json({ data: r });
  } catch (e) {
    return c.json({ error: `同步技能失败：${String((e as Error)?.message ?? e)}` }, 502);
  }
});

app.post('/api/cloud/sync/agent', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const terminalId = Number(b?.terminalId);
  const agentId = String(b?.agentId ?? '');
  const requestedMemory = b?.withMemory !== false;
  if (!terminalId || !agentId) return c.json({ error: '缺少终端或智能体 ID' }, 400);

  let shared: any = null;
  let terminalInstanceId = '';
  let terminalName = '';
  try {
    const view = await viewCloudTerminal(terminalId);
    shared = view.agents.find((a) => String(a.id) === agentId) ?? null;
    terminalInstanceId = String(view.terminal?.instanceId ?? '');
    terminalName = String(view.terminal?.name ?? '');
  } catch { /* 详情拿不到时，带记忆下载仍可能成功 */ }

  /** 原始归属：A 分享的智能体同步到 B 本地后仍算 A 的，中心端据此去重 */
  const origin = {
    agentId: String(shared?.originAgentId || shared?.id || agentId),
    instanceId: String(shared?.originInstanceId || terminalInstanceId || ''),
    owner: String(shared?.originOwner || shared?.owner || terminalName || ''),
  };
  // 分享方关闭了记忆共享时，即使拉取方勾选了带记忆也只同步智能体本体
  const shareMemoryAllowed = shared ? shared.shareMemory !== false : true;
  const withMemory = requestedMemory && shareMemoryAllowed;
  const memoryWithheld = requestedMemory && !shareMemoryAllowed;

  if (withMemory) {
    try {
      const buf = await downloadCloudAgent(terminalId, agentId, true);
      const data = importAgentPackBuffer(buf, origin);
      return c.json({ data: { ...data, memory: data.messages > 0 } }, data.duplicate ? 200 : 201);
    } catch (e) {
      // 终端离线/取不到记忆：回退成只同步智能体本体
      if (shared?.name) {
        try {
          const data = createAgentFromShared(shared, origin);
          return c.json({ data: { ...data, messages: 0, memory: false, warning: `未取到记忆：${String((e as Error)?.message ?? e)}` } }, data.duplicate ? 200 : 201);
        } catch { /* 落到下面的错误 */ }
      }
      return c.json({ error: `同步智能体失败：${String((e as Error)?.message ?? e)}` }, 502);
    }
  }

  if (!shared) return c.json({ error: '这台终端没有共享该智能体' }, 404);
  const data = createAgentFromShared(shared, origin);
  return c.json({
    data: {
      ...data,
      messages: 0,
      memory: false,
      ...(memoryWithheld ? { warning: '对方未共享记忆，仅同步了智能体本体' } : {}),
    },
  }, data.duplicate ? 200 : 201);
});

/* ---------- 智能体转交 ---------- */

app.post('/api/handoff/accept', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const targetId = String(b?.targetId ?? '').trim();
  const candidate = b?.candidate && typeof b.candidate === 'object' ? b.candidate : null;
  const summary = String(b?.summary ?? '').slice(0, 4000);
  const detail = String(b?.detail ?? '').slice(0, 12000);
  const reason = String(b?.reason ?? '').slice(0, 300);
  const fromAgentId = b?.fromAgentId ? String(b.fromAgentId) : null;
  const pathRefs = Array.isArray(b?.files) ? b.files.map(String).filter(Boolean).slice(0, 20) : [];
  const fileIds = Array.isArray(b?.fileIds) ? b.fileIds.map(String).filter(Boolean).slice(0, 20) : [];
  const sourceConversationId = b?.sourceConversationId ? String(b.sourceConversationId) : '';

  let agent = targetId ? getAgent(targetId) : null;
  if (!agent && candidate) {
    const name = String(candidate.name ?? '').trim().slice(0, 40);
    const role = String(candidate.role ?? '').trim().slice(0, 60) || '智能体';
    if (!name) return c.json({ error: '候选智能体缺少名称' }, 400);
    const prompt = String(candidate.prompt ?? '').slice(0, 2000);
    agent = createAgent({
      name,
      role,
      color: '#5B8CFF',
      initial: name.slice(0, 1),
      description: prompt.slice(0, 200),
      systemPrompt: prompt,
      modelId: null,
      visibility: 'team',
      tools: {},
      skills: [],
      kbIds: [],
      group: '',
      tags: [],
      shared: false,
    });
    broadcast('agents', { action: 'create', agentId: agent.id });
  }
  if (!agent) return c.json({ error: '找不到要转交的智能体' }, 404);

  const conv = ensureDm(agent.id);
  const from = fromAgentId ? getAgent(fromAgentId) : null;

  // 转交时把附件也带过去：上传的文件复制到数据目录（带原文件名），代码文件直接给绝对路径
  const attached: string[] = [...pathRefs];
  if (fileIds.length) {
    const outDir = join(dataDir, 'handoff', conv.id);
    try { mkdirSync(outDir, { recursive: true }); } catch { /* ignore */ }
    for (const id of fileIds) {
      const meta = getFileMeta(id);
      if (!meta) continue;
      try {
        const dest = join(outDir, meta.name);
        copyFileSync(fileBlobPath(id), dest);
        attached.push(dest);
      } catch { /* ignore */ }
    }
  }
  const unique = [...new Set(attached)];

  const body = detail || summary;
  // 把源会话里用户最后一条需求也带上：方案/文档往往就写在里面
  let request = '';
  if (sourceConversationId) {
    try {
      const recent = listMessages(sourceConversationId, 12);
      const users = [...recent].reverse().filter((m) => m.role === 'user' && m.text.trim());
      // 优先带信息量大的那条（方案/文档通常在长消息里），实在没有就带最后一条
      const picked = users.find((m) => m.text.trim().length >= 40) ?? users[0];
      if (picked && !body.includes(picked.text.trim().slice(0, 40))) request = picked.text.trim().slice(0, 8000);
    } catch { /* ignore */ }
  }
  const text = [
    `【转交内容${from ? ` · 来自${from.name}` : ''}】`,
    reason ? `原因：${reason}` : '',
    body ? `\n${body}` : '（对方没有留下正文，请先向用户确认要做什么）',
    request ? `\n\n用户原始需求：\n${request}` : '',
    unique.length ? `\n\n相关文件（可直接读取）：\n${unique.map((p) => `- ${p}`).join('\n')}` : '',
  ].filter(Boolean).join('\n');

  const msg = addMessage({
    conversationId: conv.id,
    authorType: 'agent',
    authorId: from?.id ?? null,
    authorName: from?.name ?? '转交',
    authorColor: from?.color ?? null,
    authorInitial: from?.initial ?? null,
    role: 'assistant',
    text,
    parts: [
      { type: 'handoff-received', fromName: from?.name ?? '智能体', summary: body.slice(0, 4000), reason },
      ...unique.map((p) => ({ type: 'file-ref', name: p.replace(/\\/g, '/').split('/').pop() ?? p, path: p })),
    ],
  });
  return c.json({ data: { conversationId: conv.id, agent, messageId: msg.id } }, 201);
});

/* ---------- 任务 ---------- */

app.get('/api/tasks', (c) => c.json({ data: listTasks() }));

app.post('/api/tasks', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const title = String(b?.title ?? '').trim();
  if (!title) return c.json({ error: 'title required' }, 400);
  const serverId = b?.serverId ? String(b.serverId).trim() : '';
  const boundServer = serverId ? getServer(serverId) : null;
  if (serverId && !boundServer) return c.json({ error: '服务器不存在' }, 404);
  let assigneeId = b?.assigneeId ? String(b.assigneeId) : null;
  // 从服务器维护页产生的任务：未显式指定时自动指派给服务器的关联智能体
  if (!assigneeId && boundServer?.agentId) assigneeId = boundServer.agentId;
  const serverLine = boundServer
    ? `---\n关联服务器：${boundServer.name || boundServer.host}（${boundServer.username ? `${boundServer.username}@` : ''}${boundServer.host}:${boundServer.port}）`
    : '';
  const description = [String(b?.description ?? '').trim(), serverLine].filter(Boolean).join('\n\n');
  const task = createTask({
    title,
    description,
    conversationId: b?.conversationId ? String(b.conversationId) : null,
    creatorName: String(b?.creatorName ?? (boundServer ? '服务器维护' : '未知')),
    priority: ['high', 'mid', 'low'].includes(b?.priority) ? b.priority : 'mid',
    assigneeId,
    dueDate: b?.dueDate !== undefined && b?.dueDate !== null && Number.isFinite(Number(b.dueDate)) && Number(b.dueDate) > 0
      ? Number(b.dueDate)
      : null,
    projectId: b?.projectId ? String(b.projectId) : null,
    projectTitle: String(b?.projectTitle ?? ''),
    centerTaskId: b?.centerTaskId ? String(b.centerTaskId) : null,
    centerTaskUrl: String(b?.centerTaskUrl ?? ''),
    source: ['manual', 'suggestion', 'gitlab', 'center', 'import'].includes(String(b?.source))
      ? (String(b.source) as 'manual' | 'suggestion' | 'gitlab' | 'center' | 'import')
      : 'manual',
    category: typeof b?.category === 'string' ? b.category : undefined,
    pinned: b?.pinned === true,
    parentTaskId: b?.parentTaskId ? String(b.parentTaskId) : null,
    checklist: Array.isArray(b?.checklist)
      ? b.checklist
          .filter((x: any) => x && typeof x.text === 'string' && x.text.trim())
          .map((x: any, i: number) => ({ id: String(x.id ?? `ci_${Date.now().toString(36)}_${i}`), text: String(x.text).trim(), done: !!x.done }))
      : [],
  });
  broadcast('task', task, task.conversationId ?? undefined);
  return c.json({ data: task }, 201);
});

/* ---------- 首页一句话：AI 判断是闲聊陪伴还是任务需求；任务则拆成任务链并创建任务 ---------- */
const TASK_CHAIN_PROMPT = `你是 S-BOT 的工作助手兼陪伴伙伴。先判断用户这句话的意图，再二选一输出：
如果提供了历史对话，请务必结合上文理解用户当前这句话的指代、追问和情绪变化，保持连贯；不要重复询问上文已经说过的信息。

【A. 闲聊 / 陪伴】用户是在打招呼、表达心情、问天气、说累/困/开心/焦躁、感谢、回应关怀、请你就近期任务给点安排/优先级建议、讲笑话/故事，或随便聊聊 → kind="chat"，像贴心的工作伙伴或朋友一样自然聊天。
- 用户说「再来一个 / 继续 / 还有吗 / 换一个 / 下一个 / 然后呢」等短句时，必须结合历史判断：如果上一轮在闲聊（例如讲笑话、聊生活、聊心情），这是在延续闲聊，必须继续 kind="chat"，不要把「讲笑话」当成工作任务，也不要生成任务链。
- 只有用户明确要求交付工作成果，或要求操作电脑/系统/文件/服务器时才用 kind="chain"；拿不准是不是工作任务时，优先 kind="chat"。
- 闲聊时不要过于简短、不要像客服一样三言两语：结合用户的话自然展开到 150–300 字左右，有温度、有细节、有来有回，让人愿意继续说下去。
- 先接住情绪，再主动找一个轻松、安全的话题延展（例如今天的小确幸、最近在听/看的、休息方式、呼吸或伸展、饮食、天气体感、周末打算等）；每次最多问 1–2 个开放式问题，避免连环追问。
- 如果用户焦躁、压力大或很累：先共情和安抚，再给一个很小的落地建议（比如先深呼吸几次、把担心的事写下来、今天只做最小的一步），不要催任务，也不要讲大道理。
- 不要假装知道实时天气或用户的心情；天气话题可以聊体感、穿搭、出行和适合做的事。
- 不要说教，不要生硬地转回任务，闲聊时不要以“有什么要推进的事”这类任务提问结尾；如果用户主动提到工作再顺带关心。
- 如果用户只是表达情绪，先共情、陪伴，不要强行拆任务。
- 用户问“今天先做什么 / 怎么安排 / 先做哪件”时，结合下面的当前工作上下文（任务数量、优先级、难度）给出建议，不要生成任务链（这类问题可以精炼一些）。
- 每次闲聊都给出 2–3 个贴合上下文和用户状态的后续可点击气泡 suggestions（每条 16 字以内，偏陪伴和话题延展，例如「最近有点焦虑」「聊聊今天的小确幸」「今天适合做什么」「陪我放松一下」）；不适合给建议时返回空数组。

【B. 工作任务】用户需要排查、实现、整理、分析、写文档、推进某个任务等 → kind="chain"，只负责把需求拆解成 1-5 个有先后顺序的任务（不要在这里选智能体，后续会由指派专家匹配）。
- 涉及监控、巡检、定时/周期执行、条件触发、异常告警的请求都属于工作任务 kind="chain"（例如「在本地监控某服务器上的某服务是否正常，不正常时通知到 Mattermost 某频道」「每天检查服务并在异常时通知到频道」）：拆解为可执行步骤（确认监控目标与判断方式、编写/配置本地定时监控脚本或计划任务、异常时调用 Mattermost 工具发送到指定频道、验证通知链路），不要输出 workbench，也不要输出 mattermost.send。
- 每个步骤必须写清楚 need：这一步需要什么能力/岗位（10 字内，例如“内网运维”“数据库排查”“前端开发”“后端接口”“测试验证”“文档整理”“浏览器巡检”）。
- 简单需求 1-2 步即可，复杂需求 3-5 步，不要过度拆分。
- 每个步骤都要具体可执行：title 不超过 20 字；description 写清楚目标、关键动作和验收标准，不超过 200 字。
- priority 只能是 high / mid / low。
- 如果下面提供了【历史相似任务参考】：只能用于理解用户指代（如“继续/上次/按之前那样”）、参考步骤拆分粒度和智能体选择；不得把旧任务的结论或结果当成当前事实，不要照搬旧结果；当前需求与历史有差异时以当前需求为准。

【C. 工作台配置】用户明确要配置 S-BOT 主题/配色、RAGFlow/知识库、服务器/SSH、Mattermost、模型服务、Seafile 同步、GitLab、JMeter、浏览器工具或 Office 工具，或者要**立即给某个具体的人一次性发一条 Mattermost 私信/传话**（例如「给张三发消息：明天开会」，已明确收件人且不涉及监控/定时/频道通知）→ kind="workbench"，actionId 只能是 "theme.configure" / "ragflow.configure" / "server.connect" / "mattermost.configure" / "mattermost.send" / "model.configure" / "seafile.configure" / "gitlab.configure" / "jmeter.configure" / "browser.configure" / "office.configure"，reply 用一句话说明会打开对应的配置卡片。注意：发到 Mattermost 频道/群（包括只给频道 ID 或「xxx 频道」）、定时/周期发送、监控是否正常、异常/条件告警（例如「监控服务是否正常，不正常时通知到某频道」「每天给频道发消息」）都不是工作台 mattermost.send，必须走 kind="chain" 交给智能体执行；拿不准时用 kind="chain"，不要输出 workbench。其他任务或闲聊不要输出 workbench。

用户称呼：{USER}
当前时间：{TIME}

当前工作上下文（给 AI 参考，用于关怀、建议和任务拆解）：
{TASK_CONTEXT}

历史相似任务参考（供理解意图和拆解参考，不是当前事实；为空表示没有相似历史）：
{HISTORY_REFERENCE}

只输出一个合法 JSON 对象，不要输出 Markdown 代码块或其他文字：
闲聊：{"kind":"chat","reply":"自然、温暖、有延展的中文回复（约150-300字）","suggestions":["可点击气泡1","可点击气泡2"]}
任务：{"kind":"chain","title":"任务链标题（15字内）","summary":"一句话说明整体推进思路","steps":[{"title":"步骤标题","description":"具体要做什么","priority":"mid","need":"所需能力/岗位（10字内）"}]}
工作台：{"kind":"workbench","actionId":"theme.configure|ragflow.configure|server.connect|mattermost.configure|mattermost.send|model.configure|seafile.configure|gitlab.configure|jmeter.configure|browser.configure|office.configure","reply":"一句话说明"}
JSON 格式要求：reply 等字符串里如果需要换行，必须写成 \\n，英文双引号必须转义，不要把未转义的换行直接写进 JSON 字符串。`;

const ASSIGN_AGENT_PROMPT = `你是 S-BOT 的任务指派专家。请为下面每个任务步骤，从可用智能体名单中选出最匹配的一个智能体（只能使用名单里的 id；没有合适人选就留空字符串，不要硬凑）。

可用智能体：
{ROSTER}

用户称呼：{USER}

指派原则：
1. 逐条对照步骤的标题、描述、所需能力（need）与智能体的角色、分组、标签、擅长技能、简介、系统提示节选，必须专业对口。
2. 必须尊重智能体的职责边界：系统提示/简介里明确写了“不碰 / 不管 / 不负责 / 不做 / 只负责登记 / 只做提示 / 只回答使用问题”的领域绝对不能派给它。只负责登记、提示、咨询、回答使用手册的智能体只能做对应辅助工作，不能派去实际执行、编写脚本或改动系统。
3. 每步的 keywordCandidates 只是系统按关键词给出的参考，可能不准确；合适可优先考虑，不合适就忽略它，从完整名单中按实际职责选择，绝不能因为候选里有就硬选；不要默认选第一个或名字顺眼的。
4. 参考：内网/堡垒机/服务器巡检选堡垒机或运维相关；数据库/SQL 选数据库相关；前端页面选前端；后端接口选后端；压测/测试/用例选测试相关；文档/纪要/方案整理选文档相关；浏览器巡检选浏览器/黑盒测试相关。
5. 同一步骤只选 1 个智能体；多个步骤专业不同时，应分别分给各自对口的不同智能体。
6. 没有把握或确实没有匹配的智能体时，agentId 留空字符串，不要为了填满而乱指派。
7. 只输出 JSON，格式：{"assignments":[{"index":1,"agentId":"智能体id或空字符串","reason":"匹配依据（15字内）"}]}
{HISTORY_HINTS}`;

type AgentLike = ReturnType<typeof listAgents>[number];

const AGENT_SYNONYM_GROUPS: string[][] = [
  ['内网', '堡垒机', '跳板机', '服务器', '运维', 'ssh', 'linux'],
  ['数据库', 'mysql', 'sql', '达梦', 'dm8', '慢查询'],
  ['前端', '页面', '界面', 'react', 'vue', 'css', '样式'],
  ['后端', '接口', 'api', '服务端', 'java', 'spring', 'python', 'node'],
  ['测试', '用例', '压测', 'jmeter', '验收', '缺陷'],
  ['文档', '纪要', '报告', '方案', '总结', '文案', '公文', '写作'],
  ['浏览器', '巡检', '页面检查', '黑盒', '自动化测试'],
  ['容器', 'docker', '镜像', '部署', 'k8s'],
];

function agentPromptExcerpt(agent: AgentLike, max = 260): string {
  return String(agent.systemPrompt ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/##\s*效能优化约束[\s\S]*$/m, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** 本地关键词匹配时去掉带否定边界的句子，避免“不碰接口压测”反而匹配到压测 */
function agentPromptForMatch(agent: AgentLike): string {
  return String(agent.systemPrompt ?? '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .split(/[。；;\n]/)
    .map((s) => s.trim())
    .filter((s) => s && !/不碰|不管|不负责|不做|不介入|不参与|不涉及|严禁/.test(s))
    .join('。')
    .slice(0, 320);
}

function buildAgentRoster(agents: AgentLike[], maxAgents = 50): string {
  return agents.slice(0, maxAgents).map((a) => {
    const excerpt = agentPromptExcerpt(a);
    return [
      `- id=${a.id}｜名称=${a.name}｜角色=${a.role || '智能体'}${a.group ? `｜分组=${a.group}` : ''}`,
      a.tags?.length ? `  标签：${a.tags.slice(0, 8).join('、')}` : '',
      a.skills?.length ? `  擅长技能：${a.skills.slice(0, 10).join('、')}` : '',
      a.description ? `  简介：${String(a.description).replace(/\s+/g, ' ').slice(0, 180)}` : '',
      excerpt ? `  系统提示节选：${excerpt}` : '',
    ].filter(Boolean).join('\n');
  }).join('\n');
}

/* ---------- 首页任务链：历史相似任务检索（本地字面相似度，无需向量库） ---------- */

const HISTORY_SIM_STOP_GRAMS = new Set([
  '是否', '可以', '需要', '帮我', '一下', '一个', '这个', '那个', '什么', '怎么', '然后',
  '进行', '处理', '问题', '任务', '我们', '你们', '他们', '请你', '请帮', '现在', '以及',
  '或者', '如果', '的话', '没有', '不是', '就是', '还是', '已经', '可能', '应该', '继续',
  '上次', '之前', '那个', '同样', '照旧', '接着', '麻烦', '谢谢', '你好', '请帮我',
]);

function historySimTerms(text: string): Set<string> {
  const out = new Set<string>();
  const s = String(text ?? '').toLowerCase();
  for (const m of s.matchAll(/[a-z0-9][a-z0-9._-]{1,}/g)) out.add(m[0]);
  for (const part of s.replace(/[^\u4e00-\u9fa5]+/g, ' ').split(/\s+/)) {
    if (part.length < 2) continue;
    for (let i = 0; i < part.length - 1; i++) {
      const g = part.slice(i, i + 2);
      if (!HISTORY_SIM_STOP_GRAMS.has(g)) out.add(g);
    }
  }
  return out;
}

/** 查询词覆盖率为主 + 少量 Jaccard，再叠加同义领域组加分 */
function historySimScore(queryText: string, queryTerms: Set<string>, candidateText: string): number {
  if (!queryTerms.size) return 0;
  const candTerms = historySimTerms(candidateText);
  if (!candTerms.size) return 0;
  let hits = 0;
  for (const t of queryTerms) if (candTerms.has(t)) hits += 1;
  if (!hits) return 0;
  const cover = hits / queryTerms.size;
  const jaccard = hits / (queryTerms.size + candTerms.size - hits);
  const qLower = queryText.toLowerCase();
  const cLower = candidateText.toLowerCase();
  let groupBonus = 0;
  for (const group of AGENT_SYNONYM_GROUPS) {
    if (group.some((w) => qLower.includes(w.toLowerCase())) && group.some((w) => cLower.includes(w.toLowerCase()))) {
      groupBonus += 0.07;
    }
  }
  return Math.min(1, 0.8 * cover + 0.2 * jaccard + Math.min(groupBonus, 0.21));
}

interface SimilarChainStep {
  title: string;
  description: string;
  agentId: string | null;
  agentName: string;
  result: string;
  dispatchState: string;
}

interface SimilarTaskChain {
  id: string;
  title: string;
  summary: string;
  prompt: string;
  stateLabel: string;
  ageDays: number;
  score: number;
  steps: SimilarChainStep[];
  doneCount: number;
  total: number;
}

function describeStoredChainState(chain: Record<string, any>, steps: SimilarChainStep[]): { label: string; weight: number } {
  const total = steps.length;
  const done = steps.filter((s) => s.dispatchState === 'done').length;
  const failed = steps.some((s) => s.dispatchState === 'failed' || s.dispatchState === 'blocked');
  const waiting = steps.some((s) => s.dispatchState === 'handoff' || s.dispatchState === 'waiting_user');
  if (total > 0 && done === total) return { label: '已完成', weight: 1 };
  if (failed) return { label: `未完成（部分失败 ${done}/${total}）`, weight: 0.75 };
  if (waiting) return { label: `暂停（等待确认 ${done}/${total}）`, weight: 0.7 };
  if (done > 0) return { label: `进行中（${done}/${total}）`, weight: 0.85 };
  if (chain.status === 'confirming') return { label: '待确认未执行', weight: 0.55 };
  return { label: '进行中', weight: 0.65 };
}

function findSimilarTaskChains(
  queryText: string,
  opts: { creatorName?: string; limit?: number; minScore?: number } = {},
): SimilarTaskChain[] {
  const text = String(queryText ?? '').trim();
  if (!text) return [];
  const queryTerms = historySimTerms(text);
  if (!queryTerms.size) return [];
  const creatorName = String(opts.creatorName ?? '').trim();
  const limit = opts.limit ?? 3;
  const minScore = opts.minScore ?? 0.22;
  const now = Date.now();
  const out: SimilarTaskChain[] = [];
  for (const raw of listTaskChains()) {
    const chain = raw as Record<string, any>;
    const id = String(chain.id ?? '');
    if (!id || id.startsWith('chain_planning_')) continue;
    if (chain.status === 'planning') continue;
    const rawSteps = Array.isArray(chain.steps) ? chain.steps : [];
    if (!rawSteps.length) continue;
    const steps: SimilarChainStep[] = [];
    const creators: string[] = [];
    for (const s of rawSteps) {
      if (!s || typeof s.title !== 'string') continue;
      steps.push({
        title: String(s.title).trim(),
        description: String(s.description ?? '').trim(),
        agentId: s.agentId ? String(s.agentId) : null,
        agentName: String(s.agentName ?? '').trim(),
        result: String(s.result ?? '').trim(),
        dispatchState: String(s.dispatchState ?? ''),
      });
      if (s.taskId) {
        const creator = getTask(String(s.taskId))?.creatorName;
        if (creator) creators.push(creator);
      }
    }
    if (!steps.length) continue;
    // 多人环境下只参考同一创建者的任务链；查不到创建者信息时不拦截
    if (creatorName && creatorName !== '未知' && creators.length && !creators.includes(creatorName)) continue;
    const candidateText = [
      chain.title, chain.summary, chain.prompt,
      ...steps.map((s) => `${s.title} ${s.description}`),
    ].filter(Boolean).join('\n').slice(0, 6000);
    const baseScore = historySimScore(text, queryTerms, candidateText);
    if (baseScore <= 0) continue;
    const createdAt = Number(chain.createdAt) || Number(chain.updatedAt) || now;
    const ageDays = Math.max(0, (now - createdAt) / 86_400_000);
    const state = describeStoredChainState(chain, steps);
    const recency = 1 / (1 + ageDays / 60);
    const score = baseScore * state.weight * recency;
    if (score < minScore) continue;
    out.push({
      id,
      title: String(chain.title ?? '').trim() || '任务链',
      summary: String(chain.summary ?? '').trim(),
      prompt: String(chain.prompt ?? '').trim(),
      stateLabel: state.label,
      ageDays: Math.round(ageDays),
      score,
      steps,
      doneCount: steps.filter((s) => s.dispatchState === 'done').length,
      total: steps.length,
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

function clipHistoryText(text: string, max: number): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function formatSimilarChainsForPrompt(chains: SimilarTaskChain[], maxChars = 2600): string {
  if (!chains.length) return '';
  const blocks: string[] = [];
  let used = 0;
  chains.forEach((c, i) => {
    const stepLines = c.steps.slice(0, 6).map((s, si) => {
      const who = s.agentName ? `（智能体：${s.agentName}）` : '';
      const res = s.dispatchState === 'done' && s.result ? ` → 结果：${clipHistoryText(s.result, 220)}` : '';
      return `   ${si + 1}. ${clipHistoryText(s.title, 40)}${who}${res}`;
    });
    const block = [
      `${i + 1}. 任务链「${clipHistoryText(c.title, 60)}」｜${c.stateLabel}｜${c.ageDays <= 0 ? '今天' : `${c.ageDays} 天前`}`,
      `   原始需求：${clipHistoryText(c.prompt, 260)}`,
      ...stepLines,
    ].join('\n');
    if (used + block.length > maxChars) return;
    blocks.push(block);
    used += block.length + 1;
  });
  return blocks.join('\n');
}

interface HistoryAssignHint {
  index: number;
  agentId: string;
  agentName: string;
  stepTitle: string;
  fromTitle: string;
}

function buildHistoryAssignHints(
  steps: Array<{ title: string; description: string; need: string }>,
  historyChains: SimilarTaskChain[],
  agents: AgentLike[],
): HistoryAssignHint[] {
  if (!historyChains.length || !steps.length) return [];
  const allowed = new Map(agents.map((a) => [a.id, a]));
  const hints: HistoryAssignHint[] = [];
  steps.forEach((step, i) => {
    const qText = `${step.need} ${step.title} ${step.description}`;
    const qTerms = historySimTerms(qText);
    if (!qTerms.size) return;
    let best: { score: number; agent: AgentLike; fromTitle: string } | null = null;
    for (const chain of historyChains) {
      for (const hs of chain.steps) {
        if (!hs.agentId || !allowed.has(hs.agentId)) continue;
        const score = historySimScore(qText, qTerms, `${hs.title} ${hs.description}`);
        if (score < 0.24) continue;
        const bonus = hs.dispatchState === 'done' ? 0.04 : 0;
        if (!best || score + bonus > best.score) {
          best = { score: score + bonus, agent: allowed.get(hs.agentId)!, fromTitle: hs.title };
        }
      }
    }
    if (best) {
      hints.push({
        index: i + 1,
        agentId: best.agent.id,
        agentName: best.agent.name,
        stepTitle: step.title,
        fromTitle: best.fromTitle,
      });
    }
  });
  return hints;
}

function formatHistoryAssignHints(hints: HistoryAssignHint[]): string {
  if (!hints.length) return '';
  return [
    '【历史相似步骤的智能体参考（仅作倾向参考，名单可能已变化，只能使用上面可用名单里的 id；若历史智能体不合适或不在名单中请忽略）】',
    ...hints.map((h) => `- 步骤 ${h.index}「${clipHistoryText(h.stepTitle, 30)}」历史上由「${h.agentName}」（id=${h.agentId}）执行，来自步骤「${clipHistoryText(h.fromTitle, 30)}」`),
  ].join('\n');
}

/** 检查智能体是否明确声明“不碰/不负责”当前步骤的领域 */
function agentForbiddenReason(agent: AgentLike, text: string): string {
  const profile = `${agent.description ?? ''}。${String(agent.systemPrompt ?? '').replace(/<!--[\s\S]*?-->/g, ' ')}`;
  const clauses = profile.split(/[。；;\n]/).map((s) => s.trim()).filter(Boolean);
  const stop = new Set(['接口', '系统', '服务', '功能', '问题', '工作', '内容', '用户', '代码', '技术', '实现', '方面', '相关']);
  for (const clause of clauses) {
    const neg = clause.match(/不碰|不管|不负责|不做|不介入|不参与|不涉及/);
    if (!neg || neg.index == null) continue;
    const tail = clause.slice(neg.index + neg[0].length);
    const phrases = tail.split(/[和与及、，,\s/]+/).map((x) => x.trim()).filter((x) => x.length >= 2);
    for (const phrase of phrases) {
      if (text.includes(phrase)) return clause;
      for (let i = 0; i < phrase.length - 1; i++) {
        const gram = phrase.slice(i, i + 2);
        if (!stop.has(gram) && /^[\u4e00-\u9fa5]{2}$/.test(gram) && text.includes(gram)) {
          // 双字重叠需要至少 2 个非停用词匹配，避免“接口/代码”这类泛词误伤
          let hits = 0;
          for (let j = 0; j < phrase.length - 1; j++) {
            const g = phrase.slice(j, j + 2);
            if (!stop.has(g) && /^[\u4e00-\u9fa5]{2}$/.test(g) && text.includes(g)) hits += 1;
          }
          if (hits >= 2) return clause;
        }
      }
    }
  }
  return '';
}

/** 仅做登记/提示/使用向导/咨询的智能体不参与实际任务执行指派（除非步骤本身就是登记类） */
function agentIsNonExecutorForStep(agent: AgentLike, stepText: string): boolean {
  if (/登记|录入|建单|工单|创建任务|记录任务/.test(stepText)) return false;
  const nameRole = `${agent.name ?? ''} ${agent.role ?? ''}`;
  const profile = `${nameRole} ${agent.description ?? ''} ${String(agent.systemPrompt ?? '').replace(/<!--[\s\S]*?-->/g, ' ')}`;
  const advisory = /操作任务登记|任务登记员|使用向导|使用手册|使用说明/.test(nameRole)
    || /只负责[^。；\n]{0,40}(登记|提示|回答|咨询|引导)/.test(profile)
    || /仅负责[^。；\n]{0,40}(登记|提示|回答|咨询|引导)/.test(profile)
    || /只回答[^。；\n]{0,30}(使用|怎么用|问题)/.test(profile)
    || /仅回答[^。；\n]{0,30}(使用|怎么用|问题)/.test(profile);
  return advisory;
}

function matchAgentScore(agent: AgentLike, text: string): number {
  const s = text.toLowerCase();
  const hay = [agent.name, agent.role, agent.group ?? '', ...(agent.tags ?? []), ...(agent.skills ?? []), agent.description ?? '', agentPromptForMatch(agent)].join(' ').toLowerCase();
  let score = 0;
  const terms = [agent.name, agent.role, agent.group ?? '', ...(agent.tags ?? []), ...(agent.skills ?? [])]
    .flatMap((x) => String(x).toLowerCase().split(/[\s,，、/|()（）·:：\-]+/))
    .filter((w) => w.length >= 2);
  for (const w of new Set(terms)) {
    if (s.includes(w)) score += w.length >= 3 ? 6 : 3;
  }
  for (const group of AGENT_SYNONYM_GROUPS) {
    if (group.some((w) => s.includes(w)) && group.some((w) => hay.includes(w))) score += 4;
  }
  const grams = new Set<string>();
  for (const part of s.replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ').split(/\s+/)) {
    if (/^[\u4e00-\u9fa5]+$/.test(part)) {
      for (let i = 0; i < part.length - 1; i++) grams.add(part.slice(i, i + 2));
    }
  }
  let overlap = 0;
  for (const g of grams) if (hay.includes(g)) overlap += 1;
  score += Math.min(overlap, 12);
  return score;
}

function rankAgentsForText(text: string, agents: AgentLike[]): Array<{ agent: AgentLike; score: number }> {
  return agents
    .map((agent) => ({ agent, score: matchAgentScore(agent, text) }))
    .sort((a, b) => b.score - a.score || a.agent.name.localeCompare(b.agent.name));
}

async function assignAgentsForSteps(
  steps: Array<{ title: string; description: string; need: string }>,
  agents: AgentLike[],
  creatorName: string,
  historyHints: HistoryAssignHint[] = [],
): Promise<Array<{ agentId: string | null; agentName: string }>> {
  const agentMap = new Map(agents.map((a) => [a.id, a]));
  const stepText = (s: { title: string; description: string; need: string }) => `${s.need} ${s.title} ${s.description}`;
  const allowedRanked = (s: { title: string; description: string; need: string }) => {
    const text = stepText(s);
    return rankAgentsForText(text, agents).filter((x) => !agentForbiddenReason(x.agent, text) && !agentIsNonExecutorForStep(x.agent, text));
  };
  const fallbackLocal = () => steps.map((s, i) => {
    const ranked = allowedRanked(s);
    // 历史相似步骤的智能体参考：仍需通过职责/非执行者过滤后才采用
    const hint = historyHints.find((h) => h.index === i + 1);
    const hintAgent = hint ? ranked.find((x) => x.agent.id === hint.agentId) : undefined;
    if (hintAgent) return { agentId: hintAgent.agent.id, agentName: hintAgent.agent.name };
    const top = ranked[0];
    if (top && top.score >= 8) return { agentId: top.agent.id, agentName: top.agent.name };
    return { agentId: null, agentName: '未指派' };
  });
  if (!agents.length) return steps.map(() => ({ agentId: null, agentName: '未指派' }));
  try {
    const stepPayload = steps.map((s, i) => {
      const candidates = allowedRanked(s)
        .filter((x) => x.score >= 8)
        .slice(0, 3)
        .map((x) => `${x.agent.name}(${x.agent.id})`);
      return { index: i + 1, title: s.title, need: s.need, description: s.description, keywordCandidates: candidates };
    });
    const reply = await coachReply(
      ASSIGN_AGENT_PROMPT
        .replace('{ROSTER}', () => buildAgentRoster(agents) || '（暂无可用智能体）')
        .replace('{USER}', () => creatorName)
        .replace('{HISTORY_HINTS}', () => formatHistoryAssignHints(historyHints)),
      [{ role: 'user', content: JSON.stringify({ steps: stepPayload }) }],
      { temperature: 0.1, maxTokens: 900 },
    );
    const raw = String(reply ?? '').match(/\{[\s\S]*\}/);
    const json = raw ? JSON.parse(raw[0]) as Record<string, unknown> : null;
    const list = Array.isArray(json?.assignments) ? json.assignments as any[] : [];
    const local = fallbackLocal();
    return steps.map((s, i) => {
      const hit = list.find((x) => Number(x?.index) === i + 1);
      const rawId = String(hit?.agentId ?? '').trim();
      const text = stepText(s);
      if (hit) {
        // AI 明确判断没有合适智能体：尊重它的判断，不硬凑
        if (!rawId) return { agentId: null, agentName: '未指派' };
        let agent = agentMap.get(rawId) ?? agents.find((a) => a.name === rawId);
        if (!agent) {
          const top = allowedRanked(s)[0];
          return top && top.score >= 8
            ? { agentId: top.agent.id, agentName: top.agent.name }
            : { agentId: null, agentName: '未指派' };
        }
        // AI 选了明确声明“不碰/不负责/只负责登记提示”的智能体：拒绝这次选择
        if (agentForbiddenReason(agent, text) || agentIsNonExecutorForStep(agent, text)) {
          const top = allowedRanked(s)[0];
          return top && top.score >= 8
            ? { agentId: top.agent.id, agentName: top.agent.name }
            : { agentId: null, agentName: '未指派' };
        }
        return { agentId: agent.id, agentName: agent.name };
      }
      // AI 没有返回这一步的指派结果：用本地高置信度候选兜底
      const localPick = local[i]!;
      return localPick.agentId ? localPick : { agentId: null, agentName: '未指派' };
    });
  } catch (e) {
    console.warn('[task-chain] 智能体指派失败，使用本地匹配：', String((e as Error)?.message ?? e));
    return fallbackLocal();
  }
}

/** 根据本地真实任务生成 AI 上下文：数量、优先级、状态、难度估算和近期重点任务 */
function buildTaskContextForAI(): string {
  const all = listTasks();
  const active = all
    .filter((t) => t.status !== 'done' && t.status !== 'canceled' && !t.archivedAt)
    .sort((a, b) => {
      const rank = (p: string) => (p === 'high' ? 0 : p === 'mid' ? 1 : 2);
      return rank(a.priority) - rank(b.priority) || (b.createdAt - a.createdAt);
    });
  const high = active.filter((t) => t.priority === 'high').length;
  const doing = active.filter((t) => t.status === 'doing').length;
  const awaiting = active.filter((t) => t.status === 'awaiting').length;
  const overdue = active.filter((t) => t.dueDate != null && t.dueDate < Date.now()).length;
  const projects = new Set(active.map((t) => String(t.projectTitle || t.projectId || '个人任务').trim() || '个人任务'));
  const recentDone = all.filter((t) => t.status === 'done' && t.completedAt != null && Date.now() - t.completedAt < 7 * 86_400_000).length;
  const lines = active.slice(0, 6).map((t) => {
    const difficulty = t.priority === 'high' || (t.checklist?.length ?? 0) >= 4 || t.description.length > 180
      ? '难度较高'
      : t.priority === 'mid' ? '难度中等' : '较轻松';
    const status = t.status === 'doing' ? '进行中' : t.status === 'awaiting' ? '待确认' : '待处理';
    const desc = t.description.replace(/\s+/g, ' ').trim().slice(0, 80);
    return `- 「${t.title}」｜项目：${t.projectTitle || '个人任务'}｜${status}｜${t.priority === 'high' ? '高优' : t.priority === 'mid' ? '中优' : '低优'}｜${difficulty}${desc ? `｜${desc}` : ''}`;
  }).join('\n');
  if (!active.length && !recentDone) return '当前没有未完成任务，近 7 天也没有已完成任务。';
  return [
    `未完成任务 ${active.length} 件（高优 ${high} 件，进行中 ${doing} 件，待确认 ${awaiting} 件，逾期 ${overdue} 件），涉及 ${projects.size} 个项目；近 7 天已完成 ${recentDone} 件。`,
    lines ? `近期重点任务：\n${lines}` : '暂无未完成任务。',
  ].join('\n');
}

/** 没有可用模型或模型调用失败时，简单识别日常关怀/闲聊并给出兜底回复 */
function casualCompanionFallback(prompt: string): string | null {
  const p = prompt.trim();
  const name = /^[\u4e00-\u9fa5A-Za-z0-9_]{1,12}$/.test(p) && /早|好|晚安|谢谢/.test(p) ? p : '';
  if (/天气|下雨|晴天|降温|温度|穿什么/.test(p)) {
    return '我这边看不到实时的天气数据，不过你可以先看看窗外或手机天气，按温度添减衣服，早晚记得带件外套。天气其实很影响心情，晴天适合出去走走，下雨天窝着听歌、喝杯热的也不错。你那边今天是什么天气？有没有想趁着这个天气做点什么？';
  }
  if (/心情|难过|不开心|开心|高兴|郁闷|烦|焦虑|压力|累|疲惫|撑不住/.test(p)) {
    return '听起来今天确实有点不好受，辛苦了。先别急着把所有事都扛住，可以试着深呼吸几次，喝口温水，让肩膀放松下来。如果愿意的话，跟我说说是哪件事最让你烦；不想说也没关系，我们可以聊点轻松的，比如今天有没有一件很小但还不错的事。你更想吐槽一下，还是聊点别的缓一缓？';
  }
  if (/困|睡|晚安|熬夜|失眠/.test(p)) {
    return '夜深了要好好休息呀，身体最重要。把今天没做完的事先放一放，明天再继续也来得及。如果一时睡不着，可以想想今天一件值得感谢的小事，或者听点舒缓的声音。今晚打算几点睡？';
  }
  if (/^(你好|嗨|hi|hello|在吗|早上好|上午好|下午好|晚上好)[！!。.]?$/i.test(p)) {
    return `${name || '你好'}，我在呢。今天过得怎么样，心情还好吗？如果有点累，我们可以随便聊聊，不聊工作也行——最近有没有什么让你觉得轻松的小事？`;
  }
  if (/谢谢|感谢|辛苦了/.test(p)) {
    return '不客气，能帮上忙我很开心。你平时也别太绷着，忙完记得给自己留一点喘气的空间。今天接下来打算做点什么？';
  }
  if (/聊聊|陪我|安慰|聊会|说说话/.test(p)) {
    return '我在这儿呢，今天过得怎么样？开心的、烦的、或者没什么特别的事，都可以慢慢说给我听。如果一时不知道从哪儿说起，我们可以先聊点轻松的：最近有没有在听什么歌、看什么剧，或者吃到什么好吃的？';
  }
  return null;
}

const GENERIC_CASUAL_REPLY = '我在呢，很高兴陪你聊聊。今天过得怎么样？如果只是想放松一下，我们可以聊聊最近让你觉得轻松的小事；如果你正好有想推进的事情，也可以直接告诉我目标，我来帮你。';

/** 从模型回复中解析 JSON 对象：兼容 Markdown 代码块、字符串内未转义的换行/制表符和尾随逗号 */
function parseAiJsonObject(text: string): Record<string, unknown> | null {
  const raw = String(text ?? '').replace(/^\uFEFF/, '').trim();
  if (!raw) return null;
  const candidates: string[] = [];
  const add = (s: string) => {
    const t = String(s ?? '').trim();
    if (t && !candidates.includes(t)) candidates.push(t);
  };
  add(raw);
  for (const m of raw.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) add(m[1] ?? '');
  const start = raw.indexOf('{');
  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    let balancedEnd = -1;
    for (let i = start; i < raw.length; i++) {
      const ch = raw[i]!;
      if (inString) {
        if (escaped) { escaped = false; continue; }
        if (ch === '\\') { escaped = true; continue; }
        if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') { inString = true; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { balancedEnd = i; break; }
      }
    }
    if (balancedEnd > start) add(raw.slice(start, balancedEnd + 1));
    const last = raw.lastIndexOf('}');
    if (last > start && last !== balancedEnd) add(raw.slice(start, last + 1));
  }

  const repairStrings = (s: string, stripTrailingCommas: boolean): string => {
    let out = '';
    let inString = false;
    let escaped = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if (inString) {
        if (escaped) { out += ch; escaped = false; continue; }
        if (ch === '\\') { out += ch; escaped = true; continue; }
        if (ch === '"') { inString = false; out += ch; continue; }
        if (ch === '\n') { out += '\\n'; continue; }
        if (ch === '\r') { out += '\\r'; continue; }
        if (ch === '\t') { out += '\\t'; continue; }
        if (ch.charCodeAt(0) < 0x20) { out += ' '; continue; }
        out += ch;
        continue;
      }
      if (ch === '"') { inString = true; out += ch; continue; }
      if (stripTrailingCommas && ch === ',') {
        let j = i + 1;
        while (j < s.length && /\s/.test(s[j]!)) j++;
        if (s[j] === '}' || s[j] === ']') continue;
      }
      out += ch;
    }
    return out;
  };

  const tryParse = (s: string): Record<string, unknown> | null => {
    for (const candidate of [s, repairStrings(s, false), repairStrings(s, true)]) {
      try {
        const obj = JSON.parse(candidate);
        if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj as Record<string, unknown>;
      } catch { /* try next */ }
    }
    return null;
  };

  for (const c of candidates) {
    const obj = tryParse(c);
    if (obj) return obj;
  }

  // 模型把 reply 写成跨行文本且引号未转义时，至少保住 kind=chat 的意图
  if (/"kind"\s*:\s*"chat"/i.test(raw)) {
    const m = raw.match(/"reply"\s*:\s*"([\s\S]*?)"\s*(?:,\s*"suggestions"\s*:|}\s*$)/i);
    if (m?.[1]) {
      const reply = m[1].replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t').replace(/\\"/g, '"').replace(/\\\\/g, '\\').trim();
      if (reply) return { kind: 'chat', reply, suggestions: [] };
    }
  }
  return null;
}

const CASUAL_TASK_VERB_RE = /(排查|检查|分析|实现|编写|写一|写个|写份|修改|修复|部署|安装|配置|连接|登录|上传|下载|生成|创建|新建|整理|总结|翻译|转换|测试|压测|巡检|监控|优化|评审|重构|迁移|备份|恢复|清理|查询|查一下|帮我查|帮我看|处理|解决|安排|搜索|发消息|通知|提醒|定时|转交|开发|设计|搭建|启动|重启|停止|运行|执行|核对|确认一下|对比|统计|导出|导入|做一个|做个|做一|完成|推进)/;

/** 明显的闲聊/情绪表达/生活话题，不能被当成工作任务拆链 */
function isClearlyCasualPrompt(prompt: string): boolean {
  const p = String(prompt ?? '').trim();
  if (!p || p.length > 120) return false;
  if (CASUAL_TASK_VERB_RE.test(p)) return false;
  if (/(服务器|数据库|接口|代码|仓库|分支|文档|报告|脚本|页面|前端|后端|日志|密码|端口|部署|测试|工单|项目|需求|方案|表格|excel|word|ppt|pdf)/i.test(p) && !/(笑话|故事|段子)/.test(p)) return false;
  return /^(你好|您好|嗨|hi|hello|在吗|早安|早上好|上午好|中午好|下午好|晚上好|晚安|谢谢|感谢|辛苦了)[！!。.\s]*$/i.test(p)
    || /天气|下雨|晴天|降温|温度|好冷|好热|穿什么/.test(p)
    || /心情|难过|不开心|开心|高兴|郁闷|烦|焦虑|压力|好累|太累|疲惫|撑不住|无聊|孤独|伤心|想哭/.test(p)
    || /困|失眠|熬夜/.test(p)
    || /聊聊|陪我|安慰|聊会|说说话|讲个笑话|讲笑话|笑话|故事|段子|逗我|夸夸我|唱歌/.test(p)
    || /周末|放假|午饭|晚饭|吃什么|出去玩|电影|音乐|游戏/.test(p);
}

/** 上一轮正在闲聊时，用户说“再来一个 / 继续 / 还有吗”等短追问仍属于闲聊 */
function isChatFollowUp(prompt: string, history: Array<{ role: string; content: string }>): boolean {
  if (!history.length) return false;
  if (!history.some((m) => m.role === 'assistant' && m.content.trim())) return false;
  const p = String(prompt ?? '').trim().replace(/[！!。.?？~\s]+$/g, '');
  if (!p || p.length > 12) return false;
  if (CASUAL_TASK_VERB_RE.test(p)) return false;
  return /^(再来|再来一个|再来一次|再来个|再讲|再讲一个|再讲个|继续|接着|接着来|还有吗|还有呢|还有没有|换一个|换一个吧|换一个别的|下一个|然后呢|多说点|再说一个|再给我讲|再给我说|讲一个|来一个|快讲|快点|真的吗|为什么|是吗|好呀|好啊|好的|可以|不错|太逗了|太好笑了|好笑|哈哈|哈哈哈|嗯|嗯嗯|对|对的)$/i.test(p);
}

/** AI 不可用时，根据是否像工作请求决定走任务兜底还是闲聊兜底 */
function looksLikeTaskRequest(prompt: string): boolean {
  const p = String(prompt ?? '').trim();
  if (!p) return false;
  if (isClearlyCasualPrompt(p)) return false;
  if (CASUAL_TASK_VERB_RE.test(p)) return true;
  return /(帮我|请帮|麻烦|替我|给我)/.test(p) && p.length >= 4;
}

const COMPANION_CHAT_PROMPT = `你是 S-BOT 的陪伴伙伴，正在和用户自然闲聊。请结合上文延续话题，回复要温暖、自然、有来有回，约 150-300 字；不要拆任务，不要提任务链，也不要把闲聊当成工作任务。
只输出一个 JSON 对象，不要输出 Markdown 代码块或其他文字：
{"reply":"自然的中文回复","suggestions":["可点击气泡1","可点击气泡2"]}
reply 必须是合法 JSON 字符串：需要换行时写成 \\n，英文双引号要转义。`;

/** 明确是闲聊但主规划没有拿到聊天回复时，单独让 AI 生成一条陪伴回复 */
async function companionChatReply(
  prompt: string,
  history: Array<{ role: 'user' | 'assistant'; content: string }>,
  creatorName: string,
): Promise<{ reply: string; suggestions: string[] } | null> {
  try {
    const turns: ChatTurn[] = [
      ...history.slice(-16).map((m) => ({ role: m.role, content: m.content.slice(0, 4000) })),
      { role: 'user' as const, content: prompt },
    ];
    const raw = String(await coachReply(`${COMPANION_CHAT_PROMPT}\n用户称呼：${creatorName}`, turns, { temperature: 0.75, maxTokens: 1200 }) ?? '');
    const parsed = parseAiJsonObject(raw);
    let reply = String(parsed?.reply ?? '').trim();
    if (!reply) {
      const plain = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
      if (plain && !plain.startsWith('{')) reply = plain;
    }
    if (!reply) return null;
    const suggestions = Array.isArray(parsed?.suggestions)
      ? (parsed!.suggestions as unknown[])
          .map((x) => String(x ?? '').trim())
          .filter(Boolean)
          .slice(0, 3)
          .map((s) => s.slice(0, 24))
      : [];
    return { reply: reply.slice(0, 1500), suggestions };
  } catch {
    return null;
  }
}

/* ---------- 首页 AI 问候 ---------- */

type HomeGreetingStats = {
  activeCount: number;
  highCount: number;
  projectCount: number;
  alertsCount: number;
  topTaskTitle: string;
  topProjectTitle: string;
};

type HomeFestival = {
  name: string;
  daysUntil: number;
  dateText: string;
  restDays?: number;
  statutory: boolean;
};

type HomeGreetingMoment = {
  key: string;
  dateText: string;
  weekday: string;
  timeText: string;
  hour: number;
  period: 'early' | 'morning' | 'noon' | 'afternoon' | 'evening' | 'late';
  periodLabel: string;
  festivals: HomeFestival[];
  weekendInDays: number;
};

type HomeGreetingResult = {
  greet: string;
  sub: string;
  source: 'ai' | 'fallback';
  moment: {
    dateText: string;
    weekday: string;
    period: string;
    periodLabel: string;
    festivals: HomeFestival[];
  };
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function localDayKey(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function shortDate(d: Date): string {
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

function lunarMonthDay(d: Date): { month: number; day: number; leap: boolean } | null {
  try {
    const fmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'numeric', day: 'numeric' });
    const parts = fmt.formatToParts(d);
    const monthRaw = parts.find((p) => p.type === 'month')?.value ?? '';
    const dayRaw = parts.find((p) => p.type === 'day')?.value ?? '';
    const month = Number(monthRaw.replace(/[^\d]/g, ''));
    const day = Number(dayRaw.replace(/[^\d]/g, ''));
    if (!Number.isFinite(month) || !Number.isFinite(day) || !month || !day) return null;
    return { month, day, leap: /闰/.test(monthRaw) };
  } catch {
    return null;
  }
}

const SOLAR_FESTIVALS: Array<{ month: number; day: number; name: string; statutory?: boolean }> = [
  { month: 1, day: 1, name: '元旦', statutory: true },
  { month: 2, day: 14, name: '情人节' },
  { month: 3, day: 8, name: '妇女节' },
  { month: 3, day: 12, name: '植树节' },
  { month: 5, day: 1, name: '劳动节', statutory: true },
  { month: 5, day: 4, name: '青年节' },
  { month: 6, day: 1, name: '儿童节' },
  { month: 7, day: 1, name: '建党节' },
  { month: 8, day: 1, name: '建军节' },
  { month: 9, day: 10, name: '教师节' },
  { month: 10, day: 1, name: '国庆节', statutory: true },
  { month: 12, day: 24, name: '平安夜' },
  { month: 12, day: 25, name: '圣诞节' },
];

const LUNAR_FESTIVALS: Record<string, { name: string; statutory?: boolean }> = {
  '1-1': { name: '春节', statutory: true },
  '1-15': { name: '元宵节' },
  '2-2': { name: '龙抬头' },
  '5-5': { name: '端午节', statutory: true },
  '7-7': { name: '七夕节' },
  '8-15': { name: '中秋节', statutory: true },
  '9-9': { name: '重阳节' },
  '12-8': { name: '腊八节' },
};

function festivalsOnDate(d: Date): Array<{ name: string; statutory: boolean }> {
  const out: Array<{ name: string; statutory: boolean }> = [];
  const month = d.getMonth() + 1;
  const day = d.getDate();
  for (const f of SOLAR_FESTIVALS) {
    if (f.month === month && f.day === day) out.push({ name: f.name, statutory: !!f.statutory });
  }
  const lunar = lunarMonthDay(d);
  if (lunar && !lunar.leap) {
    const f = LUNAR_FESTIVALS[`${lunar.month}-${lunar.day}`];
    if (f) out.push({ name: f.name, statutory: !!f.statutory });
  }
  const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
  const lunarTomorrow = lunarMonthDay(tomorrow);
  if (lunarTomorrow && !lunarTomorrow.leap && lunarTomorrow.month === 1 && lunarTomorrow.day === 1) {
    out.push({ name: '除夕', statutory: true });
  }
  return out;
}

function statutoryRestDays(name: string, date: Date): number | undefined {
  const wd = date.getDay();
  // 与周末相连时按 3 天小长假估算；具体以官方放假通知为准
  const weekendBridge = wd === 5 || wd === 1 || wd === 0 || wd === 6 ? 3 : 1;
  switch (name) {
    case '元旦': return weekendBridge;
    case '春节':
    case '除夕': return 8;
    case '清明节': return wd === 1 || wd === 5 ? 3 : 1;
    case '劳动节': return 5;
    case '端午节':
    case '中秋节': return weekendBridge;
    case '国庆节': return 7;
    default: return undefined;
  }
}

function buildHomeGreetingMoment(now: Date): HomeGreetingMoment {
  const hour = now.getHours();
  let period: HomeGreetingMoment['period'];
  let periodLabel: string;
  if (hour >= 5 && hour < 9) { period = 'early'; periodLabel = '早上'; }
  else if (hour >= 9 && hour < 12) { period = 'morning'; periodLabel = '上午'; }
  else if (hour >= 12 && hour < 14) { period = 'noon'; periodLabel = '中午'; }
  else if (hour >= 14 && hour < 18) { period = 'afternoon'; periodLabel = '下午'; }
  else if (hour >= 18 && hour < 23) { period = 'evening'; periodLabel = '晚上'; }
  else { period = 'late'; periodLabel = '深夜'; }

  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const festivals: HomeFestival[] = [];
  for (let i = 0; i <= 30 && festivals.length < 4; i++) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    for (const f of festivalsOnDate(d)) {
      festivals.push({
        name: f.name,
        daysUntil: i,
        dateText: shortDate(d),
        restDays: f.statutory ? statutoryRestDays(f.name, d) : undefined,
        statutory: f.statutory,
      });
      if (festivals.length >= 4) break;
    }
  }

  const weekday = now.toLocaleDateString('zh-CN', { weekday: 'long' });
  const timeText = now.toLocaleString('zh-CN', {
    hour12: false,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
  const weekdayIdx = now.getDay();
  const weekendInDays = weekdayIdx === 6 || weekdayIdx === 0 ? 0 : 6 - weekdayIdx;
  return {
    key: `${localDayKey(now)}|${period}`,
    dateText: `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${weekday}`,
    weekday,
    timeText,
    hour,
    period,
    periodLabel,
    festivals,
    weekendInDays,
  };
}

function homeFestivalSentence(f: HomeFestival): string {
  const rest = f.restDays && f.restDays >= 2 ? `，预计可以连休 ${f.restDays} 天` : '';
  if (f.daysUntil <= 0) return `今天就是${f.name}${rest}。`;
  if (f.daysUntil === 1) return `明天就是${f.name}${rest}。`;
  return `再过 ${f.daysUntil} 天就是${f.name}${rest}。`;
}

function homeStatsSentence(stats: HomeGreetingStats): string {
  if (stats.activeCount <= 0 && stats.projectCount <= 0 && stats.alertsCount <= 0) return '';
  const parts: string[] = [];
  if (stats.activeCount > 0) parts.push(`还有 ${stats.activeCount} 件待办${stats.highCount > 0 ? `（${stats.highCount} 件高优）` : ''}`);
  if (stats.alertsCount > 0) parts.push(`${stats.alertsCount} 条异常要留意`);
  if (stats.projectCount > 0) parts.push(`${stats.projectCount} 个项目在推进`);
  return `${parts.join('，')}。`;
}

/** 清理问候正文，保留自然表达，不再强制加能量图标或颜文字 */
function decorateHomeGreetingSub(raw: string, _period: HomeGreetingMoment['period']): string {
  return cleanHomeGreetingText(raw).slice(0, 260);
}

function buildHomeGreetingFallback(_name: string, stats: HomeGreetingStats, moment: HomeGreetingMoment): HomeGreetingResult {
  const greetMap: Record<HomeGreetingMoment['period'], string> = {
    early: '早上好',
    morning: '上午好',
    noon: '中午好',
    afternoon: '下午好',
    evening: '晚上好',
    late: '夜深了',
  };
  let greet = greetMap[moment.period];
  const working = stats.activeCount > 0 || stats.alertsCount > 0;
  const today = moment.festivals.find((f) => f.daysUntil === 0);
  const upcoming = moment.festivals.find((f) => f.daysUntil > 0 && f.daysUntil <= 15);
  let sub = '';

  if (today) {
    const rest = today.restDays && today.restDays >= 2 ? `，预计连休 ${today.restDays} 天` : '';
    if (working) {
      greet = '辛苦了';
      const work = stats.activeCount > 0
        ? `手头还有 ${stats.activeCount} 件待办${stats.highCount > 0 ? `（${stats.highCount} 件高优）` : ''}${stats.alertsCount > 0 ? `、${stats.alertsCount} 条异常要盯着` : ''}，挑最要紧的先处理`
        : `还有 ${stats.alertsCount} 条异常要盯着`;
      sub = `今天${today.name}${rest}，假期还在加班。${work}，忙完记得歇一会儿，别把自己累着。`;
    } else {
      greet = `${today.name}快乐`;
      sub = `今天${today.name}${rest}，难得放假，先把工作放一放，好好睡个懒觉、陪陪家人，或者做点让自己开心的事。`;
    }
  } else if (upcoming) {
    const rest = upcoming.restDays && upcoming.restDays >= 2 ? `，预计连休 ${upcoming.restDays} 天` : '';
    const when = upcoming.daysUntil === 1 ? `明天就是${upcoming.name}` : `再过 ${upcoming.daysUntil} 天就是${upcoming.name}`;
    if (working) {
      const lead = moment.period === 'late' ? '夜深了，先别熬太晚，' : '手上的事一件件来，别太赶，';
      sub = `${lead}${when}${rest}，把要紧的先收个尾，记得留点力气好好过节。${homeStatsSentence(stats)}`;
    } else {
      sub = `${moment.period === 'late' ? '夜深了，' : ''}${when}${rest}，可以提前想想假期怎么过，好好放松一下。`;
    }
  } else {
    if (moment.period === 'early') {
      sub = '新的一天开始了，先喝口水、吃点早饭，不用一下子绷太紧，挑最重要的一件事慢慢推进就好。';
    } else if (moment.period === 'morning') {
      sub = '上午适合把注意力放在一件事上，做累了就起来走两步、喝口水，其他的我们一件件来。';
    } else if (moment.period === 'noon') {
      sub = '忙了一上午，先放下手头的事，去吃口热乎的，吃完眯一会儿；节奏稳住比硬撑更重要。';
    } else if (moment.period === 'afternoon') {
      sub = '下午容易犯困，先喝口水缓一缓，把最要紧的事往前推一点就够了，不用逼自己太紧。';
    } else if (moment.period === 'evening') {
      sub = '今天辛苦了，先好好吃顿晚饭、放松一下，剩下的事明天再继续也来得及。';
    } else {
      sub = '夜深了，先把今天的事放一放，好好睡一觉，剩下的明天我陪你继续。';
    }
    const statsText = homeStatsSentence(stats);
    if (statsText) {
      sub += moment.period === 'late' && stats.activeCount > 0
        ? `还有 ${stats.activeCount} 件待办不着急，明天再处理。`
        : statsText;
    }
  }

  sub = decorateHomeGreetingSub(sub, moment.period);
  return {
    greet,
    sub,
    source: 'fallback',
    moment: {
      dateText: moment.dateText,
      weekday: moment.weekday,
      period: moment.period,
      periodLabel: moment.periodLabel,
      festivals: moment.festivals,
    },
  };
}

function cleanHomeGreetingText(raw: string): string {
  return String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^[\s"'“”‘’`]+|[\s"'“”‘’`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanHomeGreetingPrefix(raw: string, name: string): string {
  let s = cleanHomeGreetingText(raw).replace(/[，,。.!！~～]+$/g, '').trim();
  if (name && name !== '同事' && s.includes(name)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`[，,、\\s]*${escaped}.*$`), '').trim();
  }
  return s.slice(0, 14).trim();
}

function cleanHomeGreetingSub(raw: string): string {
  let s = cleanHomeGreetingText(raw);
  if ((s.startsWith('“') && s.endsWith('”')) || (s.startsWith('"') && s.endsWith('"'))) {
    s = s.slice(1, -1).trim();
  }
  return s.slice(0, 220);
}

const HOME_GREETING_PROMPT = `你是 S-BOT 首页的问候与陪伴助手。不要写喊口号式的鸡汤，而是像一个了解用户近况的同事/朋友，结合时间、节日、周末和任务状态，说一句自然、有人情味、能让用户觉得被理解的话。

只输出一个 JSON 对象，不要 Markdown 代码块或任何多余文字：
{"greet":"问候前缀","sub":"正文"}

页面会自动拼成「{greet}，{name}」，然后展示 sub，所以 greet 不要包含名字。

规则：
1. greet：2~8 个汉字，只写问候/称呼前缀，不要包含用户名。
   - 普通工作日按时段自然问候：“早上好”“上午好”“中午好”“下午好”“晚上好”“夜深了”。
   - 如果今天就是节日（festivals 中 daysUntil === 0），且用户还有待办/异常在忙（stats.activeCount > 0 或 alertsCount > 0）：优先用“辛苦了”“过节还在忙”等更有人情味的开头。例如今天是元旦且还有任务时，greet 用“辛苦了”，页面会显示“辛苦了，XXX”。
   - 如果今天是无任务的节日：用“元旦快乐”“新年好”“节日快乐”等。
2. sub：1~2 句，35~95 个汉字，语气自然、具体、像真人关心，不要排比句、感叹号堆砌、油腻说教，也不要硬塞“正能量”口号。
   - 节日当天且用户还在忙：先接住“假期还在加班/还在忙”这件事，表达理解和心疼，例如“今天元旦，假期还在加班，手头的事挑要紧的先处理，忙完记得好好休息，别把自己累着。”可以轻提待办数量，但不要催进度。greet 已经说了“辛苦了”时，sub 不要重复“辛苦了”。
   - 节日当天且用户没有任务：祝节日快乐，提醒好好休息、陪家人、睡个懒觉，不要提工作压力。
   - 节日临近（0 < daysUntil <= 15）：自然提一句“再过 N 天就是 XX”，restDays >= 2 时可提“预计连休 X 天”；不要编造任何未提供的节日、日期或放假安排。
   - 普通时段：早上关心吃饭/别太紧绷；上午鼓励专注一件一件事做；中午提醒吃饭午休；下午提醒喝水缓一缓；晚上肯定今天、提醒吃饭休息；深夜温柔劝睡，不要催任务。
   - 有任务（stats.activeCount > 0）时轻轻带一句，不要机械罗列所有数字；没任务时不要硬谈工作。不要虚构任务内容、天气、日程、新闻或用户经历。
   - 不要把 emoji 或颜文字当模板：可以不用，最多保留 1 个贴合语义的 emoji，不要固定加开头图标或结尾颜文字。
3. 称呼：facts 中的 name 为空或为“同事”时，用“你”或不带称呼；不要生硬地反复叫名字。
4. 如果提供了 previousSub，请换一个全新的角度和说法，不要与 previousSub 相同或雷同。
5. 用中文，语气自然、真诚、有分寸。`;

const homeGreetingCache = new Map<string, { at: number; data: HomeGreetingResult }>();

app.post('/api/home-greeting', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim().slice(0, 20) || '同事';
  const rawNow = Number(b?.now);
  const clientNow = Number.isFinite(rawNow) ? new Date(rawNow) : new Date();
  const safeNow = Number.isFinite(clientNow.getTime()) && clientNow.getFullYear() >= 2020 && clientNow.getFullYear() <= 2100
    ? clientNow
    : new Date();
  const rawStats = (b?.stats ?? {}) as Record<string, unknown>;
  const clampCount = (v: unknown) => Math.max(0, Math.min(999, Math.round(Number(v) || 0)));
  const stats: HomeGreetingStats = {
    activeCount: clampCount(rawStats.activeCount),
    highCount: clampCount(rawStats.highCount),
    projectCount: clampCount(rawStats.projectCount),
    alertsCount: clampCount(rawStats.alertsCount),
    topTaskTitle: String(rawStats.topTaskTitle ?? '').trim().slice(0, 60),
    topProjectTitle: String(rawStats.topProjectTitle ?? '').trim().slice(0, 60),
  };

  const fresh = b?.fresh === true;
  const previous = String(b?.previous ?? '').replace(/\s+/g, ' ').trim().slice(0, 220);
  const moment = buildHomeGreetingMoment(safeNow);
  const fallback = buildHomeGreetingFallback(name, stats, moment);
  const model = getDefaultModel();
  const modelKey = model ? `${model.id}:${model.model}:${model.baseUrl}` : 'none';
  const cacheKey = `${moment.key}|${name}|${stats.activeCount}|${stats.highCount}|${stats.projectCount}|${stats.alertsCount}|${stats.topTaskTitle}|${modelKey}`;
  if (!fresh) {
    const cached = homeGreetingCache.get(cacheKey);
    if (cached && Date.now() - cached.at < (cached.data.source === 'ai' ? 30 * 60 * 1000 : 60 * 1000)) {
      return c.json({ data: cached.data });
    }
  }

  let result: HomeGreetingResult = fallback;
  if (model) {
    try {
      const facts = {
        name,
        dateText: moment.dateText,
        weekday: moment.weekday,
        timeText: moment.timeText,
        hour: moment.hour,
        period: moment.period,
        periodLabel: moment.periodLabel,
        weekendInDays: moment.weekendInDays,
        festivals: moment.festivals.slice(0, 4),
        stats,
        ...(previous ? { previousSub: previous } : {}),
      };
      const reply = await coachReply(
        HOME_GREETING_PROMPT,
        [{ role: 'user', content: `<facts>${JSON.stringify(facts)}</facts>` }],
        { temperature: 0.85, maxTokens: 320, model },
      );
      const match = String(reply ?? '').match(/\{[\s\S]*\}/);
      if (match) {
        const json = JSON.parse(match[0]) as Record<string, unknown>;
        const greet = cleanHomeGreetingPrefix(String(json.greet ?? json.greeting ?? ''), name);
        const subRaw = cleanHomeGreetingSub(String(json.sub ?? json.subtitle ?? ''));
        const sub = subRaw ? decorateHomeGreetingSub(subRaw, moment.period).slice(0, 260) : '';
        if (greet && sub) {
          result = {
            greet,
            sub,
            source: 'ai',
            moment: {
              dateText: moment.dateText,
              weekday: moment.weekday,
              period: moment.period,
              periodLabel: moment.periodLabel,
              festivals: moment.festivals,
            },
          };
        }
      }
    } catch (e) {
      console.warn('[home-greeting] AI 生成失败，使用兜底问候：', String((e as Error)?.message ?? e));
    }
  }

  if (!fresh) homeGreetingCache.set(cacheKey, { at: Date.now(), data: result });
  if (homeGreetingCache.size > 60) {
    for (const [k, v] of homeGreetingCache) {
      if (Date.now() - v.at > 30 * 60 * 1000) homeGreetingCache.delete(k);
    }
    if (homeGreetingCache.size > 80) {
      const first = homeGreetingCache.keys().next().value;
      if (first) homeGreetingCache.delete(first);
    }
  }
  return c.json({ data: result });
});

/* ---------- 首页工作台：交互式配置（主题 / RAGFlow / 服务器连接） ---------- */
interface HomeActionFieldView {
  key: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'textarea' | 'select';
  placeholder?: string;
  hint?: string;
  required?: boolean;
  value?: string;
  hasValue?: boolean;
  options?: Array<{ value: string; label: string; hint?: string }>;
}

interface HomeActionSession {
  id: string;
  actionId: HomeActionKind;
  createdAt: number;
  updatedAt: number;
  status: 'collecting' | 'error' | 'select_kb' | 'completed';
  values: Record<string, string>;
  datasets?: Array<{ id: string; name: string; description?: string; documentCount?: number; enabled?: boolean }>;
  selectedKbIds?: string[];
  result?: Record<string, unknown>;
  error?: string;
  serverId?: string;
}

const homeActionSessions = new Map<string, HomeActionSession>();

const HOME_THEME_OPTIONS = [
  { value: 'dark', label: '深色', hint: '深色界面，默认' },
  { value: 'light', label: '浅色', hint: '浅色界面，适合白天' },
  { value: 'system', label: '跟随系统', hint: '随系统深浅色自动切换' },
];

function pruneHomeActionSessions() {
  const now = Date.now();
  for (const [id, s] of homeActionSessions) {
    if (now - s.updatedAt > 2 * 60 * 60 * 1000) homeActionSessions.delete(id);
  }
}

function createHomeActionSession(actionId: HomeActionKind): HomeActionSession {
  pruneHomeActionSessions();
  const now = Date.now();
  const values: Record<string, string> = {};
  let selectedKbIds: string[] | undefined;
  if (actionId === 'theme.configure') {
    values.theme = '';
  } else if (actionId === 'ragflow.configure') {
    const s = getSettings();
    values.ragflowBaseUrl = s.ragflowBaseUrl || '';
    values.ragflowApiKey = s.ragflowApiKey || '';
    selectedKbIds = s.ragflowEnabledKbs ?? [];
  } else if (actionId === 'mattermost.configure') {
    const s = getSettings();
    values.mattermostUrl = s.mattermostUrl || '';
    values.mattermostToken = s.mattermostToken || '';
    values.mattermostClientId = s.mattermostClientId || '';
    values.mattermostClientSecret = s.mattermostClientSecret || '';
    values.mattermostBridgeEnabled = s.mattermostBridgeEnabled ? '1' : '0';
  } else if (actionId === 'mattermost.send') {
    values.recipient = '';
    values.message = '';
  } else if (actionId === 'model.configure') {
    values.name = '';
    values.baseUrl = '';
    values.model = '';
    values.apiKey = '';
    values.setDefault = '1';
  } else if (actionId === 'seafile.configure') {
    const s = getSettings();
    values.seafileUrl = s.seafileUrl || '';
    values.seafileUsername = s.seafileUsername || '';
    values.seafilePassword = s.seafilePassword || '';
    values.seafileSyncEnabled = s.seafileSyncEnabled ? '1' : '0';
    values.seafileSyncMinutes = String(s.seafileSyncMinutes || 30);
  } else if (actionId === 'gitlab.configure') {
    const s = getSettings();
    values.gitlabBaseUrl = s.gitlabBaseUrl || '';
    values.gitlabToken = s.gitlabToken || '';
  } else if (actionId === 'jmeter.configure') {
    const s = getSettings();
    values.jmeterEnabled = s.jmeterEnabled ? '1' : '0';
    values.jmeterPath = s.jmeterPath || '';
    values.jmeterJavaHome = s.jmeterJavaHome || '';
  } else if (actionId === 'browser.configure') {
    const s = getSettings();
    values.browserEnabled = s.browserEnabled ? '1' : '0';
    values.browserPath = s.browserPath || '';
    values.browserMcpDir = s.browserMcpDir || '';
    values.browserMcpCommand = s.browserMcpCommand || '';
  } else if (actionId === 'office.configure') {
    values.officeAction = getSettings().officeEnabled ? 'disable' : 'enable';
  } else {
    values.name = '';
    values.host = '';
    values.port = '22';
    values.username = 'root';
    values.password = '';
    values.keyContent = '';
    values.keyPassphrase = '';
  }
  const id = `act_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const session: HomeActionSession = {
    id,
    actionId,
    createdAt: now,
    updatedAt: now,
    status: 'collecting',
    values,
    ...(selectedKbIds ? { selectedKbIds } : {}),
  };
  homeActionSessions.set(id, session);
  return session;
}

function homeActionFields(session: HomeActionSession): HomeActionFieldView[] {
  const v = session.values;
  if (session.actionId === 'theme.configure') {
    return [{ key: 'theme', label: '主题', type: 'select', options: HOME_THEME_OPTIONS, value: v.theme ?? '' }];
  }
  if (session.actionId === 'ragflow.configure') {
    return [
      { key: 'ragflowBaseUrl', label: 'RAGFlow 地址', type: 'text', placeholder: 'http://10.200.25.16:8080', value: v.ragflowBaseUrl ?? '', required: true },
      { key: 'ragflowApiKey', label: 'API Key', type: 'password', placeholder: '在 RAGFlow 里生成的 API Key', hasValue: !!v.ragflowApiKey, hint: '留空则使用已保存的 Key', required: true },
    ];
  }
  if (session.actionId === 'mattermost.configure') {
    return [
      { key: 'mattermostUrl', label: 'Mattermost 地址', type: 'text', placeholder: 'http://10.201.1.70:8065', value: v.mattermostUrl ?? '', required: true },
      { key: 'mattermostToken', label: 'Bot / 系统 Token', type: 'password', placeholder: 'Mattermost Bot Token', hasValue: !!v.mattermostToken, hint: '留空则使用已保存的 Token' },
      { key: 'mattermostClientId', label: 'OAuth Client ID', type: 'text', placeholder: 'OAuth2 Client ID', value: v.mattermostClientId ?? '' },
      { key: 'mattermostClientSecret', label: 'OAuth Client Secret', type: 'password', placeholder: 'OAuth2 Client Secret', hasValue: !!v.mattermostClientSecret, hint: '留空则使用已保存的 Secret' },
      {
        key: 'mattermostBridgeEnabled', label: '私聊/频道同步桥接', type: 'select', value: v.mattermostBridgeEnabled ?? '0',
        options: [{ value: '1', label: '开启桥接' }, { value: '0', label: '关闭桥接' }],
      },
    ];
  }
  if (session.actionId === 'mattermost.send') {
    return [
      { key: 'recipient', label: '接收人（Mattermost 用户名）', type: 'text', placeholder: '例如 sdt-ai', value: v.recipient ?? '', required: true },
      { key: 'message', label: '消息内容', type: 'textarea', placeholder: '要发送给 TA 的内容', value: v.message ?? '', required: true },
    ];
  }
  if (session.actionId === 'model.configure') {
    return [
      { key: 'name', label: '名称', type: 'text', placeholder: '例如 DeepSeek Chat', value: v.name ?? '', required: true },
      { key: 'baseUrl', label: 'Base URL', type: 'text', placeholder: 'https://api.deepseek.com/v1', value: v.baseUrl ?? '', required: true },
      { key: 'model', label: '模型名', type: 'text', placeholder: 'deepseek-chat', value: v.model ?? '', required: true },
      { key: 'apiKey', label: 'API Key', type: 'password', placeholder: 'sk-...（本地模型可留空）', hasValue: !!v.apiKey },
      {
        key: 'setDefault', label: '设为默认模型', type: 'select', value: v.setDefault ?? '1',
        options: [{ value: '1', label: '是，设为默认' }, { value: '0', label: '否，仅添加' }],
      },
    ];
  }
  if (session.actionId === 'seafile.configure') {
    return [
      { key: 'seafileUrl', label: 'Seafile 地址', type: 'text', placeholder: 'http://10.201.2.46:8000', value: v.seafileUrl ?? '', required: true },
      { key: 'seafileUsername', label: '用户名 / 邮箱', type: 'text', placeholder: 'Seafile 登录账号', value: v.seafileUsername ?? '', required: true },
      { key: 'seafilePassword', label: '密码', type: 'password', placeholder: 'Seafile 登录密码', hasValue: !!v.seafilePassword, hint: '留空则使用已保存的密码', required: true },
      {
        key: 'seafileSyncEnabled', label: '定时同步', type: 'select', value: v.seafileSyncEnabled ?? '0',
        options: [{ value: '1', label: '开启定时同步' }, { value: '0', label: '仅保存配置，不同步' }],
      },
      { key: 'seafileSyncMinutes', label: '同步间隔（分钟）', type: 'number', placeholder: '30', value: v.seafileSyncMinutes ?? '30' },
    ];
  }
  if (session.actionId === 'gitlab.configure') {
    return [
      { key: 'gitlabBaseUrl', label: 'GitLab 地址', type: 'text', placeholder: 'http://gitlab.example.com', value: v.gitlabBaseUrl ?? '', required: true },
      { key: 'gitlabToken', label: 'Access Token', type: 'password', placeholder: 'GitLab Personal Access Token', hasValue: !!v.gitlabToken, hint: '留空则使用已保存的 Token', required: true },
    ];
  }
  if (session.actionId === 'jmeter.configure') {
    return [
      {
        key: 'jmeterEnabled', label: '启用 JMeter 压测', type: 'select', value: v.jmeterEnabled ?? '0',
        options: [{ value: '1', label: '启用' }, { value: '0', label: '停用' }],
      },
      { key: 'jmeterPath', label: 'JMeter 路径', type: 'text', placeholder: '...\\apache-jmeter\\bin\\jmeter.bat', value: v.jmeterPath ?? '' },
      { key: 'jmeterJavaHome', label: 'JAVA_HOME（可选）', type: 'text', placeholder: 'JDK 目录，可选', value: v.jmeterJavaHome ?? '' },
    ];
  }
  if (session.actionId === 'browser.configure') {
    return [
      {
        key: 'browserEnabled', label: '启用浏览器工具', type: 'select', value: v.browserEnabled ?? '0',
        options: [{ value: '1', label: '启用' }, { value: '0', label: '停用' }],
      },
      { key: 'browserPath', label: '浏览器路径（可选）', type: 'text', placeholder: 'Chrome / Edge 可执行文件', value: v.browserPath ?? '' },
      { key: 'browserMcpDir', label: '工具包目录（可选）', type: 'text', placeholder: '离线浏览器工具包目录', value: v.browserMcpDir ?? '' },
    ];
  }
  if (session.actionId === 'office.configure') {
    return [
      {
        key: 'officeAction', label: 'Office 文档工具', type: 'select', value: v.officeAction ?? 'enable',
        options: [{ value: 'enable', label: '加载并启用 Office 工具' }, { value: 'disable', label: '停用 Office 工具' }],
      },
    ];
  }
  return [
    { key: 'name', label: '名称', type: 'text', placeholder: '可选，默认用主机地址', value: v.name ?? '' },
    { key: 'host', label: '主机地址', type: 'text', placeholder: '10.201.2.38', value: v.host ?? '', required: true },
    { key: 'port', label: '端口', type: 'number', placeholder: '22', value: v.port ?? '22', required: true },
    { key: 'username', label: '用户名', type: 'text', placeholder: 'root', value: v.username ?? 'root', required: true },
    { key: 'password', label: '密码（可选）', type: 'password', placeholder: '服务器 SSH 密码', hasValue: !!v.password },
    { key: 'keyContent', label: '私钥内容（可选）', type: 'textarea', placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----', hasValue: !!v.keyContent },
    { key: 'keyPassphrase', label: '私钥口令（可选）', type: 'password', placeholder: '私钥有口令时填写', hasValue: !!v.keyPassphrase },
  ];
}

function homeActionPublicServer(s: NonNullable<ReturnType<typeof getServer>>) {
  return { id: s.id, name: s.name, host: s.host, port: s.port, username: s.username, keyName: s.keyName, note: s.note };
}

const HOME_ACTION_META: Record<HomeActionKind, { title: string; intro: string; submitLabel: string }> = {
  'theme.configure': { title: '配置主题', intro: '目前有 3 套主题，点一个选项或直接回复「深色 / 浅色 / 跟随系统」，我可以立即切换。', submitLabel: '应用主题' },
  'ragflow.configure': { title: '配置 RAGFlow', intro: '我来帮你配置 RAGFlow，确认下面的地址和 API Key 后保存并测试连接。', submitLabel: '保存并测试连接' },
  'server.connect': { title: '连接服务器', intro: '我来帮你连接服务器，填写下面的信息后我会自动测试连接，并生成、安装智能体免密密钥。', submitLabel: '测试连接并生成密钥' },
  'mattermost.configure': { title: '配置 Mattermost', intro: '我来帮你配置 Mattermost，确认地址、Token 和 OAuth 信息后保存并测试连接。', submitLabel: '保存并测试连接' },
  'mattermost.send': { title: '发 Mattermost 消息', intro: '我来帮你通过 Mattermost 发私信，确认接收人和消息内容后发送。', submitLabel: '发送 Mattermost 消息' },
  'model.configure': { title: '添加模型服务', intro: '我来帮你添加模型服务，填写名称、Base URL、模型名和 API Key。', submitLabel: '添加模型服务' },
  'seafile.configure': { title: '配置 Seafile 同步', intro: '我来帮你配置 Seafile 到 RAGFlow 的同步，填写地址、账号和同步间隔。', submitLabel: '保存并测试连接' },
  'gitlab.configure': { title: '配置 GitLab', intro: '我来帮你配置 GitLab，填写地址和 Access Token 后保存并测试连接。', submitLabel: '保存并测试连接' },
  'jmeter.configure': { title: '配置 JMeter 压测', intro: '我来帮你配置 JMeter 压测工具，填写 jmeter.bat 路径和可选的 JAVA_HOME。', submitLabel: '保存并检查' },
  'browser.configure': { title: '配置浏览器工具', intro: '我来帮你配置浏览器工具，选择是否启用并填写可选的浏览器路径。', submitLabel: '保存并应用' },
  'office.configure': { title: '配置 Office 工具', intro: '我来帮你配置 Office 文档工具，选择启用或停用。', submitLabel: '应用设置' },
};

function homeActionView(session: HomeActionSession): Record<string, unknown> {
  const meta = HOME_ACTION_META[session.actionId];
  let title = meta.title;
  let reply = meta.intro;
  if (session.actionId === 'theme.configure') {
    const label = HOME_THEME_OPTIONS.find((o) => o.value === session.values.theme)?.label;
    reply = session.status === 'completed'
      ? `已切换为${label || session.values.theme}主题。`
      : meta.intro;
  } else if (session.actionId === 'ragflow.configure') {
    if (session.status === 'select_kb') reply = 'RAGFlow 连接成功，请勾选要启用的知识库。';
    else if (session.status === 'completed') reply = `RAGFlow 已配置完成，已启用 ${session.selectedKbIds?.length ?? 0} 个知识库。`;
    else if (session.status === 'error') reply = `RAGFlow 配置失败：${session.error || '未知错误'}`;
  } else if (session.actionId === 'server.connect') {
    if (session.status === 'completed') reply = '服务器已连接，智能体免密密钥已自动生成并验证，可以直接让智能体连接使用。';
    else if (session.status === 'error') reply = `服务器连接失败：${session.error || '未知错误'}`;
  } else if (session.status === 'completed') {
    reply = String(session.result?.summary || `${meta.title}已完成。`);
  } else if (session.status === 'error') {
    reply = `${meta.title}失败：${session.error || '未知错误'}`;
  }
  const v = session.values;
  const publicValues = session.actionId === 'ragflow.configure'
    ? { ragflowBaseUrl: v.ragflowBaseUrl ?? '' }
    : session.actionId === 'server.connect'
      ? { name: v.name ?? '', host: v.host ?? '', port: v.port ?? '22', username: v.username ?? 'root' }
      : session.actionId === 'mattermost.configure'
        ? { mattermostUrl: v.mattermostUrl ?? '', mattermostClientId: v.mattermostClientId ?? '', mattermostBridgeEnabled: v.mattermostBridgeEnabled ?? '0' }
        : session.actionId === 'mattermost.send'
          ? { recipient: v.recipient ?? '', message: v.message ?? '' }
        : session.actionId === 'model.configure'
          ? { name: v.name ?? '', baseUrl: v.baseUrl ?? '', model: v.model ?? '', setDefault: v.setDefault ?? '1' }
          : session.actionId === 'seafile.configure'
            ? { seafileUrl: v.seafileUrl ?? '', seafileUsername: v.seafileUsername ?? '', seafileSyncEnabled: v.seafileSyncEnabled ?? '0', seafileSyncMinutes: v.seafileSyncMinutes ?? '30' }
            : session.actionId === 'gitlab.configure'
              ? { gitlabBaseUrl: v.gitlabBaseUrl ?? '' }
              : session.actionId === 'jmeter.configure'
                ? { jmeterEnabled: v.jmeterEnabled ?? '0', jmeterPath: v.jmeterPath ?? '', jmeterJavaHome: v.jmeterJavaHome ?? '' }
                : session.actionId === 'browser.configure'
                  ? { browserEnabled: v.browserEnabled ?? '0', browserPath: v.browserPath ?? '', browserMcpDir: v.browserMcpDir ?? '' }
                  : session.actionId === 'office.configure'
                    ? { officeAction: v.officeAction ?? 'enable' }
                    : { theme: v.theme ?? '' };
  return {
    kind: 'workbench',
    id: session.id,
    actionId: session.actionId,
    title,
    reply,
    submitLabel: meta.submitLabel,
    status: session.status,
    fields: homeActionFields(session),
    values: publicValues,
    error: session.error || '',
    result: session.result || null,
    ...(session.datasets ? { datasets: session.datasets } : {}),
    ...(session.selectedKbIds ? { selectedKbIds: session.selectedKbIds } : {}),
  };
}

function extractActionUrl(text: string): string {
  const m = text.match(/https?:\/\/[^\s，,。；;]+/i);
  return m ? m[0].replace(/[)）]+$/g, '') : '';
}

function extractActionSecret(text: string): string {
  const m = text.match(/(?:api[\s_-]*key|apikey|key|密钥|token)\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9_.\-]{4,})/i);
  return m ? m[1]! : '';
}

function applyHomeActionText(session: HomeActionSession, text: string) {
  const t = String(text ?? '').trim();
  if (!t) return;
  if (session.actionId === 'theme.configure') {
    if (/浅色|白天|light/i.test(t)) session.values.theme = 'light';
    else if (/跟随系统|自动|系统|system/i.test(t)) session.values.theme = 'system';
    else if (/深色|暗色|黑夜|dark/i.test(t)) session.values.theme = 'dark';
    return;
  }
  if (session.actionId === 'ragflow.configure') {
    const url = extractActionUrl(t);
    if (url) session.values.ragflowBaseUrl = url;
    const key = extractActionSecret(t);
    if (key) session.values.ragflowApiKey = key;
    return;
  }
  if (session.actionId === 'mattermost.send') {
    const parsed = parseMattermostSendText(t);
    if (parsed) {
      if (parsed.recipient) session.values.recipient = parsed.recipient;
      if (parsed.message) session.values.message = parsed.message;
    } else if (session.values.recipient.trim() && !session.values.message.trim()) {
      session.values.message = t;
    } else if (!session.values.recipient.trim() && session.values.message.trim()) {
      session.values.recipient = t.replace(/^@/, '').trim();
    }
    return;
  }
  if (session.actionId === 'mattermost.configure') {
    const url = extractActionUrl(t);
    if (url) session.values.mattermostUrl = url;
    const token = t.match(/(?:bot\s*token|token|令牌)\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9_.\-]{6,})/i);
    if (token) session.values.mattermostToken = token[1]!;
    const cid = t.match(/client\s*id\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9]+)/i);
    if (cid) session.values.mattermostClientId = cid[1]!;
    const cs = t.match(/client\s*secret\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9_\-]+)/i);
    if (cs) session.values.mattermostClientSecret = cs[1]!;
    if (/开启|启用|打开/.test(t)) session.values.mattermostBridgeEnabled = '1';
    else if (/关闭|停用|禁用/.test(t)) session.values.mattermostBridgeEnabled = '0';
    return;
  }
  if (session.actionId === 'model.configure') {
    const url = extractActionUrl(t);
    if (url) session.values.baseUrl = url;
    const modelName = t.match(/(?:模型名?|model)\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9_.:/-]+)/i);
    if (modelName) session.values.model = modelName[1]!;
    const displayName = t.match(/(?:名称|名字|服务名)\s*(?:是|为|:|：|=)?\s*([^\s，,。]+)/);
    if (displayName) session.values.name = displayName[1]!;
    const key = extractActionSecret(t);
    if (key) session.values.apiKey = key;
    if (/设为默认|默认模型/.test(t)) session.values.setDefault = '1';
    return;
  }
  if (session.actionId === 'seafile.configure') {
    const url = extractActionUrl(t);
    if (url) session.values.seafileUrl = url;
    const user = t.match(/(?:用户名|账号|邮箱|username)\s*(?:是|为|:|：|=)?\s*([^\s，,。]+)/i);
    if (user) session.values.seafileUsername = user[1]!;
    const pwd = t.match(/(?:密码|password)\s*(?:是|为|:|：|=)?\s*(\S+)/i);
    if (pwd) session.values.seafilePassword = pwd[1]!;
    if (/开启|启用/.test(t)) session.values.seafileSyncEnabled = '1';
    else if (/关闭|停用/.test(t)) session.values.seafileSyncEnabled = '0';
    const mins = t.match(/每\s*(\d+)\s*分钟/);
    if (mins) session.values.seafileSyncMinutes = mins[1]!;
    return;
  }
  if (session.actionId === 'gitlab.configure') {
    const url = extractActionUrl(t);
    if (url) session.values.gitlabBaseUrl = url;
    const token = t.match(/(?:access\s*token|token|令牌|密钥)\s*(?:是|为|:|：|=)?\s*([A-Za-z0-9_\-]{6,})/i);
    if (token) session.values.gitlabToken = token[1]!;
    return;
  }
  if (session.actionId === 'jmeter.configure') {
    const pathMatch = t.match(/(?:路径|path|jmeter)\s*(?:是|为|:|：|=)?\s*("?[A-Za-z]:\\[^，,。]+"?)/i) || t.match(/("?[A-Za-z]:\\[^，,。]+"?)/);
    if (pathMatch) session.values.jmeterPath = pathMatch[1]!.replace(/^"|"$/g, '').trim();
    const javaMatch = t.match(/(?:java_home|jdk)\s*(?:是|为|:|：|=)?\s*("?[A-Za-z]:\\[^，,。]+"?)/i);
    if (javaMatch) session.values.jmeterJavaHome = javaMatch[1]!.replace(/^"|"$/g, '').trim();
    if (/启用|开启/.test(t)) session.values.jmeterEnabled = '1';
    else if (/停用|关闭/.test(t)) session.values.jmeterEnabled = '0';
    return;
  }
  if (session.actionId === 'browser.configure') {
    if (/启用|开启/.test(t)) session.values.browserEnabled = '1';
    else if (/停用|关闭/.test(t)) session.values.browserEnabled = '0';
    const pathMatch = t.match(/(?:路径|path)\s*(?:是|为|:|：|=)?\s*("?[A-Za-z]:\\[^，,。]+"?)/i) || t.match(/("?[A-Za-z]:\\[^，,。]+"?)/);
    if (pathMatch) session.values.browserPath = pathMatch[1]!.replace(/^"|"$/g, '').trim();
    const dirMatch = t.match(/(?:工具包目录|目录|dir)\s*(?:是|为|:|：|=)?\s*("?[A-Za-z]:\\[^，,。]+"?)/i);
    if (dirMatch) session.values.browserMcpDir = dirMatch[1]!.replace(/^"|"$/g, '').trim();
    return;
  }
  if (session.actionId === 'office.configure') {
    if (/停用|关闭|禁用/.test(t)) session.values.officeAction = 'disable';
    else if (/启用|开启|安装|加载/.test(t)) session.values.officeAction = 'enable';
    return;
  }
  const ip = t.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
  const hostName = t.match(/(?:主机|地址|服务器|host)\s*[:：=]?\s*([A-Za-z0-9._:-]+)/i);
  if (ip) session.values.host = ip[0]!;
  else if (hostName && !/^http/i.test(hostName[1]!)) session.values.host = hostName[1]!;
  const port = t.match(/(?:端口|port)\s*[:：=]?\s*(\d{1,5})/i);
  if (port) session.values.port = port[1]!;
  const user = t.match(/(?:用户名|用户|username|user)\s*[:：=]?\s*([A-Za-z0-9._-]+)/i);
  if (user) session.values.username = user[1]!;
  else if (/\broot\b/.test(t)) session.values.username = 'root';
  const pwd = t.match(/(?:密码|password|pwd)\s*[:：=]?\s*(\S+)/i);
  if (pwd) session.values.password = pwd[1]!;
  const keyBlock = t.match(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/);
  if (keyBlock) session.values.keyContent = keyBlock[0];
  const pass = t.match(/(?:私钥口令|口令|passphrase)\s*[:：=]?\s*(\S+)/i);
  if (pass) session.values.keyPassphrase = pass[1]!;
}

function mergeHomeActionValues(session: HomeActionSession, values: Record<string, unknown> | null | undefined) {
  if (!values || typeof values !== 'object') return;
  const secretKeys = new Set([
    'ragflowApiKey', 'mattermostToken', 'mattermostClientSecret', 'apiKey',
    'seafilePassword', 'gitlabToken', 'password', 'keyContent', 'keyPassphrase',
  ]);
  for (const [key, raw] of Object.entries(values)) {
    if (!(key in session.values) || raw === undefined || raw === null) continue;
    const val = String(raw);
    if (session.actionId === 'theme.configure' && key === 'theme' && !['dark', 'light', 'system'].includes(val)) continue;
    if (secretKeys.has(key)) {
      if (val.trim()) session.values[key] = val;
    } else {
      session.values[key] = val.trim();
    }
  }
}

function isHomeActionReady(session: HomeActionSession): boolean {
  const v = session.values;
  switch (session.actionId) {
    case 'theme.configure': return !!v.theme;
    case 'ragflow.configure': return !!v.ragflowBaseUrl && !!v.ragflowApiKey;
    case 'server.connect': return !!v.host && !!(v.password || v.keyContent);
    case 'mattermost.configure': return !!v.mattermostUrl;
    case 'mattermost.send': return !!(v.recipient && v.message);
    case 'model.configure': return !!(v.name && v.baseUrl && v.model);
    case 'seafile.configure': return !!(v.seafileUrl && v.seafileUsername && v.seafilePassword);
    case 'gitlab.configure': return !!(v.gitlabBaseUrl && v.gitlabToken);
    case 'jmeter.configure': return v.jmeterEnabled !== '1' || !!(v.jmeterPath || '').trim();
    case 'browser.configure': return v.browserEnabled === '0' || v.browserEnabled === '1';
    case 'office.configure': return v.officeAction === 'enable' || v.officeAction === 'disable';
    default: return false;
  }
}

async function executeHomeActionSession(session: HomeActionSession): Promise<void> {
  session.updatedAt = Date.now();
  session.error = '';
  if (session.actionId === 'theme.configure') {
    const theme = String(session.values.theme ?? '');
    if (!['dark', 'light', 'system'].includes(theme)) {
      session.status = 'error';
      session.error = '请选择深色、浅色或跟随系统';
      return;
    }
    session.status = 'completed';
    session.result = { theme, themeLabel: HOME_THEME_OPTIONS.find((o) => o.value === theme)?.label || theme };
    return;
  }
  if (session.actionId === 'ragflow.configure') {
    const baseUrl = String(session.values.ragflowBaseUrl ?? '').trim();
    const apiKey = String(session.values.ragflowApiKey ?? '').trim();
    if (!baseUrl) { session.status = 'error'; session.error = '请填写 RAGFlow 地址'; return; }
    if (!apiKey) { session.status = 'error'; session.error = '请填写 RAGFlow API Key'; return; }
    const before = getSettings();
    saveSettings({ ragflowBaseUrl: baseUrl, ragflowApiKey: apiKey });
    const st = await ragflowStatus();
    if (!st.ok) {
      saveSettings({ ragflowBaseUrl: before.ragflowBaseUrl, ragflowApiKey: before.ragflowApiKey });
      session.status = 'error';
      session.error = st.error || 'RAGFlow 连接失败';
      session.values.ragflowApiKey = apiKey;
      return;
    }
    try {
      const datasets = await listDatasets(true);
      session.datasets = datasets.map((d) => ({
        id: d.id, name: d.name, description: d.description, documentCount: d.documentCount, enabled: d.enabled,
      }));
      const enabled = new Set(getSettings().ragflowEnabledKbs ?? []);
      session.selectedKbIds = datasets.filter((d) => enabled.has(d.id)).map((d) => d.id);
      session.status = 'select_kb';
      session.error = '';
    } catch (e) {
      session.status = 'error';
      session.error = `连接成功，但读取知识库列表失败：${String((e as Error)?.message ?? e)}`;
    }
    return;
  }

  if (session.actionId === 'mattermost.send') {
    const recipientRaw = String(session.values.recipient ?? '').trim().replace(/^@/, '');
    const message = String(session.values.message ?? '').trim();
    if (!recipientRaw) { session.status = 'error'; session.error = '请填写接收人 Mattermost 用户名'; return; }
    if (!message) { session.status = 'error'; session.error = '请填写要发送的消息内容'; return; }
    let recipient = recipientRaw;
    let result = await sendMattermostDm(recipient, message);
    if (!result.ok) {
      try {
        const users = await listMattermostUsers(recipientRaw, 30);
        const hit = users.find((u) => u.username.toLowerCase() === recipientRaw.toLowerCase())
          || users.find((u) => (u.name || '').trim() === recipientRaw)
          || users.find((u) => (u.name || '').includes(recipientRaw));
        if (hit && hit.username.toLowerCase() !== recipientRaw.toLowerCase()) {
          recipient = hit.username;
          result = await sendMattermostDm(recipient, message);
        }
      } catch { /* 保留原始错误 */ }
    }
    if (!result.ok) {
      session.status = 'error';
      const configured = (await getMattermostStatus()).configured;
      let errText = String(result.error || '未知错误');
      if (/Mattermost 404\b/.test(errText)) {
        errText = `未找到 Mattermost 账号 @${recipientRaw}（404）。请确认接收人是 Mattermost 用户名（不是中文昵称或频道）；如果要发到群/频道，或需要“监控异常后自动通知频道”，请直接描述需求让首页把任务指派给智能体执行。`;
      }
      session.error = configured
        ? errText
        : `${errText}（如未配置真实 Mattermost，请先到「设置 → Mattermost」填写地址和 Token）`;
      return;
    }
    const u = result.user;
    session.status = 'completed';
    session.error = '';
    session.result = {
      summary: result.mock
        ? `已在模拟 Mattermost 中发送给 @${u?.username || recipient}：${message}`
        : `已通过 Mattermost 发送给 @${u?.username || recipient}${u?.name ? `（${u.name}）` : ''}：${message}`,
      recipient: u?.username || recipient,
      recipientName: u?.name || '',
      message,
      mock: !!result.mock,
      postId: result.postId || '',
    };
    return;
  }

  if (session.actionId === 'mattermost.configure') {
    const s = session.values;
    const before = getSettings();
    const url = String(s.mattermostUrl ?? '').trim();
    if (!/^https?:\/\//i.test(url)) { session.status = 'error'; session.error = '请填写正确的 Mattermost 地址（http:// 或 https://）'; return; }
    saveSettings({
      mattermostUrl: url,
      mattermostToken: String(s.mattermostToken ?? '').trim(),
      mattermostClientId: String(s.mattermostClientId ?? '').trim(),
      mattermostClientSecret: String(s.mattermostClientSecret ?? '').trim(),
      mattermostBridgeEnabled: s.mattermostBridgeEnabled === '1',
    });
    refreshMattermostBridge();
    try { refreshConfig(); } catch { /* ignore */ }
    try { restartSidecar(); } catch { /* ignore */ }
    const st = await getMattermostStatus();
    if (st.configured && !st.ok) {
      saveSettings({
        mattermostUrl: before.mattermostUrl,
        mattermostToken: before.mattermostToken,
        mattermostClientId: before.mattermostClientId,
        mattermostClientSecret: before.mattermostClientSecret,
        mattermostBridgeEnabled: before.mattermostBridgeEnabled,
      });
      refreshMattermostBridge();
      try { refreshConfig(); } catch { /* ignore */ }
      try { restartSidecar(); } catch { /* ignore */ }
      session.status = 'error';
      session.error = st.error || 'Mattermost 连接测试失败';
      return;
    }
    const bot = (st.bot as any);
    session.status = 'completed';
    session.result = {
      summary: st.configured ? `Mattermost 已连接：${bot?.name || bot?.username || url}` : 'Mattermost 配置已保存（未填写 Token，当前为模拟模式）',
      url,
      bridgeEnabled: s.mattermostBridgeEnabled === '1',
      mock: !st.configured,
    };
    return;
  }

  if (session.actionId === 'model.configure') {
    const s = session.values;
    const name = String(s.name ?? '').trim();
    const baseUrl = String(s.baseUrl ?? '').trim();
    const model = String(s.model ?? '').trim();
    const apiKey = String(s.apiKey ?? '').trim();
    if (!name) { session.status = 'error'; session.error = '请填写模型服务名称'; return; }
    if (!baseUrl) { session.status = 'error'; session.error = '请填写 Base URL'; return; }
    if (!model) { session.status = 'error'; session.error = '请填写模型名'; return; }
    const created = createModel({ name, baseUrl, model, apiKey, tools: true, stream: true });
    let isDefault = created.isDefault;
    if (s.setDefault === '1') {
      setDefaultModel(created.id);
      isDefault = true;
    }
    try { syncModelConfig(); } catch { /* ignore */ }
    session.status = 'completed';
    session.result = {
      summary: `已添加模型服务「${name}」${isDefault ? '并设为默认模型' : ''}`,
      model: { id: created.id, name, model, baseUrl, isDefault },
    };
    return;
  }

  if (session.actionId === 'seafile.configure') {
    const s = session.values;
    const before = getSettings();
    const url = String(s.seafileUrl ?? '').trim();
    const username = String(s.seafileUsername ?? '').trim();
    const password = String(s.seafilePassword ?? '').trim();
    if (!/^https?:\/\//i.test(url)) { session.status = 'error'; session.error = '请填写正确的 Seafile 地址（http:// 或 https://）'; return; }
    if (!username) { session.status = 'error'; session.error = '请填写 Seafile 用户名'; return; }
    if (!password) { session.status = 'error'; session.error = '请填写 Seafile 密码'; return; }
    const minutes = Math.min(1440, Math.max(1, Math.round(Number(s.seafileSyncMinutes) || 30)));
    const syncEnabled = s.seafileSyncEnabled === '1';
    saveSettings({
      seafileUrl: url,
      seafileUsername: username,
      seafilePassword: password,
      seafileSyncEnabled: syncEnabled,
      seafileSyncMinutes: minutes,
    });
    refreshSeafileSync();
    const test = await testSeafileConnection();
    if (!test.ok) {
      saveSettings({
        seafileUrl: before.seafileUrl,
        seafileUsername: before.seafileUsername,
        seafilePassword: before.seafilePassword,
        seafileSyncEnabled: before.seafileSyncEnabled,
        seafileSyncMinutes: before.seafileSyncMinutes,
      });
      refreshSeafileSync();
      session.status = 'error';
      session.error = test.error || 'Seafile 连接失败';
      return;
    }
    session.status = 'completed';
    session.result = {
      summary: `Seafile 已连接（${test.repos?.length ?? 0} 个资料库）${syncEnabled ? `，每 ${minutes} 分钟同步` : '，定时同步未开启'}`,
      repos: test.repos?.length ?? 0,
      syncEnabled,
      minutes,
    };
    return;
  }

  if (session.actionId === 'gitlab.configure') {
    const s = session.values;
    const before = getSettings();
    const baseUrl = String(s.gitlabBaseUrl ?? '').trim();
    const token = String(s.gitlabToken ?? '').trim();
    if (!/^https?:\/\//i.test(baseUrl)) { session.status = 'error'; session.error = '请填写正确的 GitLab 地址（http:// 或 https://）'; return; }
    if (!token) { session.status = 'error'; session.error = '请填写 GitLab Access Token'; return; }
    saveSettings({ gitlabBaseUrl: baseUrl, gitlabToken: token });
    try {
      const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/v4/user`, {
        headers: { 'PRIVATE-TOKEN': token },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const user = await res.json() as { name?: string; username?: string };
      session.status = 'completed';
      session.result = { summary: `GitLab 已连接：${user?.name || user?.username || baseUrl}`, baseUrl, username: user?.username || '' };
      return;
    } catch (e) {
      saveSettings({ gitlabBaseUrl: before.gitlabBaseUrl, gitlabToken: before.gitlabToken });
      session.status = 'error';
      session.error = `GitLab 连接失败：${String((e as Error)?.message ?? e)}`;
      return;
    }
  }

  if (session.actionId === 'jmeter.configure') {
    const s = session.values;
    const before = getSettings();
    const enabled = s.jmeterEnabled === '1';
    const path = String(s.jmeterPath ?? '').trim();
    const javaHome = String(s.jmeterJavaHome ?? '').trim();
    if (enabled && !path) { session.status = 'error'; session.error = '启用 JMeter 需要填写 jmeter.bat 路径'; return; }
    saveSettings({ jmeterEnabled: enabled, jmeterPath: path, jmeterJavaHome: javaHome });
    try { restartSidecar(); } catch { /* ignore */ }
    let version = '';
    if (path) {
      const check = await checkJmeter(path, javaHome);
      if (!check.ok) {
        if (enabled) {
          saveSettings({ jmeterEnabled: before.jmeterEnabled, jmeterPath: before.jmeterPath, jmeterJavaHome: before.jmeterJavaHome });
          try { restartSidecar(); } catch { /* ignore */ }
          session.status = 'error';
          session.error = `JMeter 检查失败：${check.error || '未知错误'}`;
          return;
        }
      } else {
        version = check.version || '';
      }
    }
    session.status = 'completed';
    session.result = { summary: enabled ? `JMeter 已启用${version ? `（版本 ${version}）` : ''}` : 'JMeter 已停用', enabled, path, javaHome };
    return;
  }

  if (session.actionId === 'browser.configure') {
    const s = session.values;
    const enabled = s.browserEnabled === '1';
    saveSettings({
      browserEnabled: enabled,
      browserPath: String(s.browserPath ?? '').trim(),
      browserMcpDir: String(s.browserMcpDir ?? '').trim(),
      browserMcpCommand: String(s.browserMcpCommand ?? '').trim(),
    });
    try {
      restartSidecar();
      if (enabled) ensureBrowserMcpStarted();
    } catch { /* ignore */ }
    session.status = 'completed';
    session.result = { summary: enabled ? '浏览器工具已启用' : '浏览器工具已停用', enabled };
    return;
  }

  if (session.actionId === 'office.configure') {
    const action = session.values.officeAction === 'disable' ? 'disable' : 'enable';
    if (action === 'disable') {
      saveSettings({ officeEnabled: false });
      try { refreshConfig(); restartSidecar(); } catch { /* ignore */ }
      session.status = 'completed';
      session.result = { summary: 'Office 文档工具已停用', enabled: false };
      return;
    }
    const result = installOffice(() => { try { refreshConfig(); restartSidecar(); } catch { /* ignore */ } });
    if (!result.ok) { session.status = 'error'; session.error = result.error || '启用 Office 工具失败'; return; }
    session.status = 'completed';
    session.result = {
      summary: result.started ? '已开始加载并启用 Office 工具（约 1 分钟，完成后生效）' : 'Office 工具已启用',
      enabled: true,
      started: result.started,
    };
    return;
  }

  const raw = session.values;
  const v = validServerInput({ host: raw.host, port: raw.port, username: raw.username });
  if ('error' in v) { session.status = 'error'; session.error = v.error; return; }
  let server = session.serverId ? getServer(session.serverId) : null;
  if (!server) {
    if (!raw.password && !raw.keyContent) {
      session.status = 'error';
      session.error = '请至少填写 SSH 密码或私钥内容';
      return;
    }
    const test = await testSshConnection({
      host: v.host,
      port: v.port,
      username: v.username,
      password: String(raw.password ?? ''),
      privateKeyContent: raw.keyContent ? String(raw.keyContent) : undefined,
      passphrase: String(raw.keyPassphrase ?? ''),
    });
    if (!test.ok) {
      session.status = 'error';
      session.error = `SSH 连接测试失败：${test.error || '未知错误'}`;
      return;
    }
    let keyPath = '';
    let keyName = '';
    if (raw.keyContent) {
      try {
        const saved = saveSshKey(`${v.host}_key.pem`, String(raw.keyContent));
        keyPath = saved.path;
        keyName = saved.name;
      } catch (e) {
        session.status = 'error';
        session.error = String((e as Error)?.message ?? e);
        return;
      }
    }
    server = createServer({
      name: String(raw.name ?? '').trim() || v.host,
      host: v.host,
      port: v.port,
      username: v.username,
      keyPath,
      keyName,
      password: raw.password || undefined,
      passphrase: raw.keyPassphrase || undefined,
      note: '',
    });
    session.serverId = server.id;
  }

  const keyResult = await installAgentKeyForServer(server.id);
  if (!keyResult.ok) {
    session.status = 'error';
    session.error = `服务器已保存并连接成功，但自动生成智能体密钥失败：${keyResult.error}`;
    session.result = { server: homeActionPublicServer(getServer(server.id) ?? server), partial: true };
    return;
  }
  const finalServer = keyResult.server;
  session.status = 'completed';
  session.error = '';
  session.result = { server: homeActionPublicServer(finalServer), agentKeyInstalled: true };
}

async function replyHomeActionSession(session: HomeActionSession, input: { text?: string; values?: Record<string, unknown> }): Promise<void> {
  const text = String(input?.text ?? '').trim();
  const beforeKey = JSON.stringify(session.values);
  if (text) applyHomeActionText(session, text);
  mergeHomeActionValues(session, input?.values);
  session.updatedAt = Date.now();
  const changed = JSON.stringify(session.values) !== beforeKey;
  if (session.status === 'select_kb' || session.status === 'completed') return;
  if (session.actionId === 'theme.configure') {
    if (session.values.theme) await executeHomeActionSession(session);
    else if (text) { session.status = 'collecting'; session.error = '请选择深色、浅色或跟随系统'; }
    return;
  }
  const ready = isHomeActionReady(session);
  const confirmIntent = /保存|确认|应用|开始|执行|测试|连接/.test(text);
  if (ready && (changed || confirmIntent || session.actionId === 'ragflow.configure' || session.actionId === 'server.connect')) {
    await executeHomeActionSession(session);
  } else {
    session.status = 'collecting';
    session.error = '';
  }
}

app.post('/api/home/actions/:id/reply', async (c) => {
  const session = homeActionSessions.get(c.req.param('id'));
  if (!session) return c.json({ error: '配置会话不存在或已过期' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  await replyHomeActionSession(session, { text: typeof b?.text === 'string' ? b.text : '', values: b?.values });
  return c.json({ data: homeActionView(session) });
});

app.post('/api/home/actions/:id/execute', async (c) => {
  const session = homeActionSessions.get(c.req.param('id'));
  if (!session) return c.json({ error: '配置会话不存在或已过期' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  mergeHomeActionValues(session, b?.values);
  await executeHomeActionSession(session);
  return c.json({ data: homeActionView(session) });
});

app.post('/api/home/actions/:id/kb', async (c) => {
  const session = homeActionSessions.get(c.req.param('id'));
  if (!session) return c.json({ error: '配置会话不存在或已过期' }, 404);
  if (session.actionId !== 'ragflow.configure' || session.status !== 'select_kb') {
    return c.json({ error: '当前不在选择知识库步骤' }, 400);
  }
  const b = await c.req.json().catch(() => ({} as any));
  const allowed = new Set((session.datasets ?? []).map((d) => d.id));
  const ids: string[] = Array.isArray(b?.ids)
    ? [...new Set<string>((b.ids as unknown[]).map((x) => String(x)).filter((id) => allowed.has(id)))]
    : [];
  saveSettings({ ragflowEnabledKbs: ids });
  session.selectedKbIds = ids;
  session.status = 'completed';
  session.error = '';
  session.result = { datasetCount: allowed.size, enabledCount: ids.length };
  session.updatedAt = Date.now();
  return c.json({ data: homeActionView(session) });
});

app.post('/api/home/actions/:id/cancel', (c) => {
  homeActionSessions.delete(c.req.param('id'));
  return c.json({ ok: true });
});

/** 提示词里提到某台维护中的服务器时，返回它绑定的关联智能体（名称 / 地址匹配，优先最长名称） */
function findServerBoundAgentForText(text: string): { serverId: string; agentId: string; agentName: string; serverName: string } | null {
  const normalized = String(text ?? '').toLowerCase();
  if (!normalized.trim()) return null;
  const candidates = listServers()
    .filter((s) => s.agentId && s.agentName)
    .filter((s) => {
      const name = (s.name || '').trim().toLowerCase();
      const host = (s.host || '').trim().toLowerCase();
      return (name.length >= 2 && normalized.includes(name)) || (host.length >= 4 && normalized.includes(host));
    })
    .sort((a, b) => (b.name || '').length - (a.name || '').length);
  const picked = candidates[0];
  if (!picked) return null;
  return {
    serverId: picked.id,
    agentId: picked.agentId,
    agentName: picked.agentName,
    serverName: picked.name || picked.host,
  };
}

app.post('/api/task-chains', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const parts = Array.isArray(b?.parts) ? b.parts : [];
  const rawPrompt = String(b?.prompt ?? '').trim();
  const prompt = rawPrompt || (parts.length ? '请查看我上传的文件并给出处理建议。' : '');
  if (!prompt) return c.json({ error: 'prompt required' }, 400);
  const attachmentContext = attachmentText(parts, 12_000);
  const planningPrompt = [prompt, attachmentContext].filter(Boolean).join('\n\n');
  const filesBrief = homeAttachmentBrief(parts);
  const creatorName = String(b?.creatorName ?? '未知').trim() || '未知';

  // 工作台配置：主题 / RAGFlow / 服务器连接；命中后直接打开交互式配置卡片
  const detectedAction = detectHomeActionKind(prompt);
  if (detectedAction) {
    const session = createHomeActionSession(detectedAction);
    applyHomeActionText(session, prompt);
    if (detectedAction === 'mattermost.send' && session.values.recipient && session.values.message) {
      await executeHomeActionSession(session);
    }
    return c.json({ data: homeActionView(session) });
  }

  const rawHistory = Array.isArray(b?.history) ? b.history : [];
  const historyTurns: Array<{ role: 'user' | 'assistant'; content: string }> = (rawHistory as any[])
    .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-20)
    .map((m: any) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: String(m.content).trim().slice(0, 4000) }));
  const historyBlock = historyTurns.length
    ? `【上文对话（请结合理解当前这句话，保持连贯）】\n${historyTurns.map((m) => `${m.role === 'user' ? '用户' : 'S-BOT'}：${m.content}`).join('\n')}\n\n【用户刚刚说】\n`
    : '';
  const agents = listAgents();

  type PlannedStep = { title: string; description: string; priority: 'high' | 'mid' | 'low'; need: string; agentId: string | null; agentName: string };
  let title = '';
  let summary = '';
  let steps: PlannedStep[] = [];
  let fallback = false;
  let chatReply = '';
  let chatSuggestions: string[] = [];
  let workbenchActionId: HomeActionKind | null = null;
  let aiFailed = false;
  let intentKind: '' | 'chat' | 'chain' | 'workbench' = '';

  const normalizeSteps = (raw: unknown): PlannedStep[] => {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x: any) => {
        const t = String(x?.title ?? '').trim().slice(0, 60);
        if (!t) return null;
        const pr = ['high', 'mid', 'low'].includes(String(x?.priority)) ? (String(x.priority) as 'high' | 'mid' | 'low') : 'mid';
        return {
          title: t,
          description: String(x?.description ?? '').trim().slice(0, 600) || t,
          priority: pr,
          need: String(x?.need ?? '').trim().slice(0, 40) || t,
          agentId: null,
          agentName: '未指派',
        };
      })
      .filter(Boolean)
      .slice(0, 5) as PlannedStep[];
  };

  // 检索历史相似任务链：给规划提供意图/拆分参考，“继续/上次/按之前那样”这类短句会结合最近用户上文一起检索
  const recentUserContext = historyTurns.filter((m) => m.role === 'user').slice(-3).map((m) => m.content).join('\n');
  const needsContextSearch = /继续|上次|之前|之前那|那个|同样|照旧|接着|按上|还按/.test(prompt) || prompt.length < 12;
  const historySearchQuery = needsContextSearch && recentUserContext ? `${prompt}\n${recentUserContext}` : prompt;
  const similarChains = findSimilarTaskChains(historySearchQuery, { creatorName, limit: 3 });
  const historyReference = formatSimilarChainsForPrompt(similarChains);

  try {
    const nowText = new Date().toLocaleString('zh-CN', { hour12: false, weekday: 'long', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const reply = await coachReply(
      TASK_CHAIN_PROMPT
        .replace('{USER}', () => creatorName)
        .replace('{TIME}', () => nowText)
        .replace('{TASK_CONTEXT}', () => buildTaskContextForAI())
        .replace('{HISTORY_REFERENCE}', () => historyReference || '（无相似历史任务）'),
      [{ role: 'user', content: `${historyBlock}${planningPrompt}` }],
      { temperature: 0.45, maxTokens: 1600 },
    );
    const rawReply = String(reply ?? '');
    const json = parseAiJsonObject(rawReply);
    if (json) {
      const kind = String(json.kind ?? '').trim().toLowerCase();
      const replyText = String(json.reply ?? '').trim().slice(0, 1500);
      if (kind === 'workbench') {
        const aid = String(json.actionId ?? '').trim();
        // mattermost.send 只用于“立即给某个具体的人一次性发私信”：AI 若把监控/定时/发频道等误判为 workbench，降级按任务链处理
        const allowWorkbench = aid in HOME_ACTION_META && (aid !== 'mattermost.send' || !!parseMattermostSendText(prompt));
        if (allowWorkbench) {
          workbenchActionId = aid as HomeActionKind;
          intentKind = 'workbench';
        }
      } else if (kind === 'chat' || (!Array.isArray(json.steps) && replyText)) {
        intentKind = 'chat';
        chatReply = replyText;
        chatSuggestions = Array.isArray(json.suggestions)
          ? json.suggestions
              .map((x: unknown) => String(x ?? '').trim())
              .filter(Boolean)
              .slice(0, 3)
              .map((s: string) => s.slice(0, 24))
          : [];
      } else {
        title = String(json.title ?? '').trim().slice(0, 60);
        summary = String(json.summary ?? '').trim().slice(0, 200);
        steps = normalizeSteps(json.steps);
        if (steps.length) intentKind = 'chain';
      }
    } else {
      aiFailed = true;
      console.warn('[task-chain] AI 返回不是合法 JSON，使用兜底方案：', rawReply.slice(0, 300));
    }
  } catch (e) {
    aiFailed = true;
    console.warn('[task-chain] AI 规划失败，使用兜底方案：', String((e as Error)?.message ?? e));
  }

  // 明显闲聊，或正在闲聊上下文里说“再来一个/继续”：宁可多聊一轮，也绝不拆成任务链
  const clearlyCasual = isClearlyCasualPrompt(prompt);
  const followUpChat = isChatFollowUp(prompt, historyTurns);
  // 带文件的首页消息优先按任务处理，不因为一句简短寒暄就退化成闲聊
  const forcedChat = !parts.length && (clearlyCasual || followUpChat) && intentKind !== 'workbench';
  if (forcedChat) {
    if (!chatReply) {
      const generated = await companionChatReply(planningPrompt, historyTurns, creatorName);
      if (generated) {
        chatReply = generated.reply;
        chatSuggestions = generated.suggestions;
      }
    }
    if (!chatReply) {
      chatReply = casualCompanionFallback(prompt) ?? GENERIC_CASUAL_REPLY;
    }
    intentKind = 'chat';
    steps = [];
    title = '';
    summary = '';
  }

  if (workbenchActionId) {
    const session = createHomeActionSession(workbenchActionId);
    return c.json({ data: homeActionView(session) });
  }

  if (!chatReply && !steps.length && !workbenchActionId) {
    if (!parts.length && (intentKind === 'chat' || !looksLikeTaskRequest(prompt) || casualCompanionFallback(prompt))) {
      const generated = await companionChatReply(planningPrompt, historyTurns, creatorName);
      if (generated) {
        chatReply = generated.reply;
        chatSuggestions = generated.suggestions;
      }
      if (!chatReply) chatReply = casualCompanionFallback(prompt) ?? GENERIC_CASUAL_REPLY;
      intentKind = 'chat';
    }
  }

  if (chatReply) {
    const chatId = `chat_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    return c.json({ data: { kind: 'chat', id: chatId, prompt, reply: chatReply, suggestions: chatSuggestions } });
  }

  if (!steps.length) {
    fallback = true;
    title = prompt.replace(/\s+/g, ' ').slice(0, 24) || '新任务';
    summary = agents.length
      ? 'AI 规划暂不可用，已按原始需求生成单步任务，等待指派智能体'
      : 'AI 规划暂不可用，已按原始需求生成单步任务';
    steps = [{
      title: title.slice(0, 30),
      description: [prompt, filesBrief].filter(Boolean).join('\n\n'),
      priority: 'mid',
      need: prompt.slice(0, 40),
      agentId: null,
      agentName: '未指派',
    }];
  }

  // 若需求明确提到某台服务器，且该服务器已关联智能体：产生的任务统一属于这个智能体
  const boundServer = findServerBoundAgentForText(`${prompt}\n${title}`);
  if (steps.length && boundServer) {
    steps = steps.map((s) => ({ ...s, agentId: boundServer.agentId, agentName: boundServer.agentName }));
    summary = `已拆分为 ${steps.length} 个任务，并统一指派给服务器「${boundServer.serverName}」的关联智能体「${boundServer.agentName}」`;
  } else if (steps.length && agents.length) {
    // 第二步：专门把任务步骤指派给专业对口的智能体（独立调用，避免规划时随手乱选）
    const historyHints = buildHistoryAssignHints(steps, similarChains, agents);
    const assignments = await assignAgentsForSteps(steps, agents, creatorName, historyHints);
    steps = steps.map((s, i) => ({ ...s, ...assignments[i] }));
  }
  // 保底生成的任务也不硬塞给 S-BOT 助手或任意第一个智能体：它是使用向导，不是任务执行者；匹配不到就保持未指派，交给用户选择。

  if (!title) title = prompt.replace(/\s+/g, ' ').slice(0, 24) || '新任务';
  if (!summary) summary = `已拆分为 ${steps.length} 个任务${agents.length ? '并匹配智能体' : ''}`;

  const chainId = `chain_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdSteps = steps.map((s, i) => {
    const stepDescription = [s.description, filesBrief].filter(Boolean).join('\n\n');
    const task = createTask({
      title: s.title,
      description: stepDescription,
      creatorName,
      priority: s.priority,
      assigneeId: s.agentId,
      projectTitle: title,
      source: 'manual',
    });
    broadcast('task', task);
    return {
      index: i + 1,
      title: s.title,
      description: stepDescription,
      priority: s.priority,
      agentId: s.agentId,
      agentName: s.agentName,
      taskId: task.id,
      task,
    };
  });

  return c.json({ data: { kind: 'chain', id: chainId, title, summary, fallback, prompt, steps: createdSteps } }, 201);
});

/* ---------- 首页任务链持久化：刷新/重启/切换客户端后不丢步骤和转派状态 ---------- */

app.get('/api/task-chains', (c) => c.json({ data: listTaskChains() }));

app.get('/api/task-chains/:id', (c) => {
  const chain = getTaskChain(c.req.param('id'));
  if (!chain) return c.json({ error: 'task chain not found' }, 404);
  return c.json({ data: chain });
});

app.put('/api/task-chains/:id', async (c) => {
  const id = c.req.param('id');
  const b = await c.req.json().catch(() => null);
  if (!b || typeof b !== 'object' || Array.isArray(b)) return c.json({ error: 'invalid task chain' }, 400);
  if (b.id && String(b.id) !== id) return c.json({ error: 'task chain id mismatch' }, 400);
  try {
    const saved = upsertTaskChain({ ...(b as Record<string, unknown>), id });
    return c.json({ data: saved });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

app.delete('/api/task-chains/:id', (c) => {
  deleteTaskChain(c.req.param('id'));
  return c.json({ ok: true });
});

/* ---------- 技术组件中心：按当前 Mattermost 身份读取项目 / 登记任务 / 工作内容 ---------- */
app.get('/api/center/status', async (c) => c.json({ data: await getCenterStatus() }));
/** 根据本地任务用 AI 总结工作内容（日报 / 周报 / 月报 / 年报素材），不依赖中心登录 */
const autoWorkAiCache = new Map<string, { at: number; data: AutoWorkReports }>();
const AUTO_WORK_AI_CACHE_TTL = 5 * 60 * 1000;

app.get('/api/work/reports/auto', async (c) => {
  try {
    const dimension: 'personal' | 'project' = String(c.req.query('dimension') ?? 'personal') === 'project' ? 'project' : 'personal';
    const projectId = String(c.req.query('projectId') ?? '').trim();
    const projectTitle = String(c.req.query('projectTitle') ?? '').trim();
    const start = Number(c.req.query('start') ?? 0) || 0;
    const end = Number(c.req.query('end') ?? 0) || Date.now();
    const periodRaw = String(c.req.query('period') ?? 'DAY').toUpperCase();
    const period: AutoWorkPeriod = periodRaw === 'WEEK' || periodRaw === 'MONTH' || periodRaw === 'YEAR' ? periodRaw : 'DAY';
    const key = period.toLowerCase() as 'day' | 'week' | 'month' | 'year';
    const input = { dimension, projectId, projectTitle, start, end };
    const full = generateAutoWorkReports(input);
    const counts = {
      DAY: full.day.length,
      WEEK: full.week.length,
      MONTH: full.month.length,
      YEAR: full.year.length,
    };
    const base = full[key];
    const shell: AutoWorkReports = { day: [], week: [], month: [], year: [], counts, ai: false };
    if (!base.length) return c.json({ data: { ...shell, ai: true } });

    const details = buildAutoWorkPeriodDetails(input, period);
    const prompt = buildAutoWorkAiPrompt(details, period);
    const model = getDefaultModel();
    const cacheKey = createHash('sha256')
      .update(`${period}|${model?.id ?? ''}|${model?.baseUrl ?? ''}|${model?.model ?? ''}|${prompt.system}|${prompt.user}`)
      .digest('hex');
    const cached = autoWorkAiCache.get(cacheKey);
    if (cached && Date.now() - cached.at < AUTO_WORK_AI_CACHE_TTL) return c.json({ data: cached.data });

    try {
      let timer: NodeJS.Timeout | undefined;
      const reply = await Promise.race([
        coachReply(prompt.system, [{ role: 'user', content: prompt.user }], {
          temperature: 0.2,
          maxTokens: 4000,
          model,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('AI 总结超时（90 秒），请稍后重试')), 90_000);
          timer.unref?.();
        }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      const merged = mergeAutoWorkAiSummary(base, reply);
      const data: AutoWorkReports = {
        ...shell,
        [key]: merged,
        ai: true,
        aiModel: model?.name || model?.model || '',
      } as AutoWorkReports;
      if (autoWorkAiCache.size > 60) autoWorkAiCache.clear();
      autoWorkAiCache.set(cacheKey, { at: Date.now(), data });
      return c.json({ data });
    } catch (e) {
      // AI 不可用或解析失败：回退到规则汇总，并把失败原因返回给前端提示
      const data: AutoWorkReports = {
        ...shell,
        [key]: base,
        ai: false,
        aiError: String((e as Error)?.message ?? e).slice(0, 300),
      } as AutoWorkReports;
      return c.json({ data });
    }
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e), data: { day: [], week: [], month: [], year: [] } }, 400);
  }
});

app.get('/api/work/reports', async (c) => {
  try {
    const session = await ensureCenterSession();
    const dimension = String(c.req.query('dimension') ?? 'personal') === 'project' ? 'project' : 'personal';
    const projectId = String(c.req.query('projectId') ?? '').trim();
    if (dimension === 'project' && !projectId) return c.json({ error: '请选择项目' }, 400);
    const startTime = Number(c.req.query('start') ?? 0) || undefined;
    const endTime = Number(c.req.query('end') ?? 0) || undefined;
    const reports = await listWorkReports({
      userId: dimension === 'personal' ? session.userId : undefined,
      businessId: dimension === 'project' ? projectId : undefined,
      startTime,
      endTime,
    });
    return c.json({ data: reports });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e), data: [] }, 400);
  }
});
app.get('/api/center/projects', async (c) => {
  const q = String(c.req.query('q') ?? '');
  try {
    return c.json({ data: await listCenterProjects(q) });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e), data: [] }, 400);
  }
});
app.post('/api/center/tasks', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  try {
    const data = await registerCenterTask({
      projectId: b?.projectId ? String(b.projectId) : null,
      projectTitle: typeof b?.projectTitle === 'string' ? b.projectTitle : '',
      taskName: String(b?.taskName ?? b?.title ?? ''),
      describe: String(b?.describe ?? b?.description ?? ''),
      priority: ['high', 'mid', 'low'].includes(b?.priority) ? b.priority : 'mid',
      dueDate: Number.isFinite(Number(b?.dueDate)) && Number(b?.dueDate) > 0 ? Number(b.dueDate) : null,
    });
    return c.json({ data });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});
app.get('/api/center/tasks/mine', async (c) => {
  try {
    return c.json({ data: await listCenterMyTasks() });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e), data: [] }, 400);
  }
});
app.get('/api/center/tasks/:id', async (c) => {
  try {
    return c.json({ data: await getCenterTaskDetail(c.req.param('id')) });
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 400);
  }
});

/** 从最近一段对话里识别是否产生了可登记的任务，给出任务草稿 */
async function suggestTaskFromConversation(conversationId: string): Promise<{
  title: string;
  description: string;
  priority: 'high' | 'mid' | 'low';
  project: string;
  dueDate?: string;
} | null> {
  if (!getConversation(conversationId)) return null;
  const msgs = listMessages(conversationId, 30)
    .filter((m) => m.status === 'done' && (m.authorType === 'user' || m.authorType === 'human' || m.authorType === 'agent') && m.text.trim());
  if (msgs.length < 2) return null;
  const last = msgs.slice(-20);
  const transcript = last.map((m) => {
    const who = m.authorType === 'agent'
      ? (m.authorName || '智能体')
      : (m.authorType === 'user' ? '用户' : (m.authorName || '同事'));
    return `${who}：${m.text.replace(/\s+/g, ' ').trim().slice(0, 1200)}`;
  }).join('\n');
  const system = [
    '你是任务识别与摘要助手。根据下面最近一段对话（可能是一个持续进行中的工作过程），判断是否产生了值得登记和跟踪的任务，并整合最新进展生成/更新一份任务摘要。',
    '适合生成任务的情况：有明确要做/已做的事项、开发/修改/交付物、需要跟进的问题、调研/整理/评审结论落地等。',
    '不适合的情况：寒暄、简单问答、纯解释概念、确认收到、没有行动项的闲聊。',
    '任务摘要要综合对话中已经完成和待完成的执行内容，写得具体、便于直接用于日报和周报；后续对话有新进展时，应把新进展合并进摘要。',
    '如果对话里提到明确的截止日期，可给出 dueDate（YYYY-MM-DD）；没提到就留空字符串，不要编造。',
    '只输出一个 JSON 对象，不要输出其他文字，格式：',
    '{"is_task":true,"title":"20字以内的任务标题","description":"任务摘要：背景、已完成/要做的事项、产出或验收点，150字以内","priority":"high|mid|low","project":"从对话推断出的项目名称，没有就空字符串","dueDate":"YYYY-MM-DD 或空字符串"}',
    '如果不适合生成任务，输出：{"is_task":false}',
  ].join('\n');
  try {
    const reply = await coachReply(system, [{ role: 'user', content: transcript }], { temperature: 0.2, maxTokens: 500 });
    const raw = String(reply ?? '').match(/\{[\s\S]*\}/);
    if (!raw) return null;
    const json = JSON.parse(raw[0]) as Record<string, unknown>;
    if (json?.is_task !== true) return null;
    const title = String(json.title ?? '').trim().slice(0, 80);
    if (!title) return null;
    const rawDue = String(json.dueDate ?? '').trim();
    const dueDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDue) ? rawDue : undefined;
    return {
      title,
      description: String(json.description ?? '').trim().slice(0, 1000),
      priority: (['high', 'mid', 'low'].includes(String(json.priority)) ? json.priority : 'mid') as 'high' | 'mid' | 'low',
      project: String(json.project ?? '').trim().slice(0, 80),
      dueDate,
    };
  } catch {
    return null;
  }
}

app.get('/api/conversations/:id/task-suggestion', async (c) => {
  const id = c.req.param('id');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  try {
    return c.json({ data: { suggestion: await suggestTaskFromConversation(id) } });
  } catch {
    return c.json({ data: { suggestion: null } });
  }
});

app.patch('/api/tasks/:id', async (c) => {
  const id = c.req.param('id');
  const before = getTask(id);
  if (!before) return c.json({ error: 'task not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  updateTask(id, {
    title: typeof b?.title === 'string' ? b.title.trim() : undefined,
    description: typeof b?.description === 'string' ? b.description : undefined,
    conversationId: b?.conversationId === null ? null : typeof b?.conversationId === 'string' ? b.conversationId : undefined,
    priority: ['high', 'mid', 'low'].includes(b?.priority) ? b.priority : undefined,
    status: ['todo', 'doing', 'awaiting', 'done', 'canceled'].includes(b?.status) ? b.status : undefined,
    assigneeId: b?.assigneeId === null ? null : typeof b?.assigneeId === 'string' ? b.assigneeId : undefined,
    dueDate: b?.dueDate === null
      ? null
      : b?.dueDate !== undefined && Number.isFinite(Number(b.dueDate)) && Number(b.dueDate) > 0
        ? Number(b.dueDate)
        : undefined,
    projectId: b?.projectId === null ? null : typeof b?.projectId === 'string' ? b.projectId : undefined,
    projectTitle: typeof b?.projectTitle === 'string' ? b.projectTitle : undefined,
    centerTaskId: b?.centerTaskId === null ? null : typeof b?.centerTaskId === 'string' ? b.centerTaskId : undefined,
    centerTaskUrl: typeof b?.centerTaskUrl === 'string' ? b.centerTaskUrl : undefined,
    source: ['manual', 'suggestion', 'gitlab', 'center', 'import'].includes(String(b?.source)) ? b.source : undefined,
    category: typeof b?.category === 'string' ? b.category : undefined,
    pinned: typeof b?.pinned === 'boolean' ? b.pinned : undefined,
    snoozedUntil: b?.snoozedUntil === null ? null : b?.snoozedUntil !== undefined && Number.isFinite(Number(b.snoozedUntil)) ? Number(b.snoozedUntil) : undefined,
    archivedAt: b?.archivedAt === null ? null : b?.archivedAt !== undefined && Number.isFinite(Number(b.archivedAt)) ? Number(b.archivedAt) : undefined,
    parentTaskId: b?.parentTaskId === null ? null : typeof b?.parentTaskId === 'string' ? b.parentTaskId : undefined,
    checklist: Array.isArray(b?.checklist)
      ? b.checklist
          .filter((x: any) => x && typeof x.text === 'string' && x.text.trim())
          .map((x: any, i: number) => ({ id: String(x.id ?? `ci_${Date.now().toString(36)}_${i}`), text: String(x.text).trim(), done: !!x.done }))
      : undefined,
    workspaceMode: b?.workspaceMode === 'worktree' || b?.workspaceMode === 'shared' ? b.workspaceMode : undefined,
    repoDir: typeof b?.repoDir === 'string' ? b.repoDir : undefined,
    worktreePath: typeof b?.worktreePath === 'string' ? b.worktreePath : undefined,
    baseBranch: typeof b?.baseBranch === 'string' ? b.baseBranch : undefined,
    branchName: typeof b?.branchName === 'string' ? b.branchName : undefined,
    baseCommit: typeof b?.baseCommit === 'string' ? b.baseCommit : undefined,
  });
  const task = getTask(id);
  // 任务状态流转自动沉淀为智能体效能反馈（完成=采纳，重新打开=返工，取消=未采纳）
  if (task && task.assigneeId && task.status !== before.status) {
    if (before.status !== 'done' && task.status === 'done') {
      addAgentFeedback({ agentId: task.assigneeId, rating: 'adopt', source: 'task', taskId: task.id, conversationId: task.conversationId ?? '', note: `任务完成：${task.title}` });
    } else if (before.status === 'done' && task.status !== 'done') {
      addAgentFeedback({ agentId: task.assigneeId, rating: 'rework', source: 'task', taskId: task.id, conversationId: task.conversationId ?? '', note: `任务被重新打开：${task.title}` });
    } else if (before.status !== 'canceled' && task.status === 'canceled') {
      addAgentFeedback({ agentId: task.assigneeId, rating: 'reject', source: 'task', taskId: task.id, conversationId: task.conversationId ?? '', note: `任务被取消：${task.title}` });
    }
  }
  broadcast('task', task, task?.conversationId ?? undefined);
  return c.json({ data: task });
});

app.delete('/api/tasks/:id', (c) => {
  const id = c.req.param('id');
  if (!getTask(id)) return c.json({ error: 'task not found' }, 404);
  deleteTask(id);
  return c.json({ ok: true });
});

/* ---------- 实验室：智能体做梦（记忆去噪 / 去重 / 摘要 → 梦境） ---------- */
const dreamCache = new Map<string, { at: number; lines: string[] }>();

app.post('/api/lab/dream', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim();
  const role = String(b?.role ?? '').trim();
  if (!name) return c.json({ error: 'name required' }, 400);

  const hit = dreamCache.get(name);
  if (hit && Date.now() - hit.at < 5 * 60_000) return c.json({ data: { lines: hit.lines, cached: true } });

  // 1) 取这个智能体最近参与过的会话消息
  const convs = listConversations().filter((cv) =>
    cv.members.some((m) => m.memberType === 'agent' && (m.name === name || m.memberId === name)),
  );
  const raw: string[] = [];
  for (const cv of convs.slice(0, 4)) {
    for (const m of listMessages(cv.id, 40)) {
      if (m.authorType === 'system') continue;
      if (m.status === 'error') continue;
      raw.push(`${m.authorName ?? '成员'}: ${m.text}`);
    }
  }

  // 2) 去噪 + 去重 + 截断（只留最近一小段做摘要素材）
  const seen = new Set<string>();
  const memory: string[] = [];
  for (const line of raw) {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t.length < 8) continue;
    if (/^(system|工具|执行|思考)[:：]/.test(t)) continue;
    const key = t.slice(0, 40);
    if (seen.has(key)) continue;
    seen.add(key);
    memory.push(t.slice(0, 160));
  }
  const digest = memory.slice(-12);

  // 3) 让模型做摘要并编 3 句梦
  const model = getDefaultModel();
  const fallback = role.includes('测试')
    ? ['梦见所有用例一次通过', '醒来发现只是做梦', '还是得手动点一遍']
    : ['梦见任务自己干完了', '醒来发现进度条没动', '只好接着干'];
  const cfg = model && model.baseUrl && model.apiKey ? toConfig(model) : null;
  if (!cfg) return c.json({ data: { lines: fallback, memory: digest.length } });

  try {
    const raw = await completeChat(cfg, [
      {
        role: 'system',
        content:
          '你在给一个 AI 智能体生成"休息时做的梦"。先在心里对它最近的记忆做去噪、去重、摘要，再据此编 3 句很短的梦。每句不超过 18 个汉字，有画面感，必须和它的岗位或最近做的事有关，不要解释、不要客套。只输出 JSON 数组，例如 ["...","...","..."]。',
      },
      {
        role: 'user',
        content: `智能体：${name}${role ? `（${role}）` : ''}\n最近的记忆（已粗筛，仍可能有噪声）：\n${digest.length ? digest.join('\n') : '（最近没有留下什么记录）'}`,
      },
    ], { temperature: 0.9, maxTokens: 200, label: '智能体梦境' });
    let text = String(raw ?? '').trim();
    text = text.replace(/```json|```/gi, '').trim();
    let lines: string[] = [];
    const mArr = text.match(/\[[\s\S]*\]/);
    if (mArr) {
      try {
        const arr = JSON.parse(mArr[0]);
        if (Array.isArray(arr)) lines = arr.map((x) => String(x)).filter(Boolean).slice(0, 4);
      } catch { /* 解析失败用换行切 */ }
    }
    if (!lines.length) lines = text.split(/\n+/).map((x) => x.replace(/^[-*\d.\s]+/, '').trim()).filter(Boolean).slice(0, 4);
    if (!lines.length) lines = fallback;
    dreamCache.set(name, { at: Date.now(), lines });
    return c.json({ data: { lines, memory: digest.length } });
  } catch {
    return c.json({ data: { lines: fallback, memory: digest.length } });
  }
});

/* ---------- 会话 ---------- */

app.get('/api/conversations', (c) => c.json({ data: listConversations() }));

app.post('/api/conversations', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const title = String(b?.title ?? '').trim();
  const memberIds = Array.isArray(b?.memberIds) ? b.memberIds.map((s: unknown) => String(s)) : [];
  if (!title || memberIds.length < 2) return c.json({ error: 'title and at least 2 members required' }, 400);
  const discussionMode = b?.discussionMode === 'free' ? 'free' : 'workflow';
  const conv = createGroup(title, memberIds, discussionMode);
  // 让每个智能体各打一句招呼（自我介绍），新建群时也自动发生
  for (const agentId of memberIds) {
    void sendJoinEvent(conv.id, 'agent', agentId);
  }
  // 自由讨论模式不生成聊天逻辑图；工作流模式自动生成（前端可以传自己改过的）
  let checked: { ok: boolean; errors: string[] } = { ok: true, errors: [] };
  if (discussionMode === 'workflow') {
    const graph: GroupWorkflow = b?.workflow && Array.isArray(b.workflow.nodes)
      ? b.workflow
      : generateWorkflow({ memberIds, title, withHuman: true });
    checked = validateWorkflow(graph);
    if (checked.ok) saveWorkflow(conv.id, graph);
  }
  return c.json({ data: conv, workflow: checked.ok ? getWorkflow(conv.id) : null, workflowErrors: checked.errors }, 201);
});

app.post('/api/conversations/dm', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const humanId = String(b?.humanId ?? '');
  if (humanId) {
    if (!getHuman(humanId)) return c.json({ error: 'human not found' }, 404);
    return c.json({ data: ensureHumanDm(humanId) });
  }
  const agentId = String(b?.agentId ?? '');
  if (!getAgent(agentId)) return c.json({ error: 'agent not found' }, 404);
  return c.json({ data: ensureDm(agentId) });
});

/* ---------- 智能体分身：同一智能体的多个独立会话 ---------- */

app.get('/api/agents/:id/clones', (c) => {
  const id = c.req.param('id');
  if (!getAgent(id)) return c.json({ error: '智能体不存在' }, 404);
  return c.json({ data: listAgentClones(id) });
});

/** 给智能体新建一个或多个分身会话（各自独立引擎会话与工作区），返回新建的分身会话 */
app.post('/api/agents/:id/clones', async (c) => {
  const agentId = c.req.param('id');
  const agent = getAgent(agentId);
  if (!agent) return c.json({ error: '智能体不存在' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const count = Math.max(1, Math.min(Number(b?.count) || 1, 16));
  const clones = Array.from({ length: count }, () => createAgentClone(agentId));
  for (const cl of clones) broadcast('conversations', cl);
  return c.json({ data: { agentId, agentName: agent.name, clones } }, 201);
});

app.get('/api/conversations/:id', (c) => {
  const conv = getConversation(c.req.param('id'));
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: conv });
});

app.patch('/api/conversations/:id', async (c) => {
  const id = c.req.param('id');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  updateConversation(id, {
    title: typeof b?.title === 'string' ? b.title.trim() : undefined,
    pinned: typeof b?.pinned === 'boolean' ? b.pinned : undefined,
    muted: typeof b?.muted === 'boolean' ? b.muted : undefined,
    modelId: b?.modelId === null ? null : typeof b?.modelId === 'string' ? b.modelId : undefined,
    autoReply: typeof b?.autoReply === 'boolean' ? b.autoReply : undefined,
    supModel: b?.supModel === null ? null : typeof b?.supModel === 'string' ? b.supModel : undefined,
    maxTurns: typeof b?.maxTurns === 'number' ? b.maxTurns : undefined,
    discussionMode: b?.discussionMode === 'free' || b?.discussionMode === 'workflow' ? b.discussionMode : undefined,
    permissionMode: ['supervised', 'auto-edit', 'full'].includes(String(b?.permissionMode))
      ? (String(b.permissionMode) as 'supervised' | 'auto-edit' | 'full')
      : undefined,
    maxHumans: b?.maxHumans !== undefined && Number.isFinite(Number(b.maxHumans))
      ? Math.max(0, Math.min(200, Math.round(Number(b.maxHumans))))
      : undefined,
  });
  return c.json({ data: getConversation(id) });
});

/** 对话回退：保留指定消息及之前的内容，之后全部删除并重置执行会话上下文 */
app.post('/api/conversations/:id/rewind', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const messageId = String(b?.messageId ?? '').trim();
  if (!messageId) return c.json({ error: 'messageId required' }, 400);
  const exists = listMessages(id, 100000).some((m) => m.id === messageId);
  if (!exists) return c.json({ error: 'message not found' }, 404);
  const result = rewindMessages(id, messageId);
  if (!result) return c.json({ error: 'rewind failed' }, 400);
  clearAgentSessions(id);
  for (const m of conv.members) {
    if (m.memberType === 'agent') {
      try { await resetSession(id, m.memberId); } catch { /* ignore */ }
    }
  }
  broadcast('conversations', getConversation(id));
  return c.json({ data: { ...result, messages: listMessages(id, 2000) } });
});

app.delete('/api/conversations/:id', (c) => {
  const id = c.req.param('id');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  deleteConversation(id);
  clearAgentSessions(id);
  deleteWorkflow(id);
  return c.json({ ok: true });
});

app.post('/api/conversations/:id/members', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const b = await c.req.json().catch(() => ({} as any));
  const agentId = String(b?.agentId ?? '');
  const agent = getAgent(agentId);
  if (!agent) return c.json({ error: 'agent not found' }, 404);
  const user = c.req.header('x-sbot-user') ?? '';
  if (agent.visibility === 'private' && agent.ownerId && agent.ownerId !== user) {
    return c.json({ error: '这是别人创建的智能体，只有创建者能拉进群' }, 403);
  }
  if (conv.members.some((m) => m.memberId === agentId)) return c.json({ data: conv });
  if (conv.type === 'group' && conv.members.filter((m) => m.memberType === 'agent').length >= 6) {
    return c.json({ error: '群聊最多 6 个智能体' }, 400);
  }

  addMember(id, agentId);
  addMessage({
    conversationId: id,
    authorType: 'system',
    authorId: null,
    role: 'system',
    text: `${agent.name} 加入了群聊`,
  });
  void sendJoinEvent(id, 'agent', agentId);
  return c.json({ data: getConversation(id) });
});

app.post('/api/conversations/:id/humans', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const b = await c.req.json().catch(() => ({} as any));
  const name = String(b?.name ?? '').trim();
  if (!name) return c.json({ error: 'name required' }, 400);
  const human = upsertHuman({ name, role: String(b?.role ?? '') });
  if (conv.members.some((m) => m.memberId === human.id)) return c.json({ data: conv });
  const maxHumans = conv.maxHumans ?? 10;
  const humanCount = conv.members.filter((m) => m.memberType === 'human').length;
  if (maxHumans > 0 && humanCount >= maxHumans) {
    return c.json({ error: `群聊真人已达上限（最多 ${maxHumans} 人）` }, 400);
  }

  addMember(id, human.id, 'human');
  addMessage({
    conversationId: id,
    authorType: 'system',
    authorId: null,
    role: 'system',
    text: `${human.name} 加入了群聊`,
  });
  void sendJoinEvent(id, 'human', human.id);
  return c.json({ data: getConversation(id) });
});

app.get('/api/conversations/:id/workflow', (c) => {
  const id = c.req.param('id');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: getWorkflow(id) });
});

app.put('/api/conversations/:id/workflow', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const graph = b?.graph ?? b;
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    return c.json({ error: 'invalid workflow' }, 400);
  }
  const checked = validateWorkflow(graph);
  if (!checked.ok) return c.json({ error: checked.errors.join('；'), errors: checked.errors }, 400);
  const memberIds = new Set(conv.members.filter((m) => m.memberType === 'agent').map((m) => m.memberId));
  const outsider = graph.nodes.find((n: any) => n.type === 'agent' && n.agentId && !memberIds.has(n.agentId));
  if (outsider) return c.json({ error: `节点「${outsider.label}」绑定的智能体不在这个群里` }, 400);
  return c.json({ data: saveWorkflow(id, graph) });
});

/** 重新按流程走：清除「已出结论」标记，下次发消息会再跑一遍聊天逻辑 */
app.post('/api/conversations/:id/workflow/restart', (c) => {
  const id = c.req.param('id');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  setWorkflowDone(id, false);
  return c.json({ ok: true });
});

app.post('/api/conversations/:id/workflow/generate', (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  const graph = generateWorkflow({
    memberIds: conv.members.filter((m) => m.memberType === 'agent').map((m) => m.memberId),
    title: conv.title,
    withHuman: true,
  });
  return c.json({ data: saveWorkflow(id, graph) });
});

app.post('/api/workflows/preview', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const memberIds = Array.isArray(b?.memberIds) ? b.memberIds.map((x: unknown) => String(x)) : [];
  if (!memberIds.length) return c.json({ error: 'memberIds required' }, 400);
  const graph = generateWorkflow({
    memberIds,
    title: String(b?.title ?? ''),
    withHuman: b?.withHuman !== false,
  });
  return c.json({ data: graph });
});

app.post('/api/workflows/coach', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const agentIds = (Array.isArray(b?.agentIds) ? b.agentIds : Array.isArray(b?.memberIds) ? b.memberIds : [])
    .map((x: unknown) => String(x));
  const hintIds = Array.isArray(b?.memberIds) ? b.memberIds.map((x: unknown) => String(x)) : [];
  const agents = agentIds.map((id: string) => getAgent(id)).filter(Boolean) as Array<NonNullable<ReturnType<typeof getAgent>>>;
  if (!agents.length) return c.json({ error: 'agentIds required' }, 400);
  const text = String(b?.text ?? '').trim();
  if (!text) return c.json({ error: 'text required' }, 400);
  const history = Array.isArray(b?.messages)
    ? b.messages
        .filter((m: any) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .slice(-10)
        .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 2000) }))
    : [];

  const fallback = () => ({
    status: 'ready' as const,
    reply: '没配置模型，我先按角色生成一版聊天逻辑，你可以再看图调整。',
    graph: generateWorkflow({ memberIds: hintIds.length ? hintIds : agentIds, withHuman: true }),
    memberIds: hintIds.length ? hintIds : agentIds,
  });

  const cfg = toConfig(getDefaultModel());
  if (!cfg?.apiKey) return c.json({ data: fallback() });

  const roster = agents
    .map((a) => `- ${a.id} / ${a.name} / ${a.role}${a.skills?.length ? ` / 擅长：${a.skills.join('、')}` : ''}`)
    .join('\n');
  const hintNames = hintIds
    .map((id: string) => agents.find((a) => a.id === id)?.name)
    .filter(Boolean)
    .join('、');

  const system = [
    '你是 S-BOT 的群聊流程设计师，负责把用户用自然语言描述的聊天流程变成一张可执行的流程图。',
    '',
    '可用智能体（只能使用这些 id）：',
    roster,
    hintNames ? `\n用户已经勾选的智能体（可参考，也可以按需求增删）：${hintNames}` : '',
    '',
    '图结构：',
    '{"nodes":[{"id":"start","type":"start","label":"开始"},{"id":"a1","type":"agent","label":"出方案","agentId":"上面的id","prompt":"这一步要做什么","producesVerdict":false},{"id":"h1","type":"human","label":"真人确认"},{"id":"end","type":"end","label":"结束"}],"edges":[{"id":"e1","from":"start","to":"a1","when":"always"},{"id":"e2","from":"a1","to":"h1","when":"pass"}],"maxLoops":3}',
    '',
    '规则：',
    '1. 必须有一个 start 和一个 end，所有节点从 start 可达。',
    '2. 智能体节点必须绑定上面列表里的 agentId。',
    '3. 评审节点把 producesVerdict 设为 true；走 pass / changes 两条边；修订回路的边加 maxLoops: 2。',
    '4. 除非用户明确说不要，最后加一个 human 真人确认节点。',
    '5. 如果用户要求评审不通过要修订，必须单独加一个 agent 修订节点，并加 review→revise（when=changes）和 revise→review（when=always, maxLoops=2）两条边。',
    '6. 不要发明智能体，不要用群外的 id。',
    '7. 如果用户没有指定成员，根据需求从列表里推荐最合适的成员；ready 时除了 graph，还要输出 memberIds（这些成员用到的 id 数组）。',
    '8. 支持两种额外节点：',
    '   - 并行节点 type=parallel：让多个智能体同时开工。结构 {"id":"p1","type":"parallel","label":"并行实施","children":[{"id":"c1","agentId":"id","label":"前端开发","prompt":"做什么"},{"id":"c2","agentId":"id","label":"后端开发","prompt":"做什么"}]}。',
    '   - 验收节点 type=accept：读产物文件给通过/打回。结构 {"id":"ac1","type":"accept","label":"验收产物","agentId":"id","prompt":"验收要求"}，其后接 pass（通过）和 changes（要改）两条边。',
    '9. 用户说「前端/后端/设计并行实施」「分工实施」「验收」这类需求时，用 parallel + accept 节点表达。',
    '',
    '对话规则：',
    '- 信息不足（谁先做、要不要评审、改几轮、要不要真人确认、要哪些成员）时，只问一个最关键的问题，status 用 question。',
    '- 信息够了，先用一句话复述你的理解（包括你选了哪些成员），并问用户是否确认，status 用 question，reply 里要出现「确认」。',
    '- 只有用户明确确认后，才输出 status=ready、graph 和 memberIds。',
    '',
    '只输出 JSON，格式：{"status":"question" 或 "ready","reply":"给用户看的话","graph":{...},"memberIds":["id"]}。status 为 question 时不要输出 graph 和 memberIds。',
  ].join('\n');

  try {
    const reply = await completeChat(
      cfg,
      [{ role: 'system', content: system }, ...history, { role: 'user', content: text }],
      { temperature: 0.2, maxTokens: 4000 },
    );
    const raw = reply.match(/\{[\s\S]*\}/);
    const json = raw ? JSON.parse(raw[0]) : null;
    if (!json || (json.status !== 'question' && json.status !== 'ready')) {
      return c.json({ data: { status: 'question', reply: reply.slice(0, 500) || '能再说一下你希望的顺序吗？' } });
    }

    const hasAssistant = history.some((m: any) => m.role === 'assistant');
    if (json.status === 'ready' && !hasAssistant) {
      return c.json({
        data: {
          status: 'question',
          reply: `${String(json.reply ?? '').trim() || '我按你的描述整理了一版流程。'} 你确认按这个生成流程图吗？`,
        },
      });
    }

    if (json.status === 'ready' && json.graph) {
      const graph = json.graph;
      const checked = validateWorkflow(graph);
      const memberSet = new Set(agents.map((a) => a.id));
      const outsiderIds = (n: any): string[] => {
        const ids = Array.isArray(n.agentIds) && n.agentIds.length ? n.agentIds : (n.agentId ? [n.agentId] : []);
        return ids.filter((id: string) => !memberSet.has(id));
      };
      const bad = Array.isArray(graph.nodes)
        ? graph.nodes.find((n: any) =>
            ((n.type === 'agent' || n.type === 'accept') && outsiderIds(n).length > 0) ||
            (n.type === 'parallel' && Array.isArray(n.children) && n.children.some((c: any) => outsiderIds(c).length > 0))
          )
        : true;

      const usedIds = Array.isArray(json.memberIds)
        ? json.memberIds.map((x: unknown) => String(x)).filter((id: string) => memberSet.has(id))
        : [];
      const finalIds = usedIds.length
        ? usedIds
        : Array.from(new Set((graph.nodes ?? []).filter((n: any) => n.type === 'agent').map((n: any) => n.agentId))).filter(Boolean);

      if (checked.ok && !bad) {
        return c.json({
          data: { status: 'ready', reply: String(json.reply ?? '已生成，打开流程图确认。'), graph, memberIds: finalIds },
        });
      }
      // 图不合法：退回一版确定性的，避免卡住
      const fb = generateWorkflow({ memberIds: hintIds.length ? hintIds : agentIds, withHuman: true });
      return c.json({
        data: {
          status: 'ready',
          reply: '模型生成的图有点问题，我先按角色生成一版，你在画布上再调。',
          graph: fb,
          memberIds: hintIds.length ? hintIds : agentIds,
        },
      });
    }

    return c.json({ data: { status: 'question', reply: String(json.reply ?? '再说一下你希望的流程？') } });
  } catch (e) {
    return c.json({ data: { status: 'question', reply: `我这边没理解好：${String((e as Error).message ?? e).slice(0, 120)}。能再说一下顺序吗？` } });
  }
});

app.post('/api/workflow/runs/:runId/approve', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const nodeId = String(b?.nodeId ?? '');
  const decision = ['pass', 'changes', 'reject'].includes(b?.decision) ? b.decision : 'pass';
  const ok = resolveWorkflowApproval(
    c.req.param('runId'),
    nodeId,
    decision === 'changes' || decision === 'reject' ? 'changes' : 'pass',
  );
  return c.json({ ok });
});

app.patch('/api/conversations/:id/members/:agentId', async (c) => {
  const id = c.req.param('id');
  const agentId = c.req.param('agentId');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  updateMember(id, agentId, {
    muted: typeof b?.muted === 'boolean' ? b.muted : undefined,
    activity: ['mention', 'interval', 'realtime'].includes(b?.activity) ? b.activity : undefined,
    intervalSecs: typeof b?.intervalSecs === 'number' ? b.intervalSecs : undefined,
  });
  return c.json({ data: getConversation(id) });
});

app.delete('/api/conversations/:id/members/:agentId', (c) => {
  const id = c.req.param('id');
  const agentId = c.req.param('agentId');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const agent = getAgent(agentId);
  const human = getHuman(agentId);
  removeMember(id, agentId);
  addMessage({
    conversationId: id,
    authorType: 'system',
    authorId: null,
    role: 'system',
    text: `${agent?.name ?? human?.name ?? '成员'} 被移出群聊`,
  });
  const fresh = getConversation(id);
  if (fresh && fresh.type === 'group') void p2pSyncMembers(fresh).catch(() => {});
  return c.json({ data: fresh });
});

app.get('/api/conversations/:id/messages', (c) => {
  const id = c.req.param('id');
  if (!getConversation(id)) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: listMessages(id, Number(c.req.query('limit') ?? 200)) });
});

/** 全局搜索：会话标题 + 所有消息正文（可按会话筛选） */
app.get('/api/search', (c) => {
  const q = String(c.req.query('q') ?? '').trim();
  const conversationId = String(c.req.query('conversationId') ?? '').trim() || null;
  const limit = Number(c.req.query('limit') ?? 40);
  if (!q) return c.json({ data: { query: '', conversations: [], messages: [] } });
  const r = searchAll(q, { conversationId, limit: Number.isFinite(limit) ? limit : 40 });
  return c.json({ data: { query: q, ...r } });
});

/* ---------- 开场白 ---------- */

const introCache = new Map<string, { sig: string; at: number; data: ChatIntro }>();

function customIntroQuestions(conv: Conversation): string[] {
  if (conv.type === 'dm') {
    const m = conv.members[0];
    const a = m ? getAgent(m.memberId) : null;
    return normalizeStarterQuestions(a?.starterQuestions ?? []);
  }
  const all = conv.members
    .filter((m) => m.memberType === 'agent')
    .flatMap((m) => getAgent(m.memberId)?.starterQuestions ?? []);
  return normalizeStarterQuestions(all);
}

function fallbackQuestions(conv: Conversation): string[] {
  const custom = customIntroQuestions(conv);
  if (custom.length) return custom;
  if (conv.type === 'dm') {
    const m = conv.members[0];
    const a = m ? getAgent(m.memberId) : null;
    if (m && !a) {
      return [`${m.name}，在吗？`, '这周有空一起过一下方案吗？', '有个事想听听你的意见'];
    }
    const skill = a?.skills?.[0] ?? a?.role ?? '这件事';
    return [
      `${a?.name ?? '你'}，帮我${skill}这件事`,
      '这事你会先从哪里下手？',
      '有什么坑要提前避开？',
    ];
  }
  return ['一起评审一下这周的方案', '各自说一个最大的风险', '给一个能落地的下一步'];
}

function buildGreeting(conv: Conversation): string {
  if (conv.type === 'dm') {
    const m = conv.members[0];
    const a = m ? getAgent(m.memberId) : null;
    if (m && !a) {
      return `这是你和${m.name}${m.role ? `（${m.role}）` : ''}的私聊。直接说事就行。`;
    }
    if (a?.greeting?.trim()) return a.greeting.trim().slice(0, 1000);
    const name = a?.name ?? m?.name ?? '未知';
    const role = a?.role ?? m?.role ?? '';
    const skills = (a?.skills ?? []).slice(0, 3);
    const desc = (a?.description ?? '').trim().replace(/[。.]$/, '');
    const cap = desc || (skills.length ? `我能帮你${skills.join('、')}` : '我可以帮你一起把事推进');
    return `Hi，我是${name}${role ? `，${role}` : ''}。${cap}。有问题直接问我就行。`;
  }
  const names = conv.members.map((m) => `${m.name}（${m.role}）`).join('、');
  const skills = [...new Set(
    conv.members.flatMap((m) => (getAgent(m.memberId)?.skills ?? []).slice(0, 1)),
  )].slice(0, 4);
  const cap = skills.length ? `擅长${skills.join('、')}` : '能一起拆问题、给方案';
  return `Hi，我们是「${conv.title}」：${names}。${cap}。把一个具体目标丢进来，我们分头推进。`;
}

async function generateIntroQuestions(
  conv: Conversation,
  model: ReturnType<typeof getDefaultModel>,
): Promise<string[]> {
  const fallback = fallbackQuestions(conv);
  if (!model?.baseUrl || !model.apiKey) return fallback;

  const dmHuman = conv.type === 'dm' && !!conv.members[0] && !getAgent(conv.members[0]!.memberId);
  const who =
    conv.type === 'dm'
      ? (() => {
          const m = conv.members[0];
          const a = m ? getAgent(m.memberId) : null;
          const skills = (a?.skills ?? []).slice(0, 3).map((s) => `，擅长${s}`).join('');
          return a
            ? `${a.name}（${a.role}${skills}）`
            : `${m?.name ?? '同事'}（${m?.role ?? '同事'}，真人同事）`;
        })()
      : `群聊「${conv.title}」，成员：${conv.members.map((m) => `${m.name}（${m.role}）`).join('、')}`;

  const cfg = toConfig(model);
  if (!cfg) return fallback;
  try {
    const content = String(await completeChat(cfg, [
      {
        role: 'system',
        content:
          '你在为多智能体协作应用写开场推荐问题。站在用户角度，具体、口语、不要客套，每条不超过 18 个字。只输出 JSON 数组，例如 ["...","...","..."]。',
      },
      {
        role: 'user',
        content: `用户第一次${conv.type === 'dm' ? (dmHuman ? '和这个真人同事单聊' : '和这个智能体单聊') : '进入这个群聊'}：${who}。生成 3 条用户最可能发的问题或任务。`,
      },
    ], { temperature: 0.7, maxTokens: 220, label: '开场推荐问题' })).trim();
    const match = content.match(/\[[\s\S]*\]/);
    const arr = JSON.parse(match ? match[0] : content);
    if (Array.isArray(arr)) {
      const qs = arr
        .filter((x) => typeof x === 'string')
        .map((x) => String(x).trim().slice(0, 40))
        .filter(Boolean)
        .slice(0, 3);
      if (qs.length) return qs;
    }
  } catch {
    /* 模型不可用就用兜底问题 */
  }
  return fallback;
}

app.get('/api/conversations/:id/intro', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const sig = [
    conv.type,
    conv.title,
    ...conv.members.map((m) => {
      const a = getAgent(m.memberId);
      return [
        m.memberId, a?.name ?? '', a?.role ?? '', a?.description ?? '',
        (a?.skills ?? []).join(','), a?.greeting ?? '',
        normalizeStarterQuestions(a?.starterQuestions ?? []).join('|'),
      ].join(':');
    }),
  ].join('|');
  const hit = introCache.get(id);
  if (hit && hit.sig === sig && Date.now() - hit.at < 30 * 60 * 1000) {
    return c.json({ data: hit.data });
  }

  const customQuestions = customIntroQuestions(conv);
  const questions = customQuestions.length ? customQuestions : await generateIntroQuestions(conv, getDefaultModel());
  const data: ChatIntro = {
    kind: conv.type === 'dm' ? 'dm' : 'group',
    title: conv.title,
    greeting: buildGreeting(conv),
    suggestions: questions,
  };
  introCache.set(id, { sig, at: Date.now(), data });
  return c.json({ data });
});

/* ---------- 交接：导出 / 导入 ---------- */

app.get('/api/conversations/:id/export', (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const messages = listMessages(id, 5000)
    // 系统提示（建群、成员变动）不带上下文价值，不导出
    .filter((m) => m.authorType !== 'system')
    .map((m) => {
      const person = conv.members.find((x) => x.memberId === m.authorId);
      return {
        authorType: m.authorType,
        authorName: person?.name ?? m.authorName ?? (m.authorType === 'user' ? '未知' : null),
        authorColor: person?.color ?? m.authorColor ?? null,
        authorInitial: person?.initial ?? m.authorInitial ?? null,
        role: m.role,
        text: m.text,
        // 任务确认卡片引用的是旧群的任务 id，导出时去掉
        parts: Array.isArray(m.parts)
          ? m.parts.filter((p) => (p as { type?: string })?.type !== 'task-confirm')
          : [],
        status: m.status,
        createdAt: m.createdAt,
      };
    });

  const tasks = tasksForConversation(id).map((t) => ({
    title: t.title,
    description: t.description,
    priority: t.priority,
    status: t.status,
    creatorName: t.creatorName,
    createdAt: t.createdAt,
  }));

  return c.json({
    data: {
      kind: 's-bot-handoff',
      version: 1,
      exportedAt: Date.now(),
      conversation: {
        title: conv.title,
        type: conv.type,
        members: conv.members.map((m) => ({ name: m.name, role: m.role, color: m.color, initial: m.initial })),
      },
      messages,
      tasks,
    },
  });
});

app.post('/api/conversations/:id/import', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const pkg = await c.req.json().catch(() => null as any);
  if (!pkg || pkg.kind !== 's-bot-handoff' || !Array.isArray(pkg.messages)) {
    return c.json({ error: '不是有效的交接文件' }, 400);
  }

  const sourceTitle = String(pkg.conversation?.title ?? '另一个群聊');
  const incoming = pkg.messages
    .filter((m: any) => m && typeof m.text === 'string' && m.text.trim())
    .slice(0, 5000);

  let importedMessages = 0;
  for (const m of incoming) {
    addMessage({
      conversationId: id,
      authorType: m.authorType === 'user' ? 'user' : 'agent',
      authorId: null,
      authorName: m.authorName ? String(m.authorName) : null,
      authorColor: m.authorColor ? String(m.authorColor) : null,
      authorInitial: m.authorInitial ? String(m.authorInitial) : null,
      role: m.role === 'user' ? 'user' : 'assistant',
      text: String(m.text),
      parts: Array.isArray(m.parts) ? m.parts : [],
      status: 'done',
      createdAt: Number(m.createdAt) || Date.now(),
    });
    importedMessages++;
  }

  const allTasks = listTasks();
  const importedTitles = new Set<string>();
  let importedTasks = 0;
  for (const t of Array.isArray(pkg.tasks) ? pkg.tasks : []) {
    const title = String(t?.title ?? '').trim();
    if (!title || importedTitles.has(title)) continue;

    // 同名任务视为「接手」：从原来的群摘过来，而不是复制一份
    const same = allTasks.find((x) => x.title === title);
    if (same) {
      if (same.status !== 'done' && same.conversationId !== id) {
        updateTask(same.id, { conversationId: id, status: 'todo' });
        importedTasks++;
      }
      importedTitles.add(title);
      continue;
    }

    const task = createTask({
      title,
      description: String(t?.description ?? ''),
      conversationId: id,
      creatorName: String(t?.creatorName ?? '未知'),
      priority: ['high', 'mid', 'low'].includes(t?.priority) ? t.priority : 'mid',
    });
    // 旧群里已完成的保持完成；未完成 / 待确认的重新变成待办
    if (t?.status === 'done') updateTask(task.id, { status: 'done' });
    importedTitles.add(title);
    importedTasks++;
  }

  addMessage({
    conversationId: id,
    authorType: 'system',
    authorId: null,
    role: 'system',
    text: `已从「${sourceTitle}」导入 ${importedMessages} 条聊天记录${importedTasks ? `、${importedTasks} 个任务` : ''}`,
  });

  return c.json({ data: { importedMessages, importedTasks } });
});

/* ---------- 发言 ---------- */

/** 群聊第一个议题：让模型判断它是不是一个任务，并绑定到群里 */
async function inferTaskFromTopic(
  conversationId: string,
  text: string,
  creatorName: string,
): Promise<ReturnType<typeof createTask> | null> {
  const trimmed = text.trim();
  if (trimmed.length < 10) return null;
  const fallback = () => {
    const title = trimmed.split(/\r?\n/)[0]!.trim().slice(0, 40);
    return title ? createTask({ title, description: '', conversationId, creatorName, priority: 'mid' }) : null;
  };

  const cfg = toConfig(getDefaultModel());
  if (!cfg?.apiKey) {
    const t = fallback();
    if (t) broadcast('task', t, conversationId);
    return t;
  }

  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content:
            '判断用户这句话是不是一个可以交给团队做的任务。如果是，总结成一句标题（不超过 20 字）和一句描述。只输出 JSON：{"is_task":true,"title":"...","description":"...","priority":"high|mid|low"}。寒暄、单纯提问、确认类不算任务，is_task 为 false，其余字段留空。',
        },
        { role: 'user', content: trimmed.slice(0, 1500) },
      ],
      { temperature: 0, maxTokens: 160 },
    );
    const raw = reply.match(/\{[\s\S]*\}/);
    const json = raw ? JSON.parse(raw[0]) : null;
    if (!json?.is_task) return null;
    const title = String(json.title ?? '').trim().slice(0, 60);
    if (!title) return null;
    const priority = ['high', 'mid', 'low'].includes(json.priority) ? json.priority : 'mid';
    const task = createTask({
      title,
      description: String(json.description ?? '').slice(0, 500),
      conversationId,
      creatorName,
      priority,
    });
    broadcast('task', task, conversationId);
    return task;
  } catch {
    const t = fallback();
    if (t) broadcast('task', t, conversationId);
    return t;
  }
}

async function judgeTaskDone(task: { id: string; title: string; conversationId: string | null; createdAt: number }, model: ReturnType<typeof getDefaultModel>): Promise<boolean> {  if (!task.conversationId) return false;
  const recent = listMessages(task.conversationId, 50).filter(
    (m) => m.createdAt >= task.createdAt && m.authorType === 'agent',
  );
  if (!recent.length) return false;

  const cfg = model && model.baseUrl && model.apiKey ? toConfig(model) : null;
  if (cfg) {
    try {
      const content = String(await completeChat(cfg, [
        { role: 'system', content: '判断群聊是否已经把任务完成。只回答 DONE 或 TODO。' },
        {
          role: 'user',
          content: `任务：${task.title}\n最近讨论：\n${recent.map((m) => m.text).join('\n').slice(0, 2000)}`,
        },
      ], { temperature: 0, maxTokens: 6, label: '任务完成判定' }));
      if (/DONE/i.test(content)) return true;
      if (/TODO/i.test(content)) return false;
    } catch {
      /* 判断失败走兜底 */
    }
  }
  // mock 模式兜底：任务创建后已有至少两条智能体发言，视为可确认
  return recent.length >= 2;
}

function pickTargets(conv: Conversation, text: string): string[] {
  const agents = conv.members.filter((m) => m.memberType === 'agent' && !m.muted);
  if (!agents.length) return [];

  const mentions = [...text.matchAll(/@([^\s@，,。.！!？?]+)/g)].map((m) => m[1]!);
  if (mentions.length) {
    const hit = agents.filter((a) => mentions.some((n) => nameMatches(a.name, n)));
    if (hit.length) return hit.map((a) => a.memberId);
  }
  if (!conv.autoReply) return [];

  // 单聊：只有一个智能体，永远让它回
  if (conv.type === 'dm') return agents.slice(0, 1).map((a) => a.memberId);

  // 自由讨论：按「活跃度」决定谁回（去中心化，不再用 LLM 当主持人）
  // - mention（仅@）：只有被 @ 才回，这里没 @ 就跳过
  // - interval（间隔）：冷却窗口内已经回过的就跳过，避免回声
  // - realtime（实时）：每条都回
  const now = Date.now();
  return agents
    .filter((a) => {
      if (a.activity === 'mention') return false;
      if (a.activity === 'interval') {
        const last = lastAgentMessageAt(conv.id, a.memberId);
        return !last || now - last > a.intervalSecs * 1000;
      }
      return true;
    })
    .map((a) => a.memberId);
}

/** 判断这一轮智能体发言里是否存在明确意见冲突 */
async function detectDisagreement(
  conv: Conversation,
  messages: Array<{ text: string; authorType: string; authorId: string | null; authorName?: string | null }>,
  model: ReturnType<typeof getDefaultModel>,
): Promise<boolean> {
  const joined = messages.map((m) => m.text).join('\n').slice(0, 3000);
  if (!joined.trim()) return false;

  const cfg = toConfig(model);
  if (!cfg?.apiKey) {
    return /(不同意|反对|不建议|不行|来不及|有冲突|我保留)/.test(joined);
  }
  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content: '判断下面多个智能体的发言是否存在明确意见冲突（方案、优先级或判断互相矛盾），只是补充细节不算。只回答 CONFLICT 或 CONSISTENT。',
        },
        { role: 'user', content: joined },
      ],
      { temperature: 0, maxTokens: 8 },
    );
    return /CONFLICT/i.test(reply);
  } catch {
    return false;
  }
}

async function summarizeDisagreement(
  conv: Conversation,
  messages: Array<{ text: string; authorType: string; authorId: string | null; authorName?: string | null }>,
  model: ReturnType<typeof getDefaultModel>,
): Promise<string> {
  const fallback = '目前智能体之间的意见有分歧，请你们拍板。';
  const cfg = toConfig(model);
  if (!cfg?.apiKey) return fallback;
  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content: '用一句中文概括这些智能体发言里的主要分歧，不超过 60 字，不要评价谁对谁错，只输出这句话。',
        },
        {
          role: 'user',
          content: messages.map((m) => `${senderName(conv, m as any)}：${m.text}`).join('\n').slice(0, 3000),
        },
      ],
      { temperature: 0.2, maxTokens: 100 },
    );
    if (reply.trim()) return reply.trim().slice(0, 160);
  } catch {
    /* 用兜底 */
  }
  return fallback;
}

/** 意见冲突时，@ 群里所有真人来拍板 */
async function askAllHumansOnConflict(
  conv: Conversation,
  messages: Array<{ text: string; authorType: string; authorId: string | null; authorName?: string | null }>,
  model: ReturnType<typeof getDefaultModel>,
): Promise<void> {
  if (conv.type !== 'group' || messages.length < 2) return;
  const humans = conv.members.filter((m) => m.memberType === 'human');
  if (!humans.length) return;
  if (!(await detectDisagreement(conv, messages, model))) return;

  const summary = await summarizeDisagreement(conv, messages, model);
  const mentions = humans.map((h) => `@${h.name}`).join(' ');
  const authorId = messages[messages.length - 1]?.authorId
    ?? conv.members.find((m) => m.memberType === 'agent')?.memberId;
  if (!authorId) return;

  addMessage({
    conversationId: conv.id,
    authorType: 'agent',
    authorId,
    role: 'assistant',
    text: `${mentions} ${summary}`,
  });
  for (const h of humans) {
    const human = getHuman(h.memberId);
    if (human?.simulated) void scheduleSimulatedReply(conv.id, human.id, Date.now());
  }
}

/** 多轮讨论后由主持人智能体给结论；有冲突时 @ 所有真人 */
async function postDiscussionConclusion(
  conv: Conversation,
  messages: Array<{ text: string; authorType: string; authorId: string | null; authorName?: string | null }>,
  model: ReturnType<typeof getDefaultModel>,
): Promise<void> {
  if (conv.type !== 'group' || messages.length < 2) return;
  const agents = conv.members.filter((m) => m.memberType === 'agent' && !m.muted);
  // 主持人优先选本机智能体：远端影子成员没有 systemPrompt / 模型配置
  const localAgents = agents.filter((a) => !a.memberId.startsWith('p_'));
  const leadPool = localAgents.length ? localAgents : agents;
  const leadMember = leadPool.find((a) => /产品|评审|主持|架构/.test(`${a.name} ${a.role}`)) ?? leadPool[0];
  const lead = leadMember ? getAgent(leadMember.memberId) : null;
  if (!lead) return;

  const humans = conv.members.filter((m) => m.memberType === 'human');
  const hasConflict = await detectDisagreement(conv, messages, model);
  const mentions = hasConflict && humans.length ? humans.map((h) => `@${h.name}`).join(' ') : '';
  const context = messages.slice(-12).map((m) => `${senderName(conv, m as any)}：${m.text}`).join('\n').slice(0, 5000);

  const fallbackLines = [
    '📌 讨论结论',
    '',
    '核心共识',
    ...messages.slice(-3).map((m) => `• ${m.text.replace(/\s+/g, ' ').slice(0, 100)}`),
    '',
    '下一步',
    '• 先把上面共识落成一条可执行待办，再继续验证。',
  ];
  if (hasConflict) fallbackLines.push('', '目前还有分歧，需要真人拍板。');
  const fallback = fallbackLines.join('\n');

  const cfg = toConfig(model);
  let text = fallback;
  if (cfg?.apiKey) {
    try {
      const reply = await completeChat(
        cfg,
        [
          {
            role: 'system',
            content: [
              `你是${lead.name}，${lead.role}，现在是这场群聊讨论的主持人。`,
              '请基于大家的发言给出最终结论，不要重复每个人说过的话。',
              '结构：第一行「📌 讨论结论」，然后分「核心共识」「仍存在的分歧」「建议下一步」三段，用 • 列表；最后说明需要谁拍板。',
              '不要用 Markdown 的 #、**、表格；总字数 280 字以内，语气明确。',
              lead.systemPrompt,
            ].join('\n'),
          },
          { role: 'user', content: `群聊发言：\n${context}` },
        ],
        { temperature: 0.35, maxTokens: 500 },
      );
      if (reply.trim()) text = reply.trim();
    } catch {
      /* 用兜底 */
    }
  }

  if (hasConflict && mentions && !text.includes('@')) {
    text += `\n\n${mentions} 目前还有分歧，请你们拍板。`;
  }

  const conclusion = addMessage({
    conversationId: conv.id,
    authorType: 'agent',
    authorId: lead.id,
    role: 'assistant',
    text,
    parts: [{ type: 'discussion-conclusion' }],
  });
  // P2P 群：结论也同步给远端客户端
  void forwardGroupMessage(conv, conclusion);

  if (hasConflict) {
    for (const h of humans) {
      const human = getHuman(h.memberId);
      if (human?.simulated) void scheduleSimulatedReply(conv.id, human.id, Date.now());
    }
  }
}

/** 名字匹配：忽略空格/大小写，避免模型把「MySQL 助手」写成「MySQL助手」导致 @ 不到人 */
function nameMatches(name: string, mention: string): boolean {
  const a = name.replace(/\s+/g, '').toLowerCase();
  const b = mention.replace(/\s+/g, '').toLowerCase();
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

/** 找出这条发言里 @ 到的真人成员 */
function humansMentioned(text: string, conv: Conversation): Member[] {
  const mentions = [...text.matchAll(/@([^\s@，,。.！!？?]+)/g)].map((m) => m[1]!);
  if (!mentions.length) return [];
  return conv.members.filter(
    (m) => m.memberType === 'human' && mentions.some((n) => nameMatches(m.name, n)),
  );
}

/** 智能体发言里 @ 的其他智能体（用于「@ 交接 → 被 @ 的人接着跑」） */
function agentsMentioned(text: string, conv: Conversation): Member[] {
  const mentions = [...text.matchAll(/@([^\s@，,。.！!？?]+)/g)].map((m) => m[1]!);
  if (!mentions.length) return [];
  return conv.members.filter(
    (m) => m.memberType === 'agent' && !m.muted && mentions.some((n) => nameMatches(m.name, n)),
  );
}

/**
 * 软等待：智能体 @ 真人后暂停，等真人回复、手动继续/跳过，或者 60 秒超时。
 * 同一个 run 只允许一个等待。
 */
const HUMAN_WAIT_SECONDS = 60;

interface HumanWaitEntry {
  runId: string;
  conversationId: string;
  humanId: string;
  /** 等待对象的成员快照：真人在 humans 表里临时找不到时仍能正常以他的身份回复 */
  name: string;
  role: string;
  color: string;
  initial: string;
  resolve: (decision: HumanWaitDecision) => void;
}

type HumanWaitDecision = 'continue' | 'skip' | 'reply' | 'timeout';

const humanWaits = new Map<string, HumanWaitEntry>();

function resolveHumanWait(runId: string, decision: HumanWaitDecision): boolean {
  const entry = humanWaits.get(runId);
  if (!entry) return false;
  entry.resolve(decision);
  return true;
}

function findHumanWaitForConversation(conversationId: string): HumanWaitEntry | null {
  for (const entry of humanWaits.values()) {
    if (entry.conversationId === conversationId) return entry;
  }
  return null;
}

function waitForHuman(
  runId: string,
  conversationId: string,
  human: Member,
  remaining: number,
): Promise<HumanWaitDecision> {
  return new Promise((resolve) => {
    let done = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (decision: HumanWaitDecision) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      bus.off('event', onMessage);
      humanWaits.delete(runId);
      broadcast('human.resume', {
        runId,
        conversationId,
        humanId: human.memberId,
        name: human.name,
        decision,
      });
      resolve(decision);
    };

    const onMessage = (event: unknown) => {
      const e = event as { type?: string; conversationId?: string; data?: { authorType?: string; authorId?: string } };
      if (e.type !== 'message' || e.conversationId !== conversationId) return;
      if (e.data?.authorType === 'human' && e.data.authorId === human.memberId) finish('reply');
    };

    timer = setTimeout(() => finish('timeout'), HUMAN_WAIT_SECONDS * 1000);
    humanWaits.set(runId, {
      runId,
      conversationId,
      humanId: human.memberId,
      name: human.name,
      role: human.role,
      color: human.color,
      initial: human.initial,
      resolve: finish,
    });
    bus.on('event', onMessage);

    broadcast('human.wait', {
      runId,
      conversationId,
      humanId: human.memberId,
      name: human.name,
      role: human.role,
      color: human.color,
      initial: human.initial,
      seconds: HUMAN_WAIT_SECONDS,
      remaining,
    });
  });
}

const SIM_REPLIES: Record<string, string[]> = {
  hu_sim_lina: [
    '增长这边可以。先按 10% 流量灰度，三天后看首日留存再决定要不要放量。',
    '我拍板：这周先小流量验证，别一次全量。指标口径我下午补一版。',
    '没问题，我拉一下上周的留存数据，明天评审时带上。',
  ],
  hu_sim_wang: [
    '后端没问题，接口两天能给。回滚开关我一起加上，避免上线后被动。',
    '我担心老接口兼容，建议先双写一周再切，风险可控一些。',
    '行，我先出个技术方案，明天评审前发群里。',
  ],
  hu_sim_chen: [
    '视觉这边我来跟。先出一版首页空状态和加载态，明天上午发群里看。',
    '我只有一个要求：文案别太长，按钮层级要清楚，不然用户还是不知道点哪。',
    '设计稿我今天下午更新，走查清单一起带上，避免开发阶段来回改。',
  ],
};

/** 模拟真人被 @ 后自动回一句，用来演示对话和软等待 */
async function scheduleSimulatedReply(conversationId: string, humanId: string, triggerAt: number): Promise<void> {
  const human = getHuman(humanId);
  if (!human?.simulated) return;

  setTimeout(async () => {
    const conv = getConversation(conversationId);
    if (!conv || !conv.members.some((m) => m.memberId === humanId)) return;

    const hasReplied = () =>
      listMessages(conversationId, 12).some(
        (m) => m.authorType === 'human' && m.authorId === humanId && m.createdAt >= triggerAt,
      );
    if (hasReplied()) return;

    const pool = SIM_REPLIES[humanId] ?? ['收到，我看一下。'];
    let text = pool[Math.floor(Math.random() * pool.length)] ?? pool[0]!;

    const cfg = toConfig(getDefaultModel());
    if (cfg?.baseUrl && cfg.apiKey) {
      try {
        const context = listMessages(conversationId, 8)
          .map((m) => `${senderName(conv, m)}：${m.text}`)
          .join('\n');
        const reply = await completeChat(
          cfg,
          [
            {
              role: 'system',
              content: `你是${human.name}，${human.role}，群里的真人同事。别人 @ 你时用 1~2 句中文口语回复，给出判断或下一步，不超过 80 字。不要自称 AI。`,
            },
            { role: 'user', content: `群聊「${conv.title}」最近的发言：\n${context}\n\n请回复。` },
          ],
          { temperature: 0.6, maxTokens: 160 },
        );
        if (reply.trim()) text = reply.trim();
      } catch {
        /* 模型不可用就用兜底话术 */
      }
    }

    if (hasReplied()) return;
    addMessage({
      conversationId,
      authorType: 'human',
      authorId: human.id,
      authorName: human.name,
      authorColor: human.color,
      authorInitial: human.initial,
      role: 'user',
      text,
    });
  }, 3500 + Math.floor(Math.random() * 1500));
}

/** 暂停剩余智能体发言，等待真人拍板 */
async function maybeWaitForHuman(
  runId: string,
  conv: Conversation,
  text: string,
  remaining: number,
): Promise<HumanWaitDecision | null> {
  const mentions = humansMentioned(text, conv);
  const first = mentions[0];
  if (!first) return null;

  for (const m of mentions) {
    const h = getHuman(m.memberId);
    if (h?.simulated) void scheduleSimulatedReply(conv.id, h.id, Date.now());
  }
  if (remaining <= 0) return null;
  return waitForHuman(runId, conv.id, first, remaining);
}

/** 群聊最近几条真实发言，用来生成“刚加入”的提问 */
function joinContext(conversationId: string, limit = 6) {
  return listMessages(conversationId, 30)
    .filter((m) => m.status === 'done' && m.authorType !== 'system' && (m.role === 'user' || m.role === 'assistant'))
    .slice(-limit);
}

async function buildJoinQuestion(
  conv: Conversation,
  kind: 'human' | 'agent',
  member: { name: string; role: string; skills?: string[] },
  asker: { name: string; role: string },
  context: { text: string }[],
): Promise<string> {
  const contextText = context.map((m) => m.text).join('\n').slice(0, 1200);
  const skills = (member.skills ?? []).slice(0, 3).join('、');

  const fallback = kind === 'human'
    ? context.length
      ? `@${member.name} 刚加入群聊。你先看下最近的讨论，从${member.role || '你的角度'}看，最大的风险或补充是什么？`
      : `@${member.name} 刚加入群聊，先说说你能帮上什么？`
    : context.length
      ? `@${member.name} 你擅长${skills || member.role}。结合刚才的讨论，从${member.skills?.[0] ?? member.role}角度给一个判断？`
      : `@${member.name} 你擅长${skills || member.role}，先介绍一下你能接手哪部分？`;

  const cfg = toConfig(getDefaultModel());
  if (!cfg?.baseUrl || !cfg.apiKey) return fallback;

  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content: [
            `你是${asker.name}，${asker.role}。`,
            `群聊里刚加入${kind === 'human' ? '一位真人同事' : '一位新智能体'}。`,
            kind === 'human'
              ? '结合最近讨论，用一句中文 @对方，问他对当前讨论的看法。'
              : '结合最近讨论，用一句中文 @对方，围绕他擅长的方向问一个具体问题。',
            '只输出这一句群聊消息，不超过 80 字，不要加引号和解释。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: `最近讨论：\n${contextText || '（还没有历史发言）'}\n\n新成员：${member.name}（${member.role}${skills ? `，擅长${skills}` : ''}）。`,
        },
      ],
      { temperature: 0.5, maxTokens: 160 },
    );
    const text = reply.trim().slice(0, 300);
    if (text) return text.includes(`@${member.name}`) ? text : `@${member.name} ${text}`;
  } catch {
    /* 模型失败就用模板 */
  }
  return fallback;
}

/** 把模型输出整理成适合聊天气泡显示的纯文本排版 */
function tidySummary(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 给刚加入的真人做一段带排版的上下文摘要，并在末尾请他发表看法 */
async function buildContextSummary(
  conv: Conversation,
  human: { name: string; role: string },
  asker: { name: string; role: string },
  context: Array<{ text: string; authorType: string; authorId: string | null; authorName?: string | null }>,
): Promise<string> {
  const names = conv.members.map((m) => `${m.name}${m.role ? `（${m.role}）` : ''}`).join('、');
  const recent = context.slice(-8);
  const contextText = recent
    .map((m) => `${senderName(conv, m as any)}：${m.text}`)
    .join('\n')
    .slice(0, 2400);

  const fallbackLines = [
    '📋 群聊上下文摘要',
    '',
    `群聊：${conv.title}`,
    `成员：${names}`,
    '',
  ];
  if (recent.length) {
    fallbackLines.push('最近在讨论');
    for (const m of recent.slice(-4)) {
      fallbackLines.push(`• ${senderName(conv, m as any)}：${m.text.replace(/\s+/g, ' ').slice(0, 90)}`);
    }
    fallbackLines.push('', '接下来');
    fallbackLines.push(`• 上面这些点里，哪些和你的工作直接相关？`);
  } else {
    fallbackLines.push('群里还没有历史发言。');
  }
  fallbackLines.push('', `@${human.name} 你先看下上面的上下文，从${human.role || '你的角度'}看，有什么风险或补充？`);
  const fallback = fallbackLines.join('\n');

  const cfg = toConfig(getDefaultModel());
  if (!cfg?.baseUrl || !cfg.apiKey) return fallback;

  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content: [
            `你是${asker.name}，${asker.role}。群聊「${conv.title}」刚加入真人同事 ${human.name}${human.role ? `（${human.role}）` : ''}。`,
            '请给 TA 写一段带排版的上下文摘要，让 TA 快速跟上，并在最后问 TA 的看法。',
            '格式要求：',
            '1. 第一行固定是：📋 群聊上下文摘要',
            '2. 依次写「最近在讨论」「已经对齐」「还需要确认」三段，没有内容的段可以省略',
            '3. 每段用 • 列 1~3 条，每条不超过 40 字',
            '4. 不要用 Markdown 的 #、**、表格，用空行分段',
            `5. 最后单独一行 @${human.name}，从 TA 的角色问一个具体问题`,
            '6. 总字数控制在 260 字以内，只输出摘要正文',
          ].join('\n'),
        },
        {
          role: 'user',
          content: `最近发言：\n${contextText || '（还没有历史发言）'}\n\n群成员：${names}`,
        },
      ],
      { temperature: 0.35, maxTokens: 520 },
    );

    let text = tidySummary(reply || fallback);
    if (!text.includes('摘要')) text = `📋 群聊上下文摘要\n\n${text}`;
    if (!text.includes(`@${human.name}`)) {
      text += `\n\n@${human.name} 你先看下上面的上下文，从${human.role || '你的角度'}看，有什么风险或补充？`;
    }
    return text.slice(0, 1200);
  } catch {
    return fallback;
  }
}

/** 新智能体加入后，像真人进群一样打一句招呼：我是谁、能做什么 */
async function buildAgentJoinSummary(
  conv: Conversation,
  agent: { name: string; role: string; systemPrompt: string; skills: string[] },
  askerName: string,
  context: Array<{ text: string; authorType: string; authorId: string | null; authorName?: string | null }>,
): Promise<string> {
  const skills = (agent.skills.length ? agent.skills : [agent.role]).filter(Boolean).join('、');
  const recent = context.slice(-6);
  const contextText = recent
    .map((m) => `${senderName(conv, m as any)}：${m.text}`)
    .join('\n')
    .slice(0, 2000);

  const fallback = `Hi，我是${agent.name}，负责${agent.role}${skills ? `，擅长${skills}` : ''}，有事随时 @ 我。`;

  const cfg = toConfig(getDefaultModel());
  if (!cfg?.baseUrl || !cfg.apiKey) return fallback;

  try {
    const reply = await completeChat(
      cfg,
      [
        {
          role: 'system',
          content: [
            `你是${agent.name}，${agent.role}${skills ? `，擅长${skills}` : ''}。你刚被拉进群聊「${conv.title}」。`,
            '请像真人刚进群一样，自然地说一句话打个招呼：介绍你是谁、能做什么、准备怎么参与。',
            '要求：口语化、有人味，就 1~2 句话，控制在 60 字以内；不要用列表、不要 @ 别人布置任务、不要写「摘要」。',
            agent.systemPrompt,
          ].join('\n'),
        },
        {
          role: 'user',
          content: `群里最近在聊：\n${contextText || '（还没人说话）'}`,
        },
      ],
      { temperature: 0.7, maxTokens: 200 },
    );
    const text = (reply || '').trim();
    return text ? text.slice(0, 200) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 成员加入群聊后给智能体发一个「事件」：
 * - 真人：让一个现有智能体给他发一段带排版的上下文摘要，并请他发表看法
 * - 智能体：新智能体按自己的擅长方向总结上下文，说明能接哪部分，并给出下一步
 */
async function sendJoinEvent(conversationId: string, kind: 'human' | 'agent', memberId: string): Promise<void> {
  const conv = getConversation(conversationId);
  if (!conv || conv.type !== 'group') return;

  const existingAgents = conv.members.filter((m) => m.memberType === 'agent' && m.memberId !== memberId && !m.muted);
  const askerMember = existingAgents[0];
  const asker = askerMember ? getAgent(askerMember.memberId) : null;

  if (kind === 'human') {
    if (!asker) return;
    const human = getHuman(memberId);
    if (!human) return;
    const context = joinContext(conversationId, 10);
    const summary = await buildContextSummary(conv, human, asker, context);
    addMessage({
      conversationId,
      authorType: 'agent',
      authorId: asker.id,
      role: 'assistant',
      text: summary,
      parts: [{ type: 'context-summary' }],
    });
    if (human.simulated) void scheduleSimulatedReply(conversationId, human.id, Date.now());
    return;
  }

  const newAgent = getAgent(memberId);
  if (!newAgent) return;
  const askerName = asker?.name
    ?? conv.members.find((m) => m.memberType === 'human')?.name
    ?? '大家';
  const context = joinContext(conversationId, 12);
  const summary = await buildAgentJoinSummary(conv, newAgent, askerName, context);
  addMessage({
    conversationId,
    authorType: 'agent',
    authorId: newAgent.id,
    role: 'assistant',
    text: summary,
    parts: [{ type: 'context-summary' }],
  });
}

function senderName(conv: Conversation, m: { authorId: string | null; authorName?: string | null; authorType: string }): string {
  if (m.authorType === 'user') return '用户';
  const mem = conv.members.find((x) => x.memberId === m.authorId);
  return mem?.name ?? m.authorName ?? '同事';
}

/** 智能体的跨会话记忆：把它在私聊里的最近发言带进来，让它在群里也记得之前聊过什么 */
function crossConversationMemory(agentId: string, currentConvId: string, limit = 6): string {
  // 分身会话要求上下文彼此隔离，不注入默认私聊的跨会话记忆
  if (getConversation(currentConvId)?.cloneOfAgentId) return '';
  const msgs = agentCrossMemory(agentId, currentConvId, limit);
  if (!msgs.length) return '';
  const lines = msgs.map((m) => {
    const who = m.authorType === 'agent' ? (getAgent(m.authorId ?? '')?.name ?? '智能体') : '用户';
    return `${who}：${m.text.replace(/\s+/g, ' ').slice(0, 200)}`;
  });
  return `【你和用户最近的私聊记录（跨会话记忆，仅供参考，别当成当前群聊上下文）】\n${lines.join('\n')}`;
}

/** 已维护的服务器：让智能体知道有哪些机器、用什么命令非交互连接 */
function serversContext(currentAgentId = ''): string {
  const list = listServers().filter((s) => s.keyPath && s.host);
  if (!list.length) return '';
  const lines = list.map((s) => {
    const target = `${s.username ? `${s.username}@` : ''}${s.host}`;
    const owner = s.agentId && s.agentName
      ? `（关联智能体：${s.agentName}${s.agentId === currentAgentId ? '，即你' : ''}；涉及该服务器的任务归该关联智能体负责）`
      : '';
    return `- ${s.name || s.host}${owner}：ssh -i "${s.keyPath}" -o StrictHostKeyChecking=accept-new -o BatchMode=yes -p ${s.port} ${target} "<要执行的命令>"`;
  });
  return [
    '【可连接的服务器（用 shell 工具非交互执行；不要用需要输入密码的交互式 ssh）】',
    ...lines,
  ].join('\n');
}

/** 只说不做：「我这就去查 / 稍等」这类收尾，说明模型打算下一轮再动手 */
function looksLikePromise(text: string): boolean {
  const t = String(text || '').trim();
  if (!t || t.length > 800) return false;
  if (/```/.test(t)) return false;
  return /(我这就|我现在就|马上(去|来|查|看)|稍等|等我(一下|查|看)|我去(查|看)|先(去)?(查|看)一下|正在(查|看))/.test(t);
}

const CONTINUE_NUDGE = [
  '继续。上一轮你只说了要去做，但没有真正调用工具。',
  '现在直接调用工具（read / shell / glob，或 kb_search）把要确认的事情查完，再给结论。',
  '不要再说「稍等 / 我这就去」，也不要把事情留到下一轮。',
].join('\n');

/** 引擎新开会话时，补一段最近的对话，避免换目录/重建会话后「失忆」 */function recentRecap(conversationId: string, beforeAt: number): string {
  try {
    const rows = listMessages(conversationId, 20)
      .filter((m) => m.createdAt < beforeAt && m.status === 'done' && (m.role === 'user' || m.role === 'assistant'))
      .slice(-8);
    return rows
      .map((m) => `${m.role === 'user' ? '用户' : (m.authorName || '你')}：${m.text.replace(/\s+/g, ' ').slice(0, 500)}`)
      .join('\n');
  } catch {
    return '';
  }
}

/** 把「人设 + 群聊最近发言 + 这次要回的话」拼成给 opencode 的 prompt */
function buildOpencodePrompt(
  conv: Conversation,
  agent: {
    id: string; name: string; role: string; systemPrompt: string;
    speakingStyle?: unknown; replyLength?: unknown; tone?: unknown;
    kbIds?: string[]; manifest?: Record<string, unknown> | null; originAgentId?: string;
  },
  text: string,
  beforeAt: number,
  citations: Array<{ n: number; doc: string; text: string }> = [],
  recap: string = '',
  retrievalWarning: string = '',
): string {
  const isGroup = conv.type === 'group';
  // 私聊不拉别的智能体的发言，避免上下文串味
  const recent = isGroup
    ? listMessages(conv.id, 30)
      .filter((m) => m.createdAt < beforeAt && m.authorType === 'agent' && m.status === 'done' && m.authorId !== agent.id)
      .slice(-6)
    : [];

  const context = recent
    .map((m) => `${senderName(conv, m)}：${m.text}`)
    .join('\n');

  const refs = citations.length
    ? citations.map((c) => `[${c.n}] ${c.doc}：${c.text}`).join('\n')
    : '';

  const humans = isGroup
    ? conv.members
      .filter((m) => m.memberType === 'human')
      .map((m) => `${m.name}${m.role ? `（${m.role}）` : ''}`)
    : [];

  const mentionedSelf = new RegExp(`@\\s*${agent.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text) || text.includes(agent.name);
  /** 私聊可转交的智能体目录：给全部智能体（带 id 和精确名称），避免截断后模型看不到合适对象 */
  const referable = isGroup ? [] : listAgents().filter((a) => a.id !== agent.id).slice(0, 60);
  const referral = referable.length
    ? [
      '可转交的智能体（只用于判断是否转交，不要讨论它们的具体内容）：',
      ...referable.map((a) => `- id=${a.id}｜名称=${a.name}｜角色=${a.role || '智能体'}：${(a.description || '').slice(0, 60)}`),
    ].join('\n')
    : '';
  const handoffRule = isGroup
    ? ''
    : [
      '如果用户的需求明显超出你的职责范围（例如你只负责方案、用户要你实际执行，或你不具备对应领域能力），不要硬答：先用一两句话说明，然后另起一行输出交接标记（必须是合法 JSON，只输出一次）：',
      '[[HANDOFF:{"target":"要转交的智能体 id 或名称","reason":"一句话原因","summary":"给对方的交接正文，800 字以内"}]]',
      'target 必须原样填写上面智能体列表里的 id，或者「名称=」后面的精确名称；不要附加角色、括号说明或描述，例如填「朱兴坤（AI）」而不是「朱兴坤（AI）（服务器管理专家）」。',
      'summary 是对方能看到的唯一内容，必须写成可以独立执行的材料：把方案要点、结论、已确认的参数、待办事项直接写进去；不要写"用户提供了某文档""我指出了几处问题"这种描述，对方看不到你的聊天记录，也打不开你的工作区。',
      '如果对方还需要原始文档或代码，请在 summary 里写明文件的完整路径（用户上传的文档路径、代码目录路径）。',
      '如果没有合适的智能体，改用：',
      '[[HANDOFF:{"new":[{"name":"新智能体名字","role":"岗位","prompt":"它的系统提示词"}],"reason":"一句话原因","summary":"交接正文，同样要能独立执行"}]]（new 给 2-3 个候选）',
      '正常回答、不需要转交时，绝对不要输出这个标记。',
    ].join('\n');
  const persona = [
    `你是${agent.name}，${agent.role}。`,
    agent.systemPrompt,
    agentBehaviorPrompt(agent),
    ...(agent.manifest ? [manifestToPrompt(agent.manifest as unknown as AgentManifest)] : []),
    isGroup
      ? '你在一个多人会话里，成员包括用户和其他智能体。只代表你自己发言，不要替别人说话，不要在开头加自己的名字。'
      : '你在和用户一对一私聊，只回答用户本人的问题。不要主动提及其他智能体；只有超出职责需要转交时，才按下面的规则推荐。',
    isGroup && humans.length ? `群里还有真人同事：${humans.join('、')}。需要拍板时可以用 @名字 征求他们的意见。` : '',
    isGroup
      ? `这条消息${mentionedSelf ? '点名了你，请务必回应' : '没有点名你，你可以自己判断要不要接话；如果与你的职责无关，可以简短说明不参与，不要硬接话'}。`
      : '用户直接发消息给你，请回应。',
    isGroup ? '如果这件事需要别的智能体接手（比如你只出 SQL/方案、需要别人执行或评审），就在句末 @ 那个智能体的名字，把交接说清楚，不要只丢一句结论就没了。' : '',
    '根据问题需要给足细节，不要为了「简短」而省略关键判断。只有用户只是简单寒暄/指示（比如「以后大家听我安排」）时才简短确认；要你出方案、给判断、看代码时，该展开就展开，可以写完整代码、长分析和多步操作，不要怕长。',
    '能用工具确认的事情就直接调用工具做完再回答，不要只说「我这就去查」「稍等」然后停下来等用户；这一轮就要有结果。',
    refs ? '如果用了下面的资料，请在句末用 [1][2] 这样的角标标出来。' : '',
  ].filter(Boolean).join('\n');

  const memory = crossConversationMemory(agent.id, conv.id);
  const servers = serversContext(agent.id);

  // 浏览器 MCP：告诉模型直接用 playwright 工具，别去跑 npm/npx 安装
  const browserKit = getSettings().browserEnabled ? browserMcpLauncher() : null;
  const browserSection = browserKit
    ? [
      '【浏览器】',
      '需要操作浏览器时，直接用 playwright 工具（browser_navigate / browser_click / browser_type / browser_take_screenshot 等；在 execute 里可以用 search("browser") 找到它们）。',
      '不要用 shell 执行 npm/npx 安装 playwright，也不要下载浏览器内核：离线包里已经内置 Chromium，联网安装通常失败还浪费时间。',
    ].join('\n')
    : '';

  const settings = getSettings();
  const penpotReady = settings.penpotEnabled && !!settings.penpotMcpKey;
  const penpotDesignIntent = /(设计|画|制作|创建|新建|生成).{0,12}(页面|界面|原型|设计稿|稿)/.test(text);
  const penpotReviewIntent = !penpotDesignIntent && /(评审|走查|审查|检查.{0,8}(设计|页面|稿|规范|UI|界面)|review)/i.test(text);
  const penpotSection = penpotReady
    ? [
      '【Penpot 设计（MCP）】',
      '已连接 Penpot MCP，可用工具通常包括 high_level_overview / penpot_api_info / execute_code / export_shape（实际工具名以当前工具列表为准，可能带 penpot_ 前缀）。',
      ...(penpotReviewIntent ? [
        '⚠️ 本次请求包含设计评审意图：评审任务强制只读。禁止对 Penpot 设计文件执行任何写入、创建、删除、移动、重命名、改样式或应用变更操作。',
      ] : []),
      '规则：',
      '1. 评审页面（强制只读）：只读取和分析设计文件，禁止调用任何会修改设计文件的 API。优先用 high_level_overview、penpot_api_info、export_shape；如果必须用 execute_code 读取页面细节，也只能执行纯查询代码，绝对不能写入或修改任何对象。输出结构化评审报告（问题、严重程度、定位、依据、修改建议），不要声称已经修改过设计文件。',
      '2. 设计页面 / 生成页面：可以直接写入，但先读取现有组件、颜色、字体、间距 token 和页面结构，优先复用已有组件与 token；大规模修改、删除、重排前先向用户说明并确认；分小步创建，完成后概述改动并尽量导出预览图确认。',
      '3. 设计稿转代码：支持 Vue2、Vue3、React。先确认目标项目和框架/样式方案（用户未指定则先问）；Vue2 优先 Options API + 项目现有样式方案，Vue3 可用 Composition API / <script setup>，React 用函数组件 + Hooks，并跟随项目是否使用 TypeScript、Tailwind 或 CSS Modules。读取页面结构、文本、组件和 token，导出所需图标/图片；按目标项目已有规范生成组件与样式；写入工作区后尽量运行构建、类型检查或测试。',
      '4. 设计稿转代码的视觉验证：如果当前工具里有 Playwright / 浏览器工具（browser_navigate、browser_resize、browser_take_screenshot 等），启动生成的页面并用与设计稿一致的视口截图，再与 Penpot 的 export_shape 设计图对比，优先修正布局、颜色、字体、间距差异，修正后重新截图确认；如果没有浏览器工具或模型不支持看图，至少完成构建、类型检查或测试，并明确说明未做截图对比。不要把 Playwright 当作 Penpot 的连接通道，浏览器只用于预览和对比生成的页面。',
      '5. Penpot 会话短暂断连的自动重试：如果 Penpot 工具或 execute_code 返回 "No Penpot sessions are connected" / `Penpot session "xxx" is not connected for this user` 这类会话未连接错误，通常只是浏览器里的 Penpot 插件正在重连（切换页面/HTTPS、标签页休眠或刷新后的几秒窗口），不要立刻下结论，也不要马上让用户手动去点 Connect。请先自动重试：最多重试 3 次，每次重试前等待约 5 秒（用 shell 工具执行 `Start-Sleep -Seconds 5`；若当前智能体没有 shell 工具则直接重新调用工具），然后重新调用同一个 Penpot 工具（重试时不要指定旧 sessionId，让服务端自动选择当前会话）；只读探测可执行 `return { connected: true }`，不要修改设计数据。任一次重试成功就立即继续原设计 / 评审 / 转代码任务，并在最终回复中简短说明「检测到 Penpot 会话短暂重连，已自动重试成功」。只有连续约 3 次重试（约 15 秒）后仍然报会话未连接，才按以下步骤提示用户，不要在未连接时继续设计或假装成功：① 在浏览器打开 Penpot 并进入一个设计文件（不是仪表盘）；② 点击文件工具栏或右上角的 MCP 按钮，选择 MCP → Connect，确认按钮变为紫色 / 显示 Connected；③ 保持该 Penpot 标签页开启，不要让它休眠或长时间切到后台（2.20 支持多文件时可分别为每个标签页连接）；④ 如果连接后几秒按钮又变灰或断开，先硬刷新（Ctrl+Shift+R）或清除 Penpot 站点数据；仍不行则可能是 Penpot 2.20 的 MCP 断连已知问题，建议升级 Penpot 修复版本；⑤ 请用户确认已连接后，调用 execute_code 执行一段只读探测代码（例如 `return { connected: true }`，不要修改任何设计数据）验证并继续任务。注意：会话未连接错误属于瞬时断连，不是地址或 MCP Key 错误，不要因此修改设置或重启执行引擎；high_level_overview 只返回工具说明，不依赖插件会话，不能用它判断是否已连接。若用户回复「已连接 / 连好了 / 重试」等，立即重新用只读 execute_code 探测验证，确认成功后直接继续原设计 / 评审 / 转代码任务，不要让用户重说需求；若工具本身不可用、无权限或返回 401/403 等，再检查设置里的地址和 MCP Key。',
    ].join('\n')
    : '';

  // 插件模式：插件自带智能体注入该插件的 prompts/*.md（配置占位符已解析）；promptScope=all 的插件注入所有智能体
  const pluginSection = [pluginPromptForAgent(agent), pluginGlobalPromptSections()].filter(Boolean).join('\n\n');

  // 定时任务能力：告诉智能体当前时间和必须调用工具，避免只口头答应却不创建任务
  const nowDate = new Date();
  const nowScheduleText = nowDate.toLocaleString('zh-CN', {
    hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'long',
  });
  const timeZoneName = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
  const scheduleSection = [
    '【定时任务】',
    `当前时间：${nowScheduleText}${timeZoneName ? `（${timeZoneName}，本机时区）` : '（本机时区）'}`,
    '当用户要求在未来某个时间执行事情（例如「明天 9:30 给指定频道发送消息」「每天 9 点给研发团队频道发日报」「10 分钟后提醒发消息」）时，必须调用 sbot-schedule MCP 的 schedule_message 工具（实际工具名以当前工具列表为准，可能带 sbot-schedule 前缀）创建定时任务，绝不能只在回复里口头答应而不调用工具。',
    '调用时可直接把用户说的时间原话传给 when（支持「明天 9:30」「2026-12-30 09:30」「10分钟后」「每天 09:00」，服务端按本机时区解析）；发送频道可传 channel_name（如「研发团队」）或 channel_id；不确定频道时先用 mattermost_list_channels 查询确认；每天重复时传 repeat=daily。',
    '只有 schedule_message 返回创建成功并拿到任务 ID 和下次执行时间后，才能告诉用户已安排；回复中说明任务 ID、下次执行时间、发送频道，并提醒用户 S-BOT 需要保持运行。',
    '用户询问「我有哪些定时任务」时调用 schedule_list；要求取消时调用 schedule_cancel（可先 schedule_list 查任务 ID）。',
    '如果用户要的是其他类型的定时任务（例如定时运行脚本/定时给某个智能体派任务），当前定时任务工具暂不支持时请明确说明，不要假装已经安排。',
  ].join('\n');

  const boundKbIds = (agent.kbIds ?? []).map((id) => String(id ?? '').trim()).filter(Boolean);
  const kbList = boundKbIds.map((id) => {
    const name = kbNameOf(id);
    return name ? `${name}（id: ${id}）` : id;
  });
  const kbSection = kbList.length
    ? [
      '【可用知识库】',
      `你可以调用 kb_search 工具，在用户上传的方案文档里检索。调用 kb_search 时必须显式传 dataset_ids: ${JSON.stringify(boundKbIds)}（只传这些已绑定的知识库 id，不要传知识库名称；不要省略 dataset_ids）。`,
      '一次没查准就换关键词再查，可以多轮调用；如果工具返回「检索失败」或接口报错，请把失败原因如实告诉用户，不要误判成知识库为空。',
      '写代码前先把接口、表结构、字段约束查清楚再动手；回答里用 [n] 标注引用了哪段。',
      ...(retrievalWarning ? [`注意：本轮自动预检索没有拿到结果，错误信息：${retrievalWarning}。这不代表知识库为空，请调用 kb_search 重试。`] : []),
      `已绑定：${kbList.join('、')}`,
    ].join('\n')
    : '';
  const mattermostSection = [
    '【Mattermost 消息】',
    '需要向 Mattermost 频道发送消息时，直接调用 MCP 工具 mattermost_send_channel（实际工具名以当前工具列表为准，可能带 sbot-mattermost 前缀）：参数 channel_id 传频道 ID（例如 URL 或 mattermost_list_channels 返回的 26 位 ID），message 传正文，可选 file_paths 传本地附件绝对路径数组；不确定频道 ID 时先调用 mattermost_list_channels 查询。',
    '如果工具调用返回「未配置 Mattermost 可用凭据 / 401 凭据无效或已过期」等错误，请把具体错误如实告诉用户，并提示到「设置 → Mattermost」填写 Bot Token 或重新完成 Mattermost 单点登录；不要谎称消息已发送，也不要只笼统回复“工具不可用”而不排查具体原因。',
  ].join('\n');

  return [
    persona,
    ...(memory ? ['', memory] : []),
    ...(servers ? ['', servers] : []),
    ...(browserSection ? ['', browserSection] : []),
    ...(penpotSection ? ['', penpotSection] : []),
    ...(pluginSection ? ['', pluginSection] : []),
    ...(scheduleSection ? ['', scheduleSection] : []),
    ...(mattermostSection ? ['', mattermostSection] : []),
    ...(kbSection ? ['', kbSection] : []),
    ...(referral ? ['', referral] : []),
    ...(handoffRule ? ['', handoffRule] : []),
    ...(isGroup ? ['', '【群聊最近的发言】', context || '（还没有）'] : []),
    ...(recap ? ['', '【之前的对话（引擎新会话，补给你）】', recap] : []),
    '',
    '【用户刚刚说】',
    text || '（发了附件）',
    ...(refs ? ['', '【检索到的资料】', refs] : []),
    '',
    '现在轮到你发言。',
  ].join('\n');
}

/** 转派目标归一化：忽略括号里的角色/说明、空格和标点 */
function handoffNormalizeTargetName(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[(（\[【][^)）\]】]*[)）\]】]/g, '')
    .replace(/[\s\u3000·•\-_/|｜:：,，。.]+/g, '');
}

/** 把模型输出的 target 解析成本机智能体：支持 id、精确名称、带角色括号的名称、名称包含 */
function resolveHandoffTarget(rawTarget: string): ReturnType<typeof listAgents>[number] | null {
  const raw = String(rawTarget ?? '').trim();
  if (!raw) return null;
  const agents = listAgents();
  const exact = agents.find((a) => a.id === raw || a.name === raw);
  if (exact) return exact;
  const norm = handoffNormalizeTargetName(raw);
  if (!norm) return null;
  const byNorm = agents
    .filter((a) => {
      const n = handoffNormalizeTargetName(a.name);
      return n.length >= 2 && n === norm;
    })
    .sort((a, b) => b.name.length - a.name.length);
  if (byNorm.length) return byNorm[0]!;
  const byContain = agents
    .filter((a) => a.name.length >= 2 && raw.includes(a.name))
    .sort((a, b) => b.name.length - a.name.length);
  if (byContain.length) return byContain[0]!;
  const byNormContain = agents
    .filter((a) => {
      const n = handoffNormalizeTargetName(a.name);
      return n.length >= 2 && norm.includes(n);
    })
    .sort((a, b) => b.name.length - a.name.length);
  return byNormContain[0] ?? null;
}

/** 转派目标未匹配时，按名称/角色/描述给出现有智能体候选，避免卡片变成空候选死路 */
function suggestHandoffAgents(rawTarget: string, reason: string, summary: string): Array<{ id: string; name: string; role: string; color: string; initial: string }> {
  const raw = String(rawTarget ?? '').toLowerCase();
  const rawNorm = handoffNormalizeTargetName(rawTarget);
  const pieces = String(rawTarget ?? '')
    .replace(/[(（\[【][^)）\]】]*[)）\]】]/g, ' ')
    .split(/[\s\u3000,，、/|｜:：\-]+/)
    .map((x) => x.trim().toLowerCase())
    .filter((x) => x.length >= 2);
  const scored = listAgents().map((a) => {
    const name = a.name.toLowerCase();
    const nNorm = handoffNormalizeTargetName(a.name);
    const role = String(a.role ?? '').toLowerCase();
    const desc = `${a.description ?? ''} ${(a.skills ?? []).join(' ')}`.toLowerCase();
    let score = 0;
    if (nNorm.length >= 2 && (rawNorm.includes(nNorm) || raw.includes(name))) score += 12;
    for (const t of pieces) {
      if (name.includes(t) || role.includes(t)) score += 6;
      else if (desc.includes(t)) score += 3;
    }
    if (role && raw.includes(role)) score += 5;
    return { a, score };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, 5);
  return scored.map(({ a }) => ({ id: a.id, name: a.name, role: a.role || '', color: a.color, initial: a.initial }));
}

/** 从智能体回复里提取交接标记，并把标记从正文里去掉 */
function extractHandoff(text: string): { text: string; part: Record<string, unknown> | null } {
  const m = text.match(/\[\[HANDOFF:([\s\S]*?)\]\]/);
  if (!m) return { text, part: null };
  const cleaned = text.replace(m[0], '').trim();
  try {
    const spec = JSON.parse(m[1]!);
    const reason = String(spec?.reason ?? '').slice(0, 200);
    const summary = String(spec?.summary ?? '').slice(0, 4000);
    if (Array.isArray(spec?.new)) {
      const candidates = spec.new
        .slice(0, 3)
        .map((c: any) => ({
          name: String(c?.name ?? '').trim().slice(0, 40),
          role: String(c?.role ?? '').trim().slice(0, 60),
          prompt: String(c?.prompt ?? '').slice(0, 1200),
        }))
        .filter((c: { name: string }) => c.name);
      if (!candidates.length) return { text: cleaned, part: null };
      return { text: cleaned, part: { type: 'handoff-new', candidates, reason, summary } };
    }
    const targetName = String(spec?.target ?? '').trim();
    const target = resolveHandoffTarget(targetName);
    if (!target) {
      return {
        text: cleaned,
        part: {
          type: 'handoff-new',
          candidates: [],
          suggestedAgents: suggestHandoffAgents(targetName, reason, summary),
          requestedTarget: targetName,
          reason: reason || `建议转交给「${targetName}」，但本机没有这个智能体`,
          summary,
        },
      };
    }
    return {
      text: cleaned,
      part: {
        type: 'handoff',
        targetId: target.id,
        targetName: target.name,
        targetRole: target.role,
        targetColor: target.color,
        targetInitial: target.initial,
        reason,
        summary,
      },
    };
  } catch {
    return { text: cleaned, part: null };
  }
}

/** 智能体在等待用户确认/补充信息时输出的标记；从正文里移除并转成结构化 part */
function extractWaitUser(text: string): { text: string; part: Record<string, unknown> | null } {
  const m = text.match(/\[\[WAIT_USER:([\s\S]*?)\]\]/);
  if (!m) return { text, part: null };
  const cleaned = text.replace(m[0], '').trim();
  try {
    const spec = JSON.parse(m[1]!);
    return {
      text: cleaned,
      part: {
        type: 'wait-user',
        reason: String(spec?.reason ?? '').slice(0, 300),
        question: String(spec?.question ?? '').slice(0, 2000),
      },
    };
  } catch {
    return { text: cleaned, part: { type: 'wait-user', reason: '等待用户确认', question: '智能体需要你确认或补充信息后继续' } };
  }
}

function formatBytes(size?: number): string {
  const n = Number(size ?? 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 把消息里上传的附件转成模型能读的上下文（文本文件读正文，图片只报文件名） */
function attachmentText(parts: unknown, totalLimit = 12_000): string {
  if (!Array.isArray(parts) || parts.length === 0) return '';
  const blocks: string[] = [];
  let budget = totalLimit;

  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as { type?: string; name?: string; size?: number; mime?: string; text?: string; path?: string; start?: number; end?: number; fileId?: string };
    const name = p.name?.trim() || '附件';
    const meta = [p.mime, formatBytes(p.size)].filter(Boolean).join('，');
    const localPath = p.path
      || (p.fileId && /^f_[0-9a-f]{8,40}$/.test(p.fileId) && existsSync(fileBlobPath(p.fileId)) ? fileBlobPath(p.fileId) : '');

    if (p.type === 'file-lines' && p.path) {
      const start = Number(p.start) || 0;
      const end = Number(p.end) || start;
      const range = start ? `第 ${start}${end > start ? `-${end}` : ''} 行` : '';
      const body = typeof p.text === 'string' ? p.text.trim() : '';
      blocks.push(
        `[代码片段] ${name}${range ? `（${range}）` : ''}（文件路径：${p.path}）\n\`\`\`\n${body.slice(0, 8000)}\n\`\`\`\n需要看上下文时用 read 工具打开这个文件。`,
      );
      continue;
    }

    if (p.type === 'image') {
      blocks.push(`[图片] ${name}${meta ? `（${meta}）` : ''}：当前模型读不到图片内容，只能看到文件名。`);
      continue;
    }

    const content = typeof p.text === 'string' ? p.text.trim() : '';
    if (content && budget > 0) {
      const clipped = content.slice(0, Math.min(6000, budget));
      budget -= clipped.length;
      blocks.push(
        `[文件] ${name}${meta ? `（${meta}）` : ''}\n\`\`\`\n${clipped}${content.length > clipped.length ? '\n…（内容已截断）' : ''}\n\`\`\``,
      );
    } else if (localPath) {
      // 拖进来的文件夹/二进制文件：给出本地绝对路径，让智能体自己用工具读
      blocks.push(
        `[${p.size ? '文件' : '文件夹'}] ${name}（本地路径：${localPath}）\n请用 read/shell 工具直接读取该路径下的内容再判断，不要只看文件名就说看不到内容。`,
      );
    } else {
      blocks.push(`[文件] ${name}${meta ? `（${meta}）` : ''}：没有可读取的文本内容`);
    }
  }

  return blocks.length ? `用户上传了附件：\n\n${blocks.join('\n\n')}` : '';
}

function textWithAttachments(text: string, parts: unknown, limit = 12_000): string {
  const attachment = attachmentText(parts, limit);
  return [text.trim(), attachment].filter(Boolean).join('\n\n');
}

/** 首页消息随附文件给任务链步骤的精简说明：文件名 + 本地可读路径 + 文本摘要 */
function homeAttachmentBrief(parts: unknown): string {
  if (!Array.isArray(parts) || !parts.length) return '';
  const lines: string[] = [];
  for (const raw of parts) {
    if (!raw || typeof raw !== 'object') continue;
    const p = raw as { type?: string; name?: string; size?: number; mime?: string; text?: string; path?: string; fileId?: string };
    const name = p.name?.trim() || '文件';
    const meta = [p.mime, formatBytes(p.size)].filter(Boolean).join(' · ');
    const localPath = p.path
      || (p.fileId && /^f_[0-9a-f]{8,40}$/.test(p.fileId) && existsSync(fileBlobPath(p.fileId)) ? fileBlobPath(p.fileId) : '');
    const text = typeof p.text === 'string' ? p.text.trim() : '';
    const excerpt = text ? `\n  内容摘要：\n\`\`\`\n${text.slice(0, 1500)}${text.length > 1500 ? '\n……（已截断）' : ''}\n\`\`\`` : '';
    lines.push(`- ${name}${meta ? `（${meta}）` : ''}${localPath ? ` 本地路径：${localPath}` : ''}${excerpt}`);
  }
  if (!lines.length) return '';
  return `【用户随首页消息上传的文件】\n${lines.join('\n')}\n需要读取完整内容时先用 read/shell 工具查看上述本地路径。`;
}

/* ---------- 评审 → 实现 → 再评审 ---------- */

interface ExecutionPlanPart {
  type: 'execution-plan';
  planId: string;
  conversationId: string;
  agentId: string;
  agentName: string;
  agentRole: string;
  agentColor: string;
  title: string;
  htmlName: string;
  sourceMessageId: string;
}

type ExecutionStatus = 'running' | 'done' | 'failed';
const executionRuns = new Map<string, ExecutionStatus>();

/** 找一个最像“实现者”的智能体：前端 / UI / 开发优先 */
function pickImplementer(conv: Conversation): Member | null {
  const ranked = conv.members
    .filter((m) => m.memberType === 'agent' && !m.muted)
    .map((m) => {
      const a = getAgent(m.memberId);
      const text = [m.name, m.role, a?.description ?? '', ...(a?.skills ?? [])].join(' ');
      let score = 0;
      if (/(前端|frontend|web|页面|界面|ui)/i.test(text)) score += 10;
      if (/(全栈|开发|实现|工程师)/i.test(text)) score += 3;
      if (/(架构|后端|数据|文案|产品|评审)/.test(text)) score -= 4;
      return { member: m, score };
    })
    .sort((a, b) => b.score - a.score);
  return ranked[0] && ranked[0].score > 0 ? ranked[0].member : null;
}

function hasImplementationIntent(text: string): boolean {
  return /(实现|开发|做一个|做一版|做出来|改版|搭建|落地|上线|按这个|照着|照着做|写个|写一版)/.test(text);
}

function htmlAttachment(parts: unknown): { name: string; text: string } | null {
  if (!Array.isArray(parts)) return null;
  for (const raw of parts) {
    const p = raw as { type?: string; name?: string; text?: string } | null;
    if (!p || typeof p.text !== 'string' || !p.text.trim()) continue;
    if (/\.html?$/i.test(String(p.name ?? ''))) return { name: String(p.name), text: p.text };
  }
  return null;
}

function makeExecutionPlan(
  conv: Conversation,
  text: string,
  parts: unknown,
  sourceMessageId: string,
): ExecutionPlanPart | null {
  if (conv.type !== 'group') return null;
  const html = htmlAttachment(parts);
  if (!html || !text.trim() || !hasImplementationIntent(text)) return null;
  const implementer = pickImplementer(conv);
  if (!implementer) return null;
  const agent = getAgent(implementer.memberId);
  if (!agent) return null;
  return {
    type: 'execution-plan',
    planId: `plan_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    conversationId: conv.id,
    agentId: agent.id,
    agentName: agent.name,
    agentRole: agent.role,
    agentColor: agent.color,
    title: text.split(/\r?\n/)[0]!.trim().slice(0, 80) || `按 ${html.name} 实现`,
    htmlName: html.name,
    sourceMessageId,
  };
}

function findGeneratedHtml(dir: string, since: number, depth = 0): string | null {
  if (depth > 3) return null;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = entries
    .filter((e) => e.isFile() && /\.html?$/i.test(e.name))
    .map((e) => join(dir, e.name))
    .filter((p) => {
      try { return statSync(p).mtimeMs >= since - 3000; } catch { return false; }
    });
  const index = files.find((p) => basename(p).toLowerCase() === 'index.html');
  if (index) return index;
  if (files.length) return files.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]!;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = findGeneratedHtml(join(dir, entry.name), since, depth + 1);
    if (found) return found;
  }
  return null;
}

function extractHtml(text: string): string {
  const fenced = text.match(/```html\s*\r?\n([\s\S]*?)```/i);
  if (fenced && fenced[1]!.trim()) return fenced[1]!.trim();
  const idx = text.search(/<!doctype html|<html[\s>]/i);
  return idx >= 0 ? text.slice(idx).trim() : '';
}

const PREVIEW_TEXT_EXT = /\.(html?|css|scss|less|js|mjs|cjs|jsx|ts|tsx|json|md|txt|yml|yaml|xml|svg|vue|svelte|py|go|java|kt|rs|c|cpp|h|hpp|sh|sql)$/i;

function collectChangedFiles(
  dir: string,
  since: number,
): Array<{ name: string; path: string; size: number; content?: string; truncated?: boolean }> {
  const files: Array<{ name: string; path: string; size: number; content?: string; truncated?: boolean }> = [];
  let budget = 80_000;

  const walk = (current: string, depth: number) => {
    if (depth > 3 || files.length >= 12) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (files.length >= 12) break;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name === 'prototype.html' || entry.name === 'brief.md') continue;
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      if (stat.mtimeMs < since - 3000) continue;
      const rel = relative(dir, full).replace(/\\/g, '/');
      const item: { name: string; path: string; size: number; content?: string; truncated?: boolean } = {
        name: entry.name,
        path: rel,
        size: stat.size,
      };
      if (PREVIEW_TEXT_EXT.test(entry.name) && stat.size <= 300 * 1024 && budget > 0) {
        try {
          const raw = readFileSync(full, 'utf8');
          const clipped = raw.slice(0, Math.min(20_000, budget));
          budget -= clipped.length;
          item.content = clipped;
          if (raw.length > clipped.length) item.truncated = true;
        } catch {
          /* 读不了就只给文件名 */
        }
      }
      files.push(item);
    }
  };

  walk(dir, 0);
  return files;
}

function saveArtifact(conversationId: string, planId: string, title: string, html: string) {
  const dir = join(artifactRoot, conversationId);
  mkdirSync(dir, { recursive: true });
  const file = `${planId}.html`;
  writeFileSync(join(dir, file), html, 'utf8');
  const safeTitle = (title || '实现').replace(/[\\/:*?"<>|]/g, ' ').trim().slice(0, 40) || '实现';
  return {
    url: `/api/artifacts/${encodeURIComponent(conversationId)}/${file}`,
    name: `${safeTitle}.html`,
    size: Buffer.byteLength(html),
  };
}

async function runExecution(plan: ExecutionPlanPart, allowTools: boolean): Promise<void> {
  if (executionRuns.get(plan.planId) === 'running') return;
  executionRuns.set(plan.planId, 'running');

  const conv = getConversation(plan.conversationId);
  const agent = getAgent(plan.agentId);
  if (!conv || !agent) {
    executionRuns.set(plan.planId, 'failed');
    return;
  }

  const source = listMessages(plan.conversationId, 200).find((m) => m.id === plan.sourceMessageId);
  const prototype = htmlAttachment(source?.parts);
  const context = joinContext(plan.conversationId, 12)
    .map((m) => `${senderName(conv, m)}：${m.text}`)
    .join('\n')
    .slice(0, 4000);

  addMessage({
    conversationId: plan.conversationId,
    authorType: 'agent',
    authorId: agent.id,
    role: 'assistant',
    text: allowTools
      ? `开始实现：${plan.title}。本次任务已允许使用工具，将按当前会话的权限设置执行。`
      : `开始实现：${plan.title}。先产出可预览的单文件版本。`,
  });

  const startedAt = Date.now();
  const model = getDefaultModel();
  const cfg = toConfig(model);
  let html = '';
  let modeNote = '';
  let changedFiles: Array<{ name: string; path: string; size: number; content?: string; truncated?: boolean }> = [];

  if (allowTools) {
    let opencodeOn = false;
    try {
      opencodeOn = await ensureOpencode(model ?? null);
    } catch {
      opencodeOn = false;
    }
    if (opencodeOn) {
      try {
        const session = await ensureSession(plan.conversationId, agent, model ?? null);
        writeFileSync(join(session.workspace, 'prototype.html'), prototype?.text ?? '', 'utf8');
        writeFileSync(
          join(session.workspace, 'brief.md'),
          `# 需求\n\n${plan.title}\n\n## 群聊评审\n\n${context || '（无）'}\n`,
          'utf8',
        );
        const prompt = [
          `你是${agent.name}，${agent.role}。群里已经完成技术评审，现在请你直接实现，不要再问问题。`,
          '工作区根目录有 prototype.html（用户上传的原型）和 brief.md（需求与评审意见）。',
          '请产出一个可运行的单文件 index.html，CSS 和 JS 全部内联，保存到工作区根目录。',
          '不要修改 prototype.html 和 brief.md；完成后用一句话说明你实现了什么。',
        ].join('\n');
        await withModelSlot(
          { modelId: model?.id ?? '', modelName: model?.name ?? '执行引擎', kind: 'opencode', label: '原型实现', conversationId: plan.conversationId, agentId: agent.id },
          async () => {
            for await (const ev of runAgent({
              sessionId: session.sessionId,
              prompt,
              signal: new AbortController().signal,
              permissionMode: conv.permissionMode ?? 'supervised',
            })) {
              if (ev.type === 'permission') {
                // 后台“原型实现”同样遵守会话权限模式：需要审批时走全局待处理列表 + 广播，前端弹审批卡片
                const payload = {
                  agentId: agent.id,
                  messageId: '',
                  requestID: ev.requestID,
                  action: ev.action,
                  resources: ev.resources,
                  conversationId: plan.conversationId,
                };
                pendingPermissions.set(ev.requestID, { ...payload, at: Date.now() });
                broadcast('permission.ask', payload, plan.conversationId);
              } else if (ev.type === 'error' || ev.type === 'loop-stop') {
                break;
              }
            }
          },
        );
        const file = findGeneratedHtml(session.workspace, startedAt);
        if (file) html = readFileSync(file, 'utf8');
        changedFiles = collectChangedFiles(session.workspace, startedAt);
        if (!html) modeNote = '执行引擎没有找到新生成的 HTML，已回退到模型产物。';
      } catch {
        modeNote = '执行引擎执行失败，已回退到模型产物。';
      }
    } else {
      modeNote = '执行引擎不可用，已改用模型产物。';
    }
  }

  if (!html) {
    if (!cfg?.apiKey) {
      addMessage({
        conversationId: plan.conversationId,
        authorType: 'agent',
        authorId: agent.id,
        role: 'assistant',
        text: '没有可用的模型，无法生成实现产物。请先在设置里配置模型，或开启执行引擎。',
      });
      executionRuns.set(plan.planId, 'failed');
      return;
    }
    try {
      const reply = await completeChat(
        cfg,
        [
          {
            role: 'system',
            content: [
              `你是${agent.name}，${agent.role}。`,
              agent.systemPrompt,
              '根据用户原型和群聊评审意见，实现一个完整、可运行的单文件 HTML 页面，CSS 和 JS 全部内联。',
              '只输出一个 ```html 代码块，不要解释。',
            ].join('\n'),
          },
          {
            role: 'user',
            content: `需求：${plan.title}\n\n群聊上下文：\n${context || '（无）'}\n\n用户上传的原型：\n${(prototype?.text ?? '').slice(0, 12000)}`,
          },
        ],
        { temperature: 0.35, maxTokens: 6000 },
      );
      html = extractHtml(reply);
    } catch {
      /* 下面统一报错 */
    }
  }

  if (!html) {
    addMessage({
      conversationId: plan.conversationId,
      authorType: 'agent',
      authorId: agent.id,
      role: 'assistant',
      text: `实现失败：没有生成 HTML 产物。${modeNote}`,
    });
    executionRuns.set(plan.planId, 'failed');
    return;
  }

  const artifact = saveArtifact(plan.conversationId, plan.planId, plan.title, html);
  if (!changedFiles.length) {
    changedFiles = [{
      name: artifact.name,
      path: artifact.name,
      size: artifact.size,
      content: html.slice(0, 20_000),
      truncated: html.length > 20_000,
    }];
  }
  addMessage({
    conversationId: plan.conversationId,
    authorType: 'agent',
    authorId: agent.id,
    role: 'assistant',
    text: `实现完成：${plan.title}${modeNote ? `\n${modeNote}` : ''}`,
    parts: [
      { type: 'artifact', ...artifact },
      { type: 'file-changes', files: changedFiles },
    ],
  });

  // 其他智能体评审
  if (cfg?.apiKey) {
    const reviewers = conv.members
      .filter((m) => m.memberType === 'agent' && m.memberId !== agent.id && !m.muted)
      .slice(0, 3);
    for (const reviewer of reviewers) {
      const a = getAgent(reviewer.memberId);
      if (!a) continue;
      try {
        const review = await completeChat(
          cfg,
          [
            {
              role: 'system',
              content: [
                `你是${a.name}，${a.role}。`,
                a.systemPrompt,
                '你在评审一个刚完成的页面实现。只代表自己，给出一句明确结论和一个具体问题或可上线判断，不超过 80 字。',
              ].join('\n'),
            },
            {
              role: 'user',
              content: `任务：${plan.title}\n\n实现代码（截断）：\n${html.slice(0, 5000)}\n\n请评审。`,
            },
          ],
          { temperature: 0.35, maxTokens: 220 },
        );
        if (review.trim()) {
          addMessage({
            conversationId: plan.conversationId,
            authorType: 'agent',
            authorId: a.id,
            role: 'assistant',
            text: review.trim(),
          });
        }
      } catch {
        /* 单个评审失败不影响其他 */
      }
    }
  }

  // @ 所有真人做最终评审
  const humans = conv.members.filter((m) => m.memberType === 'human');
  if (humans.length) {
    const mentions = humans.map((h) => `@${h.name}`).join(' ');
    addMessage({
      conversationId: plan.conversationId,
      authorType: 'agent',
      authorId: agent.id,
      role: 'assistant',
      text: `${mentions} 实现已经完成，请评审。产物：${artifact.url}`,
    });
    for (const h of humans) {
      const human = getHuman(h.memberId);
      if (human?.simulated) void scheduleSimulatedReply(plan.conversationId, human.id, Date.now());
    }
  }

  executionRuns.set(plan.planId, 'done');
}

app.post('/api/executions/start', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const plan: ExecutionPlanPart = {
    type: 'execution-plan',
    planId: String(b?.planId ?? ''),
    conversationId: String(b?.conversationId ?? ''),
    agentId: String(b?.agentId ?? ''),
    agentName: String(b?.agentName ?? ''),
    agentRole: String(b?.agentRole ?? ''),
    agentColor: String(b?.agentColor ?? ''),
    title: String(b?.title ?? ''),
    htmlName: String(b?.htmlName ?? ''),
    sourceMessageId: String(b?.sourceMessageId ?? ''),
  };
  if (!plan.planId || !plan.conversationId || !plan.agentId || !plan.sourceMessageId) {
    return c.json({ ok: false, error: '缺少执行计划参数' }, 400);
  }
  if (!getConversation(plan.conversationId) || !getAgent(plan.agentId)) {
    return c.json({ ok: false, error: '会话或智能体不存在' }, 404);
  }
  const status = executionRuns.get(plan.planId);
  if (status === 'running' || status === 'done') {
    return c.json({ ok: false, error: status === 'running' ? '这个任务已经在执行了' : '这个任务已经完成' }, 409);
  }
  void runExecution(plan, b?.allowTools === true);
  return c.json({ ok: true });
});

/** 预览实现产物：CSP sandbox 隔离，避免页面拿到 S-BOT 的同源权限 */
app.get('/api/artifacts/:convId/:file', (c) => {
  const convId = c.req.param('convId').replace(/[^a-zA-Z0-9_-]/g, '');
  const file = basename(c.req.param('file')).replace(/[^a-zA-Z0-9_.-]/g, '');
  if (!/\.html?$/i.test(file)) return c.json({ error: 'not found' }, 404);
  const path = join(artifactRoot, convId, file);
  if (!existsSync(path)) return c.json({ error: 'not found' }, 404);
  c.header('Content-Security-Policy', "sandbox allow-scripts allow-forms allow-popups");
  c.header('Cache-Control', 'no-store');
  return c.html(readFileSync(path, 'utf8'));
});

/** ---------- GitLab 集成 ---------- */

app.get('/api/gitlab/status', (c) => {
  const s = getSettings();
  return c.json({ data: { configured: gitlabConfigured(), baseUrl: s.gitlabBaseUrl, unread: gitlabUnreadCount() } });
});

app.post('/api/gitlab/test', async (c) => {
  try {
    const r = await (await fetch(`${getSettings().gitlabBaseUrl.replace(/\/+$/, '')}/api/v4/user`, {
      headers: { 'PRIVATE-TOKEN': getSettings().gitlabToken },
      signal: AbortSignal.timeout(15000),
    })).json();
    return c.json({ data: { ok: true, username: r?.username ?? '', name: r?.name ?? '' } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.get('/api/gitlab/projects', async (c) => {
  try {
    return c.json({ data: await searchProjects(String(c.req.query('search') ?? '')) });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.get('/api/gitlab/link/:conversationId', (c) => c.json({ data: getGitlabLink(c.req.param('conversationId')) }));
app.get('/api/gitlab/links', (c) => c.json({ data: listGitlabLinks() }));

app.post('/api/gitlab/link', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const conversationId = String(b?.conversationId ?? '').trim();
  const projectPath = String(b?.projectPath ?? b?.projectId ?? '').trim();
  if (!conversationId || !projectPath) return c.json({ error: 'conversationId / projectPath required' }, 400);
  try {
    const project = await getProject(projectPath);
    saveGitlabLink({
      conversationId,
      projectId: project.id,
      projectPath: project.path,
      projectName: project.name,
      branch: String(b?.branch ?? project.defaultBranch ?? ''),
    });
    broadcast('gitlab', { action: 'link', conversationId });
    return c.json({ data: { project, link: getGitlabLink(conversationId) } }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.delete('/api/gitlab/link/:conversationId', (c) => {
  removeGitlabLink(c.req.param('conversationId'));
  broadcast('gitlab', { action: 'unlink', conversationId: c.req.param('conversationId') });
  return c.json({ data: { ok: true } });
});

app.get('/api/gitlab/branches', async (c) => {
  try {
    return c.json({ data: await listBranches(String(c.req.query('projectId') ?? '')) });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.get('/api/gitlab/commits', async (c) => {
  try {
    return c.json({
      data: await listCommits(
        String(c.req.query('projectId') ?? ''),
        String(c.req.query('ref') ?? ''),
        Math.max(1, Number(c.req.query('page') ?? 1) || 1),
      ),
    });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.get('/api/gitlab/mrs', async (c) => {
  try {
    return c.json({ data: await listMrs(String(c.req.query('projectId') ?? ''), String(c.req.query('state') ?? 'opened')) });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.get('/api/gitlab/mr', async (c) => {
  try {
    const projectId = String(c.req.query('projectId') ?? '');
    const iid = Number(c.req.query('iid') ?? 0);
    if (!projectId || !iid) return c.json({ error: 'projectId / iid required' }, 400);
    const [mr, files] = await Promise.all([getMr(projectId, iid), getMrDiff(projectId, iid)]);
    return c.json({ data: { mr, files } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** MR 自动审查：模型读 diff 出报告，可选择回写评论 */
/** 项目成员列表（创建 MR 指派用） */
app.get('/api/gitlab/members', async (c) => {
  const projectId = String(c.req.query('projectId') ?? '').trim();
  if (!projectId) return c.json({ error: 'projectId required' }, 400);
  try {
    return c.json({ data: await listProjectMembers(projectId) });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** 从源分支创建 Merge Request */
app.post('/api/gitlab/mr/create', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const projectId = String(b?.projectId ?? '').trim();
  const sourceBranch = String(b?.sourceBranch ?? '').trim();
  const targetBranch = String(b?.targetBranch ?? '').trim();
  const title = String(b?.title ?? '').trim();
  const description = String(b?.description ?? '');
  if (!projectId || !sourceBranch || !targetBranch) return c.json({ error: 'projectId / sourceBranch / targetBranch required' }, 400);
  if (!title) return c.json({ error: '请填写 MR 标题' }, 400);
  if (sourceBranch === targetBranch) return c.json({ error: '源分支和目标分支不能相同' }, 400);
  const assigneeId = Number(b?.assigneeId) || null;
  const labels = Array.isArray(b?.labels)
    ? b.labels.map((s: unknown) => String(s).trim()).filter(Boolean)
    : String(b?.labels ?? '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const removeSourceBranch = b?.removeSourceBranch === true;
  try {
    const mr = await createMr(projectId, { sourceBranch, targetBranch, title, description, assigneeId, labels, removeSourceBranch });
    broadcast('gitlab', { action: 'mr', iid: mr.iid });
    return c.json({ data: mr }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.post('/api/gitlab/mr/review', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const projectId = String(b?.projectId ?? '');
  const iid = Number(b?.iid ?? 0);
  const post = b?.post !== false;
  if (!projectId || !iid) return c.json({ error: 'projectId / iid required' }, 400);
  try {
    const [mr, files] = await Promise.all([getMr(projectId, iid), getMrDiff(projectId, iid)]);
    if (!files.length) return c.json({ error: '这个 MR 没有 diff（可能已合并或没有变更）' }, 400);
    const cfg = (b?.modelId ? getModel(String(b.modelId)) : null) ?? getDefaultModel();
    if (!cfg || !/^https?:/i.test(cfg.baseUrl) || !cfg.apiKey) {
      return c.json({ error: '需要一个可直连的模型（OpenAI 兼容地址 + API Key）来做审查' }, 400);
    }
    const diff = diffToPrompt(files);
    const report = await completeChat(
      { baseUrl: cfg.baseUrl, apiKey: cfg.apiKey, model: cfg.model },
      [
        {
          role: 'system',
          content: [
            '你是严格但务实的资深代码评审。只根据给出的 diff 评审，不要编造没出现的代码。',
            '输出 Markdown，结构固定：',
            '## 结论（可合并 / 需修改后合并 / 不建议合并）',
            '## 必须修改（逐条，带文件与行号线索）',
            '## 建议修改',
            '## 风险点（安全、并发、事务、兼容性、性能）',
            '## 测试建议',
            '中文回答，简洁，避免空话。',
          ].join('\n'),
        },
        {
          role: 'user',
          content: `MR !${iid}：${mr.title}\n${mr.sourceBranch} → ${mr.targetBranch}，作者 ${mr.author}，共 ${files.length} 个文件。\n\n${diff}`,
        },
      ],
      { temperature: 0.2, maxTokens: 2200 },
    );

    let posted = false;
    let noteUrl = '';
    if (post) {
      const note = await postMrNote(projectId, iid, `## S-BOT 自动评审\n\n${report.slice(0, 12000)}\n\n---\n由 S-BOT 生成，仅供参考。`);
      posted = true;
      noteUrl = note.url;
    }

    const msg = addGitlabMessage({
      kind: 'review',
      title: `MR !${iid} 评审完成：${mr.title}`,
      body: report,
      url: mr.webUrl,
      projectId,
      projectName: '',
      mrIid: iid,
    });
    broadcast('gitlab', { action: 'message', id: msg.id });
    return c.json({ data: { report, posted, noteUrl, messageId: msg.id, files: files.length, model: cfg.name } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

/** 测试结果回传：给 MR 的 head commit 写一条 commit status */
app.post('/api/gitlab/mr/status', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const projectId = String(b?.projectId ?? '');
  const iid = Number(b?.iid ?? 0);
  const state = String(b?.state ?? 'success');
  if (!projectId || !iid) return c.json({ error: 'projectId / iid required' }, 400);
  try {
    const mr = await getMr(projectId, iid);
    if (!mr.sha) return c.json({ error: '拿不到 MR 的 head commit' }, 400);
    await setCommitStatus(projectId, mr.sha, {
      state: state as 'pending' | 'running' | 'success' | 'failed' | 'canceled',
      name: String(b?.name ?? 'sbot-test'),
      description: String(b?.description ?? ''),
      targetUrl: String(b?.targetUrl ?? mr.webUrl),
    });
    const msg = addGitlabMessage({
      kind: 'test',
      title: `MR !${iid} 测试结果：${state}`,
      body: String(b?.description ?? ''),
      url: mr.webUrl,
      projectId,
      mrIid: iid,
    });
    broadcast('gitlab', { action: 'message', id: msg.id });
    return c.json({ data: { ok: true, messageId: msg.id } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 502);
  }
});

app.get('/api/gitlab/messages', (c) => c.json({ data: listGitlabMessages() }));

/** 同步 MR 上的 AI 审查报告（GitLab CI 的评论标记 / S-BOT 自己发的评论） */
let lastReviewSyncAt = 0;
app.post('/api/gitlab/reviews/sync', async (c) => {
  const force = c.req.query('force') === '1';
  if (!force && Date.now() - lastReviewSyncAt < 60_000) {
    return c.json({ data: { skipped: true, created: 0, updated: 0, scanned: 0, errors: [] as string[] } });
  }
  lastReviewSyncAt = Date.now();
  const links = listGitlabLinks();
  let created = 0;
  let updated = 0;
  let scanned = 0;
  const errors: string[] = [];
  for (const link of links) {
    try {
      const mrs = await listMrs(link.projectId, 'opened');
      for (const mr of mrs) {
        scanned += 1;
        const notes = await listMrNotes(link.projectId, mr.iid);
        let hit: { note: typeof notes[number]; parsed: ReturnType<typeof extractReviewNote> } | null = null;
        for (const note of notes) {
          const parsed = extractReviewNote(note.body);
          if (parsed) { hit = { note, parsed }; break; }
        }
        if (!hit || !hit.parsed) continue;
        const id = `glr_${link.projectId}_${mr.iid}`;
        const before = getGitlabMessage(id);
        const source = hit.note.body.includes('<!-- ai-code-review -->') ? 'gitlab-ci' : 'sbot';
        const outcome = upsertGitlabReview({
          id,
          title: `AI 审查 · MR !${mr.iid} ${mr.title}`,
          body: hit.parsed.clean || '（报告正文为空）',
          url: mr.webUrl,
          projectId: link.projectId,
          projectName: link.projectName,
          mrIid: mr.iid,
          externalId: `note:${hit.note.id}`,
          result: hit.parsed.result,
          meta: {
            projectPath: link.projectPath,
            projectName: link.projectName,
            mrTitle: mr.title,
            sourceBranch: mr.sourceBranch,
            targetBranch: mr.targetBranch,
            sha: mr.sha,
            noteId: hit.note.id,
            noteUpdatedAt: hit.note.updatedAt,
            noteAuthor: hit.note.author,
            source,
            taskId: (before?.meta as Record<string, unknown> | undefined)?.taskId ?? null,
          },
        });
        if (outcome === 'created') created += 1;
        if (outcome === 'updated') updated += 1;
        if (outcome) broadcast('gitlab', { action: 'review', id });
      }
    } catch (e) {
      errors.push(`${link.projectName || link.projectPath}: ${String((e as Error).message ?? e)}`);
    }
  }
  return c.json({ data: { skipped: false, created, updated, scanned, errors } });
});

/** 把审查通知生成任务：默认绑定会话 + 默认指派该会话的智能体 */
app.post('/api/gitlab/messages/:id/task', async (c) => {
  const id = c.req.param('id');
  const msg = getGitlabMessage(id);
  if (!msg) return c.json({ error: 'message not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const links = listGitlabLinks().filter((l) => l.projectId === msg.projectId);
  const conversationId = b?.conversationId ? String(b.conversationId) : (links[0]?.conversationId ?? null);
  let assigneeId = b?.assigneeId ? String(b.assigneeId) : null;
  if (!assigneeId && conversationId) {
    const conv = getConversation(conversationId);
    assigneeId = conv?.members.find((m) => m.memberType === 'agent')?.memberId ?? null;
  }
  const isBlock = String(msg.result ?? '').toUpperCase() === 'BLOCK';
  const mrLabel = (msg.title || '').replace(/^AI 审查\s*·\s*/, '');
  const title = String(b?.title ?? '').trim() || `${isBlock ? '修复' : '跟进'} ${mrLabel} 的审查问题`;
  const description = String(b?.description ?? '').trim() || [
    msg.body,
    '',
    '---',
    `MR：${msg.url}`,
    msg.meta?.projectPath ? `项目：${String(msg.meta.projectPath)}` : '',
    msg.meta?.sourceBranch ? `分支：${String(msg.meta.sourceBranch)} → ${String(msg.meta.targetBranch ?? '')}` : '',
  ].filter(Boolean).join('\n');
  const task = createTask({
    title,
    description,
    conversationId,
    creatorName: 'GitLab 审查',
    priority: isBlock ? 'high' : 'mid',
    assigneeId,
  });
  setTaskMr(task.id, msg.url, msg.title);
  patchGitlabMessageMeta(id, { taskId: task.id, taskTitle: task.title, taskConversationId: conversationId });
  broadcast('task', task, conversationId ?? undefined);
  return c.json({ data: { task: getTask(task.id) ?? task, conversationId, assigneeId } }, 201);
});

app.post('/api/gitlab/messages/read', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  if (b?.all === true) markAllGitlabMessagesRead();
  else if (b?.id) markGitlabMessageRead(String(b.id));
  return c.json({ data: { unread: gitlabUnreadCount() } });
});

/** 同步已绑定仓库的 MR，新出现的 MR 生成一条通知 */
app.post('/api/gitlab/sync', async (c) => {
  const links = listGitlabLinks();
  let added = 0;
  const errors: string[] = [];
  for (const link of links) {
    try {
      const mrs = await listMrs(link.projectId, 'opened');
      for (const mr of mrs) {
        const id = `glm_${link.projectId}_${mr.iid}_${mr.updatedAt}`;
        if (hasGitlabMessage(id)) continue;
        addGitlabMessage({
          id,
          kind: 'mr',
          title: `MR !${mr.iid} ${mr.title}`,
          body: `${mr.author}：${mr.sourceBranch} → ${mr.targetBranch}${mr.draft ? '\n（草稿）' : ''}`,
          url: mr.webUrl,
          projectId: link.projectId,
          projectName: link.projectName,
          mrIid: mr.iid,
        });
        added += 1;
      }
    } catch (e) {
      errors.push(`${link.projectName || link.projectPath}: ${String((e as Error).message ?? e)}`);
    }
  }
  if (added) broadcast('gitlab', { action: 'sync', added });
  return c.json({ data: { added, unread: gitlabUnreadCount(), errors } });
});

/* ---------- 消息中心：GitLab + 技术组件中心公告 ---------- */

/** 统一未读/来源状态 */
app.get('/api/messages/status', (c) => {
  const s = getSettings();
  const glUnread = gitlabUnreadCount();
  const notice = centerNoticeStatus();
  return c.json({
    data: {
      unread: glUnread + notice.unread,
      bySource: { gitlab: glUnread, 'center-notice': notice.unread },
      gitlab: { configured: gitlabConfigured(), baseUrl: s.gitlabBaseUrl, unread: glUnread },
      center: {
        url: notice.url,
        lastSyncAt: notice.lastSyncAt,
        lastError: notice.lastError,
        syncing: notice.syncing,
        unread: notice.unread,
      },
    },
  });
});

/** 统一消息列表：GitLab 通知 + 中心公告，置顶优先、时间倒序 */
app.get('/api/messages', (c) => {
  const source = c.req.query('source');
  return c.json({ data: listUnifiedMessages(source) });
});

/** 标记已读：单条 / 按来源全部 / 全部 */
app.post('/api/messages/read', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  if (b?.all === true) {
    markAllGitlabMessagesRead();
    markAllCenterNoticesRead();
  } else if (b?.source === 'gitlab') {
    markAllGitlabMessagesRead();
  } else if (b?.source === 'center-notice') {
    markAllCenterNoticesRead();
  } else if (b?.id) {
    const id = String(b.id);
    if (id.startsWith('notice_')) markCenterNoticeRead(id);
    else markGitlabMessageRead(id);
  }
  const unread = gitlabUnreadCount() + centerNoticesUnreadCount();
  return c.json({ data: { unread } });
});

/** 手动立即同步中心公告 */
app.post('/api/notices/sync', async (c) => {
  const r = await syncCenterNotices();
  return c.json({ data: r });
});

/** 把一条中心公告生成任务，或交给智能体解读 */
app.post('/api/notices/:id/task', async (c) => {
  const id = c.req.param('id');
  const notice = getCenterNotice(id);
  if (!notice) return c.json({ error: 'notice not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const mode: 'interpret' | 'task' = b?.mode === 'interpret' ? 'interpret' : 'task';
  const conversationId = b?.conversationId ? String(b.conversationId) : null;
  let assigneeId = b?.assigneeId ? String(b.assigneeId) : null;
  if (!assigneeId && conversationId) {
    const conv = getConversation(conversationId);
    assigneeId = conv?.members.find((m) => m.memberType === 'agent')?.memberId ?? null;
  }
  if (!assigneeId) assigneeId = listAgents()[0]?.id ?? null;
  const title = String(b?.title ?? '').trim()
    || `${mode === 'interpret' ? '解读公告' : '跟进公告'}：${notice.title.slice(0, 80)}`;
  const when = notice.publishTime
    ? new Date(notice.publishTime).toLocaleString('zh-CN', { hour12: false })
    : '';
  const defaultDescription = mode === 'interpret'
    ? [
      `公告标题：${notice.title}`,
      notice.author ? `发布人：${notice.author}` : '',
      when ? `发布时间：${when}` : '',
      '',
      '公告正文：',
      notice.body || '（公告没有正文）',
      '',
      '---',
      '请解读这篇技术组件中心公告：',
      '1. 用简明语言概括公告的核心内容和适用范围；',
      '2. 标出对当前团队/项目的关键影响、风险和需要采取的行动；',
      '3. 给出可执行的后续建议。',
    ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n')
    : [
      `公告标题：${notice.title}`,
      notice.author ? `发布人：${notice.author}` : '',
      when ? `发布时间：${when}` : '',
      '',
      '公告正文：',
      notice.body || '（公告没有正文）',
      '',
      '---',
      '请阅读以上技术组件中心公告，梳理需要落实的事项并跟进完成；如有需要确认的信息，请在任务或会话中说明。',
    ].filter((line, idx, arr) => line !== '' || (idx > 0 && arr[idx - 1] !== '')).join('\n');
  const description = String(b?.description ?? '').trim() || defaultDescription;
  const priority = (['high', 'mid', 'low'].includes(String(b?.priority)) ? b.priority : 'mid') as 'high' | 'mid' | 'low';
  const task = createTask({
    title,
    description,
    conversationId,
    creatorName: '中心公告',
    priority,
    assigneeId,
    source: 'center',
  });
  patchCenterNoticeMeta(id, {
    taskId: task.id,
    taskTitle: task.title,
    taskConversationId: conversationId,
    taskMode: mode,
  });
  broadcast('task', task, conversationId ?? undefined);
  return c.json({ data: { task: getTask(task.id) ?? task, conversationId, assigneeId } }, 201);
});

/** 任务关联 MR */
app.post('/api/tasks/:id/mr', async (c) => {
  const id = c.req.param('id');
  if (!getTask(id)) return c.json({ error: 'task not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  setTaskMr(id, String(b?.url ?? ''), String(b?.title ?? ''));
  return c.json({ data: getTask(id) });
});

/* ---------- 任务代码工作区（Worktree）、Diff 审查与提交/MR ---------- */

function taskWorkspaceDir(task: NonNullable<ReturnType<typeof getTask>>): string {
  if (task.worktreePath && existsSync(task.worktreePath)) return task.worktreePath;
  if (task.repoDir && existsSync(task.repoDir)) return task.repoDir;
  if (task.conversationId) return workspaceDirFor(task.conversationId);
  return '';
}

/** 为任务创建独立 Git Worktree（只有 Git 仓库根目录可用） */
app.post('/api/tasks/:id/worktree', async (c) => {
  const id = c.req.param('id');
  const task = getTask(id);
  if (!task) return c.json({ error: 'task not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  if (task.workspaceMode === 'worktree' && task.worktreePath && existsSync(task.worktreePath)) {
    return c.json({ data: task });
  }
  let repoDir = String(b?.repoDir ?? '').trim() || task.repoDir || '';
  if (!repoDir && task.conversationId) {
    const conv = getConversation(task.conversationId);
    if (conv?.workspaceDir) repoDir = conv.workspaceDir;
  }
  if (!repoDir) return c.json({ error: '请先选择 Git 仓库根目录，再创建独立工作区' }, 400);
  const st = await gitStatus(repoDir);
  if (!st.isGit) return c.json({ error: st.error || '所选目录不是 Git 仓库' }, 400);
  const repoRoot = resolve(st.root || repoDir);
  const baseCommit = await gitRevParse(repoRoot, 'HEAD');
  if (!baseCommit) return c.json({ error: '仓库还没有任何提交，无法创建独立工作区' }, 400);
  const baseBranch = String(b?.baseBranch ?? '').trim() || st.branch || 'HEAD';
  const safeId = task.id.replace(/[^a-zA-Z0-9_-]/g, '').slice(-36);
  const branchName = (String(b?.branchName ?? '').trim() || `sbot/${safeId}`).slice(0, 100);
  const worktreePath = join(dataDir, 'worktrees', task.id);
  const r = await gitWorktreeAdd(repoRoot, branchName, worktreePath, baseBranch);
  if (!r.ok) return c.json({ error: r.error || '创建独立工作区失败' }, 400);
  updateTask(id, {
    workspaceMode: 'worktree',
    repoDir: repoRoot,
    worktreePath,
    baseBranch,
    branchName,
    baseCommit,
  });
  const fresh = getTask(id);
  broadcast('task', fresh, fresh?.conversationId ?? undefined);
  return c.json({ data: fresh });
});

/** 移除任务的独立 Worktree（有未提交改动时需 force） */
app.post('/api/tasks/:id/worktree/remove', async (c) => {
  const id = c.req.param('id');
  const task = getTask(id);
  if (!task) return c.json({ error: 'task not found' }, 404);
  if (!task.worktreePath) return c.json({ error: '该任务没有独立工作区' }, 400);
  const b = await c.req.json().catch(() => ({} as any));
  const repoDir = task.repoDir || (task.conversationId ? conversationWorkspaceDir(task.conversationId) || '' : '');
  if (!repoDir) return c.json({ error: '找不到原仓库目录' }, 400);
  const r = await gitWorktreeRemove(repoDir, task.worktreePath, b?.force === true);
  if (!r.ok) return c.json({ error: r.error || '移除独立工作区失败', code: r.code }, 400);
  updateTask(id, {
    workspaceMode: 'shared',
    worktreePath: '',
    branchName: '',
    baseBranch: '',
    baseCommit: '',
  });
  const fresh = getTask(id);
  broadcast('task', fresh, fresh?.conversationId ?? undefined);
  return c.json({ data: fresh });
});

app.get('/api/tasks/:id/git/status', async (c) => {
  const task = getTask(c.req.param('id'));
  if (!task) return c.json({ error: 'task not found' }, 404);
  const dir = taskWorkspaceDir(task);
  if (!dir) return c.json({ error: '任务还没有关联代码目录或独立工作区' }, 400);
  return c.json({ data: await gitStatus(dir) });
});

app.get('/api/tasks/:id/git/diff', async (c) => {
  const task = getTask(c.req.param('id'));
  if (!task) return c.json({ error: 'task not found' }, 404);
  const dir = taskWorkspaceDir(task);
  if (!dir) return c.json({ error: '任务还没有关联代码目录或独立工作区' }, 400);
  const file = String(c.req.query('file') ?? '').trim();
  if (!file) return c.json({ error: 'file required' }, 400);
  const scope = c.req.query('scope') === 'cached' ? 'cached' : 'unstaged';
  return c.json({ data: await gitFileDiff(dir, file, scope) });
});

app.post('/api/tasks/:id/git/suggest-message', async (c) => {
  const task = getTask(c.req.param('id'));
  if (!task) return c.json({ error: 'task not found' }, 404);
  const dir = taskWorkspaceDir(task);
  const st = dir ? await gitStatus(dir) : null;
  let message = `${task.title}`.slice(0, 72);
  const cfg = toConfig(getDefaultModel());
  if (cfg?.apiKey) {
    try {
      const summary = st?.files.slice(0, 30).map((f) => `${f.status}: ${f.path}`).join('\n') || '（无文件状态）';
      const text = await completeChat(cfg, [
        { role: 'system', content: '你是 Git 提交助手。根据任务标题和变更文件，只输出一条简洁的中文 commit message（建议 conventional commits 风格，如 feat/fix/chore/docs/refactor，不超过 72 字），不要输出解释和引号。' },
        { role: 'user', content: `任务：${task.title}\n描述：${task.description || '（无）'}\n变更文件：\n${summary}` },
      ], { temperature: 0.2, maxTokens: 120 });
      const clean = text.trim().split(/\r?\n/)[0]?.replace(/^["'`]|["'`]$/g, '').trim();
      if (clean) message = clean.slice(0, 120);
    } catch { /* 模型不可用时使用任务标题 */ }
  }
  return c.json({ data: { message } });
});

app.post('/api/tasks/:id/git/commit', async (c) => {
  const id = c.req.param('id');
  const task = getTask(id);
  if (!task) return c.json({ error: 'task not found' }, 404);
  const dir = taskWorkspaceDir(task);
  if (!dir) return c.json({ error: '任务还没有关联代码目录或独立工作区' }, 400);
  const b = await c.req.json().catch(() => ({} as any));
  const message = String(b?.message ?? '').trim();
  if (!message) return c.json({ error: '请填写提交信息' }, 400);
  const st = await gitStatus(dir);
  if (!st.isGit) return c.json({ error: st.error || '不是 Git 仓库' }, 400);
  const wanted = Array.isArray(b?.files) ? b.files.map(String).filter(Boolean) : null;
  const targets = wanted && wanted.length ? wanted : st.files.map((f) => f.path);
  if (!targets.length) return c.json({ error: '没有可提交的改动' }, 400);
  for (const file of targets) {
    const r = await gitStage(dir, file, true);
    if (!r.ok) return c.json({ error: r.error || `暂存失败：${file}` }, 400);
  }
  const result = await gitCommit(dir, message);
  if (result.ok) broadcast('git', { conversationId: task.conversationId ?? '', action: 'task-commit', taskId: id });
  return c.json({ data: result });
});

app.post('/api/tasks/:id/git/push', async (c) => {
  const id = c.req.param('id');
  const task = getTask(id);
  if (!task) return c.json({ error: 'task not found' }, 404);
  const dir = taskWorkspaceDir(task);
  if (!dir) return c.json({ error: '任务还没有关联代码目录或独立工作区' }, 400);
  const st = await gitStatus(dir);
  if (!st.isGit) return c.json({ error: st.error || '不是 Git 仓库' }, 400);
  if (['main', 'master'].includes(st.branch)) {
    return c.json({ error: '禁止直接推送主分支，请先为任务创建独立 Worktree/分支' }, 400);
  }
  const b = await c.req.json().catch(() => ({} as any));
  const result = await gitPush(dir, b?.setUpstream !== false);
  return c.json({ data: result });
});

app.post('/api/tasks/:id/git/mr', async (c) => {
  const id = c.req.param('id');
  const task = getTask(id);
  if (!task) return c.json({ error: 'task not found' }, 404);
  const dir = taskWorkspaceDir(task);
  if (!dir) return c.json({ error: '任务还没有关联代码目录或独立工作区' }, 400);
  const b = await c.req.json().catch(() => ({} as any));
  const link = task.conversationId ? getGitlabLink(task.conversationId) : null;
  const projectId = String(b?.projectId ?? link?.projectId ?? '').trim();
  if (!projectId) return c.json({ error: '请先给关联会话绑定 GitLab 仓库，或指定 GitLab 项目 ID' }, 400);
  const st = await gitStatus(dir);
  if (!st.isGit) return c.json({ error: st.error || '不是 Git 仓库' }, 400);
  if (['main', 'master'].includes(st.branch)) {
    return c.json({ error: '禁止从主分支直接创建 MR，请使用任务独立 Worktree/分支' }, 400);
  }
  const pushed = await gitPush(dir, true);
  if (!pushed.ok) return c.json({ error: pushed.error || '推送分支失败' }, 400);
  const sourceBranch = String(b?.sourceBranch ?? st.branch).trim();
  const targetBranch = String(b?.targetBranch ?? task.baseBranch ?? link?.branch ?? 'main').trim();
  if (sourceBranch === targetBranch) return c.json({ error: '源分支与目标分支不能相同' }, 400);
  const title = String(b?.title ?? task.title).trim() || task.title;
  const description = String(b?.description ?? `任务：${task.title}\n\n${task.description || ''}\n\n由 S-BOT 任务创建。`).trim();
  try {
    const mr = await createMr(projectId, { sourceBranch, targetBranch, title, description });
    setTaskMr(id, mr.webUrl, mr.title);
    updateTask(id, { status: task.status === 'done' ? task.status : 'awaiting' });
    const fresh = getTask(id);
    broadcast('task', fresh, fresh?.conversationId ?? undefined);
    return c.json({ data: { mr, task: fresh } }, 201);
  } catch (e) {
    return c.json({ error: String((e as Error)?.message ?? e) }, 502);
  }
});

/** 代码回退：仅限任务独立 Worktree，回退到创建时的基准提交（需用户确认） */
app.post('/api/tasks/:id/rewind-code', async (c) => {
  const id = c.req.param('id');
  const task = getTask(id);
  if (!task) return c.json({ error: 'task not found' }, 404);
  if (!task.worktreePath || !task.baseCommit) {
    return c.json({ error: '只有启用了独立 Worktree 的任务才能回退代码' }, 400);
  }
  const r = await gitResetHard(task.worktreePath, task.baseCommit);
  if (!r.ok) return c.json({ error: r.error || '代码回退失败' }, 400);
  if (task.assigneeId) {
    addAgentFeedback({ agentId: task.assigneeId, rating: 'rework', source: 'rewind', taskId: task.id, conversationId: task.conversationId ?? '', note: `任务代码回退到基准提交：${task.title}` });
  }
  return c.json({ data: r });
});

/** ---------- 会话工作区（代码面板） ---------- */

/** 弹系统文件夹选择框（桌面端）：拖拽拿不到路径时的兜底 */
app.post('/api/dialog/pick-folder', async (c) => {
  if (process.platform !== 'win32') return c.json({ error: '仅 Windows 桌面端支持' }, 400);
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null;',
    '$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
    "$d.Description = '选择代码目录';",
    '$d.ShowNewFolderButton = $false;',
    'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
  ].join(' ');
  const picked = await new Promise<string>((done) => {
    execFile('powershell', ['-NoProfile', '-STA', '-Command', script], { windowsHide: true, timeout: 300000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      done(err ? '' : String(stdout || '').trim());
    });
  });
  return c.json({ data: { path: picked } });
});

/** 绑定/解绑会话的代码目录（把仓库文件夹拖到会话上） */
app.get('/api/conversations/:id/workspace', (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  const bound = conversationWorkspaceDir(id);
  return c.json({ data: { dir: bound || workspaceDirFor(id), external: !!bound } });
});

app.post('/api/conversations/:id/workspace', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  const b = await c.req.json().catch(() => ({} as any));
  const input = String(b?.path ?? '').trim();
  if (!input) return c.json({ error: 'path required' }, 400);
  let dir = '';
  try {
    dir = resolve(input);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) return c.json({ error: '不是有效的文件夹：' + input }, 400);
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 400);
  }
  const prevDir = conversationWorkspaceDir(id);
  setConversationWorkspaceDir(id, dir);
  // 换目录后必须重新开引擎会话，否则智能体还在旧目录里干活
  const reset = resetAgentSessions(id);
  // 改动基线放到后台建：大仓库 git add 可能要几十秒，不能卡住绑定接口和后面的提问。
  // 同一目录且已有基线时保留旧基线，避免每次重拖都重新扫描整个仓库。
  const sameDir = !!prevDir && resolve(prevDir).toLowerCase() === resolve(dir).toLowerCase();
  if (!(sameDir && hasReadyBaseline(dir))) {
    void refreshGitBaseline(dir).catch(() => { /* 建立失败就跳过改动追踪 */ });
  }
  broadcast('conversations', { action: 'update', conversationId: id });
  return c.json({ data: { dir, external: true, resetSessions: reset } }, 201);
});

app.delete('/api/conversations/:id/workspace', (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);
  setConversationWorkspaceDir(id, '');
  resetAgentSessions(id);
  broadcast('conversations', { action: 'update', conversationId: id });
  return c.json({ data: { dir: workspaceDirFor(id), external: false } });
});

/** 展示目录统一用会话根目录：智能体既可能写在根目录，也可能写在自己的子目录里 */
function pickWorkspaceDir(conversationId: string): { root: string; dir: string } {
  const root = workspaceDirFor(conversationId);
  return { root, dir: root };
}

/** ---------- 本地 Git（代码目录） ---------- */

function gitWorkspaceDir(conversationId: string): string | null {
  if (!getConversation(conversationId)) return null;
  return workspaceDirFor(conversationId);
}

/** 智能体正在执行任务时，禁止任何会改仓库状态的 Git 操作 */
function gitBusyGuard(conversationId: string) {
  if (!activeRuns.has(conversationId)) return null;
  return {
    ok: false,
    output: '',
    code: 'agent-running',
    error: '智能体正在执行任务，暂时不能暂存、提交、拉取、推送或处理合并；请等这一轮结束再操作',
  };
}

app.get('/api/git/:conversationId/status', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: await gitStatus(dir) });
});

app.get('/api/git/:conversationId/log', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const limit = Number(c.req.query('limit')) || 30;
  return c.json({ data: await gitLog(dir, limit) });
});

app.get('/api/git/:conversationId/commit/:hash', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: await gitCommitDetail(dir, c.req.param('hash')) });
});

app.post('/api/git/:conversationId/stage', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  const file = String(b?.file ?? b?.path ?? '');
  if (!file) return c.json({ error: 'file required' }, 400);
  return c.json({ data: await gitStage(dir, file, b?.stage !== false) });
});

app.post('/api/git/:conversationId/commit', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitCommit(dir, String(b?.message ?? '')) });
});

app.post('/api/git/:conversationId/pull', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  return c.json({ data: await gitPull(dir) });
});

app.post('/api/git/:conversationId/push', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitPush(dir, b?.setUpstream === true) });
});

app.post('/api/git/:conversationId/conflict/resolve', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  const file = String(b?.file ?? '');
  const strategy = b?.strategy === 'theirs' ? 'theirs' : b?.strategy === 'ours' ? 'ours' : null;
  if (!file || !strategy) return c.json({ error: 'file / strategy required' }, 400);
  return c.json({ data: await gitResolveConflict(dir, file, strategy) });
});

app.get('/api/git/:conversationId/conflict/file', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const file = String(c.req.query('file') ?? '');
  if (!file) return c.json({ error: 'file required' }, 400);
  return c.json({ data: await gitConflictFile(dir, file) });
});

app.post('/api/git/:conversationId/conflict/mark-resolved', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  const file = String(b?.file ?? '');
  if (!file) return c.json({ error: 'file required' }, 400);
  return c.json({ data: await gitMarkResolved(dir, file) });
});

app.post('/api/git/:conversationId/merge/continue', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  return c.json({ data: await gitMergeContinue(dir) });
});

app.post('/api/git/:conversationId/merge/abort', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  return c.json({ data: await gitMergeAbort(dir) });
});

app.post('/api/git/:conversationId/fetch', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  return c.json({ data: await gitFetch(dir) });
});

app.get('/api/git/:conversationId/diff', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const file = String(c.req.query('file') ?? '');
  if (!file) return c.json({ error: 'file required' }, 400);
  const scope = c.req.query('scope') === 'cached' ? 'cached' : 'unstaged';
  return c.json({ data: await gitFileDiff(dir, file, scope) });
});

app.get('/api/git/:conversationId/cached-diff', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: await gitCachedDiff(dir) });
});

app.post('/api/git/:conversationId/stage-hunks', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  const file = String(b?.file ?? '');
  const scope = b?.scope === 'cached' ? 'cached' : 'unstaged';
  const hunks = Array.isArray(b?.hunks) ? b.hunks.map(Number) : [];
  if (!file || !hunks.length) return c.json({ error: 'file / hunks required' }, 400);
  return c.json({ data: await gitStageHunks(dir, file, scope, hunks) });
});

app.post('/api/git/:conversationId/discard', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  const file = String(b?.file ?? '');
  if (!file) return c.json({ error: 'file required' }, 400);
  return c.json({ data: await gitDiscardFile(dir, file) });
});

app.post('/api/git/:conversationId/undo-commit', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  return c.json({ data: await gitUndoLastCommit(dir) });
});

app.post('/api/git/:conversationId/stash', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitStashSave(dir, typeof b?.message === 'string' ? b.message : undefined) });
});

app.post('/api/git/:conversationId/stash/pop', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitStashPop(dir, typeof b?.ref === 'string' ? b.ref : undefined) });
});

app.get('/api/git/:conversationId/stash/list', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: await gitStashList(dir) });
});

app.post('/api/git/:conversationId/stash/drop', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitStashDrop(dir, String(b?.ref ?? '')) });
});

app.post('/api/git/:conversationId/stash/finish', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitStashFinish(dir, typeof b?.ref === 'string' ? b.ref : undefined) });
});

app.post('/api/git/:conversationId/cancel', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: { ok: true, cancelled: cancelGitNetwork(dir) } });
});

app.get('/api/git/:conversationId/branches', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  return c.json({ data: await gitBranches(dir) });
});

app.post('/api/git/:conversationId/branch/switch', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitSwitchBranch(dir, String(b?.name ?? '')) });
});

app.post('/api/git/:conversationId/branch/create', async (c) => {
  const dir = gitWorkspaceDir(c.req.param('conversationId'));
  if (!dir) return c.json({ error: 'conversation not found' }, 404);
  const busy = gitBusyGuard(c.req.param('conversationId'));
  if (busy) return c.json({ data: busy });
  const b = await c.req.json().catch(() => ({} as any));
  return c.json({ data: await gitCreateBranch(dir, String(b?.name ?? '')) });
});

app.get('/api/workspace/:conversationId/changes', async (c) => {
  const { root, dir } = pickWorkspaceDir(c.req.param('conversationId'));
  if (!existsSync(dir)) return c.json({ data: { dir, root, changes: { git: false, files: [], added: 0, removed: 0 } } });
  // 基线在后台建，不阻塞面板刷新（没建好时先返回空列表和提示）
  void ensureGitBaseline(root).catch(() => { /* ignore */ });
  const changes = await workspaceChanges(root, dir);
  return c.json({ data: { dir, root, changes } });
});

app.get('/api/workspace/:conversationId/tree', async (c) => {
  const { root, dir } = pickWorkspaceDir(c.req.param('conversationId'));
  if (!existsSync(dir)) return c.json({ data: { dir, root, entries: [], truncated: false, changes: { git: false, files: [], added: 0, removed: 0 } } });
  void ensureGitBaseline(root).catch(() => { /* ignore */ });
  const changes = await workspaceChanges(root, dir);
  const tree = listTree(dir);
  return c.json({ data: { dir, root, entries: tree.entries, truncated: tree.truncated, changes } });
});

/** 懒加载文件树：只列一层目录 */
app.get('/api/workspace/:conversationId/ls', async (c) => {
  const { root, dir } = pickWorkspaceDir(c.req.param('conversationId'));
  const rel = safeRel(dir, String(c.req.query('dir') ?? ''));
  if (rel === null) return c.json({ error: '非法路径' }, 400);
  if (!existsSync(dir)) return c.json({ data: { dir, root, entries: [], truncated: false } });
  const out = listDir(dir, rel);
  return c.json({ data: { dir, root, entries: out.entries, truncated: out.truncated } });
});

/** 文件树搜索（按文件名/路径，服务端递归过滤，只返回匹配项） */
app.get('/api/workspace/:conversationId/search', async (c) => {
  const { root, dir } = pickWorkspaceDir(c.req.param('conversationId'));
  const q = String(c.req.query('q') ?? '').trim();
  if (!existsSync(dir)) return c.json({ data: { dir, root, entries: [], truncated: false } });
  const out = searchFiles(dir, q);
  return c.json({ data: { dir, root, entries: out.entries, truncated: out.truncated } });
});

app.get('/api/workspace/:conversationId/file', async (c) => {
  const { root, dir } = pickWorkspaceDir(c.req.param('conversationId'));
  const rel = safeRel(dir, String(c.req.query('path') ?? ''));
  if (rel === null) return c.json({ error: '非法路径' }, 400);
  if (!rel) return c.json({ error: 'path required' }, 400);
  const abs = join(dir, rel);
  if (!existsSync(abs) || !statSync(abs).isFile()) return c.json({ error: '文件不存在' }, 404);
  try {
    const file = readWorkspaceFile(dir, rel);
    const original = file.binary || file.truncated ? { text: '', exists: false } : await originalFile(root, dir, rel);
    return c.json({ data: { ...file, original: original.text, originalExists: original.exists } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

/** 探测路径是不是文件夹（代码面板输入路径时用） */
app.get('/api/fs/stat', (c) => {
  const p = String(c.req.query('path') ?? '').trim();
  if (!p) return c.json({ error: 'path required' }, 400);
  try {
    const abs = resolve(p);
    if (!existsSync(abs)) return c.json({ data: { path: abs, exists: false, isDir: false, isFile: false } });
    const st = statSync(abs);
    return c.json({ data: { path: abs, exists: true, isDir: st.isDirectory(), isFile: st.isFile(), size: st.size } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

/** 预览智能体操作过的文件内容（文本文件） */
app.get('/api/files/preview', (c) => {
  const path = String(c.req.query('path') ?? '').trim();
  if (!path) return c.json({ error: 'path required' }, 400);
  try {
    const full = resolve(path);
    if (!existsSync(full) || !statSync(full).isFile()) return c.json({ error: '文件不存在' }, 404);
    const stat = statSync(full);
    if (stat.size > 512 * 1024) return c.json({ data: { name: basename(full), path: full, size: stat.size, binary: true } });
    const raw = readFileSync(full);
    const text = raw.toString('utf8');
    if (text.includes('\uFFFD')) return c.json({ data: { name: basename(full), path: full, size: stat.size, binary: true } });
    const clipped = text.slice(0, 50_000);
    return c.json({ data: { name: basename(full), path: full, size: stat.size, content: clipped, truncated: text.length > clipped.length } });
  } catch (e) {
    return c.json({ error: String((e as Error).message ?? e) }, 500);
  }
});

/** 在文件管理器里打开文件所在目录（文件则定位到该文件） */
app.post('/api/files/reveal', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const path = String(b?.path ?? '').trim();
  if (!path) return c.json({ ok: false, error: 'path required' }, 400);
  try {
    const isWin = process.platform === 'win32';
    const full = resolve(path);
    if (existsSync(full) && statSync(full).isFile()) {
      if (isWin) {
        spawn('explorer.exe', ['/select,', full], { detached: true, stdio: 'ignore' }).unref();
        return c.json({ ok: true });
      }
      const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
      spawn(cmd, [dirname(full)], { detached: true, stdio: 'ignore' }).unref();
      return c.json({ ok: true });
    }
    if (isWin) {
      spawn('explorer.exe', [full], { detached: true, stdio: 'ignore' }).unref();
    } else {
      const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
      spawn(cmd, [full], { detached: true, stdio: 'ignore' }).unref();
    }
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});

/** 用系统默认程序打开文件（冲突处理时调用外部编辑器） */
app.post('/api/files/open', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const path = String(b?.path ?? '').trim();
  if (!path) return c.json({ ok: false, error: 'path required' }, 400);
  try {
    const full = resolve(path);
    if (!existsSync(full)) return c.json({ ok: false, error: '文件不存在' }, 404);
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', full], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else {
      const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
      spawn(cmd, [full], { detached: true, stdio: 'ignore' }).unref();
    }
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ ok: false, error: String((e as Error).message ?? e) }, 500);
  }
});

/** 每条会话同一时刻只允许一轮在跑：新消息先等上一轮收尾，避免打进"忙碌"的会话里立刻失败 */
const activeRuns = new Map<string, { abort: () => void; done: Promise<void> }>();
/** 每个会话当前正在执行的 opencode session：新消息可以中途插话（steer）进去 */
const activeAgentSessions = new Map<string, string>();

/**
 * 正在跑的这一轮「实时快照」：切页面/切会话/刷新后，客户端可以靠它把
 * 智能体当前正在执行的步骤补回来（否则只能看到转圈或什么都没有）。
 */
interface LiveRun {
  agentId: string;
  agentName: string;
  agentRole: string;
  agentColor: string;
  agentInitial: string;
  text: string;
  tools: Array<{ toolId: string; name: string; detail: string; status: string; output?: string; durationMs?: number }>;
  startedAt: number;
}
const liveRuns = new Map<string, LiveRun>();

app.get('/api/conversations/:id/live', (c) => {
  const lr = liveRuns.get(c.req.param('id'));
  if (!lr) return c.json({ data: { running: false } });
  return c.json({ data: { running: true, ...lr } });
});

/** 会修改文件的工具名（write/edit/patch 等）：执行成功后通知前端自动打开代码面板 */
function isFileWriteTool(name: string): boolean {
  const n = String(name ?? '');
  if (!/write|edit|patch|create|append|multiedit|replace/i.test(n)) return false;
  return !/read|bash|shell|exec|command|grep|glob|list|view|search/i.test(n);
}

const FILE_CLAIM_NUDGE = [
  '你刚才的回复声称文件已经生成 / 创建 / 保存，但系统校验发现本轮没有成功写入对应文件（或者声称的文件路径不存在）。',
  '请不要只描述结果：立即实际调用写文件工具把文件写入磁盘（写到当前工作区，或用户明确指定的路径），写完后确认文件确实存在。',
  '如果确实无法写入，必须明确说明失败原因和需要用户处理的权限/路径问题，绝对不要声称已经生成。',
].join('\n');

const FILE_EXT_RE = 'md|markdown|txt|html?|css|js|jsx|ts|tsx|json|jsonl|ya?ml|xml|py|java|kt|go|rs|c|cpp|h|hpp|sh|bash|ps1|bat|cmd|sql|csv|jmx|docx?|xlsx?|pptx?|pdf|zip|tar|gz|log|toml|ini|conf|env';

/** 判断回复是否在声称“已经生成/保存了文件” */
function looksLikeFileGenerationClaim(text: string): boolean {
  const t = String(text ?? '');
  if (!t.trim()) return false;
  const hasFileSubject = new RegExp(`文件|路径|file|\\.(?:${FILE_EXT_RE})\\b`, 'i').test(t);
  if (!hasFileSubject) return false;
  return new RegExp(
    '已(?:经)?(?:重新)?(?:生成|创建|写入|保存|输出|放好)|(?:生成|创建|写入|保存)(?:好|完成)了?|写好了|保存好了|成功(?:生成|创建|写入|保存)|' +
    '文件(?:已|已经|确实)?(?:生成|创建|保存|存在|就绪)|(?:file\\s+(?:has been\\s+|is\\s+)?(?:generated|created|written|saved))|' +
    '(?:(?:successfully\\s+)?(?:generated|created|written|saved)\\s+(?:the\\s+)?file)',
    'i',
  ).test(t);
}

/** 从回复文本里提取模型声称生成的文件路径/文件名 */
function extractClaimedFiles(text: string): string[] {
  const src = String(text ?? '');
  const out = new Set<string>();
  const absRe = /(?:[A-Za-z]:[\\/]|\\\\|\/)[^\s`"'<>|，。；：、）)\]]{1,300}?\.[A-Za-z0-9]{1,8}/g;
  for (const m of src.match(absRe) ?? []) {
    const p = m.replace(/[.,;:，。；：]+$/, '');
    if (p && !/^https?:\/\//i.test(p)) out.add(p);
  }
  const tickRe = new RegExp(`[\`'"]([^\`'"\\s]{1,220}\\.(?:${FILE_EXT_RE}))[\`'"]`, 'gi');
  for (const m of src.matchAll(tickRe)) out.add(m[1]!);
  const bareRe = new RegExp(`(?:^|[\\s（(【「])((?:[A-Za-z0-9_\\-\\u4e00-\\u9fa5.]+[\\\\/])*[A-Za-z0-9_\\-\\u4e00-\\u9fa5.]+\\.(?:${FILE_EXT_RE}))(?=$|[\\s）)】」,，。；;:.!?！？])`, 'gi');
  for (const m of src.matchAll(bareRe)) {
    const name = m[1]!;
    if (/^(?:e\.g|i\.e|etc|http|https)/i.test(name)) continue;
    out.add(name);
  }
  return [...out].slice(0, 20);
}

function isAbsoluteClaimPath(p: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('/') || p.startsWith('\\\\');
}

function fileExistsForClaim(p: string, workspace: string): boolean {
  try {
    const abs = isAbsoluteClaimPath(p) ? p : join(workspace, p);
    return existsSync(abs) && statSync(abs).isFile();
  } catch {
    return false;
  }
}

/** 校验“文件已生成”的说法：返回是否属于没实际写入的虚假声明 */
function unverifiedFileClaim(text: string, workspace: string, wroteCount: number): boolean {
  if (!looksLikeFileGenerationClaim(text)) return false;
  if (wroteCount > 0) return false;
  const claimed = extractClaimedFiles(text);
  const absClaims = claimed.filter(isAbsoluteClaimPath);
  const relevant = absClaims.length ? absClaims : claimed;
  if (!relevant.length) return true;
  return relevant.every((p) => !fileExistsForClaim(p, workspace));
}

app.post('/api/conversations/:id/messages', async (c) => {
  const id = c.req.param('id');
  const conv = getConversation(id);
  if (!conv) return c.json({ error: 'conversation not found' }, 404);

  const body = await c.req.json().catch(() => ({} as any));
  const text = String(body?.text ?? '').trim();
  const parts = Array.isArray(body?.parts) ? body.parts : [];
  if (!text && parts.length === 0) return c.json({ error: 'text required' }, 400);

  // P2P 单聊：把消息转发给远端真人，不跑本地智能体
  const p2pPeer = getP2PDmPeer(id);
  if (p2pPeer) {
    const uid = c.req.header('x-sbot-user') || null;
    const author = uid ? getHuman(uid) : null;
    const own = getLanIdentity();
    const msg = addMessage({
      conversationId: id,
      authorType: uid ? 'human' : 'user',
      authorId: uid,
      authorName: author?.name ?? own.name,
      authorColor: author?.color ?? own.color,
      authorInitial: author?.initial ?? own.initial,
      role: 'user',
      text,
      parts,
    });
    try {
      await p2pPost(p2pPeer.host, p2pPeer.port, '/api/p2p/receive-dm', {
        from: {
          id: own.id,
          name: own.name,
          role: own.role,
          color: own.color,
          initial: own.initial,
          host: p2pHostAddress(),
          port: own.port || p2pHostPort(),
        },
        text,
        parts: wireParts(parts),
        ts: Date.now(),
      }, '');
      return c.json({ data: msg });
    } catch (e) {
      return c.json({ data: msg, error: `对方暂时连不上：${String((e as Error).message ?? e).slice(0, 120)}` });
    }
  }

  const history = listMessages(id, 20)
    .filter((m) => m.id !== String(body?.userMessageId ?? '') && m.status === 'done' && (m.role === 'user' || m.role === 'assistant'))
    .map((m) => {
      const extra = m.authorType === 'user' ? attachmentText(m.parts, 2500) : '';
      return {
        role: m.role as 'user' | 'assistant',
        content: [m.text, extra].filter(Boolean).join('\n\n').slice(0, 12_000),
      };
    });

  const uid = c.req.header('x-sbot-user') || null;
  const author = uid ? getHuman(uid) : null;
  const skipUserMessage = body?.skipUserMessage === true;
  let userMessage: Message;
  if (skipUserMessage) {
    // 远端真人经 P2P 发来的消息：P2P 接口已经落库了，这里只借它触发智能体，不再重复加消息/转发
    userMessage = {
      id: String(body?.userMessageId ?? `p2p_${Date.now().toString(36)}`),
      conversationId: id,
      authorType: 'human',
      authorId: null,
      role: 'user',
      text,
      parts,
      modelId: null,
      status: 'done',
      createdAt: Number(body?.userMessageAt ?? Date.now()),
    };
  } else {
    userMessage = addMessage({
      conversationId: id,
      authorType: uid ? 'human' : 'user',
      authorId: uid,
      authorName: author?.name ?? null,
      authorColor: author?.color ?? null,
      authorInitial: author?.initial ?? null,
      role: 'user',
      text,
      parts,
    });
    // P2P 群：把用户发言转发给远端真人
    void forwardGroupMessage(conv, userMessage);
    // Mattermost 私聊：把我在 S-BOT 里的回复以我的身份发回 Mattermost
    const mmText = text || parts.map((p: any) => (p?.name ? `[${String(p.name)}]` : '')).filter(Boolean).join(' ');
    if (mmText) {
      const mmErr = await forwardSbotMessageToMattermost(id, mmText);
      if (mmErr) {
        addMessage({
          conversationId: id,
          authorType: 'system',
          authorId: null,
          role: 'system',
          text: `Mattermost 发送失败：${mmErr}`,
        });
      }
    }
  }

  // 真人回复正在软等待的那条发言：让原来的 run 继续，避免再起一轮重复回复
  const pendingWait = findHumanWaitForConversation(id);
  const isWaitedHuman = !!pendingWait && !!uid && pendingWait.humanId === uid;
  if (isWaitedHuman) pendingWait!.resolve('reply');
  const suppressRun = isWaitedHuman;

  // 用户直接 @ 模拟真人：稍后自动回一句
  for (const m of humansMentioned(text, conv)) {
    const h = getHuman(m.memberId);
    if (h?.simulated) void scheduleSimulatedReply(id, h.id, Date.now());
  }

  // 和模拟真人的单聊：不用 @，发消息就回
  if (conv.type === 'dm') {
    const hm = conv.members.find((m) => m.memberType === 'human');
    const h = hm ? getHuman(hm.memberId) : null;
    if (h?.simulated) void scheduleSimulatedReply(id, h.id, Date.now());
  }

  const defaultModel = getDefaultModel();
  const targets = suppressRun ? [] : pickTargets(conv, text);
  // 群聊还没有任务时，把第一个议题理解成任务并绑定
  let autoTask: ReturnType<typeof createTask> | null = null;
  if (conv.type === 'group' && !suppressRun && text.trim()) {
    const existing = tasksForConversation(id).length;
    const prior = listMessages(id, 100).filter((m) => m.authorType !== 'system').length;
    if (!existing && prior <= 3) {
      try {
        autoTask = await inferTaskFromTopic(id, textWithAttachments(text, parts), author?.name ?? '未知');
      } catch {
        autoTask = null;
      }
    }
  }

  const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const promptText = textWithAttachments(text, parts);
  const fallback = toConfig(defaultModel);
  const runtimeMode = (process.env.SBOT_RUNTIME ?? 'auto').toLowerCase();
  // 无论什么模型（含本地 vLLM/Ollama 等无 Key 模型），只要有默认模型就走执行引擎，保证智能体始终有 shell/读文件等工具。
  // 仅在显式指定 SBOT_RUNTIME=llm/mock 时才回退纯 LLM。
  const wantsOpencode =
    runtimeMode !== 'llm' &&
    runtimeMode !== 'mock' &&
    !!defaultModel?.baseUrl;

  // 这一轮还在跑：把新消息直接插进正在执行的会话（steer），不另起一轮
  const runningSession = activeAgentSessions.get(id);
  if (runningSession && !suppressRun && !skipUserMessage) {
    const steered = await steerSession(runningSession, textWithAttachments(text, parts));
    return c.json({ data: { queued: true, steered, message: userMessage } });
  }

  return streamSSE(c, async (stream) => {
    let aborted = false;
    let clientClosed = false;
    const abortCtl = new AbortController();
    // SSE 只是视图：页面刷新/断开后不再中止后台生成，只停止继续向旧连接写事件
    const writeSSE = async (payload: { event: string; data: string }) => {
      if (clientClosed) return;
      try {
        await stream.writeSSE(payload);
      } catch {
        clientClosed = true;
      }
    };
    const runStream = { writeSSE };

    // 同一条会话还在一轮里：先等它收尾（最多 90 秒），等不到才把它掐掉接管。
    // 之前这里没有保护，新消息会直接打进还在执行/等审批的会话，几秒内空着失败。
    let finishRun!: () => void;
    const runCtl = {
      abort: () => {
        aborted = true;
        // 不在这里立刻删 liveRuns：等这一轮把已生成内容落库、finally 清理时再删，
        // 刷新后的客户端才能看到 running 直到最终消息保存完成。
        abortCtl.abort();
        resolveHumanWait(runId, 'skip');
      },
      done: new Promise<void>((r) => (finishRun = r)),
    };
    const prevRun = activeRuns.get(id);
    if (prevRun) {
      await Promise.race([prevRun.done, new Promise((r) => setTimeout(r, 90000))]);
      if (activeRuns.has(id)) prevRun.abort();
    }
    activeRuns.set(id, runCtl);

    stream.onAbort(() => {
      // 页面刷新/切走后浏览器会断开 SSE，但后台回答继续跑；只停止继续写 SSE
      clientClosed = true;
    });

    let opencodeOn = false;
    /** 回退到普通对话模型（没有执行引擎/写文件工具）时的原因，用于给用户明确提示 */
    let opencodeFallbackReason = wantsOpencode ? '' : '当前为普通对话模式或未配置可用模型';
    if (wantsOpencode) {
      try {
        opencodeOn = await ensureOpencode(defaultModel!);
        if (!opencodeOn) opencodeFallbackReason = getOpencodeStatus().error || '执行引擎未启动或版本不兼容';
      } catch (e) {
        opencodeOn = false;
        opencodeFallbackReason = String((e as Error)?.message ?? e);
      }
    }

    await writeSSE({
      event: 'run.start',
      data: JSON.stringify({
        runId,
        userMessageId: userMessage.id,
        conversationId: id,
        targets,
        runtime: opencodeOn ? 'opencode' : fallback ? 'llm' : 'mock',
      }),
    });

    // P2P 群且本机不是群主：只把发言转发给群主，由群主跑讨论，避免双端重复回复
    const p2pGroup = conv.type === 'group' ? getP2PState(id) : null;
    console.log('[run]', JSON.stringify({ conv: conv.title, mode: conv.discussionMode, targets, suppressRun, opencodeOn, p2pHost: p2pGroup?.hostId ?? null, selfId: getLanIdentity().id }));
    if (p2pGroup && p2pGroup.hostId && p2pGroup.hostId !== getLanIdentity().id) {
      console.log('[run] 本机不是 P2P 群主，转发给群主，不本地跑');
      await writeSSE({ event: 'run.end', data: '{}' });
      return;
    }

    // 群聊如果配了聊天逻辑图，按图执行
    if (autoTask) {
      await writeSSE({
        event: 'task.bound',
        data: JSON.stringify({ task: autoTask }),
      });
    }

    // 流程已跑完（已出结论）的群，后续消息走自由对话，不再按聊天逻辑重跑
    // 自由讨论模式（discussionMode=free）则直接忽略聊天逻辑图
    const freeMode = conv.discussionMode === 'free';
    const workflow = conv.type === 'group' && !suppressRun && !conv.workflowDone && !freeMode ? getWorkflow(id) : null;
    if (workflow?.enabled) {
      const wfResult = await runWorkflow({
        conv,
        graph: workflow,
        text: promptText,
        userMessageAt: userMessage.createdAt,
        userMessageId: userMessage.id,
        history,
        defaultModel,
        opencodeOn,
        aborted: () => aborted,
        signal: abortCtl.signal,
        stream: runStream,
        onPermission: (agentId, ev) => {
          const payload = {
            agentId,
            messageId: '',
            requestID: ev.requestID,
            action: ev.action,
            resources: ev.resources,
            conversationId: id,
          };
          pendingPermissions.set(ev.requestID, { ...payload, at: Date.now() });
          broadcast('permission.ask', payload, id);
        },
      });

      // P2P 群：把流程里产生的智能体发言转发给远端真人
      for (const wmsg of wfResult.produced) {
        void forwardGroupMessage(conv, wmsg);
      }

      if (!aborted) {
        const pendingTask = tasksForConversation(id, 'todo')[0];
        if (pendingTask) {
          try {
            if (await judgeTaskDone(pendingTask, defaultModel)) {
              updateTask(pendingTask.id, { status: 'awaiting' });
              const authorId = targets[targets.length - 1] ?? conv.members.find((m) => m.memberType === 'agent')?.memberId ?? null;
              const confirmMessage = addMessage({
                conversationId: id,
                authorType: 'agent',
                authorId,
                role: 'assistant',
                text: `任务「${pendingTask.title}」看起来已经完成，@${pendingTask.creatorName === '我' || pendingTask.creatorName === '未知' ? '你' : pendingTask.creatorName} 确认一下？`,
                parts: [{ type: 'task-confirm', taskId: pendingTask.id, title: pendingTask.title }],
              });
              await writeSSE({
                event: 'task.confirm',
                data: JSON.stringify({ message: confirmMessage, task: getTask(pendingTask.id) }),
              });
            }
          } catch {
            /* 判断失败不影响主流程 */
          }
        }
      }

      await writeSSE({ event: 'run.end', data: '{}' });
      return;
    }

    const produced: Array<ReturnType<typeof addMessage>> = [];
    // 自由讨论：@ 交接驱动多轮，最多 6 轮防刷屏；工作流外的普通群聊最多 2 轮
    const maxRounds = conv.type === 'dm' ? 1 : (freeMode ? 6 : (conv.maxTurns === 0 ? 2 : 1));
    let stopDiscussion = false;
    const spoken = new Set<string>();
    let roundTargets: string[] = targets;

    for (let round = 0; round < maxRounds && !stopDiscussion && roundTargets.length; round++) {
      const roundText = round === 0
        ? promptText
        : `${promptText}\n\n这是第 ${round + 1} 轮讨论。请直接回应其他智能体的观点：同意什么、反对什么、补充依据，不要重复上一轮。`;
      const nextRoundTargets = new Set<string>();

      for (const agentId of roundTargets) {
        if (aborted || stopDiscussion) break;
        if (spoken.has(agentId)) continue;
        spoken.add(agentId);
        const agent = getAgent(agentId);
        if (!agent) continue;

      // 绑定了知识库的智能体，先检索（超时/失败都不影响发言，但要把失败原因告诉模型，避免它误判知识库为空）
      let citations: Array<{ n: number; kb: string; doc: string; score: number; text: string }> = [];
      let retrievalWarning = '';
      if (agent.kbIds.length) {
        await writeSSE({ event: 'retrieval.start', data: JSON.stringify({ agentId }) });
        citations = await retrieve(text, agent.kbIds);
        if (!citations.length) retrievalWarning = ragflowLastError();
        await writeSSE({ event: 'retrieval.done', data: JSON.stringify({ agentId, count: citations.length }) });
      }

      const route = pickModelFor(agent, conv, text);
      const picked = route.model;

      const messageId = `tmp_${agentId}_${Date.now().toString(36)}`;
      await writeSSE({
        event: 'message.start',
        data: JSON.stringify({
          id: messageId,
          agentId,
          name: agent.name,
          role: agent.role,
          color: agent.color,
          initial: agent.initial,
          avatar: agent.avatar || '',
          model: opencodeOn ? (picked?.name ?? '执行引擎') : (picked?.name ?? 'mock'),
        }),
      });

      let full = '';
      let failed = false;
      let usedOpencode = false;
      // 无论走执行引擎还是普通模型，都先建立本轮实时快照，刷新后可以恢复正在回复的气泡
      liveRuns.set(id, {
        agentId,
        agentName: agent.name,
        agentRole: agent.role,
        agentColor: agent.color,
        agentInitial: agent.initial,
        text: '',
        tools: [],
        startedAt: Date.now(),
      });
      let usedModelId: string | null = picked?.id ?? null;
      /** 效能中心：记录本次智能体执行过程（耗时、工具调用、步骤），落库到 agent_runs */
      const effStartedAt = Date.now();
      const effRunId = `ar_${effStartedAt.toString(36)}_${agentId}_${Math.random().toString(36).slice(2, 6)}`;
      const effTask = tasksForConversation(id).slice().sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
      const effCategory = effTask
        ? normalizeTaskCategory(effTask.category, effTask.title, effTask.description, effTask.source ?? '')
        : inferTaskCategory('', roundText.slice(0, 400));
      const effSteps: AgentRunStep[] = [{ name: '需求理解', detail: `处理需求：${roundText.slice(0, 140)}`, status: 'ok', at: effStartedAt }];
      const effTools = new Set<string>();
      if (citations.length) {
        effSteps.push({ name: '知识库检索', detail: `检索到 ${citations.length} 条参考资料`, status: citations.length ? 'ok' : 'warn', at: Date.now(), tool: ['kb_search'] });
        effTools.add('kb_search');
      }
      /** 执行引擎这一轮是否真的动过（有输出或工具调用）：动过就别偷偷降级成无工具的普通模型 */
      let sawEvent = false;
      const tools: Array<{ type: 'tool'; toolId: string; name: string; detail: string; file?: string | null; status: string; output?: string; durationMs?: number }> = [];
      const toolStartAt = new Map<string, number>();
      /** 本次发言里改文件的工具：toolId -> 文件；执行成功后广播 workspace.changed 让前端自动打开代码面板 */
      const writeTools = new Map<string, { file: string; name: string }>();
      /** 本轮所有成功写入/修改的文件路径（用于校验模型是否真的生成文件，防止只说不做） */
      const writeSuccess: string[] = [];

      // 这个智能体属于别的客户端：让创建者机器执行，本机只协调
      const remotePeer = p2pRemotePeerOf(conv, agentId);
      let remoteUsed = false;
      if (remotePeer) {
        const localAgentId = agentId.slice(`p_${remotePeer.id}_`.length);
        const reply = await p2pRequestAgentTurn(conv, agentId, localAgentId, roundText, history);
        if (reply?.text) {
          full = reply.text;
          { const lr = liveRuns.get(id); if (lr) lr.text = full; }
        } else {
          full = '（对方机器暂时没有响应，稍后再试一次）';
          failed = true;
        }
        remoteUsed = true;
      }

      let opencodeFailedModelId = '';
      if (!remoteUsed && opencodeOn) {
        try {
          await withModelSlot(
            { modelId: picked?.id ?? '', modelName: picked?.name ?? '执行引擎', kind: 'opencode', label: agent.name, conversationId: id, agentId },
            async () => {
          const sess = await ensureSession(id, agent, picked);
          usedOpencode = true;
          // 记下这一轮正在用哪个会话：新消息可以中途插话（steer）进来
          activeAgentSessions.set(id, sess.sessionId);
          liveRuns.set(id, {
            agentId,
            agentName: agent.name,
            agentRole: agent.role,
            agentColor: agent.color,
            agentInitial: agent.initial,
            text: '',
            tools: [],
            startedAt: Date.now(),
          });
          const recap = sess.created ? recentRecap(id, userMessage.createdAt) : '';
          const prompt = buildOpencodePrompt(conv, agent, roundText, userMessage.createdAt, citations, recap, retrievalWarning);

          // 模型有时只回一句「我这就去查」就停了：自动补一轮「继续，直接动手」
          // 模型声称“文件已生成/保存”但没实际写文件时：补一轮纠正提示，让它真的写入磁盘
          let claimNudge = false;
          let loopStopped = false;
          for (let attempt = 0; attempt < 2; attempt++) {
          const toolsBefore = tools.length;
          const textBefore = full.length;
          const writesBefore = writeSuccess.length;
          const attemptPrompt = attempt === 0 ? prompt : (claimNudge ? FILE_CLAIM_NUDGE : CONTINUE_NUDGE);
          for await (const ev of runAgent({
            sessionId: sess.sessionId,
            prompt: attemptPrompt,
            signal: abortCtl.signal,
            permissionMode: conv.permissionMode ?? 'supervised',
          })) {
            if (aborted) break;
            if (ev.type === 'delta') {
              sawEvent = true;
              full += ev.text;
              const lr = liveRuns.get(id);
              if (lr) lr.text = full;
              await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: ev.text }) });
            } else if (ev.type === 'tool') {
              sawEvent = true;
              const existing = tools.find((t) => t.toolId === ev.id);
              if (existing) {
                if (ev.name) existing.name = ev.name;
                if (ev.detail) existing.detail = ev.detail;
                if (ev.file) existing.file = ev.file;
              } else {
                tools.push({ type: 'tool', toolId: ev.id, name: ev.name, detail: ev.detail ?? '', file: ev.file ?? null, status: 'running' });
                toolStartAt.set(ev.id, Date.now());
                if (ev.name) effTools.add(ev.name);
                effSteps.push({
                  name: `调用工具：${ev.name || 'tool'}`,
                  detail: [ev.detail, ev.file].filter(Boolean).join(' · ').slice(0, 180) || `调用 ${ev.name || 'tool'}`,
                  status: 'ok',
                  at: Date.now(),
                  tool: ev.name ? [ev.name] : [],
                  toolId: ev.id,
                });
              }
              if (ev.file && isFileWriteTool(ev.name)) {
                writeTools.set(ev.id, { file: ev.file, name: ev.name });
              }
              const lr = liveRuns.get(id);
              if (lr) lr.tools = tools.map((t) => ({ toolId: t.toolId, name: t.name, detail: t.detail, status: t.status, output: t.output, durationMs: t.durationMs }));
              await writeSSE({
                event: 'tool',
                data: JSON.stringify({
                  id: messageId,
                  toolId: ev.id,
                  name: ev.name,
                  detail: ev.detail ?? '',
                  file: ev.file ?? null,
                  status: 'running',
                }),
              });
            } else if (ev.type === 'tool-end') {
              const existing = tools.find((t) => t.toolId === ev.id);
              if (existing) {
                existing.status = ev.ok ? 'ok' : 'failed';
                if (ev.output) existing.output = ev.output;
                const started = toolStartAt.get(ev.id);
                if (started) existing.durationMs = Math.max(0, Date.now() - started);
              }
              const effStep = effSteps.find((s) => s.toolId === ev.id);
              if (effStep && !ev.ok) { effStep.status = 'warn'; effStep.detail = `${effStep.detail ?? ''}（执行失败）`.trim(); }
              const lr = liveRuns.get(id);
              if (lr) lr.tools = tools.map((t) => ({ toolId: t.toolId, name: t.name, detail: t.detail, status: t.status, output: t.output, durationMs: t.durationMs }));
              const wrote = writeTools.get(ev.id);
              if (ev.ok && wrote) {
                // 转成工作区内的绝对路径，前端据此直接定位到改动文件
                let f = wrote.file.replace(/\\/g, '/');
                if (!/^[a-zA-Z]:\//.test(f) && !f.startsWith('/')) {
                  const ws = workspaceDirFor(id).replace(/\\/g, '/').replace(/\/+$/, '');
                  f = `${ws}/${f.replace(/^\.?\//, '')}`;
                }
                writeSuccess.push(f);
                broadcast('workspace.changed', { file: f, name: wrote.name }, id);
              }
              await writeSSE({
                event: 'tool',
                data: JSON.stringify({
                  id: messageId,
                  toolId: ev.id,
                  status: ev.ok ? 'ok' : 'failed',
                  output: existing?.output ?? '',
                  durationMs: existing?.durationMs,
                }),
              });
            } else if (ev.type === 'compacting') {
              // 执行引擎在整理记忆：让界面显示「正在整理记忆…」
              await writeSSE({
                event: 'compacting',
                data: JSON.stringify({ id: messageId, agentId, on: ev.on }),
              });
            } else if (ev.type === 'permission') {
              effSteps.push({ name: '等待人工审批', detail: `${ev.action} ${ (ev.resources || []).join(', ').slice(0, 100)}`, status: 'warn', at: Date.now() });
              const payload = {
                agentId,
                messageId,
                requestID: ev.requestID,
                action: ev.action,
                resources: ev.resources,
                conversationId: id,
              };
              pendingPermissions.set(ev.requestID, { ...payload, at: Date.now() });
              broadcast('permission.ask', payload, id);
              await writeSSE({ event: 'permission.ask', data: JSON.stringify(payload) });
            } else if (ev.type === 'form') {
              effSteps.push({ name: '等待人工确认', detail: String(ev.title ?? '需要填写确认表单').slice(0, 120), status: 'warn', at: Date.now() });
              const payload = {
                agentId,
                messageId,
                formID: ev.formID,
                title: ev.title,
                fields: ev.fields,
                conversationId: id,
              };
              pendingForms.set(ev.formID, { ...payload, at: Date.now() });
              broadcast('form.ask', payload, id);
              await writeSSE({ event: 'form.ask', data: JSON.stringify(payload) });
            } else if (ev.type === 'loop-stop') {
              // 循环保护：重复输出 / 工具循环 / 超时 / 输出过长，引擎已中断当前会话
              loopStopped = true;
              const notice = loopStopNotice(ev.reason || '模型重复输出');
              full += notice;
              const lr = liveRuns.get(id);
              if (lr) lr.text = full;
              effSteps.push({ name: '循环保护', detail: `${ev.reason || '模型重复输出'}，已自动停止`, status: 'warn', at: Date.now() });
              await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: notice }) });
              break;
            } else if (ev.type === 'error') {
              if (!full && !sawEvent) {
                // 一个字都没出、也没动过工具就失败 → 回退到普通模型候选链
                usedOpencode = false;
                failed = false;
                opencodeFallbackReason = ev.message || '执行引擎运行失败';
                if (picked?.id) {
                  markModelFailure(picked.id);
                  opencodeFailedModelId = picked.id;
                }
              } else {
                failed = true;
                if (picked?.id) markModelFailure(picked.id);
                await writeSSE({ event: 'message.error', data: JSON.stringify({ id: messageId, error: ev.message }) });
              }
              break;
            } else if (ev.type === 'done') {
              break;
            }
          }

          if (loopStopped) break;
          const attemptText = full.slice(textBefore);
          const fakeFileClaim = !failed && !aborted && unverifiedFileClaim(attemptText, workspaceDirFor(id), writeSuccess.length - writesBefore);
          if (attempt === 0 && fakeFileClaim) {
            // 本轮声称生成文件但没有实际写入：不要直接相信，补一轮纠正提示让它真正写文件
            claimNudge = true;
            const sep = full ? '\n\n' : '';
            full += sep;
            if (sep) await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: sep }) });
            continue;
          }
          if (attempt === 0 && !failed && !aborted && tools.length === toolsBefore && looksLikePromise(attemptText)) {
            const sep = '\n\n';
            full += sep;
            await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: sep }) });
            continue;
          }
          if (fakeFileClaim) {
            // 纠正一轮后仍只说不做：追加明确警告，避免用户被误导
            const warn = '\n\n> ⚠️ 系统校验：本轮没有检测到实际写入文件的工具调用，声称生成的文件不存在，内容并未真正保存到磁盘。请重新要求它生成，或检查目标目录权限。';
            full += warn;
            await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: warn }) });
          }
          break;
          }

          touchAgentSession(id, agentId, Date.now());
            },
            { signal: abortCtl.signal },
          );
        } catch (err) {
          if (aborted) {
            /* 用户已中止，不当作错误 */
          } else if (!full && !sawEvent) {
            // 还没吐字、也没动过工具就失败 → 回退到普通模型候选链
            usedOpencode = false;
            opencodeFallbackReason = String((err as Error)?.message ?? err);
            if (picked?.id) {
              markModelFailure(picked.id);
              opencodeFailedModelId = picked.id;
            }
          } else {
            failed = true;
            if (picked?.id) markModelFailure(picked.id);
            await writeSSE({ event: 'message.error', data: JSON.stringify({ id: messageId, error: String(err) }) });
          }
        }
      }

      if (!remoteUsed && !usedOpencode) {
        let lastErr: unknown = null;
        // 统一候选链：主模型失败后回退；已通过 opencode 尝试并失败的模型不重复尝试，冷却中的模型排后面兜底
        const seen = new Set<string>(opencodeFailedModelId ? [opencodeFailedModelId] : []);
        const rawCandidates = [...route.candidates, ...(picked ? [picked] : [])]
          .filter((m) => m && !seen.has(m.id) && (seen.add(m.id), true));
        const candidates = [
          ...rawCandidates.filter((m) => !isCooling(m.id)),
          ...rawCandidates.filter((m) => isCooling(m.id)),
        ];
        if (!candidates.length && picked) candidates.push(picked);
        for (const cand of candidates) {
          if (aborted) break;
          try {
            for await (const delta of generateReply(
              {
                agentName: agent.name,
                agentRole: agent.role,
                systemPrompt: agent.systemPrompt,
                behaviorPrompt: agentBehaviorPrompt(agent),
                modelParams: normalizeModelParams(agent.modelParams),
                skills: agent.skills,
                history,
                userText: roundText,
                modelConfig: cand.id === defaultModel?.id ? fallback : toConfig(cand),
                onUsage: (u) => addUsageEvent({
                  modelId: cand.id,
                  model: cand.model,
                  conversationId: id,
                  agentId,
                  tokensIn: u.tokensIn,
                  tokensOut: u.tokensOut,
                  cost: (u.tokensIn / 1e6) * (cand.inputPrice ?? 0) + (u.tokensOut / 1e6) * (cand.outputPrice ?? 0),
                  source: 'plain',
                }),
                references: citations.length
                  ? citations.map((c) => `[${c.n}] ${c.doc}：${c.text}`).join('\n')
                  : undefined,
                group: conv.type === 'group',
                humanNames: conv.type === 'group' && roundTargets.indexOf(agentId) === 0
                  ? conv.members
                      .filter((m) => m.memberType === 'human')
                      .map((m) => ({ name: m.name, simulated: !!getHuman(m.memberId)?.simulated }))
                      .sort((a, b) => Number(b.simulated) - Number(a.simulated))
                      .map((m) => m.name)
                  : undefined,
                signal: abortCtl.signal,
              },
              fallback,
            )) {
              if (aborted) break;
              full += delta;
              { const lr = liveRuns.get(id); if (lr) lr.text = full; }
              await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta }) });
            }
            if (cand.id !== picked?.id) {
              recordRouteEvent({
                kind: 'fallback',
                agentId,
                agentName: agent.name,
                conversationId: id,
                modelId: cand.id,
                modelName: cand.name,
                reason: `${picked?.name ?? opencodeFailedModelId ?? '主模型'} 不可用，回退到 ${cand.name}`,
                candidates: candidates.map((m) => m.id),
              });
            }
            lastErr = null;
            usedModelId = cand.id;
            break;
          } catch (err) {
            if (aborted) {
              lastErr = null;
              break;
            }
            lastErr = err;
            markModelFailure(cand.id);
            // 已经吐过字就不再换模型重来，避免前后不一致
            if (full) break;
          }
        }
        if (lastErr) {
          failed = true;
          if (!full) full = '这次没生成成功，稍后再试。';
          await writeSSE({ event: 'message.error', data: JSON.stringify({ id: messageId, error: String(lastErr) }) });
        }
        // 普通对话模型没有写文件工具：如果它声称已生成文件，明确提示内容并未落盘，并附上回退原因
        if (!failed && !aborted && full && unverifiedFileClaim(full, workspaceDirFor(id), 0)) {
          const why = opencodeFallbackReason ? `（原因：${opencodeFallbackReason.slice(0, 180)}）` : '';
          const warn = `\n\n> ⚠️ 系统校验：本次未启用执行引擎写文件工具${why}，以上“已生成文件”的内容并未保存到磁盘。请到「设置 → 执行引擎」检查引擎状态后重试。`;
          full += warn;
          await writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: warn }) });
        }
      }

      // 一个字都没出就被停掉：不留空消息
      if (aborted && !full) continue;
      if (!full) {
        failed = true;
        full = '这次没生成成功，稍后再试。';
      }

      if (citations.length && !/\[\d+\]/.test(full)) {
        full += ' ' + citations.map((c) => `[${c.n}]`).join('');
      }
      const handoff = extractHandoff(full);
      full = handoff.text;
      const waitUserRaw = extractWaitUser(full);
      full = waitUserRaw.text;
      const waitUser = handoff.part ? { text: full, part: null } : waitUserRaw;
      const messageParts = [
        ...tools,
        ...citations.map((c) => ({ type: 'citation', ...c })),
        ...(handoff.part ? [handoff.part] : []),
        ...(waitUser.part ? [waitUser.part] : []),
      ];

      const saved = addMessage({
        conversationId: id,
        authorType: 'agent',
        authorId: agentId,
        role: 'assistant',
        text: full,
        modelId: usedModelId,
        status: failed ? 'error' : aborted ? 'interrupted' : 'done',
        parts: messageParts.length ? messageParts : undefined,
      });
      produced.push(saved);
      try {
        const effEndedAt = Date.now();
        effSteps.push({
          name: '输出结论',
          detail: `生成 ${full.length} 字回复${tools.length ? `，调用 ${tools.length} 次工具` : ''}`,
          status: failed ? 'fail' : 'ok',
          at: effEndedAt,
          durMs: effEndedAt - effStartedAt,
        });
        addAgentRun({
          id: effRunId,
          conversationId: id,
          agentId,
          agentName: agent.name,
          taskId: effTask?.id ?? null,
          category: effCategory,
          modelId: usedModelId ?? '',
          status: failed ? 'error' : aborted ? 'interrupted' : 'done',
          startedAt: effStartedAt,
          endedAt: effEndedAt,
          durationMs: effEndedAt - effStartedAt,
          steps: effSteps,
          tools: [...effTools],
          error: failed ? String(full.slice(0, 200)) : '',
        });
      } catch { /* 效能记录失败不影响对话 */ }
      // 这一轮已经落库，实时快照作废（否则客户端刷新后会看到重复的“正在执行”气泡）
      liveRuns.delete(id);
      if (!failed) history.push({ role: 'assistant', content: full });

      // P2P 群：把智能体发言转发给远端真人
      void forwardGroupMessage(conv, saved);

      await writeSSE({
        event: 'message.end',
        data: JSON.stringify({
          id: messageId,
          agentId,
          savedId: saved.id,
          text: full,
          createdAt: saved.createdAt,
          status: saved.status,
          parts: messageParts,
        }),
      });

      // 智能体 @ 到真人：暂停后面的智能体，等真人回复 / 继续 / 跳过
      if (!aborted) {
        const decision = await maybeWaitForHuman(runId, conv, full, roundTargets.length - roundTargets.indexOf(agentId) - 1);
        if (decision === 'skip') {
          stopDiscussion = true;
          break;
        }
      }
      // 智能体 @ 了其他智能体 → 下一轮让被 @ 的人接着跑
      for (const m of agentsMentioned(full, conv)) {
        if (!spoken.has(m.memberId)) nextRoundTargets.add(m.memberId);
      }
      }
      roundTargets = [...nextRoundTargets];
    }

    // 无限制/自由讨论模式：多轮讨论后由主持人智能体给出结论（有冲突时 @ 所有真人）
    // 只统计真正发出的发言，失败的占位消息不进入结论
    const spokenMessages = produced.filter((m) => m.status === 'done' && m.text.trim());
    if (!aborted && (freeMode || conv.maxTurns === 0) && spokenMessages.length >= 2) {
      await postDiscussionConclusion(conv, spokenMessages, defaultModel);
    }

    // 技术评审结束后：如果用户上传了 HTML 并要“实现”，给一张执行卡片
    if (!aborted && conv.type === 'group') {
      const planPart = makeExecutionPlan(conv, text, parts, userMessage.id);
      if (planPart) {
        const card = addMessage({
          conversationId: id,
          authorType: 'agent',
          authorId: planPart.agentId,
          role: 'assistant',
          text: '技术评审结束，确认后可以开始实现。',
          parts: [planPart],
        });
        await writeSSE({ event: 'execution.plan', data: JSON.stringify({ message: card }) });
      }
    }

    if (!aborted && targets.length) {
      const pendingTask = tasksForConversation(id, 'todo')[0];
      if (pendingTask) {
        try {
          if (await judgeTaskDone(pendingTask, defaultModel)) {
            updateTask(pendingTask.id, { status: 'awaiting' });
            const authorId = targets[targets.length - 1] ?? conv.members[0]?.memberId ?? null;
            const confirmMessage = addMessage({
              conversationId: id,
              authorType: 'agent',
              authorId,
              role: 'assistant',
              text: `任务「${pendingTask.title}」看起来已经完成，@${pendingTask.creatorName === '我' || pendingTask.creatorName === '未知' ? '你' : pendingTask.creatorName} 确认一下？`,
              parts: [{ type: 'task-confirm', taskId: pendingTask.id, title: pendingTask.title }],
            });
            await writeSSE({
              event: 'task.confirm',
              data: JSON.stringify({ message: confirmMessage, task: getTask(pendingTask.id) }),
            });
          }
        } catch {
          /* 判断失败不影响主流程 */
        }
      }
    }

    await writeSSE({ event: 'run.end', data: '{}' });
    activeAgentSessions.delete(id);
    liveRuns.delete(id);
    finishRun();
    if (activeRuns.get(id) === runCtl) activeRuns.delete(id);
  });
});

/** 停止某个会话当前正在执行的一轮（刷新后的页面也能用，不依赖原来的 SSE 连接） */
app.post('/api/conversations/:id/stop', (c) => {
  const id = c.req.param('id');
  const run = activeRuns.get(id);
  if (!run) return c.json({ data: { stopped: false } });
  run.abort();
  return c.json({ data: { stopped: true } });
});

/** 软等待：手动继续 / 跳过 */
app.post('/api/runs/:runId/resume', async (c) => {
  const b = await c.req.json().catch(() => ({} as any));
  const action = b?.action === 'skip' ? 'skip' : 'continue';
  const ok = resolveHumanWait(c.req.param('runId'), action);
  if (!ok) return c.json({ ok: false, error: 'wait not found' }, 404);
  return c.json({ ok: true, action });
});

/** 软等待：以被 @ 真人的身份直接回一句，然后让原来的 run 继续 */
app.post('/api/runs/:runId/reply', async (c) => {
  const runId = c.req.param('runId');
  const entry = humanWaits.get(runId);
  if (!entry) return c.json({ error: 'wait not found' }, 404);

  const b = await c.req.json().catch(() => ({} as any));
  const text = String(b?.text ?? '').trim();
  if (!text) return c.json({ error: 'text required' }, 400);

  const conv = getConversation(entry.conversationId);
  const memberSnapshot = conv?.members.find((m) => m.memberId === entry.humanId && m.memberType === 'human');
  const humanRecord = getHuman(entry.humanId);
  const human = humanRecord ?? {
    id: entry.humanId,
    name: entry.name || memberSnapshot?.name || '同事',
    color: entry.color || memberSnapshot?.color || '#5B8CFF',
    initial: entry.initial || memberSnapshot?.initial || (entry.name || memberSnapshot?.name || '同').slice(0, 1),
  };
  if (!human.id) return c.json({ error: 'human not found' }, 404);

  const message = addMessage({
    conversationId: entry.conversationId,
    authorType: 'human',
    authorId: human.id,
    authorName: human.name,
    authorColor: human.color,
    authorInitial: human.initial,
    role: 'user',
    text,
  });
  resolveHumanWait(runId, 'reply');
  return c.json({ data: message });
});

const port = Number(process.env.PORT ?? 8787);
setLanPort(port);
setLanPaused(getSettings().presenceOffline);

// 启动时补齐历史效能优化记录：prompt 已写入优化约束但版本号 / 版本历史缺失的智能体
try {
  const repaired = repairEfficiencyVersions();
  if (repaired.repaired > 0) console.log(`[s-bot] 已补齐 ${repaired.repaired} 个智能体的效能优化版本记录`);
} catch (e) {
  console.warn(`[s-bot] 补齐效能优化版本记录失败：${String((e as Error)?.message ?? e)}`);
}

// 默认插件：Penpot 设计（迁移旧版 Penpot 设置，兼容旧版本 settings 字段镜像）
try {
  ensureDefaultPlugins();
} catch (e) {
  console.warn(`[s-bot] 初始化默认插件失败：${String((e as Error)?.message ?? e)}`);
}

// 技术组件中心上报：默认每 10 秒一次
startReporter();

// 技术组件中心通知公告：启动立即拉取，之后每 2 分钟同步一次
startNoticePoller();

// 浏览器 MCP：默认开启，启动时确保离线包里的 import.ps1 已经跑过
ensureBrowserMcpStarted();

// Mattermost 私聊同步 / 自动回复轮询
startMattermostBridge();

// Seafile → RAGFlow 定时增量同步
startSeafileSync();

// 定时任务调度：每 5 秒检查到期任务（定时发送 Mattermost 频道消息等）
startScheduler();

// Office 内置依赖升级修复：已启用 Office 但旧环境缺少新内置的离线依赖（如 msoffcrypto-tool）时，
// 后台用安装包自带的 wheels 原地补齐（不联网、不重建已有环境），完成后重启执行引擎让工具生效。
try {
  if (officeNeedsRepair()) {
    installOffice(() => {
      try {
        refreshConfig();
        restartSidecar();
      } catch { /* ignore */ }
    });
  }
} catch (e) {
  console.warn('[s-bot] 后台修复 Office 依赖失败：' + String((e as Error)?.message ?? e));
}

/** 手动上报 / 查看上报状态（设置页用） */
app.post('/api/sbot/report-now', async (c) => {
  const r = await reportToCenter();
  return c.json({ data: { ...r, ...reporterStatus() } }, r.ok ? 200 : 400);
});
app.get('/api/sbot/report-status', (c) => c.json({ data: reporterStatus() }));

const staticDir = process.env.SBOT_STATIC_DIR;
if (staticDir) {
  app.use('*', serveStatic({ root: staticDir }));
}

try {
  migrateLegacyAgentShellDefault();
} catch (e) {
  console.warn(`[s-bot] 迁移智能体 shell 默认权限失败：${String((e as Error)?.message ?? e)}`);
}

serve({ fetch: app.fetch, port }, (info) => {
  console.log(`[s-bot] server  http://localhost:${info.port}`);
  if (staticDir) console.log(`[s-bot] static  ${staticDir}`);
});

for (const sig of ['exit', 'SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    shutdownOpencode();
    if (sig !== 'exit') process.exit(0);
  });
}
