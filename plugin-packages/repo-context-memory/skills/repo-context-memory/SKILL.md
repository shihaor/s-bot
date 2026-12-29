---
name: "仓库上下文记忆使用流程"
description: "通过固定上下文索引文件加速代码库理解：先查缓存、校验 evidence、未命中才检索代码并沉淀答案"
---

## 仓库上下文记忆流程

### 1. 先查索引
- 调用 `context_lookup`：
  - `repoPath`：仓库根目录（不传时使用插件配置的默认仓库路径）
  - `question`：用户问题原文
  - `keywords`（可选）：类名/方法名/模块名等关键词
- 索引文件固定在 `<repo>/.sbot/repo-context.json`，首次查询会自动生成基础项目地图。

### 2. 按结果处理
| 返回状态 | 含义 | 你要做什么 |
|---|---|---|
| `hit` | 证据文件 hash 校验通过 | 直接使用答案和 evidence；建议读取关键文件确认后回复用户 |
| `stale` | 记录存在但 evidence 文件已变化 | 读取 `staleFiles` 对应文件；答案仍成立则 `context_update` 刷新 evidence；否则检索代码后 `context_update` 改正答案和 evidence |
| `miss` | 没有记录 | 使用 rg/读文件/git 等工具检索代码，找到答案后 `context_record` 写回，再回复用户 |

### 3. 写回要求（context_record）
- `question`：用户问题；`answer`：结论简洁准确，可包含关键类/方法/流程；
- `evidence`：必须为真实读到的源码，至少 1 条：
  ```json
  { "path": "src/main/java/com/demo/OrderService.java", "symbol": "com.demo.OrderService#cancel", "startLine": 42, "endLine": 68 }
  ```
- 可提供 `aliases`、`keywords`、`tags` 提高后续命中率；
- 同一问题已有记录时用 `context_update`，避免重复条目；
- 禁止写入密码/Token/密钥/连接串；不要引用 `.env`、私钥、证书等敏感文件；
- 找不到可靠证据就不要写入。

### 4. 维护工具
- `context_status`：查看仓库索引状态、条目数、向量模型/缓存状态
- `context_verify`：批量校验条目 evidence 是否过期
- `context_rebuild`：重建基础项目地图（不删问答记忆；`reembed=true` 时重算向量）
- `context_embedding_test`：测试 bge-m3 向量服务是否可用
- `context_export_md`：导出可读的 Markdown 索引摘要

### 5. 注意事项
- 向量模型默认 `http://10.200.25.17:8001/v1` / `bge-m3`；服务不可用时自动降级为关键词/别名/中文 bigram 检索（返回 `embeddingUnavailable`）；
- 证据校验基于文件内容 hash，不只看 git commit，因此未提交改动也能识别过期；
- 文件行号漂移或文件被改名/删除都会返回 `stale`，由你读取最新代码后更新记录。
