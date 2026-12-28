import { getSettings, DEFAULT_PENPOT_URL } from './repo.js';

export interface PenpotTestResult {
  ok: boolean;
  toolCount?: number;
  tools?: string[];
  protocolVersion?: string;
  serverInfo?: { name?: string; version?: string };
  /** MCP 服务可用后，进一步通过只读 execute_code 探测代码检查是否有已连接的 Penpot 设计文件会话 */
  sessionConnected?: boolean;
  sessionError?: string;
  warning?: string;
  error?: string;
}

function normalizePenpotBase(raw: string): string {
  let base = String(raw ?? '').trim() || DEFAULT_PENPOT_URL;
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  return base.replace(/\/+$/, '');
}

/**
 * 支持用户直接粘贴 Penpot 提供的完整 MCP 链接（含 /mcp/stream?userToken=...）：
 * 自动拆成 Penpot 站点地址和 MCP Key；普通地址 + Key 原样保留。
 */
export function parsePenpotInput(urlInput: string, keyInput = ''): { url: string; key: string } {
  let url = String(urlInput ?? '').trim() || DEFAULT_PENPOT_URL;
  let key = String(keyInput ?? '').trim();
  const splitUrl = (raw: string): { url: string; key: string } | null => {
    const s = raw.trim();
    if (!s || !/\/mcp\/stream(?:\?|#|$)/i.test(s)) return null;
    try {
      const u = new URL(/^https?:\/\//i.test(s) ? s : `http://${s}`);
      const token = u.searchParams.get('userToken') ?? '';
      u.searchParams.delete('userToken');
      u.hash = '';
      if (/\/mcp\/stream\/?$/i.test(u.pathname)) {
        u.pathname = u.pathname.replace(/\/mcp\/stream\/?$/i, '') || '/';
      }
      let base = u.toString();
      if (!base.endsWith('/')) base += '/';
      return { url: base, key: token };
    } catch {
      return null;
    }
  };
  const fromUrl = splitUrl(url);
  if (fromUrl) {
    url = fromUrl.url;
    if (fromUrl.key) key = fromUrl.key;
  }
  const fromKey = splitUrl(key);
  if (fromKey) {
    url = fromKey.url;
    key = fromKey.key || key;
  }
  return { url: url || DEFAULT_PENPOT_URL, key };
}

/** 生成拼好的 Penpot MCP Streamable HTTP 地址（含 userToken，不对外返回给前端） */
export function penpotMcpUrl(baseUrl = '', key = ''): string {
  const base = normalizePenpotBase(baseUrl || getSettings().penpotUrl || DEFAULT_PENPOT_URL);
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    return base;
  }
  if (!/\/mcp\/stream\/?$/i.test(u.pathname)) {
    u.pathname = `${u.pathname.replace(/\/+$/, '')}/mcp/stream`;
  }
  if (!u.searchParams.get('userToken')) {
    const token = String(key || getSettings().penpotMcpKey || '').trim();
    if (token) u.searchParams.set('userToken', token);
  }
  return u.toString();
}

/** 给执行引擎（OpenCode）注册 Penpot 远程 MCP；未启用或没填 Key 时不注册 */
export function penpotMcpConfig(): Record<string, unknown> | null {
  const s = getSettings();
  if (!s.penpotEnabled) return null;
  const url = penpotMcpUrl(s.penpotUrl, s.penpotMcpKey);
  // 没 Key 时不注册，避免引擎反复弹认证错误
  const hasToken = (() => {
    try { return !!new URL(url).searchParams.get('userToken'); } catch { return false; }
  })();
  if (!hasToken) return null;
  return {
    type: 'remote',
    url,
    enabled: true,
  };
}

function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(raw).replace(/userToken=[^&]+/gi, 'userToken=***');
  }
}

function parseRpcBody(text: string, contentType: string, id: number): any | null {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return null;
  const pick = (value: any) => {
    if (Array.isArray(value)) return value.find((x) => x && x.id === id) ?? value.find((x) => x && (x.result !== undefined || x.error !== undefined)) ?? null;
    return value && typeof value === 'object' ? value : null;
  };
  if (/text\/event-stream/i.test(contentType) || /^(?:event|data):/m.test(trimmed)) {
    for (const block of trimmed.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trimStart())
        .join('\n');
      if (!data) continue;
      try {
        const msg = pick(JSON.parse(data));
        if (msg) return msg;
      } catch { /* try next block */ }
    }
    return null;
  }
  try { return pick(JSON.parse(trimmed)); } catch { return null; }
}

function rpcResultText(msg: any): string {
  const result = msg?.result;
  if (!result || typeof result !== 'object') return '';
  if (Array.isArray(result.content)) {
    return result.content
      .map((c: any) => {
        if (!c) return '';
        if (typeof c.text === 'string') return c.text;
        if (typeof c.data === 'string') return c.data;
        return '';
      })
      .filter(Boolean)
      .join('\n');
  }
  try { return JSON.stringify(result); } catch { return ''; }
}

function penpotSessionHint(errorText: string): string {
  const detail = String(errorText ?? '').replace(/\s+/g, ' ').trim().slice(0, 260);
  return [
    'MCP 服务和 Key 已连通，但当前没有已连接的 Penpot 设计文件会话。',
    '请打开 Penpot 并进入一个设计文件（不是仪表盘），点击文件工具栏或右上角的 MCP 按钮选择 MCP → Connect，确认按钮显示已连接（紫色 / Connected）并保持该标签页开启，然后重新测试。',
    detail ? `（Penpot 返回：${detail}）` : '',
  ].filter(Boolean).join(' ');
}

function friendlyHttpError(status: number, detail: string): string {
  if (status === 401 || status === 403) return 'MCP Key 无效、已过期或没有权限；请到 Penpot「账号 → 集成 → MCP Server」重新生成 Key';
  if (status === 404) return 'MCP 入口不存在；请确认 Penpot 已启用 enable-mcp，且地址与端口正确';
  if (status === 405) return 'MCP 入口不支持当前请求方式；请确认填的是 Penpot 站点地址而不是其他服务';
  if (status >= 500) return `Penpot MCP 服务异常（HTTP ${status}）${detail ? `：${detail.slice(0, 160)}` : ''}`;
  return `Penpot MCP 返回 HTTP ${status}${detail ? `：${detail.slice(0, 200)}` : ''}`;
}

/**
 * 测试 Penpot MCP 远程连接：initialize → notifications/initialized → tools/list。
 * 只验证 MCP 服务与 Key，不会修改任何设计文件。
 */
let lastPenpotTest: { testedAt: number; result: PenpotTestResult } | null = null;

export function penpotStatusSnapshot() {
  const s = getSettings();
  const configured = s.penpotEnabled && !!s.penpotMcpKey;
  const result = lastPenpotTest?.result;
  return {
    enabled: s.penpotEnabled,
    configured,
    keySet: !!s.penpotMcpKey,
    url: s.penpotUrl || DEFAULT_PENPOT_URL,
    testedAt: lastPenpotTest?.testedAt ?? 0,
    serviceOk: result ? result.ok : undefined,
    sessionConnected: result?.sessionConnected,
    toolCount: result?.toolCount ?? 0,
    tools: result?.tools ?? [],
    error: result && !result.ok ? (result.error ?? '') : '',
    sessionError: result?.sessionError ?? '',
    warning: result?.warning ?? '',
  };
}

export async function testPenpotMcpConnection(opts: { url?: string; key?: string } = {}): Promise<PenpotTestResult> {
  const result = await runPenpotTestConnection(opts);
  lastPenpotTest = { testedAt: Date.now(), result };
  return result;
}

async function runPenpotTestConnection(opts: { url?: string; key?: string } = {}): Promise<PenpotTestResult> {
  const s = getSettings();
  const parsedInput = parsePenpotInput(
    String(opts.url ?? s.penpotUrl ?? DEFAULT_PENPOT_URL).trim() || DEFAULT_PENPOT_URL,
    String(opts.key ?? '').trim(),
  );
  const base = parsedInput.url;
  const key = parsedInput.key || s.penpotMcpKey || '';
  const url = penpotMcpUrl(base, key);
  const hasToken = (() => {
    try { return !!new URL(url).searchParams.get('userToken'); } catch { return false; }
  })();
  if (!hasToken) return { ok: false, error: '请先填写 Penpot MCP Key' };

  const timeoutMs = 15_000;
  const commonHeaders: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  let sessionId = '';
  let protocolVersion = '2025-06-18';
  let sessionCreated = false;

  const post = async (body: Record<string, unknown>, timeout = timeoutMs) => {
    const headers: Record<string, string> = { ...commonHeaders };
    if (sessionId) headers['mcp-session-id'] = sessionId;
    if (sessionCreated) headers['mcp-protocol-version'] = protocolVersion;
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const sid = res.headers.get('mcp-session-id') ?? res.headers.get('Mcp-Session-Id');
    if (sid) sessionId = sid;
    return res;
  };

  try {
    // 1) initialize
    let res: Response;
    try {
      res = await post({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion,
          capabilities: {},
          clientInfo: { name: 'sbot-penpot-check', version: '1.0.0' },
        },
      });
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/timeout|abort/i.test(msg)) return { ok: false, error: `连接 Penpot MCP 超时：${redactUrl(url)}` };
      return { ok: false, error: `无法连接 Penpot MCP（${redactUrl(url)}）：${msg}` };
    }
    const initText = await res.text().catch(() => '');
    if (!res.ok) return { ok: false, error: friendlyHttpError(res.status, initText) };
    const initMsg = parseRpcBody(initText, res.headers.get('content-type') ?? '', 1);
    if (initMsg?.error) return { ok: false, error: `Penpot MCP 初始化失败：${String(initMsg.error?.message ?? JSON.stringify(initMsg.error)).slice(0, 200)}` };
    if (!initMsg?.result) return { ok: false, error: 'Penpot MCP 没有返回初始化结果（地址可能不是 MCP Streamable HTTP 入口）' };
    protocolVersion = String(initMsg.result?.protocolVersion || protocolVersion);
    const serverInfo = initMsg.result?.serverInfo && typeof initMsg.result.serverInfo === 'object'
      ? { name: String(initMsg.result.serverInfo.name ?? ''), version: String(initMsg.result.serverInfo.version ?? '') }
      : undefined;
    sessionCreated = true;

    // 2) initialized notification
    try {
      await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    } catch { /* 某些实现不强制要求，继续 tools/list */ }

    // 3) tools/list
    let listRes: Response;
    try {
      listRes = await post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      return { ok: false, error: `Penpot MCP 工具列表读取失败：${msg}` };
    }
    const listText = await listRes.text().catch(() => '');
    if (!listRes.ok) return { ok: false, error: friendlyHttpError(listRes.status, listText) };
    const listMsg = parseRpcBody(listText, listRes.headers.get('content-type') ?? '', 2);
    if (listMsg?.error) return { ok: false, error: `Penpot MCP 工具列表失败：${String(listMsg.error?.message ?? JSON.stringify(listMsg.error)).slice(0, 200)}` };
    const tools = Array.isArray(listMsg?.result?.tools)
      ? listMsg.result.tools.map((t: any) => String(t?.name ?? '')).filter(Boolean)
      : [];
    if (!tools.length) return { ok: false, error: 'Penpot MCP 连接成功但没有返回任何工具，请确认 MCP 服务版本与 enable-mcp 配置' };

    // 4) 只读探测是否已有 Penpot 设计文件会话连接。
    // 注意：high_level_overview 只返回 MCP 使用说明，不经过插件，没有会话也会成功；
    // 必须用 execute_code 执行一段不写入任何数据的探测代码，才能真正验证插件连接。
    let sessionConnected: boolean | undefined;
    let sessionError = '';
    if (tools.includes('execute_code')) {
      try {
        const probeCode = 'return { connected: true, page: (typeof penpot !== "undefined" && penpot.currentPage) ? String(penpot.currentPage.name || "") : "" };';
        const probeRes = await post({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'execute_code', arguments: { code: probeCode } } }, 15_000);
        const probeText = await probeRes.text().catch(() => '');
        if (!probeRes.ok) {
          sessionConnected = false;
          sessionError = friendlyHttpError(probeRes.status, probeText);
        } else {
          const probeMsg = parseRpcBody(probeText, probeRes.headers.get('content-type') ?? '', 3);
          if (probeMsg?.error) {
            sessionConnected = false;
            sessionError = String(probeMsg.error?.message ?? JSON.stringify(probeMsg.error)).slice(0, 300);
          } else {
            const text = rpcResultText(probeMsg);
            const isErr = probeMsg?.result?.isError === true;
            if (!isErr) {
              sessionConnected = true;
            } else {
              const noSession = /no penpot sessions?|not connected|session.*not.*(found|connected)|no session/i.test(text);
              const multipleSessions = !noSession && /multiple|several|session ?id|sessionid/i.test(text);
              if (multipleSessions) {
                sessionConnected = true;
                sessionError = text.slice(0, 260);
              } else {
                sessionConnected = false;
                sessionError = text.slice(0, 300) || '未能检测到已连接的 Penpot 设计文件会话';
              }
            }
          }
        }
      } catch (e) {
        sessionConnected = false;
        sessionError = String((e as Error)?.message ?? e);
      }
    }

    const warning = sessionConnected === false ? penpotSessionHint(sessionError) : undefined;
    return {
      ok: true,
      toolCount: tools.length,
      tools,
      protocolVersion,
      serverInfo,
      ...(sessionConnected !== undefined ? { sessionConnected } : {}),
      ...(sessionConnected === false ? { sessionError, warning } : {}),
      ...(sessionConnected === true && sessionError ? { warning: `检测到多个或需选择的 Penpot 会话：${sessionError}` } : {}),
    };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    if (/timeout|abort/i.test(msg)) return { ok: false, error: `连接 Penpot MCP 超时：${redactUrl(url)}` };
    return { ok: false, error: `测试 Penpot MCP 失败：${msg}` };
  } finally {
    if (sessionId) {
      void fetch(url, { method: 'DELETE', headers: { 'mcp-session-id': sessionId }, signal: AbortSignal.timeout(3000) }).catch(() => {});
    }
  }
}
