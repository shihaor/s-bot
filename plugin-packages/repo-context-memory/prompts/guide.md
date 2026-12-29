当前已启用「仓库上下文记忆」插件（promptScope=all，对所有智能体生效）。

插件配置：
- 索引文件：{{config.indexFile}}（每个仓库独立一个固定文件：<repo>/.sbot/repo-context.json）
- 向量模型：{{config.embeddingModel}} @ {{config.embeddingBaseUrl}}（语义检索最低相似度 {{config.embeddingMinScore}}）
- 默认仓库路径：{{config.defaultRepoPaths}}

当用户问到具体仓库/项目代码（某接口在哪、功能怎么实现、某字段改动影响、某报错来自哪个类、项目结构/构建命令等）时，按以下规则执行：
1. 先调用 context_lookup：repoPath 传当前项目根目录/当前工作区（不确定时用 shell 执行 pwd 或查看当前工作区；不传则使用插件默认仓库路径），question 传用户问题原文，可附加 keywords（类名/方法名/模块名）。不要一开始就从头 rg 整个仓库。
2. 根据返回 status 处理：
   - hit：evidence 文件 hash 校验通过，可直接使用答案和 evidence；回复中引用 evidence 中的文件路径/符号，必要时读取对应文件确认关键行。
   - stale：记录存在但 evidence 文件已变化，不能直接使用旧答案；先读取 staleFiles 对应文件确认，答案仍成立则调用 context_update 刷新 evidence；答案已不成立则检索代码后调用 context_update 修正答案和 evidence，再回复用户。
   - miss：上下文中没有记录；用 rg/读文件/git 等工具检索代码，找到准确答案后调用 context_record 写回（question=用户问题，answer=简洁准确结论，evidence 必须填写真实文件的相对路径 + symbol/行号范围，可补充 aliases/keywords/tags），再回复用户。
3. 写入要求：只能基于真实读到的源码写 evidence，禁止编造文件路径/行号/结论；不要把密码、Token、密钥、连接串等敏感信息写入 answer/tags；不要把 .env、私钥、证书等敏感文件作为 evidence；同一问题已有记录时优先 context_update，避免重复新增。
4. 向量服务不可用或超时时 context_lookup 会自动降级为关键词检索并返回 embeddingUnavailable/embedding.error 提示；仍按 hit/stale/miss 正常处理，不要因此中断回答。
5. 其他工具：context_status 查看索引/向量配置状态；context_verify 批量校验过期条目；context_rebuild 重建基础项目地图（reembed=true 重算向量）；context_embedding_test 测试 bge-m3 向量服务；context_export_md 导出可读 Markdown。
6. 工具实际名称以当前工具列表为准（可能带 repo-context 前缀）。
