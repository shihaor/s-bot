# 后端 SDK 与系统对接

> 适用：已有 Java（Spring Boot）系统/业务模板应用需要读取平台数据、自动注册子应用、获取当前登录用户、上报审计、对接老 MVCSH 体系等。登录方式扩展见 `04-登录方式拓展`；脱离平台的 ZIP 子应用部署见 `05-第三方应用ZIP包与子应用部署`。

## 一、接入方式总览

| 方式 | 适用场景 | 关键点 |
| --- | --- | --- |
| RBAC Java SDK（`xabp-sdk-rbac-plugins`） | 业务应用想调用平台接口（人员/机构/字典/菜单/系统参数/定时任务/WebSocket）、自动注册为子应用、获取当前用户 | 引 jar + 配置 `xabp.sdk.address`、`system.name`、`system.autoConfig=true`；请求经网关并经过 `HttpRequestFilter` 拿到 `BUSINESS_USER_INFO` |
| 子应用 ZIP / 子应用管理 | 希望由平台托管运行 Java JAR/Docker/前端静态资源，自动分配路由/静态目录 | `config.json` + 资源包；离线目录或页面上传，见 `05` |
| 登录扩展 / OIDC | 第三方登录方式或第三方系统使用平台账号单点登录 | 见 `04-登录方式拓展` |
| MVCSH 对接 | 老 MVCSH（Spring MVC + JAR 内嵌登录/RBAC）项目接入统一网关 | 前端带 Cookie `MVCSH_SESSIONID`；MVCSH 提供身份接口；网关挂 `MvcshSessionCheckFilter` |
| 审计 SDK | 跨进程/无法改造 AOP 的业务系统向平台上报 BM66 审计 | `xabp-audit-java-sdk`，请求头 `XABP-AUDIT-TYPE: BM66` |
| 业务模板 | 基于平台框架开发新应用并发布 RPM | 见 `02-快速接入与开发部署` |

## 二、RBAC Java SDK（`xabp-sdk-rbac-plugins`）

- 坐标：`com.sdt.xabp:xabp-sdk-rbac-plugins`（当前仓库 `gradle.properties` 版本 `1.0.3.28`，实际以 Nexus/平台最新为准），Gradle：

```groovy
implementation 'com.sdt.xabp:xabp-sdk-rbac-plugins:1.0.3.28'
```

- 自动装配：`META-INF/spring.factories` 注册 `com.sdt.xabp.sdk.conf.RBACConfigAutoConfigure`，启动时执行 `registerInfo()`。
- 配置项：

| 配置 | 说明 |
| --- | --- |
| `xabp.sdk.address` | 平台地址，默认 `http://127.0.0.1:8083/`，可填网关地址 `http://gateway:8080/rbac/`（`RBACCache.setAddress` 自动补末尾 `/`） |
| `system.name` | 应用名称（自动注册到平台子应用资源用，必填才能自动注册） |
| `system.autoConfig` | 只有**明确配置为非空且不等于 `false`**（如 `true`）才执行自动注册；不写或 `false` 都跳过注册 |

- 自动注册逻辑（`RBACConfigAutoConfigure.registerInfo`）：
  1. 读取 `xabp.sdk.address` 设置 `RBACCache.address`；
  2. `system.autoConfig` 为空或 `false` 直接返回；
  3. 读取 `system.name`，为空或编码失败则 SDK 无法自动注册；
  4. 调用 `POST {address}childApp/resources/online?appName={URL编码的应用名}`（最多重试 3 次，每次间隔 1 秒，带统一响应 `Result<String>`）；
  5. 成功后将返回的子应用 uuid 写入 `RBACCache.INSTANCE.setUuid(data)`（SDK 后续请求可携带该 uuid）；失败只记录日志，不阻止应用启动。
- 手工初始化方式（手册/业务模板中的写法）：

```java
// 启动类或 @PostConstruct 中
RBACCache.INSTANCE.setAddress("http://" + rbacAddress + "/"); // 平台地址必须正确，否则 SDK 调用失败
UrlFilterCache.INSTANCE.setEnable(true);  // true=拦截校验请求头中的用户信息；调试阶段可先 false 放开拦截
UrlFilterCache.INSTANCE.addExcludeUrl("/public/**", "/health"); // 需要排除的 URL（例如开放接口、健康检查）
```

- 身份透传（`HttpRequestFilter`）：
  - 网关通过 `BusinessUserInfoHeaderFilter` 把登录用户信息以 Base64(JSON) 写入请求头 `BUSINESS_USER_INFO`（兼容旧头 `XABP-LOGIN-INFO` 明文 JSON）；
  - SDK 的 `HttpRequestFilter` 读取该头，写入 `LoginHolder` ThreadLocal；业务代码通过 `loginHolder.getUser()` 获取 `PersonInfoResponse`；请求结束 `finally` 中清理。
  - 如果 `UrlFilterCache.INSTANCE.setEnable(true)` 且请求不在排除列表、又没有正确的用户头，会返回 `{code: 501531, msg: "会话已经失效，无法获取到登录信息"}`。因此生产上业务请求必须经过网关并挂 `BusinessUserInfoHeaderFilter`/`CSRFTokenFilter`，或显式把开放接口加入排除列表。
  - `HttpRequestFilter` 默认排除：`/login/in`、`/login/method`、`/doc.html`、`/swagger-resources/**`、`/webjars/**`、`/v2/**`、`/error`、`/favicon*`、`/view`、`/index.html`（通过 `UrlFilterCache.addExcludeUrl` 追加）。
- 可用 SDK 类（`com.sdt.xabp.sdk.impl.*`）：`RbacInfoSDK`（人员信息）、`OrganizationSDK`（机构）、`DictionaryInfoSDK`（字典）、`MenusInfoSdk`（菜单）、`SystemInfoSDK`（系统参数）、`TimerTaskSDK`（定时任务）、`WebSocketSDK`（消息发送）。典型用法：

```java
@Resource
private MenusInfoSdk menusInfoSdk; // 按需替换为其他 SDK

@PostConstruct
public void init() {
    menusInfoSdk.sendMenusData(); // 例如启动后上报/同步菜单
}
```

- 重要：`xabp-sdk-manager-plugins` 里的 demo 应用只是测试程序，不是生产库；对外使用的是 `xabp-sdk-rbac-plugins`。手册建议不要直接手写 HTTP 调平台接口（无法绕过鉴权），优先使用 SDK，缺少接口找平台维护者评估并补充 SDK。
- 注意：`xabp-sdk-rbac-plugins` 的 `HttpRequestFilter` 需要 Spring Web 环境；如果引入多个 SDK 包，注意 SDK 对 Jackson 未知字段已关闭失败（`FAIL_ON_UNKNOWN_PROPERTIES=false`），但不要依赖过旧 SDK 访问新增字段。

## 三、业务应用接入网关与权限

参考业务模板/子应用 `config.json` 与网关配置：

1. 业务后端部署后，在平台「子应用管理/应用对接」注册应用和资源，或在 `config.json` 配置动态路由；`predicates` 例如 `/myapp/**`，`filters`（如 `CSRFTokenFilter`、`BusinessUserInfoHeaderFilter`、`SmallAuthFilter`、`MiddleOperatorFilter` 等）决定请求经过哪些网关过滤器。
2. 网关路由示例（静态 `application-gateway.yml` 或动态路由等价配置）：

```yaml
spring:
  cloud:
    gateway:
      routes:
        - id: my-app
          uri: http://127.0.0.1:8090
          predicates:
            - Path=/myapp/**
          filters:
            - StripPrefix=1
            - CSRFTokenFilter
            - BusinessUserInfoHeaderFilter
            - SmallAuthFilter
            - MiddleOperatorFilter
```

3. 请求必须经网关转发（默认 `8080`）；网关 `CSRFTokenFilter` 校验 Cookie `CSRF_TOKEN` 或请求头 `X-XACC-TOKEN` 对应的 Token，调用 RBAC `/token/refresh` 刷新并解析用户信息，然后注入 `BUSINESS_USER_INFO`；未登录/过期返回 `401`/`3003`（前端 `apiClient` 会清空登录态跳登录页）。
4. 接口级权限：`SmallAuthFilter` 取用户角色 ID 调 RBAC `/permission/urlCheck?roleId=&url=`；新接口必须先在平台「URL 权限/菜单/角色授权」中登记并授权，否则会被拒绝（`401`）。
5. 关键操作：非 GET/OPTIONS/HEAD 请求命中 Redis 关键操作 URL 配置会被 `MiddleOperatorFilter` 拦截并发起审批（见 `07-功能使用与运维FAQ` 与 `manuals/04-关键操作配置使用手册.md`）。
6. Token/会话：登录接口返回 `CSRF_TOKEN` Cookie（以及 Token）；前端 `apiClient.ts` 的 `baseURL=VITE_APP_PUBLIC_PATH`（开发 `/rbac`），响应 `code===3003 || 401` 会跳登录页。WebSocket 地址 `/rbac/sdt/ws/{userId}`，握手鉴权 `TokenWebSocketAuthHandler`，不要信任 URL 里的 `userId`。

## 四、MVCSH 类应用对接

来自《如何和 MVCSH 对接》《业务模板对接文档-MVCSH 篇》：

1. **前端**：跳转业务模板应用时，把登录后的 session 信息放入 Cookie：`MVCSH_SESSIONID=XXXXX`。
2. **MVCSH 后端服务**：提供一个接口（通常放在 `**.external.**` 包下，按 MVCSH 规则该包下不校验 session），返回统一格式：

```json
{
  "code": 0,
  "success": true,
  "data": {
    "roleTypeId": 1,
    "roleId": 1,
    "userName": "张三",
    "userId": 1,
    "parentOrgName": "西安",
    "roleTypeName": "管理员",
    "parentOrgId": 1,
    "roleName": "管理员",
    "account": "zhangsan"
  }
}
```

3. **统一安全网关**：后端部署统一网关，请求经网关路由后会调用 MVCSH 身份接口并把身份信息注入请求头；前端请求地址要指向网关（8080）。
   - 手册给出配置项 `mvcsh.authAddress` 指向上面的接口地址；网关路由需挂 `MvcshSessionCheckFilter`：

```yaml
spring:
  cloud:
    gateway:
      routes:
        - id: mvcsh
          uri: http://${xabp.rbac}
          predicates:
            - Path=/xxx/**
          filters:
            - MvcshSessionCheckFilter
```

   - 说明：仓库当前 `application-gateway.yml` 中示例路由使用的过滤器名是 `MvcshSessionCheckFilter`（`filter/mvcsh/MvcshSessionCheckFilter.java`）；手册中的 `mvcsh.authAddress` 属性名请以部署版本网关实际配置为准（可在网关 `application*.yml` 中搜索 `mvcsh`）。
4. **业务代码获取用户**：业务模板 `business-safe-operator-plugins` 中的 `UserInfoContext.getUserInfo()` 可直接拿到身份信息。
5. **测试**：调用 `http://127.0.0.1:8090/basic/user/info`（直连业务）→ 返回人员信息；调用网关 `http://127.0.0.1:8080/basic/user/info`（经网关）→ 同样返回人员信息（由 `MvcshSessionCheckFilter` 注入身份）。
6. 另外，`RMSSingleCheckService` + `RmsLogin` 已提供 RMS 分保单点登录/KEY 登录方式（系统参数 `AS_ADDRESS`、`RMS_APP_ID`），文档见 `04-登录方式拓展` 与 `manuals/07-登录方式拓展.md`。

## 五、审计 SDK（`xabp-audit-java-sdk`）

- 坐标（`gradle.properties` 当前版本 `1.0.0.15`）：

```groovy
implementation 'com.sdt.xabp:xabp-audit-java-sdk:1.0.0.15'
```

- SDK 本身不强制依赖 Spring，运行只需 Jackson、SLF4J；平台内部可以走 AOP 动态审计的，一般不需要手工调用 SDK。
- 最小示例（完整字段与说明见 `manuals/05-审计日志使用说明.md`）：

```java
try (AuditLogJavaSDK sdk = new AuditLogJavaSDK(
        "http://127.0.0.1:8086/audit",
        EAuditType.BM66,
        "your-app-secret")) {
    sdk.setAsync(true);
    AuditBm66SaveRequest log = new AuditBm66SaveRequest();
    log.setLogId(UUID.randomUUID().toString());
    log.setEntryStamp(DateUtil.now());
    log.setLevel("6-信息");
    log.setLogType("用户管理");
    log.setBehaviourType("一般行为");
    log.setResult("成功");
    log.setUserId(1001L);
    log.setAuditMethod(EAuditMethod.BACKEND);
    BM66SubjectBean subject = new BM66SubjectBean();
    subject.setNodeIP("10.0.0.1");
    subject.setNodeId("1001");
    subject.setUser("admin");
    subject.setUserName("管理员");
    log.setSubject(subject);
    SdkResult<Void> result = sdk.sendAuditLog(log);
    if (!result.isOk()) System.err.println("审计上报失败：" + result.getMsg());
}
```

- 主要方法：`sendAuditLog(IAuditLogBean)`、`deleteLogs(List<Long>)`、`viewLog(Long)`、`listAllLogs(...)`、`verifyLogs(...)`、`auditLogs(...)`、`exportLogs(...)`、`importLogs(File)`、`close()`。
- 请求头必须带：`Content-Type: application/json; charset=UTF-8`、`XABP-AUDIT-TYPE: BM66`、`appSecret`。**平台当前对 SDK 的 `appSecret` 未做严格校验，生产请在网关限制来源 IP 或增加应用鉴权**。
- 接口前缀：`/auditLog/received` 上报（无需登录 Token，但在 RBAC 白名单中），`/auditLog/**` 其他管理接口需要登录 Token 且必须带 `XABP-AUDIT-TYPE: BM66`，否则报 `321319`；不要整体放开 `/auditLog/**` 白名单。
- 平台服务端签名密钥 `XABP_AUDIT_SIGN_SECRET` 生产必须替换且多实例一致；验签失败/上报成功查不到数据等 FAQ 见 `manuals/05-审计日志使用说明.md` 第五节。

## 六、常见错误码与排查

| 错误码/现象 | 含义与处理 |
| --- | --- |
| `code: 0` / `success: true` | 平台统一响应成功 |
| `401` / `3003` | 未登录/Token 失效或无接口权限；前端清登录态跳登录页；检查网关 `CSRFTokenFilter`、Cookie `CSRF_TOKEN`/`X-XACC-TOKEN`、URL 权限授权 |
| `501531` | SDK `HttpRequestFilter` 未取到网关用户头：请求未经网关、`filters` 漏配 `BusinessUserInfoHeaderFilter`、或未把开放接口加入 `UrlFilterCache` 排除列表 |
| `321319` | 审计接口缺少 `XABP-AUDIT-TYPE: BM66` 请求头 |
| `105` / `106` | 登录方式未找到（`loginMethod` Bean 名不对）/ 未实现默认登录校验（使用了 `DefaultLoginCheckService`） |
| `309` / `599` | 参数校验异常类错误码（按模块 `CodeMsg` 段继续排查） |
| SDK 自动注册无效 | 检查 `system.autoConfig` 是否明确写为 `true`、`system.name` 是否配置、`xabp.sdk.address` 是否指向可访问的 RBAC/网关且网络通 |
| 启动类扫描不到 Controller/Entity | 模块不在 `com.sdt.xabp.rbac.server` 包下时，补 `XxxAutoConfigure` + `META-INF/spring.factories` |
| 多实例缓存不一致 | `ESystemParamCache` 等为 JVM 内存缓存，多节点需重启/刷新/广播 |

> 相关原始手册：`manuals/06-业务中台使用指南.md`（SDK 使用指南、在线接入）、`manuals/08-业务模板使用手册.md`、`manuals/09-如何和MVCSH对接.md`、`manuals/10-业务模板对接文档-MVCSH篇.md`、`manuals/05-审计日志使用说明.md`。
