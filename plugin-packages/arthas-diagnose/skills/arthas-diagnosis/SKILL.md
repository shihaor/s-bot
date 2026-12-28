---
name: "Arthas 诊断流程"
description: "通过 Arthas 连接 Java 服务进行线程、内存、GC、类、慢方法与接口问题排查的标准流程"
---

## Arthas 诊断流程

### 1. 连通性检查
先调用 `arthas_version` 确认 Arthas 地址和鉴权可用；如果失败，提示用户检查 Arthas 地址（直连 8563 或 Tunnel `/proxy/<agentId>`）以及用户名/密码。

### 2. 快速体检
- `arthas_dashboard`：查看 JVM 线程、内存、GC、运行时间概览。
- `arthas_jvm`：查看启动参数、类加载、堆外内存、GC 收集器等信息。
- `arthas_memory`：查看 heap / non-heap / GC 统计。

### 3. CPU 高 / 卡顿
1. `arthas_thread`（默认 top 10）定位最忙线程；
2. `arthas_thread` 传 `state: "BLOCKED"` 或 `blocked: true` 检查锁竞争/阻塞；
3. 用 `arthas_thread` 传 `tid` 查看具体线程栈；
4. 对热点方法使用：
   `arthas_exec` 执行 `trace com.example.Service method -n 5`（必须加 `-n`，并按需增大 execTimeout）。

### 4. 慢接口 / 方法耗时
- 先通过日志或 `sc -d com.example.Controller` / `sm com.example.Controller` 确认类与方法签名；
- `arthas_exec` 执行 `trace com.example.Controller method -n 5`；
- 观测入参与返回值：`watch com.example.Controller method '{params,returnObj,throwExp}' -x 3 -n 5`；
- 如需排查线程/调用栈：`stack com.example.Controller method -n 3`。

### 5. 类与配置问题
- 查类加载：`sc -d com.example.Foo`；
- 查方法：`sm com.example.Foo`；
- 反编译看线上实际代码：`jad com.example.Foo`；
- 查系统属性：`arthas_sysprop`；
- 查日志配置：`arthas_exec` 执行 `logger`；查启动参数：`jvm`。

### 6. 安全约束
- `trace / watch / tt / stack / monitor` 等命令必须带 `-n` 限制次数，并设置合理 execTimeout；
- 不要在未说明的情况下修改业务代码或执行 `redefine` / `retransform` / `stop` / `shutdown`；
- 输出结论时给：现象、关键证据（线程栈/耗时/GC/内存/类信息）、判断和下一步建议。
