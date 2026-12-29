import { getSettings } from './repo.js';
import { normalizeCenterBase } from './sbotCenter.js';

/**
 * 云端终端：从技术组件中心拉在线/离线终端列表，以及对方共享出来的智能体和技能。
 * 中心接口在 /item/sbot/terminal/...（见 business-sbot-client-manager）。
 */

export interface CloudTerminal {
  id: number;
  instanceId?: string;
  name: string;
  ip?: string;
  port?: number;
  version?: string;
  os?: string;
  status?: string;
  role?: string;
  color?: string;
  initial?: string;
  agentCount?: number;
  skillCount?: number;
  taskCount?: number;
  lastSeen?: number;
  reportedAt?: number;
  online?: boolean;
}

export interface CloudSharedAgent {
  id: string;
  name: string;
  role?: string;
  description?: string;
  systemPrompt?: string;
  model?: string;
  /** 分享方是否允许同步私聊记忆；false 时只能拉取智能体本体 */
  shareMemory?: boolean;
  skills?: string[];
  tags?: string[];
  tools?: string[];
  owner?: string;
  originAgentId?: string;
  originInstanceId?: string;
  originOwner?: string;
}

export interface CloudSharedSkill {
  id: string;
  name: string;
  description?: string;
  content?: string;
}

export interface CloudTerminalView {
  terminal: CloudTerminal;
  agents: CloudSharedAgent[];
  skills: CloudSharedSkill[];
  tasks: Array<Record<string, unknown>>;
}

function centerBase(): string {
  return normalizeCenterBase(getSettings().sbotCenterUrl ?? '');
}

function timeout(ms: number): AbortSignal {
  return AbortSignal.timeout(ms);
}

async function centerJson<T>(path: string, init: RequestInit = {}, ms = 8000): Promise<T> {
  const url = `${centerBase()}${path}`;
  const res = await fetch(url, { ...init, signal: timeout(ms) });
  if (!res.ok) throw new Error(`技术组件中心返回 ${res.status}`);
  const body = (await res.json().catch(() => null)) as { data?: T; success?: boolean; msg?: string } | null;
  if (!body) throw new Error('技术组件中心返回的不是 JSON');
  if (body.success === false) throw new Error(body.msg || '技术组件中心返回失败');
  return (body.data ?? body) as T;
}

/** 终端列表（中心按 instanceId 去重，只返回最近一次上报的） */
export async function listCloudTerminals(): Promise<{ center: string; terminals: CloudTerminal[] }> {
  const data = await centerJson<any>('/sbot/terminal/listAll', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ startPage: 1, limit: 200 }),
  });
  const list: CloudTerminal[] = Array.isArray(data)
    ? data
    : (data?.list ?? data?.records ?? data?.content ?? []);
  return { center: centerBase(), terminals: list };
}

/** 某台终端共享出来的智能体 / 技能（中心缓存的是最近一次上报内容） */
export async function viewCloudTerminal(id: number | string): Promise<CloudTerminalView> {
  const data = await centerJson<any>(`/sbot/terminal/view/${encodeURIComponent(String(id))}`);
  return {
    terminal: data as CloudTerminal,
    agents: Array.isArray(data?.agents) ? data.agents : [],
    skills: Array.isArray(data?.skills) ? data.skills : [],
    tasks: Array.isArray(data?.tasks) ? data.tasks : [],
  };
}

/** 从中心代理下载某台终端上的智能体包（带私聊记忆） */
export async function downloadCloudAgent(id: number | string, agentId: string, withMemory = true): Promise<Buffer> {
  const url = `${centerBase()}/sbot/terminal/agent/download/${encodeURIComponent(String(id))}?agentId=${encodeURIComponent(agentId)}&withMemory=${withMemory ? 'true' : 'false'}`;
  const res = await fetch(url, { signal: timeout(60_000) });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j?.msg || j?.message || text;
    } catch { /* 保持原文 */ }
    throw new Error(msg?.slice(0, 200) || `下载失败 ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 4 || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error('终端返回的不是智能体压缩包');
  }
  return buf;
}
