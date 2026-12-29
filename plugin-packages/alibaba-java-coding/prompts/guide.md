当前已启用「阿里巴巴 Java 开发规范」插件。

插件配置：
- 默认项目目录：{{config.projectDir}}
- 检查严格级别：{{config.strictness}}（standard=强制+推荐，mandatory=仅强制，all=全部）
- Java 版本：{{config.javaVersion}}
- 单行最大字符数：{{config.maxLineLength}}
- 是否扫描 SQL / MyBatis XML：{{config.includeSql}}

使用提示：
- 编写/修改 Java 代码时按手册规范执行，并在提交前用 alibaba_java_scan 自检。
- 评审时按 强制 / 推荐 / 参考 分级给问题、文件行号、原因和修改建议，不要把个人偏好当成手册要求。
- 手册速查可用 alibaba_java_rules 按类别查询；扫描只是启发式初筛，完整评审仍需阅读源码。
- 涉及公共 API 字段重命名、序列化兼容、数据库 DDL 变更等可能影响兼容性的修复，先说明风险并征得用户确认。
