#!/usr/bin/env node
/**
 * S-BOT 达梦数据库 MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 * 通过本机 disql 客户端连接达梦数据库执行 SQL。
 *
 * 环境变量：
 *   DM_DISQL_PATH          本机 disql 可执行文件路径（也可填 bin 目录）
 *   DM_DEFAULT_HOST        默认主机（默认 127.0.0.1）
 *   DM_DEFAULT_PORT        默认端口（默认 5236）
 *   DM_TIMEOUT_MS          单次执行超时（毫秒，默认 30000）
 *   DM_MAX_OUTPUT_CHARS    返回输出最大字符数（默认 30000）
 *   DM_ALLOW_WRITE         是否允许 dm_execute 写操作（默认 false）
 *   DM_ALLOW_DANGEROUS     是否允许 DROP/TRUNCATE/无 WHERE 写操作等高风险语句（默认 false）
 */
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const SERVER_NAME = 'sbot-dameng-mcp';
const SERVER_VERSION = '1.0.0';
const BEGIN_MARK = '___SBOT_BEGIN___';
const END_MARK = '___SBOT_END___';
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 5236;
const DEFAULT_TIMEOUT = 30000;
const DEFAULT_MAX_OUTPUT = 30000;
const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;

const READONLY_FIRST = new Set(['SELECT', 'WITH', 'SHOW', 'DESC', 'DESCRIBE', 'EXPLAIN']);
const EXECUTE_FIRST = new Set([
  'INSERT', 'UPDATE', 'DELETE', 'MERGE',
  'CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'COMMENT',
  'GRANT', 'REVOKE',
  'CALL', 'EXEC', 'EXECUTE',
  'BEGIN', 'DECLARE',
  'WITH',
]);

function clampInt(v, def, min, max) {
  if (v === undefined || v === null || String(v).trim() === '') return def;
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function parseBool(v, def = false) {
  if (v === undefined || v === null || v === '') return def;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return def;
}

function envTimeoutMs() {
  return clampInt(process.env.DM_TIMEOUT_MS, DEFAULT_TIMEOUT, 1000, 600000);
}

function envMaxOutputChars() {
  return clampInt(process.env.DM_MAX_OUTPUT_CHARS, DEFAULT_MAX_OUTPUT, 1000, 200000);
}

function envAllowWrite() {
  return parseBool(process.env.DM_ALLOW_WRITE, false);
}

function envAllowDangerous() {
  return parseBool(process.env.DM_ALLOW_DANGEROUS, false);
}

function logErr(msg) {
  try { process.stderr.write(`[dameng-mcp] ${msg}\n`); } catch { /* ignore */ }
}

function truncateText(text, max) {
  const s = String(text ?? '');
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 80))}\n…（输出过长，已截断，共 ${s.length} 字符；可用 WHERE / LIMIT / TOP 缩小结果范围，或调大插件「返回内容最大字符数」）`;
}

function decodeBuffer(buf) {
  if (!buf || !buf.length) return '';
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buf);
    } catch {
      return buf.toString('utf8');
    }
  }
}

/* ---------------- disql 客户端与连接串 ---------------- */

export function resolveDisqlPath() {
  let raw = String(process.env.DM_DISQL_PATH ?? '').trim();
  if (!raw) {
    throw new Error('未配置 disql 客户端路径：请在左侧「插件」→「达梦数据库连接」→「配置」中填写本机 disql.exe / disql 的完整路径，保存并启用插件。');
  }
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = raw === '~' ? homedir() : join(homedir(), raw.slice(2));
  }
  let full = resolve(raw);
  if (!existsSync(full)) {
    throw new Error(`找不到 disql 客户端：${full}。请检查插件配置的「disql 客户端路径」是否正确。`);
  }
  let st;
  try { st = statSync(full); } catch (e) {
    throw new Error(`无法读取 disql 客户端：${full}（${String(e?.message ?? e)}）`);
  }
  if (st.isDirectory()) {
    const candidates = process.platform === 'win32'
      ? [join(full, 'disql.exe'), join(full, 'bin', 'disql.exe'), join(full, 'disql')]
      : [join(full, 'disql'), join(full, 'bin', 'disql')];
    const found = candidates.find((c) => existsSync(c) && statSync(c).isFile());
    if (!found) {
      throw new Error(`在目录 ${full} 中没有找到 disql 客户端（已尝试：${candidates.join('、')}）。请直接填写 disql.exe / disql 的完整路径。`);
    }
    full = found;
  } else {
    if (!st.isFile()) throw new Error(`disql 客户端路径不是文件：${full}`);
    if (process.platform !== 'win32') {
      try { accessSync(full, constants.X_OK); } catch {
        throw new Error(`disql 客户端没有可执行权限：${full}，请执行 chmod +x 或检查插件配置路径。`);
      }
    }
  }
  return full;
}

function quoteCredentialPart(value, isPassword) {
  const s = String(value ?? '');
  // 简单用户名/密码保持原样；包含特殊字符（@ / " 空格 # 等）时按 DIsql 规则用双引号包裹，内部双引号翻倍
  if (s.length > 0 && /^[A-Za-z0-9_]+$/.test(s)) return s;
  return `"${s.replace(/"/g, '""')}"`;
}

export function normalizeSchemaName(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (!/^[A-Za-z0-9_$\u4e00-\u9fff#]{1,128}$/.test(s)) {
    throw new Error('schema 不合法：只能包含字母、数字、下划线、$、# 和中文，长度不超过 128，不能带引号或空格');
  }
  return s;
}

function normalizeObjectName(raw, label = 'table') {
  const s = String(raw ?? '').trim();
  if (!s) throw new Error(`缺少 ${label}`);
  if (!/^[A-Za-z0-9_$\u4e00-\u9fff#]{1,128}$/.test(s)) {
    throw new Error(`${label} 不合法：只能包含字母、数字、下划线、$、# 和中文，长度不超过 128；带特殊字符的对象请用 dm_query 查询数据字典`);
  }
  return s;
}

function escapeSqlLiteral(s) {
  return String(s ?? '').replace(/'/g, "''");
}

export function validateConnectionArgs(args = {}) {
  const hostRaw = String(args?.host ?? '').trim() || String(process.env.DM_DEFAULT_HOST ?? '').trim() || DEFAULT_HOST;
  const port = clampInt(args?.port ?? process.env.DM_DEFAULT_PORT, DEFAULT_PORT, 1, 65535);
  const username = String(args?.username ?? '').trim();
  if (!username) throw new Error('缺少 username（达梦数据库用户名，例如 SYSDBA）');
  if (/[\r\n\0]/.test(username)) throw new Error('username 不能包含换行或控制字符');
  if (args?.password === undefined || args?.password === null) {
    throw new Error('缺少 password（达梦数据库密码；仅用于本次连接，不会写入插件配置）');
  }
  const password = String(args.password);
  if (/[\r\n\0]/.test(password)) throw new Error('password 不能包含换行或控制字符');
  if (!hostRaw || hostRaw.length > 255 || /[\s@/#\\,;'"`]/.test(hostRaw)) {
    throw new Error(`host 不合法：${hostRaw || '(空)'}。请填写数据库主机 IP 或主机名（IPv6 可直接填写地址）。`);
  }
  const schema = normalizeSchemaName(args?.schema);
  return { host: hostRaw, port, username, password, schema };
}

export function buildLogon(conn) {
  const user = quoteCredentialPart(conn.username, false);
  const pass = quoteCredentialPart(conn.password, true);
  let host = String(conn.host ?? '').trim();
  if (host.includes(':') && !host.startsWith('[')) host = `[${host}]`;
  return `${user}/${pass}@${host}:${conn.port}`;
}

function buildDisqlArgs(logon) {
  // -S 隐藏提示符；-L 只尝试登录一次；-C 指定客户端 UTF-8 编码（避免中文 SQL / 输出乱码）
  return ['-S', '-L', '-C', 'SET CHAR_CODE UTF8', logon];
}

/* ---------------- SQL 拆分与权限/安全检查 ---------------- */

/** 将注释、字符串和带引号标识符的内容替换为空白，只保留 SQL 语法关键字，便于安全校验 */
function maskSql(sql) {
  const s = String(sql ?? '').replace(/\r\n?/g, '\n');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (ch === '-' && next === '-') {
      while (i < s.length && s[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i = Math.min(s.length, i + 2);
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += quote;
      i++;
      while (i < s.length) {
        if (s[i] === quote) {
          if (s[i + 1] === quote) { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      out += quote;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function isBlockStatement(sql) {
  return /^(CREATE\s+(OR\s+REPLACE\s+)?(PROCEDURE|FUNCTION|TRIGGER|PACKAGE)|DECLARE\b|BEGIN\b)/i.test(String(sql ?? '').trim());
}

export function splitSqlStatements(sql) {
  const s = String(sql ?? '').replace(/\r\n?/g, '\n').trim();
  if (!s) return [];
  if (isBlockStatement(s)) {
    // 存储过程/函数/触发器/包/匿名块内部有大量分号，整段按一条语句处理，以单独一行的 / 结束
    return [s];
  }
  const out = [];
  let buf = '';
  let i = 0;
  let inS = false;
  let inD = false;
  let inLine = false;
  let inBlock = false;
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (inLine) {
      buf += ch;
      if (ch === '\n') inLine = false;
      i++;
      continue;
    }
    if (inBlock) {
      buf += ch;
      if (ch === '*' && next === '/') { buf += next; i += 2; inBlock = false; } else i++;
      continue;
    }
    if (inS) {
      buf += ch;
      if (ch === "'") {
        if (next === "'") { buf += next; i += 2; continue; }
        inS = false;
      }
      i++;
      continue;
    }
    if (inD) {
      buf += ch;
      if (ch === '"') {
        if (next === '"') { buf += next; i += 2; continue; }
        inD = false;
      }
      i++;
      continue;
    }
    if (ch === '-' && next === '-') { buf += ch + next; i += 2; inLine = true; continue; }
    if (ch === '/' && next === '*') { buf += ch + next; i += 2; inBlock = true; continue; }
    if (ch === "'") { inS = true; buf += ch; i++; continue; }
    if (ch === '"') { inD = true; buf += ch; i++; continue; }
    if (ch === ';') { out.push(buf); buf = ''; i++; continue; }
    if (ch === '/' && /(^|\n)[ \t]*$/.test(buf) && /^(?:[ \t]*\n|[ \t]*$)/.test(s.slice(i + 1))) {
      out.push(buf);
      buf = '';
      i++;
      if (s[i] === '\n') i++;
      continue;
    }
    buf += ch;
    i++;
  }
  out.push(buf);
  return out
    .map((x) => x.trim())
    .filter((x) => maskSql(x).replace(/['"]/g, '').trim().length > 0 || /^'.+'$/.test(maskSql(x).trim()));
}

function analyzeStatements(sql) {
  return splitSqlStatements(sql).map((raw) => {
    const masked = maskSql(raw);
    const m = masked.trim().match(/^([A-Za-z_][A-Za-z0-9_$]*)/);
    return { raw, masked, firstWord: (m?.[1] ?? '').toUpperCase() };
  });
}

function validateReadOnlySql(sql) {
  const stmts = analyzeStatements(sql);
  if (!stmts.length) throw new Error('sql 不能为空');
  for (let i = 0; i < stmts.length; i++) {
    const st = stmts[i];
    if (!READONLY_FIRST.has(st.firstWord)) {
      throw new Error(
        `dm_query 只允许只读查询语句（SELECT / WITH / SHOW / DESC / EXPLAIN），第 ${i + 1} 条语句检测到 ${st.firstWord || '未知语句'}。` +
        '写操作请使用 dm_execute（需在插件配置开启「允许写操作」）。',
      );
    }
    if (/\bFOR\s+UPDATE\b/i.test(st.masked)) {
      throw new Error('dm_query 不允许带 FOR UPDATE 的锁定查询；如需修改数据请使用 dm_execute。');
    }
    if (st.firstWord === 'WITH' && /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(st.masked)) {
      throw new Error('dm_query 只允许只读 CTE 查询，不允许在 WITH 中包含写操作。');
    }
  }
  return stmts;
}

function checkDangerous(st, allowDangerous) {
  if (allowDangerous) return;
  const m = st.masked.trim();
  const first = st.firstWord;
  if (first === 'DROP' || first === 'TRUNCATE') {
    throw new Error(`出于安全考虑，已拦截 ${first} 语句。确需执行请在插件配置开启「允许破坏性操作」，并先向用户确认。`);
  }
  if (/^(GRANT|REVOKE|CALL|EXEC|EXECUTE|BEGIN|DECLARE)\b/i.test(m)) {
    throw new Error('出于安全考虑，存储过程/授权等可能产生不可控副作用的语句需在插件配置开启「允许破坏性操作」后才能执行。');
  }
  if (/^ALTER\s+(SYSTEM|USER|ROLE|PROFILE|TABLESPACE|DATABASE)\b/i.test(m) || /^CREATE\s+(USER|ROLE|PROFILE|TABLESPACE|DATABASE)\b/i.test(m)) {
    throw new Error('出于安全考虑，用户/角色/表空间/系统级 DDL 需在插件配置开启「允许破坏性操作」后才能执行。');
  }
  if (/^ALTER\s+TABLE\b[\s\S]*\bDROP\b/i.test(m)) {
    throw new Error('出于安全考虑，ALTER TABLE ... DROP 需在插件配置开启「允许破坏性操作」后才能执行。');
  }
  if (first === 'WITH' && /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(m)) {
    throw new Error('出于安全考虑，WITH 子句中的数据修改语句（INSERT/UPDATE/DELETE/MERGE）需在插件配置开启「允许破坏性操作」后才能执行。');
  }
  if ((first === 'DELETE' || first === 'UPDATE') && !/\bWHERE\b/i.test(m)) {
    throw new Error(`${first} 语句必须带 WHERE 条件；如确需全表操作，请在插件配置开启「允许破坏性操作」并先向用户确认。`);
  }
}

function validateWriteSql(sql) {
  const stmts = analyzeStatements(sql);
  if (!stmts.length) throw new Error('sql 不能为空');
  const allowDangerous = envAllowDangerous();
  for (let i = 0; i < stmts.length; i++) {
    const st = stmts[i];
    const withDml = st.firstWord === 'WITH' && /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(st.masked);
    if (READONLY_FIRST.has(st.firstWord) && !withDml) {
      throw new Error(`第 ${i + 1} 条是只读查询语句（${st.firstWord}），请使用 dm_query；dm_execute 仅用于写操作或 DDL。`);
    }
    if (!EXECUTE_FIRST.has(st.firstWord)) {
      throw new Error(`第 ${i + 1} 条语句类型 ${st.firstWord || '未知'} 不在 dm_execute 支持范围内（支持 INSERT/UPDATE/DELETE/MERGE/CREATE/ALTER/DROP/TRUNCATE/COMMENT/CALL/PL-SQL 块）。`);
    }
    checkDangerous(st, allowDangerous);
  }
  return stmts;
}

function normalizeSqlScript(sql) {
  let s = String(sql ?? '').replace(/\r\n?/g, '\n').trim();
  if (!s) throw new Error('sql 不能为空');
  if (isBlockStatement(s)) {
    if (/\/\s*$/.test(s)) return s;
    s = s.replace(/;\s*$/, '');
    return `${s};\n/`;
  }
  if (/;\s*$/.test(s)) return s;
  return `${s};`;
}

/* ---------------- disql 进程执行 ---------------- */

function killProcessTree(child) {
  if (!child) return;
  try { child.kill('SIGKILL'); } catch { /* ignore */ }
  if (process.platform === 'win32' && child.pid) {
    try {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.unref?.();
    } catch { /* ignore */ }
  }
}

function buildChildEnv(disqlPath) {
  const env = { ...process.env };
  const binDir = dirname(disqlPath);
  if (process.platform === 'win32') {
    const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') || 'Path';
    env[key] = [binDir, env[key]].filter(Boolean).join(delimiter);
  } else {
    env.LD_LIBRARY_PATH = [binDir, env.LD_LIBRARY_PATH].filter(Boolean).join(delimiter);
  }
  return env;
}

function runProcess(disqlPath, args, input, timeoutMs) {
  return new Promise((resolvePromise) => {
    let settled = false;
    let child = null;
    let timer = null;
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutSize = 0;
    let stderrSize = 0;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolvePromise({
        code: result.code ?? null,
        timedOut: !!result.timedOut,
        spawnError: result.spawnError ?? null,
        stdout: decodeBuffer(Buffer.concat(stdoutChunks)),
        stderr: decodeBuffer(Buffer.concat(stderrChunks)),
        timeoutMs,
      });
    };

    try {
      child = spawn(disqlPath, args, {
        cwd: tmpdir(),
        env: buildChildEnv(disqlPath),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      finish({ spawnError: e });
      return;
    }

    child.stdout?.on('data', (chunk) => {
      if (stdoutSize >= MAX_CAPTURE_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const remain = MAX_CAPTURE_BYTES - stdoutSize;
      const slice = buf.length > remain ? buf.subarray(0, remain) : buf;
      stdoutChunks.push(slice);
      stdoutSize += slice.length;
    });
    child.stderr?.on('data', (chunk) => {
      if (stderrSize >= MAX_CAPTURE_BYTES) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const remain = MAX_CAPTURE_BYTES - stderrSize;
      const slice = buf.length > remain ? buf.subarray(0, remain) : buf;
      stderrChunks.push(slice);
      stderrSize += slice.length;
    });
    child.on('error', (e) => {
      finish({ spawnError: e });
    });
    child.on('close', (code) => {
      finish({ code });
    });

    timer = setTimeout(() => {
      const partialStdout = decodeBuffer(Buffer.concat(stdoutChunks));
      const partialStderr = decodeBuffer(Buffer.concat(stderrChunks));
      const timedOut = true;
      killProcessTree(child);
      if (settled) return;
      settled = true;
      resolvePromise({ code: null, timedOut, spawnError: null, stdout: partialStdout, stderr: partialStderr, timeoutMs });
    }, timeoutMs);

    child.stdin?.on('error', () => { /* 子进程提前退出时忽略 EPIPE */ });
    try {
      child.stdin?.end(input, 'utf8');
    } catch { /* ignore */ }
  });
}

function hasDisqlErrorLine(text) {
  const t = String(text ?? '').replace(/\r/g, '');
  const lead = '(^|\\n)[ \\t]*(?:(?:SQL>|DIsql>|disql>)[ \\t]*)?';
  return (
    new RegExp(`${lead}\\[-\\d{3,}\\]`).test(t) ||
    new RegExp(`${lead}第\\s*\\d+\\s*行附近出现错误`).test(t) ||
    new RegExp(`${lead}(?:错误|Error|ERROR)\\s*[:：]`).test(t) ||
    new RegExp(`${lead}ORA-\\d{4,}`).test(t)
  );
}

function hasConnectionErrorText(text) {
  const t = String(text ?? '').replace(/\r/g, '');
  return (
    /登录失败|连接失败|无法连接|网络通信异常|用户名或密码错误|密码错误|口令错误|创建SOCKET连接失败|Connection refused|connect timed out|Connection timed out|Login failed|invalid username|not logged in|没有登录|未登录/i.test(t) ||
    hasDisqlErrorLine(t)
  );
}

function redactText(text, conn) {
  let out = String(text ?? '');
  const pwd = String(conn?.password ?? '');
  const user = String(conn?.username ?? '');
  // 只替换连接串形态的密码，避免把查询结果里恰好与密码相同的普通文本也抹掉
  try {
    const logon = buildLogon(conn);
    out = out.split(logon).join(`${conn.username}/******@${conn.host}:${conn.port}`);
    const quotedPass = quoteCredentialPart(pwd, true);
    const userPart = quoteCredentialPart(user, false);
    const needles = [
      `${userPart}/${quotedPass}@`,
      `${user}/${pwd}@`,
    ];
    for (const needle of needles) {
      if (needle && needle.length > 2) out = out.split(needle).join(`${userPart}/******@`);
    }
  } catch { /* ignore */ }
  return out;
}

function cleanResultText(mid) {
  let text = String(mid ?? '').replace(/\r/g, '');
  const lines = text.split('\n').map((line) => {
    let l = line;
    // 去掉残留的 DIsql 提示符
    l = l.replace(/^\s*(?:SQL>|DIsql>|disql>)\s?/i, '');
    return l;
  }).filter((line) => !/^\s*(?:SET\s+(?:ECHO|FEEDBACK|HEADING|LINESHOW|PAGESIZE|NEWPAGE|TIMING|AUTOCOMMIT)\b|SELECT\s+'___SBOT_(?:BEGIN|END)___')/i.test(line));
  // 去掉首尾空行
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  // 压缩过多空行
  text = lines.join('\n').replace(/\n{4,}/g, '\n\n\n');
  if (!text.trim()) return '(执行成功，无返回结果)';
  return text.trim();
}

export async function executeDisql(conn, options = {}) {
  const sql = String(options.sql ?? '').trim();
  if (!sql) throw new Error('sql 不能为空');
  const timeoutMs = clampInt(options.timeoutMs, envTimeoutMs(), 1000, 600000);
  const maxOutput = envMaxOutputChars();
  const disqlPath = resolveDisqlPath();
  const logon = buildLogon(conn);
  const args = buildDisqlArgs(logon);
  const stamp = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`.toUpperCase();
  const beginMark = `${BEGIN_MARK}_${stamp}___`;
  const endMark = `${END_MARK}_${stamp}___`;

  const lines = [
    'SET ECHO OFF',
    'SET FEEDBACK ON',
    'SET HEADING ON',
    'SET LINESHOW OFF',
    'SET PAGESIZE 5000',
    'SET NEWPAGE NONE',
    'SET TIMING OFF',
    'SET AUTOCOMMIT OFF',
  ];
  if (conn.schema) lines.push(`SET SCHEMA ${conn.schema};`);
  lines.push('SET HEADING OFF');
  lines.push(`SELECT '${beginMark}' FROM DUAL;`);
  lines.push('SET HEADING ON');
  lines.push(normalizeSqlScript(sql));
  if (options.commit === true) lines.push('COMMIT;');
  lines.push('SET HEADING OFF');
  lines.push(`SELECT '${endMark}' FROM DUAL;`);
  // disql 退出时默认会提交事务；commit=false 时显式回滚，确保未提交的写操作不落库
  if (options.commit === false) lines.push('ROLLBACK;');
  lines.push('exit;');
  const script = `${lines.join('\n')}\n`;

  const startedAt = Date.now();
  const res = await runProcess(disqlPath, args, script, timeoutMs);
  const durationMs = Date.now() - startedAt;
  const raw = `${res.stdout ?? ''}${res.stderr ? `\n${res.stderr}` : ''}`;
  const safeRaw = redactText(raw, conn);
  const head = safeRaw.split(beginMark)[0] ?? '';
  const beginIdx = safeRaw.indexOf(beginMark);
  const endIdx = safeRaw.lastIndexOf(endMark);
  const mid = beginIdx >= 0 && endIdx > beginIdx + beginMark.length
    ? safeRaw.slice(beginIdx + beginMark.length, endIdx)
    : '';
  const tail = endIdx >= 0 ? safeRaw.slice(endIdx + endMark.length) : '';

  if (res.spawnError) {
    const msg = String(res.spawnError?.message ?? res.spawnError);
    const hint = /ENOENT|EACCES|EPERM/i.test(msg)
      ? `无法启动 disql 客户端（${disqlPath}）：${msg}。请检查插件配置的 disql 路径、文件权限，以及是否安装了达梦客户端完整组件。`
      : `启动 disql 客户端失败：${msg}`;
    throw new Error(hint);
  }
  if (res.timedOut) {
    const partial = mid ? `\n已返回的部分输出：\n${truncateText(cleanResultText(mid), Math.min(maxOutput, 3000))}` : '';
    throw new Error(`执行超时（${timeoutMs} ms），已终止 disql 进程。可通过 WHERE/LIMIT/TOP 缩小范围，或调大插件「SQL 执行超时（毫秒）」。${partial}`);
  }
  if (res.code !== 0 && res.code !== null) {
    throw new Error(`disql 进程异常退出（退出码 ${res.code}）：\n${truncateText(safeRaw.trim() || '(无输出)', 4000)}`);
  }
  if (beginIdx < 0) {
    // 没有到达 BEGIN 标记：多半是登录/连接/客户端错误
    throw new Error(`连接或登录达梦数据库失败（${conn.host}:${conn.port}，用户 ${conn.username}）：\n${truncateText(safeRaw.trim() || '(disql 没有输出)', 4000)}`);
  }
  if (endIdx < 0) {
    throw new Error(`disql 未执行完成（缺少结束标记）：\n${truncateText(safeRaw.trim(), 4000)}`);
  }
  const combinedForError = `${head}\n${mid}\n${tail}`;
  if (hasConnectionErrorText(head) || hasDisqlErrorLine(mid) || hasDisqlErrorLine(tail)) {
    const detail = hasDisqlErrorLine(mid) ? mid : combinedForError;
    throw new Error(`达梦 SQL 执行失败（${conn.host}:${conn.port}，用户 ${conn.username}）：\n${truncateText(detail.replace(/\r/g, '').trim(), 4000)}`);
  }
  const output = truncateText(cleanResultText(mid), maxOutput);
  return { output, durationMs, timeoutMs, disqlPath };
}

/* ---------------- 工具实现 ---------------- */

function resultHeader(label, conn, durationMs, extra = '') {
  const schemaPart = conn.schema ? `，模式 ${conn.schema}` : '';
  return `${label}成功（${conn.host}:${conn.port}，用户 ${conn.username}${schemaPart}，耗时 ${durationMs} ms）${extra}`;
}

function timeoutArg(args) {
  if (args?.timeoutMs === undefined || args?.timeoutMs === null || args?.timeoutMs === '') return undefined;
  const n = Number(args.timeoutMs);
  if (!Number.isFinite(n)) throw new Error('timeoutMs 必须是数字（毫秒）');
  return clampInt(n, envTimeoutMs(), 1000, 600000);
}

async function toolTestConnection(args = {}) {
  const conn = validateConnectionArgs(args);
  const r = await executeDisql(conn, {
    sql: 'SELECT USER AS CURRENT_USER FROM DUAL;',
    timeoutMs: timeoutArg(args),
    commit: false,
  });
  return `${resultHeader('连接测试', conn, r.durationMs)}\n${r.output}`;
}

async function toolQuery(args = {}) {
  const conn = validateConnectionArgs(args);
  const sql = String(args.sql ?? '').trim();
  if (!sql) throw new Error('缺少 sql（要执行的只读查询语句）');
  validateReadOnlySql(sql);
  const r = await executeDisql(conn, { sql, timeoutMs: timeoutArg(args), commit: false });
  return `${resultHeader('只读查询', conn, r.durationMs)}\n${r.output}`;
}

async function toolExecute(args = {}) {
  if (!envAllowWrite()) {
    throw new Error('插件当前未开启写操作（allowWrite=false），只能执行只读查询。请在左侧「插件」→「达梦数据库连接」→「配置」中打开「允许写操作」并保存启用，或改用 dm_query。');
  }
  const conn = validateConnectionArgs(args);
  const sql = String(args.sql ?? '').trim();
  if (!sql) throw new Error('缺少 sql（要执行的写操作或 DDL）');
  const stmts = validateWriteSql(sql);
  const commit = args.commit !== false;
  const maxOutput = envMaxOutputChars();
  const startedAt = Date.now();
  const outputs = [];
  for (let i = 0; i < stmts.length; i++) {
    try {
      const r = await executeDisql(conn, { sql: stmts[i].raw, timeoutMs: timeoutArg(args), commit });
      outputs.push(stmts.length > 1 ? `--- 第 ${i + 1} 条语句 ---\n${r.output}` : r.output);
    } catch (e) {
      if (stmts.length > 1) {
        const done = outputs.length ? `\n前 ${outputs.length} 条语句已执行：\n${outputs.join('\n')}` : '';
        throw new Error(`第 ${i + 1} 条语句执行失败：${String(e?.message ?? e)}${done}`);
      }
      throw e;
    }
  }
  const durationMs = Date.now() - startedAt;
  return `${resultHeader('写操作执行', conn, durationMs, commit ? '' : '（未提交并已回滚，commit=false）')}\n${truncateText(outputs.join('\n'), maxOutput)}`;
}

async function toolListSchemas(args = {}) {
  const conn = validateConnectionArgs({ ...args, schema: undefined });
  const sql = "SELECT NAME AS SCHEMA_NAME FROM SYSOBJECTS WHERE TYPE$ = 'SCH' ORDER BY NAME;";
  const r = await executeDisql(conn, { sql, timeoutMs: timeoutArg(args), commit: false });
  return `${resultHeader('查询模式列表', conn, r.durationMs)}\n${r.output}`;
}

async function toolListTables(args = {}) {
  const targetSchema = normalizeSchemaName(args.schema);
  const conn = validateConnectionArgs({ ...args, schema: undefined });
  const sql = targetSchema
    ? `SELECT OWNER, TABLE_NAME FROM ALL_TABLES WHERE OWNER = UPPER('${escapeSqlLiteral(targetSchema)}') ORDER BY TABLE_NAME;`
    : 'SELECT TABLE_NAME FROM USER_TABLES ORDER BY TABLE_NAME;';
  const r = await executeDisql(conn, { sql, timeoutMs: timeoutArg(args), commit: false });
  return `${resultHeader('查询表列表', conn, r.durationMs, targetSchema ? `（模式 ${targetSchema}）` : '（当前用户表）')}\n${r.output}`;
}

async function toolDescribeTable(args = {}) {
  const table = normalizeObjectName(args.table, 'table');
  const targetSchema = normalizeSchemaName(args.schema);
  const conn = validateConnectionArgs({ ...args, schema: undefined });
  const ownerCond = targetSchema
    ? `OWNER = UPPER('${escapeSqlLiteral(targetSchema)}')`
    : "OWNER = SYS_CONTEXT('USERENV','CURRENT_SCHEMA')";
  const sql =
    `SELECT COLUMN_ID, COLUMN_NAME, DATA_TYPE, DATA_LENGTH, DATA_PRECISION, DATA_SCALE, NULLABLE ` +
    `FROM ALL_TAB_COLUMNS WHERE ${ownerCond} AND TABLE_NAME = UPPER('${escapeSqlLiteral(table)}') ORDER BY COLUMN_ID;`;
  const r = await executeDisql(conn, { sql, timeoutMs: timeoutArg(args), commit: false });
  return `${resultHeader('查询表结构', conn, r.durationMs, targetSchema ? `（${targetSchema}.${table}）` : `（${table}）`)}\n${r.output}`;
}

/* ---------------- MCP 协议 ---------------- */

const CONN_PROPS = {
  host: { type: 'string', description: '达梦数据库主机 IP 或主机名（可选，不传使用插件配置的默认主机）' },
  port: { type: 'integer', description: '达梦数据库端口（可选，默认 5236）' },
  username: { type: 'string', description: '达梦数据库用户名，例如 SYSDBA 或业务用户' },
  password: { type: 'string', description: '达梦数据库密码；仅用于本次连接，不写入插件配置' },
  schema: { type: 'string', description: '模式名（可选）。dm_test_connection/dm_query/dm_execute 会登录后执行 SET SCHEMA 切换默认模式；dm_list_tables/dm_describe_table 中表示要查看的目标模式' },
  timeoutMs: { type: 'integer', description: '执行超时毫秒数（可选，默认使用插件配置，1000-600000）' },
};

const TOOLS = [
  {
    name: 'dm_test_connection',
    description: '测试本机 disql 客户端与达梦数据库的连接：使用传入的 host/port/username/password 登录并执行 SELECT USER FROM DUAL。连接或账号密码失败时返回 disql 原始错误，便于排查。操作达梦数据库前建议先调用本工具。',
    inputSchema: {
      type: 'object',
      properties: { ...CONN_PROPS },
      required: ['username', 'password'],
    },
  },
  {
    name: 'dm_query',
    description: '在达梦数据库执行只读 SQL 查询（仅允许 SELECT / WITH / SHOW / DESC / EXPLAIN，多条语句用分号分隔；禁止 FOR UPDATE 和写操作）。返回 disql 查询结果文本，过长会截断。',
    inputSchema: {
      type: 'object',
      properties: {
        ...CONN_PROPS,
        sql: { type: 'string', description: '只读 SQL 语句，例如 SELECT * FROM DMHR.EMPLOYEE WHERE ROWNUM <= 10;' },
      },
      required: ['username', 'password', 'sql'],
    },
  },
  {
    name: 'dm_execute',
    description: '在达梦数据库执行写操作或 DDL（INSERT/UPDATE/DELETE/MERGE/CREATE/ALTER/DROP/TRUNCATE/COMMENT/CALL 等）。需要插件配置开启「允许写操作」；DROP/TRUNCATE/无 WHERE 的 UPDATE/DELETE/存储过程调用等还需要开启「允许破坏性操作」。执行前请先向用户确认。',
    inputSchema: {
      type: 'object',
      properties: {
        ...CONN_PROPS,
        sql: { type: 'string', description: '要执行的写操作或 DDL；多条语句用分号分隔，会按顺序逐条执行' },
        commit: { type: 'boolean', description: '是否在每条语句后提交事务，默认 true；设为 false 时不提交并执行 ROLLBACK 回滚（DDL 在达梦中通常会自动提交，无法回滚）' },
      },
      required: ['username', 'password', 'sql'],
    },
  },
  {
    name: 'dm_list_schemas',
    description: '列出达梦数据库中的模式（SCHEMA）列表。',
    inputSchema: {
      type: 'object',
      properties: { ...CONN_PROPS },
      required: ['username', 'password'],
    },
  },
  {
    name: 'dm_list_tables',
    description: '列出达梦数据库中的用户表：不传 schema 时查询当前用户拥有的表（USER_TABLES）；传 schema 时查询该模式下的表（ALL_TABLES）。',
    inputSchema: {
      type: 'object',
      properties: { ...CONN_PROPS },
      required: ['username', 'password'],
    },
  },
  {
    name: 'dm_describe_table',
    description: '查看达梦数据库某张表的列结构（列序号、列名、类型、长度、精度、小数位、是否可空）。不传 schema 时按当前模式查询；找不到时请尝试传入 schema。',
    inputSchema: {
      type: 'object',
      properties: {
        ...CONN_PROPS,
        table: { type: 'string', description: '表名（不需要带 schema，schema 用单独参数传入）' },
      },
      required: ['username', 'password', 'table'],
    },
  },
];

export async function callTool(name, args = {}) {
  switch (name) {
    case 'dm_test_connection':
      return toolTestConnection(args);
    case 'dm_query':
      return toolQuery(args);
    case 'dm_execute':
      return toolExecute(args);
    case 'dm_list_schemas':
      return toolListSchemas(args);
    case 'dm_list_tables':
      return toolListTables(args);
    case 'dm_describe_table':
      return toolDescribeTable(args);
    default:
      throw new Error(`未知工具：${name}`);
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handleMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id');
  const method = String(msg.method ?? '');
  if (!hasId) return;
  const id = msg.id;
  try {
    if (method === 'initialize') {
      const protocolVersion = String(msg.params?.protocolVersion || '2024-11-05');
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }
    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
      return;
    }
    if (method === 'tools/call') {
      const name = String(msg.params?.name ?? '');
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      try {
        const text = await callTool(name, args);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        const text = String(e?.message ?? e);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `错误：${text}` }], isError: true } });
      }
      return;
    }
    if (method === 'resources/list') {
      send({ jsonrpc: '2.0', id, result: { resources: [] } });
      return;
    }
    if (method === 'prompts/list') {
      send({ jsonrpc: '2.0', id, result: { prompts: [] } });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
}

function startServer() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const text = line.trim();
    if (!text) return;
    let msg;
    try { msg = JSON.parse(text); } catch (e) {
      logErr(`JSON 解析失败: ${String(e?.message ?? e)}`);
      return;
    }
    if (Array.isArray(msg)) {
      for (const item of msg) void handleMessage(item);
    } else {
      void handleMessage(msg);
    }
  });
  rl.on('close', () => { process.exit(0); });
  process.on('uncaughtException', (e) => { logErr(`uncaught: ${String(e?.stack ?? e)}`); });
  process.on('unhandledRejection', (e) => { logErr(`unhandled: ${String(e?.stack ?? e)}`); });
  logErr(`ready (${SERVER_NAME} v${SERVER_VERSION})`);
}

let isMain = false;
try {
  if (process.argv[1]) isMain = pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
} catch { isMain = false; }
if (isMain) startServer();
