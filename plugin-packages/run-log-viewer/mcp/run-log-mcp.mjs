#!/usr/bin/env node
/**
 * S-BOT 运行日志抓取 MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 * 功能：发现日志文件、读末尾日志、按关键词/正则搜索、提取 ERROR/异常堆栈并附带源码片段。
 * 环境变量：LOG_PATHS(换行分隔文件/目录) / LOG_ENCODING(auto|utf8|gbk) / LOG_TAIL_LINES / LOG_MAX_BYTES / LOG_PROJECT_DIR
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const SERVER_NAME = 'sbot-run-log-viewer';
const SERVER_VERSION = '1.0.0';
const SKIP_DIRS = new Set(['.git', '.idea', '.gradle', '.settings', 'node_modules', 'target', 'build', 'out', 'dist', 'coverage', '.svn', '.next', '.venv', 'venv']);
const DEFAULT_TAIL_LINES = clampInt(process.env.LOG_TAIL_LINES, 200, 1, 5000);
const DEFAULT_MAX_BYTES = clampInt(process.env.LOG_MAX_BYTES, 2 * 1024 * 1024, 4096, 50 * 1024 * 1024);
const CONFIG_PATHS = String(process.env.LOG_PATHS ?? '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
const CONFIG_ENCODING = String(process.env.LOG_ENCODING || 'auto').trim().toLowerCase();
const PROJECT_DIR = String(process.env.LOG_PROJECT_DIR || '').trim();
const LIB_PREFIXES = [
  'java.', 'javax.', 'sun.', 'jdk.', 'com.sun.', 'org.springframework.', 'org.apache.', 'org.hibernate.',
  'org.mybatis.', 'org.apache.ibatis.', 'com.zaxxer.', 'io.', 'reactor.', 'net.', 'org.eclipse.', 'org.junit.',
  'ch.qos.', 'org.slf4j.', 'com.fasterxml.', 'org.yaml.', 'jakarta.', 'kotlin.', 'scala.', 'groovy.',
];

function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function logErr(msg) {
  try { process.stderr.write(`[run-log-mcp] ${msg}\n`); } catch { /* ignore */ }
}

function normalizeEncoding(v) {
  const s = String(v ?? '').trim().toLowerCase().replace(/[-_]/g, '');
  if (s === 'gbk' || s === 'gb2312' || s === 'gb18030') return 'gbk';
  if (s === 'utf8') return 'utf-8';
  return 'auto';
}

function decodeBytes(buf, encoding) {
  const enc = normalizeEncoding(encoding || CONFIG_ENCODING);
  if (enc !== 'auto') {
    try { return new TextDecoder(enc).decode(buf); } catch { /* fallback */ }
  }
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* try gbk */ }
  try { return new TextDecoder('gbk').decode(buf); } catch { /* fallback utf8 */ }
  return new TextDecoder('utf-8').decode(buf);
}

function formatTime(ms) {
  try { return new Date(ms).toLocaleString('zh-CN', { hour12: false }); } catch { return String(ms); }
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '-';
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(2)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}

function expandRawPaths(pathArg) {
  const raw = String(pathArg ?? '').trim();
  const list = raw ? raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : CONFIG_PATHS;
  return list;
}

function isLogFileName(name) {
  const lower = name.toLowerCase();
  return lower.endsWith('.log') || lower.endsWith('.out') || lower === 'catalina.out';
}

function collectLogFiles(dir, out) {
  if (out.length >= 120) return;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (out.length >= 120) break;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectLogFiles(full, out);
    } else if (entry.isFile() && isLogFileName(entry.name)) {
      try {
        const st = fs.statSync(full);
        out.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      } catch { /* ignore */ }
    }
  }
}

function resolveCandidates(pathArg) {
  const raws = expandRawPaths(pathArg);
  const seen = new Set();
  const out = [];
  for (const raw of raws) {
    const full = path.resolve(raw);
    if (!fs.existsSync(full)) continue;
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (st.isFile()) {
      if (!seen.has(full)) {
        seen.add(full);
        out.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    } else if (st.isDirectory()) {
      const files = [];
      collectLogFiles(full, files);
      for (const f of files) {
        if (!seen.has(f.path)) { seen.add(f.path); out.push(f); }
      }
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

function pickLogFile(pathArg) {
  const candidates = resolveCandidates(pathArg);
  if (!candidates.length) {
    const rawList = expandRawPaths(pathArg);
    if (!rawList.length) {
      throw new Error('未配置日志路径。请到插件配置「日志路径」填写日志文件或日志目录（如 D:\\project\\logs 或 D:\\project\\logs\\app.log），或在工具调用时传入 path。Spring Boot 需配置 logging.file.name，IDEA 可勾选「保存控制台输出到文件」，Tomcat 通常在 CATALINA_BASE/logs。');
    }
    throw new Error(`没有找到日志文件（检查路径是否存在且为 .log / .out 文件或包含日志的目录）：${rawList.join('、')}`);
  }
  return candidates[0];
}

function readTail(file, maxBytes = DEFAULT_MAX_BYTES) {
  const st = fs.statSync(file);
  const start = Math.max(0, st.size - maxBytes);
  const length = st.size - start;
  const buf = Buffer.alloc(length);
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    if (length > 0) fs.readSync(fd, buf, 0, length, start);
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  let text = decodeBytes(buf, CONFIG_ENCODING);
  if (start > 0) {
    const nl = text.indexOf('\n');
    if (nl >= 0) text = text.slice(nl + 1);
  }
  return {
    path: file,
    size: st.size,
    mtimeMs: st.mtimeMs,
    truncated: start > 0,
    text,
    lines: text.split(/\r?\n/),
  };
}

function parseToolPath(opts) {
  const p = opts?.path ?? opts?.file ?? opts?.dir;
  return p === undefined || p === null ? '' : String(p);
}

function toolLogFiles(args) {
  const candidates = resolveCandidates(parseToolPath(args));
  if (!candidates.length) {
    return [
      '没有发现可用的日志文件。',
      '请检查：',
      '1. 插件配置的「日志路径」是否为日志文件或日志目录；',
      '2. Spring Boot 是否配置了 logging.file.name；IDEA 运行配置是否勾选「保存控制台输出到文件」；Tomcat 日志通常在 CATALINA_BASE/logs；',
      '3. 也可以在调用工具时传 path 参数直接指定日志文件或目录。',
    ].join('\n');
  }
  const lines = [`可用日志文件（共 ${candidates.length} 个，按最近修改排序）：`];
  candidates.slice(0, 40).forEach((f, i) => {
    lines.push(`${i + 1}. ${f.path}`);
    lines.push(`   大小 ${formatBytes(f.size)} · 修改时间 ${formatTime(f.mtimeMs)}`);
  });
  if (candidates.length > 40) lines.push(`… 其余 ${candidates.length - 40} 个未展示`);
  return lines.join('\n');
}

function filterLines(lines, args) {
  const level = String(args?.level ?? '').trim().toUpperCase();
  const keyword = String(args?.keyword ?? '').trim().toLowerCase();
  let out = lines;
  if (level) {
    const levelRe = level === 'ERROR' ? /\b(ERROR|FATAL)\b/i : new RegExp(`\\b${level.replace(/[^A-Z]/g, '')}\\b`, 'i');
    out = out.filter((l) => levelRe.test(l));
  }
  if (keyword) out = out.filter((l) => l.toLowerCase().includes(keyword));
  return out;
}

function toolLogTail(args) {
  const picked = pickLogFile(parseToolPath(args));
  const linesCount = clampInt(args?.lines, DEFAULT_TAIL_LINES, 1, 5000);
  const tail = readTail(picked.path, clampInt(args?.maxBytes, DEFAULT_MAX_BYTES, 4096, 50 * 1024 * 1024));
  let lines = tail.lines;
  if (lines.length && lines[lines.length - 1] === '') lines = lines.slice(0, -1);
  const filtered = filterLines(lines, args);
  const selected = filtered.slice(-linesCount);
  const header = [
    `日志文件：${tail.path}`,
    `大小：${formatBytes(tail.size)} · 修改时间：${formatTime(tail.mtimeMs)}${tail.truncated ? ` · 仅读取末尾 ${formatBytes(DEFAULT_MAX_BYTES)} 并已截断` : ''}`,
    `读取末 ${lines.length} 行${filtered.length !== lines.length ? `，过滤后 ${filtered.length} 行` : ''}，展示最后 ${selected.length} 行：`,
  ];
  if (!selected.length) {
    header.push('（没有符合过滤条件的日志行）');
    return header.join('\n');
  }
  return `${header.join('\n')}\n\n${selected.join('\n')}`;
}

function toolLogSearch(args) {
  const pattern = String(args?.pattern ?? args?.keyword ?? '').trim();
  if (!pattern) throw new Error('pattern 不能为空（支持普通关键词或正则）');
  const flags = args?.ignoreCase === false ? 'g' : 'gi';
  let re;
  try { re = new RegExp(pattern, flags); } catch (e) { throw new Error(`正则表达式不合法：${String(e?.message ?? e)}`); }
  const picked = pickLogFile(parseToolPath(args));
  const tail = readTail(picked.path, clampInt(args?.maxBytes, DEFAULT_MAX_BYTES, 4096, 50 * 1024 * 1024));
  const lines = tail.lines.length && tail.lines[tail.lines.length - 1] === '' ? tail.lines.slice(0, -1) : tail.lines;
  const context = clampInt(args?.contextLines, 0, 0, 10);
  const maxResults = clampInt(args?.maxResults, 50, 1, 300);
  const shownRanges = [];
  const out = [];
  let matchCount = 0;
  for (let i = 0; i < lines.length && matchCount < maxResults; i++) {
    re.lastIndex = 0;
    if (!re.test(lines[i])) continue;
    matchCount += 1;
    const from = Math.max(0, i - context);
    const to = Math.min(lines.length - 1, i + context);
    out.push(`--- 匹配 ${matchCount}：第 ${i + 1} 行 ---`);
    for (let j = from; j <= to; j++) out.push(`${j === i ? '>' : ' '} ${j + 1}: ${lines[j]}`);
    shownRanges.push([from, to]);
  }
  const header = [
    `日志文件：${tail.path}`,
    `大小：${formatBytes(tail.size)} · 修改时间：${formatTime(tail.mtimeMs)}`,
    `扫描末 ${lines.length} 行，匹配 ${matchCount} 处${matchCount >= maxResults ? '（达到上限）' : ''}：`,
  ];
  if (!matchCount) return `${header.join('\n')}\n\n没有找到匹配「${pattern}」的日志。可尝试更短关键词、忽略大小写或读取更多日志（maxBytes）。`;
  return `${header.join('\n')}\n\n${out.join('\n')}`;
}

function isErrorStartLine(line) {
  if (typeof line !== 'string') return false;
  const t = line.trim();
  if (!t) return false;
  if (/^\s+at\s/.test(line)) return false;
  if (/^Caused by:|^Suppressed:|^\.\.\.\s+\d+\s+more/.test(t)) return false;
  return /(^|\s)(ERROR|FATAL)(\s|:|$)/.test(line)
    || /\[(error|fatal)\]/i.test(line)
    || /\b[A-Za-z_$][\w$]*(Exception|Error)\b/.test(line)
    || /Exception\s*:/.test(line)
    || /Caused by:/.test(line)
    || /(严重|错误)[:：]/.test(line);
}

function isStackContinuation(line, nextLine) {
  if (typeof line !== 'string') return false;
  const t = line.trim();
  if (!t) return true;
  if (/^\s+at\s/.test(line)) return true;
  if (/^Caused by:|^Suppressed:|^\.\.\.\s+\d+\s+more/.test(t)) return true;
  if (/^[a-zA-Z_$][\w.$]*(Exception|Error)\b/.test(t)) return true;
  if (/^[a-zA-Z_$][\w.$]*(Exception|Error)\s*:/.test(t)) return true;
  // 堆栈中的异常消息续行（下一行可能是 at / Caused by）
  if (nextLine && /^\s+at\s|^Caused by:/.test(nextLine.trim()) && !/^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(t) && !/\b(INFO|WARN|DEBUG|TRACE)\b/.test(t)) return true;
  return false;
}

function extractErrorBlocks(lines) {
  const blocks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isErrorStartLine(lines[i])) continue;
    let end = i;
    let j = i + 1;
    while (j < lines.length && j - i < 80) {
      const nextNext = lines[j + 1] ?? '';
      if (isStackContinuation(lines[j], isErrorStartLine(lines[j + 1]) ? '' : nextNext)) {
        end = j;
        j += 1;
        // 空行后若还有 at/Caused by 继续纳入
        continue;
      }
      break;
    }
    blocks.push({ start: i, end });
    i = end;
  }
  return blocks;
}

function extractStackFrames(content) {
  const frames = [];
  const seen = new Set();
  const re = /^\s*at\s+([\w.$]+)\.([\w$<>]+)\(([^():]+)(?::(\d+))?\)/gm;
  let m;
  while ((m = re.exec(content))) {
    const cls = m[1];
    const method = m[2];
    const file = m[3];
    const line = m[4] ? Number(m[4]) : 0;
    if (!/\.java$/i.test(file)) continue;
    if (LIB_PREFIXES.some((p) => cls.startsWith(p))) continue;
    if (cls.includes('$$') || cls.includes('CGLIB') || cls.includes('$Proxy')) continue;
    const key = `${cls}.${method}:${file}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    frames.push({ cls, method, file, line });
    if (frames.length >= 8) break;
  }
  return frames;
}

function findProjectRoot(logFile) {
  if (PROJECT_DIR && fs.existsSync(PROJECT_DIR)) return path.resolve(PROJECT_DIR);
  let dir = path.dirname(path.resolve(logFile));
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'pom.xml')) || fs.existsSync(path.join(dir, 'build.gradle')) || fs.existsSync(path.join(dir, 'build.gradle.kts')) || fs.existsSync(path.join(dir, '.git'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return '';
}

function indexJavaSources(projectDir) {
  const map = new Map();
  const walk = (dir, depth) => {
    if (depth > 8 || map.size >= 8000) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (map.size >= 8000) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.java$/i.test(entry.name)) {
        if (!map.has(entry.name)) map.set(entry.name, []);
        map.get(entry.name).push(full);
      }
    }
  };
  walk(projectDir, 0);
  return map;
}

function pickSourceByFrame(frame, map) {
  const candidates = map.get(frame.file) ?? [];
  if (!candidates.length) return '';
  const pkgPath = frame.cls.includes('.') ? frame.cls.slice(0, frame.cls.lastIndexOf('.')).replace(/\./g, '/') : '';
  if (pkgPath) {
    const preferred = candidates.find((p) => p.replace(/\\/g, '/').includes(`/${pkgPath}/`));
    if (preferred) return preferred;
  }
  return candidates.sort((a, b) => a.length - b.length)[0] ?? '';
}

function readSourceSnippet(file, line) {
  if (!line || line < 1) return '';
  let content = '';
  try { content = fs.readFileSync(file, 'utf8'); } catch { return ''; }
  const lines = content.split(/\r?\n/);
  if (!lines.length) return '';
  const from = Math.max(0, line - 9);
  const to = Math.min(lines.length - 1, line + 9);
  const out = [];
  for (let i = from; i <= to; i++) {
    out.push(`${i === line - 1 ? '>' : ' '} ${String(i + 1).padStart(4, ' ')} | ${lines[i]}`.slice(0, 400));
  }
  return out.join('\n');
}

function toolLogErrors(args) {
  const picked = pickLogFile(parseToolPath(args));
  const linesCount = clampInt(args?.lines, Math.max(DEFAULT_TAIL_LINES, 800), 50, 5000);
  const tail = readTail(picked.path, clampInt(args?.maxBytes, DEFAULT_MAX_BYTES, 4096, 50 * 1024 * 1024));
  const lines = tail.lines.length && tail.lines[tail.lines.length - 1] === '' ? tail.lines.slice(0, -1) : tail.lines;
  const recent = lines.slice(-linesCount);
  const base = Math.max(0, lines.length - recent.length);
  const blocks = extractErrorBlocks(recent);
  const includeSource = args?.includeSource !== false;
  const out = [
    `日志文件：${picked.path}`,
    `大小：${formatBytes(tail.size)} · 修改时间：${formatTime(tail.mtimeMs)} · 检查末尾 ${recent.length} 行`,
  ];
  if (!blocks.length) {
    out.push('', '最近日志中没有发现 ERROR / FATAL / Exception 关键字或异常堆栈。');
    out.push('可尝试：调用 log_tail 查看全部最新日志，或用 log_search 搜索接口路径 / traceId / 关键词；如果是启动日志，确认日志文件是否正确且应用已运行过。');
    return out.join('\n');
  }
  const shownBlocks = blocks.slice(-8);
  out.push(`发现 ${blocks.length} 个错误/异常块，展示最近 ${shownBlocks.length} 个：`);
  const maxTotalLines = 260;
  let printedLines = 0;
  for (let bi = 0; bi < shownBlocks.length; bi++) {
    const b = shownBlocks[bi];
    out.push('', `===== 错误块 ${bi + 1}（日志尾部第 ${base + b.start + 1}~${base + b.end + 1} 行）=====`);
    for (let j = b.start; j <= b.end; j++) {
      if (printedLines >= maxTotalLines) { out.push('…（错误日志较长，已截断；可用 log_search 或 log_tail 查看完整上下文）'); break; }
      out.push(recent[j]);
      printedLines += 1;
    }
    if (printedLines >= maxTotalLines) break;
  }

  const errorText = shownBlocks.map((b) => recent.slice(b.start, b.end + 1).join('\n')).join('\n');
  const frames = extractStackFrames(errorText);
  if (frames.length) {
    out.push('', '代码定位（来自堆栈）：');
    frames.forEach((f, i) => {
      out.push(`${i + 1}. ${f.cls}.${f.method}(${f.file}${f.line ? `:${f.line}` : ''})`);
    });
  } else {
    out.push('', '未能从堆栈中提取到业务代码行（可能没有异常堆栈，或异常被包装/裁剪）。');
  }

  if (includeSource) {
    const root = findProjectRoot(picked.path);
    if (!root) {
      out.push('', '未配置项目源码目录且无法从日志路径推断项目根目录（pom.xml / build.gradle / .git）。可在插件配置「项目源码目录」填写项目路径，或由智能体直接用文件工具读取上述源码位置。');
    } else if (frames.length) {
      const index = indexJavaSources(root);
      let budget = 120;
      const snippets = [];
      for (const f of frames.slice(0, 4)) {
        const file = pickSourceByFrame(f, index);
        if (!file) continue;
        const snippet = readSourceSnippet(file, f.line);
        if (!snippet) continue;
        const sLines = snippet.split('\n');
        const take = sLines.slice(0, Math.max(0, budget));
        if (!take.length) break;
        budget -= take.length;
        snippets.push(`--- ${f.cls}.${f.method} → ${file}:${f.line} ---\n${take.join('\n')}`);
      }
      out.push('', `项目源码目录：${root}`);
      if (snippets.length) {
        out.push('相关源码片段（异常堆栈 ±8 行）：', '', snippets.join('\n\n'));
      } else {
        out.push('未能在项目源码目录中找到对应 .java 文件（可确认源码路径/包名，或让智能体用文件工具读取源码）。');
      }
    }
  }
  return out.join('\n');
}

const TOOLS = [
  {
    name: 'log_files',
    description: '列出可用日志文件（按最近修改时间排序）。可传入路径（文件或目录）临时覆盖插件配置的日志路径。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '可选：日志文件或目录路径；不传时使用插件配置的「日志路径」' },
      },
    },
  },
  {
    name: 'log_tail',
    description: '读取最新日志行（默认取最近修改的日志文件末尾，支持编码自动识别与最大字节限制）。可按 level（ERROR/WARN/INFO 等）或 keyword 过滤。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '可选：日志文件或目录路径；不传时使用插件配置' },
        lines: { type: 'integer', description: '读取末尾行数，默认使用插件配置（通常 200）' },
        level: { type: 'string', description: '可选：只保留包含指定级别的行，如 ERROR / WARN / INFO' },
        keyword: { type: 'string', description: '可选：只保留包含该关键词的行（不区分大小写）' },
        maxBytes: { type: 'integer', description: '可选：最多读取日志末尾字节数，默认 2MB' },
      },
    },
  },
  {
    name: 'log_search',
    description: '在日志末尾按关键词或正则搜索，返回匹配行号与上下文；适合按 traceId、订单号、接口路径、异常类名、类名搜索。',
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: '搜索关键词或正则表达式（必填）' },
        path: { type: 'string', description: '可选：日志文件或目录路径' },
        ignoreCase: { type: 'boolean', description: '是否忽略大小写，默认 true' },
        contextLines: { type: 'integer', description: '每条匹配返回前后上下文行数，默认 0，最大 10' },
        maxResults: { type: 'integer', description: '最多返回匹配数，默认 50，最大 300' },
        maxBytes: { type: 'integer', description: '可选：最多读取日志末尾字节数，默认 2MB' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'log_errors',
    description: '提取最新日志里的 ERROR / FATAL / Exception / Caused by 异常块和堆栈，自动解析业务代码堆栈（类.方法(文件:行号)），并尝试读取项目源码对应行附近片段，便于直接分析报错和修改代码。建议先调用本工具。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '可选：日志文件或目录路径' },
        lines: { type: 'integer', description: '检查末尾多少行，默认 800（至少 50，最大 5000）' },
        includeSource: { type: 'boolean', description: '是否附带堆栈对应的项目源码片段，默认 true' },
        maxBytes: { type: 'integer', description: '可选：最多读取日志末尾字节数，默认 2MB' },
      },
    },
  },
];

async function callTool(name, args = {}) {
  if (name === 'log_files') return toolLogFiles(args);
  if (name === 'log_tail') return toolLogTail(args);
  if (name === 'log_search') return toolLogSearch(args);
  if (name === 'log_errors') return toolLogErrors(args);
  throw new Error(`未知工具：${name}`);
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
      send({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: String(msg.params?.protocolVersion || '2024-11-05'),
          capabilities: { tools: {} },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
      });
      return;
    }
    if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
    if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }
    if (method === 'tools/call') {
      const toolName = String(msg.params?.name ?? '');
      const args = msg.params?.arguments && typeof msg.params.arguments === 'object' ? msg.params.arguments : {};
      try {
        const text = await callTool(toolName, args);
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `错误：${String(e?.message ?? e)}` }], isError: true } });
      }
      return;
    }
    if (method === 'resources/list') { send({ jsonrpc: '2.0', id, result: { resources: [] } }); return; }
    if (method === 'prompts/list') { send({ jsonrpc: '2.0', id, result: { prompts: [] } }); return; }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e?.message ?? e) } });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const text = line.trim();
  if (!text) return;
  let msg;
  try { msg = JSON.parse(text); } catch (e) { logErr(`JSON parse error: ${String(e?.message ?? e)}`); return; }
  if (Array.isArray(msg)) { for (const item of msg) void handleMessage(item); }
  else void handleMessage(msg);
});
rl.on('close', () => { process.exit(0); });
process.on('uncaughtException', (e) => { logErr(`uncaught: ${String(e?.stack ?? e)}`); });
process.on('unhandledRejection', (e) => { logErr(`unhandled: ${String(e?.stack ?? e)}`); });
logErr(`ready (${SERVER_NAME} v${SERVER_VERSION})`);
