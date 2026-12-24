import { getSettings } from './repo.js';
import { latestMattermostSession } from './mattermostAuth.js';

export interface MattermostUser {
  id: string;
  username: string;
  name: string;
  role: string;
  status: string;
  online: boolean;
}

export interface MattermostStatus {
  configured: boolean;
  ok: boolean;
  mock?: boolean;
  url?: string;
  bot?: { id: string; username: string; name: string };
  /** 当前使用的 Mattermost 凭据：单点登录用户令牌 / 系统 Bot Token / 模拟 */
  via?: 'sso' | 'bot' | 'mock';
  error?: string;
}

interface MmAuthConfig {
  url: string;
  token: string;
  fallbackToken: string;
  configured: boolean;
  via: 'sso' | 'bot' | 'none';
  user?: { id: string; username: string; name: string };
}

function config(): MmAuthConfig {
  const s = getSettings();
  const url = (s.mattermostUrl ?? '').trim().replace(/\/+$/, '');
  const botToken = (s.mattermostToken ?? '').trim();
  if (!url) return { url: '', token: '', fallbackToken: botToken, configured: false, via: 'none' };
  // 单点登录后优先用当前用户的 Mattermost access token（转发/私信都显示为你本人发出）；
  // 没有单点登录时才退回设置里的 Bot / 系统 Token。
  const mm = latestMattermostSession();
  const ssoToken = (mm?.mmAccessToken ?? '').trim();
  if (ssoToken) {
    return {
      url,
      token: ssoToken,
      fallbackToken: botToken && botToken !== ssoToken ? botToken : '',
      configured: true,
      via: 'sso',
      user: { id: mm!.mmUserId, username: mm!.mmUsername, name: mm!.human.name },
    };
  }
  if (botToken) return { url, token: botToken, fallbackToken: '', configured: true, via: 'bot' };
  return { url, token: '', fallbackToken: '', configured: false, via: 'none' };
}

export function isMattermostConfigured(): boolean {
  return config().configured;
}

/**
 * 没有配置真实 Mattermost 时使用的服务端模拟数据。
 * 后续接真实 Mattermost 只需要在设置里填地址和 Token，调用方不用改。
 */
const MOCK_USERS: MattermostUser[] = [
  { id: 'mock_u_zhoumin', username: 'zhoumin', name: '周敏', role: '产品经理', status: 'online', online: true },
  { id: 'mock_u_liqiang', username: 'liqiang', name: '李强', role: '后端工程师', status: 'offline', online: false },
  { id: 'mock_u_wanglu', username: 'wanglu', name: '王璐', role: 'UI 设计师', status: 'away', online: true },
];

let mockSeq = 0;
const mockPosts: Array<{ id: string; username: string; channelId?: string; message: string; at: number }> = [];

export interface MattermostChannel {
  id: string;
  name: string;
  displayName: string;
  teamId: string;
  teamName: string;
  type: string;
  /** 打开频道的链接（真实服务才有） */
  url?: string;
}

const MOCK_CHANNELS: MattermostChannel[] = [
  { id: 'mock_ch_dev', name: 'dev-team', displayName: '研发团队', teamId: 'mock_team', teamName: 's-bot', type: 'O' },
  { id: 'mock_ch_ai', name: 'ai-daily', displayName: 'AI 日报', teamId: 'mock_team', teamName: 's-bot', type: 'O' },
  { id: 'mock_ch_test', name: 'sbot-test', displayName: 'S-BOT 测试', teamId: 'mock_team', teamName: 's-bot', type: 'O' },
];

/** 机器人能发消息的频道（公开 + 私有，需机器人已加入） */
export async function listMattermostChannels(): Promise<MattermostChannel[]> {
  const { configured, url } = config();
  if (!configured) return MOCK_CHANNELS;

  interface RawTeam { id: string; name: string; display_name?: string }
  interface RawChannel { id: string; name: string; display_name?: string; team_id?: string; type?: string }
  const teams = await mmFetch<RawTeam[]>('/users/me/teams?per_page=200');
  const out: MattermostChannel[] = [];
  for (const team of teams) {
    try {
      const chans = await mmFetch<RawChannel[]>(`/users/me/teams/${team.id}/channels?per_page=200`);
      for (const ch of chans) {
        if (ch.type !== 'O' && ch.type !== 'P') continue;
        out.push({
          id: ch.id,
          name: ch.name,
          displayName: ch.display_name || ch.name,
          teamId: team.id,
          teamName: team.name,
          type: ch.type,
          url: `${url}/${team.name}/channels/${ch.name}`,
        });
      }
    } catch {
      /* 某个团队取不到就跳过，不影响其它团队 */
    }
  }
  return out.sort((a, b) => `${a.teamName}/${a.displayName}`.localeCompare(`${b.teamName}/${b.displayName}`));
}

/** 把一段 Markdown 消息发到指定频道 */
export async function sendMattermostChannel(channelId: string, message: string): Promise<{
  ok: boolean;
  mock?: boolean;
  postId?: string;
  channel?: MattermostChannel;
  error?: string;
}> {
  const { configured } = config();
  if (!configured) {
    const channel = MOCK_CHANNELS.find((c) => c.id === channelId);
    if (!channel) return { ok: false, error: '模拟 Mattermost 里没有这个频道' };
    const postId = `mock_post_${++mockSeq}`;
    mockPosts.push({ id: postId, username: 'sbot-mock', channelId, message, at: Date.now() });
    console.log(`[s-bot] mock mattermost → #${channel.name}: ${message.slice(0, 120)}`);
    return { ok: true, mock: true, postId, channel };
  }
  try {
    const channel = (await listMattermostChannels()).find((c) => c.id === channelId);
    if (!channel) return { ok: false, error: '找不到该频道，或当前账号/机器人还没加入这个频道' };
    const post = await mmFetch<{ id: string }>('/posts', {
      method: 'POST',
      body: JSON.stringify({ channel_id: channelId, message }),
    });
    return { ok: true, postId: post.id, channel };
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e) };
  }
}

export function getMockMattermostPosts() {
  return mockPosts.slice(-50);
}

function findMockUser(username: string): MattermostUser | null {
  const name = username.trim().replace(/^@/, '').toLowerCase();
  return MOCK_USERS.find((u) => u.username.toLowerCase() === name || u.name === username.trim()) ?? null;
}

async function mmFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const cm = config();
  if (!cm.url || !cm.token) throw new Error('还没配置 Mattermost 地址或 Token');

  const doFetch = (token: string) => fetch(`${cm.url}/api/v4${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      ...(init.headers as Record<string, string> | undefined),
    },
    signal: AbortSignal.timeout(10_000),
  });

  let res = await doFetch(cm.token);
  // 单点登录令牌失效时如果还配置了系统 Token，尝试兜底一次
  if (res.status === 401 && cm.fallbackToken) {
    await res.text().catch(() => '');
    res = await doFetch(cm.fallbackToken);
  }

  const text = await res.text();
  let body: any = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* 非 JSON */ }

  if (!res.ok) {
    const detail = body?.message ? String(body.message) : text.slice(0, 200);
    const err = new Error(`Mattermost ${res.status}${detail ? `：${detail}` : ''}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  return body as T;
}

interface RawUser {
  id: string;
  username: string;
  first_name?: string;
  last_name?: string;
  nickname?: string;
  position?: string;
  delete_at?: number;
}

interface RawStatus {
  user_id: string;
  status: string;
}

function displayName(user: RawUser): string {
  const nickname = user.nickname?.trim();
  if (nickname) return nickname;
  const full = [user.first_name, user.last_name].filter(Boolean).join(' ').trim();
  return full || user.username;
}

function toMattermostUser(user: RawUser, status?: string): MattermostUser {
  const st = status || 'offline';
  return {
    id: user.id,
    username: user.username,
    name: displayName(user),
    role: user.position?.trim() || 'Mattermost 同事',
    status: st,
    online: st !== 'offline',
  };
}

export async function getMattermostStatus(): Promise<MattermostStatus> {
  const cm = config();
  if (!cm.configured) {
    return {
      configured: false,
      mock: true,
      ok: true,
      url: 'mock://mattermost',
      via: 'mock',
      bot: { id: 'mock_bot', username: 'sbot-mock', name: 'S-BOT 模拟' },
    };
  }
  try {
    const me = await mmFetch<RawUser>('/users/me');
    return {
      configured: true,
      ok: true,
      url: cm.url,
      via: cm.via === 'sso' ? 'sso' : 'bot',
      bot: { id: me.id, username: me.username, name: displayName(me) },
    };
  } catch (e) {
    return { configured: true, ok: false, url: cm.url, via: cm.via === 'sso' ? 'sso' : 'bot', error: String((e as Error).message ?? e) };
  }
}

/** 按关键字搜索 Mattermost 用户，并带上在线状态 */
export async function searchMattermostUsers(term: string, limit = 20): Promise<MattermostUser[]> {
  if (!config().configured) {
    const q = term.trim().toLowerCase();
    return MOCK_USERS.filter((u) => !q || `${u.username} ${u.name} ${u.role}`.toLowerCase().includes(q)).slice(0, limit);
  }
  const me = await mmFetch<RawUser>('/users/me');
  const users = await mmFetch<RawUser[]>('/users/search', {
    method: 'POST',
    body: JSON.stringify({ term, allow_inactive: true }),
  });

  const picked = users
    .filter((u) => u && u.id !== me.id && !(u.delete_at && u.delete_at > 0))
    .slice(0, limit);
  if (!picked.length) return [];

  let statuses: RawStatus[] = [];
  try {
    statuses = await mmFetch<RawStatus[]>('/users/status/ids', {
      method: 'POST',
      body: JSON.stringify(picked.map((u) => u.id)),
    });
  } catch {
    /* 状态接口失败就都按离线显示 */
  }
  const byId = new Map(statuses.map((s) => [s.user_id, s.status]));
  return picked.map((u) => toMattermostUser(u, byId.get(u.id)));
}

/** 列出当前账号所在 Mattermost 团队的同事（侧边栏「同事」通讯录用），带在线状态 */
export async function listMattermostUsers(query = '', limit = 100): Promise<MattermostUser[]> {
  const q = query.trim().toLowerCase();
  if (!config().configured) {
    return MOCK_USERS
      .filter((u) => !q || `${u.username} ${u.name} ${u.role}`.toLowerCase().includes(q))
      .slice(0, limit);
  }
  const me = await mmFetch<RawUser>('/users/me');
  interface RawTeam { id: string; name?: string }
  const teams = await mmFetch<RawTeam[]>('/users/me/teams?per_page=200').catch(() => [] as RawTeam[]);
  const byId = new Map<string, RawUser>();
  for (const team of Array.isArray(teams) ? teams : []) {
    try {
      const list = await mmFetch<RawUser[]>(`/users?in_team=${encodeURIComponent(team.id)}&per_page=200&active=true`);
      for (const u of Array.isArray(list) ? list : []) {
        if (!u?.id || u.id === me.id) continue;
        if (u.delete_at && u.delete_at > 0) continue;
        byId.set(u.id, u);
      }
    } catch { /* 某个团队读不到就跳过 */ }
  }
  if (byId.size === 0 && q) {
    try {
      const list = await mmFetch<RawUser[]>('/users/search', { method: 'POST', body: JSON.stringify({ term: query, allow_inactive: false }) });
      for (const u of Array.isArray(list) ? list : []) {
        if (!u?.id || u.id === me.id) continue;
        byId.set(u.id, u);
      }
    } catch { /* ignore */ }
  }
  const picked = [...byId.values()]
    .filter((u) => !q || `${u.username ?? ''} ${displayName(u)} ${u.position ?? ''}`.toLowerCase().includes(q))
    .slice(0, Math.max(1, limit));
  if (!picked.length) return [];
  let statuses: RawStatus[] = [];
  try {
    statuses = await mmFetch<RawStatus[]>('/users/status/ids', { method: 'POST', body: JSON.stringify(picked.map((u) => u.id)) });
  } catch { /* ignore */ }
  const statusById = new Map(statuses.map((s) => [s.user_id, s.status]));
  return picked
    .map((u) => toMattermostUser(u, statusById.get(u.id)))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'zh-CN'));
}

export async function findMattermostUser(username: string): Promise<MattermostUser> {
  const name = username.trim().replace(/^@/, '');
  if (!name) throw new Error('Mattermost 账号不能为空');
  if (!config().configured) {
    const user = findMockUser(name);
    if (!user) throw new Error(`模拟 Mattermost 里没有账号 @${name}`);
    return user;
  }
  const user = await mmFetch<RawUser>(`/users/username/${encodeURIComponent(name)}`);
  let status = 'offline';
  try {
    const st = await mmFetch<RawStatus>(`/users/${user.id}/status`);
    status = st.status;
  } catch { /* ignore */ }
  return toMattermostUser(user, status);
}

/** 给指定 Mattermost 账号发私信；未配置真实服务时走服务端模拟接口 */
export async function sendMattermostDm(username: string, message: string): Promise<{
  ok: boolean;
  mock?: boolean;
  user?: MattermostUser;
  postId?: string;
  error?: string;
}> {
  if (!config().configured) {
    const user = findMockUser(username);
    if (!user) return { ok: false, error: `模拟 Mattermost 里没有账号 @${username.replace(/^@/, '')}` };
    const postId = `mock_post_${++mockSeq}`;
    mockPosts.push({ id: postId, username: user.username, message, at: Date.now() });
    console.log(`[s-bot] mock mattermost → @${user.username}: ${message}`);
    return { ok: true, mock: true, user, postId };
  }
  try {
    const me = await mmFetch<RawUser>('/users/me');
    const target = await findMattermostUser(username);
    const channel = await mmFetch<{ id: string }>('/channels/direct', {
      method: 'POST',
      body: JSON.stringify([me.id, target.id]),
    });
    const post = await mmFetch<{ id: string }>('/posts', {
      method: 'POST',
      body: JSON.stringify({ channel_id: channel.id, message }),
    });
    return { ok: true, user: target, postId: post.id };
  } catch (e) {
    return { ok: false, error: String((e as Error).message ?? e) };
  }
}
