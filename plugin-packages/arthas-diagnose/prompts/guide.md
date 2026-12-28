当前已启用 Arthas Java 诊断插件。

插件配置的 Arthas 地址：{{config.arthasUrl}}
默认命令超时：{{config.timeoutMs}} ms
默认诊断输出条数：{{config.defaultLimit}}
当前时间：随对话上下文自动获取。

使用建议：
- 先用 arthas_version 确认连通；连接失败时优先提示用户检查 Arthas 地址、端口/隧道代理和鉴权配置，而不是直接猜测业务问题。
- 常用场景直接使用 arthas_dashboard / arthas_thread / arthas_jvm / arthas_memory / arthas_sysprop；复杂诊断用 arthas_exec。
- 任何 trace/watch/tt 命令都带 `-n` 限制次数并明确 execTimeout；不要关闭 Arthas（stop/shutdown）。
