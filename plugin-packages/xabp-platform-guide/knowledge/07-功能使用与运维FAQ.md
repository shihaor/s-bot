# 平台功能使用、配置与运维 FAQ

> 面向平台使用者/管理员的问题：系统初装、权限、系统参数、字典、监控升级、审计、关键操作审批、定时任务、消息发送、动态策略/大屏等。手册原文均在 `manuals/`；本文做索引与关键答案汇总。

## 一、系统初始化与日常使用

- 初装入口：首次访问平台前端，在登录页点「初始化系统安装」（系统状态不是 `NORMAL` 时显示）。按向导：模式（等保/分保等）与根机构名称 → 管理员初始化（自动建三员/两员，手册默认密码 `123456`，**首次登录必须修改**）→ 业务资源初始化（可上传子应用 ZIP）→ 系统参数初始化 → 菜单初始化 → 管理员类型权限初始化 → 管理员权限初始化 → 关键操作范围初始化 → 审计日志范围初始化 → 字典初始化 → 主题确认。
- 权限模型：账号/人员 → 角色类型（RoleType）→ 角色（Role）→ 菜单/按钮/URL 权限；角色类型和角色分别做菜单/接口授权，账号登录后菜单与权限按授权显示；网关 `SmallAuthFilter` 做接口级鉴权，`UrlController`/`UrlPermissionController` 管理 URL 资源，`IAuthOperatorExtend` 为授权扩展点。
- 系统监控：实时查看运行信息，配置告警阈值（系统参数 `MONITOR_SERVER_POINTER` 下 `MONITOR_SERVER_CPU_POINTER=100`、`MONITOR_SERVER_MEMORY_POINTER=80`、`MONITOR_SERVER_DISK_POINTER=80` 等）。
- 服务升级：平台 `rpm -Uvh xabp-server*.rpm`；组件（子应用）在「子应用管理/应用管理」中升级资源或删除后上传新版本；升级后注意缓存（`ESystemParamCache` 等）与 OIDC 密钥文件保留。
- 数据备份：基于数据库备份（备份 `SDT_RBAC`/对应库）；多实例时文件存储 `FILE_STORE_PATH` 也需共享/备份。

## 二、系统参数与字典（管理员常用）

来自《业务中台使用指南》附表与代码（`xacc-login/xabp-application-init-manager`）：

| 参数/键 | 示例/默认 | 说明 |
| --- | --- | --- |
| `LOGIN_CHECK_COMPONENT` | `passwordLogin`（手册示例有拼写 `passwordLoign`，**实际 Bean 名为 `passwordLogin`**） | 默认登录方式（`/login/in` 不带 loginMethod 时使用） |
| `LOGIN_MODE`（字典） | 子项 `passwordLogin`=口令登录、`RMSSingleCheckService`=单点登录(信任) | 登录页下拉框登录方式；新增自定义登录方式在此加子项（key=Bean 名） |
| `X_LOGIN_NUM_KEY` | `-1` | 每小时允许登录次数，`-1` 不限制 |
| `XABP_URL_OPEN`（系统常量可能为 `URL_OPEN`，以平台参数页为准） | — | 放开的 URL 列表（逗号分隔），写入 Redis `XABP:URL:OPEN`，网关白名单 |
| `ACCOUNT_LOCK_TIME` / `ACCOUNT_LOCK_NUMS`（代码常量 `ACCOUNT_RETRY_NUMS_KEY`） | `600000` / `5` | 账号锁定时长（毫秒）/密码错误重试次数 |
| `JWT_TOKEN_EXPIRE` | `6000000` 等 | Token 有效时长 |
| `CHECK_TOKEN` | `true/false` | 是否校验 token |
| `JWT_TOKEN_SECRET` | 示例值（不要照抄） | Token 密钥；HTTPS/网关调整时按需修改，修改会使旧 token 失效 |
| `XABP_PWD_MIN_LENGTH` / `XABP_PWD_REGEX` / `XABP_PWD_TIME_OUT` | `12` / `numberMatcher,englishMatcher,specialCharMatcher` / `604800000` | 密码最小长度、复杂度规则（数字/英文大小写/特殊字符）、过期时间 |
| `XABP_SYSTEM_TITLE` | 如「测试标题」 | 系统标题 |
| `XABP_SYSTEM_STATUS` | `NORMAL` | 系统状态，自动维护，不要随意改 |
| `XABP_LEVEL_CONSTANT` | `M级` | 分保密级常量（生产改正式名称） |
| `RBAC_MIDDLE_NOTICE_ADDRESS` / `RBAC_MIDDLE_AUDIT_URL` | — | 关键操作外部工作流通知/审批地址（未配则用内置最简流程） |
| `XABP_FLOW_MANAGER_IDENTITY` | `2` | 关键操作审批管理员 ID |
| `AS_ADDRESS` / `RMS_APP_ID` 等 | — | RMS 单点登录对接参数（`RmsConstants`，使用 RMS 登录时配置） |
| `MIJI`、`SM_LEVEL`、`ARCH`、`GATEWAY_FILTER`、`BACKEND_CACHE`、`MONITOR_SERVER_POINTER` 等字典 | 见手册 | 密级、涉密等级、架构、网关过滤器选项、qiankun 传递缓存类型、监控阈值 |

- 系统参数/字典可在「系统管理 → 系统参数 / 字典管理」维护；部分参数注入 JVM 内存缓存（`ESystemParamCache`/`EPermissionCache` 等），**多实例部署修改后需重启或广播刷新**。
- 字典表（手册附表）完整内容见 `manuals/06-业务中台使用指南.md` 末尾表格；其他字典键：`LOGIN_MODE`、`BACKEND_CACHE`（`LoginInfo`、`ThemeSetting`）、`GATEWAY_FILTER`（`CSRFTokenFilter`、`FloodProtectionFilter`、`ReplayAttackFilter`、`DynamicFilter`、`MiddleOperatorFilter`、`SmallAuthFilter`、`AuditLogFilter`、RewritePath 自监管上报）、`ARCH`、`MIJI`、`SM_LEVEL`、`MONITOR_SERVER_POINTER` 等。

## 三、审计日志（等保/分保 BM66）

- 模型：BM66 标准（subject/object/details），MD5/HMAC + salt 签名防篡改；双存储 `xabp-audit-orm-bm66` + `xabp-audit-orm-manager`；AOP 动态审计（`xabp-audit-helper-manager`）可在 `/audit/add` 配置功能点、SpEL 模板自动记录，一般不需要手工写审计代码。
- 审计管理 API（`/auditLog/**`）：接收、删除、查看、列表、导出、导入、验签、审批等；**所有 `/auditLog/**` 请求必须带 `XABP-AUDIT-TYPE: BM66`**，否则报 `321319`。上报接口 `/auditLog/received` 免登录 Token（在 RBAC 白名单中），外部系统上报使用 `xabp-audit-java-sdk`（见 `03-后端SDK与系统对接`）。
- 服务端配置：`xabp.audit.sign.secret: ${XABP_AUDIT_SIGN_SECRET:...}` 生产必须替换且多实例一致；导出/导入目录依赖 `FILE_STORE_PATH`；审计日志白名单不要整体放开 `/auditLog/**`。
- 常见问题（详见 `manuals/05-审计日志使用说明.md` 第五节）：返回 `321319` 是缺 `XABP-AUDIT-TYPE: BM66`；管理接口未登录/Token 丢失；上报成功却查不到（异步/存储配置）；验签失败（密钥不一致/数据被篡改）；查询字段有 snake_case；导出文件在 `FILE_STORE_PATH` 下等。

## 四、关键操作审批（关键 URL + 审批流程）

- 流程：授权管理员在「关键操作维护」选择模块与 URL（研发可协助确认 URL/参数、提供 Freemarker 模板），选择审批账号并提交 → 配置持久化数据库并缓存 Redis（`xabp:middle:operator:config` / 设计文档称 `KEY:XABP_MIDDLE_LIST`）；每次重启会更新 Redis 缓存。
- 运行时：请求经网关 `CSRFTokenFilter` 写入身份上下文 → `MiddleOperatorFilter` 对非 GET/OPTIONS/HEAD 请求查询 Redis 关键操作 URL 列表 → 命中则收集 query/pathVariables/body（Base64 放入 `XABP-MIDDLE-CONTEXT`）并调用 RBAC `/middle/audit` → 生成申请、发起审批流程（默认内置最简流程：申请 → 审批 → 执行；也可配置外部工作流接口 `RBAC_MIDDLE_AUDIT_URL` / `RBAC_MIDDLE_NOTICE_ADDRESS`）、通知审批人 → 审批通过后自动重放原请求（反射参数绑定、`REQUIRES_NEW` 事务、幂等 `FINISHED`）。
- 模板：Freemarker 模板基于当前登录人信息（`roleTypeName`、`account`、`linkMethod`、`parentOrgId`、`realName` 等）与被拦截请求参数；**不要在模板中输出密码等敏感信息**（申请内容/`PARAM_JSON` 会入库并发送审批消息）。手册示例：`${realName}申请删除ID为【${id}】的系统参数。`
- 审批人不能是申请人；配置快照固化；关键 URL 清单统一以平台为准，避免业务侧与平台重复审批/漏管。
- 前端任务列表可用 `/simple/task/listAll` 等接口；任务动态字段在 `varInfo` 数组（key/value/创建时间/描述等）。具体操作与模板语法见 `manuals/04-关键操作配置使用手册.md`、`manuals/12-关键操作授权详细设计.md`。

## 五、定时任务调度组件

- 两种使用方式：① 依赖形式引入 `com.sdt.xabp:xabp-timer-task-manager:${latest}`（Spring Boot 2.3.4）；② 直接使用能力共享平台（前端/接口），平台托管库表、调度与状态。
- 依赖方式：实现 `ITaskExecutor` 接口定义业务任务；通过 `ITaskManagerService` 或 `TaskManagerController`/自己的前端管理任务；任务调度在本地服务 `application.yml` 配置。
- 平台方式：任务提供方只需提供 HTTP 接口（支持 GET/POST、入参），返回统一格式 `{ code, success, msg, data }`；平台接口前缀 `/task`、`/task/executor`、`/task/executor/receive`；支持多节点锁、执行记录、远程 HTTP 任务、远程回调；集群部署注意节点抢占与状态检查。原文见 `manuals/13-定时任务调度组件使用手册.md`，代码在 `xabp-business-component-collections/xabp-timer-task-manager`。

## 六、消息发送工具包（`xabp-msg-sender-plugins`）

- 引入 `implementation 'com.sdt.xabp:xabp-msg-sender-plugins:1.0.0.0'`；业务中实现 `AbstractMessageSender` 即可按不同渠道发送 UDP/TCP 等协议消息；详见 `manuals/14-消息发送工具包使用手册.md` 与 `xabp-no-spring-plugins`。
- 站内通知/公告：`xabp-notice-info-manager` 提供 `/notice/add|delete|modify|listAll|publish|unPublish|top|unTop`，`INoticeHelper.sendNotice(entity)` 由接入方实现（如 item 平台实现 `targetType=mattermost` 时按 `targetId` 支持逗号分隔多频道发 Mattermost）；站内消息 `/message`、WebSocket `/sdt/ws/{userId}`（经网关 `/rbac/sdt/ws/{userId}`）配合 `xabp-message-info-manager`/`xabp-web-socket-plugins`。

## 七、其他组件速查

| 组件 | 说明 | 相关模块/手册 |
| --- | --- | --- |
| 动态策略 | 动态策略设计/条件规则能力 | `xabp-dynamic-strategy-manager`；`manuals/15-动态策略详细设计.md` |
| 动态大屏 | 大屏设计引擎、数据源/画布（`src/screen`） | `manuals/16-动态大屏.md` |
| 动态报表 | `xabp-dynamic-report-manager`（`/reports`） | `AGENTS.md` 模块表 |
| 最简流程 | 画布模型、HTTP/MySQL/Redis/ES/Python/Webhook 节点；`/simple/*`、`/nodeExecutor/*`、`/webhook/*` | `xabp-simple-flow-manager` |
| 动态表单 | 表单设计/存储/版本：`/form`、`/form/version`、`/form/link` | `xbpf-form` |
| 文件管理 | `/file`、`/file/version`，文件保存在 `FILE_STORE_PATH`，`/file/preview/{id}` 可访问；上传大小 ≤500MB（multipart 配置） | `xabp-local-file-manager` |
| 字典/菜单/参数/主题 | `/dictionary`、`/menus`、`/systemParam`、`/themeSetting` | 各 manager |
| 拓扑/任务设计 | `/topoInfo`、`/taskDesign` | `xabp-topo-design-manager`、`xabp-task-design-manager` |
| 系统升级/监控 | `/upgrade`、`/upgrade/record`、`/systemMonitor`、`/screen` | 对应 manager |
| ETL 数据采集平台 | 数据采集平台（手册原文仅图，文字极少） | `manuals/` 未收录或 `ETL数据采集平台` 文档 |
| Docker 部署能力共享平台 | `能力共享平台-部署docker`（docker-compose-mysql.yaml 等） | `manuals/17-能力共享平台部署Docker.md` |

## 八、运维与升级 FAQ

- **如何获取最新平台安装包**：内网 `http://10.201.1.19:80/artifactory/installer/xabp/xabp-server`（找最新版本目录）；业务模板/插件包在 Artifactory 对应目录，平台打包后会自动发版本公告到 Mattermost 等渠道。
- **平台启动日志**：`journalctl -u sdtxabp -f`；启停 `sh /opt/sdt/xabp/server/bin/startup.sh|shutdown.sh|status.sh`；配置 `/opt/sdt/xabp/server/conf/environment.conf`；网关配置 `/opt/sdt/xabp/server/gateway/conf/application-gateway.yml`。
- **升级平台**：`rpm -Uvh xabp-server*.rpm`；升级后确认数据库初始化脚本/方言兼容、`XABP_AUDIT_SIGN_SECRET` 一致、保留 OIDC `key-file`；升级日志见 `doc/升级日志.md`（本插件未收录该原文，可按需查仓库）。
- **多实例/集群**：数据库/Redis/`FILE_STORE_PATH` 共享；JVM 内存缓存（系统参数、权限、动态审计、Token 时间记录等）跨节点不会自动同步，需重启/刷新；OIDC 密钥文件各节点一致。
- **时区/乱码**：统一 UTF-8；达梦/Vastbase 注意字符集和字段字节长度；日志配置虽名 `*-log4j2.xml` 实为 Logback。
- **端口**：RBAC 8083、网关 HTTP 8080/HTTPS 8443、前端开发 3003、Nginx 80/443、审计独立部署旧文档 8086（当前 RBAC 集成）、子应用按 `config.json` 自定。端口被占用/防火墙未开是“服务起不来/访问不了”的常见原因。
- **账号密码/登录问题**：见 `04-登录方式拓展` 第六节；管理员忘记密码/锁定看 `ACCOUNT_LOCK_TIME`/`ACCOUNT_LOCK_NUMS`，超级管理员重置走平台管理员管理流程/数据库谨慎处理。
- **报问题时**：可到技术组件中心 `http://10.201.2.38:8085/item/index.html#/issue/list` 登记，带日志、版本、复现步骤。

> 手册索引：`manuals/06-业务中台使用指南.md`（系统初装/配置/运维/FAQ 原文）、`manuals/05-审计日志使用说明.md`、`manuals/04-关键操作配置使用手册.md`、`manuals/12-关键操作授权详细设计.md`、`manuals/13-定时任务调度组件使用手册.md`、`manuals/14-消息发送工具包使用手册.md`、`manuals/15-动态策略详细设计.md`、`manuals/16-动态大屏.md`、`manuals/17-能力共享平台部署Docker.md`。
