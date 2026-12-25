import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { broadcast } from './events.js';
import { latestMattermostSession } from './mattermostAuth.js';
import {
  addMember,
  addMessage,
  ensureExternalGroupConversation,
  ensureHumanDm,
  getConversation,
  getDefaultModel,
  getHuman,
  getSettings,
  listMessages,
  messageExists,
  upsertHuman,
  type Human,
} from './repo.js';
import type { Conversation } from '@sbot/shared';
import { completeChat, type ChatTurn, type ModelConfig } from './runtime.js';
import { slotMetaFromConfig, withModelSlot } from './modelScheduler.js';

/**
 * Mattermost 私聊 <-> S-BOT 消息列表同步，以及按策略自动回复。
 * 使用当前单点登录用户的 Mattermost access_token 以"我"的身份读取 DM 并发消息：
 *   - 别人发给我的 DM → 在 S-BOT 里出现一条该同事私聊的消息（human）；
 *   - 我在 S-BOT 里回复 → 以我的身份发回 Mattermost；
 *   - 自动回复策略：off / all / allowlist（按 Mattermost 用户名或姓名）/ keywords（消息包含关键词）；
 *   - 自动回复调用模型，按配置的语气提示词以"我"的口吻生成后发回 Mattermost，并写入 S-BOT 记录。
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));
const stateFile = join(dataDir, 'mm-bridge-state.json');
const POLL_INTERVAL = 4000;

interface BridgeLink {
  convId: string;
  channelId: string;
  peerMmUserId: string;
  peerUsername: string;
  peerName: string;
}

interface ChannelLink {
  convId: string;
  mmChannelId: string;
  teamId: string;
  channelName: string;
  displayName: string;
}

interface BridgeState {
  links: Record<string, BridgeLink>;
  /** Mattermost 频道（含群组/公开/私有频道）@ 我时的映射：convId -> 频道 */
  channelLinks: Record<string, ChannelLink>;
  lastPostAt: Record<string, number>;
  processedPostIds: string[];
  humanByMmId: Record<string, string>;
}

function emptyState(): BridgeState {
  return { links: {}, channelLinks: {}, lastPostAt: {}, processedPostIds: [], humanByMmId: {} };
}

let state: BridgeState = loadState();

function loadState(): BridgeState {
  try {
    if (existsSync(stateFile)) {
      const raw = JSON.parse(readFileSync(stateFile, 'utf8')) as Partial<BridgeState>;
      return {
        links: raw.links && typeof raw.links === 'object' ? raw.links : {},
        channelLinks: raw.channelLinks && typeof raw.channelLinks === 'object' ? raw.channelLinks : {},
        lastPostAt: raw.lastPostAt && typeof raw.lastPostAt === 'object' ? raw.lastPostAt : {},
        processedPostIds: Array.isArray(raw.processedPostIds) ? raw.processedPostIds.map(String) : [],
        humanByMmId: raw.humanByMmId && typeof raw.humanByMmId === 'object' ? raw.humanByMmId : {},
      };
    }
  } catch { /* ignore */ }
  return emptyState();
}

function persistState(): void {
  try {
    mkdirSync(dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  } catch { /* ignore */ }
}

function markProcessed(id: string): void {
  if (!id) return;
  if (!state.processedPostIds.includes(id)) {
    state.processedPostIds.push(id);
    if (state.processedPostIds.length > 2000) {
      state.processedPostIds.splice(0, state.processedPostIds.length - 2000);
    }
  }
}

interface MmPost {
  id: string;
  create_at: number;
  update_at?: number;
  user_id: string;
  channel_id?: string;
  message?: string;
  root_id?: string;
  type?: string;
  file_ids?: string[];
  props?: Record<string, unknown>;
}

interface MmFileInfo {
  id: string;
  name?: string;
  mime_type?: string;
  extension?: string;
  size?: number;
  width?: number;
  height?: number;
}

type ImagePart = { type: 'image'; name: string; mime: string; size: number; dataUrl: string };
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

interface MmChannel {
  id: string;
  name?: string;
  display_name?: string;
  type?: string;
  team_id?: string;
}

interface MmUser {
  id: string;
  username?: string;
  nickname?: string;
  first_name?: string;
  last_name?: string;
  email?: string;
  roles?: string;
  position?: string;
}

interface MmPostsResponse {
  order?: string[];
  posts?: Record<string, MmPost>;
}

class MmHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function mmFetch<T>(baseUrl: string, token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers as Record<string, string> | undefined),
      authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new MmHttpError(res.status, `Mattermost ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return {} as T;
  }
}

function splitList(raw: string): string[] {
  return String(raw ?? '')
    .split(/[,\n，;；]+/)
    .map((s) => s.trim().replace(/^@/, ''))
    .filter(Boolean);
}

function displayNameOf(u: MmUser): string {
  const nick = (u.nickname ?? '').trim();
  if (nick) return nick;
  const full = `${u.first_name ?? ''}${u.last_name ?? ''}`.trim();
  if (full) return full;
  return (u.username ?? '').trim() || 'Mattermost 同事';
}

function roleOf(u: MmUser): string {
  const pos = (u.position ?? '').trim();
  if (pos) return pos;
  const roles = String(u.roles ?? '');
  if (roles.includes('system_admin')) return '系统管理员';
  if (roles.includes('team_admin')) return '团队管理员';
  return 'Mattermost 同事';
}

const userCache = new Map<string, MmUser>();

function findLinkByChannel(channelId: string): BridgeLink | undefined {
  return Object.values(state.links).find((l) => l.channelId === channelId);
}

function findChannelLink(channelId: string): ChannelLink | undefined {
  return Object.values(state.channelLinks).find((l) => l.mmChannelId === channelId);
}

async function getMmUser(baseUrl: string, token: string, userId: string): Promise<MmUser | null> {
  if (!userId) return null;
  const cached = userCache.get(userId);
  if (cached) return cached;
  try {
    const u = await mmFetch<MmUser>(baseUrl, token, `/api/v4/users/${encodeURIComponent(userId)}`);
    if (u?.id) {
      userCache.set(userId, u);
      return u;
    }
  } catch { /* ignore */ }
  return null;
}

function mentionsMe(post: MmPost, myUserId: string, myUsername: string): boolean {
  const props = post.props ?? {};
  const raw = props.mentions;
  let ids: string[] = [];
  if (Array.isArray(raw)) ids = raw.map(String);
  else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) ids = parsed.map(String);
    } catch { /* ignore */ }
  }
  if (myUserId && ids.includes(myUserId)) return true;
  const text = String(post.message ?? '');
  const uname = (myUsername ?? '').replace(/^@/, '');
  if (!uname) return false;
  try {
    const esc = uname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-zA-Z0-9._-])@${esc}(?![a-zA-Z0-9._-])`, 'i').test(text);
  } catch {
    return text.toLowerCase().includes(`@${uname.toLowerCase()}`);
  }
}

function isBotPost(post: MmPost): boolean {
  const props = post.props ?? {};
  return String(props.from_bot ?? '').toLowerCase() === 'true' || String(props.from_webhook ?? '').toLowerCase() === 'true';
}

function resolvePeerHuman(mm: MmUser): Human {
  const mapped = state.humanByMmId[mm.id];
  let human = mapped ? getHuman(mapped) : null;
  if (!human) {
    const name = displayNameOf(mm);
    human = upsertHuman({ name, role: roleOf(mm) });
    state.humanByMmId[mm.id] = human.id;
    persistState();
    // 新同事第一次出现：通知客户端刷新通讯录/同事列表
    broadcast('humans', {});
  }
  return human;
}

function shouldAutoReply(peerUsername: string, peerName: string, text: string): boolean {
  const s = getSettings();
  if (!s.mattermostBridgeEnabled) return false;
  const policy = s.mattermostAutoReplyPolicy;
  if (policy === 'all') return true;
  if (policy === 'allowlist') {
    const list = splitList(s.mattermostAutoReplyAllowList).map((x) => x.toLowerCase());
    const uname = peerUsername.toLowerCase();
    const name = peerName.toLowerCase();
    return list.some((x) => x === uname || x === name);
  }
  if (policy === 'keywords') {
    const list = splitList(s.mattermostAutoReplyKeywords).map((x) => x.toLowerCase());
    const lower = text.toLowerCase();
    return list.some((k) => k && lower.includes(k));
  }
  return false;
}

const DEFAULT_PERSONA = '用简洁、自然、口语化的中文回复，像本人在聊天一样；不要暴露 AI 身份，不要长篇大论。';

function modelConfig(): ModelConfig | null {
  const m = getDefaultModel();
  if (!m || !m.baseUrl) return null;
  // 内置执行引擎的 opencode:// 协议不走 OpenAI 兼容 HTTP，这里跳过自动回复
  if (m.baseUrl.startsWith('opencode://')) return null;
  return { baseUrl: m.baseUrl, apiKey: m.apiKey, model: m.model, modelId: m.id, modelName: m.name };
}

function buildReplyTurns(convId: string, myHumanId: string): ChatTurn[] {
  const msgs = listMessages(convId, 24)
    .filter((m) => (m.authorType === 'human' || m.authorType === 'user') && m.text.trim())
    .slice(-18);
  const turns: ChatTurn[] = [];
  for (const m of msgs) {
    // 我发的（SSO 用户或本机用户）是 assistant；对方发的是 user
    const isMine = (m.authorType === 'human' && m.authorId === myHumanId) || m.authorType === 'user';
    const role: 'user' | 'assistant' = isMine ? 'assistant' : 'user';
    const content = m.text.trim().slice(0, 1500);
    // 合并相邻同角色消息，避免部分模型对严格交替敏感
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content = `${last.content}\n${content}`.slice(-2500);
    else turns.push({ role, content });
  }
  return turns;
}

/** 从 Mattermost post 的 file_ids 里下载图片（小图直接转 dataUrl 供 S-BOT 展示/多模态识别） */
async function fetchPostImages(baseUrl: string, token: string, post: MmPost): Promise<ImagePart[]> {
  const ids = Array.isArray(post.file_ids) ? post.file_ids.filter(Boolean).slice(0, 4) : [];
  if (!ids.length) return [];
  const out: ImagePart[] = [];
  for (const id of ids) {
    try {
      const info = await mmFetch<MmFileInfo>(baseUrl, token, `/api/v4/files/${encodeURIComponent(id)}/info`);
      const mime0 = String(info.mime_type ?? '').toLowerCase();
      const ext = String(info.extension ?? String(info.name ?? '').split('.').pop() ?? '').toLowerCase();
      const isImage = mime0.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext);
      if (!isImage) continue;
      if (Number(info.size ?? 0) > MAX_IMAGE_BYTES) continue;
      const res = await fetch(`${baseUrl}/api/v4/files/${encodeURIComponent(id)}`, {
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length || buf.length > MAX_IMAGE_BYTES) continue;
      const mime = mime0 || `image/${ext === 'jpg' ? 'jpeg' : ext || 'png'}`;
      out.push({
        type: 'image',
        name: String(info.name ?? `image.${ext || 'png'}`),
        mime,
        size: buf.length,
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
      });
    } catch { /* 单张图片失败不影响消息 */ }
  }
  return out;
}

function parseModelText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part: any) => (typeof part === 'string' ? part : String(part?.text ?? '')))
      .join('');
  }
  return '';
}

/** 多模态回复：把图片以 OpenAI 兼容的 image_url 格式附在最后一条 user 消息上 */
async function completeChatWithImages(cfg: ModelConfig, system: string, turns: ChatTurn[], images: string[]): Promise<string> {
  const messages: Array<{ role: string; content: unknown }> = [{ role: 'system', content: system }, ...turns];
  if (images.length) {
    let target = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i]!.role === 'user') { target = i; break; }
    }
    if (target < 0) {
      messages.push({ role: 'user', content: [{ type: 'text', text: '请看图片' }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] });
    } else {
      const text = String(messages[target]!.content ?? '').trim() || '请看图片';
      messages[target]!.content = [
        { type: 'text', text },
        ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
      ];
    }
  }
  return withModelSlot(slotMetaFromConfig(cfg, 'mattermost', 'Mattermost 自动回复'), async () => {
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        stream: false,
        temperature: 0.6,
        max_tokens: 600,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`模型请求失败 ${res.status} ${body.slice(0, 300)}`);
    }
    const json = (await res.json()) as { choices?: { message?: { content?: unknown } }[] };
    return parseModelText(json?.choices?.[0]?.message?.content);
  });
}

async function generateAutoReply(
  convId: string,
  myHumanId: string,
  peerName: string,
  myName: string,
  images: string[] = [],
): Promise<string> {
  const cfg = modelConfig();
  if (!cfg) throw new Error('没有可用的 HTTP 模型（请先在设置里配置默认模型）');
  const s = getSettings();
  const persona = (s.mattermostAutoReplyPersona ?? '').trim() || DEFAULT_PERSONA;
  const turns = buildReplyTurns(convId, myHumanId);
  if (!turns.length) throw new Error('没有可回复的消息内容');
  const system = [
    `你正在代替「${myName || '我'}」本人在 Mattermost 里回复同事「${peerName}」。`,
    '请严格按下面的语气/风格要求，用第一人称自然回复，只输出要发送给对方的那一条消息内容。',
    '不要解释、不要加引号、不要加"回复："之类前缀、不要暴露你是 AI 或程序。',
    '如果对方发送了图片，请先理解图片内容再结合上下文回复，不要假装没看到。',
    '',
    '语气/风格要求：',
    persona,
  ].join('\n');
  let reply = '';
  if (images.length) {
    try {
      reply = await completeChatWithImages(cfg, system, turns, images);
    } catch (e) {
      console.warn('[sbot] Mattermost vision auto-reply failed, fallback to text:', String((e as Error)?.message ?? e));
      const fallbackSystem = `${system}\n- 对方发送了一张图片，但当前模型无法识别图片内容；不要编造图片内容，可以自然说明现在看不了图片、请对方用文字说明。`;
      reply = await completeChat(cfg, [{ role: 'system', content: fallbackSystem }, ...turns], { temperature: 0.6, maxTokens: 600 });
    }
  } else {
    reply = await completeChat(cfg, [{ role: 'system', content: system }, ...turns], { temperature: 0.6, maxTokens: 600 });
  }
  const cleaned = String(reply ?? '').trim().replace(/^["'“”]+|["'“”]+$/g, '').trim();
  if (!cleaned) throw new Error('模型返回了空回复');
  return cleaned.slice(0, 4000);
}

async function postAsMe(baseUrl: string, token: string, channelId: string, message: string, rootId = ''): Promise<MmPost> {
  const body: Record<string, unknown> = { channel_id: channelId, message };
  if (rootId) body.root_id = rootId;
  return mmFetch<MmPost>(baseUrl, token, '/api/v4/posts', { method: 'POST', body: JSON.stringify(body) });
}

function addSbotMessage(
  conversationId: string,
  author: { type: 'human' | 'user'; id: string | null; name: string | null; color: string | null; initial: string | null },
  text: string,
  id: string,
  createdAt: number,
  parts: unknown[] = [],
): void {
  if (!text.trim() && parts.length === 0) return;
  if (messageExists(id)) return;
  addMessage({
    id,
    conversationId,
    authorType: author.type,
    authorId: author.id,
    authorName: author.name,
    authorColor: author.color,
    authorInitial: author.initial,
    role: author.type === 'user' ? 'user' : 'user',
    text,
    parts,
    createdAt: createdAt || Date.now(),
  });
}

async function handleIncomingPost(
  baseUrl: string,
  token: string,
  myHuman: Human,
  channel: MmChannel,
  link: BridgeLink,
  peerHuman: Human,
  post: MmPost,
  myMmUserId: string,
): Promise<void> {
  const text = String(post.message ?? '').trim();
  const images = await fetchPostImages(baseUrl, token, post);
  if (!text && images.length === 0) return;
  const displayText = text || '[图片]';
  const createdAt = Number(post.create_at) || Date.now();
  const msgId = `mm_${post.id}`;
  const isMine = post.user_id === myMmUserId;

  if (isMine) {
    // 我在 Mattermost 客户端发的消息：也同步到 S-BOT（和自动回复、手动回复的 id 去重）
    const recent = listMessages(link.convId, 12);
    const dup = recent.some((m) => m.text === displayText && Math.abs(m.createdAt - createdAt) < 5000);
    if (!dup) {
      addSbotMessage(
        link.convId,
        { type: 'human', id: myHuman.id, name: myHuman.name, color: myHuman.color, initial: myHuman.initial },
        displayText,
        msgId,
        createdAt,
        images,
      );
    }
    return;
  }

  // 别人发来的消息：写入 S-BOT 私聊会话
  addSbotMessage(
    link.convId,
    { type: 'human', id: peerHuman.id, name: peerHuman.name, color: peerHuman.color, initial: peerHuman.initial },
    displayText,
    msgId,
    createdAt,
    images,
  );

  if (!shouldAutoReply(link.peerUsername, peerHuman.name, displayText)) return;
  try {
    const reply = await generateAutoReply(link.convId, myHuman.id, peerHuman.name, myHuman.name, images.map((img) => img.dataUrl));
    const sent = await postAsMe(baseUrl, token, channel.id ?? link.channelId, reply, post.root_id ?? '');
    if (sent?.id) markProcessed(sent.id);
    persistState();
    addSbotMessage(
      link.convId,
      { type: 'human', id: myHuman.id, name: myHuman.name, color: myHuman.color, initial: myHuman.initial },
      reply,
      `mm_${sent?.id ?? `auto_${Date.now()}`}`,
      Number(sent?.create_at) || Date.now(),
    );
  } catch (e) {
    console.warn('[sbot] Mattermost auto-reply failed:', String((e as Error)?.message ?? e));
  }
}

async function ensureLink(baseUrl: string, token: string, myMmUserId: string, myHuman: Human, channel: MmChannel): Promise<{ link: BridgeLink; peerHuman: Human } | null> {
  const channelId = channel.id;
  let link = findLinkByChannel(channelId);
  if (link) {
    const conv = getConversation(link.convId);
    const peerHuman = link.peerMmUserId ? (state.humanByMmId[link.peerMmUserId] ? getHuman(state.humanByMmId[link.peerMmUserId]!) : null) : null;
    if (conv && peerHuman) return { link, peerHuman };
    // 会话或本地用户被删了：清掉旧 link 重建
    for (const [cid, l] of Object.entries(state.links)) {
      if (l.channelId === channelId) delete state.links[cid];
    }
    persistState();
  }

  const name = String(channel.name ?? '');
  const parts = name.split('__').filter(Boolean);
  const peerMmUserId = parts.find((x) => x !== myMmUserId) ?? '';
  if (!peerMmUserId) return null;

  let mmUser = userCache.get(peerMmUserId);
  if (!mmUser) {
    try {
      mmUser = await mmFetch<MmUser>(baseUrl, token, `/api/v4/users/${encodeURIComponent(peerMmUserId)}`);
      if (mmUser?.id) userCache.set(peerMmUserId, mmUser);
    } catch {
      return null;
    }
  }
  if (!mmUser) return null;
  const peerHuman = resolvePeerHuman(mmUser);
  const conv = ensureHumanDm(peerHuman.id);
  link = {
    convId: conv.id,
    channelId,
    peerMmUserId,
    peerUsername: String(mmUser.username ?? ''),
    peerName: peerHuman.name,
  };
  state.links[conv.id] = link;
  persistState();
  return { link, peerHuman };
}

/** 频道（公开/私有/群组）里 @ 我：为频道建立/复用一个 S-BOT 群聊会话 */
function ensureChannelLink(myHuman: Human, channel: MmChannel): ChannelLink {
  const channelId = channel.id;
  const existing = findChannelLink(channelId);
  if (existing && getConversation(existing.convId)) return existing;
  if (existing) delete state.channelLinks[existing.convId];
  const display = String(channel.display_name ?? channel.name ?? channelId).trim() || channelId;
  const convId = `cv_mm_${channelId}`;
  const conv = ensureExternalGroupConversation(convId, `Mattermost #${display}`);
  addMember(conv.id, myHuman.id, 'human');
  const link: ChannelLink = {
    convId: conv.id,
    mmChannelId: channelId,
    teamId: String(channel.team_id ?? ''),
    channelName: String(channel.name ?? ''),
    displayName: display,
  };
  state.channelLinks[conv.id] = link;
  persistState();
  return link;
}

async function handleChannelMentionPost(
  baseUrl: string,
  token: string,
  myHuman: Human,
  channel: MmChannel,
  link: ChannelLink,
  post: MmPost,
  myMmUserId: string,
): Promise<void> {
  const text = String(post.message ?? '').trim();
  const images = await fetchPostImages(baseUrl, token, post);
  if (!text && images.length === 0) return;
  const displayText = text || '[图片]';
  const senderMm = await getMmUser(baseUrl, token, post.user_id);
  if (!senderMm) return;
  const senderHuman = resolvePeerHuman(senderMm);
  addMember(link.convId, senderHuman.id, 'human');
  addMember(link.convId, myHuman.id, 'human');
  const createdAt = Number(post.create_at) || Date.now();
  addSbotMessage(
    link.convId,
    { type: 'human', id: senderHuman.id, name: senderHuman.name, color: senderHuman.color, initial: senderHuman.initial },
    displayText,
    `mm_${post.id}`,
    createdAt,
    images,
  );
  if (!shouldAutoReply(String(senderMm.username ?? ''), senderHuman.name, displayText)) return;
  try {
    const reply = await generateAutoReply(link.convId, myHuman.id, senderHuman.name, myHuman.name, images.map((img) => img.dataUrl));
    // 在频道里 @ 我的消息：回到原消息线程（或直接回复那条消息的线程）
    const sent = await postAsMe(baseUrl, token, channel.id ?? link.mmChannelId, reply, post.root_id || post.id);
    if (sent?.id) markProcessed(sent.id);
    persistState();
    addSbotMessage(
      link.convId,
      { type: 'human', id: myHuman.id, name: myHuman.name, color: myHuman.color, initial: myHuman.initial },
      reply,
      `mm_${sent?.id ?? `auto_${Date.now()}`}`,
      Number(sent?.create_at) || Date.now(),
    );
  } catch (e) {
    console.warn('[sbot] Mattermost channel auto-reply failed:', String((e as Error)?.message ?? e));
  }
}

interface PollResult {
  polledAt: number;
  dms: number;
  newMessages: number;
  error?: string;
}

let bridgeStarted = false;
let polling = false;
let lastResult: PollResult = { polledAt: 0, dms: 0, newMessages: 0 };

async function pollBridge(): Promise<void> {
  if (polling) return;
  polling = true;
  const polledAt = Date.now();
  let dms = 0;
  let newMessages = 0;
  try {
    const s = getSettings();
    if (!s.mattermostBridgeEnabled) {
      lastResult = { polledAt, dms: 0, newMessages: 0 };
      return;
    }
    const baseUrl = (s.mattermostUrl ?? '').trim().replace(/\/+$/, '');
    const session = latestMattermostSession();
    if (!baseUrl || !session || !session.mmAccessToken) {
      lastResult = { polledAt, dms: 0, newMessages: 0 };
      return;
    }
    const token = session.mmAccessToken;
    const myMmUserId = session.mmUserId;
    const myHuman = session.human;

    const teams = await mmFetch<Array<{ id: string }>>(baseUrl, token, '/api/v4/users/me/teams');
    const channels: MmChannel[] = [];
    for (const team of Array.isArray(teams) ? teams : []) {
      try {
        const list = await mmFetch<MmChannel[]>(baseUrl, token, `/api/v4/users/me/teams/${encodeURIComponent(team.id)}/channels`);
        for (const c of Array.isArray(list) ? list : []) {
          if (c?.id && (c.type === 'D' || c.type === 'O' || c.type === 'P' || c.type === 'G')) channels.push(c);
        }
      } catch { /* 单个团队失败不影响其它 */ }
    }
    const uniqueChannels = [...new Map(channels.map((c) => [c.id, c])).values()];
    dms = uniqueChannels.filter((c) => c.type === 'D').length;

    for (const channel of uniqueChannels) {
      try {
        const channelId = channel.id;
        const isDm = channel.type === 'D';
        const cursor = state.lastPostAt[channelId];
        if (cursor === undefined) {
          // 第一次看到这个频道：只记下最新位置，不把历史消息全部导入
          const latest = await mmFetch<MmPostsResponse>(baseUrl, token, `/api/v4/channels/${encodeURIComponent(channelId)}/posts?page=0&per_page=1`);
          let newest = 0;
          for (const p of Object.values(latest.posts ?? {})) {
            if ((p.create_at ?? 0) > newest) newest = p.create_at;
            markProcessed(p.id);
          }
          state.lastPostAt[channelId] = newest || Date.now();
          persistState();
          continue;
        }
        const data = await mmFetch<MmPostsResponse>(
          baseUrl,
          token,
          `/api/v4/channels/${encodeURIComponent(channelId)}/posts?since=${Math.max(0, cursor - 1)}&page=0&per_page=50`,
        );
        const posts = Object.values(data.posts ?? {})
          .filter((p) => p && p.id && !state.processedPostIds.includes(p.id))
          .filter((p) => (p.create_at ?? 0) >= cursor)
          .filter((p) => !p.type || p.type === '')
          .sort((a, b) => (a.create_at ?? 0) - (b.create_at ?? 0));
        if (!posts.length) continue;

        // 群组 / 公开频道 / 私有频道 / 群私聊：只处理 @我 的消息，其余消息仅推进游标不导入
        if (!isDm) {
          for (const post of posts) {
            state.lastPostAt[channelId] = Math.max(state.lastPostAt[channelId] ?? 0, post.create_at ?? 0);
            if (post.user_id === myMmUserId || isBotPost(post) || !mentionsMe(post, myMmUserId, session.mmUsername)) {
              markProcessed(post.id);
              continue;
            }
            markProcessed(post.id);
            const link = ensureChannelLink(myHuman, channel);
            const beforeCount = listMessages(link.convId, 200).length;
            await handleChannelMentionPost(baseUrl, token, myHuman, channel, link, post, myMmUserId);
            const afterCount = listMessages(link.convId, 200).length;
            if (afterCount > beforeCount) newMessages += afterCount - beforeCount;
          }
          persistState();
          continue;
        }

        const prepared = await ensureLink(baseUrl, token, myMmUserId, myHuman, channel);
        if (!prepared) {
          // 无法识别对方用户：先标记已读，避免每轮重复拉
          for (const p of posts) markProcessed(p.id);
          persistState();
          continue;
        }
        for (const post of posts) {
          markProcessed(post.id);
          const beforeCount = listMessages(prepared.link.convId, 200).length;
          await handleIncomingPost(baseUrl, token, myHuman, channel, prepared.link, prepared.peerHuman, post, myMmUserId);
          const afterCount = listMessages(prepared.link.convId, 200).length;
          if (afterCount > beforeCount) newMessages += afterCount - beforeCount;
          state.lastPostAt[channelId] = Math.max(state.lastPostAt[channelId] ?? 0, post.create_at ?? 0);
          persistState();
        }
      } catch (e) {
        if (e instanceof MmHttpError && e.status === 401) {
          throw new Error('Mattermost 登录已过期，请在 S-BOT 重新单点登录');
        }
      }
    }
    lastResult = { polledAt, dms, newMessages };
  } catch (e) {
    lastResult = { polledAt, dms, newMessages, error: String((e as Error)?.message ?? e) };
  } finally {
    polling = false;
  }
}

/** 启动 Mattermost 私聊同步轮询（幂等） */
export function startMattermostBridge(): void {
  if (bridgeStarted) return;
  bridgeStarted = true;
  void pollBridge();
  const timer = setInterval(() => { void pollBridge(); }, POLL_INTERVAL);
  (timer as unknown as { unref?: () => void }).unref?.();
}

/** 设置变化 / 登录完成后立刻拉一次 */
export function refreshMattermostBridge(): void {
  void pollBridge();
}

/** 该 S-BOT 会话是否已绑定某个 Mattermost 频道 */
export function linkedMattermostChannelId(conversationId: string): string | null {
  return state.channelLinks[conversationId]?.mmChannelId ?? null;
}

/** Mattermost 用户已映射的本地真人员工 ID（没有映射返回 null） */
export function mattermostHumanId(mmUserId: string): string | null {
  return state.humanByMmId[mmUserId] ?? null;
}

/** 点击 Mattermost 同事：找到/创建本地真人私聊并绑定到 Mattermost DM 频道 */
export async function openMattermostDmForUser(mmUserId: string): Promise<{ conversation: Conversation; human: Human }> {
  const s = getSettings();
  const baseUrl = (s.mattermostUrl ?? '').trim().replace(/\/+$/, '');
  if (!baseUrl) throw new Error('还没有配置 Mattermost 地址');
  const session = latestMattermostSession();
  const token = (session?.mmAccessToken ?? '').trim() || (s.mattermostToken ?? '').trim();
  if (!token) throw new Error('请先完成 Mattermost 单点登录或配置 Bot Token');
  const mmUser = await mmFetch<MmUser>(baseUrl, token, `/api/v4/users/${encodeURIComponent(mmUserId)}`);
  if (!mmUser?.id) throw new Error('找不到 Mattermost 用户');
  userCache.set(mmUser.id, mmUser);
  const peerHuman = resolvePeerHuman(mmUser);
  const conv = ensureHumanDm(peerHuman.id);
  const existingLink = state.links[conv.id];
  if (existingLink?.channelId) {
    return { conversation: getConversation(conv.id) ?? conv, human: peerHuman };
  }
  const me = await mmFetch<MmUser>(baseUrl, token, '/api/v4/users/me');
  const channel = await mmFetch<MmChannel>(baseUrl, token, '/api/v4/channels/direct', {
    method: 'POST',
    body: JSON.stringify([me.id, mmUser.id]),
  });
  if (!channel?.id) throw new Error('创建 Mattermost 私聊频道失败');
  state.links[conv.id] = {
    convId: conv.id,
    channelId: channel.id,
    peerMmUserId: mmUser.id,
    peerUsername: mmUser.username ?? '',
    peerName: peerHuman.name,
  };
  // 新打开的私聊从当前时刻开始同步，不导入很久以前的历史消息
  state.lastPostAt[channel.id] = Date.now();
  persistState();
  const fresh = getConversation(conv.id) ?? conv;
  broadcast('conversations', fresh);
  return { conversation: fresh, human: peerHuman };
}

export function mattermostBridgeStatus(): {
  running: boolean;
  lastPollAt: number;
  dms: number;
  channelLinks: number;
  newMessages: number;
  error?: string;
} {
  return {
    running: bridgeStarted,
    lastPollAt: lastResult.polledAt,
    dms: lastResult.dms,
    channelLinks: Object.keys(state.channelLinks).length,
    newMessages: lastResult.newMessages,
    error: lastResult.error,
  };
}

/**
 * 在 S-BOT 里手动回复 Mattermost 私聊：以我的身份发回 Mattermost。
 * 返回错误信息；成功或不是 Mattermost 私聊返回 null。
 */
export async function forwardSbotMessageToMattermost(convId: string, text: string): Promise<string | null> {
  try {
    const dmLink = state.links[convId];
    const channelLink = state.channelLinks[convId];
    if (!dmLink && !channelLink) return null;
    const body = String(text ?? '').trim();
    if (!body) return null;
    const s = getSettings();
    const baseUrl = (s.mattermostUrl ?? '').trim().replace(/\/+$/, '');
    const session = latestMattermostSession();
    if (!baseUrl || !session?.mmAccessToken) return 'Mattermost 未登录或登录已过期，请重新单点登录';
    const channelId = dmLink ? dmLink.channelId : channelLink!.mmChannelId;
    const post = await postAsMe(baseUrl, session.mmAccessToken, channelId, body);
    if (post?.id) {
      markProcessed(post.id);
      persistState();
      // 记录我方 post id 防止轮询重复导入
    }
    return null;
  } catch (e) {
    return String((e as Error)?.message ?? e);
  }
}
