---
name: dameng-database
description: 通过本机 disql 客户端连接达梦（DM8）数据库，使用 dm_* 工具执行只读查询、查看模式/表/表结构，以及受控写操作；包含连接排查、达梦 SQL 要点和安全规范。
---

# 达梦数据库操作流程

本插件通过本机达梦 `disql` 客户端执行 SQL，不保存账号密码：每次调用工具时由智能体从用户输入中带上 `host`、`port`、`username`、`password`、`schema`（可选）。`disqlPath`、默认主机端口、超时、写操作开关在插件配置里设置。

## 1. 连接前确认

向用户一次性确认以下信息，不要反复零散追问，也不要臆造：

- 主机 `host`（不填使用插件默认主机）
- 端口 `port`（默认 5236）
- 用户名 `username`（如 `SYSDBA` 或业务用户）
- 密码 `password`（只用于本次工具调用，回复中不要回显，不要写入文件/代码/记忆）
- 模式 `schema`（可选，默认是用户同名模式）

确认后先调用 `dm_test_connection` 验证连接。

## 2. 工具与使用场景

| 工具 | 用途 | 关键参数 |
| --- | --- | --- |
| `dm_test_connection` | 验证 disql 路径、网络、账号密码是否可用 | `host?` `port?` `username` `password` `schema?` |
| `dm_query` | 只读查询（SELECT / WITH / SHOW / DESC / EXPLAIN） | `sql` + 连接参数 |
| `dm_execute` | 写操作或 DDL（需开启允许写操作） | `sql` + 连接参数 + `commit?` |
| `dm_list_schemas` | 列出模式 | 连接参数 |
| `dm_list_tables` | 列出当前用户表；传 `schema` 查看指定模式表 | 连接参数 + `schema?` |
| `dm_describe_table` | 查看表字段/类型/可空 | 连接参数 + `table` + `schema?` |

所有工具都支持可选 `timeoutMs`（覆盖插件默认超时）。

## 3. 推荐排查路径

1. `dm_test_connection`：失败时优先看错误信息：
   - 找不到 disql / 无法启动：检查插件配置的「disql 客户端路径」（Windows 例 `C:\dmdbms\bin\disql.exe`，Linux 例 `/opt/dmdbms/bin/disql`），也可填 bin 目录。
   - 用户名或密码错误、登录失败：请用户核对账号密码、账号是否锁定、是否允许远程登录。
   - 无法连接 / Socket 超时：检查主机端口、防火墙、数据库服务状态。
2. `dm_list_schemas` 看有哪些模式。
3. `dm_list_tables`（可带 `schema`）看表；`dm_describe_table` 看字段结构。
4. `dm_query` 查询数据；大表先加 `WHERE`/`TOP`/`LIMIT` 或先 `SELECT COUNT(*)`。
5. 需要修改时使用 `dm_execute`，先 `SELECT` 确认影响范围，再执行带 `WHERE` 的更新/删除。

## 4. 安全与写操作规则

- `dm_query` 强制只读，会拒绝写语句和 `FOR UPDATE`。
- `dm_execute` 需要插件配置开启「允许写操作」；否则直接提示用户去插件面板开启。
- 以下操作还需要开启「允许破坏性操作」：
  - `DROP` / `TRUNCATE`
  - `DELETE` / `UPDATE` 不带 `WHERE`
  - `ALTER TABLE ... DROP`
  - `GRANT` / `REVOKE`、`CALL` / 存储过程块等
  - 用户/角色/表空间/系统级 DDL
- 即使配置已开启，执行前也要向用户说明影响并确认；生产库尤其谨慎。
- 写操作前先查询核对，优先按主键或明确条件更新；不确定影响行数时不要直接执行。
- `dm_execute` 支持多条语句（分号分隔），按顺序逐条执行，遇到失败会停止并报告已执行的条数；`commit` 默认 `true`，设 `false` 时不提交并执行 `ROLLBACK` 回滚（DDL 在达梦中通常会自动提交，无法回滚）。
- 不要在回复里输出密码；不要将密码写进 SQL 文件、项目文件、记忆或索引。

## 5. 达梦 SQL 常用要点

```sql
-- 当前用户/当前模式
SELECT USER FROM DUAL;
SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL;

-- 模式、表、表结构
SELECT NAME FROM SYSOBJECTS WHERE TYPE$ = 'SCH' ORDER BY NAME;
SELECT OWNER, TABLE_NAME FROM ALL_TABLES WHERE OWNER = 'DMHR' ORDER BY TABLE_NAME;
DESC DMHR.EMPLOYEE;

-- 限制行数
SELECT TOP 10 * FROM DMHR.EMPLOYEE;
SELECT * FROM DMHR.EMPLOYEE LIMIT 10;

-- 分页
SELECT * FROM DMHR.EMPLOYEE ORDER BY EMPLOYEE_ID LIMIT 20 OFFSET 20;

-- 空值处理、字符串拼接
SELECT NVL(NAME, '未知'), DEPT || '-' || NAME FROM DMHR.EMPLOYEE;

-- 切换当前模式（也可直接用 schema 参数）
SET SCHEMA DMHR;
```

- 达梦未加引号的标识符默认大写；对象名存在小写或特殊字符时请用双引号并让 `dm_query` 精确查询。
- 日期/时间可用 `SYSDATE`、`TO_DATE(...)`、`TO_CHAR(...)`。
- 查看执行计划可用 `EXPLAIN SELECT ...`（`dm_query` 允许）。
- 表结构查询使用 `ALL_TAB_COLUMNS` / `USER_TABLES` 等 Oracle 兼容数据字典。

## 6. 输出与错误处理

- 查询结果直接来自 disql，输出过长会被截断；截断时提醒用户缩小查询范围或调大插件「返回内容最大字符数」。
- 执行失败时保留达梦错误码（如 `[-2007]`、`[-2501]`）和关键错误文本，解释原因并给出排查建议。
- 不要伪造查询结果；没有查到数据时明确说明为空或对象不存在，并建议核对 schema/表名/权限。
- 工具调用报错时不要反复用相同参数重试；先根据错误信息修正参数或提示用户检查插件配置。
