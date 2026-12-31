import { acquireModelSlot, slotMetaFromConfig, withModelSlot } from './modelScheduler.js';
import type { AgentModelParams } from '@sbot/shared';
import { TextLoopGuard, loopStopNotice } from './loopGuard.js';

export interface ModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** S-BOT 模型表里的 ID / 显示名，用于并发调度与观测 */
  modelId?: string;
  modelName?: string;
}

export interface StreamContext {
  agentName: string;
  agentRole: string;
  systemPrompt: string;
  /** 智能体发言风格 / 长度 / 语气要求 */
  behaviorPrompt?: string;
  /** 智能体模型参数（温度 / top_p / 最大输出 token） */
  modelParams?: AgentModelParams;
  skills: string[];
  history: { role: 'user' | 'assistant'; content: string }[];
  userText: string;
  modelConfig?: ModelConfig | null;
  references?: string;
  /** 本轮 token 用量（流结束后回调一次） */
  onUsage?: (u: { tokensIn: number; tokensOut: number }) => void;
  /** 群里除自己外的真人同事，用来演示 @ 拍板 */
  humanNames?: string[];
  /** 是否群聊：私聊时不提及其他智能体，也不让智能体互相 @ 交接 */
  group?: boolean;
  /** 取消信号：排队等待或请求模型时可立即中止 */
  signal?: AbortSignal;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function* chunks(text: string): Generator<string> {
  let i = 0;
  while (i < text.length) {
    const n = 2 + Math.floor(Math.random() * 3);
    yield text.slice(i, i + n);
    i += n;
  }
}

const MOCK_REPLIES: Record<string, string[]> = {
  产品经理: [
    '我同意方向，但优先级要再收一下：这次只做「让新用户看懂」，个性化放到下个迭代。',
    '从用户视角看，第一屏必须回答三个问题：这是什么、对我有什么用、我下一步点哪。',
    '别急着加功能。先把退出率从 62% 降到 40%，再谈别的。',
  ],
  架构师: [
    '技术上有个前提：首页现在是整包渲染，要做分层加载得先拆路由，大概 3 天。',
    '我担心的不是做不出来，是以后每加一个模块都要动首页。建议先把模块边界定清楚。',
    '成本上，个性化推荐会引入一个实时接口。如果只是文案差异，用配置下发就够了。',
  ],
  评审员: [
    '我挑两个阻塞点：一是没有明确的成功指标，二是没定义回滚方案。',
    '这个方案里「30 秒内看懂」没法验收。建议改成可测的：首次有效点击率。',
    '先别急着排期。上次类似改动上线后 DAU 没变化，我们复盘过原因吗？',
  ],
  文案: [
    '我试着把它说人话：「三秒知道你该点哪儿」。比「提升认知效率」强。',
    '文案上建议别用「一站式」「赋能」这类词，用户看不懂。',
  ],
  数据分析: [
    '先问口径：62% 是「会话结束」还是「页面关闭」？这两个差很多。',
    '如果按新用户首日留存看，改版前后至少要跑两周才能排除波动。',
  ],
};

async function* mockStream(ctx: StreamContext): AsyncGenerator<string> {
  const pool = MOCK_REPLIES[ctx.agentRole] ?? [`我是${ctx.agentName}，${ctx.agentRole}。说说你的想法？`];
  let text = pool[Math.floor(Math.random() * pool.length)] ?? pool[0]!;
  // mock 模式也演一遍「智能体 @ 真人拍板」，方便没有模型时测试软等待
  if (ctx.humanNames?.length) {
    text += `\n\n@${ctx.humanNames[0]} 这个点你来拍板一下？`;
  }
  await sleep(260 + Math.random() * 240);
  for (const ch of chunks(text)) {
    await sleep(14 + Math.random() * 22);
    yield ch;
  }
}

async function* llmStream(ctx: StreamContext, cfg: ModelConfig): AsyncGenerator<string> {
  const group = ctx.group !== false;
  const system = [
    ctx.systemPrompt,
    ctx.behaviorPrompt ?? '',
    '',
    group
      ? '你正在一个多人群聊里，成员包括用户和其他智能体。'
      : '你正在和用户一对一私聊，只需回答用户本人的问题，不要提及其他智能体。',
    group && ctx.humanNames?.length ? `群里还有真人同事：${ctx.humanNames.join('、')}。需要拍板时可以用 @名字 征求他们的意见。` : '',
    group ? '只代表你自己发言，不要替别人说话，也不要在回复开头加自己的名字。' : '',
    '回答控制在 260 字以内：先简要给出你的判断依据，再给明确结论，不要只回一句话。',
    ctx.references ? `\n以下是检索到的资料，用了就请在句末用 [1][2] 这样的角标标出来：\n${ctx.references}` : '',
  ].filter(Boolean).join('\n');

  const messages = [
    { role: 'system', content: system },
    ...ctx.history,
    { role: 'user', content: ctx.userText },
  ];

  const release = await acquireModelSlot(slotMetaFromConfig(cfg, 'chat', ctx.agentName), { signal: ctx.signal });
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  try {
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        stream: true,
        temperature: typeof ctx.modelParams?.temperature === 'number' ? ctx.modelParams.temperature : 0.7,
        ...(typeof ctx.modelParams?.topP === 'number' ? { top_p: ctx.modelParams.topP } : {}),
        ...(typeof ctx.modelParams?.maxTokens === 'number' ? { max_tokens: ctx.modelParams.maxTokens } : {}),
        stream_options: { include_usage: true },
      }),
      signal: ctx.signal,
    });

    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => '');
      throw new Error(`模型请求失败 ${res.status} ${body.slice(0, 200)}`);
    }

    reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const json = JSON.parse(data);
          const usage = json?.usage;
          if (usage && ctx.onUsage) {
            ctx.onUsage({
              tokensIn: Number(usage.prompt_tokens ?? 0),
              tokensOut: Number(usage.completion_tokens ?? 0),
            });
          }
          const delta = json?.choices?.[0]?.delta?.content;
          if (typeof delta === 'string' && delta) yield delta;
        } catch {
          // 忽略不完整分片
        }
      }
    }
  } finally {
    // 循环保护提前打断时，主动取消底层流，避免模型继续在后台生成
    try { await reader?.cancel(); } catch { /* ignore */ }
    release();
  }
}

export async function* generateReply(ctx: StreamContext, fallback: ModelConfig | null): AsyncGenerator<string> {
  const cfg = ctx.modelConfig ?? fallback;
  const src = cfg && cfg.baseUrl.trim() && cfg.apiKey.trim()
    ? llmStream(ctx, cfg)
    : mockStream(ctx);
  const guard = new TextLoopGuard();
  for await (const delta of src) {
    const hit = guard.push(delta);
    if (hit.loop) {
      yield loopStopNotice(hit.reason || '模型重复输出');
      return;
    }
    yield delta;
  }
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** 轻量测评：一条连通性/延迟探测 + 一条工具调用格式探测，token 消耗很小 */
export async function probeModel(cfg: ModelConfig): Promise<{
  latencyMs: number;
  toolsOk: boolean;
  tokensIn: number;
  tokensOut: number;
  reply: string;
}> {
  const base = cfg.baseUrl.replace(/\/$/, '');
  let tokensIn = 0;
  let tokensOut = 0;
  const at = Date.now();
  const call = async (messages: ChatTurn[], maxTokens: number) => withModelSlot(
    slotMetaFromConfig(cfg, 'probe', '快速测评'),
    async () => {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages, stream: false, temperature: 0, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(30000),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`模型请求失败 ${res.status} ${body.slice(0, 160)}`);
      }
      const json = (await res.json()) as any;
      tokensIn += Number(json?.usage?.prompt_tokens ?? 0);
      tokensOut += Number(json?.usage?.completion_tokens ?? 0);
      return String(json?.choices?.[0]?.message?.content ?? '');
    },
  );

  const reply = (await call([{ role: 'user', content: '只回复两个字母：OK' }], 8)).trim();
  const latencyMs = Date.now() - at;

  let toolsOk = false;
  try {
    const out = await call([
      { role: 'system', content: '你是工具调用助手，只输出 JSON，不要解释。' },
      { role: 'user', content: '把「读取 a.txt」转成 JSON：{"name":"read","arguments":{"path":"a.txt"}}' },
    ], 64);
    const m = out.match(/\{[\s\S]*\}/);
    if (m) {
      const obj = JSON.parse(m[0]);
      toolsOk = typeof obj?.name === 'string' && typeof obj?.arguments === 'object' && obj.arguments !== null;
    }
  } catch {
    toolsOk = false;
  }

  return { latencyMs, toolsOk, tokensIn, tokensOut, reply: reply.slice(0, 20) };
}

export interface ModelCapabilities {
  updatedAt: number;
  full: boolean;
  latencyMs: number;
  toolsOk: boolean;
  tokensIn: number;
  tokensOut: number;
  reply: string;
  longContext?: { ok: boolean; latencyMs: number; note: string };
  instruction?: { ok: boolean; note: string; sample: string };
  selfIntro?: {
    about: string;
    can: string[];
    cannot: string[];
    bestFor: string[];
    /** 自评失败时的原始输出，便于排查 */
    raw?: string;
  };
}

function pickStrings(v: unknown, max = 6): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean).slice(0, max);
  if (typeof v === 'string' && v.trim()) return v.split(/[、,，;；\n]/).map((s) => s.trim()).filter(Boolean).slice(0, max);
  return [];
}

/**
 * 能力测评：快速档 = 延迟 + 工具调用；完整档再加长上下文、指令遵循、模型自述。
 * 所有结果都带来源（实测/自述），拿不到就标记失败原因，不编造。
 */
export async function probeModelCapabilities(
  cfg: ModelConfig,
  opts: { full?: boolean } = {},
): Promise<ModelCapabilities> {
  const base = cfg.baseUrl.replace(/\/$/, '');
  let tokensIn = 0;
  let tokensOut = 0;
  const call = async (messages: ChatTurn[], maxTokens: number, timeoutMs = 30000): Promise<string> => withModelSlot(
    slotMetaFromConfig(cfg, 'probe', '能力测评'),
    async () => {
      const res = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify({ model: cfg.model, messages, stream: false, temperature: 0, max_tokens: maxTokens }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`模型请求失败 ${res.status} ${body.slice(0, 160)}`);
      }
      const json = (await res.json()) as any;
      tokensIn += Number(json?.usage?.prompt_tokens ?? 0);
      tokensOut += Number(json?.usage?.completion_tokens ?? 0);
      return String(json?.choices?.[0]?.message?.content ?? '');
    },
  );

  // 1) 延迟
  const at = Date.now();
  const reply = (await call([{ role: 'user', content: '只回复两个字母：OK' }], 8, 20000)).trim();
  const latencyMs = Date.now() - at;

  // 2) 工具调用格式
  let toolsOk = false;
  try {
    const out = await call([
      { role: 'system', content: '你是工具调用助手，只输出 JSON，不要解释。' },
      { role: 'user', content: '把「读取 a.txt」转成 JSON：{"name":"read","arguments":{"path":"a.txt"}}' },
    ], 64, 25000);
    const m = out.match(/\{[\s\S]*\}/);
    if (m) {
      const obj = JSON.parse(m[0]);
      toolsOk = typeof obj?.name === 'string' && typeof obj?.arguments === 'object' && obj.arguments !== null;
    }
  } catch {
    toolsOk = false;
  }

  const result: ModelCapabilities = {
    updatedAt: Date.now(),
    full: !!opts.full,
    latencyMs,
    toolsOk,
    tokensIn,
    tokensOut,
    reply: reply.slice(0, 20),
  };
  if (!opts.full) return result;

  // 3) 长上下文：把标记藏在 ~6k token 的填充文本中间，让它回读
  try {
    const marker = `SBOT-CTX-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const line = 'The quick brown fox jumps over the lazy dog. This is filler text used to test the context window of the model. ';
    const block = line.repeat(140);
    const lcAt = Date.now();
    const out = await call([
      { role: 'system', content: '严格执行指令，只输出要求的内容，不要解释。' },
      {
        role: 'user',
        content: `下面是一段很长的填充文本，中间藏着一个形如 SBOT-CTX-XXXX 的标记。只输出这个标记本身。\n\n${block}\n\n[标记：${marker}]\n\n${block}`,
      },
    ], 40, 90000);
    const ok = out.includes(marker);
    result.longContext = {
      ok,
      latencyMs: Date.now() - lcAt,
      note: ok ? '能在约 6k token 文本中准确回读中间标记' : `回读失败（输出：${out.trim().slice(0, 60) || '空'}）`,
    };
  } catch (e) {
    result.longContext = { ok: false, latencyMs: 0, note: `未通过：${String((e as Error).message ?? e).slice(0, 120)}` };
  }

  // 4) 指令遵循：只输出三个中文词、空格分隔、无标点
  try {
    const out = (await call([
      { role: 'system', content: '严格遵守格式要求，不要解释。' },
      { role: 'user', content: '只输出三个中文词，用空格分隔，不要使用任何标点符号，用它们描述「人工智能」。' },
    ], 40, 30000)).trim();
    const noPunct = !/[，。,.!?！？；;：:"'“”‘’]/.test(out);
    const words = out.split(/\s+/).filter(Boolean);
    const ok = noPunct && words.length >= 2 && words.length <= 5 && out.length <= 40;
    result.instruction = {
      ok,
      note: ok ? '能按指定格式输出，适合固定模板/结构化交付' : `格式未完全遵循（输出：${out.slice(0, 50) || '空'}）`,
      sample: out.slice(0, 60),
    };
  } catch (e) {
    result.instruction = { ok: false, note: `未通过：${String((e as Error).message ?? e).slice(0, 120)}`, sample: '' };
  }

  // 5) 模型自述：是什么 / 擅长 / 短板 / 适合任务
  try {
    const out = await call([
      { role: 'system', content: '你是模型自评助手，只输出一个 JSON 对象，不要 markdown 代码块，不要解释。' },
      {
        role: 'user',
        content: '请客观评估你自己，只输出 JSON：{"about":"一句话：你是什么模型/系列，规模或上下文（不确定就写不确定）","can":["3-6 条你擅长的能力"],"cannot":["2-4 条明确的短板或限制"],"bestFor":["2-4 个最适合你的任务类型"]}',
      },
    ], 500, 45000);
    const m = out.match(/\{[\s\S]*\}/);
    if (m) {
      const obj = JSON.parse(m[0]);
      result.selfIntro = {
        about: String(obj?.about ?? '').trim().slice(0, 200) || '模型没有给出说明',
        can: pickStrings(obj?.can, 6),
        cannot: pickStrings(obj?.cannot, 4),
        bestFor: pickStrings(obj?.bestFor, 4),
      };
    } else {
      result.selfIntro = { about: '模型没有按要求返回 JSON', can: [], cannot: [], bestFor: [], raw: out.slice(0, 160) };
    }
  } catch (e) {
    result.selfIntro = { about: `自评失败：${String((e as Error).message ?? e).slice(0, 100)}`, can: [], cannot: [], bestFor: [] };
  }

  // token 用量在完整测评结束后统一回填（result 里的数值是快照）
  result.tokensIn = tokensIn;
  result.tokensOut = tokensOut;
  return result;
}

/** 非流式对话，用于技能教练这类需要拿到完整结构化输出的场景 */
export async function completeChat(
  cfg: ModelConfig,
  messages: ChatTurn[],
  options: { temperature?: number; maxTokens?: number; label?: string } = {},
): Promise<string> {
  return withModelSlot(slotMetaFromConfig(cfg, 'complete', options.label ?? '辅助调用'), async () => {
    const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.apiKey}` },
      body: JSON.stringify({
        model: cfg.model,
        messages,
        stream: false,
        temperature: options.temperature ?? 0.4,
        max_tokens: options.maxTokens ?? 2400,
      }),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`模型请求失败 ${res.status} ${body.slice(0, 300)}`);
    }

    const json = (await res.json()) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content
        .map((part: any) => (typeof part === 'string' ? part : String(part?.text ?? '')))
        .join('');
    }
    return '';
  });
}
