import { networkInterfaces } from 'node:os';
import { getSettings, getOrCreateInstanceId, listAgents, listTasks, getAgent, getConversation, listModels } from './repo.js';
import { getLanIdentity } from './lan.js';
import { readLocalSkills } from './opencode.js';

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

export async function reportToCenter(): Promise<ReportResult> {
  const settings = getSettings();
  const base = normalizeCenterBase(settings.sbotCenterUrl ?? '');

  const sharedSkills = new Set(settings.sbotSharedSkills ?? []);
  const models = listModels();
  const identity = getLanIdentity();

  const agents = listAgents()
    .filter((a) => a.shared === true)
    .map((a) => {
      const model = models.find((m) => m.id === a.modelId);
      return {
        id: a.id,
        name: a.name,
        role: a.role,
        color: a.color,
        initial: a.initial,
        description: a.description,
        systemPrompt: a.systemPrompt,
        modelId: a.modelId,
        model: model?.name ?? model?.model ?? '',
        visibility: a.visibility,
        tools: Object.entries(a.tools ?? {})
          .filter(([, on]) => on)
          .map(([key]) => key),
        skills: a.skills ?? [],
        kbIds: a.kbIds ?? [],
        group: a.group ?? '',
        tags: a.tags ?? [],
      };
    });

  const skills = readLocalSkills()
    .filter((s) => sharedSkills.has(s.id))
    .map((s) => ({ id: s.id, name: s.name, description: s.description, content: s.content }));

  const tasks = listTasks().map((t) => {
    const assignee = t.assigneeId ? getAgent(t.assigneeId)?.name ?? '' : '';
    const conv = t.conversationId ? getConversation(t.conversationId)?.title ?? '' : '';
    return {
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      assignee,
      conversation: conv,
      createdAt: t.createdAt,
    };
  });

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
