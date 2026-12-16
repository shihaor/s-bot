import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getHuman, getSettings, touchHumanSeen, upsertHuman, type Human } from './repo.js';

/**
 * Mattermost 单点登录（OAuth 2.0 授权码模式）。
 * 参考 business-item-manager 的 MattermostLoginServiceImpl：
 *   authorize → 回调拿 code → /oauth/access_token 换 token → /api/v4/users/me 拿用户信息。
 * S-BOT 是桌面应用，回调地址使用本机回环地址（由前端传入，限制为 127.0.0.1 / localhost）。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const sessionsFile = join(dataDir, 'mm-auth-sessions.json');
const FLOW_TTL = 10 * 60 * 1000;
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;

export interface MmAuthConfig {
  url: string;
  clientId: string;
  clientSecret: string;
  configured: boolean;
}

export function mattermostAuthConfig(): MmAuthConfig {
  const s = getSettings();
  const url = (s.mattermostUrl ?? '').trim().replace(/\/+$/, '');
  const clientId = (s.mattermostClientId ?? '').trim();
  const clientSecret = (s.mattermostClientSecret ?? '').trim();
  return { url, clientId, clientSecret, configured: !!url && !!clientId && !!clientSecret };
}

export interface MmSsoUserInfo {
  id: string;
  username: string;
  nickname?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  roles?: string;
  position?: string;
}

export interface MmLoginResult {
  token: string;
  human: Human;
  mattermost: { id: string; username: string; name: string; email: string; role: string; position: string };
}

interface PendingFlow {
  state: string;
  redirectUri: string;
  createdAt: number;
  status: 'pending' | 'done' | 'error';
  result?: MmLoginResult;
  error?: string;
}

const pending = new Map<string, PendingFlow>();

function prunePending(): void {
  const now = Date.now();
  for (const [state, flow] of pending) {
    if (now - flow.createdAt > FLOW_TTL) pending.delete(state);
  }
}

export interface SessionRecord {
  token: string;
  humanId: string;
  mmUserId: string;
  mmUsername: string;
  /** 用户本人的 Mattermost access_token（用于同步私聊和以用户身份发消息，仅保存在本机） */
  mmAccessToken?: string;
  createdAt: number;
  expiresAt: number;
}

let sessions: Record<string, SessionRecord> | null = null;

function loadSessions(): Record<string, SessionRecord> {
  if (sessions) return sessions;
  try {
    if (existsSync(sessionsFile)) {
      const parsed = JSON.parse(readFileSync(sessionsFile, 'utf8')) as Record<string, SessionRecord>;
      if (parsed && typeof parsed === 'object') sessions = parsed;
    }
  } catch { /* ignore */ }
  if (!sessions) sessions = {};
  return sessions;
}

function persistSessions(): void {
  try {
    mkdirSync(dirname(sessionsFile), { recursive: true });
    writeFileSync(sessionsFile, JSON.stringify(loadSessions()), 'utf8');
  } catch { /* 持久化失败不影响本次登录 */ }
}

function pruneSessions(): void {
  const map = loadSessions();
  const now = Date.now();
  let changed = false;
  for (const [token, rec] of Object.entries(map)) {
    if (!rec || rec.expiresAt <= now) {
      delete map[token];
      changed = true;
    }
  }
  if (changed) persistSessions();
}

/** 把用户在本地 S-BOT 里对应用户标记为在线（供 presence / 通讯录使用） */
export function markMattermostHumanOnline(humanId: string): Human | null {
  if (!humanId) return null;
  touchHumanSeen(humanId);
  return getHuman(humanId);
}

function validateRedirectUri(input: string): string {
  const raw = String(input ?? '').trim();
  const fallback = `http://127.0.0.1:${process.env.PORT || '8787'}/api/auth/mattermost/callback`;
  const value = raw || fallback;
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new Error('回调地址格式不正确');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('回调地址必须是 http/https');
  const host = u.hostname.toLowerCase();
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') {
    throw new Error('单点登录回调地址只能是本机地址（127.0.0.1 / localhost）');
  }
  if (u.pathname !== '/api/auth/mattermost/callback') throw new Error('回调地址路径必须是 /api/auth/mattermost/callback');
  return u.toString();
}

export function startMattermostAuth(redirectUriInput?: string): { url: string; state: string; redirectUri: string } {
  prunePending();
  const cfg = mattermostAuthConfig();
  if (!cfg.url) throw new Error('请先在设置里配置 Mattermost 地址');
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error('Mattermost 单点登录还没配置：请在设置 → Mattermost 里填写 OAuth Client ID 和 Client Secret');
  }
  const redirectUri = validateRedirectUri(redirectUriInput ?? '');
  const state = randomBytes(16).toString('hex');
  pending.set(state, { state, redirectUri, createdAt: Date.now(), status: 'pending' });

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    scope: 'openid profile email',
    state,
  });
  return { url: `${cfg.url}/oauth/authorize?${params.toString()}`, state, redirectUri };
}

export function getMattermostFlow(state: string): PendingFlow | null {
  prunePending();
  return pending.get(state) ?? null;
}

function displayNameOf(u: MmSsoUserInfo): string {
  const nick = (u.nickname ?? '').trim();
  if (nick) return nick;
  const full = `${u.first_name ?? ''}${u.last_name ?? ''}`.trim();
  if (full) return full;
  return (u.username ?? '').trim() || 'Mattermost 用户';
}

function roleOf(u: MmSsoUserInfo): string {
  const pos = (u.position ?? '').trim();
  if (pos) return pos;
  const roles = String(u.roles ?? '');
  if (roles.includes('system_admin')) return '系统管理员';
  if (roles.includes('team_admin')) return '团队管理员';
  return 'Mattermost 用户';
}

/** 回调：用 code 换 access_token → 取 users/me → 建/找本地用户 → 签发 S-BOT 会话令牌 */
export async function completeMattermostAuth(state: string, code: string): Promise<MmLoginResult> {
  const flow = getMattermostFlow(state);
  if (!flow) throw new Error('登录请求已失效，请回到 S-BOT 重新发起单点登录');
  if (flow.status === 'done' && flow.result) return flow.result;
  if (!code) {
    flow.status = 'error';
    flow.error = 'Mattermost 没有返回授权码';
    throw new Error(flow.error);
  }
  const cfg = mattermostAuthConfig();
  if (!cfg.configured) {
    flow.status = 'error';
    flow.error = 'Mattermost 单点登录配置不完整';
    throw new Error(flow.error);
  }

  try {
    const tokenRes = await fetch(`${cfg.url}/oauth/access_token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: flow.redirectUri,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const tokenText = await tokenRes.text();
    if (!tokenRes.ok) {
      throw new Error(`Mattermost 获取 access_token 失败（${tokenRes.status}）：${tokenText.slice(0, 200)}`);
    }
    let accessToken = '';
    try {
      const parsed = JSON.parse(tokenText) as { access_token?: string };
      accessToken = String(parsed.access_token ?? '');
    } catch {
      throw new Error('Mattermost 返回的 token 不是合法 JSON');
    }
    if (!accessToken) throw new Error('Mattermost 响应里没有 access_token');

    const meRes = await fetch(`${cfg.url}/api/v4/users/me`, {
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    const meText = await meRes.text();
    if (!meRes.ok) throw new Error(`获取 Mattermost 用户信息失败（${meRes.status}）：${meText.slice(0, 200)}`);
    const me = JSON.parse(meText) as MmSsoUserInfo;
    if (!me?.username) throw new Error('Mattermost 用户信息缺少 username');

    const displayName = displayNameOf(me);
    const role = roleOf(me);
    const human = upsertHuman({ name: displayName, role });
    touchHumanSeen(human.id);

    const token = randomBytes(24).toString('hex');
    pruneSessions();
    const map = loadSessions();
    map[token] = {
      token,
      humanId: human.id,
      mmUserId: String(me.id ?? ''),
      mmUsername: String(me.username),
      mmAccessToken: accessToken,
      createdAt: Date.now(),
      expiresAt: Date.now() + SESSION_TTL,
    };
    persistSessions();

    const result: MmLoginResult = {
      token,
      human,
      mattermost: {
        id: String(me.id ?? ''),
        username: String(me.username),
        name: displayName,
        email: String(me.email ?? ''),
        role,
        position: String(me.position ?? ''),
      },
    };
    flow.status = 'done';
    flow.result = result;
    return result;
  } catch (e) {
    flow.status = 'error';
    flow.error = String((e as Error)?.message ?? e);
    throw e;
  }
}

export function markMattermostAuthError(state: string, error: string): void {
  const flow = getMattermostFlow(state);
  if (flow) {
    flow.status = 'error';
    flow.error = error;
  }
}

export function mattermostAuthSession(token: string): (SessionRecord & { human: Human }) | null {
  const t = String(token ?? '').trim();
  if (!t) return null;
  pruneSessions();
  const rec = loadSessions()[t];
  if (!rec) return null;
  const human = getHuman(rec.humanId);
  if (!human) return null;
  touchHumanSeen(human.id);
  return { ...rec, human };
}

/** 最近一次单点登录会话（同步 Mattermost 私聊 / 以用户身份发消息用） */
export function latestMattermostSession(): (SessionRecord & { human: Human }) | null {
  pruneSessions();
  const list = Object.values(loadSessions());
  if (!list.length) return null;
  list.sort((a, b) => b.createdAt - a.createdAt);
  for (const rec of list) {
    if (!rec.mmAccessToken) continue;
    const human = getHuman(rec.humanId);
    if (human) return { ...rec, human };
  }
  return null;
}

export function mattermostAuthLogout(token: string): void {
  const map = loadSessions();
  if (map[token]) {
    delete map[token];
    persistSessions();
  }
}
