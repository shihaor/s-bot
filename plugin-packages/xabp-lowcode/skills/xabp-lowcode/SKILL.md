---
name: xabp-lowcode
description: 使用 XABP 低代码应用插件创建本地应用：拉取模板并按 React/Vue 3 + Java 架构精确裁剪目录、改写 Gradle 配置、返回 IDEA 开发环境指引，并完成环境检查、本地编译、后台启动、停止、状态与日志查看。适用于用户提出新建低代码应用、拉取应用模板、编译/启动/排查低代码应用等场景。
---

# XABP 低代码应用开发流程

本插件的 MCP 工具由 `xabp-lowcode-mcp` 提供，全部在本地执行：Git 拉取模板、Gradle 编译后端、JDK 直接运行后端主类、npm 构建/启动前端。插件不依赖原低代码 Java 服务，也不会把应用代码或数据库密码发送到外部。

## 1. 内置架构与目录规则

| 架构 | 可选值 | 保留目录 |
| --- | --- | --- |
| 前端 | `react`（React 18 + Vite + Ant Design） | `business-fronted-react-template` |
| 前端 | `vue3`（Vue 3 + Vite + Ant Design Vue） | `business-fronted-vue3-template` |
| 后端 | `java`（当前唯一后端） | `business-basic-core-server`、`business-basic-manager-template`、`business-safe-operator-plugins` |

所有应用都会精确保留以下根目录项：`.git`、`scripts`、`.gitignore`、`.gitlab-ci.yml`、`build.gradle`、`gradle.properties`、`gradlew`、`gradlew.bat`、`publish.gradle`、`Readme.md`、`settings.gradle`。

- 目录裁剪使用**精确白名单匹配**，不会出现 `business-basic-*` 前缀误保留。
- 未选择的前端模板目录和其他临时文件（如 `.idea`、`.gradle`、`*.iml`）会被清理，并返回「已清理」清单。
- 前后端架构都必须选择；应用标识同时是目录名和 `settings.gradle` 的 `rootProject.name`。

## 2. 创建应用（lowcode_create_app）

调用前在对话中收集并确认：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `title` | 是 | 应用名称（写入 `POM_NAME`），可中文，例如 `订单管理` |
| `appId` | 是 | 四段格式 `xxxx-xxxx-xxxx-xxxx`，仅字母/数字/下划线/连字符，例如 `demo-order-service-app` |
| `description` | 是 | 应用描述（写入 `POM_DESCRIPTION`） |
| `frontend` | 是 | `react` 或 `vue3` |
| `backend` | 是 | `java` |
| `gitBranch` | 否 | 覆盖插件配置的模板分支 |

执行动作（全部成功才返回；失败自动删除本次生成的目录，不覆盖已有目录）：

1. `git clone` 插件配置的模板仓库到 `<应用存放根目录>/<appId>`；如配置了 Git 账号/密码，仅以临时 HTTP Basic 认证头传给本次 Git 命令，不写入 remote。
2. 按白名单保留顶层项，其余删除。
3. 校验所选后端/前端目录是否都存在；缺失则报模板不匹配并回滚。
4. `settings.gradle`：将 `rootProject.name` 改为 `appId`；若模板 `include` 了已被裁剪的模块，则同步移除对应 include。
5. `business-basic-core-server/gradle.properties`：替换 `${POM_NAME}` 为 `title`，`${POM_DESCRIPTION}` 为 `description`；若模板没有占位符则改写同名属性行。
6. 返回：本地代码路径、保留/清理目录、被移除的 include，以及 IDEA 配置指引。

**创建成功后必须在回复中告知用户本地代码路径，并转述以下 IDEA 指引：**

1. 用 IntelliJ IDEA 打开创建返回的根目录（File → Open）。
2. Project SDK 与 Gradle JVM 均选择 **JDK 8**（模板 `sourceCompatibility=1.8`，Gradle 6.7.1）。
3. Gradle 使用**本地 Gradle**（Specified location / Local installation，指向插件配置的 `gradlePath` 或 Gradle 安装目录），不要依赖模板中不完整的 `gradlew`。
4. 等待 Gradle 同步；首次需可访问模板 `gradle.properties` 的 `NEXUS_URL`（默认 `http://10.201.1.15:8081/nexus/...`）。
5. 后端：运行主类 `com.sdt.basic.business.BasicBusinessServer`，配置环境变量：
   - `DB_DIALECT=org.hibernate.dialect.MySQL8Dialect`
   - `DB_DRIVER=com.mysql.cj.jdbc.Driver`
   - `DB_URL=jdbc:mysql://127.0.0.1:3306/<dbName>?useUnicode=true&characterEncoding=UTF-8&useSSL=false&serverTimezone=UTC&allowPublicKeyRetrieval=true`
   - `DB_USER=<数据库用户>`
   - `DB_PASSWORD=<数据库密码>`
   - `RBAC_ADDRESS=<host:port，例如 127.0.0.1:8083>`
   后端默认端口 `8090`。
6. 前端：在 IDEA Terminal 进入所选前端目录执行 `npm install`、`npm run dev`，访问 `http://localhost:3002`（如端口冲突需调整 `vite.config.ts`）。前端 `.env.development` 默认代理 `127.0.0.1:8090`。
7. Git 的 `origin` 仍指向模板仓库：建议改名为 `template`，再添加用户自己的代码仓库 remote，避免误推模板仓库。

## 3. 环境检查（lowcode_check_env）

建议在编译/启动前先调用，可带 `appId`、`dbUrl`、`rbacAddress`。检查项与判定：

| 检查 | 通过条件 | 失败/警告后的处理 |
| --- | --- | --- |
| 模板仓库 | `git ls-remote <repo> HEAD` 成功 | 检查模板地址、内网/VPN、`gitBranch`、Git 账号密码/Token |
| Git | 可执行且 `--version` 成功 | 配置 `gitPath` 或加入 PATH |
| JDK 8 | 有 `java` 与 `javac`，版本为 1.8 | 配置 `javaHome` 指向 JDK 8 根目录；JRE 或 JDK 11/17 不通过 |
| 本地 Gradle | 可执行且 `--version` 成功；非 6.7.1 仅警告 | 配置 `gradlePath` 指向 `gradle.bat`/`bin/gradle` 或安装目录 |
| Node.js | 版本 ≥ 18 | 配置 `nodePath` 或更新 PATH |
| npm | `npm -v` 成功 | 配置 `npmPath` 或修复 Node 安装 |
| 应用存放目录 | 可创建/可写 | 检查 `appsRootDir` 权限与磁盘 |
| Maven 仓库（Nexus） | TCP 可达 | 不可达仅警告；首次下载依赖会失败，需检查网络/代理或使用已有缓存 |
| 数据库 | 传入 `dbUrl` 且 host:port TCP 可达 | 失败则先启动数据库、建库、检查地址端口与远程访问权限 |
| RBAC | 传入 `rbacAddress` 且 TCP 可达 | 不可达仅警告；开发阶段可空，联调前需启动 RBAC |

说明：只检查版本与 TCP 连通性，**不校验**数据库或 RBAC 的账号密码。有失败项时先修复再编译/启动。

## 4. 编译构建（lowcode_build_app）

参数：`appId`，`target`=`all`（默认）|`backend`|`frontend`。

- **后端**（target 含 backend）：
  1. 校验 JDK 8 + 本地 Gradle。插件优先用 `java -classpath <Gradle 目录>/lib/gradle-launcher-*.jar org.gradle.launcher.GradleMain ...` 直接启动 Gradle 6.7.1（避免 Windows `gradle.bat` 批处理兼容问题），找不到 launcher jar 时回退到 `gradlePath`。
  2. 执行 `gradle :business-basic-core-server:classes --console=plain`（工作目录为应用根目录）。
  3. 成功后通过插件自带的 init 脚本 `mcp/print-classpath.init.gradle` 执行 `gradle -q -I <init> :business-basic-core-server:sbotPrintRuntimeClasspath`，解析 `___SBOT_CP_BEGIN___` 与 `___SBOT_CP_END___` 之间的 `runtimeClasspath`，缓存到插件数据目录 `classpath/<appId>.json`。
- **前端**（target 含 frontend）：
  1. 在所选前端目录执行 `npm install --no-audit --no-fund`（Windows 下经 `node.exe <npm-cli.js>` 直接执行，避免 `npm.cmd` 包装问题）；若失败信息包含 `ERESOLVE` / peer dependency，自动加 `--legacy-peer-deps` 重试一次。
  2. 安装成功后执行 `npm run build`。
- 返回每一步成功/失败、耗时；失败时附带末尾错误输出片段（受 `maxOutputChars` 限制）和排查建议。
- 后端失败常见原因：JDK 非 8 / 配置成 JRE、Gradle 版本不兼容、Nexus 不可达或证书问题、模板模块名被改动（Gradle 要求子模块名匹配 `xxxx-xxxx-xxxx-xxxx`）、依赖缓存损坏。
- 前端失败常见原因：Node 版本过低、npm registry 不可达、peer 依赖冲突（已自动重试）、模板 TypeScript 类型错误。

## 5. 启动应用（lowcode_start_app）

**每次启动后端前，必须在对话中重新询问用户本次的：**

- `dbUrl`：完整 JDBC URL（数据库与库需提前创建）
- `dbUser`：数据库用户名
- `dbPassword`：数据库密码（无密码时显式传空字符串）
- `rbacAddress`：`RBAC_ADDRESS`，格式 `host:port`（开发阶段可为空，但应询问）
- 可选 `dbDialect`（默认 `org.hibernate.dialect.MySQL8Dialect`）、`dbDriver`（默认 `com.mysql.cj.jdbc.Driver`）

不要复用上一次的密码，不要写入插件配置、应用代码、状态文件或长期记忆，也不要在回复中回显密码。`backend:false` 时只启动前端，不需要数据库参数；`frontend:false` 时只启动后端。

执行动作：

1. 校验应用存在、未在运行、目标端口未被占用。端口以插件配置为准：后端默认 `8090`（`backendPort`），前端默认 `3002`（`frontendPort`）；启动成功后以工具返回的访问地址为准。
2. 后端：
   - 校验 JDK 8；确认已编译（存在 `business-basic-core-server/build/classes/java/main/com/sdt/basic/business/BasicBusinessServer.class`）；读取缓存的运行时 classpath（无缓存时重新解析）。
   - 以应用根目录为 cwd，后台启动 `java -cp <runtimeClasspath> com.sdt.basic.business.BasicBusinessServer`，日志写入 `<数据目录>/logs/<appId>-backend.log`。
   - 环境变量注入：`DB_DIALECT`、`DB_DRIVER`、`DB_URL`、`DB_USER`、`DB_PASSWORD`、`RBAC_ADDRESS`、`SERVER_PORT`、`JAVA_HOME`；仅本次进程可见。
3. 前端：
   - 确认 `node_modules` 已安装；在所选前端目录后台执行 `npm run dev -- --host 127.0.0.1 --port <frontendPort>`（Windows 下经 `node.exe <npm-cli.js>` 启动，保证输出写入日志且可按 PID 树停止），日志写入 `<数据目录>/logs/<appId>-frontend.log`。
4. 等待端口监听（最长 `startWaitMs`，默认 120 秒）。失败时终止本次已拉起的进程、清理本次状态，返回日志末尾与常见原因。
5. 成功后保存状态（仅 PID、端口、地址、日志路径、启动时间、命令，不含任何数据库凭据），返回访问地址、PID、日志路径。

说明：后端不使用 `bootRun`（避免 Gradle daemon 子进程难以停止），直接用本地 JDK 运行编译产物和缓存的 classpath，`lowcode_stop_app` 可准确结束进程树。

## 6. 停止、状态与日志

- `lowcode_stop_app`：参数 `appId`、`target`=`all`（默认）|`backend`|`frontend`。按进程树强制结束并清理状态；进程已不存在时清理过期状态。
- `lowcode_status`：不传 `appId` 查看全部应用；传 `appId` 查看该应用。会检查 PID 是否存活、端口是否监听；即使状态文件记录 PID，进程已退出也会显示未运行。
- `lowcode_logs`：参数 `appId`、`target`（默认 all）、`lines`（默认 80，最大 500）；读取日志文件末尾最多约 256 KB 后取末尾行。状态文件缺失时回退到默认日志路径。

## 7. 典型对话流程

1. 用户：「新建一个应用」
2. 助手：列出 React / Vue 3 + Java；询问应用名称、四段应用标识、描述、前端选择。
3. 助手调用 `lowcode_create_app`，返回代码路径与 IDEA 指引，并询问是否继续检查环境/编译/启动。
4. 用户确认启动 → 助手先 `lowcode_check_env`，修复失败项后 `lowcode_build_app`。
5. 构建成功后，助手询问本次数据库 JDBC URL、用户名、密码、RBAC_ADDRESS。
6. 用户提供 → 助手调用 `lowcode_start_app`，返回后端/前端地址、PID、日志路径。
7. 用户要求停止/查看日志 → `lowcode_stop_app` / `lowcode_logs` / `lowcode_status`。

## 8. 安全与限制

- 插件不执行模板仓库中的前端脚本，前端构建/启动只通过本地 npm 执行模板既有 scripts。
- 不覆盖已存在的应用目录；所有创建失败自动回滚删除本次目录。
- Git 密码加密保存在 S-BOT 配置中且不回显；仅在 Git 子进程参数中临时用于 HTTP 认证头，不写入应用 remote 地址。
- 数据库密码、RBAC 地址不写入状态文件/配置/日志；但会作为工具调用参数出现在当前对话上下文中，回复时不要复述密码。
- 本机需预先具备：Git、JDK 8、Gradle 6.7.1、Node.js 18+ 与 npm，以及模板仓库、Nexus、数据库的可达性；插件不负责安装这些外部软件或创建数据库。
- 应用标识必须为四段格式 `xxxx-xxxx-xxxx-xxxx`，与模板 `build.gradle` 对子模块名的校验及原低代码前端表单保持一致。
