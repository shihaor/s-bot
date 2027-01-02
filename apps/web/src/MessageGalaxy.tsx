import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { Agent, Conversation, Message, Task } from '@sbot/shared';
import { Button } from 'antd';
import { ArrowUpOutlined } from '@ant-design/icons';
import { Bubble, Sender } from '@ant-design/x';
import { fetchMessages, type HumanInfo, type LanPeer, type MattermostDirectoryUser, type PendingInteraction } from './api';
import type { HomeSession } from './Home';
import { Markdown } from './markdown';
import './MessageGalaxy.css';

const GALAXY_POSITIONS_KEY = 'sbot.galaxy.positions.v1';

function loadGalaxyPositions(): Record<string, { x: number; y: number }> {
  try {
    const raw = localStorage.getItem(GALAXY_POSITIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, { x?: number; y?: number }>;
    const out: Record<string, { x: number; y: number }> = {};
    for (const [id, pos] of Object.entries(parsed ?? {})) {
      if (pos && typeof pos.x === 'number' && typeof pos.y === 'number' && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
        out[id] = { x: pos.x, y: pos.y };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveGalaxyPositions(positions: Record<string, { x: number; y: number }>): void {
  try {
    const entries = Object.entries(positions).slice(-500);
    localStorage.setItem(GALAXY_POSITIONS_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* ignore */ }
}

const CANVAS_W = 1056;
const CANVAS_H = 760;
const MAX_VISIBLE_HUMANS = 6;
const MAX_VISIBLE_COLLEAGUES = 6;
const MAX_VISIBLE_CLONES = 5;

const TOOL_LABELS: Record<string, string> = {
  read: '读取', write: '写入', edit: '修改', patch: '修改', apply_patch: '改文件',
  shell: '执行', bash: '执行', execute: '编排', glob: '查找', grep: '搜索', list: '列出',
  webfetch: '抓取', websearch: '搜索', skill: '技能', task: '子任务', subagent: '子任务',
  todowrite: '清单', question: '提问',
};

function toolLabel(name: string, detail?: string): string {
  const label = TOOL_LABELS[name] ?? name;
  const d = String(detail ?? '').replace(/\s+/g, ' ').trim();
  return d ? `${label} ${d}` : label;
}

function compact(text: string, max = 60): string {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max)}…` : t;
}

function fmtTime(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

function ChatAvatar({ name, initial, color, avatar, size = 34 }: {
  name: string;
  initial: string;
  color: string;
  avatar?: string;
  size?: number;
}) {
  return (
    <span
      className={`mg-chat-avatar${avatar ? ' has-img' : ''}`}
      title={name}
      style={{ width: size, height: size, flex: `0 0 ${size}px`, background: `${color}22`, border: `2px solid ${color}`, color }}
    >
      {avatar ? <img className="av-img" src={avatar} alt="" draggable={false} /> : initial}
    </span>
  );
}

export interface GalaxyStream {
  text: string;
  tools: Array<{ toolId: string; name: string; detail: string; status: string }>;
  name?: string;
}

export interface GalaxyProfile {
  name: string;
  role?: string;
  color?: string;
  initial?: string;
  avatar?: string;
  status?: string;
}

interface Props {
  agents: Agent[];
  conversations: Conversation[];
  tasks: Task[];
  humans: HumanInfo[];
  mattermostUsers: MattermostDirectoryUser[];
  lanPeers: LanPeer[];
  profile: GalaxyProfile;
  runningIds: string[];
  agentStreams: Record<string, GalaxyStream>;
  unread: Record<string, number>;
  humanWait: { runId: string; conversationId: string; name?: string } | null;
  pendingInteractions: PendingInteraction;
  homeSessions?: HomeSession[];
  onOpenConversation: (convId: string) => void;
  onOpenAgent: (agentId: string) => void;
  onOpenColleague: (user: MattermostDirectoryUser) => void;
  onOpenPeer: (peer: LanPeer) => void;
  onListMode: () => void;
  onHumanWaitReply: (runId: string, text: string) => Promise<void>;
  onHumanWaitResume: (runId: string, action: 'continue' | 'skip') => Promise<void>;
  onPermissionReply: (requestID: string, decision: 'once' | 'always' | 'reject') => Promise<void>;
  onFormReply: (formID: string, answer: Record<string, unknown>) => Promise<void>;
  currentUserId?: string | null;
  currentUserName?: string | null;
  onEnsureConversation: (target: {
    convId?: string | null;
    agentId?: string | null;
    peer?: LanPeer;
    colleague?: MattermostDirectoryUser;
  }) => Promise<string | null>;
  onSendMessage: (convId: string, text: string) => Promise<void>;
}

type NodeKind = 'me' | 'human' | 'colleague' | 'agent';
type NodeState = 'running' | 'waiting' | 'idle';

interface GalaxyNode {
  id: string;
  kind: NodeKind;
  agentId?: string;
  agent?: Agent;
  convId?: string | null;
  conv?: Conversation | null;
  name: string;
  subname: string;
  role: string;
  color: string;
  initial: string;
  avatar?: string;
  online?: boolean;
  state: NodeState;
  infoTitle?: string;
  infoAction?: string;
  task?: Task | null;
  stream?: GalaxyStream | null;
  waitingHumanName?: string;
  x: number;
  y: number;
  main?: boolean;
  peer?: LanPeer;
  colleague?: MattermostDirectoryUser;
  unread?: number;
  clusterId?: string;
}

interface GalaxyCluster {
  id: string;
  agent: Agent;
  x: number;
  y: number;
  w: number;
  h: number;
  total: number;
  running: number;
  waiting: number;
}

interface GalaxyRelation {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: 'clone' | 'relation';
}

interface GalaxyDelivery {
  id: string;
  from: string;
  to: string;
  label: string;
  state: 'running' | 'waiting';
}

interface GraphLayout {
  nodes: GalaxyNode[];
  clusters: GalaxyCluster[];
  relations: GalaxyRelation[];
  deliveries: GalaxyDelivery[];
  runningCount: number;
  waitingCount: number;
  realTotal: number;
  colleagueTotal: number;
  cloneTotal: number;
}

const STATE_TEXT: Record<NodeState, string> = {
  running: '执行中',
  waiting: '等待确认',
  idle: '空闲',
};

function cloneLabelOf(conv: Conversation | null): string {
  if (!conv) return '主分身';
  if (conv.cloneOfAgentId) return '分身';
  if (conv.type === 'group') return '群聊分身';
  return '私聊分身';
}

function buildGraph(input: Props): GraphLayout {
  const {
    agents, conversations, tasks, humans, mattermostUsers, lanPeers, profile,
    runningIds, agentStreams, unread, humanWait, pendingInteractions, homeSessions,
  } = input;
  const runningSet = new Set(runningIds);
  const pendingPermissionByConv = new Map<string, PendingInteraction['permissions'][number]>();
  const pendingFormByConv = new Map<string, PendingInteraction['forms'][number]>();
  for (const p of pendingInteractions.permissions) {
    if (p.conversationId && !pendingPermissionByConv.has(p.conversationId)) pendingPermissionByConv.set(p.conversationId, p);
  }
  for (const f of pendingInteractions.forms) {
    if (f.conversationId && !pendingFormByConv.has(f.conversationId)) pendingFormByConv.set(f.conversationId, f);
  }
  const dmByHuman = new Map<string, Conversation>();
  const p2pConvs: Conversation[] = [];
  for (const c of conversations) {
    if (c.type !== 'dm') continue;
    if (c.p2pHostId) p2pConvs.push(c);
    if (c.cloneOfAgentId) continue;
    const hm = c.members.find((m) => m.memberType === 'human');
    if (hm && !dmByHuman.has(hm.memberId)) dmByHuman.set(hm.memberId, c);
  }

  const nodes: GalaxyNode[] = [];
  const relations: GalaxyRelation[] = [];
  const deliveries: GalaxyDelivery[] = [];
  const clusters: GalaxyCluster[] = [];

  // ---------------- 真人星域 ----------------
  const meName = profile.name && profile.name !== '未知' ? profile.name : '我';
  const meKnown = profile.name && profile.name !== '未知';
  const meNode: GalaxyNode = {
    id: 'me',
    kind: 'me',
    name: meName === '我' ? '我' : `${meName}（我）`,
    subname: `本机 · ${profile.status === 'busy' ? '忙碌' : profile.status === 'away' ? '离开' : '在线'}`,
    role: profile.role || '项目负责人',
    color: profile.color || '#57c4e8',
    initial: meKnown ? (profile.initial || profile.name.slice(0, 1)) : '我',
    avatar: profile.avatar,
    online: profile.status !== 'away',
    state: 'idle',
    x: 170,
    y: 150,
  };
  nodes.push(meNode);

  const realSlots = [
    { x: 82, y: 252 }, { x: 232, y: 282 }, { x: 152, y: 326 },
    { x: 58, y: 176 }, { x: 256, y: 188 }, { x: 94, y: 336 },
  ];
  const peerConvByHost = new Map<string, Conversation>();
  for (const c of p2pConvs) {
    if (c.p2pHostId && !peerConvByHost.has(c.p2pHostId)) peerConvByHost.set(c.p2pHostId, c);
  }
  const peerIds = new Set(lanPeers.map((p) => p.id));
  const realOthers: Array<{
    key: string; name: string; role: string; color: string; initial: string; avatar?: string;
    online: boolean; conv?: Conversation | null; peer?: LanPeer;
  }> = [];
  for (const p of lanPeers) {
    const h = humans.find((x) => x.id === p.id);
    const conv = peerConvByHost.get(p.id) ?? null;
    const peerName = p.name && p.name !== '未知' ? p.name : (p.host ? `内网同事 ${p.host}` : '内网同事');
    realOthers.push({
      key: `peer:${p.id}`,
      name: h?.remark || peerName,
      role: p.role || '真人',
      color: p.color || h?.color || '#57c4e8',
      initial: p.initial && p.name !== '未知' ? p.initial : peerName.slice(0, 1),
      avatar: h?.avatar,
      online: true,
      conv,
      peer: p,
    });
  }
  for (const c of p2pConvs) {
    if (c.p2pHostId && peerIds.has(c.p2pHostId)) continue;
    const hm = c.members.find((m) => m.memberType === 'human');
    if (!hm) continue;
    const h = humans.find((x) => x.id === hm.memberId);
    realOthers.push({
      key: `p2p:${c.id}`,
      name: h?.remark || hm.name || c.title,
      role: hm.role || '真人',
      color: hm.color || '#57c4e8',
      initial: hm.initial || hm.name.slice(0, 1),
      avatar: h?.avatar,
      online: false,
      conv: c,
    });
  }
  const realTotal = 1 + realOthers.length;
  realOthers.slice(0, MAX_VISIBLE_HUMANS).forEach((item, idx) => {
    const pos = realSlots[idx] ?? { x: 60, y: 300 };
    nodes.push({
      id: item.key,
      kind: 'human',
      convId: item.conv?.id ?? null,
      conv: item.conv ?? null,
      name: item.name,
      subname: `${item.role} · ${item.online ? '在线' : '离线'}`,
      role: item.role,
      color: item.color,
      initial: item.initial,
      avatar: item.avatar,
      online: item.online,
      state: 'idle',
      x: pos.x,
      y: pos.y,
      peer: item.peer,
      unread: item.conv ? (unread[item.conv.id] ?? 0) : 0,
    });
    relations.push({ id: `rel:me:${item.key}`, from: 'me', to: item.key, label: item.peer ? '内网真人' : '真人', kind: 'relation' });
  });

  // ---------------- 同事星域 ----------------
  const colleagueSlots = [
    { x: 96, y: 512 }, { x: 236, y: 574 }, { x: 122, y: 664 },
    { x: 58, y: 624 }, { x: 262, y: 474 }, { x: 74, y: 470 },
  ];
  const sortedColleagues = [...mattermostUsers].sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, 'zh-CN'));
  const colleagueTotal = sortedColleagues.length;
  sortedColleagues.slice(0, MAX_VISIBLE_COLLEAGUES).forEach((u, idx) => {
    const pos = colleagueSlots[idx] ?? { x: 120, y: 600 };
    const conv = u.humanId ? dmByHuman.get(u.humanId) ?? null : null;
    const h = u.humanId ? humans.find((x) => x.id === u.humanId) : undefined;
    const id = `colleague:${u.id}`;
    nodes.push({
      id,
      kind: 'colleague',
      convId: conv?.id ?? null,
      conv,
      name: u.name,
      subname: `${u.role || 'Mattermost 同事'} · ${u.online ? '在线' : '离线'}`,
      role: u.role || '同事',
      color: h?.color || '#ff9f6a',
      initial: u.initial || u.name.slice(0, 1),
      avatar: h?.avatar,
      online: u.online,
      state: 'idle',
      x: pos.x,
      y: pos.y,
      colleague: u,
      unread: conv ? (unread[conv.id] ?? 0) : 0,
    });
    if (idx < 3) relations.push({ id: `rel:me:${id}`, from: 'me', to: id, label: '同事', kind: 'relation' });
  });

  // ---------------- 智能体星域 ----------------
  const activeStatuses = new Set(['todo', 'doing', 'awaiting']);
  const openTasks = tasks.filter((t) => !t.archivedAt && activeStatuses.has(String(t.status)));
  const nodeByConv = new Map<string, GalaxyNode>();
  const agentCount = agents.length;
  const cols = agentCount <= 0 ? 1 : agentCount <= 4 ? 2 : agentCount <= 9 ? 3 : 4;
  const rows = Math.max(1, Math.ceil(agentCount / cols));
  const area = { x: 344, y: 82, w: 690, h: 646 };
  const cellW = area.w / cols;
  const cellH = area.h / rows;

  agents.forEach((agent, agentIdx) => {
    const convs = conversations.filter((c) => (c.type === 'dm' || c.type === 'group')
      && c.members.some((m) => m.memberType === 'agent' && m.memberId === agent.id)
      && (!c.cloneOfAgentId || c.cloneOfAgentId === agent.id));

    interface Desc {
      key: string;
      conv: Conversation | null;
      stream: GalaxyStream | null;
      task: Task | null;
      state: NodeState;
      infoTitle: string;
      infoAction: string;
      waitingHumanName?: string;
      lastAt: number;
    }

    const descs: Desc[] = convs.map((c) => {
      const stream = agentStreams[c.id] ?? null;
      const runningConv = runningSet.has(c.id) || !!stream;
      const waitHuman = humanWait && humanWait.conversationId === c.id ? humanWait : null;
      const pendingPerm = pendingPermissionByConv.get(c.id) ?? null;
      const pendingForm = pendingFormByConv.get(c.id) ?? null;
      const convTask = openTasks
        .filter((t) => t.conversationId === c.id && (!t.assigneeId || t.assigneeId === agent.id))
        .sort((a, b) => Number(b.status === 'doing' || b.status === 'awaiting') - Number(a.status === 'doing' || a.status === 'awaiting') || b.createdAt - a.createdAt)[0] ?? null;
      // 只有真实存在待人工处理的事项（human.wait / 权限审批 / 确认表单）才算「等待确认」；
      // 仅任务状态为 awaiting（待确认完成）不算，避免星域误报等待确认。
      const waiting = !!waitHuman || !!pendingPerm || !!pendingForm;
      const running = !waiting && (runningConv || convTask?.status === 'doing');
      const state: NodeState = waiting ? 'waiting' : running ? 'running' : 'idle';
      const activeTool = stream ? [...stream.tools].reverse().find((t) => t.status === 'running') : null;
      const infoTitle = convTask?.title || c.title || '对话进行中';
      const infoAction = waiting
        ? (waitHuman
          ? `等待 ${waitHuman.name || '真人'} 回复…`
          : pendingPerm
            ? `等待授权：${pendingPerm.action || '操作确认'}`
            : `等待填写：${pendingForm?.title || '确认表单'}`)
        : running
          ? (activeTool ? `正在${toolLabel(activeTool.name, activeTool.detail)}` : stream?.text?.trim() ? '正在组织回复…' : '正在思考…')
          : '暂无执行中的任务';
      return {
        key: c.id,
        conv: c,
        stream,
        task: convTask,
        state,
        infoTitle,
        infoAction,
        waitingHumanName: waitHuman?.name,
        lastAt: c.lastMessage?.at ?? c.updatedAt ?? 0,
      };
    });

    // 任务没有绑定具体会话：挂到主分身
    const orphanTask = openTasks
      .filter((t) => t.assigneeId === agent.id && !t.conversationId)
      .sort((a, b) => Number(b.status === 'doing' || b.status === 'awaiting') - Number(a.status === 'doing' || a.status === 'awaiting') || b.createdAt - a.createdAt)[0] ?? null;
    if (orphanTask) {
      const target = descs.find((d) => d.state === 'idle') ?? descs[0];
      if (target && !target.task) {
        target.task = orphanTask;
        if (orphanTask.status === 'doing') {
          target.state = 'running';
          target.infoAction = target.stream?.text?.trim() ? '正在组织回复…' : '正在处理任务…';
        }
        target.infoTitle = orphanTask.title || target.infoTitle;
      }
    }

    // 没有会话的智能体也保留一个主分身节点
    if (!descs.length) {
      const task = orphanTask;
      const state: NodeState = task?.status === 'doing' ? 'running' : 'idle';
      descs.push({
        key: `synthetic:${agent.id}`,
        conv: null,
        stream: null,
        task,
        state,
        infoTitle: task?.title || agent.name,
        infoAction: state === 'running' ? '正在处理任务…' : '暂无执行中的任务',
        lastAt: 0,
      });
    }

    descs.sort((a, b) => {
      const pa = a.state === 'idle' ? 2 : a.state === 'waiting' ? 0 : 1;
      const pb = b.state === 'idle' ? 2 : b.state === 'waiting' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      const ca = a.conv?.cloneOfAgentId ? 0 : 1;
      const cb = b.conv?.cloneOfAgentId ? 0 : 1;
      if (ca !== cb) return ca - cb;
      return b.lastAt - a.lastAt;
    });

    const totalClones = descs.length;
    const visible = descs.slice(0, MAX_VISIBLE_CLONES);
    const col = agentIdx % cols;
    const row = Math.floor(agentIdx / cols);
    const cx = area.x + col * cellW + cellW / 2;
    const cy = area.y + row * cellH + cellH / 2 + 6;
    const scale = Math.min(1, Math.max(0.64, Math.min(cellW / 330, cellH / 250)));
    const cw = Math.max(170, Math.min(cellW - 14, 306));
    const ch = Math.max(140, Math.min(cellH - 8, 248));
    const clusterId = `cluster:${agent.id}`;
    const runningCount = descs.filter((d) => d.state === 'running').length;
    const waitingCount = descs.filter((d) => d.state === 'waiting').length;
    clusters.push({
      id: clusterId,
      agent,
      x: cx - cw / 2,
      y: cy - ch / 2,
      w: cw,
      h: ch,
      total: totalClones,
      running: runningCount,
      waiting: waitingCount,
    });

    const n = visible.length;
    const rawOffsets: Array<[number, number]> = n <= 1 ? [[0, 4]]
      : n === 2 ? [[10, 14], [-54, -30]]
        : n === 3 ? [[0, 16], [-68, -34], [68, -36]]
          : n === 4 ? [[0, 20], [-72, -28], [0, -54], [72, -28]]
            : [[0, 22], [-74, -20], [74, -20], [-48, -66], [48, -66]];
    visible.forEach((d, idx) => {
      const [ox, oy] = rawOffsets[idx] ?? [0, 0];
      const nodeId = `agent:${agent.id}:${d.key}`;
      const main = idx === 0;
      const convLabel = cloneLabelOf(d.conv);
      const stateText = d.state === 'waiting' ? '等待确认' : d.state === 'running'
        ? (d.stream?.text?.trim() ? '执行中' : '思考中') : '空闲';
      const node: GalaxyNode = {
        id: nodeId,
        kind: 'agent',
        agentId: agent.id,
        agent,
        convId: d.conv?.id ?? null,
        conv: d.conv,
        name: main ? agent.name : `${agent.name} · ${convLabel}`,
        subname: `${convLabel} · ${stateText}`,
        role: agent.role,
        color: agent.color || '#5B8CFF',
        initial: agent.initial || agent.name.slice(0, 1),
        avatar: agent.avatar,
        state: d.state,
        infoTitle: d.infoTitle,
        infoAction: d.infoAction,
        task: d.task,
        stream: d.stream,
        waitingHumanName: d.waitingHumanName,
        x: cx + ox * scale,
        y: cy + 8 + oy * scale,
        main,
        unread: d.conv ? (unread[d.conv.id] ?? 0) : 0,
        clusterId,
      };
      nodes.push(node);
      if (d.conv) nodeByConv.set(d.conv.id, node);
    });
  });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));

  // 同一智能体的分身关系
  for (const cluster of clusters) {
    const members = nodes.filter((n) => n.agentId === cluster.agent.id && n.clusterId === cluster.id);
    const primary = members.find((n) => n.main) ?? members[0];
    if (!primary) continue;
    for (const child of members) {
      if (child.id === primary.id) continue;
      relations.push({ id: `rel:clone:${primary.id}:${child.id}`, from: primary.id, to: child.id, label: '分身', kind: 'clone' });
    }
  }

  // ---------------- 任务投递光轨 ----------------
  const deliveryPairs = new Set<string>();
  for (const session of homeSessions ?? []) {
    const chain = session.kind === 'chain' ? session.chain : null;
    if (!chain?.sequential || chain.steps.length < 2) continue;
    for (let i = 1; i < chain.steps.length; i++) {
      const prev = chain.steps[i - 1]!;
      const cur = chain.steps[i]!;
      if (prev.dispatchState !== 'done') continue;
      const fromNode = prev.convId ? nodeByConv.get(prev.convId) : null;
      const toNode = cur.convId ? nodeByConv.get(cur.convId) : null;
      if (!fromNode || !toNode || fromNode.id === toNode.id) continue;
      if (toNode.state === 'idle') continue;
      const pair = `${fromNode.id}->${toNode.id}`;
      if (deliveryPairs.has(pair)) continue;
      deliveryPairs.add(pair);
      deliveries.push({
        id: `delivery:${deliveryPairs.size}:${pair}`,
        from: fromNode.id,
        to: toNode.id,
        label: toNode.state === 'waiting' ? '等待人工确认' : '前序结果 · 投递中',
        state: toNode.state === 'waiting' ? 'waiting' : 'running',
      });
    }
  }
  // 没有任务链记录时：当前正在执行任务的节点从「我」派发
  const deliveryTargets = new Set(deliveries.map((d) => d.to));
  for (const n of nodes) {
    if (n.kind !== 'agent' || n.state === 'idle' || deliveryTargets.has(n.id)) continue;
    const id = `delivery:me:${n.id}`;
    deliveryPairs.add(`me->${n.id}`);
    deliveries.push({
      id,
      from: 'me',
      to: n.id,
      label: n.state === 'waiting' ? '等待人工确认' : `任务指派 · ${n.infoTitle || '任务'}`,
      state: n.state === 'waiting' ? 'waiting' : 'running',
    });
  }

  // 我 → 智能体主分身的 Anytype 关系（已有投递的改用投递线）
  for (const cluster of clusters) {
    const primary = nodes.find((n) => n.agentId === cluster.agent.id && n.clusterId === cluster.id && n.main);
    if (!primary) continue;
    if (deliveryPairs.has(`me->${primary.id}`)) continue;
    relations.push({ id: `rel:me:${primary.id}`, from: 'me', to: primary.id, label: '协作', kind: 'relation' });
  }

  // 限制投递线数量，优先等待确认与运行中
  deliveries.sort((a, b) => Number(b.state === 'waiting') - Number(a.state === 'waiting'));
  const shownDeliveries = deliveries.slice(0, 5);

  const runningCount = nodes.filter((n) => n.state === 'running').length;
  const waitingCount = nodes.filter((n) => n.state === 'waiting').length;
  const cloneTotal = nodes.filter((n) => n.kind === 'agent').length;

  return {
    nodes,
    clusters,
    relations,
    deliveries: shownDeliveries,
    runningCount,
    waitingCount,
    realTotal,
    colleagueTotal,
    cloneTotal,
  };
}

function edgePath(from: { x: number; y: number }, to: { x: number; y: number }, bend = 0): string {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const c1x = from.x + dx * 0.34 + nx * bend;
  const c1y = from.y + dy * 0.34 + ny * bend;
  const c2x = from.x + dx * 0.68 + nx * bend;
  const c2y = from.y + dy * 0.68 + ny * bend;
  return `M ${from.x.toFixed(1)} ${from.y.toFixed(1)} C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${to.x.toFixed(1)} ${to.y.toFixed(1)}`;
}

function formInitialAnswers(fields: PendingInteraction['forms'][number]['fields']): Record<string, unknown> {
  const init: Record<string, unknown> = {};
  for (const f of fields) {
    if (f.type === 'multiselect') init[f.key] = Array.isArray(f.default) ? f.default : (f.options?.length ? [f.options[0]!.value] : []);
    else if (f.type === 'boolean') init[f.key] = f.default ?? false;
    else if (f.type === 'number' || f.type === 'integer') init[f.key] = f.default ?? 0;
    else init[f.key] = f.options?.length ? f.options[0]!.value : (f.default ?? '');
  }
  return init;
}

export default function MessageGalaxy({
  agents,
  conversations,
  tasks,
  humans,
  mattermostUsers,
  lanPeers,
  profile,
  runningIds,
  agentStreams,
  unread,
  humanWait,
  pendingInteractions,
  homeSessions,
  onOpenConversation,
  onOpenAgent,
  onOpenColleague,
  onOpenPeer,
  onListMode,
  onHumanWaitReply,
  onHumanWaitResume,
  onPermissionReply,
  onFormReply,
  currentUserId,
  currentUserName,
  onEnsureConversation,
  onSendMessage,
}: Props) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'real' | 'colleague' | 'agent' | 'tasks'>('all');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [interacting, setInteracting] = useState<'pan' | 'node' | null>(null);
  const [customPositions, setCustomPositions] = useState<Record<string, { x: number; y: number }>>(() => loadGalaxyPositions());
  const customPositionsRef = useRef(customPositions);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const fitScaleRef = useRef(1);
  const autoFitRef = useRef(true);
  const panDragRef = useRef<{ startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const nodeDragRef = useRef<{ id: string; startX: number; startY: number; baseX: number; baseY: number; moved: boolean; lastPos?: { x: number; y: number } } | null>(null);
  const suppressClickRef = useRef(false);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const [waitReplyText, setWaitReplyText] = useState('');
  const [interactionBusy, setInteractionBusy] = useState(false);
  const [interactionError, setInteractionError] = useState('');
  const [formAnswers, setFormAnswers] = useState<Record<string, Record<string, unknown>>>({});
  const [chatState, setChatState] = useState<{
    convId: string;
    nodeId: string;
    title: string;
    name: string;
    role: string;
    color: string;
    initial: string;
    avatar?: string;
    agentChat: boolean;
  } | null>(null);
  const [chatMessages, setChatMessages] = useState<Message[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatInput, setChatInput] = useState('');
  const [chatSending, setChatSending] = useState(false);
  const [chatOpening, setChatOpening] = useState(false);
  const [chatError, setChatError] = useState('');
  const chatConvId = chatState?.convId ?? null;
  const chatLive = chatConvId ? agentStreams[chatConvId] ?? null : null;
  const chatRunning = !!chatConvId && (chatSending || runningIds.includes(chatConvId) || !!chatLive);

  const layout = useMemo(() => buildGraph({
    agents, conversations, tasks, humans, mattermostUsers, lanPeers, profile,
    runningIds, agentStreams, unread, humanWait, pendingInteractions, homeSessions,
    onOpenConversation, onOpenAgent, onOpenColleague, onOpenPeer, onListMode,
    onHumanWaitReply, onHumanWaitResume, onPermissionReply, onFormReply,
    onEnsureConversation, onSendMessage,
  }), [
    agents, conversations, tasks, humans, mattermostUsers, lanPeers, profile,
    runningIds, agentStreams, unread, humanWait, pendingInteractions, homeSessions,
    onOpenConversation, onOpenAgent, onOpenColleague, onOpenPeer, onListMode,
    onHumanWaitReply, onHumanWaitResume, onPermissionReply, onFormReply,
    onEnsureConversation, onSendMessage,
  ]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const s = Math.max(0.35, Math.min(2.4, Math.min(rect.width / CANVAS_W, rect.height / CANVAS_H)));
      fitScaleRef.current = s;
      if (autoFitRef.current) {
        setScale(s);
        setPan({ x: 0, y: 0 });
      }
    };
    update();
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(el);
    }
    window.addEventListener('resize', update);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', update);
    };
  }, []);

  const zoomAt = useCallback((nextScaleRaw: number, clientX?: number, clientY?: number) => {
    const el = canvasRef.current;
    if (!el) return;
    const next = Math.max(0.35, Math.min(2.4, Math.round(nextScaleRaw * 100) / 100));
    const cur = scaleRef.current;
    if (Math.abs(next - cur) < 0.001) return;
    const rect = el.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const px = (clientX ?? cx) - cx;
    const py = (clientY ?? cy) - cy;
    setPan((prev) => {
      const worldX = (px - prev.x) / cur;
      const worldY = (py - prev.y) / cur;
      return { x: px - worldX * next, y: py - worldY * next };
    });
    setScale(next);
    autoFitRef.current = false;
  }, []);

  const resetLayout = useCallback(() => {
    const el = canvasRef.current;
    let s = fitScaleRef.current;
    if (el) {
      const rect = el.getBoundingClientRect();
      if (rect.width && rect.height) {
        s = Math.max(0.35, Math.min(2.4, Math.min(rect.width / CANVAS_W, rect.height / CANVAS_H)));
        fitScaleRef.current = s;
      }
    }
    setScale(s);
    setPan({ x: 0, y: 0 });
    autoFitRef.current = true;
    setCustomPositions({});
    customPositionsRef.current = {};
    try { localStorage.removeItem(GALAXY_POSITIONS_KEY); } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0015);
      zoomAt(scaleRef.current * factor, e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const displayNodes = useMemo(() => layout.nodes.map((n) => {
    const pos = customPositions[n.id];
    return pos ? { ...n, x: pos.x, y: pos.y } : n;
  }), [layout.nodes, customPositions]);

  useEffect(() => {
    if (selectedId && displayNodes.some((n) => n.id === selectedId)) return;
    const preferred = displayNodes.find((n) => n.state !== 'idle' && n.kind === 'agent') ?? displayNodes.find((n) => n.kind === 'agent') ?? displayNodes[0];
    if (preferred) setSelectedId(preferred.id);
  }, [displayNodes, selectedId]);

  const nodeMap = useMemo(() => new Map(displayNodes.map((n) => [n.id, n])), [displayNodes]);
  const selectedNode = (selectedId ? nodeMap.get(selectedId) : null) ?? displayNodes.find((n) => n.kind === 'agent' && n.state !== 'idle') ?? displayNodes.find((n) => n.kind === 'agent') ?? displayNodes[0] ?? null;

  function startPan(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('.mg-node, button, input, select, textarea, a, .mg-legend, .mg-canvas-hint, .mg-task-counter, .mg-zoom-tools, .mg-cluster, .mg-region-label')) return;
    e.preventDefault();
    panDragRef.current = { startX: e.clientX, startY: e.clientY, baseX: pan.x, baseY: pan.y };
    setInteracting('pan');
    autoFitRef.current = false;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  function movePan(e: ReactPointerEvent<HTMLDivElement>) {
    const d = panDragRef.current;
    if (!d) return;
    setPan({ x: d.baseX + (e.clientX - d.startX), y: d.baseY + (e.clientY - d.startY) });
  }

  function endPan(e: ReactPointerEvent<HTMLDivElement>) {
    if (!panDragRef.current) return;
    panDragRef.current = null;
    setInteracting(null);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  function startNodeDrag(e: ReactPointerEvent<HTMLDivElement>, n: GalaxyNode) {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    nodeDragRef.current = { id: n.id, startX: e.clientX, startY: e.clientY, baseX: n.x, baseY: n.y, moved: false };
    setSelectedId(n.id);
    setInteracting('node');
    autoFitRef.current = false;
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  function moveNodeDrag(e: ReactPointerEvent<HTMLDivElement>) {
    const d = nodeDragRef.current;
    if (!d) return;
    const dxScreen = e.clientX - d.startX;
    const dyScreen = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dxScreen, dyScreen) > 4) d.moved = true;
    if (!d.moved) return;
    const dx = dxScreen / scaleRef.current;
    const dy = dyScreen / scaleRef.current;
    const nextPos = { x: Math.round((d.baseX + dx) * 10) / 10, y: Math.round((d.baseY + dy) * 10) / 10 };
    d.lastPos = nextPos;
    customPositionsRef.current = { ...customPositionsRef.current, [d.id]: nextPos };
    setCustomPositions((prev) => ({ ...prev, [d.id]: nextPos }));
  }

  function endNodeDrag(e: ReactPointerEvent<HTMLDivElement>) {
    const d = nodeDragRef.current;
    if (!d) return;
    nodeDragRef.current = null;
    setInteracting(null);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    if (d.moved) {
      suppressClickRef.current = true;
      saveGalaxyPositions(customPositionsRef.current);
      window.setTimeout(() => { suppressClickRef.current = false; }, 0);
    }
  }

  const query = search.trim().toLowerCase();
  function nodeMatchesFilter(n: GalaxyNode): boolean {
    if (filter === 'real' && n.kind !== 'me' && n.kind !== 'human') return false;
    if (filter === 'colleague' && n.kind !== 'colleague') return false;
    if (filter === 'agent' && n.kind !== 'agent') return false;
    if (filter === 'tasks' && n.state === 'idle') return false;
    if (!query) return true;
    const hay = `${n.name} ${n.subname} ${n.role} ${n.infoTitle ?? ''} ${n.infoAction ?? ''} ${n.conv?.title ?? ''} ${n.task?.title ?? ''}`.toLowerCase();
    return hay.includes(query);
  }
  const matchedIds = useMemo(() => new Set(displayNodes.filter(nodeMatchesFilter).map((n) => n.id)), [displayNodes, filter, query]);

  const hoverConnected = useMemo(() => {
    if (!hoverId) return null;
    const set = new Set<string>([hoverId]);
    for (const r of layout.relations) {
      if (r.from === hoverId || r.to === hoverId) {
        set.add(r.from);
        set.add(r.to);
      }
    }
    for (const d of layout.deliveries) {
      if (d.from === hoverId || d.to === hoverId) {
        set.add(d.from);
        set.add(d.to);
      }
    }
    return set;
  }, [hoverId, layout.relations, layout.deliveries]);

  const focusRelIds = useMemo(() => {
    if (!hoverId) return new Set<string>();
    return new Set(layout.relations.filter((r) => r.from === hoverId || r.to === hoverId).map((r) => r.id));
  }, [hoverId, layout.relations]);
  const focusDeliveryIds = useMemo(() => {
    if (!hoverId) return new Set<string>();
    return new Set(layout.deliveries.filter((d) => d.from === hoverId || d.to === hoverId).map((d) => d.id));
  }, [hoverId, layout.deliveries]);

  const taskTotal = layout.runningCount + layout.waitingCount;
  const selectedCluster = selectedNode?.agentId
    ? layout.clusters.find((c) => c.agent.id === selectedNode.agentId)
    : null;
  const selectedConv = selectedNode?.conv ?? (selectedNode?.convId ? conversations.find((c) => c.id === selectedNode.convId) ?? null : null);
  const selectedStream = selectedNode?.convId ? agentStreams[selectedNode.convId] ?? null : null;
  const selectedRelations = selectedNode
    ? [
        ...layout.relations.filter((r) => r.from === selectedNode.id || r.to === selectedNode.id).map((r) => {
          const otherId = r.from === selectedNode.id ? r.to : r.from;
          return { key: r.id, label: r.label, other: nodeMap.get(otherId), dir: r.from === selectedNode.id ? '→' : '←', kind: 'rel' as const };
        }),
        ...layout.deliveries.filter((d) => d.from === selectedNode.id || d.to === selectedNode.id).map((d) => {
          const otherId = d.from === selectedNode.id ? d.to : d.from;
          return { key: d.id, label: d.label, other: nodeMap.get(otherId), dir: d.from === selectedNode.id ? '→' : '←', kind: 'delivery' as const };
        }),
      ].slice(0, 6)
    : [];

  function enterSelected() {
    if (!selectedNode) return;
    if (selectedNode.convId) {
      onOpenConversation(selectedNode.convId);
      return;
    }
    if (selectedNode.kind === 'agent' && selectedNode.agentId) {
      onOpenAgent(selectedNode.agentId);
      return;
    }
    if (selectedNode.peer) {
      onOpenPeer(selectedNode.peer);
      return;
    }
    if (selectedNode.colleague) {
      onOpenColleague(selectedNode.colleague);
      return;
    }
    onListMode();
  }

  async function openConvenientChat(targetNode?: GalaxyNode) {
    const node = targetNode ?? selectedNode;
    if (!node || chatOpening) return;
    if (node.kind === 'me') {
      onListMode();
      return;
    }
    let convId = node.convId ?? null;
    setChatError('');
    if (!convId) {
      setChatOpening(true);
      try {
        convId = await onEnsureConversation({
          convId: null,
          agentId: node.kind === 'agent' ? node.agentId ?? null : null,
          peer: node.peer,
          colleague: node.colleague,
        });
      } catch (e) {
        setChatError(String((e as Error)?.message ?? e));
      } finally {
        setChatOpening(false);
      }
    }
    if (!convId) {
      setChatError((prev) => prev || '无法打开便捷对话：该对象暂无可用会话');
      return;
    }
    setChatState({
      convId,
      nodeId: node.id,
      title: node.conv?.title || node.name,
      name: node.kind === 'agent' ? (node.agent?.name || node.name) : node.name,
      role: node.kind === 'agent' ? (node.agent?.role || node.role) : node.role,
      color: node.color,
      initial: node.initial,
      avatar: node.avatar,
      agentChat: node.kind === 'agent',
    });
    setChatMessages([]);
    setChatInput('');
  }

  async function sendGalaxyChat() {
    if (!chatState || chatSending) return;
    const text = chatInput.trim();
    if (!text) return;
    setChatInput('');
    setChatSending(true);
    setChatError('');
    try {
      await onSendMessage(chatState.convId, text);
      const list = await fetchMessages(chatState.convId, 80).catch(() => null);
      if (list) setChatMessages(list);
    } catch (e) {
      setChatError(String((e as Error)?.message ?? e));
    } finally {
      setChatSending(false);
    }
  }

  const primaryLabel = selectedNode?.kind === 'me' ? '切换到列表视图' : '便捷对话';
  const thinkingTaskTitle = selectedNode?.task?.title || selectedNode?.infoTitle || '当前任务';
  const selectedLastMsg = selectedConv?.lastMessage ?? null;
  const selectedWaiting = selectedNode?.state === 'waiting';

  const selectedConvId = selectedNode?.convId ?? null;
  const selectedPendingPermissions = selectedConvId
    ? pendingInteractions.permissions.filter((p) => p.conversationId === selectedConvId)
    : [];
  const selectedPendingForms = selectedConvId
    ? pendingInteractions.forms.filter((f) => f.conversationId === selectedConvId)
    : [];
  const selectedHumanWait = humanWait && selectedConvId && humanWait.conversationId === selectedConvId ? humanWait : null;
  const activePendingForm = selectedPendingForms[0] ?? null;

  useEffect(() => {
    setWaitReplyText('');
    setInteractionError('');
    setInteractionBusy(false);
  }, [selectedNode?.id, selectedHumanWait?.conversationId, selectedPendingPermissions[0]?.requestID, activePendingForm?.formID]);

  useEffect(() => {
    if (!activePendingForm) return;
    setFormAnswers((prev) => (prev[activePendingForm.formID] ? prev : {
      ...prev,
      [activePendingForm.formID]: formInitialAnswers(activePendingForm.fields),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePendingForm?.formID]);

  useEffect(() => {
    if (!chatConvId) return;
    let cancelled = false;
    setChatLoading(true);
    const load = async () => {
      try {
        const list = await fetchMessages(chatConvId, 80);
        if (!cancelled) setChatMessages(list);
      } catch { /* ignore */ }
    };
    void load().finally(() => { if (!cancelled) setChatLoading(false); });
    const timer = window.setInterval(() => { void load(); }, 2200);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [chatConvId]);

  useEffect(() => {
    const el = chatListRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [chatMessages, chatLive?.text, chatLive?.tools?.length, chatConvId, chatRunning]);

  async function runInteraction(action: () => Promise<void>) {
    if (interactionBusy) return;
    setInteractionBusy(true);
    setInteractionError('');
    try {
      await action();
    } catch (e) {
      setInteractionError(String((e as Error)?.message ?? e));
    } finally {
      setInteractionBusy(false);
    }
  }

  return (
    <div className="mg-page">
      <div className="mg-head">
        <div className="mg-title">
          <span className="mg-title-main">消息</span>
          <span className="mg-title-sub">星域视图 · 散落节点与任务流</span>
        </div>
        <div className="mg-search">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></svg>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索分身 / 智能体 / 同事 / 会话…"
            aria-label="搜索星域节点"
          />
          {search && <button type="button" className="mg-search-clear" onClick={() => setSearch('')}>×</button>}
        </div>
        <div className="mg-head-spacer" />
        <div className="mg-live-pill">
          <i />
          {taskTotal > 0 ? `当前 ${taskTotal} 个任务在执行` : '当前没有任务在执行'}
        </div>
      </div>

      <div className="mg-filters">
        <button type="button" className={`mg-chip${filter === 'all' ? ' on' : ''}`} onClick={() => setFilter('all')}><i />全部星域</button>
        <button type="button" className={`mg-chip${filter === 'real' ? ' on' : ''}`} onClick={() => setFilter('real')}><i style={{ background: '#46c8e8' }} />真人</button>
        <button type="button" className={`mg-chip${filter === 'colleague' ? ' on' : ''}`} onClick={() => setFilter('colleague')}><i style={{ background: '#ff9f6a' }} />同事</button>
        <button type="button" className={`mg-chip${filter === 'agent' ? ' on' : ''}`} onClick={() => setFilter('agent')}><i style={{ background: '#a78bfa' }} />智能体</button>
        <button type="button" className={`mg-chip${filter === 'tasks' ? ' on' : ''}`} onClick={() => setFilter('tasks')}><i style={{ background: '#5b8cff' }} />仅看有任务</button>
        <div className="mg-filter-hint">
          <b>{layout.runningCount}</b> 正在执行 · <b>{layout.waitingCount}</b> 等待确认 · <b>{layout.nodes.length}</b> 节点
        </div>
      </div>

      <div className="mg-workspace">
        <div
          className={`mg-canvas${interacting === 'pan' ? ' is-panning' : ''}${interacting === 'node' ? ' is-node-dragging' : ''}`}
          ref={canvasRef}
          onPointerDown={startPan}
          onPointerMove={movePan}
          onPointerUp={endPan}
          onPointerCancel={endPan}
        >
          {/* 背景固定在视口层，平移/缩放画布时不会跟着移动或露出黑边 */}
          <div className="mg-stars" aria-hidden="true" />
          <div className="mg-nebula real" />
          <div className="mg-nebula colleague" />
          <div className="mg-nebula agent" />
          <div
            className={`mg-canvas-inner${hoverId ? ' has-focus' : ''}`}
            style={{ transform: `translate(-50%, -50%) translate(${pan.x}px, ${pan.y}px) scale(${scale})` }}
            onMouseLeave={() => setHoverId(null)}
          >
            <div className="mg-region-label real" style={{ left: 26, top: 22 }}>
              <span className="mg-rd" /><b>真人星域</b><em>{layout.realTotal} 位</em>
            </div>
            <div className="mg-region-label colleague" style={{ left: 26, top: 398 }}>
              <span className="mg-rd" /><b>同事星域</b><em>{layout.colleagueTotal} 位</em>
            </div>
            <div className="mg-region-label agent" style={{ left: 330, top: 22 }}>
              <span className="mg-rd" /><b>智能体星域</b><em>{agents.length} 个智能体 · {layout.cloneTotal} 个分身</em>
            </div>

            {layout.clusters.map((c) => {
              const active = c.running + c.waiting > 0;
              return (
                <div
                  key={c.id}
                  className={`mg-cluster${active ? ' taskful' : ' idle-cluster'}${c.waiting > 0 ? ' waiting' : ''}`}
                  style={{ left: c.x, top: c.y, width: c.w, height: c.h }}
                >
                  <div className="mg-clabel" style={{ color: `${c.agent.color || '#9fb4ff'}aa` }}>
                    <i />
                    {c.agent.name} · {c.total} 个分身
                    {c.running > 0 && <em>{c.running} 个执行中</em>}
                    {c.waiting > 0 && <em>{c.waiting} 个等待确认</em>}
                    {!active && <em className="none">无任务</em>}
                  </div>
                </div>
              );
            })}

            <svg className="mg-edges" viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`} aria-hidden="true">
              <defs>
                <linearGradient id="mgGradBlue" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0" stopColor="#4c78e8" />
                  <stop offset=".55" stopColor="#89adff" />
                  <stop offset="1" stopColor="#3ddc97" />
                </linearGradient>
                <radialGradient id="mgHaloBlue">
                  <stop offset="0" stopColor="#b8d2ff" stopOpacity=".55" />
                  <stop offset="1" stopColor="#5b8cff" stopOpacity="0" />
                </radialGradient>
                <radialGradient id="mgHaloWarn">
                  <stop offset="0" stopColor="#ffe1a6" stopOpacity=".5" />
                  <stop offset="1" stopColor="#f5a524" stopOpacity="0" />
                </radialGradient>
              </defs>
              {layout.relations.map((r, idx) => {
                const a = nodeMap.get(r.from);
                const b = nodeMap.get(r.to);
                if (!a || !b) return null;
                const active = focusRelIds.has(r.id);
                const dim = !!hoverId && !active;
                const bend = r.kind === 'clone' ? (idx % 2 ? 12 : -12) : (idx % 2 ? 26 : -26);
                return (
                  <g key={r.id}>
                    <path
                      className={`mg-rel${active ? ' focus-on' : ''}${dim ? ' dim' : ''}`}
                      d={edgePath(a, b, bend)}
                    />
                    {active && (
                      <text className="mg-rel-label on" x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 5} textAnchor="middle">{r.label}</text>
                    )}
                  </g>
                );
              })}
              {layout.deliveries.map((d) => {
                const a = nodeMap.get(d.from);
                const b = nodeMap.get(d.to);
                if (!a || !b) return null;
                const focus = focusDeliveryIds.has(d.id);
                const dim = !!hoverId && !focus;
                const path = edgePath(a, b, d.id.includes(':me:') ? -18 : 26);
                const pathId = `mg-del-${d.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
                return (
                  <g key={d.id} className={`mg-delivery${dim ? ' dim' : ''}`}>
                    {d.state === 'waiting' ? (
                      <>
                        <path id={pathId} className="mg-edge-warn" d={path} />
                        <rect className="mg-edge-label-bg warn" x={(a.x + b.x) / 2 - 48} y={(a.y + b.y) / 2 - 12} width="96" height="21" rx="10.5" />
                        <text className="mg-edge-label warn" x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 + 2} textAnchor="middle">{d.label}</text>
                        <circle cx={a.x + (b.x - a.x) * 0.66} cy={a.y + (b.y - a.y) * 0.66} r="4" className="mg-paused-dot" />
                      </>
                    ) : (
                      <>
                        <path className="mg-edge-flow-bg" d={path} />
                        <path className="mg-edge-flow-dash" d={path} />
                        <path className="mg-edge-flow" d={path} />
                        <rect className="mg-edge-label-bg" x={(a.x + b.x) / 2 - 60} y={(a.y + b.y) / 2 + 10} width="120" height="21" rx="10.5" />
                        <text className="mg-edge-label" x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 + 24} textAnchor="middle">{compact(d.label, 16)}</text>
                        <g>
                          <circle r="12" fill="url(#mgHaloBlue)" />
                          <circle r="4" className="mg-parcel-core" />
                          <animateMotion dur="3.6s" repeatCount="indefinite" rotate="auto">
                            <mpath href={`#${pathId}`} />
                          </animateMotion>
                        </g>
                      </>
                    )}
                  </g>
                );
              })}
            </svg>

            {displayNodes.map((n) => {
              const selected = selectedNode?.id === n.id;              const matched = matchedIds.has(n.id);
              const connected = hoverConnected?.has(n.id);
              const focusDim = !!hoverId && !connected;
              const isWaiting = n.state === 'waiting';
              const isRunning = n.state === 'running';
              const idle = n.state === 'idle';
              const dragging = interacting === 'node' && selectedNode?.id === n.id;
              const nodeClass = [
                'mg-node',
                n.kind === 'me' ? 'is-me' : n.kind === 'agent' ? 'is-agent' : 'is-human',
                n.kind === 'me' || n.kind === 'human' || n.kind === 'colleague' ? 'human' : '',
                idle ? 'idle' : 'active',
                isRunning ? 'running' : '',
                isWaiting ? 'waiting' : '',
                selected ? 'selected' : '',
                dragging ? 'dragging' : '',
                !matched ? 'filtered' : '',
                connected && hoverId !== n.id ? 'rel-connected' : '',
                focusDim ? 'focus-dim' : '',
                n.main ? 'main-clone' : '',
              ].filter(Boolean).join(' ');
              return (
                <div
                  key={n.id}
                  className={nodeClass}
                  style={{ left: n.x, top: n.y }}
                  onMouseEnter={() => setHoverId(n.id)}
                  onMouseLeave={() => setHoverId((cur) => (cur === n.id ? null : cur))}
                  onPointerDown={(e) => startNodeDrag(e, n)}
                  onPointerMove={moveNodeDrag}
                  onPointerUp={endNodeDrag}
                  onPointerCancel={endNodeDrag}
                  onClick={() => { if (!suppressClickRef.current) setSelectedId(n.id); }}
                  onDoubleClick={() => { if (suppressClickRef.current) return; setSelectedId(n.id); void openConvenientChat(n); }}
                >
                  <div className={`mg-av-wrap${isRunning || isWaiting ? (isRunning ? ' running' : ' waiting') : ''}`}>
                    {!idle && (n.infoTitle || n.infoAction) && (
                      <div className={`mg-node-info${isWaiting ? ' warn' : ''}`}>
                        <b title={n.infoTitle}>{n.infoTitle}</b>
                        <span title={n.infoAction}>
                          {isWaiting ? <i className="mg-mini-pause" /> : <i className="mg-mini-spin" />}
                          {n.infoAction}
                        </span>
                      </div>
                    )}
                    <div
                      className={`mg-avatar${n.kind === 'me' || n.kind === 'human' || n.kind === 'colleague' ? ' human' : ''}${n.kind === 'agent' && !n.main ? ' small' : ''}`}
                      style={{
                        background: n.kind === 'agent'
                          ? `linear-gradient(135deg, ${n.color}dd, ${n.color}99)`
                          : `linear-gradient(135deg, ${n.color}dd, ${n.color}99)`,
                      }}
                    >
                      {n.avatar ? <img src={n.avatar} alt="" draggable={false} /> : n.initial}
                    </div>
                    {(n.kind === 'human' || n.kind === 'colleague' || n.kind === 'me') && (
                      <span className={`mg-online-dot${n.online === false ? ' off' : ''}`} />
                    )}
                    {n.kind === 'agent' && n.state !== 'idle' && (
                      <span className={`mg-status-dot ${isWaiting ? 'orange' : 'blue'}`}>{isWaiting ? '!' : '思'}</span>
                    )}
                    {!!n.unread && n.unread > 0 && (
                      <span className="mg-unread-badge">{n.unread > 99 ? '99+' : n.unread}</span>
                    )}
                  </div>
                  <div className="mg-name-block">
                    <span className="mg-name" title={n.name}>{n.name}</span>
                    <span className="mg-subname">{n.subname}</span>
                  </div>
                </div>
              );
            })}

          </div>
          {/* HUD 固定在视口层，不随画布平移/缩放 */}
          <div className="mg-task-counter">
            <span className="mg-tc-pulse" />
            <div className="mg-tc-text">
              <b>{taskTotal > 0 ? <>当前 <em>{taskTotal}</em> 个任务在执行</> : '当前没有任务在执行'}</b>
              <span><i />{layout.runningCount} 个运行中 <i className="warn" />{layout.waitingCount} 个等待确认</span>
            </div>
          </div>
          <div className="mg-zoom-tools">
            <button type="button" title="缩小" onClick={() => zoomAt(scale / 1.2)}>−</button>
            <span className="mg-zoom-pct" title="当前缩放">{Math.round(scale * 100)}%</span>
            <button type="button" title="放大" onClick={() => zoomAt(scale * 1.2)}>+</button>
            <button type="button" className="full" onClick={resetLayout} title="恢复自适应缩放并清除手动调整的位置">重置布局</button>
          </div>
          <div className="mg-legend">
            <div className="mg-legend-row">
              <span className="mg-legend-item"><span className="mg-l-ring run" />有任务 · 转动光环</span>
              <span className="mg-legend-item"><span className="mg-l-ring wait" />等待人工确认</span>
              <span className="mg-legend-item"><span className="mg-l-ring dim" />空闲 · 暗淡</span>
              <span className="mg-legend-item"><span className="mg-l-trace" />任务投递光轨</span>
            </div>
            <div className="mg-legend-tip">有任务的节点在头像上方展示「任务名 + 当前动作」；无任务节点暗淡，悬浮节点高亮关系与邻域</div>
          </div>
          <div className="mg-canvas-hint"><b>提示</b> 拖拽空白平移 · 滚轮缩放 · 拖动节点调整位置 · 双击进入会话</div>
        </div>

        <aside className="mg-inspector">
          {selectedNode ? (
            <>
              <div className="mg-insp-head">
                <div className="mg-insp-top">
                  <div className={`mg-insp-avatar-wrap${selectedNode.state === 'running' ? ' running' : selectedNode.state === 'waiting' ? ' waiting' : ''}`}>
                    <div className="mg-insp-avatar" style={{ background: `linear-gradient(135deg, ${selectedNode.color}dd, ${selectedNode.color}99)` }}>
                      {selectedNode.avatar ? <img src={selectedNode.avatar} alt="" /> : selectedNode.initial}
                    </div>
                  </div>
                  <div className="mg-insp-title">
                    <h3>
                      {selectedNode.name}
                      {selectedNode.state !== 'idle' && (
                        <span className={selectedNode.state === 'waiting' ? 'warn' : ''}>
                          {selectedNode.state === 'waiting' ? '等待确认' : selectedNode.kind === 'agent' ? (selectedStream?.text?.trim() ? '执行中' : '思考中') : '运行中'}
                        </span>
                      )}
                      {selectedNode.state === 'idle' && <span className="idle">空闲</span>}
                    </h3>
                    <p>
                      {selectedNode.kind === 'agent'
                        ? `${selectedNode.main ? '主分身' : selectedNode.subname.split(' · ')[0]} · ${selectedNode.role}`
                        : selectedNode.kind === 'colleague'
                          ? `同事 · ${selectedNode.role}`
                          : selectedNode.kind === 'me'
                            ? `本机 · ${selectedNode.role}`
                            : `真人 · ${selectedNode.role}`}
                    </p>
                  </div>
                </div>
                <div className="mg-insp-tags">
                  {selectedNode.conv ? <span className="mg-insp-tag purple"># {selectedNode.conv.title}</span> : null}
                  <span className="mg-insp-tag">
                    {selectedNode.kind === 'agent' ? '智能体星域' : selectedNode.kind === 'colleague' ? '同事星域' : '真人星域'}
                  </span>
                  {selectedNode.kind === 'agent' && selectedCluster && (
                    <span className="mg-insp-tag">分身 {Math.max(1, layout.nodes.filter((x) => x.agentId === selectedNode.agentId).findIndex((x) => x.id === selectedNode.id) + 1)} / {selectedCluster.total}</span>
                  )}
                </div>
              </div>
              <div className="mg-insp-body">
                <section>
                  <div className="mg-insp-section-title">对象属性 <span>Relations</span></div>
                  <div className="mg-props">
                    <div className="mg-prop-row">
                      <span className="mg-pk">类型</span>
                      <span className="mg-pv">
                        {selectedNode.kind === 'agent' ? <><span className="mg-prop-chip blue">AI 分身</span><span className="mg-prop-chip">智能体</span></> : null}
                        {selectedNode.kind === 'colleague' ? <span className="mg-prop-chip">同事</span> : null}
                        {selectedNode.kind === 'human' || selectedNode.kind === 'me' ? <span className="mg-prop-chip">真人</span> : null}
                      </span>
                    </div>
                    {selectedNode.kind === 'agent' && selectedNode.agent && (
                      <>
                        <div className="mg-prop-row">
                          <span className="mg-pk">所属智能体</span>
                          <span className="mg-pv"><b>{selectedNode.agent.name}</b>{selectedCluster ? <span className="mg-prop-chip">{selectedCluster.total} 个分身</span> : null}</span>
                        </div>
                        <div className="mg-prop-row">
                          <span className="mg-pk">所属星域</span>
                          <span className="mg-pv"><span className="mg-prop-chip purple">智能体星域</span></span>
                        </div>
                      </>
                    )}
                    <div className="mg-prop-row">
                      <span className="mg-pk">{selectedNode.kind === 'agent' ? '所在位置' : '状态'}</span>
                      <span className="mg-pv">
                        {selectedNode.kind === 'agent'
                          ? (selectedNode.conv ? selectedNode.conv.title : '暂未建立会话')
                          : `${selectedNode.online === false ? '离线' : '在线'}${selectedNode.subname ? ` · ${selectedNode.subname}` : ''}`}
                      </span>
                    </div>
                    <div className="mg-prop-row">
                      <span className="mg-pk">当前任务</span>
                      <span className="mg-pv">
                        {selectedNode.task && selectedNode.state !== 'idle' ? (
                          <span className={`mg-prop-chip ${selectedNode.state === 'waiting' ? 'warn' : 'green'}`}>
                            {selectedNode.state === 'waiting' ? '等待确认' : '执行中'} · {compact(selectedNode.task.title, 18)}
                          </span>
                        ) : selectedNode.kind === 'agent' ? <span>暂无任务 · 空闲</span> : <span>{selectedNode.kind === 'me' ? '管理协作星域' : '待命中'}</span>}
                      </span>
                    </div>
                    <div className="mg-prop-row">
                      <span className="mg-pk">关联对象</span>
                      <span className="mg-pv">
                        {selectedRelations.length ? selectedRelations.map((r) => r.other?.name).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).slice(0, 3).join(' · ') : '暂无关联'}
                      </span>
                    </div>
                  </div>
                </section>

                <section>
                  <div className="mg-insp-section-title">
                    {selectedWaiting ? '等待人工确认' : selectedNode.state === 'running' ? '实时思考过程' : '最近动态'}
                    <span>{selectedWaiting ? '等待中' : selectedNode.state === 'running' ? '正在运行' : '空闲'}</span>
                  </div>
                  {selectedWaiting ? (
                    <div className="mg-interaction-list">
                      {selectedHumanWait && (
                        <div className="mg-thinking-card warn">
                          <div className="mg-thinking-head warn">
                            <span className="mg-dots"><i /><i /><i /></span>
                            等 {selectedHumanWait.name || '真人'} 拍板
                          </div>
                          {selectedConv?.lastMessage?.text && (
                            <div className="mg-think-text">{compact(selectedConv.lastMessage.text, 180)}</div>
                          )}
                          <div className="mg-reply-row">
                            <input
                              className="mg-input"
                              value={waitReplyText}
                              disabled={interactionBusy}
                              placeholder={`以 ${selectedHumanWait.name || '真人'} 的身份回一句…`}
                              onChange={(e) => setWaitReplyText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.nativeEvent.isComposing && waitReplyText.trim() && !interactionBusy) {
                                  e.preventDefault();
                                  const text = waitReplyText.trim();
                                  void runInteraction(async () => {
                                    await onHumanWaitReply(selectedHumanWait.runId, text);
                                    setWaitReplyText('');
                                  });
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="mg-mini-btn primary"
                              disabled={interactionBusy || !waitReplyText.trim()}
                              onClick={() => {
                                const text = waitReplyText.trim();
                                if (!text) return;
                                void runInteraction(async () => {
                                  await onHumanWaitReply(selectedHumanWait.runId, text);
                                  setWaitReplyText('');
                                });
                              }}
                            >回复</button>
                          </div>
                          <div className="mg-interaction-actions">
                            <button type="button" className="mg-mini-btn" disabled={interactionBusy} onClick={() => void runInteraction(() => onHumanWaitResume(selectedHumanWait.runId, 'continue'))}>继续</button>
                            <button type="button" className="mg-mini-btn" disabled={interactionBusy} onClick={() => void runInteraction(() => onHumanWaitResume(selectedHumanWait.runId, 'skip'))}>跳过</button>
                          </div>
                        </div>
                      )}
                      {selectedPendingPermissions.map((perm) => (
                        <div key={perm.requestID} className="mg-thinking-card warn">
                          <div className="mg-thinking-head warn">
                            <span className="mg-dots"><i /><i /><i /></span>
                            需要你确认权限
                          </div>
                          <div className="mg-perm-title">{perm.action || '操作授权'}</div>
                          {perm.resources?.length > 0 && (
                            <div className="mg-perm-res">
                              {perm.resources.slice(0, 6).map((r) => <code key={r}>{r}</code>)}
                            </div>
                          )}
                          <div className="mg-interaction-actions">
                            <button type="button" className="mg-mini-btn danger" disabled={interactionBusy} onClick={() => void runInteraction(() => onPermissionReply(perm.requestID, 'reject'))}>拒绝</button>
                            <button type="button" className="mg-mini-btn" disabled={interactionBusy} onClick={() => void runInteraction(() => onPermissionReply(perm.requestID, 'always'))}>始终允许</button>
                            <button type="button" className="mg-mini-btn primary" disabled={interactionBusy} onClick={() => void runInteraction(() => onPermissionReply(perm.requestID, 'once'))}>允许一次</button>
                          </div>
                        </div>
                      ))}
                      {selectedPendingForms.map((form) => {
                        const answers = formAnswers[form.formID] ?? formInitialAnswers(form.fields);
                        const setAns = (key: string, val: unknown) => setFormAnswers((prev) => ({
                          ...prev,
                          [form.formID]: { ...(prev[form.formID] ?? formInitialAnswers(form.fields)), [key]: val },
                        }));
                        return (
                          <div key={form.formID} className="mg-thinking-card warn">
                            <div className="mg-thinking-head warn">
                              <span className="mg-dots"><i /><i /><i /></span>
                              需要你填写确认
                            </div>
                            <div className="mg-form-title">{form.title || '确认表单'}</div>
                            <div className="mg-form-fields">
                              {form.fields.map((f) => {
                                const val = answers[f.key];
                                if (f.options?.length && f.type !== 'multiselect') {
                                  return (
                                    <label key={f.key} className="mg-form-field">
                                      <span>{f.title || f.key}{f.description ? <em>{f.description}</em> : null}</span>
                                      <select className="mg-form-input" value={String(val ?? '')} onChange={(e) => setAns(f.key, e.target.value)}>
                                        {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                                      </select>
                                    </label>
                                  );
                                }
                                if (f.type === 'multiselect' && f.options?.length) {
                                  const arr = Array.isArray(val) ? val as string[] : [];
                                  return (
                                    <div key={f.key} className="mg-form-field">
                                      <span>{f.title || f.key}{f.description ? <em>{f.description}</em> : null}</span>
                                      <div className="mg-check-list">
                                        {f.options.map((o) => {
                                          const checked = arr.includes(o.value);
                                          return (
                                            <label key={o.value}>
                                              <input
                                                type="checkbox"
                                                checked={checked}
                                                onChange={() => setAns(f.key, checked ? arr.filter((x) => x !== o.value) : [...arr, o.value])}
                                              />
                                              {o.label}
                                            </label>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  );
                                }
                                if (f.type === 'boolean') {
                                  return (
                                    <label key={f.key} className="mg-form-check">
                                      <input type="checkbox" checked={val === true} onChange={(e) => setAns(f.key, e.target.checked)} />
                                      {f.title || f.key}
                                    </label>
                                  );
                                }
                                return (
                                  <label key={f.key} className="mg-form-field">
                                    <span>{f.title || f.key}{f.description ? <em>{f.description}</em> : null}</span>
                                    <input
                                      className="mg-form-input"
                                      type={f.type === 'number' || f.type === 'integer' ? 'number' : 'text'}
                                      value={String(val ?? '')}
                                      placeholder={f.placeholder || ''}
                                      onChange={(e) => setAns(f.key, f.type === 'number' || f.type === 'integer' ? Number(e.target.value) : e.target.value)}
                                    />
                                  </label>
                                );
                              })}
                            </div>
                            <div className="mg-interaction-actions">
                              <button type="button" className="mg-mini-btn" disabled={interactionBusy} onClick={() => void runInteraction(() => onFormReply(form.formID, {}))}>取消</button>
                              <button type="button" className="mg-mini-btn primary" disabled={interactionBusy} onClick={() => void runInteraction(() => onFormReply(form.formID, answers))}>提交确认</button>
                            </div>
                          </div>
                        );
                      })}
                      {!selectedHumanWait && selectedPendingPermissions.length === 0 && selectedPendingForms.length === 0 && (
                        <div className="mg-thinking-card warn">
                          <div className="mg-thinking-head warn">等待人工确认</div>
                          <div className="mg-think-text">{selectedNode.infoTitle || thinkingTaskTitle}</div>
                        </div>
                      )}
                      {interactionError && <div className="mg-form-error">{interactionError}</div>}
                    </div>
                  ) : selectedNode.state === 'running' || selectedStream ? (
                    <div className="mg-thinking-card">
                      <div className="mg-thinking-head">
                        <span className="mg-dots"><i /><i /><i /></span>
                        {selectedNode.agent?.name ?? selectedNode.name} 正在处理「{compact(thinkingTaskTitle, 24)}」
                      </div>
                      {selectedStream && selectedStream.tools.length > 0 && (
                        <div className="mg-think-steps">
                          {selectedStream.tools.slice(-4).map((t) => (
                            <div key={t.toolId} className={`mg-think-step ${t.status === 'running' ? 'doing' : t.status === 'failed' ? 'failed' : 'done'}`}>
                              <span className="ico">{t.status === 'running' ? '' : t.status === 'failed' ? '!' : '✓'}</span>
                              <span>{compact(toolLabel(t.name, t.detail), 90)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {selectedStream?.text ? (
                        <div className="mg-stream-box">
                          {compact(selectedStream.text, 320)}<span className="cur" />
                        </div>
                      ) : (
                        <div className="mg-stream-box muted">{selectedNode.infoAction || '正在思考下一步…'}</div>
                      )}
                    </div>
                  ) : (
                    <div className="mg-idle-card">
                      <b>当前没有执行中的任务</b>
                      <span>{selectedLastMsg ? `${selectedLastMsg.authorName || '最近消息'}：${compact(selectedLastMsg.text, 100)}` : '点击「便捷对话」或双击节点打开对话弹窗。'}</span>
                    </div>
                  )}
                </section>

                {selectedNode.kind === 'agent' && (
                  <section>
                    <div className="mg-insp-section-title">当前任务 <span>{selectedNode.agent?.name ?? ''}</span></div>
                    {selectedNode.task ? (
                      <div className="mg-task-card">
                        <div className="mg-task-head">
                          <b>{selectedNode.task.title}</b>
                          <span className={`mg-task-tag${selectedNode.state === 'waiting' ? ' warn' : ''}`}>
                            {selectedNode.state === 'waiting' ? '等待确认' : selectedNode.task.status === 'doing' ? '执行中' : selectedNode.task.status === 'todo' ? '待执行' : selectedNode.task.status}
                          </span>
                        </div>
                        <div className="mg-task-meta">{compact(selectedNode.task.description || '暂无任务描述', 100)}</div>
                        <div className="mg-task-foot">
                          <span>{selectedNode.conv ? `会话 · ${selectedNode.conv.title}` : '任务队列'}</span>
                          <span>{fmtTime(selectedNode.task.createdAt)}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="mg-idle-card"><b>暂无任务</b><span>该分身当前空闲，等待新的指令。</span></div>
                    )}
                  </section>
                )}

                <section>
                  <div className="mg-insp-section-title">最近会话 <span>{selectedConv?.lastMessage ? fmtTime(selectedConv.lastMessage.at) : ''}</span></div>
                  {selectedLastMsg ? (
                    <div className="mg-msg-preview">
                      <div className="mg-msg-row">
                        <span className="mg-msg-av" style={{ background: selectedNode.color }}>{selectedLastMsg.authorName?.slice(0, 1) || '·'}</span>
                        <div className="mg-msg-txt">
                          <b>{selectedLastMsg.authorName || selectedNode.name}<em>{fmtTime(selectedLastMsg.at)}</em></b>
                          <p>{selectedLastMsg.text}</p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="mg-idle-card"><b>还没有消息</b><span>进入会话后可以开始对话。</span></div>
                  )}
                </section>

                {selectedRelations.length > 0 && (
                  <section>
                    <div className="mg-insp-section-title">关系与投递 <span>{selectedRelations.length} 条</span></div>
                    <div className="mg-rel-list">
                      {selectedRelations.map((r) => (
                        <div key={r.key} className={`mg-rel-row${r.kind === 'delivery' ? ' delivery' : ''}`}>
                          <span className="mg-rel-dir">{r.dir}</span>
                          <span className="mg-rel-name">{r.other?.name || '未知对象'}</span>
                          <em>{r.label}</em>
                        </div>
                      ))}
                    </div>
                  </section>
                )}
              </div>
              <div className="mg-insp-foot">
                <button
                  type="button"
                  className="mg-btn primary"
                  disabled={chatOpening}
                  onClick={() => { void openConvenientChat(); }}
                >
                  {chatOpening ? '打开中…' : primaryLabel}
                </button>
                <button type="button" className="mg-btn" onClick={onListMode}>列表视图</button>
              </div>
              {chatError && <div className="mg-form-error" style={{ margin: '0 14px 10px' }}>{chatError}</div>}
            </>
          ) : (
            <div className="mg-insp-empty">暂无对象</div>
          )}
        </aside>
      </div>

      {/* 便捷对话弹窗 */}
      {chatState && (
        <div
          className="mg-chat-overlay"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setChatState(null); }}
        >
          <div className="mg-chat-modal" role="dialog" aria-modal="true" aria-label="便捷对话">
            <div className="mg-chat-head">
              <div className={`mg-insp-avatar-wrap${chatRunning ? ' running' : ''}`}>
                <div className="mg-insp-avatar" style={{ background: `linear-gradient(135deg, ${chatState.color}dd, ${chatState.color}99)` }}>
                  {chatState.avatar ? <img src={chatState.avatar} alt="" /> : chatState.initial}
                </div>
              </div>
              <div className="mg-chat-title">
                <h3>{chatState.name}</h3>
                <p>
                  {chatState.role || '会话'}
                  <span className={chatRunning ? 'live' : ''}>
                    {chatRunning ? ' · 正在回复…' : ' · 在线'}
                  </span>
                </p>
              </div>
              <button
                type="button"
                className="mg-chat-close"
                title="关闭"
                onClick={() => setChatState(null)}
              >×</button>
            </div>
            <div className="messages mg-chat-messages" ref={chatListRef}>
              <div className="msg-wrap">
                {chatLoading && chatMessages.length === 0 && (
                  <div className="mg-chat-empty">正在加载对话…</div>
                )}
                {!chatLoading && chatMessages.length === 0 && !chatLive && (
                  <div className="mg-chat-empty">还没有消息，直接发一句开始便捷对话吧。</div>
                )}
                {chatMessages
                  .filter((m) => m.authorType !== 'system' && (String(m.text ?? '').trim().length > 0 || (Array.isArray(m.parts) && m.parts.length > 0)))
                  .map((m) => {
                    const isUser = m.authorType === 'user' || (m.authorType === 'human' && (
                      chatState.agentChat
                      || (!!currentUserId && m.authorId === currentUserId)
                      || (!!currentUserName && m.authorName === currentUserName)
                      || !m.authorId
                      || (!!m.authorName && m.authorName !== chatState.name)
                    ));
                    return (
                      <div key={m.id} className={`msg ${isUser ? 'user' : ''} gap`}>
                        {!isUser && (
                          <ChatAvatar
                            name={m.authorName || chatState.name}
                            initial={chatState.initial || (m.authorName || chatState.name).slice(0, 1)}
                            color={chatState.color}
                            avatar={chatState.avatar}
                          />
                        )}
                        <div className="msg-body">
                          {!isUser && (
                            <div className="meta">
                              <span className="name" style={{ color: chatState.color }}>{m.authorName || chatState.name}</span>
                              <span className="role">{chatState.role}</span>
                              <span className="time">{fmtTime(m.createdAt)}</span>
                            </div>
                          )}
                          <div className={`bubble-wrap${isUser ? ' user' : ''}`}>
                            <Bubble
                              className={`bubble chat-x-bubble ${isUser ? 'user' : 'agent'}`}
                              placement={isUser ? 'end' : 'start'}
                              variant="filled"
                              shape="corner"
                              avatar={isUser ? (
                                <ChatAvatar
                                  name={currentUserName || profile.name || '我'}
                                  initial={(profile.name && profile.name !== '未知' ? (profile.initial || profile.name.slice(0, 1)) : (currentUserName || profile.name || '我').slice(0, 1))}
                                  color={profile.color || '#5B8CFF'}
                                  avatar={profile.avatar}
                                />
                              ) : undefined}
                              content={m.text}
                              contentRender={isUser ? undefined : (c) => <Markdown text={String(c ?? '')} />}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                {chatLive && (
                  <div className="msg gap streaming">
                    <ChatAvatar name={chatState.name} initial={chatState.initial} color={chatState.color} avatar={chatState.avatar} />
                    <div className="msg-body">
                      <div className="meta">
                        <span className="name" style={{ color: chatState.color }}>{chatState.name}</span>
                        <span className="role">{chatState.role}</span>
                      </div>
                      <Bubble
                        className="bubble chat-x-bubble agent"
                        placement="start"
                        variant="filled"
                        shape="corner"
                        content={chatLive.text || '正在思考…'}
                        contentRender={(c) => {
                          const text = String(c ?? '');
                          if (chatLive.text) {
                            const shown = text.length > 120000
                              ? `${text.slice(0, 4000)}\n\n…（中间已省略 ${text.length - 24000} 字，结束后显示完整内容）…\n\n${text.slice(-20000)}`
                              : text;
                            return (
                              <>
                                <pre className="stream-plain">{shown}</pre>
                                <span className="mg-chat-cursor" />
                              </>
                            );
                          }
                          return <span className="mg-chat-thinking"><span className="mg-dots"><i /><i /><i /></span>正在思考…</span>;
                        }}
                      />
                      {chatLive.tools.length > 0 && (
                        <div className="mg-chat-tools">
                          {chatLive.tools.slice(-3).map((t) => (
                            <span key={t.toolId} className={`mg-chat-tool ${t.status}`}>
                              <i />{compact(toolLabel(t.name, t.detail), 42)}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {chatRunning && !chatLive && (
                  <div className="msg gap streaming">
                    <ChatAvatar name={chatState.name} initial={chatState.initial} color={chatState.color} avatar={chatState.avatar} />
                    <div className="msg-body">
                      <div className="meta">
                        <span className="name" style={{ color: chatState.color }}>{chatState.name}</span>
                        <span className="role">{chatState.role}</span>
                      </div>
                      <div className="mg-chat-thinking"><span className="mg-dots"><i /><i /><i /></span>正在思考…</div>
                    </div>
                  </div>
                )}
              </div>
            </div>
            {chatError && <div className="mg-form-error mg-chat-error">{chatError}</div>}
            <footer className="composer-wrap mg-chat-composer-wrap">
              <Sender
                className="chat-x-sender"
                value={chatInput}
                autoSize={{ minRows: 1, maxRows: 5 }}
                suffix={false}
                disabled={chatSending}
                placeholder={`给 ${chatState.name} 发消息…`}
                onChange={(v) => setChatInput(v)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    const native = e.nativeEvent as KeyboardEvent;
                    if (native?.isComposing || native?.keyCode === 229) return;
                    e.preventDefault();
                    void sendGalaxyChat();
                    return false;
                  }
                }}
                footer={(
                  <div className="chat-x-sender-foot">
                    <div className="chat-x-sender-tools" />
                    <div className="chat-x-foot-spacer" />
                    <Button
                      type="primary"
                      shape="circle"
                      className="chat-x-send-btn"
                      icon={<ArrowUpOutlined />}
                      disabled={chatSending || !chatInput.trim()}
                      title={chatSending ? '正在回复' : '发送'}
                      onClick={() => void sendGalaxyChat()}
                    />
                  </div>
                )}
              />
              <div className="hints">
                <span><kbd>Enter</kbd> 发送 · <kbd>Shift</kbd>+<kbd>Enter</kbd> 换行</span>
                <span>{chatSending ? '正在回复…' : '复用聊天输入框'}</span>
              </div>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
