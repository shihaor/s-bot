#!/usr/bin/env node
/**
 * S-BOT XABP 低代码应用 MCP Server（纯 Node.js 标准库，stdio MCP 协议）。
 *
 * 功能：
 *  - 列出内置架构（前端 React / Vue 3，后端 Java）
 *  - 从应用模板仓库拉取代码，按选择的前后端架构精确裁剪顶层目录/文件
 *  - 改写 settings.gradle 的 rootProject.name 与核心服务 gradle.properties 的 POM_NAME / POM_DESCRIPTION
 *  - 检查 JDK 8 / 本地 Gradle / Node.js / npm / Git / 模板仓库 / Maven 仓库 / 数据库 / RBAC 环境
 *  - 调用本地 Gradle 编译后端并缓存运行时 classpath，调用 npm 安装依赖并构建前端
 *  - 用本地 JDK 直接后台运行后端主类（不依赖 Gradle daemon / bootRun），后台运行前端 Vite Dev Server
 *  - 停止服务、查看运行状态与日志
 *
 * 环境变量（由 plugin.json 渲染）：
 *  - LOWCODE_TEMPLATE_REPO、LOWCODE_APPS_ROOT、LOWCODE_GIT_PATH、LOWCODE_GIT_USERNAME、LOWCODE_GIT_PASSWORD、LOWCODE_GIT_BRANCH
 *  - LOWCODE_GRADLE_PATH、LOWCODE_JAVA_HOME、LOWCODE_NODE_PATH、LOWCODE_NPM_PATH、LOWCODE_NEXUS_URL
 *  - LOWCODE_BACKEND_PORT、LOWCODE_FRONTEND_PORT、LOWCODE_GIT_TIMEOUT_MS、LOWCODE_COMMAND_TIMEOUT_MS、LOWCODE_START_WAIT_MS、LOWCODE_MAX_OUTPUT_CHARS
 *
 * 数据库账号密码与 RBAC_ADDRESS 不作为插件配置，也不落盘：每次 lowcode_start_app 调用时通过工具参数传入，
 * 仅注入本次后端进程环境变量。
 */
import readline from 'node:readline';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  getConfig,
  listArchitectureText,
  truncateText,
} from './lib/core.mjs';
import { createApp, listAppsText } from './lib/git.mjs';
import { buildApp, checkEnv } from './lib/build.mjs';
import { logsApp, startApp, statusApp, stopApp } from './lib/runtime.mjs';

const SERVER_NAME = 'sbot-xabp-lowcode-mcp';
const SERVER_VERSION = '1.0.0';

const APP_ID_PROP = {
  type: 'string',
  description: '应用标识，四段格式 xxxx-xxxx-xxxx-xxxx，只允许英文字母、数字、下划线和连字符，例如 demo-order-service-app。它同时是应用目录名和 settings.gradle 的 rootProject.name。',
};

const TOOLS = [
  {
    name: 'lowcode_list_architectures',
    description: '列出低代码应用可选的前后端架构及各自保留的模板目录。当前内置：前端 React（business-fronted-react-template）或 Vue 3（business-fronted-vue3-template），后端 Java（保留 business-basic-core-server、business-basic-manager-template、business-safe-operator-plugins）。用户询问“新建应用能选什么架构”时先调用本工具。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'lowcode_create_app',
    description: '新建低代码应用：从模板仓库拉取代码到应用存放根目录下的应用标识目录，按所选前后端架构保留对应目录并清理其他顶层目录/文件，改写 settings.gradle 的 rootProject.name 与 business-basic-core-server/gradle.properties 的 POM_NAME/POM_DESCRIPTION，完成后返回本地代码路径和 IDEA 打开/配置开发环境的详细步骤。调用前必须向用户收集：应用名称 title、应用标识 appId（四段格式）、应用描述 description、前端架构 frontend（react 或 vue3）、后端架构 backend（java）。不会覆盖已存在的应用目录，也不会执行前端脚本。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: APP_ID_PROP,
        title: { type: 'string', description: '应用名称（中文/英文均可），写入 POM_NAME 和 IDEA 提示，例如 订单管理' },
        description: { type: 'string', description: '应用描述，写入 POM_DESCRIPTION，例如 订单全生命周期管理应用' },
        frontend: { type: 'string', enum: ['react', 'vue3'], description: '前端架构：react（React 18 + Vite）或 vue3（Vue 3 + Vite）' },
        backend: { type: 'string', enum: ['java'], description: '后端架构：当前仅支持 java（Spring Boot）' },
        gitBranch: { type: 'string', description: '可选：模板仓库分支，留空使用插件配置 gitBranch 或仓库默认分支' },
      },
      required: ['appId', 'title', 'description', 'frontend', 'backend'],
    },
  },
  {
    name: 'lowcode_list_apps',
    description: '列出应用存放根目录下已创建的低代码应用（含标识、名称、本地路径、前后端架构）。传 appId 时返回该应用的详细信息。用户询问“我有哪些应用/应用在哪”时调用。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string', description: '可选：只看某个应用的详细信息' },
      },
    },
  },
  {
    name: 'lowcode_check_env',
    description: '检查低代码应用开发与运行环境：模板仓库可达性、Git、JDK（要求 JDK 8 且有 javac）、本地 Gradle（建议 6.7.1）、Node.js 18+、npm、应用存放目录可写、Maven 仓库（Nexus）TCP 可达性；传入 dbUrl 可检查数据库 TCP 连通性，传入 rbacAddress 可检查 RBAC 服务 TCP 连通性。只检查版本与 TCP 连通性，不校验数据库账号密码。推荐在编译/启动前调用。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string', description: '可选：已创建的应用标识；传入后按该应用的 gradle.properties 中 NEXUS_URL 检查 Maven 仓库' },
        dbUrl: { type: 'string', description: '可选：本次准备使用的 JDBC URL；用于检查数据库 host:port 是否可达（不校验账号密码）' },
        rbacAddress: { type: 'string', description: '可选：本次准备使用的 RBAC 地址（host:port，例如 127.0.0.1:8083），用于 TCP 连通性检查' },
      },
    },
  },
  {
    name: 'lowcode_build_app',
    description: '编译/构建已创建的低代码应用。target=all（默认）同时编译后端和构建前端；backend 仅执行 Gradle :business-basic-core-server:classes 并解析缓存后端运行时 classpath；frontend 仅在所选前端目录执行 npm install（peer 冲突时自动用 --legacy-peer-deps 重试一次）与 npm run build。要求已配置 JDK 8 与本地 Gradle 6.7.1，且能访问模板的 Maven 仓库/Nexus。失败时返回末尾错误输出与排查建议。启动应用前应先编译成功。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: APP_ID_PROP,
        target: { type: 'string', enum: ['all', 'backend', 'frontend'], description: '编译目标：all（默认）、backend、frontend' },
      },
      required: ['appId'],
    },
  },
  {
    name: 'lowcode_start_app',
    description: '启动已编译的低代码应用（默认同时启动后端和前端）。启动后端前，必须在对话中向用户逐项询问并传入：dbUrl（JDBC URL）、dbUser、dbPassword，以及 RBAC_ADDRESS（rbacAddress，可为空但建议询问）；每次启动都要重新询问，不要复用上一次的数据库密码，也不要把密码写入文件/代码/插件配置。工具只把这些值注入本次后端进程的环境变量，不落盘。后端用本地 JDK 8 直接运行 com.sdt.basic.business.BasicBusinessServer，前端在对应模板目录执行 npm run dev；等待端口就绪后返回 PID、访问地址、日志路径。启动失败会自动清理本次已拉起的进程。若只想启动其中一个服务可传 backend:false 或 frontend:false（仅启动前端时不需要数据库参数）。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: APP_ID_PROP,
        backend: { type: 'boolean', description: '是否启动后端，默认 true；仅启动前端时传 false' },
        frontend: { type: 'boolean', description: '是否启动前端，默认 true；仅启动后端时传 false' },
        dbDialect: { type: 'string', description: '数据库方言，默认 org.hibernate.dialect.MySQL8Dialect（MySQL 8）' },
        dbDriver: { type: 'string', description: 'JDBC 驱动类，默认 com.mysql.cj.jdbc.Driver' },
        dbUrl: { type: 'string', description: 'JDBC URL，例如 jdbc:mysql://127.0.0.1:3306/item?useUnicode=true&characterEncoding=UTF-8&useSSL=false&serverTimezone=UTC&allowPublicKeyRetrieval=true。启动后端时必填，且数据库与库需提前创建。' },
        dbUser: { type: 'string', description: '数据库用户名。启动后端时必填。' },
        dbPassword: { type: 'string', description: '数据库密码。启动后端时必填（无密码时传空字符串）；仅用于本次启动，不保存。' },
        rbacAddress: { type: 'string', description: 'RBAC_ADDRESS，格式 host:port，例如 127.0.0.1:8083；每次启动时询问用户，开发阶段可为空。' },
      },
      required: ['appId'],
    },
  },
  {
    name: 'lowcode_stop_app',
    description: '停止由插件启动的后端/前端进程（按进程树强制结束，清理运行状态）。target=all 默认同时停止；也可只停 backend 或 frontend。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: APP_ID_PROP,
        target: { type: 'string', enum: ['all', 'backend', 'frontend'], description: '停止目标：all（默认）、backend、frontend' },
      },
      required: ['appId'],
    },
  },
  {
    name: 'lowcode_status',
    description: '查看低代码应用运行状态（后端/前端 PID、端口、访问地址、日志路径、是否真的在运行）。不传 appId 时返回所有应用的状态总览，传 appId 时返回该应用详情。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: { type: 'string', description: '可选：查看指定应用的状态' },
      },
    },
  },
  {
    name: 'lowcode_logs',
    description: '查看由插件启动的后端或前端日志末尾内容（默认各显示最后 80 行，最多 500 行）。用于排查启动失败、编译后运行异常、端口未监听等问题。',
    inputSchema: {
      type: 'object',
      properties: {
        appId: APP_ID_PROP,
        target: { type: 'string', enum: ['all', 'backend', 'frontend'], description: '查看哪一部分日志：all（默认）、backend、frontend' },
        lines: { type: 'integer', description: '每个日志文件显示末尾多少行，默认 80，范围 1-500' },
      },
      required: ['appId'],
    },
  },
];

export async function callTool(name, args = {}) {
  const toolArgs = args && typeof args === 'object' ? args : {};
  switch (name) {
    case 'lowcode_list_architectures':
      return listArchitectureText();
    case 'lowcode_create_app':
      return createApp(toolArgs);
    case 'lowcode_list_apps':
      return listAppsText(toolArgs);
    case 'lowcode_check_env':
      return checkEnv(toolArgs);
    case 'lowcode_build_app':
      return buildApp(toolArgs);
    case 'lowcode_start_app':
      return startApp(toolArgs);
    case 'lowcode_stop_app':
      return stopApp(toolArgs);
    case 'lowcode_status':
      return statusApp(toolArgs);
    case 'lowcode_logs':
      return logsApp(toolArgs);
    default:
      throw new Error(`未知工具：${name}`);
  }
}

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function logErr(msg) {
  try { process.stderr.write(`[xabp-lowcode-mcp] ${msg}\n`); } catch { /* ignore */ }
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
        const rawText = await callTool(name, args);
        const text = truncateText(String(rawText ?? ''), Math.max(getConfig().maxOutputChars, 16000));
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } });
      } catch (e) {
        const rawText = String(e?.message ?? e);
        const text = truncateText(rawText, Math.max(getConfig().maxOutputChars, 16000));
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `执行失败：${text}` }], isError: true } });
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
  process.on('uncaughtException', (e) => logErr(`uncaught: ${String(e?.stack ?? e)}`));
  process.on('unhandledRejection', (e) => logErr(`unhandled: ${String(e?.stack ?? e)}`));
  logErr(`ready (${SERVER_NAME} v${SERVER_VERSION})`);
}

let isMain = false;
try {
  if (process.argv[1]) isMain = pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
} catch { isMain = false; }
if (isMain) startServer();
