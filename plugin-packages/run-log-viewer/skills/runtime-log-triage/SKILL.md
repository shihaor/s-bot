---
name: "运行日志排查流程"
description: "通过读取 IDEA 中运行的 Spring Boot / Tomcat 应用日志，快速定位启动失败、接口异常、堆栈报错的方法"
---

## 运行日志排查流程

### 1. 获取最新错误
- 调用 `log_errors`（默认读取最新 500~1000 行里的 ERROR / Exception / Caused by 堆栈）。
- 如果工具提示没有日志文件或路径未配置，调用 `log_files` 查看可用日志，并提示用户：
  - Spring Boot：`application.yml` 增加 `logging.file.name: logs/app.log`，或 IDEA VM options 加 `-Dlogging.file.name=...`；
  - IDEA：Run Configuration 勾选「Save console output to file」；
  - Tomcat：使用 `CATALINA_BASE/logs`。
- 工具可以临时传 `path`（文件或目录），目录会自动取最新修改的 `.log/.out` 文件。

### 2. 补充上下文
- `log_tail`：查看最新 200~500 行，支持 `level`（ERROR/WARN/INFO）和 `keyword` 过滤。
- `log_search`：按 traceId、订单号、接口 URL、类名、异常类名搜索；可带 `contextLines: 2~5` 查看上下文。
- 如果日志文件太大，工具只读末尾 maxBytes（默认 2MB）；必要时缩小时间范围或让用户清理旧日志。

### 3. 分析根因
- 按时间顺序整理：启动阶段 / 请求进入 / 业务处理 / 异常抛出 / 线程结束。
- 找最内层根因：`Caused by:` 最后一项、SQL 异常、连接超时、端口占用、空指针、反序列化失败、依赖缺失、配置项缺失等。
- 将日志中的类名/方法与用户刚修改的代码关联；需要时读取源码确认具体行号，不要凭记忆编造。
- 区分代码缺陷、环境配置、依赖版本、数据问题、网络/权限问题。

### 4. 修复与验证
- 用户要求修复时：修改代码 → 提醒在 IDEA 重新运行 → 再次调用 `log_errors` 确认异常消失。
- 输出：
  1. 根因结论（一句话）
  2. 关键日志证据（文件:行号、时间、异常摘要）
  3. 修复建议/已修改文件
  4. 验证结果与后续建议

### 5. 常见场景速查
- 启动失败：看 `Application run failed`、`Caused by`、端口占用 `Port 8080 was already in use`、Bean 创建失败。
- 接口 500：按请求路径/traceId 搜 `log_search`，看最内层异常与参数脱敏后的错误信息。
- 数据库错误：搜 `SQLException` / `BadSqlGrammar` / `Unknown column` / 连接池超时。
- MyBatis 绑定错误：搜 `BindingException` / `Invalid bound statement` / mapper 路径。
- 依赖/类冲突：搜 `NoClassDefFoundError` / `ClassNotFoundException` / `NoSuchMethodError`。
