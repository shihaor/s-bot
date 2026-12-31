<div align="center">

<img src="./apps/desktop/assets/icon.png" alt="S-BOT Logo" width="120" height="120" />

# S-BOT

### 不只是聊天，而是真正能干活、能交付的 AI 同事团队

**多智能体协作 · AI 编程助手 · 真人在环 · 本地优先 · 内网可用 · 开源免费**

[简体中文](./README.md) · [English](./README.en.md)

[![License](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Web-lightgrey.svg)](#-快速开始)
[![Electron](https://img.shields.io/badge/Electron-Desktop-47848F?logo=electron&logoColor=white)](./apps/desktop)
[![TypeScript](https://img.shields.io/badge/TypeScript-React%20%2B%20Node-3178C6?logo=typescript&logoColor=white)](./apps/web)
[![Local First](https://img.shields.io/badge/Local--First-Private%20%26%20Offline-3ddc97.svg)](#-核心亮点)
[![Free](https://img.shields.io/badge/Open%20Source-Free%20Forever-orange.svg)](https://github.com/shihaor/s-bot/releases)

[![GitHub stars](https://img.shields.io/github/stars/shihaor/s-bot?style=social)](https://github.com/shihaor/s-bot/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/shihaor/s-bot?style=social)](https://github.com/shihaor/s-bot/forks)
[![GitHub issues](https://img.shields.io/github/issues/shihaor/s-bot)](https://github.com/shihaor/s-bot/issues)
[![Last commit](https://img.shields.io/github/last-commit/shihaor/s-bot)](https://github.com/shihaor/s-bot/commits/main)
[![Contributors](https://img.shields.io/github/contributors/shihaor/s-bot)](https://github.com/shihaor/s-bot/graphs/contributors)

[✨ 核心亮点](#-核心亮点) · [🚀 快速开始](#-快速开始) · [🧩 功能全景](#-功能全景) · [📈 项目趋势](#-项目趋势) · [🤝 欢迎一起开发](#-欢迎一起开发) · [🔑 搜索关键词](#-搜索关键词keywords)

</div>

---

## 🌟 一句话认识 S-BOT

**S-BOT 是一个本地优先的「AI 同事 + 真人」协作工作台。**

不是再做一个聊天窗口，而是给你一支能讨论、能评审、能写代码、能跑命令、能交付结果的 **AI 团队**：

- 🧑‍💻 **创建有角色、有技能、有边界的智能体**：产品经理、架构师、后端研发、测试、文案、运维……
- 👥 **拉群一起干活**：多个 AI 同事 + 真人同群讨论、互相评审、`@` 指定成员、等待真人拍板
- ⚡ **真正动手执行**：集成 opencode 执行引擎，读写文件、运行命令、操作 Git、提交 Worktree、创建 GitLab MR
- 🏠 **数据留在本机 / 内网**：SQLite 本地存储，支持内网模型、P2P 协作、Mattermost、RAGFlow、Seafile，不依赖外部云服务
- 🪶 **低配电脑也能流畅用**：Monaco 按需加载、轻量 Diff、流式批量渲染、长会话窗口化、代码面板懒渲染
- 🆓 **开源且免费**：系统本身不收钱、无订阅、无内购；模型用你自己的 API Key、本地模型或内网网关

> **搜索一句话**：一个可私有化部署的开源多智能体 AI 协作桌面应用，让 AI 同事和真人一起聊需求、写代码、审代码、管任务、查知识库、发消息、交结果。

---

## ✨ 核心亮点

| 能力 | 你能得到什么 |
|---|---|
| 🤖 **有角色的 AI 同事** | 每个智能体可独立配置职责、人设、技能、模型、知识库和可见范围，支持导入导出智能体包 / 技能包（自动判重）与版本管理 |
| 👥 **多智能体协作** | 群聊顺序发言、互相评审、`@` 点名、`@` 真人拍板；支持「聊天逻辑图」工作流与自由讨论模式 |
| 🏠 **智能首页** | 默认首页：AI 结合时段、节日倒计时与任务概况生成温暖问候（带节日/连休提示）；一句话输入由 AI 判断闲聊或任务；任务自动拆成任务链并匹配最对口的智能体，按步骤顺序执行并把上一步结果传给下一步，未匹配到智能体或失败时可在步骤内手动选择、新建或更换智能体并自动继续，刷新/重开历史可恢复；按智能体分容器展示回复与实时思考过程（工具步骤、流式输出），可直接回复或进入会话；待办/进行中/历史会话胶囊展开查看，空闲主动陪伴关怀（心情/天气/休息），支持 Markdown 预览与转交跟踪切换；支持首页工作台交互式配置主题 / RAGFlow / 服务器（自动生成智能体密钥）/ Mattermost / 模型服务 / Seafile / GitLab / JMeter / 浏览器 / Office |
| 🧑‍⚖️ **真人在环（Human-in-the-Loop）** | 智能体需要确认、等待回复、提交表单或申请权限时自动暂停，支持继续、跳过、以真人身份回复 |
| ⌨️ **AI 编程与真实执行** | 接入 opencode（Coding Agent）执行引擎：读写文件、跑命令、改代码、执行任务；支持严格审批 / 自动编辑 / 全自动三种权限模式 |
| 🧹 **Git / Worktree / MR** | 任务级独立 Git Worktree 与分支、代码 Diff 审查、勾选文件提交、AI 生成 commit message、推送分支、一键创建 GitLab MR |
| 🖥️ **超流畅代码面板** | Monaco 只读编辑器、文件树懒加载、轻量 Diff 默认渲染、文件目录宽度可拖拽、独立窗口 / 全屏、智能体改文件自动打开定位 |
| 🔔 **消息中心** | 统一聚合 GitLab 通知与技术组件中心通知公告；中心公告每 2 分钟主动拉取、支持置顶/未读筛选，首次同步仅最近 7 天未读，可一键让智能体解读或生成任务 |
| 📊 **效能中心** | 个人智能体/技能/知识库/任务总览、任务类型分布与智能体效能排行；抽屉查看任务过程、六维评分与优化建议，支持 AI 检测、采纳优化自动发布新版本，以及一键「智能体体检」批量检测 |
| 🎯 **JMeter 压测 MCP** | 读代码梳理接口并确认方案 → 生成 .jmx → 后台异步压测（可查进度/停止）→ 分析 JTL 输出含 SLA 判定的压测报告；不内置 JMeter，配置本机地址即可 |
| 🎨 **Penpot 设计 MCP** | 连接 Penpot 远程 MCP，在聊天/智能体中直接设计页面、只读评审页面，并将设计稿转为 Vue2 / Vue3 / React 代码；可配合现有 Playwright 插件截图对比；设计任务沿用现有任务/会话机制 |
| ✅ **任务管理** | 列表 / 看板 / 收件箱 / 归档 / 稍后提醒 / 置顶 / 检查清单 / 子任务，支持优先级、指派人、截止时间、逾期提醒、批量操作 |
| 📚 **知识库与文档** | RAGFlow 知识库检索与引用角标；Seafile 同步知识库；Office 工具与文件预览 / 产物下载 |
| 💬 **Mattermost / Seafile / RAGFlow** | Mattermost SSO、私聊同步、频道 `@我` 同步、图片同步、群邀请、智能体 Mattermost MCP 发消息工具 |
| 🌐 **局域网 P2P 协作** | 飞秋式局域网发现、P2P 私聊 / 群聊 / 群成员同步 / 远程智能体执行 / 7 天邀请链接 |
| 🛠️ **运维与扩展** | 服务器管理（SSH / Web 终端）、网络监控、模型服务预设（DeepSeek / 千问 / OpenAI / Claude / Gemini / Ollama 等）、亮暗主题、托盘运行、自动更新 |
| 🪶 **低配性能优化** | 流式输出 60ms 批量刷新、流式阶段纯文本渲染、长代码块默认折叠、消息窗口化、Monaco 拆包动态加载（主 JS 约 964KB）、面板隐藏停止轮询 |

---

## 🚀 快速开始

### 方式一：下载桌面安装包（推荐）

前往 GitHub Releases 下载最新版 Windows 安装包：

👉 **<https://github.com/shihaor/s-bot/releases>**

> 安装后首次使用请在「设置 → 模型服务」配置模型（自己的 API Key、本地模型或内网模型网关均可）。

### 方式二：源码运行

```bash
cd s-bot
npm install
npm run dev
```

前端开发地址：`http://localhost:5173`

**不配置模型也能跑**：未填写模型配置时使用本地 mock 回复，方便先体验界面与协作流程。

接入真实模型：

```bash
cp .env.example .env
# 填写 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
```

也可以直接在界面「设置 → 模型服务」中添加模型。模型配置好以后，服务端启动日志会打印运行时与模型信息。

### 环境变量（`.env.example`）

| 变量 | 说明 |
|---|---|
| `LLM_BASE_URL` | OpenAI 兼容接口的基础地址 |
| `LLM_API_KEY` | 模型 API Key |
| `LLM_MODEL` | 默认模型名 |
| `SUP_MODEL` | 主持人/评审使用的小模型（可选） |
| `MATTERMOST_URL` / `MATTERMOST_TOKEN` | Mattermost 地址与系统 Bot Token（也可在界面设置） |
| `SBOT_DB` | SQLite 文件位置，默认 `./data/sbot.db` |
| `SBOT_DATA_DIR` | 数据目录（附件、产物、同步状态、日志等） |
| `PORT` | 服务端监听端口，默认 `8787` |
| `SBOT_LAN_DISCOVERY` | 设为 `0` 可关闭局域网自动发现 |

> 当前版本定位为**本地单用户工作台**。如果要部署到共享服务器供多人使用，请先做好反向代理鉴权、每用户数据隔离和 HTTPS，避免多人共用同一份数据与凭据。

---

## 🧩 功能全景

### ⏰ 定时任务

- 支持对智能体说「明天 9:30 给研发团队频道发送消息」「每天 09:00 给 AI 日报频道发送提醒」「10 分钟后发送…」，智能体通过内置 `sbot-schedule` MCP 的 `schedule_message` 创建持久化定时任务，并返回任务 ID 与下次执行时间；
- 支持时间自然表达（明天/今天/周几 + 时间、具体日期时间、N 分钟后、每天重复），按 S-BOT 本机时区解析；频道可按显示名/名称或 `channel_id` 解析；
- 当前支持向 Mattermost 频道发送消息，支持仅一次 / 每天重复；到点由后台调度每 5 秒检查并发送，失败自动重试最多 3 次，S-BOT 未运行导致错过的一次性任务会标记为错过执行；
- 可用 `schedule_list` 查看、`schedule_cancel` 取消；提示词会明确要求智能体必须调用工具并拿到任务 ID 后才能说已安排，不支持的任务类型会明确说明；
- 注意：到点时 S-BOT 必须保持运行（可最小化到托盘）。

### 🧩 扩展插件（插件模式）

- 插件加载后自动在「连接拓扑」中生成插件卡片（名称、版本、启用/配置状态，点击查看插件作用/组成并可跳转插件面板配置）；插件安装/配置/启停/卸载自动刷新拓扑缓存；
- 左侧菜单「插件」面板：从插件市场加载、上传本地插件 zip 或直接把插件 .zip 拖入插件面板（支持多 zip 依次导入）后，插件卡片直接显示在面板的「已加载插件」区域，点击卡片查看插件详情，点击「配置」按钮从右侧弹出配置抽屉（字段由 `plugin.json` 的 `config.fields` 声明，支持 text / textarea / password / url / number / switch / select，密钥字段加密保存且不回显）；设置 → 扩展插件也保留已安装插件的配置卡片；
- 插件包可自带智能体模板（`agents`）、技能（`skills`）、提示词片段（`prompts`）和 MCP 服务声明（`mcp.servers`，支持远程 HTTP 与本地 stdio 命令）；保存并启用后自动安装到智能体库 / 技能目录 / 执行引擎配置，并可用 `{{config.xxx}}` 等占位符注入配置值；
- 支持升级（保留已有配置与密钥）、启用 / 停用、测试（检查必填项并探测远程 MCP）、卸载（清理插件自带智能体、技能与插件目录）；设置页可「下载示例插件」直接试用；
- 左侧菜单新增「插件」插件面板（插件市场地址在「设置 → 扩展插件」配置，默认 `http://10.201.2.38:8085/item/sbot/plugin/market`）可浏览市场插件卡片，点击查看作者、版本、发布时间、大小、能力、配置方式与详情；点「加载插件」或上传本地插件后卡片直接显示在插件面板「已加载插件」区域，点击卡片查看详情，点击「配置」打开右侧配置抽屉；
- 插件市场地址只在「设置 → 扩展插件」中配置（插件面板不再提供地址配置，设置页也仅保留市场地址这一项配置）；地址可为 `index.json` 完整地址或站点根地址（自动追加 `/index.json`）；索引支持数组或 `{ name, plugins }`，插件项含 `downloadUrl`、`sha256`、`publishedAt`、`configGuide`、`readme` 等，客户端通过服务端代理拉取并校验；
- 共享到技术组件中心插件库：设置 → 扩展插件卡片点「共享到中心」会把插件 zip 与元数据上传到中心（`/item/sbot/plugin/share`），并自动发布中心公告触发其他客户端的消息中心通知（`【插件发布】/【插件更新】`，可打开公告跳转插件面板）；中心效能中心新增「插件库」展示卡片与详情；其他客户端把插件市场地址配置为 `<技术组件中心地址>/sbot/plugin/market`（或使用默认地址）即可浏览并加载这些插件；
- 第一版为声明式插件，不执行插件自带任意前端脚本；需要自定义逻辑时由插件通过 MCP 服务承载；完整插件开发规范见「使用手册 → 二十六、扩展插件（插件模式与开发规范）」，S-BOT 助手可直接按手册回答。

### 🤖 智能体与群聊

- 创建 / 编辑智能体，支持导入导出智能体包、技能包和版本管理；
- 对话式创建智能体、技能和群聊工作流（Agent Coach / Workflow Coach）；
- 群聊支持成员管理、发言规则、AI 判定完成、群内任务挂载；
- 执行结束后自动识别是否产生任务，并从后续对话持续汇总任务摘要；
- 聊天支持流式输出、消息引用、文件/代码片段引用、草稿保留、左对齐消息列表。
- **模型循环保护**：流式输出重复片段（长片段连续 3 次 / 中等片段 6 次 / 短片段 24 次）、输出超过约 12 万字、单轮运行超过 30 分钟、同一工具以相同参数连续调用 3 次 / 累计 6 次、单轮工具调用超过 80 次时，服务端自动中断并提示原因，保留已生成内容，可回复「继续」从中断处接着执行；阈值支持 `SBOT_MAX_OUTPUT_CHARS` / `SBOT_MAX_TOOL_CALLS` / `SBOT_MAX_RUN_MS` 调整。

### 🔔 消息中心（GitLab + 中心公告）

- 左侧「消息中心」统一聚合两类消息：GitLab 通知、技术组件中心通知公告；来源筛选支持「全部 / GitLab / 中心公告」，置顶公告优先展示，侧栏显示未读总数；
- GitLab 通知保留 MR / 评审 / 测试类型，以及仓库绑定、分支与提交、MR 标签页；评审通知可生成任务并派发智能体；
- 技术组件中心公告复用设置里的中心地址（默认 `http://10.201.2.38:8085`，自动补 `/item`）：服务端启动后立即拉取，之后每 2 分钟主动调用 `/item/notice/listAll`，只展示 `status=PUBLISHED` 的公告；
- 首次同步仅把最近 7 天内发布的公告标为未读，更早的作为已读历史导入；后续新公告或标题/正文/发布时间变化会重新标未读；取消发布/删除的公告自动隐藏；
- 公告详情展示发布人、发布时间、浏览/点赞数与正文，支持复制正文、「让智能体解读」和「生成任务」；解读/任务默认挂到当前会话并指派智能体执行，任务来源标记为「中心公告」；
- 支持单条已读、全部已读和「立即刷新」；同步失败时保留本地缓存并在顶部提示错误；中心接口要求登录时自动复用 Mattermost SSO 换取的中心会话；
- 共享智能体 / 更新智能体版本时会向技术组件中心发布公告：列表标记为「智能体」或「版本」，详情展示分享人（或更新人）、版本变更、更新说明、简介、模型、技能、知识库、标签与系统提示词节选，并支持一键「同步到本地」。

### 🩺 效能中心（个人视图）

- 左侧「效能中心」展示个人智能体数量、技能数量、知识库数量、任务数量（各指标带口径说明）、任务类型分布饼图与智能体效能排行（任务处理数、平均时长、节省工时估算、综合分、状态）；
- 点击排行中的智能体打开抽屉：查看任务处理过程时间线、六维 AI 评分（需求理解 / 代码实现 / 上下文理解 / 异常处理 / 测试执行 / 工具使用）与加权综合分，可点击「让 AI 检测执行过程」生成优化建议；
- 采纳优化建议后会写入该智能体的系统提示词与结构化定义，自动提升补丁版本号（如 `v1.0.0 → v1.0.1`）并写入版本/发布记录；共享智能体更新版本时同步发布版本更新公告；
- 右上角「智能体体检」打开批量体检抽屉：顶部显示体检进度，逐个智能体触发 AI 优化检测，每个体检结果从左侧滑入并可点击查看详情与采纳优化；
- 评分、优化建议与任务关联信息随 S-BOT 终端上报同步到技术组件中心团队视图（团队资产、AI 参与项目/任务、项目-任务-智能体关联、团队智能体排行与优化）。

### 📋 任务与工作

- **任务管理**：左侧边栏独立页面，支持列表和看板视图（待处理 / 进行中 / 待确认 / 已完成 / 已取消，可拖拽改状态）；
- 任务支持标题、描述、优先级、指派人、关联会话、截止时间、逾期提醒、任务来源（手动创建 / 对话建议 / GitLab / 技术组件中心 / 导入）；
- 支持按状态、优先级、指派人、截止时间、来源筛选和排序（筛选条件默认单行，放不下可点击展开）；支持多选批量完成、批量改状态/优先级、批量稍后/归档、批量删除；
- 支持收件箱视图、稍后提醒、置顶、归档/恢复、检查清单、子任务（人工确认后再派发）以及任务列表独立滚轮滚动；
- 新建/编辑任务可设置截止时间，并可勾选登记到技术组件中心（选择已有项目或新建项目）；
- 对话任务建议悬浮卡片支持编辑、关闭和中心项目登记；
- **技术组件中心任务页签**：使用当前 Mattermost 单点登录身份读取分配给我的项目任务，点击任务可打开任务详情页；
- **工作内容**：按个人或参与项目维度读取技术组件中心的日报、周报、月报、年报；月报/年报支持根据日报/周报自动汇总；支持根据本地任务自动生成日报/周报/月报/年报素材（已完成、进行中/待处理、问题与风险），未登录中心时也可用本地任务生成。

### 💻 代码与执行

- 绑定本地代码目录，智能体在绑定目录内执行代码任务；
- **执行权限模式**：聊天顶栏切换严格审批 / 自动编辑 / 全自动，按会话保存；
- **任务独立 Worktree**：为任务创建独立 Git Worktree 与分支，派发执行时自动绑定；支持任务 Git 状态、文件 diff 审查、勾选文件提交、AI 生成提交信息、推送分支、一键推送并创建 GitLab MR，以及独立工作区代码回退；
- 对话支持「回退到此」删除后续消息并重置执行上下文（不回退代码文件）；
- 代码面板：Monaco 只读编辑器、文件树懒加载、改动文件优先展示、单列行号 diff、支持拖拽调宽、放大和独立窗口；改动视图默认轻量 diff 渲染，Monaco 按需切换；面板隐藏/关闭后停止轮询与跟随，聊天流式输出批量刷新、长代码块默认折叠，低配电脑更流畅；
- Git 状态、文件 diff、分支、提交、推送等常用操作；
- GitLab 仓库集成与 MR 相关能力；
- 待发送队列：回复进行中继续发送会自动入队，当前轮结束后按顺序自动发送；支持编辑、拖动排序、全部立即发送或单条立即发送；
- 输入框快捷能力：
  - `@` 搜索智能体和当前工作区文件；
  - `@路径:10-25` 引用代码片段；
  - `/` 打开命令菜单（`stop` / `flush` / `clear` / `code` / `help`）；
  - `Ctrl/Cmd + K` 全局搜索会话标题与消息并跳转定位。

### 🎯 接口压测（JMeter MCP）

- 不内置 JMeter，只内置 JMeter MCP 工具：在「设置 → 压测（JMeter MCP）」填写本机 JMeter 地址（`jmeter.bat` 完整路径或 `JMETER_HOME` 目录）与可选 `JAVA_HOME`，检测通过后启用；
- 内置「jmeter-load-test」技能规范压测闭环：读代码梳理接口与调用顺序 → 和用户确认接口清单/测试数据/并发时长/SLA 阈值 → 用户确认后生成 `.jmx` → 后台压测 → 输出报告；
- 智能体工具：`jmeter_build_plan`（按接口顺序生成 `.jmx`，支持 JSONPath/正则提取变量传递、响应码/包含/JSONPath 断言、CSV 多用户参数化、每线程一次步骤、延迟与 `-J` 参数覆盖）、`jmeter_run_test`（后台异步执行，立即返回任务 ID）、`jmeter_run_status`（查询进度，完成后返回完整报告）、`jmeter_stop_test`（终止进程树并输出已采样本临时报告）、`jmeter_analyze_jtl`（分析 JTL 并做 SLA 判定）、`jmeter_status` / `jmeter_list_results` / `jmeter_list_jobs`；
- 压测报告：总览、吞吐量 TPS（含峰值）、平均/最小/最大、P50/P90/P95/P99、SLA 达标判定、按平均耗时排序的接口明细、错误汇总；默认保存 Markdown 报告，可选生成 JMeter HTML 仪表盘，需要 Word 版可用 Office 工具转换；连接拓扑页同步展示 JMeter 压测节点状态。

### 🎨 Penpot 设计（MCP）

- Penpot 已迁移为 S-BOT 默认插件「Penpot 设计」：在左侧「插件」面板的「已加载插件」区域点击 Penpot 设计卡片查看详情，点击「配置」在右侧抽屉中填写 Penpot 地址（默认 `http://10.200.26.183:9001/`）或直接粘贴 Penpot「账号 → 集成 → MCP Server」复制的完整 MCP 链接（自动拆出地址和 Key）以及 MCP Key，点击「保存并启用」后 Key 加密保存、界面不回显，执行引擎自动重启并加载远程 MCP 工具；旧版设置里的 Penpot 地址、Key 和启用状态会在升级启动时自动迁移，并保持旧版 settings 字段镜像以兼容旧版本；
- 插件配置抽屉的「测试」会验证两层：MCP 服务/工具列表（如 `execute_code`、`high_level_overview`、`penpot_api_info`、`export_shape`）以及通过只读 `execute_code` 探测代码检查是否已有 Penpot 设计文件会话连接（`high_level_overview` 不依赖插件，不能用于判断会话是否连接）；如果服务连通但还没有设计文件会话，请在 Penpot 文件里点击工具栏/右上角的 MCP → Connect（按钮变紫色 / Connected）后再次点「测试」。若连接后几秒断开，先硬刷新或清除 Penpot 站点数据，仍不行时检查/升级修复了该 MCP 断连问题的 Penpot 版本；
- 设计页面：智能体读取现有组件、颜色、字体、间距 token 和页面结构后直接创建/修改页面，优先复用已有设计规范，大规模改动前先说明；
- 评审页面：强制只读，只分析不修改设计文件，输出问题清单、严重程度、定位、依据和修改建议；
- 设计稿转代码：支持 Vue2、Vue3、React，自动识别或遵循目标项目的框架、TypeScript、Tailwind / CSS Modules 等方案；
- 视觉验证：生成页面后可用现有 Playwright 浏览器插件启动预览并按设计稿视口截图，再与 Penpot `export_shape` 设计图对比并修正差异；模型不支持看图或插件未启用时会明确说明未做截图对比；
- 设计任务沿用现有任务机制：首页对话中的设计需求会自动识别任务、分配智能体并生成任务；主动与智能体对话时仍可手动选择是否生成任务；
- HTTPS 自签站点：在「设置 → HTTPS 受信站点」可从设置面板自定义添加/移除站点（如 `https://10.200.26.183:9443`），信任方式支持「忽略 HTTPS 证书校验（仅内网自签）」或粘贴 PEM 格式自定义 CA 证书；添加后 S-BOT 连接测试与执行引擎自动应用，无需浏览器启动参数；
- 连接拓扑页自动展示「Penpot 设计」默认插件节点、配置状态和说明，点击可直达插件面板配置；S-BOT 使用手册已补充 Penpot 默认插件配置与使用说明。

### 📚 知识库与文档

- RAGFlow 知识库检索与引用角标，回答可以定位到具体文档和片段；
- 设置页支持知识库数据集的新增/删除；
- 支持智能体对话产物在聊天界面预览或下载；
- Office 工具能力（按需安装离线资源包）与文件预览。

### 💬 Mattermost 集成

- **单点登录**：设置 Mattermost 地址、OAuth Client ID / Secret 后自动打开浏览器完成 SSO；优先使用当前用户 Mattermost access token，Bot Token 作为可选兜底；
- **私聊同步**：Mattermost 私聊和 S-BOT 私聊互通，支持自动回复策略、手动回复回写；
- **频道 / 群组 @我 同步**：把频道里 `@我` 的消息同步成 S-BOT 群聊，支持回复到对应频道；
- **图片同步**：支持 png / jpg / gif / webp / bmp，单张不超过 5MB、每条最多 4 张；支持视觉模型识别，非视觉模型自动降级为文字提示；
- **转发与分享**：会话可复制 / 下载 Markdown、下载独立 HTML、转发到 Mattermost；
- **群邀请**：群主可在 S-BOT 群聊顶部「邀请到 Mattermost」发送带加入链接的邀请卡片，或复制邀请链接；链接 7 天内有效，接收方点击链接打开落地页并唤起 `sbot://` 协议，在确认弹窗中点击「接受并加入」后通过 P2P 群聊逻辑入群；
- **智能体 Mattermost 工具（MCP）**：配置 Mattermost 后，执行引擎自动获得 `mattermost_list_channels`（查询可访问频道）和 `mattermost_send_channel`（向频道 ID 发送消息，支持 `@here`/`@channel` 提及与本地文件附件）；智能体直接复用设置面板里的 Mattermost 身份，不需要接触 Token。

### 🗂️ Seafile 同步知识库

- 设置中配置 Seafile 地址、只读账号和同步映射（资料库 + 目录 ↔ RAGFlow 数据集）；
- 支持同步周期、文件类型白名单、单文件大小上限、内容哈希去重；
- 增量同步、解析轮询、失败重试 3 次、对账、状态库恢复和同步日志；
- 只删除由本程序管理的文档，不触碰手工上传文件；
- 连接拓扑中展示 Seafile 云盘节点与绿色「文件同步」链路。

### 🌐 局域网协作与扩展

- 局域网飞秋式发现（UDP 广播/组播），也支持手动添加同事 IP:端口；
- P2P 私聊、P2P 群聊、群成员同步、远程智能体执行；
- P2P 群邀请：支持局域网推送邀请和 7 天邀请链接；
- 找同事：搜索本地真人和 Mattermost 用户；支持通过 Mattermost 给同事发送邀请；
- 服务器管理（SSH / Web 终端）、云端终端、网络监控等运维页面；
- 模型服务：内置 DeepSeek / 千问 / OpenAI / Claude / Gemini / Kimi / 智谱 / 硅基流动 / Ollama 等预设，模型 ID 可拉取，支持自定义 OpenAI 兼容接口；统一模型调度器支持全局/单模型并发上限、运行与排队观测、失败冷却、自动路由（绑模型 > 会话模型 > 默认/按任务自动挑选）和候选链回退，执行引擎会话按路由结果显式切换模型；
- 会话右键支持「只显示数量不提醒」：保留未读数字但不弹桌面通知，可随时恢复消息提醒；
- 支持亮色 / 暗色 / 跟随系统主题、桌面通知、托盘运行、单实例和检查更新。

---

## 🛠️ 技术栈

- **桌面端**：Electron + TypeScript，Windows 安装包（NSIS）
- **前端**：React + Vite，Monaco Editor 按需加载，统一使用 `@ant-design/x-markdown` 渲染 Markdown，自研代码面板 / 任务管理 / 工作流界面
- **后端**：Node.js + Hono + SQLite（`node:sqlite`）+ SSE，本地优先、单进程启动
- **执行引擎**：opencode（Coding Agent）Sidecar，支持 MCP 工具、权限审批、多轮工具调用
- **集成**：Mattermost（SSO / API / MCP）、RAGFlow（检索增强）、Seafile（同步知识库）、GitLab（MR / 仓库）、技术组件中心（任务 / 日报 / 通知公告）、JMeter（压测 MCP）、Penpot（设计 MCP）、局域网 P2P
- **模型**：支持任意 OpenAI 兼容接口、内网模型网关、本地 Ollama、DeepSeek 等

---

## 📦 构建与打包

```bash
# 类型检查
npm run typecheck

# 构建服务端与前端
npm run build

# 打包 Windows 桌面安装包
cd apps/desktop
npm run build:main
npm run dist
```

打包产物位于 `apps/desktop/release/`：`S-BOT Setup <版本>.exe` 和 `latest.json`。

内网环境下载 Electron 依赖较慢时，可先配置镜像：

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
```

GitHub Release：<https://github.com/shihaor/s-bot/releases>

---

## 📁 目录结构

```
s-bot/
├─ apps/
│  ├─ web/            React + Vite 前端（聊天/任务/工作内容/设置/代码面板等）
│  └─ desktop/        Electron 桌面壳与 Windows 安装包打包
├─ packages/
│  ├─ shared/         共享 TypeScript 类型
│  └─ server/         Hono + SQLite + SSE + 智能体执行 + 各类系统集成
├─ scripts/           开发启动与探测脚本
├─ .env.example       环境变量示例
├─ CHANGELOG.md       版本更新日志
└─ LICENSE            AGPL-3.0
```

数据默认存在数据目录的 `sbot.db`（可通过 `SBOT_DB` / `SBOT_DATA_DIR` 指定）；附件、产物、同步状态和日志也保存在数据目录中。

---

## 🔑 搜索关键词 / Keywords

> 以下关键词用于 GitHub / 搜索引擎发现本项目：

**中文**：AI 同事、AI 团队、AI 工作台、多智能体、多 Agent 协作、智能体、AI 编程助手、AI 写代码、代码智能体、Coding Agent、自主智能体、Agent 编排、Agent 工作流、真人在环、Human-in-the-Loop、本地优先、本地部署 AI、内网 AI、私有化 AI、离线 AI、开源 AI、免费 AI、Electron 桌面应用、AI 群聊、机器人协作、代码评审、Git 提交、GitLab MR、Worktree、任务管理、看板、知识库问答、RAG、RAGFlow、Mattermost、Seafile、MCP、模型网关、DeepSeek、Ollama、OpenAI 兼容接口、大模型应用、内网协作、局域网 P2P、文件同步、AI 办公、JMeter、接口压测、压力测试、性能测试、Load Testing、性能报告、SLA、TPS。

**English**: AI Agent Team, Multi-Agent Collaboration, Multi-Agent System, AI Coworker, AI Colleague, AI Coding Agent, Coding Assistant, Autonomous Agent, Agent Orchestration, Agent Workflow, Human-in-the-Loop, Local-First AI, Private AI Deployment, Self-Hosted AI, Intranet AI, Offline AI, Open Source AI, Free AI, Desktop AI App, Electron App, TypeScript, React, Node.js, SQLite, opencode, MCP, Model Context Protocol, Code Review, Git Worktree, GitLab MR, Task Management, Kanban, Knowledge Base, RAG, RAGFlow, Mattermost, Seafile, DeepSeek, Ollama, OpenAI-compatible API, LLM, AI Workspace, LAN P2P, Privacy, AGPL-3.0, JMeter, API Load Testing, Stress Testing, Performance Testing, Load Testing, SLA, TPS.

---

## 📈 项目趋势

<div align="center">

[![Star History Chart](https://api.star-history.com/svg?repos=shihaor/s-bot&type=Date)](https://star-history.com/#shihaor/s-bot&Date)

</div>

- ⭐ **Stars 趋势**：上方为 Star 历史曲线，欢迎点 Star 让趋势持续上升
- 🍴 **Forks / Watchers / Issues / PRs**：可点击顶部徽章实时查看项目活跃度
- 🚀 **持续迭代**：版本更新记录见 [CHANGELOG.md](./CHANGELOG.md)，最新安装包见 [Releases](https://github.com/shihaor/s-bot/releases)

---

## 🤝 欢迎一起开发

S-BOT 还在快速迭代，非常欢迎任何形式的参与：无论是提一个 Bug、补一段文档，还是实现一个新功能，都能帮项目变得更好。

### 如何参与

- ⭐ **Star / Watch**：给项目点个 Star，关注版本更新
- 🐛 **提 Issue**：反馈 Bug、提出新功能或使用体验建议（最好附上复现步骤、截图或系统环境）
- 🔧 **提交 PR**：修复 Bug、实现新功能、优化 UI/性能
- 📝 **完善文档**：修正错别字、补充使用示例、翻译文档（目前已有中英文 README）
- 💬 **分享经验**：把 S-BOT 介绍给同事或团队，分享你的使用场景与配置经验
- 🧩 **扩展集成**：欢迎扩展 MCP 工具、模型适配、内网系统集成（Mattermost / Seafile / RAGFlow / GitLab 等）

### 本地开发与提交流程

1. Fork 本仓库并 clone 到本地
2. 安装依赖并启动：`npm install` → `npm run dev`
3. 从 `main` 新建分支：`git checkout -b feat/your-feature`
4. 完成修改后执行检查：`npm run typecheck` 和 `npm run build`
5. 提交 PR，说明改动内容、关联 Issue（如有）和验证方式

> 欢迎先开 Issue 讨论方案再动手；带 `good first issue` / `help wanted` 标签的任务适合第一次参与。
> 贡献代码即表示同意以 [AGPL-3.0](./LICENSE) 协议发布。

### 贡献者

感谢每一位参与 S-BOT 的贡献者，期待你的头像出现在这里！

[![Contributors](https://contrib.rocks/image?repo=shihaor/s-bot)](https://github.com/shihaor/s-bot/graphs/contributors)

---

## 🙏 致谢

感谢以下开源项目与社区（排名不分先后）：

[opencode](https://github.com/sst/opencode) · [Electron](https://www.electronjs.org/) · [React](https://react.dev/) · [Vite](https://vitejs.dev/) · [Monaco Editor](https://microsoft.github.io/monaco-editor/) · [Hono](https://hono.dev/) · [SQLite](https://www.sqlite.org/) · [Apache JMeter](https://jmeter.apache.org/) · [Mattermost](https://mattermost.com/) · [RAGFlow](https://ragflow.io/) · [Seafile](https://www.seafile.com/) · [GitLab](https://about.gitlab.com/) · 以及所有贡献 Issue、PR 和 Star 的朋友。

---

## 📝 说明与边界

- **费用**：S-BOT 软件本身不收费，不售卖模型 token 或订阅；使用第三方模型/服务时按对应服务商规则结算，或使用你自己的本地模型。
- **数据**：本地优先设计，数据默认保存在本机数据目录；Mattermost / Seafile / RAGFlow 等凭据配置也保存在本机，请注意数据目录的访问权限和备份。
- **Mattermost 群邀请**：接收方需要安装支持 `sbot://` 协议的新版 S-BOT，并与发起方网络互通（能访问发起方 17070 端口）；邀请链接相当于入群凭证，请只发到可信频道。
- **旧版兼容**：新版本升级前建议备份数据目录；详细使用说明见客户端内「使用手册」。

---

## 📄 协议

[AGPL-3.0](./LICENSE)

---

<div align="center">

**如果 S-BOT 对你有帮助，欢迎点一个 ⭐ Star，让更多需要 AI 协作工作台的人找到它！**

</div>
