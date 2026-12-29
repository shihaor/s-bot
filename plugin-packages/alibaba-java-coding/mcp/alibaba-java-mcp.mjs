#!/usr/bin/env node
/**
 * S-BOT 阿里巴巴 Java 开发规范 MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 * 工具：
 *   alibaba_java_rules：读取插件内置规约速查（按类别筛选）
 *   alibaba_java_scan ：启发式扫描 Java / SQL / MyBatis XML 常见规范问题
 * 环境变量：ALIBABA_PROJECT_DIR / ALIBABA_STRICTNESS / ALIBABA_JAVA_VERSION / ALIBABA_MAX_LINE / ALIBABA_INCLUDE_SQL
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const SERVER_NAME = 'sbot-alibaba-java-coding';
const SERVER_VERSION = '1.0.0';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RULES_FILE = path.resolve(__dirname, '../rules/alibaba-rules.md');

const DEFAULT_STRICTNESS = normalizeStrictness(process.env.ALIBABA_STRICTNESS || 'standard');
const DEFAULT_MAX_LINE = clampInt(process.env.ALIBABA_MAX_LINE, 120, 60, 400);
const DEFAULT_INCLUDE_SQL = !/^(false|0|off|no)$/i.test(String(process.env.ALIBABA_INCLUDE_SQL ?? 'true').trim());
const SKIP_DIRS = new Set(['.git', '.idea', '.gradle', '.settings', 'node_modules', 'target', 'build', 'out', 'dist', 'bin', 'obj', 'coverage', 'logs']);
const MAX_FILES = 500;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function clampInt(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function normalizeStrictness(v) {
  const s = String(v ?? '').trim().toLowerCase();
  if (s === 'mandatory' || s === 'strict') return 'mandatory';
  if (s === 'all' || s === 'full') return 'all';
  return 'standard';
}

function logErr(msg) {
  try { process.stderr.write(`[alibaba-java-mcp] ${msg}\n`); } catch { /* ignore */ }
}

function severityAllowed(sev, strictness) {
  if (strictness === 'mandatory') return sev === '强制';
  if (strictness === 'standard') return sev === '强制' || sev === '推荐';
  return true;
}

function loadRules() {
  try { return fs.readFileSync(RULES_FILE, 'utf8'); } catch { return ''; }
}

function queryRules(category) {
  const all = loadRules();
  if (!all) throw new Error('插件内置规则文件不存在：rules/alibaba-rules.md');
  const cat = String(category ?? '').trim();
  if (!cat) return all.length > 16000 ? `${all.slice(0, 16000)}\n…（内容较长，已截断；可传入 category 按类别查询）` : all;
  const aliases = [];
  const lower = cat.toLowerCase();
  if (/命名|name/.test(lower)) aliases.push('命名');
  if (/常量|魔法|constant/.test(lower)) aliases.push('常量');
  if (/格式|缩进|format/.test(lower)) aliases.push('代码格式');
  if (/oop|面向对象|对象/.test(lower)) aliases.push('OOP');
  if (/日期|时间|date|time/.test(lower)) aliases.push('日期');
  if (/集合|collection|list|map/.test(lower)) aliases.push('集合');
  if (/并发|线程|锁|concurren/.test(lower)) aliases.push('并发');
  if (/控制|语句|if|switch|loop/.test(lower)) aliases.push('控制');
  if (/注释|文档|comment/.test(lower)) aliases.push('注释');
  if (/异常|日志|exception|log/.test(lower)) aliases.push('异常');
  if (/测试|单测|test/.test(lower)) aliases.push('单元测试');
  if (/安全|security|xss|注入/.test(lower)) aliases.push('安全');
  if (/sql|mysql|数据库|mybatis|索引/.test(lower)) aliases.push('MySQL');
  if (/工程|结构|分层|架构/.test(lower)) aliases.push('工程结构');
  if (/评审|review/.test(lower)) aliases.push('评审');
  const sections = all.split(/^##\s+/m).slice(1).map((part) => {
    const idx = part.indexOf('\n');
    return { title: idx >= 0 ? part.slice(0, idx).trim() : part.trim(), body: idx >= 0 ? part.slice(idx + 1).trim() : '' };
  });
  const keys = aliases.length ? aliases : [cat];
  const hits = sections.filter((s) => keys.some((k) => s.title.toLowerCase().includes(k.toLowerCase())));
  if (hits.length) {
    return hits.map((s) => `## ${s.title}\n\n${s.body}`).join('\n\n').slice(0, 16000);
  }
  return `没有找到类别「${cat}」对应的章节；可用类别：${sections.map((s) => s.title).join('、')}。\n\n${all.slice(0, 12000)}`;
}

function walkFiles(root, includeSql) {
  const out = [];
  const stat = fs.statSync(root);
  const pushFile = (full) => {
    const ext = path.extname(full).toLowerCase();
    if (ext === '.java' || (includeSql && (ext === '.sql' || ext === '.xml'))) {
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.size <= MAX_FILE_BYTES) out.push(full);
      } catch { /* ignore */ }
    }
  };
  if (stat.isFile()) {
    pushFile(root);
    return out;
  }
  const walk = (dir) => {
    if (out.length >= MAX_FILES) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= MAX_FILES) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(full);
      } else if (entry.isFile()) {
        pushFile(full);
      }
    }
  };
  walk(root);
  return out;
}

function lineComment(line, isSqlLike) {
  const t = line.trim();
  if (!t) return true;
  if (isSqlLike) return t.startsWith('--') || t.startsWith('<!--');
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

function scanJavaFile(file, root, maxLineLength) {
  const issues = [];
  let content = '';
  try { content = fs.readFileSync(file, 'utf8'); } catch { return issues; }
  const lines = content.split(/\r?\n/);
  const rel = path.relative(root, file) || path.basename(file);
  const add = (lineNo, severity, category, rule, message, suggestion) => {
    issues.push({ file: rel, line: lineNo, column: 0, severity, category, rule, message, suggestion });
  };
  let threadLocalLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    const trimmed = raw.trim();
    if (lineComment(raw, false)) continue;

    if (/^[ \t]*\t/.test(raw)) {
      add(lineNo, '强制', '代码格式', '缩进', '使用了 Tab 缩进', '改用 4 个空格缩进');
    }
    if (raw.length > maxLineLength && !trimmed.startsWith('import ') && !trimmed.startsWith('package ')) {
      add(lineNo, '推荐', '代码格式', '行宽', `单行长度 ${raw.length} 超过 ${maxLineLength} 字符`, '按运算符或方法参数合理换行');
    }
    let m = trimmed.match(/^package\s+([\w.]+)\s*;/);
    if (m && (/[A-Z]/.test(m[1]) || m[1].includes('_'))) {
      add(lineNo, '强制', '命名风格', '包名', `包名「${m[1]}」包含大写或下划线`, '包名全部使用小写字母、点分隔');
    }
    // 类/接口/枚举/record 命名
    const classRe = /\b(?:class|interface|enum|record)\s+([A-Za-z_$][\w$]*)/g;
    while ((m = classRe.exec(trimmed))) {
      const name = m[1];
      if (!/^[A-Z][A-Za-z0-9]*$/.test(name)) {
        add(lineNo, '强制', '命名风格', '类命名', `类型名「${name}」不符合 UpperCamelCase`, '类型名使用大驼峰、不含下划线/美元符');
      }
      const before = trimmed.slice(Math.max(0, m.index - 20), m.index);
      if (/\babstract\s+$/.test(before) && !/^(Abstract|Base)/.test(name)) {
        add(lineNo, '推荐', '命名风格', '抽象类命名', `抽象类「${name}」未以 Abstract/Base 开头`, '抽象类以 Abstract 或 Base 开头');
      }
    }
    // 静态常量命名
    const constRe = /\bstatic\s+final\s+[\w<>\[\], ?@.]+\s+([A-Za-z_$][\w$]*)\s*=/g;
    while ((m = constRe.exec(trimmed))) {
      const name = m[1];
      if (!/^[A-Z][A-Z0-9_]*$/.test(name)) {
        add(lineNo, '强制', '常量', '常量命名', `常量「${name}」不符合 UPPER_SNAKE_CASE`, '静态常量名全部大写、下划线分隔');
      }
    }
    if (/\bnew\s+BigDecimal\s*\(\s*-?\d+\.\d+/.test(trimmed)) {
      add(lineNo, '强制', 'OOP 规约', 'BigDecimal 构造', '使用 double/float 字面量构造 BigDecimal 会精度丢失', '使用 new BigDecimal("0.1") 或 BigDecimal.valueOf(...)');
    }
    if (/\bnew\s+SimpleDateFormat\s*\(/.test(trimmed)) {
      add(lineNo, '推荐', '日期时间', 'SimpleDateFormat', 'SimpleDateFormat 线程不安全', '优先使用 DateTimeFormatter；或在方法内局部创建且不共享');
    }
    if (/\bExecutors\s*\.\s*(newFixedThreadPool|newCachedThreadPool|newSingleThreadExecutor|newScheduledThreadPool)\s*\(/.test(trimmed)) {
      add(lineNo, '强制', '并发处理', '线程池创建', '禁止使用 Executors 创建线程池（存在无界队列/OOM 风险）', '使用 ThreadPoolExecutor 并指定有界队列、线程命名工厂与拒绝策略');
    }
    if (/\.\s*printStackTrace\s*\(/.test(trimmed)) {
      add(lineNo, '强制', '异常与日志', 'printStackTrace', '生产代码禁止 printStackTrace', '使用 SLF4J 记录日志并传入异常对象');
    }
    if (/\bSystem\s*\.\s*(out|err)\s*\.\s*print/.test(trimmed)) {
      add(lineNo, '强制', '异常与日志', 'System.out', '生产代码禁止 System.out/System.err 输出', '使用 SLF4J 日志');
    }
    if (/(?:^|\s)(?:log|logger)\s*\.\s*(?:trace|debug|info|warn|error)\s*\(\s*"[^"]*"\s*\+/.test(trimmed)) {
      add(lineNo, '推荐', '异常与日志', '日志占位符', '日志使用字符串拼接', '使用 SLF4J 占位符 logger.info("id={}", id)');
    }
    if (/catch\s*\([^)]*\)\s*\{\s*\}/.test(trimmed)) {
      add(lineNo, '强制', '异常与日志', '空 catch', '捕获异常后空吞，未处理也未记录', '至少记录日志或转换抛出，避免静默失败');
    }
    if (/\b(?:private|protected|public)\s+boolean\s+(is[A-Z][A-Za-z0-9_]*)\b/.test(trimmed)) {
      add(lineNo, '推荐', '命名风格', '布尔字段 is 前缀', 'POJO 布尔字段使用 is 前缀可能导致序列化/映射问题', 'POJO 布尔字段去掉 is 前缀，数据库映射单独显式配置');
    }
    if (/\bThreadLocal\s*</.test(trimmed) && !threadLocalLine) threadLocalLine = lineNo;
    if (/\$\.(?:out|err)\.|\.printStackTrace\(/.test(trimmed)) { /* already covered */ }
  }
  // 多行空 catch（catch 与 } 不在同一行）
  const emptyCatchRe = /catch\s*\([^)]*\)\s*\{\s*\}/g;
  let catchMatch;
  while ((catchMatch = emptyCatchRe.exec(content))) {
    const lineNo = content.slice(0, catchMatch.index).split(/\r?\n/).length;
    if (!issues.some((it) => it.line === lineNo && it.rule === '空 catch')) {
      add(lineNo, '强制', '异常与日志', '空 catch', '捕获异常后空吞，未处理也未记录', '至少记录日志或转换抛出，避免静默失败');
    }
  }
  if (threadLocalLine && !/\.remove\s*\(\s*\)/.test(content)) {
    issues.push({
      file: rel, line: threadLocalLine, column: 0, severity: '推荐', category: '并发处理', rule: 'ThreadLocal remove',
      message: '文件使用了 ThreadLocal 但未发现 remove() 调用', suggestion: '在 finally 中调用 threadLocal.remove() 防止内存泄漏/脏数据',
    });
  }
  return issues;
}

function scanSqlLikeFile(file, root, isXml) {
  const issues = [];
  let content = '';
  try { content = fs.readFileSync(file, 'utf8'); } catch { return issues; }
  const rel = path.relative(root, file) || path.basename(file);
  const lines = content.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const lineNo = i + 1;
    if (lineComment(raw, true)) continue;
    if (/select\s+\*/i.test(raw)) {
      issues.push({ file: rel, line: lineNo, column: 0, severity: '强制', category: 'MySQL 数据库规约', rule: '禁止 select *', message: 'SQL 使用 SELECT *', suggestion: '明确列出需要查询的字段，避免不必要的传输与索引失效' });
    }
    if (isXml && /\$\{[^}]+\}/.test(raw)) {
      issues.push({ file: rel, line: lineNo, column: 0, severity: '推荐', category: 'MySQL 数据库规约', rule: 'MyBatis ${} 注入风险', message: 'MyBatis XML 使用 ${} 拼接（存在 SQL 注入风险）', suggestion: '优先使用 #{} 参数化；排序字段等必须做白名单校验' });
    }
    if (!isXml && /\$\{[^}]+\}/.test(raw)) {
      issues.push({ file: rel, line: lineNo, column: 0, severity: '推荐', category: 'MySQL 数据库规约', rule: 'MyBatis ${} 注入风险', message: 'SQL 使用 ${} 拼接（存在 SQL 注入风险）', suggestion: '使用 #{} 或 PreparedStatement 参数化；无法参数化时做白名单校验' });
    }
  }
  return issues;
}

function scanProject(opts) {
  const rawRoot = String(opts?.path ?? '').trim() || String(process.env.ALIBABA_PROJECT_DIR ?? '').trim();
  if (!rawRoot) throw new Error('未指定扫描路径：请传入 path，或在插件配置中填写「默认项目目录」');
  const root = path.resolve(rawRoot);
  if (!fs.existsSync(root)) throw new Error(`扫描路径不存在：${root}`);
  const strictness = normalizeStrictness(opts?.strictness || DEFAULT_STRICTNESS);
  const includeSql = opts?.includeSql === undefined ? DEFAULT_INCLUDE_SQL : opts.includeSql === true || String(opts.includeSql) === 'true';
  const maxLine = clampInt(process.env.ALIBABA_MAX_LINE, 120, 60, 400);
  const files = walkFiles(root, includeSql);
  const allIssues = [];
  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (ext === '.java') allIssues.push(...scanJavaFile(file, root, maxLine));
    else if (includeSql) allIssues.push(...scanSqlLikeFile(file, root, ext === '.xml'));
    if (allIssues.length > 2000) break;
  }
  const issues = allIssues.filter((it) => severityAllowed(it.severity, strictness));
  issues.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.severity.localeCompare(b.severity));
  const counts = { mandatory: 0, recommend: 0, reference: 0 };
  for (const it of issues) {
    if (it.severity === '强制') counts.mandatory += 1;
    else if (it.severity === '推荐') counts.recommend += 1;
    else counts.reference += 1;
  }
  const label = strictness === 'mandatory' ? '仅强制' : strictness === 'all' ? '全部（含参考）' : '强制+推荐';
  const lines = [];
  lines.push(`阿里巴巴 Java 规范扫描`);
  lines.push(`扫描路径：${root}`);
  lines.push(`严格级别：${label} · 扫描文件数：${files.length}（上限 ${MAX_FILES}，超出请指定更小目录）`);
  lines.push(`发现问题：${issues.length} 个（强制 ${counts.mandatory} / 推荐 ${counts.recommend} / 参考 ${counts.reference}）`);
  if (!issues.length) {
    lines.push('');
    lines.push('未发现启发式规则覆盖的常见问题。注意：扫描不能替代完整评审，请结合 alibaba_java_rules 与源码人工检查并发、事务、安全、测试与架构设计。');
    return lines.join('\n');
  }
  lines.push('');
  const maxShow = 200;
  for (let i = 0; i < Math.min(issues.length, maxShow); i++) {
    const it = issues[i];
    lines.push(`${i + 1}. [${it.severity}] ${it.file}:${it.line} · ${it.category} / ${it.rule}`);
    lines.push(`   问题：${it.message}`);
    lines.push(`   建议：${it.suggestion}`);
  }
  if (issues.length > maxShow) lines.push(`… 其余 ${issues.length - maxShow} 条未展示，请缩小扫描范围或按严格级别过滤。`);
  lines.push('');
  lines.push('提示：本工具为基于规则的启发式初筛，可能漏报或误报；请结合 alibaba_java_rules 与代码上下文人工确认，不要盲目修改。');
  return lines.join('\n');
}

const TOOLS = [
  {
    name: 'alibaba_java_rules',
    description: '查询插件内置的《阿里巴巴 Java 开发手册》规约速查清单；可传入 category 按类别筛选（命名、常量、代码格式、OOP、日期时间、集合、并发、控制语句、注释、异常日志、单元测试、安全、MySQL、工程结构、评审）。不传 category 返回全部。',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: '可选类别，例如 命名 / 并发 / 异常日志 / 集合 / MySQL / 安全 / 单元测试' },
      },
    },
  },
  {
    name: 'alibaba_java_scan',
    description: '按阿里巴巴 Java 开发规范启发式扫描目录或文件：检测 Tab 缩进、超长行、类/常量/包命名、BigDecimal(double)、SimpleDateFormat、Executors 线程池、空 catch、printStackTrace/System.out、日志字符串拼接、POJO boolean is 前缀、ThreadLocal 未 remove，以及 SQL/MyBatis 的 select * 与 ${} 拼接等常见问题。返回按强制/推荐/参考分级的问题清单（文件:行号 + 修改建议）。',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '扫描目录或文件路径；不传时使用插件配置的默认项目目录' },
        strictness: { type: 'string', enum: ['mandatory', 'standard', 'all'], description: '严格级别：mandatory 仅强制 / standard 强制+推荐 / all 全部' },
        includeSql: { type: 'boolean', description: '是否同时扫描 .sql 与 .xml（MyBatis）文件，默认使用插件配置' },
      },
    },
  },
];

async function callTool(name, args = {}) {
  if (name === 'alibaba_java_rules') return queryRules(args.category);
  if (name === 'alibaba_java_scan') return scanProject(args);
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
