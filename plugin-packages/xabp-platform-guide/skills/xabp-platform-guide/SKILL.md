---
name: xabp-platform-guide
description: XABP-RBAC 平台（能力共享平台/安全业务平台/业务中台）使用答疑技能。当用户询问如何接入平台、业务模板/Gradle 模块开发、SDK 使用、登录方式拓展（第三方登录、自定义 ILoginCheckService、businessLogin 网关、OIDC 客户端）、第三方应用 ZIP 包放哪个目录会自动加载/启动、子应用 JavaJar/Docker/Frontend 部署、qiankun 前端微应用/iframe、网关鉴权与过滤器、审计、关键操作审批、定时任务、消息发送、系统参数/字典、安装部署升级与故障排查等问题时使用。通过 xabp_platform_* 工具检索内置指南与手册原文后再回答。
---

# XABP 平台使用答疑

本技能配套一个本地知识库（`knowledge/` 专题指南 + `manuals/` 平台文档/手册原文），通过 MCP 工具查询，不需要联网。

## 工具与使用纪律

- `xabp_platform_search(query, limit?)`：先检索。用用户问题里的核心词（中文 2-4 字关键词、英文标识符如 `FILE_STORE_PATH`、`ILoginCheckService`、`config.json`、`businessLogin`、`OIDC`）。
- `xabp_platform_get_doc(doc_id, section?, max_chars?)`：读取命中章节的完整步骤、代码、配置；涉及具体操作/字段/路径时必须读原文，不要只凭片段编造。
- `xabp_platform_list_docs(category?)`：浏览全部专题指南（`guide`）与手册原文（`manual`）。

回答纪律：

1. **先查后答**：不确定或涉及具体类名/配置键/目录/接口时，先调用 `xabp_platform_search`，必要时 `xabp_platform_get_doc`。
2. **区分来源与时效**：`01~07` 专题指南是根据平台仓库代码 + 手册整理的，**代码行为与手册冲突时以代码为准，并同时说明手册写法**（典型：离线 ZIP 目录，见下）。`manuals/` 是手册原文，可能比代码旧。
3. **给出可执行答案**：步骤、路径、配置片段、代码示例、验证/排查命令；涉及类名/Bean 名/接口路径/配置键保持原样精确。
4. **安全**：手册/代码里的默认密码（如 `123456`）、示例密钥、内网地址仅作示例，提醒用户按实际环境替换并修改默认口令；不要把真实密码/密钥写进配置示例里。
5. **不编造**：知识库没有的细节，明确说“内置文档未覆盖”，给出最接近的文档依据和下一步建议（查最新仓库/问平台维护者/技术组件中心提单），不要臆测。
6. 回答用中文；问题模糊时先给最可能的答案，再问一个澄清问题。

## 高频问题速查（完整细节用工具查）

### 1. 要接入平台，如何接入？

先判断用户是哪种“接入”：

- **基于平台开发业务应用**：技术组件中心低代码创建/拉模板（React/Vue3 + Java 业务模板）→ 本地开发（JDK 8 + Gradle 6.7.1，配置 `DB_*`、`RBAC_ADDRESS`，前端 `npm/pnpm run dev`）→ GitLab CI 打包 RPM → `rpm -ivh` 安装 → 系统初装。模板新增后端模块目录必须 `xxxx-xxxx-xxxx-xxxx` 四段，模块 `build.gradle` 要 `jar.enabled=true`、`bootJar.enabled=false`，非主应用包下必须 `AutoConfigure + META-INF/spring.factories`。详见 `02-快速接入与开发部署`、`manuals/08-业务模板使用手册.md`。
- **已有 Java 系统调用平台/被平台托管**：引 `xabp-sdk-rbac-plugins` → 配 `xabp.sdk.address`、`system.name`、`system.autoConfig=true`（自动注册 `/childApp/resources/online`）；身份透传靠网关注入 `BUSINESS_USER_INFO` + SDK `HttpRequestFilter` → `LoginHolder.getUser()`；前端请求经网关 `/rbac/**`，接口需 URL 权限登记授权。详见 `03-后端SDK与系统对接`。
- **老 MVCSH 应用对接**：前端带 Cookie `MVCSH_SESSIONID=XXXXX`；MVCSH 提供 `**.external.**` 身份接口返回 `roleTypeId/roleId/userName/userId/parentOrgName/roleTypeName/parentOrgId/roleName/account`；网关路由挂 `MvcshSessionCheckFilter`；业务用 `UserInfoContext.getUserInfo()`。详见 `03` 第四节、`manuals/09-如何和MVCSH对接.md`。
- **子应用 ZIP 托管**：见下面第 3 条。
- **第三方系统用平台账号单点登录**：登记 OIDC 客户端（clientId/clientSecret/redirectUris），对方走平台 OIDC 授权码流程。详见 `04-登录方式拓展` 方案 C。

### 2. 如何在第三方拓展平台的登录方式？

三条路，按对方诉求选：

- **方案 A：网关 `businessLogin`（手册推荐，业务系统已有自己的登录）**：网关路由加 `metadata.businessLogin: true`，`uri` 指向业务登录接口（手册约定前端调用 `/auth/extend/${登录方式}`）；业务接口校验设备/票据后返回**统一格式** `{ "code": 0, "msg": "成功", "success": true, "data": "平台账号" }`；`BusinessLoginGlobalFilter` 拦截响应，取 `data` 账号调用 RBAC `/login/inByMethod`，body `{account, loginMethod:"IDLogin"}`，把 RBAC 的 `Result<LoginResponse>` 和 `Set-Cookie` 透传回浏览器。注意：`data` 必须是平台已有账号（RBAC `ManagerAccount` 存在）；`IDLogin` 免密，业务接口必须真正校验凭证，且 8083 不要暴露给不可信来源。
- **方案 B：自定义 `ILoginCheckService` Bean（平台原生登录方式）**：实现 `check(account,password,lockTimes,retryNums)` + `loginName()`；`@Component("beanName")` 注册（Bean 名即 `loginMethod`）；可继承 `BaseLogin` 复用 `login(ManagerEntity)`；失败抛 `LoginPackageException`；独立模块要 `spring.factories` 自动装配。前端登录页下拉读字典 `LOGIN_MODE` 的 children（`key`=Bean 名、`value`=显示名），并在 `xabp-rbac-react-platform/src/pages/login/form/index.tsx` 为新模式加 UI 分支（代码只特判 `passwordLogin`/`encPasswordLogin` 和 `RMSSingleCheckService`，其他模式目前落到 KEY 占位页）。`/login/inByMethod` 指定方式登录，`/login/in` 用默认 `LOGIN_CHECK_COMPONENT`。
- **方案 C：OIDC（平台作为 IdP 给第三方系统单点登录）**：`xabp.oidc.enabled/issuer/login-url/key-file`（或 `OIDC_ENABLED/OIDC_ISSUER/OIDC_LOGIN_URL`）；管理页「OIDC 客户端管理」或 `/oidc/client/add|modify|get/{id}|delete/{id}|listAll` 登记 `clientId/clientSecret/redirectUris(逗号分隔)/enabled/name/accessUrl`；端点：`/.well-known/openid-configuration`、`/oauth/authorize`、`/oauth/token`、`/oauth/jwks`、`/oauth/userinfo`；授权码流程、`client_secret_basic`、RS256 id_token（`preferred_username` 为账号），授权码 300s、token 3600s；保留 `key-file`。`issuer` 必须外部可达并匹配实际访问地址。
- 细节、代码模板与排查见 `04-登录方式拓展`、`manuals/07-登录方式拓展.md`、`manuals/06-业务中台使用指南.md`（如何拓展登录方式/字典表）。

### 3. 第三方应用制作 ZIP 包后放在哪个目录下平台会自动拉起来？

- **手册说法**：《业务中台使用指南》离线接入写“放在 `/opt/sdt/xabp/server/data/app/` 目录下，平台启动时自动加载资源并启动”。
- **代码实际行为**：`ChildAppInfoServiceImpl.initApp()` 在 RBAC 启动时用 `fileManagerProperties.getStorePath()`（`xabp.xbpf.file.store-path` = 环境变量 `FILE_STORE_PATH`）列出该目录**直接子层的 `.zip`**，逐个导入；RPM `config.sh` 单机默认 `FILE_STORE_PATH=/opt/sdt/xabp/server/data/`。也就是说当前代码扫描的是 `FILE_STORE_PATH` **根目录**而不是其下 `app/` 子目录（除非该环境把 `FILE_STORE_PATH` 就配成 `.../data/app/` 或部署版本代码不同）。先 `grep FILE_STORE_PATH /opt/sdt/xabp/server/conf/environment.conf` 确认实际路径；按手册放 `data/app/` 不生效就放到 `FILE_STORE_PATH` 根目录，排查日志。
- **触发时机**：只在 RBAC 服务启动时扫描一次（`@PostConstruct`），**不是运行期文件监听**；放好后需重启（`systemctl restart sdtxabp`）。导入完成后异步 `startApps()` 拉起 JavaJar/Docker 应用；Frontend 只解压静态资源不启进程（`startApps` 跳过 Frontend，访问路径 `/rbac/childApp/apps/<predicates>`）。
- **ZIP 必须包含**：根目录 `config.json`（`ChildAppUpload` 结构：`title`、`describe`、`appInfo`），以及资源：JavaJar → 根层 `*.jar`；Docker → 根层 `*.tar`；Frontend → 找到含 `index.html` 的目录（最多向下 2 层，如 `dist/`）。`appInfo` 关键字段：`resourceType`（`JavaJar|Docker|Frontend`）、`appName`（唯一）、`address`、`predicates`、`version`、`filters`、`extendProps.startProps/logPath/routeList`、`javaProps`。
- **坑**：`title`/`appName` 重复会失败（`appName` 重复报不允许重复上传）；**导入成功后把 ZIP 移出自动扫描目录**，否则每次重启重复扫描冲突；`FILE_STORE_PATH` 目录需存在且有读写权限；集群用共享存储；ZIP/JAR/TAR 放在根层，前端 `dist` 可有一层目录；导入失败看日志 `处理 ZIP 包失败` / `初始化应用失败` / `子应用包处理成功`。详见 `05-第三方应用ZIP包与子应用部署`。

### 4. 其他常见问题速查

- **端口/运行单元**：RBAC 主服务 8083（内含审计等模块）、网关 HTTP 8080/HTTPS 8443、前端开发 3003、Nginx 80/443；外部 item 平台 `10.201.2.38:8085`。
- **技术栈**：Java 8 + Spring Boot 2.3.4 + Gradle 6.7.1 + Spring Cloud Gateway + JPA（MySQL/达梦/海量）+ Redis + React/Vite/qiankun；**不是** Spring Boot 3。
- **SDK**：`com.sdt.xabp:xabp-sdk-rbac-plugins`（当前仓库 1.0.3.28）；`RBACCache.INSTANCE.setAddress`、`UrlFilterCache.INSTANCE.setEnable`；`HttpRequestFilter` 解析 `BUSINESS_USER_INFO`/旧 `XABP-LOGIN-INFO` → `LoginHolder.getUser()`；自动注册必须显式 `system.autoConfig=true` + `system.name`。
- **网关过滤链**：`CSRFTokenFilter`（Token/白名单）、`BusinessUserInfoHeaderFilter`（身份头）、`SmallAuthFilter`（URL 权限 `/permission/urlCheck`）、`MiddleOperatorFilter`（关键操作审批）、`ReplayAttackFilter`、`FloodProtectionFilter`、`AllowViewIPFilter`、`DynamicFilter`、`MvcshSessionCheckFilter`、`BusinessLoginGlobalFilter`。
- **审计**：`/auditLog/**` 必须带 `XABP-AUDIT-TYPE: BM66`（否则 321319）；外部上报用 `xabp-audit-java-sdk`（`AuditLogJavaSDK(baseUrl, EAuditType.BM66, appSecret)`，请求头 `appSecret`，平台当前未严格校验 secret）；`XABP_AUDIT_SIGN_SECRET` 多实例一致；内部优先 AOP 动态审计。
- **关键操作审批**：授权管理员配置关键 URL + Freemarker 模板（可用 `${realName}`、`${account}` 等登录人字段和请求参数；不要输出密码等敏感字段）→ Redis 缓存 → 网关 `MiddleOperatorFilter` 拦截 → `/middle/audit` 发起内置最简流程（或外部流程）→ 审批通过自动重放。
- **定时任务**：依赖 `xabp-timer-task-manager`（实现 `ITaskExecutor`）或直接用平台 `/task` 能力；远程 HTTP 执行器接口返回 `{code,success,msg,data}`。
- **消息发送**：`com.sdt.xabp:xabp-msg-sender-plugins:1.0.0.0`，继承 `AbstractMessageSender`；站内通知/公告走 `/notice/**`。
- **前端微前端**：qiankun 改造（public-path、`__POWERED_BY_QIANKUN__`、`bootstrap/mount/unmount`、props.container/onStateUpdate、路由 base+hash、webpack UMD + CORS）；平台用 `BACKEND_CACHE` 字典传 `LoginInfo`/`ThemeSetting`；参考 `manuals/11-qiankun微应用改造文档.md`；老页面可先用 iframe。
- **安装部署**：先建数据库（如 `SDT_RBAC`）→ `rpm -ivh xabp-server-*.rpm` → `sh /opt/sdt/xabp/server/bin/config.sh`（选单机/集群、数据库、`REFRESH_ENABLED=y`）→ `systemctl start sdtxabp` / `journalctl -u sdtxabp -f` → 前端系统初装（默认管理员密码 `123456` 首次登录务必修改）。
- **配置/参数**：`application-env.yml` 白名单、`FILE_STORE_PATH`、OIDC；`application-db.yml` 的 `DB_*`、`REDIS_URL`；系统参数 `LOGIN_CHECK_COMPONENT`、`ACCOUNT_LOCK_TIME`、`ACCOUNT_LOCK_NUMS`、`JWT_TOKEN_EXPIRE`、`CHECK_TOKEN`、`XABP_URL_OPEN` 等；多实例缓存需重启刷新。
- **升级/排障/更多组件**：动态策略、大屏、ETL、Docker 部署等见 `07-功能使用与运维FAQ` 与 `manuals/`。

## 推荐查询路径

1. 把用户问题改写成 2-5 个关键词调用 `xabp_platform_search`（如 `ZIP 自动加载 目录`、`登录方式拓展 ILoginCheckService`、`OIDC client_secret_basic`）。
2. 选最相关的 1-3 个命中结果，调用 `xabp_platform_get_doc(doc_id, section)` 读详情（尤其是配置片段、字段表、代码示例、路径）。
3. 如果命中来自 `manuals/` 且与专题指南/代码有冲突（例如离线 ZIP 目录），回答中明确说明“手册写 X，代码实际 Y，如何确认”。
4. 回答结构建议：**结论 → 操作步骤/配置示例 → 注意事项/常见坑 → 依据（文档/手册/类名）**；最后可提示若仍无法解决可到技术组件中心提单或查看仓库最新代码。
