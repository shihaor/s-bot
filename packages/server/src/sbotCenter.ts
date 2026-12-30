import { networkInterfaces } from 'node:os';
import { getSettings, getOrCreateInstanceId, listAgents, listTasks, getAgent, getConversation, listModels } from './repo.js';
import { getLanIdentity } from './lan.js';
import { readLocalSkills } from './opencode.js';
import { latestMattermostSession } from './mattermostAuth.js';
import { getEfficiencyReportData } from './efficiency.js';

/**
 * 把本机 S-BOT 的信息上报给服务端（技术组件中心 /item/sbot/report）：
 * 个人信息 + 在线状态 + 已共享的智能体 / 技能内容 + 本机任务。
 * 服务端按内容指纹判断是否需要更新这台终端。
 */

/** 不配置时默认上报到这个服务端 */
export const DEFAULT_CENTER_URL = 'http://10.201.2.38:8085';

/** 上报间隔：10 秒 */
const REPORT_INTERVAL_MS = 10_000;

let timer: NodeJS.Timeout | null = null;
let lastError = '';
let lastReportAt = 0;

function localIPv4(): string {
  const all: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family === 'IPv4' && !ni.internal) all.push(ni.address);
    }
  }
  // 优先真实内网地址，跳过 Docker/WSL 的 172.16–172.31 虚拟网段
  const preferred = all.find((ip) => /^10\./.test(ip) || /^192\.168\./.test(ip));
  if (preferred) return preferred;
  const normal = all.find((ip) => !/^172\.(1[6-9]|2\d|3[01])\./.test(ip));
  return normal ?? all[0] ?? '127.0.0.1';
}

function appVersion(): string {
  return process.env.SBOT_APP_VERSION || process.env.npm_package_version || '0.0.0';
}

/** 允许只填 host:port，也允许直接填到 /item 或 /item/sbot；空值走默认服务端 */
export function normalizeCenterBase(raw: string): string {
  let base = (raw ?? '').trim().replace(/\/+$/, '');
  if (!base) base = DEFAULT_CENTER_URL;
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  base = base.replace(/\/sbot(\/report)?$/i, '');
  const path = base.replace(/^https?:\/\/[^/]+/i, '');
  if (!path || path === '/') base += '/item';
  return base;
}

export interface ReportResult {
  ok: boolean;
  error?: string;
  at?: number;
  /** 服务端是否真的更新了这台终端 */
  updated?: boolean;
}

/* ---------- 技术组件中心登录（Mattermost SSO 换取中心会话） ---------- */

export interface CenterSession {
  mmUserId: string;
  cookie: string;
  userId: string;
  account: string;
  realName: string;
  roleName: string;
  loggedInAt: number;
}

let centerSession: CenterSession | null = null;
let centerLastError = '';

function idValue(v: string): string | number {
  return /^\d+$/.test(v) ? Number(v) : v;
}

function centerUserId(): string | number | null {
  if (!centerSession?.userId) return null;
  return idValue(centerSession.userId);
}

/**
 * 用当前 Mattermost 单点登录身份换取技术组件中心会话：
 * POST {center}/login/inByMethod  { account: mattermostId, loginMethod: "mattermostSSOLogin" }
 * 响应头 Set-Cookie 里的 CSRF_TOKEN 作为后续请求的 Cookie。
 * 没有登录 Mattermost 时不调用中心登录。
 */
export async function ensureCenterSession(force = false): Promise<CenterSession> {
  const mm = latestMattermostSession();
  if (!mm) {
    centerLastError = '请先使用 Mattermost 单点登录，再连接技术组件中心';
    throw new Error(centerLastError);
  }
  if (!force && centerSession && centerSession.mmUserId === mm.mmUserId) return centerSession;
  const base = normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
  const accounts = [...new Set([mm.mmUserId, mm.mmUsername].map((x) => String(x ?? '').trim()).filter(Boolean))];
  let lastErr = '';
  for (const account of accounts) {
    try {
      const res = await fetch(`${base}/login/inByMethod`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account, loginMethod: 'mattermostSSOLogin' }),
        signal: AbortSignal.timeout(10_000),
      });
      const text = await res.text();
      let json: any = null;
      try { json = text ? JSON.parse(text) : null; } catch { json = null; }
      if (!res.ok || !json || (json.code !== undefined && json.code !== 0)) {
        lastErr = String(json?.msg ?? json?.message ?? `HTTP ${res.status}`).slice(0, 200);
        continue;
      }
      const headers = res.headers as unknown as { getSetCookie?: () => string[] };
      const cookies: string[] = typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean) as string[];
      const rawCookie = cookies.join('; ');
      const m = rawCookie.match(/CSRF_TOKEN=([^;]+)/i);
      const cookie = m ? `CSRF_TOKEN=${m[1]}` : '';
      if (!cookie) {
        lastErr = '登录成功但响应未返回 CSRF_TOKEN';
        continue;
      }
      const data = json.data ?? {};
      centerSession = {
        mmUserId: mm.mmUserId,
        cookie,
        userId: String(data.id ?? ''),
        account: String(data.account ?? account),
        realName: String(data.realName ?? mm.human.name ?? ''),
        roleName: String(data.roleName ?? ''),
        loggedInAt: Date.now(),
      };
      centerLastError = '';
      return centerSession;
    } catch (e) {
      lastErr = String((e as Error)?.message ?? e).slice(0, 200);
    }
  }
  centerLastError = `技术组件中心登录失败：${lastErr || '未知错误'}`;
  throw new Error(centerLastError);
}

async function centerPost(path: string, body: unknown): Promise<any> {
  const base = normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
  let session = await ensureCenterSession();
  const call = async (sess: CenterSession) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: sess.cookie },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { res, json, text };
  };
  let result = await call(session);
  if (result.json?.code === 3003) {
    session = await ensureCenterSession(true);
    result = await call(session);
  }
  if (!result.res.ok) throw new Error(`技术组件中心 HTTP ${result.res.status}：${result.text.slice(0, 160)}`);
  if (!result.json) throw new Error('技术组件中心返回了非 JSON 响应');
  if (result.json.code !== undefined && result.json.code !== 0) {
    throw new Error(String(result.json.msg ?? result.json.message ?? `技术组件中心 code=${result.json.code}`));
  }
  return result.json;
}

async function centerGet(path: string): Promise<any> {
  const base = normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
  let session = await ensureCenterSession();
  const call = async (sess: CenterSession) => {
    const res = await fetch(`${base}${path}`, {
      method: 'GET',
      headers: { cookie: sess.cookie },
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { res, json, text };
  };
  let result = await call(session);
  if (result.json?.code === 3003) {
    session = await ensureCenterSession(true);
    result = await call(session);
  }
  if (!result.res.ok) throw new Error(`技术组件中心 HTTP ${result.res.status}：${result.text.slice(0, 160)}`);
  if (!result.json) throw new Error('技术组件中心返回了非 JSON 响应');
  if (result.json.code !== undefined && result.json.code !== 0) {
    throw new Error(String(result.json.msg ?? result.json.message ?? `技术组件中心 code=${result.json.code}`));
  }
  return result.json;
}

export function centerSessionInfo(): { loggedIn: boolean; user?: { id: string; account: string; realName: string; roleName: string }; error?: string } {
  const mm = latestMattermostSession();
  if (!mm) return { loggedIn: false, error: '未登录 Mattermost，无需登录技术组件中心' };
  if (!centerSession || centerSession.mmUserId !== mm.mmUserId) {
    return { loggedIn: false, error: centerLastError || '尚未登录技术组件中心' };
  }
  return {
    loggedIn: true,
    user: {
      id: centerSession.userId,
      account: centerSession.account,
      realName: centerSession.realName,
      roleName: centerSession.roleName,
    },
  };
}

export async function getCenterStatus(): Promise<{
  centerUrl: string;
  mattermostLoggedIn: boolean;
  loggedIn: boolean;
  user?: { id: string; account: string; realName: string; roleName: string };
  error?: string;
}> {
  const centerUrl = normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
  const mm = latestMattermostSession();
  if (!mm) return { centerUrl, mattermostLoggedIn: false, loggedIn: false, error: '未登录 Mattermost，无需登录技术组件中心' };
  try {
    const sess = await ensureCenterSession();
    return {
      centerUrl,
      mattermostLoggedIn: true,
      loggedIn: true,
      user: { id: sess.userId, account: sess.account, realName: sess.realName, roleName: sess.roleName },
    };
  } catch (e) {
    return { centerUrl, mattermostLoggedIn: true, loggedIn: false, error: String((e as Error)?.message ?? e) };
  }
}

export interface CenterProject {
  id: string;
  title: string;
  describe: string;
}

export async function listCenterProjects(keyword = ''): Promise<CenterProject[]> {
  const body: Record<string, unknown> = { startPage: 1, limit: 100 };
  if (keyword.trim()) body.title = keyword.trim();
  const json = await centerPost('/business/listAll', body);
  const data = json?.data;
  const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
  return list
    .filter((x) => x && (x.id !== undefined && x.id !== null) && (x.title || x.name))
    .map((x) => ({ id: String(x.id), title: String(x.title ?? x.name ?? ''), describe: String(x.describe ?? '') }));
}

export interface CenterWorkReport {
  id: string;
  createTime: number;
  userId: string;
  userName: string;
  type: string;
  businessId: string;
  workContent: string;
  nextWorkContent: string;
  issue: string;
  monthSummary: string;
  nextMonthPlan: string;
  summary: string;
  nextPlan: string;
  yearSummary: string;
  yearPlan: string;
  nextYearPlan: string;
}

/** 读取技术组件中心的工作内容/报告（日报 DAY / 周报 WEEK），支持按用户、项目和时间范围过滤 */
export async function listWorkReports(input: {
  userId?: string;
  businessId?: string;
  startTime?: number;
  endTime?: number;
  limit?: number;
}): Promise<CenterWorkReport[]> {
  const limit = Math.min(500, Math.max(1, Math.round(input.limit ?? 300)));
  const pageSize = Math.min(200, limit);
  const all: CenterWorkReport[] = [];
  for (let page = 1; page <= 20; page++) {
    const body: Record<string, unknown> = {
      startPage: page,
      limit: pageSize,
      orderBy: 'createTime',
      orderDir: 'desc',
    };
    if (input.userId) body.userId = idValue(input.userId);
    if (input.businessId) body.businessId = idValue(input.businessId);
    if (input.startTime) body.createTimeStart = input.startTime;
    if (input.endTime) body.createTimeEnd = input.endTime;
    const json = await centerPost('/workReport/listAll', body);
    const data = json?.data;
    const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
    for (const r of list) {
      if (!r || (r.id === undefined && r.id === null)) continue;
      all.push({
        id: String(r.id),
        createTime: Number(r.createTime ?? r.create_time ?? 0),
        userId: String(r.userId ?? r.user_id ?? ''),
        userName: String(r.userName ?? r.user_name ?? ''),
        type: String(r.type ?? ''),
        businessId: String(r.businessId ?? r.business_id ?? ''),
        workContent: String(r.workContent ?? ''),
        nextWorkContent: String(r.nextWorkContent ?? ''),
        issue: String(r.issue ?? ''),
        monthSummary: String(r.monthSummary ?? ''),
        nextMonthPlan: String(r.nextMonthPlan ?? ''),
        summary: String(r.summary ?? ''),
        nextPlan: String(r.nextPlan ?? ''),
        yearSummary: String(r.yearSummary ?? ''),
        yearPlan: String(r.yearPlan ?? r.yearSummaryPlan ?? ''),
        nextYearPlan: String(r.nextYearPlan ?? r.yearPlan ?? r.nextPlan ?? ''),
      });
      if (all.length >= limit) break;
    }
    const total = Number(data?.total ?? json?.total ?? NaN);
    if (list.length < pageSize || all.length >= limit || (Number.isFinite(total) && all.length >= total)) break;
  }
  return all;
}

export interface CenterProjectTask {
  id: string;
  taskName: string;
  describe: string;
  businessId: string;
  projectTitle: string;
  status: string;
  level: string;
  dutyUserId: string;
  userId: string;
  startTime: number | null;
  deadLine: number | null;
  createTime: number | null;
  finishTime: number | null;
  completeUser: string;
  testUser: string;
}

/** 技术组件中心里分配给当前用户（dutyUserId=我）的项目任务 */
export async function listCenterMyTasks(): Promise<CenterProjectTask[]> {
  const session = await ensureCenterSession();
  const projects = await listCenterProjects().catch(() => [] as CenterProject[]);
  const titleMap = new Map(projects.map((p) => [p.id, p.title]));
  const all: CenterProjectTask[] = [];
  for (let page = 1; page <= 20; page++) {
    const json = await centerPost('/business/task/listAll', {
      startPage: page,
      limit: 100,
      dutyUserId: idValue(session.userId),
      orderBy: 'createTime',
      orderDir: 'desc',
    });
    const data = json?.data;
    const list: any[] = Array.isArray(data) ? data : Array.isArray(data?.list) ? data.list : [];
    for (const t of list) {
      if (!t || t.id === undefined || t.id === null) continue;
      const businessId = String(t.businessId ?? t.business_id ?? '');
      const numOrNull = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v) || null);
      all.push({
        id: String(t.id),
        taskName: String(t.taskName ?? t.title ?? ''),
        describe: String(t.describe ?? ''),
        businessId,
        projectTitle: titleMap.get(businessId) ?? String(t.businessName ?? t.projectName ?? ''),
        status: String(t.status ?? ''),
        level: String(t.level ?? ''),
        dutyUserId: String(t.dutyUserId ?? ''),
        userId: String(t.userId ?? ''),
        startTime: numOrNull(t.startTime),
        deadLine: numOrNull(t.deadLine ?? t.deadline),
        createTime: numOrNull(t.createTime),
        finishTime: numOrNull(t.finishTime),
        completeUser: String(t.completeUser ?? ''),
        testUser: String(t.testUser ?? ''),
      });
      if (all.length >= 500) break;
    }
    const total = Number(data?.total ?? json?.total ?? NaN);
    if (list.length < 100 || all.length >= 500 || (Number.isFinite(total) && all.length >= total)) break;
  }
  return all;
}

/** 技术组件中心任务详情（用于任务管理里点击中心任务打开详细页） */
export async function getCenterTaskDetail(id: string): Promise<CenterProjectTask> {
  const rawId = String(id ?? '').trim();
  if (!rawId) throw new Error('任务 ID 不能为空');
  let t: any = null;
  try {
    const json = await centerGet(`/business/task/view?id=${encodeURIComponent(rawId)}`);
    t = json?.data ?? json;
  } catch {
    // 视图接口不可用时回退到列表里查找
    const all = await listCenterMyTasks();
    const found = all.find((x) => x.id === rawId);
    if (found) return found;
    throw new Error('无法读取技术组件中心任务详情');
  }
  if (!t || typeof t !== 'object') throw new Error('技术组件中心没有返回该任务');
  const projects = await listCenterProjects().catch(() => [] as CenterProject[]);
  const titleMap = new Map(projects.map((p) => [p.id, p.title]));
  const businessId = String(t.businessId ?? t.business_id ?? '');
  const numOrNull = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v) || null);
  return {
    id: String(t.id ?? rawId),
    taskName: String(t.taskName ?? t.title ?? ''),
    describe: String(t.describe ?? ''),
    businessId,
    projectTitle: titleMap.get(businessId) ?? String(t.businessName ?? t.projectName ?? ''),
    status: String(t.status ?? ''),
    level: String(t.level ?? ''),
    dutyUserId: String(t.dutyUserId ?? ''),
    userId: String(t.userId ?? ''),
    startTime: numOrNull(t.startTime),
    deadLine: numOrNull(t.deadLine ?? t.deadline),
    createTime: numOrNull(t.createTime),
    finishTime: numOrNull(t.finishTime),
    completeUser: String(t.completeUser ?? ''),
    testUser: String(t.testUser ?? ''),
  };
}

export interface RegisterCenterTaskInput {
  projectId?: string | null;
  projectTitle?: string;
  taskName: string;
  describe?: string;
  priority?: 'high' | 'mid' | 'low';
  dueDate?: number | null;
}

export async function registerCenterTask(input: RegisterCenterTaskInput): Promise<{
  projectId: string;
  projectTitle: string;
  taskId: string;
  createdProject: boolean;
}> {
  const taskName = String(input.taskName ?? '').trim();
  if (!taskName) throw new Error('任务标题不能为空');
  const session = await ensureCenterSession();
  const uid = centerUserId();
  let projectId = input.projectId ? String(input.projectId).trim() : '';
  let projectTitle = String(input.projectTitle ?? '').trim();
  let createdProject = false;

  if (!projectId) {
    if (!projectTitle) throw new Error('请选择项目或填写新项目名称');
    const existing = await listCenterProjects(projectTitle);
    const exact = existing.find((p) => p.title.trim() === projectTitle);
    if (exact) {
      projectId = exact.id;
      projectTitle = exact.title;
    } else {
      const created = await centerPost('/business/add', {
        title: projectTitle,
        describe: projectTitle,
        userId: uid,
      });
      const data = created?.data;
      const pid = data && typeof data === 'object' ? (data.id ?? data.businessId) : data;
      if (pid === undefined || pid === null || pid === '') throw new Error('技术组件中心创建项目未返回 id');
      projectId = String(pid);
      createdProject = true;
    }
  }

  const level = input.priority === 'high' ? 'IMPORTANT' : input.priority === 'low' ? 'LOWER' : 'NORMAL';
  const body: Record<string, unknown> = {
    taskName,
    businessId: idValue(projectId),
    describe: String(input.describe ?? ''),
    dutyUserId: uid,
    userId: uid,
    level,
  };
  if (input.dueDate && Number.isFinite(Number(input.dueDate)) && Number(input.dueDate) > 0) {
    body.deadLine = Number(input.dueDate);
  }
  const json = await centerPost('/business/task/add', body);
  const data = json?.data;
  const tid = data && typeof data === 'object' ? (data.id ?? data.taskId) : data;
  if (tid === undefined || tid === null || tid === '') throw new Error('技术组件中心登记任务未返回 id');
  void session;
  return { projectId, projectTitle, taskId: String(tid), createdProject };
}

export interface ShareNoticeResult {
  ok: boolean;
  noticeId?: string;
  title?: string;
  error?: string;
}

export interface AgentNoticeAgent {
  id: string;
  name: string;
  role: string;
  color?: string;
  initial?: string;
  avatar?: string;
  description?: string;
  owner?: string;
  modelId?: string | null;
  skills?: string[];
  kbIds?: string[];
  tags?: string[];
  group?: string;
  tools?: { read?: boolean; web?: boolean; shell?: boolean };
  version?: string;
  systemPrompt?: string;
}

export interface AgentNoticeOptions {
  event?: 'share' | 'version';
  fromVersion?: string;
  version?: string;
  note?: string;
  actor?: string;
}

/**
 * 智能体共享 / 版本更新时发布一条通知公告：
 * 中心把公告存为已发布状态，其他 S-BOT 客户端同步中心公告后会在消息中心看到「谁分享了智能体 / 谁更新了版本」以及详情。
 */
export async function publishAgentShareNotice(agent: AgentNoticeAgent, opts: AgentNoticeOptions = {}): Promise<ShareNoticeResult> {
  const settings = getSettings();
  const base = normalizeCenterBase(settings.sbotCenterUrl ?? '');
  const identity = getLanIdentity();
  const sharer = opts.actor || identity.name || 'S-BOT 用户';
  const models = listModels();
  const model = models.find((m) => m.id === agent.modelId);
  const tools = Object.entries(agent.tools ?? {}).filter(([, on]) => on).map(([key]) => key);
  const event = opts.event === 'version' ? 'version' : 'share';
  const version = opts.version || agent.version || '1.0.0';
  const payload = {
    instanceId: getOrCreateInstanceId(),
    terminalName: identity.name || sharer,
    sharer,
    event,
    fromVersion: opts.fromVersion ?? '',
    agentVersion: version,
    note: opts.note ?? '',
    actor: sharer,
    agent: {
      id: agent.id,
      name: agent.name,
      role: agent.role,
      color: agent.color ?? '#5B8CFF',
      initial: agent.initial ?? agent.name.slice(0, 1),
      avatar: (agent.avatar ?? '').slice(0, 400_000),
      description: agent.description ?? '',
      owner: agent.owner || sharer,
      model: model?.name ?? model?.model ?? '',
      group: agent.group ?? '',
      version,
      skills: agent.skills ?? [],
      kbIds: agent.kbIds ?? [],
      tags: agent.tags ?? [],
      tools,
      systemPrompt: String(agent.systemPrompt ?? '').slice(0, 800),
    },
  };
  try {
    const res = await fetch(`${base}/sbot/agent/share-notice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8_000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    if (!res.ok) return { ok: false, error: `发布共享公告失败 HTTP ${res.status}` };
    if (!json) return { ok: false, error: '发布共享公告失败：中心返回非 JSON 响应' };
    if (json.code !== undefined && json.code !== 0) {
      return { ok: false, error: String(json.msg ?? json.message ?? `技术组件中心 code=${json.code}`) };
    }
    const data = json.data ?? {};
    return {
      ok: true,
      noticeId: data.id !== undefined && data.id !== null ? String(data.id) : '',
      title: String(data.title ?? ''),
    };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) };
  }
}

/** 智能体更新版本时发布版本更新公告 */
export function publishAgentVersionNotice(agent: AgentNoticeAgent, opts: AgentNoticeOptions = {}): Promise<ShareNoticeResult> {
  return publishAgentShareNotice(agent, { ...opts, event: 'version' });
}

export async function reportToCenter(): Promise<ReportResult> {
  const settings = getSettings();
  const base = normalizeCenterBase(settings.sbotCenterUrl ?? '');

  const sharedSkills = new Set(settings.sbotSharedSkills ?? []);
  const models = listModels();
  const identity = getLanIdentity();
  const mmSession = latestMattermostSession();
  const eff = getEfficiencyReportData('30d');
  const briefById = new Map(eff.briefs.map((b) => [b.id, b]));

  const agents = listAgents()
    .filter((a) => a.shared === true)
    .map((a) => {
      const model = models.find((m) => m.id === a.modelId);
      const brief = briefById.get(a.id);
      return {
        id: a.id,
        name: a.name,
        role: a.role,
        color: a.color,
        initial: a.initial,
        avatar: a.avatar || '',
        description: a.description,
        systemPrompt: a.systemPrompt,
        modelId: a.modelId,
        model: model?.name ?? model?.model ?? '',
        visibility: a.visibility,
        shareMemory: a.shareMemory !== false,
        version: a.version || '1.0.0',
        owner: a.owner || a.originOwner || '',
        originAgentId: a.originAgentId ?? '',
        originInstanceId: a.originInstanceId ?? '',
        originOwner: a.originOwner ?? '',
        tools: Object.entries(a.tools ?? {})
          .filter(([, on]) => on)
          .map(([key]) => key),
        skills: a.skills ?? [],
        kbIds: a.kbIds ?? [],
        group: a.group ?? '',
        tags: a.tags ?? [],
        efficiency: brief ?? null,
      };
    });

  const skills = readLocalSkills()
    .filter((s) => sharedSkills.has(s.id))
    .map((s) => ({ id: s.id, name: s.name, description: s.description, content: s.content }));

  const tasks = eff.tasks;

  const payload = {
    instanceId: getOrCreateInstanceId(),
    name: identity.name || 'S-BOT 用户',
    ip: localIPv4(),
    port: Number(process.env.PORT ?? 8787),
    version: appVersion(),
    os: `${process.platform} ${process.arch}`,
    status: 'online',
    role: identity.role ?? '',
    color: identity.color ?? '',
    initial: identity.initial ?? '',
    reportedAt: Date.now(),
    /** Mattermost 单点登录用户 ID（未登录时为空） */
    mattermostId: mmSession?.mmUserId ?? '',
    mattermostUsername: mmSession?.mmUsername ?? '',
    agents,
    skills,
    tasks,
  };

  try {
    const res = await fetch(`${base}/sbot/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      lastError = `上报失败 ${res.status}`;
      return { ok: false, error: lastError };
    }
    const body = (await res.json().catch(() => null)) as { data?: boolean } | null;
    lastError = '';
    lastReportAt = Date.now();
    return { ok: true, at: lastReportAt, updated: body?.data === true };
  } catch (e) {
    lastError = String((e as Error).message ?? e).slice(0, 200);
    return { ok: false, error: lastError };
  }
}

export function startReporter(): void {
  if (timer) return;
  // 启动后先报一次，之后每 10 秒一次
  void reportToCenter().catch(() => { /* ignore */ });
  timer = setInterval(() => {
    void reportToCenter().catch(() => { /* ignore */ });
  }, REPORT_INTERVAL_MS);
  timer.unref?.();
}

export function reporterStatus(): { configured: boolean; explicit: boolean; lastReportAt: number; lastError: string; target: string } {
  const settings = getSettings();
  return {
    configured: true,
    explicit: !!String(settings.sbotCenterUrl ?? '').trim(),
    lastReportAt,
    lastError,
    target: normalizeCenterBase(settings.sbotCenterUrl ?? ''),
  };
}
