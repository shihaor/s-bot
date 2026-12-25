import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getSettings } from './repo.js';

/**
 * JMeter 压测工具（MCP）：S-BOT 不内置 JMeter，只内置 MCP。
 * 用户在设置里配置本地 JMeter 地址（jmeter.bat / JMETER_HOME）后，执行引擎获得：
 *   - jmeter_status：检测 JMeter 是否可用与版本
 *   - jmeter_build_plan：把结构化测试方案生成标准 .jmx（接口顺序、变量提取、断言、CSV 参数化）
 *   - jmeter_run_test：非 GUI 后台异步执行压测（立即返回 job_id）
 *   - jmeter_run_status：查询进度 / 完成后的完整压测报告
 *   - jmeter_stop_test：中途停止压测
 *   - jmeter_analyze_jtl：分析已有 JTL 结果（支持 SLA 阈值判定与报告文件输出）
 *   - jmeter_list_results / jmeter_list_jobs：查看结果与任务列表
 */

const dataDir = resolve(process.env.SBOT_DATA_DIR ?? dirname(process.env.SBOT_DB ?? './data/sbot.db'));

const JMETER_MCP_SOURCE = String.raw`import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';

const IS_WIN = process.platform === 'win32';
const RESULT_DIR = String(process.env.SBOT_JMETER_RESULT_DIR || join(process.cwd(), 'jmeter-results'));
const DOLLAR = String.fromCharCode(36);

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function jvar(name) { return DOLLAR + '{' + name + '}'; }
function jprop(key, def) { return DOLLAR + '{__P(' + key + ', ' + def + ')}'; }
function xmlEsc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function escCell(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').slice(0, 140);
}
function round(n, d) {
  const m = Math.pow(10, d == null ? 1 : d);
  return Math.round((Number(n) || 0) * m) / m;
}
function stampNow() {
  const d = new Date();
  const p = function (n) { return String(n).padStart(2, '0'); };
  return String(d.getFullYear()) + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function expandEnv(input) {
  let s = String(input || '').trim().replace(/^"|"$/g, '');
  s = s.replace(/%([^%]+)%/g, function (_, k) { return process.env[k] || ''; });
  s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function (_, k) { return process.env[k] || ''; });
  return s;
}

function jmeterEnv() {
  const env = Object.assign({}, process.env);
  const javaHome = expandEnv(process.env.SBOT_JMETER_JAVA_HOME || '');
  if (javaHome && existsSync(javaHome)) {
    env.JAVA_HOME = javaHome;
    const sep = IS_WIN ? ';' : ':';
    env.PATH = join(javaHome, 'bin') + sep + (env.PATH || env.Path || '');
  }
  return env;
}

function resolveJmeter() {
  const raw = expandEnv(process.env.SBOT_JMETER_PATH || '');
  if (!raw) throw new Error('还没有配置 JMeter 地址：请先在 S-BOT「设置 → 压测（JMeter MCP）」填写 jmeter.bat 完整路径或 JMETER_HOME 目录');
  const cands = [];
  if (existsSync(raw)) {
    const st = statSync(raw);
    if (st.isFile()) return raw;
    if (st.isDirectory()) {
      cands.push(join(raw, 'bin', IS_WIN ? 'jmeter.bat' : 'jmeter'));
      if (IS_WIN) cands.push(join(raw, 'bin', 'jmeter.cmd'));
      cands.push(join(raw, IS_WIN ? 'jmeter.bat' : 'jmeter'));
    }
  } else if (!/[\\/]/.test(raw)) {
    return raw;
  } else {
    cands.push(raw);
  }
  for (let i = 0; i < cands.length; i++) {
    try { if (existsSync(cands[i]) && statSync(cands[i]).isFile()) return cands[i]; } catch (e) {}
  }
  throw new Error('找不到 JMeter 可执行文件：' + raw + '（请填写 jmeter.bat 完整路径或 JMETER_HOME 目录）');
}

function quoteWinArg(a) {
  const s = String(a);
  if (!s || !/[\s"&<>|^()]/.test(s)) return s;
  return '"' + s.replace(/"/g, '\\"') + '"';
}

function buildSpawn(bin, args, opts) {
  if (IS_WIN && /\.(bat|cmd)$/i.test(bin)) {
    const line = '"' + bin + '" ' + args.map(quoteWinArg).join(' ');
    return { command: 'cmd.exe', args: ['/d', '/s', '/c', '"' + line + '"'], extra: { windowsVerbatimArguments: true } };
  }
  return { command: bin, args: args, extra: {} };
}

function killTree(pid) {
  try {
    if (!pid) return;
    if (IS_WIN) spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
    else process.kill(pid, 'SIGKILL');
  } catch (e) {}
}

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}

function readLogTail(path, max) {
  try {
    if (!path || !existsSync(path)) return '';
    const st = statSync(path);
    if (!st.size) return '';
    const size = Math.min(st.size, max || 1500);
    const buf = readFileSync(path);
    return buf.slice(Math.max(0, buf.length - size)).toString('utf8').trim();
  } catch (e) { return ''; }
}
function jobLogTail(job, max) {
  const main = readLogTail(job && job.logPath, max || 1200);
  const con = readLogTail(job && job.consoleLogPath, max || 1200);
  if (main && con) return (con + '\n--- jmeter.log ---\n' + main).trim();
  return main || con || '';
}

/* ---------- JTL 解析与统计 ---------- */

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') {
      q = true;
    } else if (c === ',') {
      row.push(cur); cur = '';
    } else if (c === '\r') {
      /* skip */
    } else if (c === '\n') {
      row.push(cur); cur = ''; rows.push(row); row = [];
    } else {
      cur += c;
    }
  }
  if (cur.length || row.length) { row.push(cur); rows.push(row); }
  return rows;
}

function decodeXml(s) {
  return String(s || '').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function parseJtl(file) {
  const raw = readFileSync(file);
  const text = (/\.gz$/i.test(file) ? gunzipSync(raw) : raw).toString('utf8').replace(/^\uFEFF/, '');
  const samples = [];
  if (text.trimStart().startsWith('<')) {
    const re = /<(?:httpSample|sample)\b([^>]*?)\/?>/g;
    let m;
    while ((m = re.exec(text))) {
      const attrs = {};
      const attrRe = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
      let a;
      while ((a = attrRe.exec(m[1]))) attrs[a[1]] = decodeXml(a[2]);
      const elapsed = Number(attrs.t != null ? attrs.t : (attrs.elapsed != null ? attrs.elapsed : 0)) || 0;
      const sRaw = String(attrs.s != null ? attrs.s : (attrs.success != null ? attrs.success : '')).toLowerCase();
      samples.push({
        ts: Number(attrs.ts != null ? attrs.ts : (attrs.timeStamp || 0)) || 0,
        elapsed: elapsed,
        label: String(attrs.lb != null ? attrs.lb : (attrs.label || attrs.name || '(unknown)')),
        code: String(attrs.rc != null ? attrs.rc : (attrs.responseCode || '')),
        message: String(attrs.rm != null ? attrs.rm : (attrs.responseMessage || '')),
        success: sRaw === 'true' || sRaw === '1',
        failMessage: String(attrs.fm != null ? attrs.fm : (attrs.failureMessage || '')),
        bytes: Number(attrs.by != null ? attrs.by : (attrs.bytes || 0)) || 0,
      });
    }
    return samples;
  }
  const rows = parseCsvRows(text);
  if (!rows.length) return samples;
  let start = 0;
  let header = rows[0].map(function (h) { return String(h).trim(); });
  if (!/timeStamp|elapsed|label/i.test(rows[0].join(','))) {
    header = ['timeStamp','elapsed','label','responseCode','responseMessage','threadName','dataType','success','failureMessage','bytes','sentBytes','grpThreads','allThreads','URL','Latency','IdleTime','Connect'];
  } else {
    start = 1;
  }
  function idx(name) {
    const low = name.toLowerCase();
    for (let i = 0; i < header.length; i++) if (header[i].toLowerCase() === low) return i;
    return -1;
  }
  const iTs = idx('timeStamp'), iEl = idx('elapsed'), iLb = idx('label'), iRc = idx('responseCode'), iRm = idx('responseMessage'), iSu = idx('success'), iFm = idx('failureMessage'), iBy = idx('bytes');
  for (let r = start; r < rows.length; r++) {
    const cols = rows[r];
    if (!cols || cols.length < 3) continue;
    const get = function (k) { return k >= 0 && cols[k] != null ? cols[k] : ''; };
    const suc = String(get(iSu)).trim().toLowerCase();
    samples.push({
      ts: Number(get(iTs)) || 0,
      elapsed: Number(get(iEl)) || 0,
      label: String(get(iLb) || '(unknown)'),
      code: String(get(iRc) || ''),
      message: String(get(iRm) || ''),
      success: suc === 'true',
      failMessage: String(get(iFm) || ''),
      bytes: Number(get(iBy)) || 0,
    });
  }
  return samples;
}

function sortedNums(arr) {
  return arr.slice().sort(function (a, b) { return a - b; });
}
function pct(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
  return sorted[i];
}

function thresholdSection(thresholds, overall, labels) {
  if (!thresholds || typeof thresholds !== 'object') return '';
  const rows = [];
  function addRule(name, targetText, actual, pass) {
    rows.push('| ' + escCell(name) + ' | ' + escCell(targetText) + ' | ' + escCell(actual) + ' | ' + (pass ? '✅ 通过' : '❌ 未通过') + ' |');
  }
  if (thresholds.errorRatePctMax != null) {
    const lim = Number(thresholds.errorRatePctMax);
    addRule('整体错误率', '<= ' + lim + '%', round(overall.errorRatePct, 2) + '%', overall.errorRatePct <= lim);
  }
  if (thresholds.avgMsMax != null) {
    const lim = Number(thresholds.avgMsMax);
    addRule('平均响应时间', '<= ' + lim + ' ms', round(overall.avg, 1) + ' ms', overall.avg <= lim);
  }
  if (thresholds.p95MsMax != null) {
    const lim = Number(thresholds.p95MsMax);
    addRule('P95 响应时间', '<= ' + lim + ' ms', round(overall.p95, 1) + ' ms', overall.p95 <= lim);
  }
  if (thresholds.p99MsMax != null) {
    const lim = Number(thresholds.p99MsMax);
    addRule('P99 响应时间', '<= ' + lim + ' ms', round(overall.p99, 1) + ' ms', overall.p99 <= lim);
  }
  if (thresholds.tpsMin != null) {
    const lim = Number(thresholds.tpsMin);
    addRule('吞吐量 TPS', '>= ' + lim, round(overall.tps, 2), overall.tps >= lim);
  }
  const perApi = Array.isArray(thresholds.perApi) ? thresholds.perApi : [];
  for (let i = 0; i < perApi.length; i++) {
    const rule = perApi[i] || {};
    const label = String(rule.label || rule.match || '').trim();
    if (!label) continue;
    let g = labels.get(label);
    if (!g) {
      labels.forEach(function (v, k) { if (!g && String(k).indexOf(label) >= 0) g = v; });
    }
    if (!g) {
      rows.push('| 接口「' + escCell(label) + '」 | 阈值检查 | 未找到该接口样本 | ❌ 未通过 |');
      continue;
    }
    const s = sortedNums(g.els);
    if (rule.errorRatePctMax != null) {
      const lim = Number(rule.errorRatePctMax);
      const er = g.count ? g.fail / g.count * 100 : 0;
      addRule('接口 ' + g.label + ' 错误率', '<= ' + lim + '%', round(er, 2) + '%', er <= lim);
    }
    if (rule.avgMsMax != null) {
      const lim = Number(rule.avgMsMax);
      const av = g.sum / g.count;
      addRule('接口 ' + g.label + ' 平均耗时', '<= ' + lim + ' ms', round(av, 1) + ' ms', av <= lim);
    }
    if (rule.p95MsMax != null) {
      const lim = Number(rule.p95MsMax);
      const p95 = pct(s, 95);
      addRule('接口 ' + g.label + ' P95', '<= ' + lim + ' ms', round(p95, 1) + ' ms', p95 <= lim);
    }
    if (rule.p99MsMax != null) {
      const lim = Number(rule.p99MsMax);
      const p99 = pct(s, 99);
      addRule('接口 ' + g.label + ' P99', '<= ' + lim + ' ms', round(p99, 1) + ' ms', p99 <= lim);
    }
  }
  if (!rows.length) return '';
  const allPass = rows.every(function (r) { return r.indexOf('✅') >= 0; });
  const lines = [];
  lines.push('### SLA 达标判定');
  lines.push('');
  lines.push('**结论：' + (allPass ? '✅ 全部达标' : '❌ 存在未达标项') + '**');
  lines.push('');
  lines.push('| 指标 | 目标 | 实际 | 结果 |');
  lines.push('|---|---|---|---|');
  for (let i = 0; i < rows.length; i++) lines.push(rows[i]);
  lines.push('');
  return lines.join('\n');
}

function analyzeSamples(samples, file, topN, thresholds, notice) {
  const n = samples.length;
  if (!n) return '没有解析到有效样本记录，请确认 JTL 文件内容。';
  let ok = 0, fail = 0, sum = 0, bytesSum = 0;
  const elapsed = [];
  let minTs = Infinity, maxEnd = 0;
  const labels = new Map();
  const errors = new Map();
  const perSec = new Map();
  for (let i = 0; i < n; i++) {
    const s = samples[i];
    elapsed.push(s.elapsed);
    sum += s.elapsed;
    bytesSum += s.bytes || 0;
    if (s.success) ok++; else fail++;
    if (s.ts > 0) {
      if (s.ts < minTs) minTs = s.ts;
      const end = s.ts + s.elapsed;
      if (end > maxEnd) maxEnd = end;
      const sec = Math.floor(s.ts / 1000);
      perSec.set(sec, (perSec.get(sec) || 0) + 1);
    }
    let g = labels.get(s.label);
    if (!g) {
      g = { label: s.label, count: 0, ok: 0, fail: 0, sum: 0, max: 0, els: [] };
      labels.set(s.label, g);
    }
    g.count++; g.ok += s.success ? 1 : 0; g.fail += s.success ? 0 : 1; g.sum += s.elapsed; g.els.push(s.elapsed);
    if (s.elapsed > g.max) g.max = s.elapsed;
    if (!s.success) {
      const codeKey = (s.code || '无响应码') + (s.message ? ' ' + s.message.slice(0, 80) : '');
      errors.set('响应/错误：' + codeKey, (errors.get('响应/错误：' + codeKey) || 0) + 1);
      const fm = (s.failMessage || codeKey).slice(0, 180);
      errors.set('失败信息：' + fm, (errors.get('失败信息：' + fm) || 0) + 1);
    }
  }
  const sorted = sortedNums(elapsed);
  const avg = sum / n;
  const durationSec = minTs !== Infinity && maxEnd > minTs ? (maxEnd - minTs) / 1000 : 0;
  const tps = durationSec > 0 ? n / durationSec : 0;
  let peakSec = 0, peakTps = 0;
  perSec.forEach(function (v, sec) {
    if (v > peakTps) { peakTps = v; peakSec = sec; }
  });
  const overall = {
    n: n, ok: ok, fail: fail,
    errorRatePct: n ? fail / n * 100 : 0,
    avg: avg,
    p50: pct(sorted, 50), p90: pct(sorted, 90), p95: pct(sorted, 95), p99: pct(sorted, 99),
    min: sorted[0], max: sorted[n - 1],
    tps: tps,
  };
  const lines = [];
  lines.push('## JMeter 压测结果分析');
  lines.push('');
  if (notice) { lines.push('> ' + notice); lines.push(''); }
  lines.push('文件：' + file + ' · 样本数：' + n + (durationSec > 0 ? (' · 持续时间：' + round(durationSec, 1) + 's') : ''));
  lines.push('');
  lines.push('### 总览');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('|---|---|');
  lines.push('| 总请求数 | ' + n + ' |');
  lines.push('| 成功 / 失败 | ' + ok + ' / ' + fail + '（成功率 ' + round(n ? ok / n * 100 : 0, 2) + '%，错误率 ' + round(overall.errorRatePct, 2) + '%） |');
  lines.push('| 吞吐量 TPS | ' + round(tps, 2) + (peakTps ? ('（峰值 ' + peakTps + ' req/s @ ' + new Date(peakSec * 1000).toLocaleTimeString('zh-CN', { hour12: false }) + '）') : '') + ' |');
  lines.push('| 平均响应时间 | ' + round(avg, 1) + ' ms |');
  lines.push('| 最小 / 最大响应时间 | ' + round(overall.min, 1) + ' / ' + round(overall.max, 1) + ' ms |');
  lines.push('| P50 / P90 / P95 / P99 | ' + [50, 90, 95, 99].map(function (p) { return round(pct(sorted, p), 1); }).join(' / ') + ' ms |');
  lines.push('| 平均响应大小 | ' + round(bytesSum / n, 0) + ' B |');
  lines.push('');
  const sla = thresholdSection(thresholds, overall, labels);
  if (sla) lines.push(sla);
  const labelList = [];
  labels.forEach(function (g) { labelList.push(g); });
  labelList.sort(function (a, b) { return (b.sum / b.count) - (a.sum / a.count); });
  const limit = Math.max(1, Math.min(50, Number(topN) || 20));
  const shown = labelList.slice(0, Math.min(30, limit));
  lines.push('### 接口明细（按平均响应时间倒序，共 ' + labelList.length + ' 个接口' + (labelList.length > shown.length ? '，显示前 ' + shown.length + ' 个' : '') + '）');
  lines.push('');
  lines.push('| 接口 | 请求数 | 成功率 | 平均(ms) | P90 | P95 | P99 | 最大(ms) |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  for (let i = 0; i < shown.length; i++) {
    const g = shown[i];
    const s = sortedNums(g.els);
    lines.push('| ' + escCell(g.label) + ' | ' + g.count + ' | ' + round(g.ok / g.count * 100, 1) + '% | ' + round(g.sum / g.count, 1) + ' | ' + round(pct(s, 90), 1) + ' | ' + round(pct(s, 95), 1) + ' | ' + round(pct(s, 99), 1) + ' | ' + round(g.max, 1) + ' |');
  }
  lines.push('');
  if (fail > 0) {
    lines.push('### 错误汇总');
    lines.push('');
    lines.push('| 错误 / 响应码 | 次数 |');
    lines.push('|---|---:|');
    const errList = [];
    errors.forEach(function (v, k) { errList.push([k, v]); });
    errList.sort(function (a, b) { return b[1] - a[1]; });
    for (let i = 0; i < Math.min(12, errList.length); i++) lines.push('| ' + escCell(errList[i][0]) + ' | ' + errList[i][1] + ' |');
    lines.push('');
  } else {
    lines.push('所有请求均成功，无错误。');
    lines.push('');
  }
  return lines.join('\n');
}

/* ---------- 生成 JMX 测试计划 ---------- */

function normalizeBase(plan) {
  let protocol = String(plan.protocol || '').trim();
  let host = String(plan.host || '').trim();
  let port = String(plan.port || '').trim();
  let basePath = String(plan.basePath || '').trim().replace(/\/+$/, '');
  const baseUrl = String(plan.baseUrl || '').trim();
  if (baseUrl) {
    let u;
    try { u = new URL(baseUrl); } catch (e) { throw new Error('baseUrl 不合法：' + baseUrl); }
    protocol = u.protocol.replace(':', '');
    host = u.hostname;
    port = u.port || (protocol === 'https' ? '443' : '80');
    basePath = (u.pathname || '').replace(/\/+$/, '');
  }
  if (!protocol || !host) throw new Error('缺少 baseUrl（如 http://127.0.0.1:8080）或 protocol/host/port');
  if (!port) port = protocol === 'https' ? '443' : '80';
  return { protocol: protocol, host: host, port: String(port), basePath: basePath };
}

const VAR_TOKEN_RE = new RegExp('(' + DOLLAR + '\\{[^}]+\\})', 'g');
function encodeQueryValue(v) {
  return String(v).split(VAR_TOKEN_RE).map(function (part) {
    if (!part) return '';
    if (part.charAt(0) === DOLLAR && part.charAt(1) === '{') return part;
    return encodeURIComponent(part);
  }).join('');
}
function buildPath(stepPath, basePath, query) {
  let p = String(stepPath || '/').trim();
  if (/^https?:\/\//i.test(p)) {
    const u = new URL(p);
    p = u.pathname + u.search;
  }
  if (!p) p = '/';
  if (p.charAt(0) !== '/') p = '/' + p;
  let full = basePath ? basePath + p : p;
  if (query && typeof query === 'object') {
    const parts = [];
    const keys = Object.keys(query);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = query[k];
      if (v === undefined || v === null) continue;
      parts.push(encodeURIComponent(k) + '=' + encodeQueryValue(v));
    }
    if (parts.length) full += (full.indexOf('?') >= 0 ? '&' : '?') + parts.join('&');
  }
  return full;
}
function hasHeader(headers, name) {
  if (!headers || typeof headers !== 'object') return false;
  const low = name.toLowerCase();
  return Object.keys(headers).some(function (k) { return k.toLowerCase() === low; });
}
function headerManagerXml(name, headers) {
  const keys = Object.keys(headers || {});
  if (!keys.length) return '';
  const lines = [];
  lines.push('<HeaderManager guiclass="HeaderPanel" testclass="HeaderManager" testname="' + xmlEsc(name) + '" enabled="true">');
  lines.push('  <collectionProp name="HeaderManager.headers">');
  for (let i = 0; i < keys.length; i++) {
    lines.push('    <elementProp name="" elementType="Header"><stringProp name="Header.name">' + xmlEsc(keys[i]) + '</stringProp><stringProp name="Header.value">' + xmlEsc(headers[keys[i]]) + '</stringProp></elementProp>');
  }
  lines.push('  </collectionProp>');
  lines.push('</HeaderManager>');
  return lines.join('\n');
}
function extractorXml(ex) {
  const name = String(ex.name || ex.variable || '').trim();
  const expr = String(ex.expr || ex.expression || '').trim();
  if (!name || !expr) throw new Error('extract 需要 name（变量名）和 expr（提取表达式）');
  const type = String(ex.type || 'json').toLowerCase();
  const def = ex.defaultValue != null ? String(ex.defaultValue) : '';
  if (type === 'regex') {
    const lines = [];
    lines.push('<RegexExtractor guiclass="RegexExtractorGui" testclass="RegexExtractor" testname="Extract ' + xmlEsc(name) + '" enabled="true">');
    lines.push('  <stringProp name="RegexExtractor.useHeaders">false</stringProp>');
    lines.push('  <stringProp name="RegexExtractor.refname">' + xmlEsc(name) + '</stringProp>');
    lines.push('  <stringProp name="RegexExtractor.regex">' + xmlEsc(expr) + '</stringProp>');
    lines.push('  <stringProp name="RegexExtractor.template">' + xmlEsc(ex.template || '$1$') + '</stringProp>');
    lines.push('  <stringProp name="RegexExtractor.default">' + xmlEsc(def) + '</stringProp>');
    lines.push('  <stringProp name="RegexExtractor.match_number">' + xmlEsc(ex.matchNumber != null ? ex.matchNumber : '1') + '</stringProp>');
    lines.push('</RegexExtractor>');
    return lines.join('\n');
  }
  const lines = [];
  lines.push('<JSONPostProcessor guiclass="JSONPostProcessorGui" testclass="JSONPostProcessor" testname="Extract ' + xmlEsc(name) + '" enabled="true">');
  lines.push('  <stringProp name="JSONPostProcessor.referenceNames">' + xmlEsc(name) + '</stringProp>');
  lines.push('  <stringProp name="JSONPostProcessor.jsonPathExprs">' + xmlEsc(expr) + '</stringProp>');
  lines.push('  <stringProp name="JSONPostProcessor.match_numbers">' + xmlEsc(ex.matchNumber != null ? ex.matchNumber : '1') + '</stringProp>');
  lines.push('  <stringProp name="JSONPostProcessor.defaultValues">' + xmlEsc(def) + '</stringProp>');
  lines.push('  <stringProp name="JSONPostProcessor.compute_concat">false</stringProp>');
  lines.push('</JSONPostProcessor>');
  return lines.join('\n');
}
function assertionXml(a) {
  const type = String(a.type || '').toLowerCase();
  const value = a.value != null ? String(a.value) : '';
  if (type === 'status' || type === 'statuscode') {
    const lines = [];
    lines.push('<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="Assert status ' + xmlEsc(value) + '" enabled="true">');
    lines.push('  <collectionProp name="Asserion.test_strings"><stringProp name="assert_code">' + xmlEsc(value || '200') + '</stringProp></collectionProp>');
    lines.push('  <stringProp name="Assertion.custom_message">' + xmlEsc(a.message || '') + '</stringProp>');
    lines.push('  <stringProp name="Assertion.test_field">Assertion.response_code</stringProp>');
    lines.push('  <boolProp name="Assertion.assume_success">false</boolProp>');
    lines.push('  <intProp name="Assertion.test_type">8</intProp>');
    lines.push('</ResponseAssertion>');
    return lines.join('\n');
  }
  if (type === 'contains') {
    const lines = [];
    lines.push('<ResponseAssertion guiclass="AssertionGui" testclass="ResponseAssertion" testname="Assert contains" enabled="true">');
    lines.push('  <collectionProp name="Asserion.test_strings"><stringProp name="assert_contains">' + xmlEsc(value) + '</stringProp></collectionProp>');
    lines.push('  <stringProp name="Assertion.custom_message">' + xmlEsc(a.message || '') + '</stringProp>');
    lines.push('  <stringProp name="Assertion.test_field">Assertion.response_data</stringProp>');
    lines.push('  <boolProp name="Assertion.assume_success">false</boolProp>');
    lines.push('  <intProp name="Assertion.test_type">2</intProp>');
    lines.push('</ResponseAssertion>');
    return lines.join('\n');
  }
  if (type === 'jsonpath') {
    const lines = [];
    lines.push('<JSONPathAssertion guiclass="JSONPathAssertionGui" testclass="JSONPathAssertion" testname="Assert ' + xmlEsc(a.expr || '') + '" enabled="true">');
    lines.push('  <stringProp name="JSON_PATH">' + xmlEsc(a.expr || '') + '</stringProp>');
    lines.push('  <stringProp name="EXPECTED_VALUE">' + xmlEsc(value) + '</stringProp>');
    lines.push('  <boolProp name="JSONVALIDATION">' + (value !== '' ? 'true' : 'false') + '</boolProp>');
    lines.push('  <boolProp name="EXPECT_NULL">false</boolProp>');
    lines.push('  <boolProp name="INVERT">false</boolProp>');
    lines.push('  <boolProp name="ISREGEX">false</boolProp>');
    lines.push('</JSONPathAssertion>');
    return lines.join('\n');
  }
  throw new Error('不支持的断言类型：' + type + '（支持 status / contains / jsonPath）');
}

function indentBlock(text, indent) {
  return text.split('\n').map(function (l) { return indent + l; }).join('\n');
}

function stepHasHeader(step, name) {
  return hasHeader(step.headers, name);
}

function emitStep(lines, step, base, indent, globalHeaders, index) {
  if (!step || typeof step !== 'object') throw new Error('steps[' + index + '] 不是对象');
  const method = String(step.method || 'GET').toUpperCase();
  const label = String(step.name || (method + ' ' + String(step.path || '/')));
  const path = buildPath(step.path || '/', base.basePath, step.query);
  const headers = step.headers && typeof step.headers === 'object' ? Object.assign({}, step.headers) : {};
  let bodyRaw = '';
  let rawBody = false;
  let formArgs = null;
  if (step.form && typeof step.form === 'object') {
    formArgs = step.form;
    if (!hasHeader(headers, 'Content-Type') && !hasHeader(globalHeaders, 'Content-Type')) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    rawBody = false;
  } else if (step.body !== undefined && step.body !== null) {
    rawBody = true;
    if (typeof step.body === 'string') bodyRaw = step.body;
    else { bodyRaw = JSON.stringify(step.body); if (!hasHeader(headers, 'Content-Type') && !hasHeader(globalHeaders, 'Content-Type')) headers['Content-Type'] = 'application/json'; }
  }
  const once = step.once === true;
  if (once) {
    lines.push(indent + '<OnceOnlyController guiclass="OnceOnlyControllerGui" testclass="OnceOnlyController" testname="Once Only" enabled="true"/>');
    lines.push(indent + '<hashTree>');
    indent = indent + '  ';
  }
  lines.push(indent + '<HTTPSamplerProxy guiclass="HttpTestSampleGui" testclass="HTTPSamplerProxy" testname="' + xmlEsc(label) + '" enabled="true">');
  lines.push(indent + '  <elementProp name="HTTPsampler.Arguments" elementType="Arguments" guiclass="HTTPArgumentsPanel" testclass="Arguments" testname="User Defined Variables" enabled="true">');
  lines.push(indent + '    <collectionProp name="Arguments.arguments">');
  if (formArgs) {
    const fkeys = Object.keys(formArgs);
    for (let i = 0; i < fkeys.length; i++) {
      const k = fkeys[i];
      lines.push(indent + '      <elementProp name="' + xmlEsc(k) + '" elementType="HTTPArgument"><boolProp name="HTTPArgument.always_encode">true</boolProp><stringProp name="Argument.value">' + xmlEsc(formArgs[k]) + '</stringProp><stringProp name="Argument.metadata">=</stringProp><boolProp name="HTTPArgument.use_equals">true</boolProp><stringProp name="Argument.name">' + xmlEsc(k) + '</stringProp></elementProp>');
    }
  } else if (rawBody) {
    lines.push(indent + '      <elementProp name="" elementType="HTTPArgument"><boolProp name="HTTPArgument.always_encode">false</boolProp><stringProp name="Argument.value">' + xmlEsc(bodyRaw) + '</stringProp><stringProp name="Argument.metadata">=</stringProp></elementProp>');
  }
  lines.push(indent + '    </collectionProp>');
  lines.push(indent + '  </elementProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.domain">' + xmlEsc(jprop('targetHost', base.host)) + '</stringProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.port">' + xmlEsc(jprop('targetPort', base.port)) + '</stringProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.protocol">' + xmlEsc(jprop('targetProtocol', base.protocol)) + '</stringProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.contentEncoding">UTF-8</stringProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.path">' + xmlEsc(path) + '</stringProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.method">' + xmlEsc(method) + '</stringProp>');
  lines.push(indent + '  <boolProp name="HTTPSampler.follow_redirects">' + (step.followRedirects === true ? 'true' : 'false') + '</boolProp>');
  lines.push(indent + '  <boolProp name="HTTPSampler.auto_redirects">false</boolProp>');
  lines.push(indent + '  <boolProp name="HTTPSampler.use_keepalive">true</boolProp>');
  lines.push(indent + '  <boolProp name="HTTPSampler.DO_MULTIPART_POST">false</boolProp>');
  lines.push(indent + '  <boolProp name="HTTPSampler.postBodyRaw">' + (rawBody ? 'true' : 'false') + '</boolProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.connect_timeout">' + xmlEsc(step.connectTimeoutMs != null ? step.connectTimeoutMs : 10000) + '</stringProp>');
  lines.push(indent + '  <stringProp name="HTTPSampler.response_timeout">' + xmlEsc(step.responseTimeoutMs != null ? step.responseTimeoutMs : 30000) + '</stringProp>');
  lines.push(indent + '</HTTPSamplerProxy>');
  lines.push(indent + '<hashTree>');
  const childIndent = indent + '  ';
  if (Object.keys(headers).length) {
    lines.push(indentBlock(headerManagerXml('HTTP Header Manager', headers), childIndent));
    lines.push(childIndent + '<hashTree/>');
  }
  const extracts = Array.isArray(step.extract) ? step.extract : [];
  for (let i = 0; i < extracts.length; i++) {
    lines.push(indentBlock(extractorXml(extracts[i]), childIndent));
    lines.push(childIndent + '<hashTree/>');
  }
  const asserts = Array.isArray(step.assertions) ? step.assertions : [];
  for (let i = 0; i < asserts.length; i++) {
    lines.push(indentBlock(assertionXml(asserts[i]), childIndent));
    lines.push(childIndent + '<hashTree/>');
  }
  if (step.delayMs != null && Number(step.delayMs) > 0) {
    lines.push(childIndent + '<ConstantTimer guiclass="ConstantTimerGui" testclass="ConstantTimer" testname="Constant Timer" enabled="true">');
    lines.push(childIndent + '  <stringProp name="ConstantTimer.delay">' + xmlEsc(Number(step.delayMs)) + '</stringProp>');
    lines.push(childIndent + '</ConstantTimer>');
    lines.push(childIndent + '<hashTree/>');
  }
  lines.push(indent + '</hashTree>');
  if (once) {
    lines.push(indent.slice(0, -2) + '</hashTree>');
  }
}

function buildJmx(plan, jmxPath) {
  if (!plan || typeof plan !== 'object') throw new Error('plan 不能为空');
  const name = String(plan.name || 'S-BOT JMeter Plan');
  const base = normalizeBase(plan);
  const threads = Math.max(1, Math.min(100000, Math.round(Number(plan.threads) || 10)));
  const rampUp = Math.max(0, Number(plan.rampUp == null ? 1 : plan.rampUp) || 0);
  const durationSec = Math.max(0, Number(plan.durationSec) || 0);
  const loopsRaw = plan.loops === undefined || plan.loops === null ? (durationSec > 0 ? -1 : 1) : Math.round(Number(plan.loops));
  const loops = loopsRaw === -1 ? -1 : Math.max(1, loopsRaw || 1);
  const useScheduler = durationSec > 0;
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  if (!steps.length) throw new Error('steps 不能为空：至少提供一个接口步骤');
  if (steps.length > 100) throw new Error('steps 不能超过 100 个');
  const globalHeaders = plan.headers && typeof plan.headers === 'object' ? plan.headers : {};
  const vars = plan.variables && typeof plan.variables === 'object' ? plan.variables : {};
  const csv = plan.csv && typeof plan.csv === 'object' ? plan.csv : null;
  if (csv && !csv.path) throw new Error('csv.path 不能为空');
  const lines = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push('<jmeterTestPlan version="1.2" properties="5.0" jmeter="5.6.3">');
  lines.push('  <hashTree>');
  lines.push('    <TestPlan guiclass="TestPlanGui" testclass="TestPlan" testname="' + xmlEsc(name) + '" enabled="true">');
  lines.push('      <stringProp name="TestPlan.comments">' + xmlEsc(String(plan.comments || 'Generated by S-BOT JMeter MCP')) + '</stringProp>');
  lines.push('      <boolProp name="TestPlan.functional_mode">false</boolProp>');
  lines.push('      <boolProp name="TestPlan.serialize_threadgroups">true</boolProp>');
  lines.push('      <elementProp name="TestPlan.user_defined_variables" elementType="Arguments" guiclass="ArgumentsPanel" testclass="Arguments" testname="User Defined Variables" enabled="true">');
  lines.push('        <collectionProp name="Arguments.arguments">');
  const vkeys = Object.keys(vars);
  for (let i = 0; i < vkeys.length; i++) {
    const k = vkeys[i];
    lines.push('          <elementProp name="' + xmlEsc(k) + '" elementType="Argument"><stringProp name="Argument.name">' + xmlEsc(k) + '</stringProp><stringProp name="Argument.value">' + xmlEsc(vars[k]) + '</stringProp><stringProp name="Argument.metadata">=</stringProp></elementProp>');
  }
  lines.push('        </collectionProp>');
  lines.push('      </elementProp>');
  lines.push('      <stringProp name="TestPlan.user_define_classpath"></stringProp>');
  lines.push('    </TestPlan>');
  lines.push('    <hashTree>');
  lines.push('      <CookieManager guiclass="CookiePanel" testclass="CookieManager" testname="HTTP Cookie Manager" enabled="true">');
  lines.push('        <collectionProp name="CookieManager.cookies"/>');
  lines.push('        <boolProp name="CookieManager.clearEachIteration">false</boolProp>');
  lines.push('        <boolProp name="CookieManager.controlledByThreadGroup">false</boolProp>');
  lines.push('      </CookieManager>');
  lines.push('      <hashTree/>');
  if (Object.keys(globalHeaders).length) {
    lines.push(indentBlock(headerManagerXml('Global HTTP Header Manager', globalHeaders), '      '));
    lines.push('      <hashTree/>');
  }
  if (csv) {
    const varNames = Array.isArray(csv.variableNames) ? csv.variableNames.join(',') : String(csv.variableNames || '');
    lines.push('      <CSVDataSet guiclass="TestBeanGUI" testclass="CSVDataSet" testname="CSV Data Set Config" enabled="true">');
    lines.push('        <stringProp name="filename">' + xmlEsc(csv.path) + '</stringProp>');
    lines.push('        <stringProp name="fileEncoding">' + xmlEsc(csv.encoding || 'UTF-8') + '</stringProp>');
    lines.push('        <stringProp name="variableNames">' + xmlEsc(varNames) + '</stringProp>');
    lines.push('        <stringProp name="delimiter">' + xmlEsc(csv.delimiter || ',') + '</stringProp>');
    lines.push('        <boolProp name="quotedData">' + (csv.quoted === true ? 'true' : 'false') + '</boolProp>');
    lines.push('        <boolProp name="recycle">' + (csv.recycle === false ? 'false' : 'true') + '</boolProp>');
    lines.push('        <boolProp name="stopThread">' + (csv.stopThread === true ? 'true' : 'false') + '</boolProp>');
    lines.push('        <stringProp name="shareMode">' + xmlEsc(csv.shareMode || 'shareMode.all') + '</stringProp>');
    lines.push('      </CSVDataSet>');
    lines.push('      <hashTree/>');
  }
  lines.push('      <ThreadGroup guiclass="ThreadGroupGui" testclass="ThreadGroup" testname="Thread Group" enabled="true">');
  lines.push('        <stringProp name="ThreadGroup.on_sample_error">continue</stringProp>');
  lines.push('        <elementProp name="ThreadGroup.main_controller" elementType="LoopController" guiclass="LoopControlPanel" testclass="LoopController" testname="Loop Controller" enabled="true">');
  lines.push('          <boolProp name="LoopController.continue_forever">' + (loops === -1 ? 'true' : 'false') + '</boolProp>');
  lines.push('          <stringProp name="LoopController.loops">' + xmlEsc(jprop('loops', loops)) + '</stringProp>');
  lines.push('        </elementProp>');
  lines.push('        <stringProp name="ThreadGroup.num_threads">' + xmlEsc(jprop('threads', threads)) + '</stringProp>');
  lines.push('        <stringProp name="ThreadGroup.ramp_time">' + xmlEsc(jprop('rampUp', rampUp)) + '</stringProp>');
  lines.push('        <boolProp name="ThreadGroup.scheduler">' + (useScheduler ? 'true' : 'false') + '</boolProp>');
  lines.push('        <stringProp name="ThreadGroup.duration">' + (useScheduler ? xmlEsc(jprop('duration', durationSec)) : '') + '</stringProp>');
  lines.push('        <stringProp name="ThreadGroup.delay">0</stringProp>');
  lines.push('        <boolProp name="ThreadGroup.same_user_on_next_iteration">true</boolProp>');
  lines.push('      </ThreadGroup>');
  lines.push('      <hashTree>');
  for (let i = 0; i < steps.length; i++) emitStep(lines, steps[i], base, '        ', globalHeaders, i);
  lines.push('      </hashTree>');
  lines.push('    </hashTree>');
  lines.push('  </hashTree>');
  lines.push('</jmeterTestPlan>');
  const xml = lines.join('\n') + '\n';
  mkdirSync(dirname(jmxPath), { recursive: true });
  writeFileSync(jmxPath, xml, 'utf8');
  return {
    base: base, threads: threads, rampUp: rampUp, durationSec: durationSec, loops: loops,
    headerCount: Object.keys(globalHeaders).length, hasCsv: !!csv,
    stepSummaries: steps.map(function (s, i) {
      const m = String(s.method || 'GET').toUpperCase();
      const p = buildPath(s.path || '/', base.basePath, s.query);
      const ex = Array.isArray(s.extract) ? s.extract.map(function (x) { return String(x.name || x.variable || ''); }).filter(Boolean) : [];
      const as = Array.isArray(s.assertions) ? s.assertions.map(function (a) { return String(a.type || ''); }).filter(Boolean) : [];
      return (i + 1) + '. ' + m + ' ' + p + (s.name ? '（' + s.name + '）' : '')
        + (s.once ? ' [每线程一次]' : '')
        + (ex.length ? ' → 提取 {' + ex.join(', ') + '}' : '')
        + (as.length ? ' · 断言 ' + as.join('/') : '')
        + (s.delayMs ? ' · 延迟 ' + s.delayMs + 'ms' : '');
    }),
  };
}

function buildPlan(args) {
  const plan = args && args.plan;
  if (!plan || typeof plan !== 'object') throw new Error('plan 不能为空（结构化测试计划对象）');
  const safe = String(plan.name || 'jmeter-plan').replace(/[^\w\u4e00-\u9fa5.-]+/g, '-').slice(0, 60) || 'jmeter-plan';
  let jmx = String(args && args.output_jmx_path || '').trim();
  if (jmx) jmx = isAbsolute(jmx) ? jmx : resolve(jmx);
  else {
    mkdirSync(RESULT_DIR, { recursive: true });
    jmx = join(RESULT_DIR, safe + '-' + stampNow() + '.jmx');
  }
  const info = buildJmx(plan, jmx);
  const planJsonPath = jmx.replace(/\.jmx$/i, '') + '.plan.json';
  try { writeFileSync(planJsonPath, JSON.stringify(plan, null, 2), 'utf8'); } catch (e) {}
  const lines = [];
  lines.push('测试计划已生成：' + jmx);
  lines.push('方案 JSON 已保存：' + planJsonPath);
  lines.push('');
  lines.push('目标地址：' + info.base.protocol + '://' + info.base.host + ':' + info.base.port + (info.base.basePath || ''));
  lines.push('压测参数：线程数 ' + info.threads + '，ramp-up ' + info.rampUp + 's，' + (info.durationSec > 0 ? ('持续 ' + info.durationSec + 's（可 -J 覆盖）') : ('循环 ' + info.loops + ' 次')));
  lines.push('全局 Header：' + info.headerCount + ' 个' + (info.hasCsv ? '；已配置 CSV 参数化' : ''));
  lines.push('');
  lines.push('接口顺序（每个线程按顺序执行）：');
  for (let i = 0; i < info.stepSummaries.length; i++) lines.push(info.stepSummaries[i]);
  lines.push('');
  lines.push('运行时可用 properties 覆盖：threads / rampUp / duration / loops / targetHost / targetPort / targetProtocol。');
  lines.push('下一步：请先把以上计划给用户确认；用户明确同意后再调用 jmeter_run_test 开始压测（会把压测放到后台执行，用 jmeter_run_status 查询进度）。');
  return lines.join('\n');
}

/* ---------- 后台压测任务 ---------- */

const JOBS = new Map();

function jobsDir() {
  const d = join(RESULT_DIR, 'jobs');
  mkdirSync(d, { recursive: true });
  return d;
}
function jobFile(id) {
  return join(jobsDir(), String(id).replace(/[^\w.-]/g, '_') + '.json');
}
function saveJob(job) {
  try { writeFileSync(jobFile(job.id), JSON.stringify(job, null, 2), 'utf8'); } catch (e) {}
}
function loadJob(id) {
  const f = jobFile(String(id || '').trim());
  if (!existsSync(f)) throw new Error('找不到压测任务：' + id);
  return JSON.parse(readFileSync(f, 'utf8'));
}
function newJobId() {
  return 'jm-' + stampNow() + '-' + Math.random().toString(36).slice(2, 6);
}
function jobHeader(job) {
  const start = new Date(job.startedAt).toLocaleString('zh-CN', { hour12: false });
  const end = job.endedAt ? new Date(job.endedAt).toLocaleString('zh-CN', { hour12: false }) : '-';
  const lines = [];
  lines.push('# JMeter 压测报告');
  lines.push('');
  lines.push('| 项目 | 内容 |');
  lines.push('|---|---|');
  lines.push('| 任务 ID | ' + job.id + ' |');
  lines.push('| 状态 | ' + job.status + ' |');
  lines.push('| 测试计划 | ' + escCell(job.jmxPath) + ' |');
  lines.push('| 结果文件 | ' + escCell(job.jtlPath) + ' |');
  if (job.htmlReportDir) lines.push('| HTML 报告 | ' + escCell(job.htmlReportDir) + ' |');
  lines.push('| 开始时间 | ' + start + ' |');
  lines.push('| 结束时间 | ' + end + ' |');
  lines.push('| 耗时 | ' + (job.elapsedSec != null ? job.elapsedSec + 's' : '-') + ' |');
  if (job.error) lines.push('| 错误 | ' + escCell(job.error) + ' |');
  lines.push('');
  return lines.join('\n') + '\n';
}
function ensureReportForJob(job) {
  let body = '';
  let hasSamples = false;
  if (job.jtlPath && existsSync(job.jtlPath) && statSync(job.jtlPath).size > 0) {
    try {
      const samples = parseJtl(job.jtlPath);
      if (samples.length) {
        hasSamples = true;
        const notice = job.status !== 'done' ? '注意：压测未正常完成（状态：' + job.status + '），以下为已采集样本的临时分析。' : '';
        body = analyzeSamples(samples, job.jtlPath, job.topN || 20, job.thresholds, notice);
      }
    } catch (e) {
      body = '结果分析失败：' + String(e && e.message || e);
    }
  }
  if (!hasSamples && !body) {
    const tail = jobLogTail(job, 1500);
    body = '未产生有效 JTL 样本，无法分析结果。' + (job.error ? '\n\n错误：' + job.error : '') + (tail ? '\n\n日志末尾：\n' + tail : '');
  }
  const text = jobHeader(job) + body + '\n';
  if (job.reportPath) {
    try { mkdirSync(dirname(job.reportPath), { recursive: true }); writeFileSync(job.reportPath, text, 'utf8'); } catch (e) {}
  }
  try { writeFileSync(job.jtlPath + '.report.md', text, 'utf8'); } catch (e) {}
  return text;
}

function finishJob(jobId, code, timedOut, error) {
  const ref = JOBS.get(jobId);
  let job;
  try { job = loadJob(jobId); } catch (e) { return; }
  if (job.status !== 'running') return;
  if (timedOut) job.status = 'timeout';
  else if (job.stopRequested) job.status = 'stopped';
  else if (error) job.status = 'failed';
  else if (code === 0) job.status = 'done';
  else job.status = 'failed';
  job.exitCode = code;
  job.endedAt = Date.now();
  job.elapsedSec = round((job.endedAt - job.startedAt) / 1000, 1);
  if (error) job.error = error;
  if (timedOut) job.error = job.error || ('超过超时时间 ' + job.timeoutSec + 's，已终止');
  saveJob(job);
  ensureReportForJob(job);
  saveJob(job);
  if (ref) {
    if (ref.timer) clearTimeout(ref.timer);
    JOBS.delete(jobId);
  }
}

function runTest(args) {
  const jmxRaw = String(args && args.jmx_path || '').trim();
  if (!jmxRaw) throw new Error('jmx_path 不能为空（.jmx 测试计划文件的绝对路径；可先用 jmeter_build_plan 生成）');
  const jmx = isAbsolute(jmxRaw) ? jmxRaw : resolve(jmxRaw);
  if (!existsSync(jmx)) throw new Error('找不到测试计划：' + jmx);
  if (!/\.jmx$/i.test(jmx)) throw new Error('测试计划必须是 .jmx 文件');
  const bin = resolveJmeter();
  const stamp = stampNow();
  const base = (jmx.split(/[\\/]/).pop() || 'test').replace(/\.jmx$/i, '');
  const id = newJobId();
  let jtl = String(args && args.jtl_path || '').trim();
  if (jtl) jtl = isAbsolute(jtl) ? jtl : resolve(dirname(jmx), jtl);
  else {
    mkdirSync(RESULT_DIR, { recursive: true });
    jtl = join(RESULT_DIR, base + '-' + stamp + '.jtl');
  }
  mkdirSync(dirname(jtl), { recursive: true });
  const logPath = jtl.replace(/\.jtl(\.gz)?$/i, '') + '.log';
  const consoleLogPath = jtl.replace(/\.jtl(\.gz)?$/i, '') + '.console.log';
  let reportPath = String(args && args.report_path || '').trim();
  if (reportPath) reportPath = isAbsolute(reportPath) ? reportPath : resolve(dirname(jtl), reportPath);
  else reportPath = jtl.replace(/\.jtl(\.gz)?$/i, '') + '-report.md';
  const timeoutSec = Math.min(7200, Math.max(5, Number(args && args.timeout_sec) || 600));
  const htmlReportDir = args && args.generate_report ? jtl.replace(/\.jtl(\.gz)?$/i, '') + '-html' : '';
  const cli = ['-n', '-t', jmx, '-l', jtl, '-j', logPath];
  if (htmlReportDir) cli.push('-e', '-o', htmlReportDir);
  const props = args && args.properties && typeof args.properties === 'object' ? args.properties : null;
  if (props) {
    const keys = Object.keys(props);
    for (let i = 0; i < Math.min(keys.length, 50); i++) {
      const k = keys[i];
      if (!/^[\w.-]+$/.test(k)) throw new Error('properties 名称不合法：' + k);
      cli.push('-J' + k + '=' + String(props[k]));
    }
  }
  const extra = Array.isArray(args && args.extra_args) ? args.extra_args.map(String).filter(Boolean) : [];
  if (extra.length > 20) throw new Error('extra_args 不能超过 20 个');
  for (let i = 0; i < extra.length; i++) cli.push(extra[i]);
  const env = jmeterEnv();
  const spawnSpec = buildSpawn(bin, cli, {});
  let child;
  const job = {
    id: id, status: 'running', pid: 0, startedAt: Date.now(), endedAt: 0,
    jmxPath: jmx, jtlPath: jtl, reportPath: reportPath, htmlReportDir: htmlReportDir,
    logPath: logPath, consoleLogPath: consoleLogPath, timeoutSec: timeoutSec,
    topN: Math.max(1, Math.min(50, Number(args && args.top_n) || 20)),
    thresholds: args && args.thresholds && typeof args.thresholds === 'object' ? args.thresholds : null,
    stopRequested: false, exitCode: null, elapsedSec: null, error: '',
  };
  let consoleFd = -1;
  try { consoleFd = openSync(consoleLogPath, 'a'); } catch (e) { consoleFd = -1; }
  try {
    child = spawn(spawnSpec.command, spawnSpec.args, Object.assign({
      cwd: dirname(jmx), env: env, windowsHide: true,
      stdio: ['ignore', consoleFd >= 0 ? consoleFd : 'ignore', consoleFd >= 0 ? consoleFd : 'ignore'],
    }, spawnSpec.extra));
    if (consoleFd >= 0) { try { closeSync(consoleFd); } catch (e) {} consoleFd = -1; }
  } catch (e) {
    if (consoleFd >= 0) { try { closeSync(consoleFd); } catch (e2) {} }
    job.status = 'failed';
    job.error = '启动 JMeter 失败：' + String(e && e.message || e);
    job.endedAt = Date.now();
    saveJob(job);
    ensureReportForJob(job);
    throw new Error(job.error);
  }
  job.pid = child.pid || 0;
  saveJob(job);
  const timer = setTimeout(function () {
    try { loadJob(id); } catch (e) { return; }
    const cur = loadJob(id);
    if (cur.status !== 'running') return;
    cur.timedOut = true;
    try { saveJob(cur); } catch (e) {}
    killTree(job.pid);
    setTimeout(function () { finishJob(id, -1, true, ''); }, 800);
  }, timeoutSec * 1000);
  JOBS.set(id, { child: child, timer: timer });
  child.on('error', function (e) {
    finishJob(id, -1, false, '启动 JMeter 失败：' + String(e && e.message || e));
  });
  child.on('close', function (code) {
    finishJob(id, typeof code === 'number' ? code : -1, false, '');
  });
  const lines = [];
  lines.push('JMeter 压测已启动（后台异步执行）');
  lines.push('任务 ID：' + id);
  lines.push('测试计划：' + jmx);
  lines.push('结果文件：' + jtl);
  lines.push('报告文件（结束后生成）：' + reportPath);
  lines.push('日志文件：' + logPath);
  if (htmlReportDir) lines.push('HTML 报告目录（结束后生成）：' + htmlReportDir);
  lines.push('超时时间：' + timeoutSec + 's');
  lines.push('');
  lines.push('请间隔 5~15 秒调用 jmeter_run_status 查询进度（传 job_id="' + id + '"），完成后会返回完整压测报告与 SLA 判定；不要密集轮询。');
  lines.push('如需中止压测，调用 jmeter_stop_test（传 job_id="' + id + '"）。');
  return lines.join('\n');
}

function listJobs(limit) {
  const dir = jobsDir();
  let files = [];
  try { files = readdirSync(dir).filter(function (f) { return /\.json$/i.test(f); }); } catch (e) {}
  const jobs = [];
  for (let i = 0; i < files.length; i++) {
    try {
      const j = JSON.parse(readFileSync(join(dir, files[i]), 'utf8'));
      if (j && j.id) jobs.push(j);
    } catch (e) {}
  }
  jobs.sort(function (a, b) { return (b.startedAt || 0) - (a.startedAt || 0); });
  const max = Math.min(50, Math.max(1, Number(limit) || 15));
  const picked = jobs.slice(0, max);
  if (!picked.length) return '还没有压测任务。';
  return '最近压测任务（' + picked.length + ' 个）：\n' + picked.map(function (j) {
    return '- ' + j.id + ' | ' + j.status + ' | ' + new Date(j.startedAt).toLocaleString('zh-CN', { hour12: false }) + ' | ' + (j.elapsedSec != null ? j.elapsedSec + 's' : '进行中') + ' | ' + (j.jmxPath || '');
  }).join('\n');
}

async function jobStatus(args) {
  const jobId = String(args && args.job_id || '').trim();
  if (!jobId) return listJobs(args && args.limit);
  let job = loadJob(jobId);
  if (job.status === 'running' && job.pid && !pidAlive(job.pid)) {
    await new Promise(function (r) { setTimeout(r, 500); });
    job = loadJob(jobId);
  }
  if (job.status === 'running' && (!job.pid || !pidAlive(job.pid))) {
    job.status = job.timedOut ? 'timeout' : 'failed';
    job.endedAt = Date.now();
    job.elapsedSec = round((job.endedAt - job.startedAt) / 1000, 1);
    job.error = job.error || 'JMeter 进程已结束（未收到退出事件）';
    saveJob(job);
    ensureReportForJob(job);
    saveJob(job);
  }
  if (job.status === 'running') {
    const elapsed = round((Date.now() - job.startedAt) / 1000, 1);
    let progress = '';
    try {
      if (job.jtlPath && existsSync(job.jtlPath) && statSync(job.jtlPath).size > 0) {
        const samples = parseJtl(job.jtlPath);
        const n = samples.length;
        let ok = 0, sum = 0, minTs = Infinity, maxEnd = 0;
        const now = Date.now();
        let recent = 0;
        for (let i = 0; i < n; i++) {
          const s = samples[i];
          if (s.success) ok++;
          sum += s.elapsed;
          if (s.ts > 0) {
            if (s.ts < minTs) minTs = s.ts;
            const e = s.ts + s.elapsed;
            if (e > maxEnd) maxEnd = e;
            if (s.ts >= now - 5000) recent++;
          }
        }
        const dur = maxEnd > minTs ? (maxEnd - minTs) / 1000 : 0;
        progress = '当前进度：已采样 ' + n + ' 次，成功 ' + ok + '，失败 ' + (n - ok) + '，平均 ' + round(n ? sum / n : 0, 1) + ' ms' + (dur > 0 ? ('，平均 TPS ' + round(n / dur, 2)) : '') + '，最近 5 秒采样 ' + recent + ' 次';
      } else {
        progress = '当前进度：还没有写入 JTL 样本（JMeter 可能正在启动或连接目标服务）';
      }
    } catch (e) {
      progress = '当前进度读取失败：' + String(e && e.message || e);
    }
    const logTail = jobLogTail(job, 1000);
    return '任务 ' + job.id + ' 状态：running\n已运行：' + elapsed + 's / 超时 ' + job.timeoutSec + 's\n' + progress +
      '\n测试计划：' + job.jmxPath + '\n结果文件：' + job.jtlPath + '\n日志：' + job.logPath +
      (logTail ? '\n日志末尾：\n' + logTail : '') + '\n\n请间隔 5~15 秒再查询，不要密集轮询。';
  }
  let reportText = '';
  try { if (job.reportPath && existsSync(job.reportPath)) reportText = readFileSync(job.reportPath, 'utf8'); } catch (e) {}
  if (!reportText) { try { reportText = ensureReportForJob(job); saveJob(job); } catch (e) {} }
  const label = job.status === 'done' ? '已完成' : job.status === 'stopped' ? '已停止' : job.status === 'timeout' ? '超时终止' : '失败';
  let out = '任务 ' + job.id + ' 状态：' + job.status + '（' + label + '）\n退出码：' + (job.exitCode == null ? '-' : job.exitCode) + '，耗时：' + (job.elapsedSec != null ? job.elapsedSec + 's' : '-') +
    '\n测试计划：' + job.jmxPath + '\n结果文件：' + job.jtlPath + (job.reportPath ? '\n报告文件：' + job.reportPath : '') +
    (job.htmlReportDir ? '\nHTML 报告目录：' + job.htmlReportDir : '') + (job.error ? '\n错误：' + job.error : '') + '\n';
  if (reportText) out += '\n' + reportText;
  return out;
}

function stopTest(args) {
  const jobId = String(args && args.job_id || '').trim();
  if (!jobId) throw new Error('job_id 不能为空');
  let job = loadJob(jobId);
  if (job.status !== 'running') return '任务 ' + jobId + ' 当前状态为 ' + job.status + '，无需停止。';
  job.stopRequested = true;
  saveJob(job);
  const ref = JOBS.get(jobId);
  if (ref && ref.timer) clearTimeout(ref.timer);
  killTree(job.pid);
  if (!ref && job.pid) {
    setTimeout(function () {
      try {
        const cur = loadJob(jobId);
        if (cur.status === 'running') {
          cur.status = 'stopped';
          cur.endedAt = Date.now();
          cur.elapsedSec = round((cur.endedAt - cur.startedAt) / 1000, 1);
          saveJob(cur);
          ensureReportForJob(cur);
          saveJob(cur);
        }
      } catch (e) {}
    }, 1200);
  }
  return '已发送停止信号给任务 ' + jobId + '（pid=' + job.pid + '），JMeter 进程树正在终止。\n可稍后调用 jmeter_run_status 查看已采集样本的临时分析报告。\n结果文件：' + job.jtlPath;
}

function analyzeFile(args) {
  const raw = String(args && args.jtl_path || '').trim();
  if (!raw) throw new Error('jtl_path 不能为空（JTL 结果文件绝对路径）');
  let p = raw;
  if (!isAbsolute(p)) {
    const inResult = join(RESULT_DIR, p);
    p = existsSync(inResult) ? inResult : resolve(p);
  }
  if (!existsSync(p)) throw new Error('找不到 JTL 文件：' + p);
  const st = statSync(p);
  if (st.size > 500 * 1024 * 1024) throw new Error('JTL 文件超过 500MB，建议拆分后再分析');
  const samples = parseJtl(p);
  const text = analyzeSamples(samples, p, Number(args && args.top_n) || 20, args && args.thresholds && typeof args.thresholds === 'object' ? args.thresholds : null, '');
  let saved = '';
  const reportPath = String(args && args.report_path || '').trim();
  if (reportPath) {
    const out = isAbsolute(reportPath) ? reportPath : resolve(dirname(p), reportPath);
    try { mkdirSync(dirname(out), { recursive: true }); writeFileSync(out, text + '\n', 'utf8'); saved = out; } catch (e) {}
  }
  return text + (saved ? '\n\n报告已保存：' + saved : '');
}

function listResults(limit) {
  const max = Math.min(100, Math.max(1, Number(limit) || 20));
  if (!existsSync(RESULT_DIR)) return '结果目录还没有文件：' + RESULT_DIR;
  const files = readdirSync(RESULT_DIR)
    .filter(function (f) { return /\.(jtl|jtl\.gz|md)$/i.test(f); })
    .map(function (f) {
      const full = join(RESULT_DIR, f);
      const st = statSync(full);
      return { full: full, size: st.size, mtime: st.mtimeMs };
    })
    .sort(function (a, b) { return b.mtime - a.mtime; })
    .slice(0, max);
  if (!files.length) return '结果目录里还没有压测结果文件：' + RESULT_DIR;
  return '最近压测结果（' + files.length + ' 个）：\n' + files.map(function (f) {
    return '- ' + f.full + ' | ' + Math.round(f.size / 1024) + ' KB | ' + new Date(f.mtime).toLocaleString('zh-CN', { hour12: false });
  }).join('\n');
}

async function status() {
  const bin = resolveJmeter();
  const spawnSpec = buildSpawn(bin, ['--version'], {});
  const r = await new Promise(function (resolveRun) {
    let child;
    try {
      child = spawn(spawnSpec.command, spawnSpec.args, Object.assign({ cwd: dirname(bin), env: jmeterEnv(), windowsHide: true }, spawnSpec.extra));
    } catch (e) { resolveRun({ code: -1, text: String(e && e.message || e) }); return; }
    let text = '';
    const timer = setTimeout(function () { try { child.kill(); } catch (e) {} killTree(child.pid); resolveRun({ code: -1, text: text + '\n检测超时' }); }, 25000);
    const onData = function (d) { text += d.toString(); if (text.length > 8000) text = text.slice(-8000); };
    if (child.stdout) child.stdout.on('data', onData);
    if (child.stderr) child.stderr.on('data', onData);
    child.on('error', function (e) { clearTimeout(timer); resolveRun({ code: -1, text: text + '\n' + String(e && e.message || e) }); });
    child.on('close', function (code) { clearTimeout(timer); resolveRun({ code: typeof code === 'number' ? code : -1, text: text }); });
  });
  const text = String(r.text || '').trim();
  const m = text.match(/5\.\d+(?:\.\d+)?/);
  if (r.code !== 0 && !m && !/Apache JMeter/i.test(text)) {
    throw new Error('JMeter 检测失败（退出码 ' + r.code + '）：' + (text.slice(0, 500) || '无输出'));
  }
  return 'JMeter 可用。\n路径：' + bin + (m ? '\n版本：' + m[0] : '') + (text ? '\n输出：' + text.slice(0, 800) : '');
}

const TOOLS = [
  {
    name: 'jmeter_status',
    description: '检测 S-BOT 设置里配置的本地 JMeter 是否可用，返回 JMeter 可执行文件路径与版本。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'jmeter_build_plan',
    description: '把结构化测试方案生成为标准 JMeter .jmx 测试计划文件（同时保存 plan.json 和返回可读方案摘要）。用于先和用户确认接口清单、接口调用顺序、变量提取、断言与压测参数，确认后再运行。支持：baseUrl 或 protocol/host/port/basePath；threads/rampUp/durationSec/loops；全局 headers 与 variables；csv 参数化；steps 数组按顺序执行（method/path/query/headers/body/form/extract/assertions/delayMs/once）。线程数等可在运行时用 -J 覆盖（threads/rampUp/duration/loops/targetHost/targetPort/targetProtocol）。',
    inputSchema: {
      type: 'object',
      properties: {
        output_jmx_path: { type: 'string', description: '可选：输出 .jmx 的路径（推荐传当前工程工作区内的绝对路径）；不传则保存到 S-BOT jmeter-results 目录' },
        plan: {
          type: 'object',
          description: '测试方案 JSON',
          properties: {
            name: { type: 'string', description: '测试计划名称' },
            comments: { type: 'string' },
            baseUrl: { type: 'string', description: '目标服务基础地址，如 http://127.0.0.1:8080（可用 -JtargetHost 等覆盖）' },
            protocol: { type: 'string' },
            host: { type: 'string' },
            port: { type: ['string', 'number'] },
            basePath: { type: 'string' },
            threads: { type: 'number', description: '并发线程数，默认 10' },
            rampUp: { type: 'number', description: 'ramp-up 秒数，默认 1' },
            durationSec: { type: 'number', description: '持续压测秒数；>0 时启用 scheduler 持续运行' },
            loops: { type: 'number', description: '每线程循环次数；默认 durationSec>0 时 -1（无限直到时间结束），否则 1' },
            headers: { type: 'object', description: '全局 HTTP Header 键值对象', additionalProperties: { type: 'string' } },
            variables: { type: 'object', description: '用户定义变量（可在路径/body 中用变量引用）', additionalProperties: { type: 'string' } },
            csv: {
              type: 'object',
              description: '可选：CSV 数据参数化配置',
              properties: {
                path: { type: 'string', description: 'CSV 文件绝对路径' },
                variableNames: { type: 'array', items: { type: 'string' } },
                delimiter: { type: 'string' },
                encoding: { type: 'string' },
                recycle: { type: 'boolean' },
                stopThread: { type: 'boolean' },
              },
            },
            steps: {
              type: 'array',
              description: '按顺序执行的接口步骤',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  method: { type: 'string', description: 'GET/POST/PUT/DELETE/PATCH 等' },
                  path: { type: 'string', description: '接口路径，如 /api/orders，可包含变量引用' },
                  query: { type: 'object', description: '查询参数键值对象', additionalProperties: { type: 'string' } },
                  headers: { type: 'object', description: '该步骤的 HTTP Header', additionalProperties: { type: 'string' } },
                  body: { description: '请求体：字符串（原样发送）或对象（序列化为 JSON）' },
                  form: { type: 'object', description: '表单参数（application/x-www-form-urlencoded）', additionalProperties: { type: 'string' } },
                  extract: {
                    type: 'array',
                    description: '从响应提取变量供后续步骤引用',
                    items: {
                      type: 'object',
                      properties: {
                        name: { type: 'string', description: '变量名，如 token' },
                        type: { type: 'string', description: 'json（JSONPath）或 regex（正则）' },
                        expr: { type: 'string', description: 'JSONPath 如 $.data.token，或正则表达式' },
                        defaultValue: { type: 'string' },
                        matchNumber: { type: 'number' },
                      },
                      required: ['name', 'expr'],
                    },
                  },
                  assertions: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        type: { type: 'string', description: 'status（响应码等于 value）/ contains（响应包含 value）/ jsonPath（JSONPath=value）' },
                        value: { type: 'string' },
                        expr: { type: 'string', description: 'jsonPath 断言时的 JSONPath 表达式' },
                      },
                    },
                  },
                  delayMs: { type: 'number', description: '该步骤后的固定延迟（毫秒）' },
                  once: { type: 'boolean', description: 'true 表示每个线程只执行一次（如登录获取 token）' },
                },
                required: ['path'],
              },
            },
          },
          required: ['baseUrl', 'steps'],
        },
      },
      required: ['plan'],
    },
  },
  {
    name: 'jmeter_run_test',
    description: '在后台异步启动 JMeter 非 GUI 压测（jmeter -n -t xxx.jmx -l xxx.jtl），立即返回 job_id，不阻塞等待。压测完成后 jmeter_run_status 会返回完整压测报告（总览、TPS、P95/P99、接口明细、错误汇总、SLA 判定）。请先在对话中让用户确认方案后再调用。可用 properties 覆盖 -J 参数（threads/rampUp/duration/loops/targetHost/targetPort/targetProtocol）。',
    inputSchema: {
      type: 'object',
      properties: {
        jmx_path: { type: 'string', description: 'JMeter 测试计划 .jmx 文件绝对路径' },
        jtl_path: { type: 'string', description: '可选：JTL 输出路径；默认输出到 S-BOT jmeter-results 目录' },
        properties: { type: 'object', description: '传给 JMeter 的 -J 属性，如 {"threads":50,"duration":60,"targetHost":"127.0.0.1"}', additionalProperties: { type: 'string' } },
        extra_args: { type: 'array', items: { type: 'string' }, description: '可选：追加到 jmeter 命令行的额外参数（最多 20 个）' },
        timeout_sec: { type: 'number', description: '压测超时秒数（默认 600，最大 7200），超时会终止 JMeter 进程树' },
        generate_report: { type: 'boolean', description: '是否同时生成 JMeter HTML 仪表盘报告（-e -o）' },
        thresholds: { type: 'object', description: '可选：SLA 阈值，如 {"errorRatePctMax":1,"p95MsMax":500,"tpsMin":100,"perApi":[{"label":"/api/orders","p95MsMax":800}]}' },
        report_path: { type: 'string', description: '可选：Markdown 报告输出路径；默认与 JTL 同目录的 -report.md' },
        top_n: { type: 'number', description: '接口明细显示前 N 个（默认 20）' },
      },
      required: ['jmx_path'],
    },
  },
  {
    name: 'jmeter_run_status',
    description: '查询后台压测任务状态与进度。传 job_id 返回运行进度（已采样请求数、成功/失败、当前平均耗时/TPS、日志末尾），完成后返回完整压测报告；不传 job_id 则列出最近压测任务。查询间隔建议 5~15 秒，不要密集轮询。',
    inputSchema: {
      type: 'object',
      properties: {
        job_id: { type: 'string', description: 'jmeter_run_test 返回的任务 ID' },
        limit: { type: 'number', description: '不传 job_id 时，列出最近多少个任务' },
      },
    },
  },
  {
    name: 'jmeter_stop_test',
    description: '中止正在后台运行的压测任务（终止 JMeter 进程树），并对已采集到的样本生成临时分析报告。',
    inputSchema: {
      type: 'object',
      properties: { job_id: { type: 'string', description: '要停止的压测任务 ID' } },
      required: ['job_id'],
    },
  },
  {
    name: 'jmeter_analyze_jtl',
    description: '分析已有 JMeter JTL 结果文件（CSV 或 XML，支持 .gz）：输出总览（请求数、成功率、TPS、平均/最小/最大、P50/P90/P95/P99、平均响应大小）、SLA 阈值判定、按平均响应时间排序的接口明细、错误汇总；可选写出 Markdown 报告文件。',
    inputSchema: {
      type: 'object',
      properties: {
        jtl_path: { type: 'string', description: 'JTL 文件绝对路径（或 jmeter-results 目录下的文件名）' },
        thresholds: { type: 'object', description: '可选 SLA 阈值对象' },
        report_path: { type: 'string', description: '可选：Markdown 报告输出路径' },
        top_n: { type: 'number', description: '接口明细显示前 N 个（默认 20）' },
      },
      required: ['jtl_path'],
    },
  },
  {
    name: 'jmeter_list_results',
    description: '列出 S-BOT 的 JMeter 结果目录里最近的 JTL / 报告文件。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '最多返回多少个（默认 20）' } },
    },
  },
  {
    name: 'jmeter_list_jobs',
    description: '列出最近的 JMeter 压测任务（任务 ID、状态、耗时、测试计划），用于查找历史任务。',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number', description: '最多返回多少个（默认 15）' } },
    },
  },
];

function handleTool(name, args) {
  if (name === 'jmeter_status') return status();
  if (name === 'jmeter_build_plan') return buildPlan(args);
  if (name === 'jmeter_run_test') return runTest(args);
  if (name === 'jmeter_run_status') return jobStatus(args);
  if (name === 'jmeter_stop_test') return stopTest(args);
  if (name === 'jmeter_analyze_jtl') return analyzeFile(args);
  if (name === 'jmeter_list_results') return listResults(args && args.limit);
  if (name === 'jmeter_list_jobs') return listJobs(args && args.limit);
  throw new Error('未知工具：' + String(name));
}

async function handle(msg) {
  const id = msg && msg.id;
  const method = msg && msg.method;
  const params = msg && msg.params;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: id,
      result: {
        protocolVersion: params && params.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'sbot-jmeter', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'initialized' || method === 'notifications/initialized') return;
  if (method === 'ping') { send({ jsonrpc: '2.0', id: id, result: {} }); return; }
  if (method === 'tools/list') { send({ jsonrpc: '2.0', id: id, result: { tools: TOOLS } }); return; }
  if (method === 'tools/call') {
    try {
      const name = params && params.name;
      const args = params && params.arguments || {};
      const text = await handleTool(name, args);
      send({ jsonrpc: '2.0', id: id, result: { content: [{ type: 'text', text: String(text) }], isError: false } });
    } catch (e) {
      send({ jsonrpc: '2.0', id: id, result: { content: [{ type: 'text', text: '操作失败：' + String(e && e.message || e) }], isError: true } });
    }
    return;
  }
  if (id !== undefined) {
    send({ jsonrpc: '2.0', id: id, error: { code: -32601, message: 'method not found: ' + method } });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on('line', function (line) {
  const s = line.trim();
  if (!s) return;
  let msg;
  try { msg = JSON.parse(s); } catch (e) { return; }
  void handle(msg);
});
`;

const JMETER_SKILL_SOURCE = `---
name: jmeter-load-test
description: Use when the user asks to load-test / stress-test APIs or a business flow in a code project with JMeter. Covers inspecting code to list APIs, agreeing on API order and test plan with the user, building a .jmx via jmeter_build_plan, running background load tests via jmeter_run_test, querying progress / stopping, analyzing JTL results and producing a report. Requires local JMeter configured in S-BOT settings.
---

# JMeter 接口压测与报告

当用户提供代码工程并要求对某个业务做接口压测时，严格按以下流程执行。**禁止在用户确认测试方案前调用 jmeter_run_test 开始压测。**

## 1. 读代码，梳理接口
- 先了解工程结构（Controller / 路由 / OpenAPI / 前端请求封装），找出该业务链路涉及的接口。
- 每个接口记录：HTTP 方法、路径、鉴权方式（Header / Cookie / Token）、关键请求参数与请求体、响应关键字段。
- 梳理接口之间的依赖和数据传递：例如先登录拿 token，再查列表拿 ID，再创建订单、查询订单；记录哪些字段需要从前一步响应中提取（如 \`$.data.token\`、\`$.data.id\`）。
- 不要凭空猜测接口；不确定的路径或字段通过读代码确认。

## 2. 和用户确认测试方案（必须先确认）
把以下内容整理后发给用户，请用户确认或修改：
1. 接口清单与执行顺序（链路）
2. 鉴权与变量传递方式（登录接口、token/ID 提取规则）
3. 测试数据准备（固定参数 / 多用户 CSV 账号文件）
4. 压测参数：并发线程数、ramp-up 秒数、持续时间（或循环次数）
5. 目标地址（host/port，以及是否需要通过 properties 在运行时切换）
6. 断言规则（响应码、响应包含、JSONPath）
7. SLA 阈值（如整体错误率 ≤ 1%、P95 ≤ 500ms、TPS ≥ 100，以及重点接口阈值）
8. 是否需要生成 JMeter 官方 HTML 仪表盘报告

等用户明确确认（例如“确认/开始压测/按这个方案执行”）后才能进入下一步。

## 3. 生成测试计划
- 把确认后的方案整理成 jmeter_build_plan 的 \`plan\` 参数（baseUrl、threads、rampUp、durationSec、headers、variables、csv、steps、thresholds 等）。
- \`steps\` 按接口执行顺序填写；\`once: true\` 用于每线程只执行一次的登录等前置步骤；\`extract\` 提取变量，后续步骤用变量引用（\`\${token}\`）；\`assertions\` 配置断言；\`delayMs\` 配置接口间等待。
- 推荐把 \`output_jmx_path\` 指到当前工程工作区内的路径，方便用户查看和复用；同时会保存 \`.plan.json\`。
- 生成后向用户简要说明接口顺序和参数，再开始执行。

## 4. 执行前快速验证（可选但推荐）
- 用 shell/HTTP 先验证目标服务可连通、登录接口能拿到 token，避免把压测时间浪费在失败请求上。
- 可调用 jmeter_status 确认 JMeter 可用。
- 若目标地址/并发/时长需要调整，不用改 JMX，直接在 jmeter_run_test 的 properties 里传 \`threads\` / \`rampUp\` / \`duration\` / \`loops\` / \`targetHost\` / \`targetPort\` / \`targetProtocol\`。

## 5. 后台执行压测
- 调用 jmeter_run_test（传 jmx_path、properties、thresholds、timeout_sec，需要时 generate_report: true）。它立即返回 job_id，压测在后台运行。
- 每隔 5~15 秒调用一次 jmeter_run_status(job_id) 查询进度，不要密集轮询；关注已采样数、失败数、当前平均耗时/TPS 和日志末尾。
- 如果发现明显错误（大量失败、目标连不上、参数不对），调用 jmeter_stop_test(job_id) 及时停止，分析原因并和用户确认是否调整后重跑。
- 压测运行期间可以继续和用户沟通，但要持续跟踪任务直到结束。

## 6. 输出报告与结论
- 任务完成后 jmeter_run_status 会返回完整压测报告（总览、TPS、响应时间分位数、SLA 判定、接口明细、错误汇总），报告文件默认保存在 JTL 同目录的 \`*-report.md\`，JTL 在 S-BOT 的 jmeter-results 目录（或用户指定路径）；开启 generate_report 时还会生成 HTML 报告目录。
- 在对话里用简洁中文总结：是否达到 SLA、关键指标、最慢/错误最多的接口、错误原因、瓶颈判断和优化建议；告知用户报告文件路径。
- 如果用户需要 Word 版本报告，把 Markdown 内容交给 office 工具（office-tools 技能）生成 .docx 即可。
- 用户要求对比多轮结果时，可用 jmeter_analyze_jtl 分析历史 JTL 并对比指标。
`;

function ensureJmeterSkill(): void {
  try {
    const dir = join(dataDir, 'opencode', 'config', 'opencode', 'skills', 'jmeter-load-test');
    const file = join(dir, 'SKILL.md');
    mkdirSync(dir, { recursive: true });
    let same = false;
    try { same = existsSync(file) && readFileSync(file, 'utf8') === JMETER_SKILL_SOURCE; } catch { same = false; }
    if (!same) writeFileSync(file, JMETER_SKILL_SOURCE, 'utf8');
  } catch { /* ignore */ }
}

export function ensureJmeterMcp(): string {
  const dir = join(dataDir, 'opencode', 'mcp');
  const file = join(dir, 'sbot-jmeter-mcp.mjs');
  try {
    mkdirSync(dir, { recursive: true });
    let same = false;
    try { same = existsSync(file) && readFileSync(file, 'utf8') === JMETER_MCP_SOURCE; } catch { same = false; }
    if (!same) writeFileSync(file, JMETER_MCP_SOURCE, 'utf8');
    return file;
  } catch {
    return '';
  }
}

/** 给执行引擎注册 JMeter MCP（未启用或未配置 JMeter 地址时不注册） */
export function jmeterMcpConfig(): Record<string, unknown> | null {
  const s = getSettings();
  const path = (s.jmeterPath ?? '').trim();
  if (!s.jmeterEnabled || !path) return null;
  const script = ensureJmeterMcp();
  if (!script) return null;
  ensureJmeterSkill();
  return {
    type: 'local',
    command: [process.execPath, script],
    environment: {
      ELECTRON_RUN_AS_NODE: '1',
      SBOT_JMETER_PATH: path,
      SBOT_JMETER_JAVA_HOME: (s.jmeterJavaHome ?? '').trim(),
      SBOT_JMETER_RESULT_DIR: join(dataDir, 'jmeter-results'),
    },
    timeout: { startup: 30000 },
    enabled: true,
  };
}

function expandEnv(input: string): string {
  let s = String(input ?? '').trim().replace(/^"|"$/g, '');
  s = s.replace(/%([^%]+)%/g, (_, k) => process.env[k] ?? '');
  s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, k) => process.env[k] ?? '');
  return s;
}

export function resolveJmeterBin(rawPath: string): string {
  const raw = expandEnv(rawPath);
  if (!raw) throw new Error('还没有填写 JMeter 地址');
  const isWin = process.platform === 'win32';
  const cands: string[] = [];
  if (existsSync(raw)) {
    if (statSync(raw).isFile()) return raw;
    if (statSync(raw).isDirectory()) {
      cands.push(join(raw, 'bin', isWin ? 'jmeter.bat' : 'jmeter'));
      if (isWin) cands.push(join(raw, 'bin', 'jmeter.cmd'));
      cands.push(join(raw, isWin ? 'jmeter.bat' : 'jmeter'));
    }
  } else if (!/[\\/]/.test(raw)) {
    return raw;
  } else {
    cands.push(raw);
  }
  for (const c of cands) {
    try { if (existsSync(c) && statSync(c).isFile()) return c; } catch { /* ignore */ }
  }
  throw new Error(`找不到 JMeter 可执行文件：${raw}（请填写 jmeter.bat 完整路径或 JMETER_HOME 目录）`);
}

export interface JmeterCheckResult {
  ok: boolean;
  bin?: string;
  version?: string;
  error?: string;
}

/** 设置页「检测 JMeter」：调用 jmeter --version 验证地址是否可用 */
export function checkJmeter(pathInput: string, javaHomeInput = ''): Promise<JmeterCheckResult> {
  return new Promise((resolveCheck) => {
    let bin = '';
    try {
      bin = resolveJmeterBin(pathInput);
    } catch (e) {
      resolveCheck({ ok: false, error: String((e as Error)?.message ?? e) });
      return;
    }
    const isWin = process.platform === 'win32';
    const env: NodeJS.ProcessEnv = { ...process.env };
    const jh = expandEnv(javaHomeInput);
    if (jh && existsSync(jh)) {
      env.JAVA_HOME = jh;
      env.PATH = join(jh, 'bin') + (isWin ? ';' : ':') + (env.PATH ?? '');
    }
    let child;
    try {
      if (isWin && /\.(bat|cmd)$/i.test(bin)) {
        const line = `"${bin}" --version`;
        child = spawn('cmd.exe', ['/d', '/s', '/c', `"${line}"`], { env, windowsHide: true, windowsVerbatimArguments: true });
      } else {
        child = spawn(bin, ['--version'], { env, windowsHide: true });
      }
    } catch (e) {
      resolveCheck({ ok: false, bin, error: String((e as Error)?.message ?? e) });
      return;
    }
    let out = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* ignore */ }
      resolveCheck({ ok: false, bin, error: '检测 JMeter 版本超时' });
    }, 25000);
    const onData = (d: Buffer) => { out += d.toString(); if (out.length > 8000) out = out.slice(-8000); };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolveCheck({ ok: false, bin, error: String(e?.message ?? e) });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = out.trim();
      const m = text.match(/5\.\d+(?:\.\d+)?/);
      if (code !== 0 && !m && !/Apache JMeter/i.test(text)) {
        resolveCheck({ ok: false, bin, error: `JMeter 检测失败（退出码 ${code}）：${text.slice(0, 400) || '无输出'}` });
        return;
      }
      const version = m ? `Apache JMeter ${m[0]}` : (text.split(/\r?\n/).find((l) => l.trim()) || 'JMeter 可用');
      resolveCheck({ ok: true, bin, version });
    });
  });
}
