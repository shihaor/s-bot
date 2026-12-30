# 第三方应用 ZIP 包与子应用自动加载部署

> 解答：第三方应用制作成 ZIP 包后放在哪个目录、什么时机自动加载、ZIP 里必须有什么、如何启动与排查。
> 代码依据：`xabp-business-component-collections/xabp-child-app-manager/.../ChildAppInfoServiceImpl.java`（`initApp()`、`processZipFile()`、`findAppFile()`）、`ResourcesManagerServiceImpl.java`、`JavaJarHandlerStrategy`、`FrontendHandlerStrategy`、`DockerHandlerStrategy`；手册依据：《业务中台使用指南》“离线接入”。

## 一、离线 ZIP 放哪个目录

**结论（先看这里）**：

1. 手册《业务中台使用指南》“离线接入”写法：把制作好的 ZIP 放到 **`/opt/sdt/xabp/server/data/app/`** 目录下，平台启动时会自动加载资源并启动。
2. 代码实际行为（当前仓库 `ChildAppInfoServiceImpl.initApp()`，`@PostConstruct`）：
   - 取 `fileManagerProperties.getStorePath()`，即配置项 **`xabp.xbpf.file.store-path`**，在 `application-env.yml` 中等于环境变量 **`FILE_STORE_PATH`**；
   - 用 `FileUtil.ls(storePath)` 列出该目录**直接子文件**（不递归子目录），筛选扩展名为 `.zip`（忽略大小写）的文件，逐个导入；
   - 导入完成后异步调用 `resourcesManagerService.startApps()` 启动已注册的子应用（前端类型除外，前端是静态资源）。
   - RPM 安装脚本 `scripts/rpm/operator/config.sh` 单机默认：`FILE_STORE_PATH=/opt/sdt/xabp/server/data/`（集群模式由安装时输入决定），并写入 `/opt/sdt/xabp/server/conf/environment.conf`、`/etc/profile.d/xabp_rbac.sh`。
3. **怎么选目录**：
   - 先确认部署机器上 `FILE_STORE_PATH` 的真实值：

```bash
grep -E 'FILE_STORE_PATH' /opt/sdt/xabp/server/conf/environment.conf /etc/profile.d/xabp_rbac.sh 2>/dev/null
# 或查看 RBAC 进程环境变量 / systemd 配置
```

   - 若 `FILE_STORE_PATH=/opt/sdt/xabp/server/data/`：当前代码扫描的是该目录**根下**的 `*.zip`；手册中的 `/opt/sdt/xabp/server/data/app/` 只有在 `FILE_STORE_PATH` 配成该 `app/` 目录（或特定版本代码扫描 `app` 子目录）时才会被直接扫描。
   - 实际排查顺序：优先按手册放到 `/opt/sdt/xabp/server/data/app/`；重启后若日志没有“共扫描到N个应用资源”，把 ZIP 再放到 `FILE_STORE_PATH` 根目录（例如 `/opt/sdt/xabp/server/data/`）重启；若仍不生效，确认运行用户对目录有读权限、ZIP 在直接子层且扩展名是 `.zip`，并在部署版本源码/日志中确认 `initApp` 扫描路径。
   - 集群模式 `FILE_STORE_PATH` 可能是共享存储路径，请放到共享目录中，并保证各节点 RBAC 进程可读（否则只有看到文件的那个节点能导入）。

**注意**：`initApp()` 只在 RBAC 服务**启动时执行一次**，不是运行期文件监听/热部署。放入 ZIP 后需要重启 RBAC 服务（RPM 方式：`systemctl restart sdtxabp`；或重启对应 RBAC 进程）才会自动导入并拉起。导入完成后再执行 `startApps()` 拉起 JavaJar / Docker 类型应用。

## 二、启动时发生了什么（自动加载流程）

```text
RBAC 启动
  └─ ChildAppInfoServiceImpl.initApp()  (@PostConstruct)
       1. 扫描 FILE_STORE_PATH 下所有 .zip（直接子文件）
       2. 对每个 zip：事务内 processZipFile()
            ├─ 解压到 <FILE_STORE_PATH>/temp/<uuid>/（带 zip-slip 路径校验）
            ├─ 读取解压目录根的 config.json → JSONUtil.toBean(..., ChildAppUpload.class)
            ├─ childAppInfoService.add(bean)：按 title 查重，不存在则保存子应用记录（ChildAppInfoEntity）
            ├─ findAppFile(tempDir, resourceType, zipFileName)：
            │    • JavaJar：在解压根层找 *.jar 文件
            │    • Docker ：在解压根层找 *.tar 文件
            │    • Frontend：在解压根层找目录（最多向下 2 层）里包含 index.html 的目录，再打成一个 _front.zip 供上传
            ├─ 组装 AppAddRequest（appId、资源文件 appRealFile 等）→ resourcesManagerService.registerApp()
            │    ├─ 按 resourceType 选择策略 Bean：<resourceType> + "HandlerStrategy"
            │    ├─ 上传资源文件到文件存储（fileManagerService.upload）→ EManageType.PLATFORM
            │    ├─ 策略 register()：Java 生成 nginx 配置；Frontend 解压静态资源到静态目录并设置 address=/rbac/childApp/apps/<predicates>
            │    ├─ 保存 AppResourcesInfoEntity（初始状态 STOPPED）
            │    └─ JavaJar 额外写入动态路由（routeInfoManagerService.add，name=appName, uri=address, predicates, filters, childId）
            └─ 清理 temp/<uuid>/
       3. 注册/复用定时任务「应用状态检查」（INTERVAL 60000ms，调用 statusTimer）
       4. 异步 CompletableFuture.runAsync(resourcesManagerService.startApps())
            └─ 查询非 Frontend 的全部资源并 strategy.start()：
                 • JavaJar：用 JAVA_HOME/bin/java 启动 jar（带 javaProps JVM 参数、startProps 环境变量），记录 PID
                 • Docker：docker load + docker run（容器/镜像方式）
                 • Frontend：startApps() 中跳过（doStart 仅返回 "1"），资源由静态映射直接访问
```

关键结论：

- **自动导入是启动时扫描 ZIP，不是页面热上传**；页面「子应用管理 / 应用管理」里的上传是**在线接入**，走 `/childApp/upload`（`multipart file` + 可选 `appId`），能立即导入。
- **JavaJar / Docker** 类型在启动时会被异步 `startApps()` 拉起；**Frontend** 类型不会启动进程，只是解压静态资源由平台 `/rbac/childApp/apps/**` 提供访问（且启动时 `startApps` 会跳过 Frontend）。
- `registerApp` 按 `appName` 查重：重复资源名会抛 `NOT_ALLOW_REPEATE`（不允许重复上传）；`add` 按 `title` 查重：同名子应用直接返回已有记录。**因此不要把同一个 ZIP 一直留在自动扫描目录里**：首次导入后记录已入库，下次重启又会扫到同一 ZIP → 再次 `registerApp` 冲突报错（日志里有“处理 ZIP 包失败/应用资源已存在”等），建议导入验证成功后把该 ZIP 移出扫描目录（或改名归档），后续升级用页面/接口的资源更新，避免重复导入。
- ZIP 解压目录清理会删除临时目录；上传后的 jar/tar/front.zip 文件由平台文件服务保存到 `FILE_STORE_PATH` 下的 `jar/`、`tar/`、`zip/` 等文件类型子目录（`FileManagerServiceImpl`：`storePath + fileType + "/" + 时间戳 + "_" + 文件名`）。
- 启动 `initApp` 会在事务中导入单个 ZIP；某个 ZIP 失败只记录日志 `初始化应用失败, file=...`，不影响其它 ZIP。

## 三、ZIP 包结构（必须严格符合）

ZIP 根目录必须包含 `config.json`，且资源文件位置如下（`findAppFile` 只遍历解压根目录的直接子项）：

| 资源类型 `resourceType` | ZIP 内容 | 说明 |
| --- | --- | --- |
| `Frontend` | `config.json` + 一个目录（如 `web/`、`dist/`、`xxx/`），其下（最多向下 2 层）含 `index.html` 等静态资源 | 框架会找到第一个含 `index.html` 的目录，只把该目录内容重新压缩为 `<zip名>_front.zip` 上传并解压到静态目录；`address` 自动设为 `/rbac/childApp/apps/<predicates>`（当 predicates 非空时） |
| `JavaJar` | `config.json` + `*.jar`（放在 ZIP 根目录，可直接被找到） | 可执行 Spring Boot jar；按 `javaProps` 配置 JVM 内存，按 `extendProps.startProps` 注入环境变量；工作目录为 jar 所在目录；启动后记录进程 PID；自动生成 nginx 配置（`xabp.child-app.nginx-conf-path`，默认 `/opt/sdt/xabp/server/dockers/nginx/conf/conf.d/`）并注册动态路由 |
| `Docker` | `config.json` + `*.tar`（放在 ZIP 根目录，通过 `docker load` 导入的镜像 tar） | 由 `DockerHandlerStrategy` 加载镜像并启动容器；具体启动参数（容器名、端口、环境变量等）见其 `startProps`/`DockerStartProps`，打包前请按该策略与示例验证 |

> 注意：`*.jar` 和 `*.tar` 必须位于解压后的**根层**；Frontend 的 `index.html` 可以位于根层任一下级目录（最多两层）。ZIP 内部路径使用 `/`，不要包含 zip-slip 非法路径（`..` 等，服务端会校验拒绝）。

## 四、`config.json` 字段说明

`config.json` 反序列化为 `ChildAppUpload`（继承 `ChildAppAddRequest`）：

```json
{
  "title": "子应用显示标题（唯一）",
  "describe": "子应用描述",
  "appInfo": {
    "resourceType": "JavaJar | Docker | Frontend",
    "appName": "资源名称（唯一，用于查重/nginx/容器名等）",
    "icon": "图标（可选）",
    "describe": "资源描述（可选）",
    "address": "应用访问地址（JavaJar 为后端 http://ip:port 或带路径；Frontend 可留空由平台自动生成 /rbac/childApp/apps/<predicates>）",
    "predicates": "路由匹配/路径前缀，例如 /myapp/**（JavaJar 路由 predicate）或前端子路径 myapp（静态目录名）",
    "version": "1.0.0",
    "filters": ["CSRFTokenFilter", "BusinessUserInfoHeaderFilter", "SmallAuthFilter"],
    "extendProps": {
      "startProps": { "KEY": "VALUE" },
      "routeList": [],
      "logPath": "/opt/sdt/xabp/server/logs/myapp.log"
    },
    "javaProps": { "xms": 512, "xmx": 1024, "metaspaceSize": 128, "maxMetaspaceSize": 256 },
    "topoId": null,
    "appConnect": []
  }
}
```

字段来源（Java 类）：

- `title` / `describe`：`ChildAppAddRequest`（`title` 查重键，必填且唯一）
- `appInfo`：`AppAddRequest`，关键字段：
  - `resourceType`：`JavaJar` / `Docker` / `Frontend`（`EResourceType` 枚举名，大小写敏感）
  - `appName`：资源名（唯一，必填；nginx 配置、进程查找、容器等依赖它）
  - `address`：Java 服务的真实地址（如 `http://127.0.0.1:18090` 或 `http://127.0.0.1:18090/myapp`），注册路由时 `uri=address`；Frontend 由策略覆盖为 `/rbac/childApp/apps/<predicates>`
  - `predicates`：JavaJar 作为 Spring Cloud Gateway 的 `Path` 断言字符串（如 `/myapp/**`）；Frontend 作为静态资源子路径/目录名（如 `myapp` 对应 `/rbac/childApp/apps/myapp/index.html`）；也是 JavaJar 启动时查找/生成 nginx 配置的文件名（`<predicates>.conf`，注意 predicates 含 `/**` 时的实际 nginx 路径行为，参考 `JavaJarHandlerStrategy.createNginxFile` 与既有示例）
  - `filters`：字符串数组，网关过滤器名称，例如 `CSRFTokenFilter`（身份校验）、`BusinessUserInfoHeaderFilter`（下游身份头）、`SmallAuthFilter`（接口级权限）、`MiddleOperatorFilter`（关键操作审批）等；前端接入时常见 `["CSRFTokenFilter"]`
  - `version`、`icon`、`topoId`、`appConnect`：可选元数据
  - `extendProps.startProps`：JavaJar 启动时作为进程环境变量注入（`ProcessBuilder.environment().put`）；Docker 用于容器启动参数
  - `extendProps.logPath`：日志文件路径（`viewAppLogs` 使用）
  - `extendProps.routeList`：额外动态路由定义列表（`RouteInfoAddRequest`，可添加多个路由）
  - `javaProps`：JavaJar 的 JVM 参数：`xms`、`xmx`、`metaspaceSize`、`maxMetaspaceSize`（单位按 `JavaJarHandlerStrategy.buildJvmArgs` 实现，通常为 MB）
- 建议 `config.json` 用 UTF-8（服务端 `Files.readAllBytes` + `StandardCharsets.UTF_8`），ZIP 使用 UTF-8 文件名。

### 4.1 前端子应用 ZIP 示例结构

```text
my-web.zip
├─ config.json
└─ dist/
   ├─ index.html
   └─ assets/...
```

```json
{
  "title": "我的业务前端",
  "describe": "Vue3 业务子应用",
  "appInfo": {
    "resourceType": "Frontend",
    "appName": "my-web",
    "predicates": "my-web",
    "address": "",
    "version": "1.0.0",
    "filters": ["CSRFTokenFilter"]
  }
}
```

导入后访问路径：`/rbac/childApp/apps/my-web/...`（平台 WebConfig 把 `/childApp/apps/**` 映射到 `FILE_STORE_PATH` 下解压的目录；SPA 刷新兜底由 `SubAppIndexHtmlResolver` 处理）。菜单 URL 配置为对应前端路由（如 `/rbac/childApp/apps/my-web/#/index` 或 history 路由），再给角色授权。详细前端改造/微前端接入见 `06-前端接入与微前端`。

### 4.2 JavaJar 子应用 ZIP 示例结构

```text
my-service.zip
├─ config.json
└─ my-service.jar
```

```json
{
  "title": "我的业务服务",
  "describe": "Spring Boot 业务微服务",
  "appInfo": {
    "resourceType": "JavaJar",
    "appName": "my-service",
    "address": "http://127.0.0.1:18090",
    "predicates": "/my-service/**",
    "version": "1.0.0",
    "filters": ["CSRFTokenFilter", "BusinessUserInfoHeaderFilter", "SmallAuthFilter"],
    "extendProps": {
      "startProps": { "RBAC_ADDRESS": "127.0.0.1:8083", "DB_URL": "jdbc:mysql://127.0.0.1:3306/mydb?useUnicode=true&characterEncoding=UTF-8&useSSL=false&serverTimezone=UTC" },
      "logPath": "/opt/sdt/xabp/server/logs/my-service.log"
    },
    "javaProps": { "xms": 512, "xmx": 1024, "metaspaceSize": 128, "maxMetaspaceSize": 256 }
  }
}
```

- 服务启动后监听 `address` 中的端口；平台注册动态路由（`Path=/my-service/**` 等 predicates，`uri=http://127.0.0.1:18090`，filters 如上）。前端/浏览器访问 `http://网关:8080/my-service/...`，由网关转发到服务并按过滤器链鉴权；服务内用 SDK/`HttpRequestFilter` 或网关头获取用户信息（见 `03`）。
- 若服务 context-path 非根（如 `/basic`），`address` 与路由/StripPrefix 要匹配实际路径（地址里包含 context-path，或给 `filters` 配 `StripPrefix=1` 并按 predicates 设计，二选一，保持转发后的 URL 正常）。
- `startProps` 中的数据库密码等敏感信息会持久化在平台数据库的 `EXTEND_PROPS` 字段中；请评估安全或让服务从外部配置读取。

### 4.3 Docker 子应用 ZIP 示例结构

```text
my-docker-app.zip
├─ config.json
└─ image.tar
```

```json
{
  "title": "我的容器应用",
  "describe": "Docker 子应用",
  "appInfo": {
    "resourceType": "Docker",
    "appName": "my-docker-app",
    "address": "",
    "predicates": "/my-docker/**",
    "version": "1.0.0",
    "filters": ["CSRFTokenFilter"]
  }
}
```

> Docker 的具体启动参数（镜像名、容器名、端口映射、环境变量、挂载卷等）由 `xabp-child-docker-manager/.../DockerHandlerStrategy` 与 `DockerStartProps` 决定；打包前以该策略和平台「子应用管理 → Docker 子应用」向导导出的 `config.json` 为准。可在页面配置好后用「导出配置」按钮导出标准 `config.json` 作为模板。

## 五、在线接入/页面操作（不走离线目录）

- 平台前端「应用管理 / 子应用管理」支持：注册子应用、上传 ZIP（`POST /childApp/upload`，`multipart/form-data`，字段 `file`，可选 `appId`）、启动/停止、资源更新（`POST /childApp/resources/update`）、查看日志（SSE/文本）、导出配置（`GET /childApp/exportConfigFile?childId=`）。
- 其他接口（前缀 `/childApp/resources`，见 `ResourcesManagerController`）：`registerApp`、`modifyApp`、`listAll`、`delete`、`startApp`、`stopApp`、`update`、`configFile`、`viewAppLogs`、`viewAppLogsText`、`online`。
- 系统初始化时（「系统初装」业务资源初始化）也可以上传资源 ZIP；业务资源未安装时可从这里补齐，适合首次安装。
- 页面上传的 ZIP 结构/`config.json` 与离线 ZIP 完全一致，都是走 `processZipFile()`。

## 六、排查清单（ZIP 放进去没自动拉起 / 启动失败）

1. **确认扫描目录与权限**：
   - 查看 `FILE_STORE_PATH` 实际值；确认 ZIP 放在其根目录（或你的版本扫描的 `app/` 子目录，见第一节）；
   - 确认 RBAC 运行用户对目录、ZIP、子目录有读权限（`FILE_STORE_PATH` 目录可创建 `temp`；流式解压会写入 `<storePath>/temp/<uuid>`）；
   - 目录是否存在（`Files.exists(path)`；目录不存在时不会扫描也不会自动创建——先创建 `/opt/sdt/xabp/server/data/` 及必要时 `app/` 并赋权）。
2. **确认启动日志关键词**（`journalctl -u sdtxabp -f` 或 RBAC 日志）：
   - 成功：`共扫描到N个应用资源，开始初始化` → `子应用包处理成功: <appName> (文件: xxx.zip)` → `应用资源初始化完毕！` → `初始化资源管理服务，将会拉起子服务！` → `开始启动子服务<appName>` / `<appName>启动状态STARTED`。
   - 常见失败日志：
     - `处理 ZIP 包失败` + `FILE_FORMAT_ERROR`：ZIP 根目录缺 `config.json`、`config.json` 字段不对（resourceType/JSON 格式）、找不到资源文件（jar/tar 不在根层；前端包没有含 `index.html` 的目录）、或 zip-slip 非法路径；
     - `应用资源已存在`/`不允许重复上传`：`appName` 重复或同一 ZIP 留在了目录里被重复扫描；移走旧 ZIP，或删除/改名旧应用记录；
     - `子应用【xxx】已存在`：`title` 重复（`add` 会直接返回已有子应用记录，但随后 `registerApp` 可能因 appName 重复失败）；
     - `初始化应用失败, file=xxx.zip`：看异常堆栈（权限/JSON/事务回滚）；
     - `异步拉起子服务失败` / `启动应用失败`：JavaJar 端口被占、jar 非可执行 Boot jar、java 路径/内存参数不合法、startProps 环境变量缺失导致启动即退出；Docker 镜像 tar 无效/docker 不可用等。
3. **确认已注册但没有启动**：
   - 应用列表查看状态（STOPPED/STARTED/UNKNOWN）；在线页面点启动，或调用 `POST /childApp/resources/startApp?id=<资源ID>`；
   - 状态检查定时任务每 60 秒同步一次；端口是否监听、进程是否存在（JavaJar：`jps -l` / `ps` 查 jar 名；Docker：`docker ps -a`）。
4. **访问 404 / 路由不生效**：
   - JavaJar：检查 `config.json` 的 `predicates`（`Path=/xxx/**`）与网关动态路由是否写入 Redis/路由列表；`address` 是否是可访问的真实地址；filters 是否包含 `CSRFTokenFilter`/`BusinessUserInfoHeaderFilter` 等；Nginx 配置是否生成（`xabp.child-app.nginx-conf-path`，默认 `/opt/sdt/xabp/server/dockers/nginx/conf/conf.d/`）且 nginx 是否 reload/restart；
   - Frontend：`predicates` 是前端静态子路径（目录名），访问 `/rbac/childApp/apps/<predicates>/index.html`；确认静态资源目录已解压且菜单 URL/授权正确；SPA 路由用 hash 或服务端兜底；确认 `FILE_STORE_PATH` 下上传解压目录存在。
5. **改了 ZIP 想更新**：
   - 离线自动导入只在启动时执行一次，替换 ZIP 后重启 RBAC；若 `appName` 已存在会冲突，需要先删除旧资源（或用页面资源更新接口 `POST /childApp/resources/update`，应用须处于 STOPPED 状态）。
6. **安全与运维**：
   - 不要把含密码的 ZIP 长期放在共享扫描目录；`startProps` 等配置会落库；服务端口只监听内网/本机，外部统一走网关；导入后及时将 ZIP 移出自动扫描目录，保持目录干净。
   - 前端资源原包解压目录/临时目录清理由平台处理；删除应用时会清理对应文件资源与 nginx 配置、动态路由。

> 延伸阅读：`manuals/06-业务中台使用指南.md`（在线接入/离线接入原文：`/opt/sdt/xabp/server/data/app/`）、`02-快速接入与开发部署`（业务模板打 RPM 离线接入）、`06-前端接入与微前端`（qiankun 前端子应用改造）、`03-后端SDK与系统对接`（Java 服务如何通过 SDK/网关取用户）。
