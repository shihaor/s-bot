import type { Agent, Conversation, GroupWorkflow, Message, ModelInfo, WorkflowEdge, WorkflowNode } from '@sbot/shared';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { addAgentRun, addMessage, addWorkflowStep, createWorkflowRun, getAgent, getModel, setWorkflowDone, tasksForConversation, updateWorkflowRun, type AgentRunStep } from './repo.js';
import { ensureSession, runAgent, workspaceDirFor } from './opencode.js';
import { agentBehaviorPrompt, normalizeModelParams } from './agentSchema.js';
import { loopStopNotice } from './loopGuard.js';
import { generateReply, type ModelConfig } from './runtime.js';
import { pickModelFor, markModelFailure, isCooling, recordRouteEvent } from './router.js';
import { withModelSlot } from './modelScheduler.js';
import { retrieve } from './ragflow.js';
import { inferTaskCategory, normalizeTaskCategory } from './taskCategory.js';

export interface WorkflowStream {
  writeSSE: (event: { event: string; data: string }) => Promise<void>;
}

interface PendingApproval {
  resolve: (decision: 'pass' | 'changes' | 'timeout') => void;
}

const approvals = new Map<string, PendingApproval>();
const approvalKey = (runId: string, nodeId: string) => `${runId}:${nodeId}`;

export function resolveWorkflowApproval(runId: string, nodeId: string, decision: 'pass' | 'changes'): boolean {
  const pending = approvals.get(approvalKey(runId, nodeId));
  if (!pending) return false;
  approvals.delete(approvalKey(runId, nodeId));
  pending.resolve(decision);
  return true;
}

function waitApproval(runId: string, nodeId: string, timeout = 120000): Promise<'pass' | 'changes' | 'timeout'> {
  return new Promise((resolve) => {
    const key = approvalKey(runId, nodeId);
    const timer = setTimeout(() => {
      approvals.delete(key);
      resolve('timeout');
    }, timeout);
    approvals.set(key, {
      resolve: (decision) => {
        clearTimeout(timer);
        resolve(decision);
      },
    });
  });
}

function pickEdge(node: WorkflowNode, graph: GroupWorkflow, when: string, visits: Map<string, number>): WorkflowEdge | null {  const out = graph.edges.filter((e) => e.from === node.id);
  if (!out.length) return null;

  const usable = (e: WorkflowEdge) => !e.maxLoops || (visits.get(e.id) ?? 0) < e.maxLoops;
  const exact = out.find((e) => (e.when ?? 'always') === when && usable(e));
  if (exact) return exact;
  const always = out.find((e) => (e.when ?? 'always') === 'always' && usable(e));
  if (always) return always;
  // 循环次数用完了：优先走超时/结束分支
  return out.find((e) => usable(e) && (e.when ?? 'always') === 'timeout') ?? out.find(usable) ?? null;
}

function fallbackNode(graph: GroupWorkflow): WorkflowNode | null {
  return graph.nodes.find((n) => n.type === 'human') ?? graph.nodes.find((n) => n.type === 'end') ?? null;
}

function parseVerdict(text: string): { verdict: 'pass' | 'changes' | null; clean: string } {
  const fence = text.match(/```json\s*([\s\S]*?)```/i);
  if (fence?.[1]) {
    try {
      const json = JSON.parse(fence[1]);
      if (json?.verdict === 'pass' || json?.verdict === 'changes') {
        return { verdict: json.verdict, clean: text.replace(fence[0], '').trim() };
      }
    } catch { /* ignore */ }
  }
  const raw = text.match(/\{[\s\S]*?"verdict"\s*:\s*"(pass|changes)"[\s\S]*?\}/i);
  if (raw?.[0]) {
    try {
      const json = JSON.parse(raw[0]);
      if (json?.verdict === 'pass' || json?.verdict === 'changes') {
        return { verdict: json.verdict, clean: text.replace(raw[0], '').trim() };
      }
    } catch { /* ignore */ }
  }
  return { verdict: null, clean: text };
}

function modelCfg(m: ModelInfo | null): ModelConfig | null {
  if (!m?.baseUrl || !m?.apiKey) return null;
  return { baseUrl: m.baseUrl, apiKey: m.apiKey, model: m.model, modelId: m.id, modelName: m.name };
}

export interface WorkflowRunInput {
  conv: Conversation;
  graph: GroupWorkflow;
  text: string;
  userMessageAt: number;
  userMessageId: string;
  history: { role: 'user' | 'assistant'; content: string }[];
  defaultModel: ModelInfo | null;
  opencodeOn: boolean;
  aborted: () => boolean;
  signal: AbortSignal;
  stream: WorkflowStream;
  /** 审批请求产生时通知外层（登记待处理审批并广播，和主聊天链路保持一致） */
  onPermission?: (agentId: string, ev: { requestID: string; action: string; resources: string[] }) => void;
}

const TEXT_EXT = /\.(txt|md|markdown|json|jsonl|yaml|yml|xml|html?|css|js|jsx|ts|tsx|py|go|java|kt|rs|c|cpp|h|hpp|sql|sh|log|toml|ini|conf|env)$/i;

/** 收集工作区里智能体产出的文件（验收节点用它来读产物） */
function collectWorkspaceFiles(conversationId: string): Array<{ name: string; path: string; size: number; content?: string }> {
  const dir = workspaceDirFor(conversationId);
  const files: Array<{ name: string; path: string; size: number; content?: string }> = [];
  const walk = (cur: string, depth: number) => {
    if (depth > 3 || files.length >= 20) return;
    let entries;
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= 20) break;
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = join(cur, e.name);
      if (e.isDirectory()) { walk(full, depth + 1); continue; }
      if (!e.isFile()) continue;
      let stat;
      try { stat = statSync(full); } catch { continue; }
      const rel = relative(dir, full).replace(/\\/g, '/');
      const item: { name: string; path: string; size: number; content?: string } = { name: e.name, path: rel, size: stat.size };
      if (TEXT_EXT.test(e.name) && stat.size <= 100 * 1024) {
        try { item.content = readFileSync(full, 'utf8').slice(0, 8000); } catch { /* ignore */ }
      }
      files.push(item);
    }
  };
  walk(dir, 0);
  return files;
}

export async function runWorkflow(input: WorkflowRunInput): Promise<{ produced: Message[]; interrupted: boolean }> {
  const { conv, graph, text, stream, signal } = input;
  const runId = createWorkflowRun({
    conversationId: conv.id,
    graphVersion: graph.version,
    inputMessageId: input.userMessageId,
  });
  const produced: Message[] = [];
  const visits = new Map<string, number>();
  const prior: Array<{ label: string; agentName: string; text: string }> = [];
  const priorText = () =>
    prior
      .map((p) => `## ${p.label}（${p.agentName}）\n${p.text}`)
      .join('\n\n')
      .slice(-14000);

  /** 跑一个智能体节点：流式产出、落库、记步骤；返回产物和判定 */
  const runOneAgent = async (
    agent: Agent | null,
    nodeId: string,
    label: string,
    prompt: string,
    producesVerdict: boolean,
    extraContext = '',
  ): Promise<{ saved: Message; full: string; verdict: 'pass' | 'changes' | null } | null> => {
    if (!agent) return null;
    if (!conv.members.some((m) => m.memberType === 'agent' && m.memberId === agent.id)) return null;

    const messageId = `tmp_${agent.id}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
    const effStartedAt = Date.now();
    const effTask = tasksForConversation(conv.id).slice().sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;
    const effCategory = effTask
      ? normalizeTaskCategory(effTask.category, effTask.title, effTask.description, effTask.source ?? '')
      : inferTaskCategory('', `${label} ${prompt}`.slice(0, 400));
    const route = pickModelFor(agent, conv, prompt);
    const picked = route.model ?? input.defaultModel;

    await stream.writeSSE({
      event: 'message.start',
      data: JSON.stringify({
        id: messageId,
        agentId: agent.id,
        name: agent.name,
        role: agent.role,
        color: agent.color,
        initial: agent.initial,
        avatar: agent.avatar || '',
        model: input.opencodeOn ? (picked?.name ?? '执行引擎') : (picked?.name ?? 'mock'),
      }),
    });

    let citations: Array<{ n: number; kb: string; doc: string; score: number; text: string }> = [];
    if (agent.kbIds?.length) {
      await stream.writeSSE({ event: 'retrieval.start', data: JSON.stringify({ agentId: agent.id }) });
      citations = await retrieve(text, agent.kbIds);
      await stream.writeSSE({ event: 'retrieval.done', data: JSON.stringify({ agentId: agent.id, count: citations.length }) });
    }

    let full = '';
    let failed = false;
    let usedOpencode = false;
    let usedModelId: string | null = picked?.id ?? null;
    const tools: Array<{ type: 'tool'; toolId: string; name: string; detail: string; file?: string | null; status: string; output?: string; durationMs?: number }> = [];
    const toolStartAt = new Map<string, number>();

    let opencodeFailedId = '';
    let loopStopped = false;
    if (input.opencodeOn) {
      try {
        const sess = await ensureSession(conv.id, agent, picked);
        usedOpencode = true;
        const promptText2 = [
          `你是${agent.name}，${agent.role}。`,
          agent.systemPrompt,
          agentBehaviorPrompt(agent),
          '只代表你自己发言，不要替别人说话，不要在开头加自己的名字。',
          '回答简洁具体。',
          '',
          '【用户的需求】',
          text,
          prior.length ? `\n【前面已经完成的内容】\n${priorText()}` : '',
          extraContext ? `\n${extraContext}` : '',
          '',
          '【这一步要做的事】',
          prompt,
          producesVerdict
            ? '结束前单独输出一行 JSON：{"verdict":"pass" 或 "changes","blocking":[],"suggestions":[]}'
            : '',
        ].filter(Boolean).join('\n');

        await withModelSlot(
          { modelId: picked?.id ?? '', modelName: picked?.name ?? '执行引擎', kind: 'opencode', label: `${agent.name}${label ? ` · ${label}` : ''}`, conversationId: conv.id, agentId: agent.id },
          async () => {
            for await (const ev of runAgent({ sessionId: sess.sessionId, prompt: promptText2, signal, permissionMode: conv.permissionMode ?? 'supervised' })) {
              if (input.aborted()) break;
              if (ev.type === 'delta') {
                full += ev.text;
                await stream.writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: ev.text }) });
              } else if (ev.type === 'tool') {
                const existing = tools.find((t) => t.toolId === ev.id);
                if (existing) {
                  if (ev.name) existing.name = ev.name;
                  if (ev.detail) existing.detail = ev.detail;
                  if (ev.file) existing.file = ev.file;
                } else {
                  tools.push({ type: 'tool', toolId: ev.id, name: ev.name, detail: ev.detail ?? '', file: ev.file ?? null, status: 'running' });
                  toolStartAt.set(ev.id, Date.now());
                }
                await stream.writeSSE({ event: 'tool', data: JSON.stringify({ id: messageId, toolId: ev.id, name: ev.name, detail: ev.detail ?? '', file: ev.file ?? null, status: 'running' }) });
              } else if (ev.type === 'tool-end') {
                const existing = tools.find((t) => t.toolId === ev.id);
                if (existing) {
                  existing.status = ev.ok ? 'ok' : 'failed';
                  if (ev.output) existing.output = ev.output;
                  const started = toolStartAt.get(ev.id);
                  if (started) existing.durationMs = Math.max(0, Date.now() - started);
                }
                await stream.writeSSE({
                  event: 'tool',
                  data: JSON.stringify({
                    id: messageId,
                    toolId: ev.id,
                    status: ev.ok ? 'ok' : 'failed',
                    output: existing?.output ?? '',
                    durationMs: existing?.durationMs,
                  }),
                });
              } else if (ev.type === 'permission') {
                input.onPermission?.(agent.id, ev);
                await stream.writeSSE({
                  event: 'permission.ask',
                  data: JSON.stringify({ agentId: agent.id, messageId, requestID: ev.requestID, action: ev.action, resources: ev.resources }),
                });
              } else if (ev.type === 'form') {
                await stream.writeSSE({
                  event: 'form.ask',
                  data: JSON.stringify({ agentId: agent.id, messageId, formID: ev.formID, title: ev.title, fields: ev.fields }),
                });
              } else if (ev.type === 'loop-stop') {
                loopStopped = true;
                const notice = loopStopNotice(ev.reason || '模型重复输出');
                full += notice;
                await stream.writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta: notice }) });
                break;
              } else if (ev.type === 'error') {
                if (!full) {
                  usedOpencode = false;
                  if (picked?.id) { markModelFailure(picked.id); opencodeFailedId = picked.id; }
                } else {
                  failed = true;
                }
                break;
              } else if (ev.type === 'done') {
                break;
              }
            }
          },
          { signal },
        );
      } catch {
        if (input.aborted()) {
          /* 用户已中止，不再回退 */
        } else if (!full) {
          usedOpencode = false;
          if (picked?.id) { markModelFailure(picked.id); opencodeFailedId = picked.id; }
        } else {
          failed = true;
        }
      }
    }

    if (!usedOpencode && !loopStopped) {
      const seen = new Set<string>(opencodeFailedId ? [opencodeFailedId] : []);
      const raw = [...route.candidates, ...(picked ? [picked] : [])]
        .filter((m) => m && !seen.has(m.id) && (seen.add(m.id), true));
      const candidates = [
        ...raw.filter((m) => !isCooling(m.id)),
        ...raw.filter((m) => isCooling(m.id)),
      ];
      if (!candidates.length && picked) candidates.push(picked);
      const userText = `${text}${prior.length ? `\n\n【前面已经完成的内容】\n${priorText()}` : ''}${extraContext ? `\n\n${extraContext}` : ''}\n\n【这一步要做的事】${prompt}`;
      for (const cand of candidates) {
        if (input.aborted()) break;
        let chunk = '';
        try {
          for await (const delta of generateReply(
            {
              agentName: agent.name,
              agentRole: agent.role,
              systemPrompt: agent.systemPrompt,
              behaviorPrompt: agentBehaviorPrompt(agent),
              modelParams: normalizeModelParams(agent.modelParams),
              skills: agent.skills,
              history: input.history,
              userText,
              modelConfig: modelCfg(cand),
              references: citations.length
                ? citations.map((c) => `[${c.n}] ${c.doc}：${c.text}`).join('\n')
                : undefined,
              signal,
            },
            modelCfg(cand),
          )) {
            if (input.aborted()) break;
            chunk += delta;
            full += delta;
            await stream.writeSSE({ event: 'message.delta', data: JSON.stringify({ id: messageId, delta }) });
          }
          failed = false;
          usedModelId = cand.id;
          if (cand.id !== picked?.id) {
            recordRouteEvent({
              kind: 'fallback',
              agentId: agent.id,
              agentName: agent.name,
              conversationId: conv.id,
              modelId: cand.id,
              modelName: cand.name,
              reason: `${picked?.name ?? '主模型'} 不可用，回退到 ${cand.name}`,
              candidates: candidates.map((m) => m.id),
            });
          }
          break;
        } catch {
          if (input.aborted()) break;
          failed = true;
          markModelFailure(cand.id);
          if (chunk) break;
        }
      }
    }

    const parsed = producesVerdict ? parseVerdict(full) : { verdict: null as 'pass' | 'changes' | null, clean: full };
    full = parsed.clean || full;
    if (parsed.verdict === 'changes') full = full || '评审发现阻塞问题，需要修订。';
    if (!full) {
      failed = true;
      full = '这一步没有生成内容。';
    }

    const parts = [...tools, ...citations.map((c) => ({ type: 'citation', ...c }))];
    const saved = addMessage({
      conversationId: conv.id,
      authorType: 'agent',
      authorId: agent.id,
      role: 'assistant',
      text: full,
      modelId: usedModelId,
      status: failed ? 'error' : input.aborted() ? 'interrupted' : 'done',
      parts: parts.length ? parts : undefined,
    });
    produced.push(saved);
    try {
      const effEndedAt = Date.now();
      const effSteps: AgentRunStep[] = [
        { name: '需求理解', detail: `${label ? `节点「${label}」：` : ''}${prompt.slice(0, 140)}`, status: 'ok', at: effStartedAt },
        ...(citations.length ? [{ name: '知识库检索', detail: `检索到 ${citations.length} 条资料`, status: 'ok' as const, at: effStartedAt, tool: ['kb_search'] }] : []),
        ...(tools.length ? [{ name: '工具调用', detail: tools.map((t) => t.name).slice(0, 6).join('、'), status: (tools.some((t) => t.status === 'failed') ? 'warn' : 'ok') as 'warn' | 'ok', at: effEndedAt, tool: [...new Set(tools.map((t) => t.name))] }] : []),
        { name: '输出结论', detail: `生成 ${full.length} 字回复${tools.length ? `，调用 ${tools.length} 次工具` : ''}`, status: (failed ? 'fail' : 'ok') as 'fail' | 'ok', at: effEndedAt, durMs: effEndedAt - effStartedAt },
      ];
      addAgentRun({
        id: `ar_${effStartedAt.toString(36)}_${agent.id}_${Math.random().toString(36).slice(2, 6)}`,
        conversationId: conv.id,
        agentId: agent.id,
        agentName: agent.name,
        taskId: effTask?.id ?? null,
        category: effCategory,
        modelId: usedModelId ?? '',
        status: failed ? 'error' : input.aborted() ? 'interrupted' : 'done',
        startedAt: effStartedAt,
        endedAt: effEndedAt,
        durationMs: effEndedAt - effStartedAt,
        steps: effSteps,
        tools: [...new Set(tools.map((t) => t.name))],
      });
    } catch { /* ignore */ }

    await stream.writeSSE({
      event: 'message.end',
      data: JSON.stringify({ id: messageId, agentId: agent.id, savedId: saved.id, text: full, createdAt: saved.createdAt, status: saved.status, parts }),
    });

    addWorkflowStep({ runId, nodeId, agentId: agent.id, status: failed ? 'error' : 'done', verdict: parsed.verdict, text: full.slice(0, 4000) });

    return { saved, full, verdict: parsed.verdict };
  };

  await stream.writeSSE({
    event: 'workflow.start',
    data: JSON.stringify({ runId, conversationId: conv.id, graph }),
  });

  let current: WorkflowNode | null = graph.nodes.find((n) => n.type === 'start') ?? graph.nodes[0] ?? null;
  let guard = 0;
  let reachedEnd = false;

  try {
    while (current && guard++ < 60 && !input.aborted()) {
      updateWorkflowRun(runId, { currentNode: current.id });
      await stream.writeSSE({
        event: 'workflow.node',
        data: JSON.stringify({
          runId,
          node: { id: current.id, type: current.type, label: current.label, agentId: current.agentId ?? null },
        }),
      });

      if (current.type === 'end') {
        reachedEnd = true;
        updateWorkflowRun(runId, { currentNode: current.id });
        break;
      }

      if (current.type === 'human') {
        await stream.writeSSE({
          event: 'workflow.approval',
          data: JSON.stringify({ runId, nodeId: current.id, title: current.label }),
        });
        const decision = await waitApproval(runId, current.id);
        addWorkflowStep({ runId, nodeId: current.id, status: 'done', verdict: decision });
        await stream.writeSSE({
          event: 'workflow.node.end',
          data: JSON.stringify({ runId, nodeId: current.id, status: 'done', verdict: decision }),
        });
        const next = pickEdge(current, graph, decision, visits);
        if (next) visits.set(next.id, (visits.get(next.id) ?? 0) + 1);
        current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
        continue;
      }

      // 并行节点：多个智能体同时执行
      if (current.type === 'parallel') {
        const children = current.children ?? [];
        await Promise.all(children.map(async (child) => {
          const childAgent = getAgent(child.agentId);
          const r = await runOneAgent(childAgent, child.id, child.label, child.prompt || child.label, false);
          if (r) prior.push({ label: child.label, agentName: childAgent?.name ?? '智能体', text: r.full.slice(0, 6000) });
        }));
        addWorkflowStep({ runId, nodeId: current.id, status: 'done', text: `并行执行 ${children.length} 个子任务` });
        await stream.writeSSE({ event: 'workflow.node.end', data: JSON.stringify({ runId, nodeId: current.id, status: 'done' }) });
        const next = pickEdge(current, graph, 'pass', visits);
        if (next) visits.set(next.id, (visits.get(next.id) ?? 0) + 1);
        current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
        continue;
      }

      // 验收节点：读工作区产物，给 pass/changes（可绑多个验收智能体，依次验收）
      if (current.type === 'accept') {
        const accIds = current.agentIds?.length ? current.agentIds : (current.agentId ? [current.agentId] : []);
        const accAgents = accIds
          .map((id) => getAgent(id))
          .filter((a): a is Agent => !!a && conv.members.some((m) => m.memberType === 'agent' && m.memberId === a.id));
        if (accAgents.length) {
          const files = collectWorkspaceFiles(conv.id);
          const filesText = files.length
            ? files.map((f) => `### ${f.path}（${f.size}B）\n${f.content ?? '（二进制/大文件，未展示内容）'}`).join('\n\n')
            : '（工作区里还没有产出文件）';
          let accVerdict: 'pass' | 'changes' | null = null;
          for (const agent of accAgents) {
            const r = await runOneAgent(
              agent,
              current.id,
              current.label,
              current.prompt || '验收工作区里产出的文件：对照需求逐条检查，指出阻塞问题，最后给出通过或打回。',
              true,
              `【工作区里的产物文件】\n${filesText.slice(0, 12000)}`,
            );
            if (r) {
              prior.push({ label: current.label, agentName: agent.name, text: r.full.slice(0, 6000) });
              if (r.verdict === 'changes') accVerdict = 'changes';
              else if (r.verdict === 'pass' && accVerdict === null) accVerdict = 'pass';
            }
          }
          const when = accVerdict ?? 'pass';
          await stream.writeSSE({ event: 'workflow.node.end', data: JSON.stringify({ runId, nodeId: current.id, status: 'done', verdict: accVerdict }) });
          const next = pickEdge(current, graph, when, visits);
          if (next) visits.set(next.id, (visits.get(next.id) ?? 0) + 1);
          current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
        } else {
          const next = pickEdge(current, graph, 'pass', visits);
          current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
        }
        continue;
      }

      if (current.type !== 'agent' || (!current.agentId && !current.agentIds?.length)) {
        const next = pickEdge(current, graph, 'always', visits);
        if (next) visits.set(next.id, (visits.get(next.id) ?? 0) + 1);
        current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
        continue;
      }

      // 同一节点可绑多个智能体：依次发言
      const nodeAgentIds = current.agentIds?.length ? current.agentIds : [current.agentId!];
      const nodeAgents = nodeAgentIds
        .map((id) => getAgent(id))
        .filter((a): a is Agent => !!a && conv.members.some((m) => m.memberType === 'agent' && m.memberId === a.id));

      if (!nodeAgents.length) {
        const next = pickEdge(current, graph, 'pass', visits);
        current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
        continue;
      }

      // 任一评审说「要改」即整体要改（保守）
      let nodeVerdict: 'pass' | 'changes' | null = null;
      for (const agent of nodeAgents) {
        const r = await runOneAgent(agent, current.id, current.label, current.prompt || current.label, !!current.producesVerdict);
        if (r) {
          prior.push({ label: current.label, agentName: agent.name, text: r.full.slice(0, 6000) });
          if (r.verdict === 'changes') nodeVerdict = 'changes';
          else if (r.verdict === 'pass' && nodeVerdict === null) nodeVerdict = 'pass';
        }
      }

      // 勾选了真人：该节点额外让真人拍板一次
      if (current.withHuman) {
        await stream.writeSSE({ event: 'workflow.approval', data: JSON.stringify({ runId, nodeId: current.id, title: current.label }) });
        const decision = await waitApproval(runId, current.id);
        addWorkflowStep({ runId, nodeId: current.id, status: 'done', verdict: decision });
        if (decision === 'changes') nodeVerdict = 'changes';
        else if (decision === 'pass' && nodeVerdict === null) nodeVerdict = 'pass';
      }

      await stream.writeSSE({
        event: 'workflow.node.end',
        data: JSON.stringify({ runId, nodeId: current.id, status: 'done', verdict: nodeVerdict }),
      });
      const when = nodeVerdict ?? 'pass';
      const next = pickEdge(current, graph, when, visits);
      if (next) visits.set(next.id, (visits.get(next.id) ?? 0) + 1);
      current = next ? graph.nodes.find((n) => n.id === next.to) ?? null : fallbackNode(graph);
    }
  } finally {
    updateWorkflowRun(runId, {
      status: input.aborted() ? 'interrupted' : 'done',
      endedAt: Date.now(),
    });
    // 正常跑完（到达结束节点）就把群标记为「已出结论」，后续消息转自由对话
    if (reachedEnd && !input.aborted()) setWorkflowDone(conv.id, true);
    await stream.writeSSE({
      event: 'workflow.done',
      data: JSON.stringify({ runId, interrupted: input.aborted() }),
    }).catch(() => {});
  }

  return { produced, interrupted: input.aborted() };
}

export async function cancelWorkflowApprovals(runId: string): Promise<void> {
  for (const key of [...approvals.keys()]) {
    if (key.startsWith(`${runId}:`)) {
      approvals.get(key)?.resolve('timeout');
      approvals.delete(key);
    }
  }
}
