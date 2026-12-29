---
name: "阿里巴巴 Java 开发规范"
description: "依据《阿里巴巴 Java 开发手册》进行 Java 编码、代码评审与规范修复的工作流程和检查清单"
---

## 阿里巴巴 Java 开发规范工作流程

### 一、编码/修改前
1. 先阅读项目结构、相关类、依赖版本、现有工具类与团队约定，不要凭空假设 API/包名。
2. 确定本次改动的目标 Java 版本和严格级别（插件配置或用户指定）。
3. 涉及公共 API、DTO 字段重命名、数据库表结构变更、序列化兼容时，先说明影响并请用户确认。

### 二、编码时重点检查
- 命名：类 UpperCamelCase，方法/变量 lowerCamelCase，常量 UPPER_SNAKE_CASE，包全小写；禁止拼音/中英混合/无意义命名；抽象类 Abstract/Base，异常类 Exception，测试类 Test。
- 魔法值与常量：不直接写魔法数字/字符串；常量按功能归类，避免巨型 Constants。
- OOP/类型：BigDecimal 不用 double 构造，比较用 compareTo；POJO/RPC 用包装类型；POJO 布尔字段不加 is 前缀；equals/hashCode 成对覆写。
- 日期时间：不用共享 SimpleDateFormat，用 DateTimeFormatter；明确时区与日期格式。
- 集合：ArrayList/HashMap 指定初始容量；foreach 不修改集合；Arrays.asList 不 add/remove；subList 不跨集合修改；遍历 Map 用 entrySet。
- 并发：不用 Executors 创建线程池，用 ThreadPoolExecutor 并指定有界队列/线程名/拒绝策略；ThreadLocal 在 finally remove；多锁统一顺序；复合状态用 Atomic* 或锁。
- 控制语句：if/else/for/while/do 必须大括号；嵌套 ≤ 3 层；switch 有 default 且无意外穿透。
- 格式：4 空格缩进、禁止 tab、单行 ≤ 配置上限（默认 120）、UTF-8、行尾无空格。
- 异常与日志：不吞异常、不 printStackTrace/System.out；SLF4J 占位符；异常带堆栈；try-with-resources；不用异常控制流程；finally 不 return/throw。
- 单元测试：单测只测一个点、有断言、隔离环境/顺序、不 sleep、mock 外部依赖，补边界和异常路径。
- 安全：不硬编码密钥；SQL 参数化（MyBatis #{}）；输入校验；日志脱敏；安全反序列化；文件上传校验；服务端鉴权。
- MySQL/MyBatis：不 select *；lower_snake 命名；id/create_time/update_time 必备；金额 decimal；唯一索引 uk_、普通索引 idx_；避免深分页和大事务。

### 三、编码/修改后自检
1. 如果插件 MCP 工具 `alibaba_java_scan` 可用，先对改动文件/项目目录执行扫描（可传 `path`）。
2. 对扫描结果中的强制项先修复；对误报说明原因，不盲目改坏业务。
3. 运行项目编译/测试（`mvn test`、`gradle test` 或项目自带命令）；无法运行时说明原因。
4. 回复中给出改动文件、关键规范点、扫描前后结果与验证情况。

### 四、评审模式
1. 只读评审，不直接改代码（除非用户要求修复）。
2. 可用 `alibaba_java_rules` 查询某类别规约速查，用 `alibaba_java_scan` 做启发式初筛。
3. 必须结合源码人工判断扫描结果，特别关注扫描覆盖不到的：并发语义、事务边界、安全、分层依赖、测试隔离、兼容性。
4. 输出格式：
   - 总体结论与风险等级
   - [强制] 问题列表：文件:行号 | 规则类别 | 问题说明 | 修改建议（必要时给代码示例）
   - [推荐] 问题列表
   - [参考] 建议列表
   - 未覆盖/需人工确认项
5. 不要把个人风格偏好写成手册强制规则；不确定时标注「建议按团队约定」。

### 五、修复模式
1. 先调用 `alibaba_java_scan` 或读取评审清单获取问题。
2. 优先修强制项，保持业务行为不变，避免无关重构。
3. 修复后再次调用 `alibaba_java_scan` 复扫，并尽量运行编译/测试。
4. 输出修复前后对比、复扫结果和未修复项原因。
