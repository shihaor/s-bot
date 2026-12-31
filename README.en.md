<div align="center">

<img src="./apps/desktop/assets/icon.png" alt="S-BOT Logo" width="120" height="120" />

# S-BOT

### More than a chat box — a team of AI coworkers that actually works, executes and delivers

**Multi-Agent Collaboration · AI Coding Agent · Human-in-the-Loop · Local-First · Intranet-Ready · Open Source & Free**

[简体中文](./README.md) · [English](./README.en.md)

[![License](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](./LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Web-lightgrey.svg)](#-quick-start)
[![Electron](https://img.shields.io/badge/Electron-Desktop-47848F?logo=electron&logoColor=white)](./apps/desktop)
[![TypeScript](https://img.shields.io/badge/TypeScript-React%20%2B%20Node-3178C6?logo=typescript&logoColor=white)](./apps/web)
[![Local First](https://img.shields.io/badge/Local--First-Private%20%26%20Offline-3ddc97.svg)](#-highlights)
[![Free](https://img.shields.io/badge/Open%20Source-Free%20Forever-orange.svg)](https://github.com/shihaor/s-bot/releases)

[![GitHub stars](https://img.shields.io/github/stars/shihaor/s-bot?style=social)](https://github.com/shihaor/s-bot/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/shihaor/s-bot?style=social)](https://github.com/shihaor/s-bot/forks)
[![GitHub issues](https://img.shields.io/github/issues/shihaor/s-bot)](https://github.com/shihaor/s-bot/issues)
[![Last commit](https://img.shields.io/github/last-commit/shihaor/s-bot)](https://github.com/shihaor/s-bot/commits/main)
[![Contributors](https://img.shields.io/github/contributors/shihaor/s-bot)](https://github.com/shihaor/s-bot/graphs/contributors)

[✨ Highlights](#-highlights) · [🚀 Quick Start](#-quick-start) · [🧩 Features](#-features) · [📈 Project Trends](#-project-trends) · [🤝 Contributing](#-contributing) · [🔑 Keywords](#-keywords)

</div>

---

## 🌟 What is S-BOT?

**S-BOT is a local-first collaboration workspace for "AI coworkers + real people".**

It is not just another chat window. It gives you an **AI team** that can discuss, review, write code, run commands and deliver real results:

- 🧑‍💻 **Create role-based agents with skills and boundaries**: product managers, architects, backend engineers, QA, writers, ops, etc.
- 👥 **Work together in group chats**: multiple AI coworkers plus real humans discuss, review each other, `@` specific members and wait for human sign-off.
- ⚡ **Actually executes**: powered by the opencode execution engine — reads/writes files, runs commands, operates Git, creates task worktrees and opens GitLab merge requests.
- 🏠 **Your data stays local / on your intranet**: local SQLite storage, intranet LLM gateways, P2P collaboration, Mattermost, RAGFlow and Seafile — with no dependency on external cloud services.
- 🪶 **Smooth even on low-end PCs**: on-demand Monaco loading, lightweight diff, batched streaming rendering, message windowing and lazy-rendered code panels.
- 🆓 **Open source and free**: the software itself has no subscription or in-app purchases; bring your own API key, local model or intranet gateway.

> **In one sentence**: an open-source, self-hostable multi-agent AI desktop workspace where AI coworkers and humans chat, write and review code, manage tasks, query knowledge bases, send messages and ship results together.

---

## ✨ Highlights

| Capability | What you get |
|---|---|
| 🤖 **Role-based AI coworkers** | Each agent has its own responsibility, persona, skills, model, knowledge base and visibility; supports agent packs, skill packs (with duplicate detection) and version management |
| 👥 **Multi-agent collaboration** | Ordered group discussions, peer review, `@` mentions and human sign-off; workflow graphs and free-discussion modes |
| 🏠 **Smart Home** | Default home page: time-, festival- and task-aware AI greeting; one-line input lets AI decide between casual chat and tasks; tasks are split into a chain and matched to the best-fit agents, executed step by step with each step's output passed to the next; unmatched or failed steps can be assigned an existing agent, a newly created one, or a replacement inline and continue automatically; recoverable after reload/reopen; per-agent reply containers show live thinking progress (tool steps, streaming output) and let you reply inline or open as conversations; expandable to-do / in-progress / history pills, proactive companion care (mood/weather/breaks), Markdown preview and handoff tracking updates; home workbench interactive cards configure theme / RAGFlow / servers (auto agent key) / Mattermost / model services / Seafile / GitLab / JMeter / browser / Office |
| 🧑‍⚖️ **Human-in-the-Loop** | Agents pause for confirmation, human replies, forms or permission requests; you can continue, skip or reply as the human |
| ⌨️ **AI coding & real execution** | opencode Coding Agent engine: read/write files, run commands, edit code and execute tasks; strict approval / auto-edit / full-auto modes |
| 🧹 **Git / Worktree / MR** | Task-scoped Git worktrees and branches, diff review, selective file commit, AI-generated commit messages, branch push and one-click GitLab MR |
| 🖥️ **Fast code panel** | Read-only Monaco editor, lazy file tree, lightweight diff by default, resizable file-tree width, detached window / maximize, auto-open on agent edits |
| 🔔 **Message Center** | Unifies GitLab notifications and Component Center notices; notices are pulled proactively every 2 minutes with pinned/unread filters, first sync only marks notices from the last 7 days unread, and one click sends a notice to an agent for interpretation or task creation |
| 📊 **Efficiency Center** | Personal agent / skill / knowledge-base / task overview, task-type distribution and agent efficiency ranking; drawer shows task process, six-dimension scores and optimization suggestions, supports AI analysis, auto version release on adoption, and one-click batch agent checkup |
| 🎯 **JMeter load-testing MCP** | Reads code to list APIs and confirm a plan → builds .jmx → runs background load tests (status/stop supported) → analyzes JTL and produces SLA reports; JMeter is not bundled — just configure your local JMeter path |
| 🎨 **Penpot design MCP** | Connects to Penpot remote MCP so agents can design pages, perform read-only design reviews and turn designs into Vue2 / Vue3 / React code; optionally uses the existing Playwright plugin for screenshot comparison; design tasks reuse the normal task/conversation workflow |
| ✅ **Task management** | List / board / inbox / archive views, snooze, pin, checklists, subtasks, priority, assignee, due date, overdue reminders and bulk actions |
| 📚 **Knowledge base & documents** | RAGFlow retrieval with citation badges; Seafile-to-RAGFlow sync; Office tools and artifact preview / download |
| 💬 **Mattermost / Seafile / RAGFlow** | Mattermost SSO, DM sync, channel `@me` sync, image sync, group invites and agent Mattermost MCP tools |
| 🌐 **LAN P2P collaboration** | FeiQ-style LAN discovery, P2P DMs / groups / member sync / remote agent execution / 7-day invite links |
| 🛠️ **Ops & extensibility** | Server management (SSH / Web terminal), network monitor, model presets (DeepSeek / Qwen / OpenAI / Claude / Gemini / Ollama, etc.), light/dark themes, tray and auto-update |
| 🪶 **Low-end PC optimizations** | 60ms batched streaming, plain-text streaming render, collapsed long code blocks, message windowing, on-demand Monaco chunking (main JS ~964KB), stop polling when hidden |

---

## 🚀 Quick Start

### Option 1: Download the desktop installer (recommended)

Download the latest Windows installer from GitHub Releases:

👉 **<https://github.com/shihaor/s-bot/releases>**

> After installation, configure a model in **Settings → Model Services** (your own API key, a local model or an intranet gateway).

### Option 2: Run from source

```bash
cd s-bot
npm install
npm run dev
```

Frontend dev URL: `http://localhost:5173`

**Works without a model**: if no model is configured, S-BOT uses local mock replies so you can explore the UI and collaboration flow first.

Connect a real model:

```bash
cp .env.example .env
# fill in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
```

You can also add models directly in **Settings → Model Services**. Once configured, the server startup log prints the runtime and model info.

### Environment Variables (`.env.example`)

| Variable | Description |
|---|---|
| `LLM_BASE_URL` | Base URL of an OpenAI-compatible API |
| `LLM_API_KEY` | Model API key |
| `LLM_MODEL` | Default model name |
| `SUP_MODEL` | Small model for moderator / reviewer (optional) |
| `MATTERMOST_URL` / `MATTERMOST_TOKEN` | Mattermost URL and system Bot Token (configurable in UI too) |
| `SBOT_DB` | SQLite file path, default `./data/sbot.db` |
| `SBOT_DATA_DIR` | Data directory (attachments, artifacts, sync state, logs, etc.) |
| `PORT` | Server port, default `8787` |
| `SBOT_LAN_DISCOVERY` | Set to `0` to disable automatic LAN discovery |

> This version targets a **local single-user workspace**. To deploy on a shared server for multiple users, add reverse-proxy authentication, per-user data isolation and HTTPS first — do not share one data set and credential store across users.

---

## 🧩 Features

### ⏰ Scheduled Tasks

- Tell the agent “tomorrow at 9:30 send a message to the dev-team channel”, “every day at 09:00 send a reminder to the AI daily channel” or “in 10 minutes send…”; the agent creates a persistent scheduled job via the built-in `sbot-schedule` MCP tool `schedule_message` and returns the job ID and next run time;
- Natural time expressions are supported (today/tomorrow/weekday + time, exact date-time, “in N minutes”, daily repeat), resolved in the local timezone; channels can be resolved by display name/name or `channel_id`;
- Currently supports sending messages to Mattermost channels, once or daily; a background scheduler checks every 5 seconds, retries failed sends up to 3 times, and marks missed one-time jobs when S-BOT was not running;
- Use `schedule_list` / `schedule_cancel` to manage jobs; the system prompt requires the agent to call the tool and receive a job ID before claiming a task is scheduled, and to state clearly when a requested task type is unsupported;
- S-BOT must stay running at the scheduled time (it can be minimized to the tray).

### 🧩 Extension Plugins (Plugin Mode)

- Each loaded plugin automatically appears as a card in **Connection Topology** (name, version, enabled/configured status; click to view role/composition and jump to the Plugins panel to configure); installing, configuring, enabling/disabling or uninstalling a plugin invalidates the topology cache automatically;
- The **Plugins** panel in the left rail loads plugins from the marketplace, uploads a local zip, or accepts plugin `.zip` files dragged and dropped anywhere on the panel (multiple zips are imported sequentially); loaded plugin cards appear directly under **Loaded plugins** in the panel, and clicking a card opens its detail dialog, and clicking **Configure** opens a configuration drawer on the right (fields come from `plugin.json`'s `config.fields`: text / textarea / password / url / number / switch / select; secret fields are encrypted and never echoed back). Settings → Extension Plugins now only configures the marketplace URL;
- A plugin bundle can ship agent templates (`agents`), skills (`skills`), prompt snippets (`prompts`) and MCP service declarations (`mcp.servers`, remote HTTP or local stdio); enabling it installs them into the agent library, skills directory and execution engine config, with `{{config.xxx}}` placeholders resolved from configuration;
- Supports upgrade (keeps existing config and secrets), enable/disable, test (validates required fields and probes remote MCP endpoints) and uninstall (removes plugin-owned agents, skills and files); a downloadable sample plugin is available in the Plugins panel;
- A **Plugins** panel in the left rail (the marketplace URL is configured only in Settings → Extension Plugins, defaulting to `http://10.201.2.38:8085/item/sbot/plugin/market`; the panel has no address input), browse marketplace cards, view details (author, version, published time, size, features, configuration guide, readme), and click **Load plugin** (or upload a local zip) so the card appears directly under **Loaded plugins** in the Plugins panel, then click the card to view details, or click **Configure** to open the configuration drawer;
- The marketplace URL can be a direct `index.json` URL or a base URL (appends `/index.json`); the index supports an array or `{ name, plugins }` with `downloadUrl`, `sha256`, `publishedAt`, `configGuide`, `readme`, etc.; fetching and downloading are proxied by the server with SHA-256 verification;
- Share to the Technical Component Center plugin library: click **Share to Center** in the plugin card's configuration drawer in the Plugins panel to upload the plugin zip and metadata to `/item/sbot/plugin/share`; the center publishes a notification notice (`【插件发布】/【插件更新】`) so other clients receive a message-center notification with a button to open the Plugins panel; the center's Efficiency Center shows a **Plugin Library** with cards/details, and other clients can set the marketplace URL to `<center-url>/sbot/plugin/market` (or rely on the default) to browse and load shared plugins;
- The first version is declarative only and does not execute arbitrary plugin frontend scripts; custom logic should be provided through an MCP server. The complete plugin development specification is included in the manual (S-BOT helper can answer from it).

### 🤖 Agents & Group Chats

- Create / edit agents; import/export agent packs, skill packs and version management;
- Conversational creation of agents, skills and group workflows (Agent Coach / Workflow Coach);
- Group chats with member management, speaking rules, AI task-completion judgment and linked tasks;
- Post-run detection of tasks plus ongoing task summaries from follow-up conversations;
- Streaming replies, message quotes, file/code-snippet references, draft persistence and a left-aligned message list.
- **Model loop protection**: automatically stops a turn when streamed output repeats a block (long block 3 times / medium 6 times / short 24 times), exceeds ~120k characters, runs longer than 30 minutes, calls the same tool with identical arguments repeatedly (3 consecutive / 6 total) or exceeds 80 tool calls in one turn; generated content is kept with a clear notice so the user can reply “continue”; limits can be tuned via `SBOT_MAX_OUTPUT_CHARS` / `SBOT_MAX_TOOL_CALLS` / `SBOT_MAX_RUN_MS`.

### 🔔 Message Center (GitLab + Component Notices)

- The **Message Center** in the sidebar unifies two sources: GitLab notifications and Component Center notices; filter by All / GitLab / Component Notices, pinned notices come first, and the sidebar badge shows total unread;
- GitLab notifications keep MR / review / test types plus the repository binding, branches & commits and MR tabs; review notifications can create and dispatch tasks to agents;
- Component notices reuse the center URL from Settings (default `http://10.201.2.38:8085`, `/item` appended automatically): the server pulls immediately on startup and calls `/item/notice/listAll` every 2 minutes, keeping only `status=PUBLISHED` notices;
- On first sync only notices published in the last 7 days are marked unread; older ones are imported as read history. New notices or changed title/body/publish time become unread again; unpublished or deleted notices are hidden automatically;
- Notice details show publisher, publish time, views/likes and body, with copy body, **Ask an agent to interpret** and **Create task** actions; interpretation and tasks are linked to the current conversation and dispatched to an agent, with task source set to Component Notice;
- Supports marking one/all read and **Refresh now**; on sync failure cached notices are kept with an inline error, and if the center read API requires login S-BOT reuses the Mattermost SSO center session automatically;
- Sharing an agent / releasing a new agent version publishes a notice to the Component Center: list items are tagged **智能体** or **版本**, and details show sharer (or updater), version change, update notes, description, model, skills, knowledge bases, tags and system-prompt excerpt, with one-click **Sync to local**.

### 🩺 Efficiency Center (Personal View)

- The **Efficiency Center** in the sidebar shows personal agent / skill / knowledge-base / task counts (each with metric definitions), a task-type distribution donut, and agent efficiency ranking (tasks processed, average duration, estimated saved hours, composite score, status);
- Clicking an agent in the ranking opens a drawer with the task process timeline, six-dimension AI scores (requirement understanding / code implementation / context understanding / exception handling / testing / tool usage) and weighted composite score, plus **Let AI analyze execution** to generate optimization suggestions;
- Adopting suggestions writes them into the agent's system prompt and structured manifest, bumps the patch version (`v1.0.0 → v1.0.1`) and records a release version/history; shared agents also publish a version-update notice;
- **Agent Checkup** opens a batch-checkup drawer with a top progress bar; agents are analyzed one by one and each result slides in from the left, with click-through to details and suggestion adoption;
- Scores, suggestions and task associations are reported by the S-BOT terminal to the Component Center team view (team assets, AI-involved projects/tasks, project-task-agent relations, team agent ranking and optimization).

### 📋 Tasks & Work

- **Task management**: a dedicated sidebar page with list and board views (todo / in progress / awaiting confirmation / done / cancelled, drag to change status);
- Tasks support title, description, priority, assignee, linked conversation, due date, overdue reminders and source (manual / conversation suggestion / GitLab / component center / import);
- Filter and sort by status, priority, assignee, due date and source (single-line filters with expand); bulk complete, change status/priority, snooze/archive and delete;
- Inbox view, snooze, pin, archive/restore, checklists, subtasks (dispatched after human confirmation) and independent scrolling with sticky headers;
- Set due dates when creating/editing tasks, and optionally register into the component center (choose an existing project or create one);
- Editable task-suggestion floating cards with close and component-center registration;
- **Component center tasks tab**: reads tasks assigned to you using the current Mattermost SSO identity; click a task to open its detail page;
- **Work content**: read daily / weekly / monthly / yearly reports from the component center by person or project; monthly/yearly reports can be auto-summarized from daily/weekly reports; local tasks can also auto-generate daily / weekly / monthly / yearly work content (completed, in-progress / pending, issues & risks) even before logging in to the center.

### 💻 Code & Execution

- Bind a local code directory and let agents work inside it;
- **Execution permission modes**: switch between strict approval / auto-edit / full-auto in the chat header, saved per conversation;
- **Task-scoped Worktree**: create an independent Git worktree and branch per task and auto-bind it on dispatch; view task Git status, diff review, selective commit, AI commit message, push branch, one-click push + GitLab MR, and worktree code rollback;
- Conversation rewind ("rewind to here") deletes following messages and resets execution context (without reverting code files);
- Code panel: read-only Monaco editor, lazy file tree, changed-files-first view, single-column line-number diff, draggable width, maximize and detached window; lightweight diff by default with on-demand Monaco; stops polling and following when hidden/closed; batched streaming output and collapsed long code blocks for smoother low-end PC performance;
- Common Git operations: status, file diff, branches, commit and push;
- GitLab repository integration and MR capabilities;
- Send queue: messages sent while a reply is running are queued and auto-sent in order after the current round; edit, drag-sort, send all or send one immediately;
- Composer shortcuts:
  - `@` to search agents and workspace files;
  - `@path:10-25` to quote a code snippet;
  - `/` opens the command menu (`stop` / `flush` / `clear` / `code` / `help`);
  - `Ctrl/Cmd + K` global search across conversation titles and messages with jump-to-location.

### 🎯 API Load Testing (JMeter MCP)

- JMeter is **not bundled** — S-BOT only ships the JMeter MCP tools. Configure your local JMeter path (`jmeter.bat` or `JMETER_HOME`) and optional `JAVA_HOME` in **Settings → Load Testing (JMeter MCP)** and enable it after the built-in detection passes;
- A built-in `jmeter-load-test` skill enforces the workflow: read the codebase and list APIs / call order → confirm API list, test data, concurrency and SLA thresholds with the user → build `.jmx` → run background load test → produce the report;
- Agent tools: `jmeter_build_plan` (build `.jmx` in API order with JSONPath/regex variable extraction, response-code / contains / JSONPath assertions, CSV parameterization, once-per-thread steps, delays and `-J` overrides), `jmeter_run_test` (asynchronous background run returning a job ID), `jmeter_run_status` (progress + full report on completion), `jmeter_stop_test` (kills the process tree and reports collected samples), `jmeter_analyze_jtl` (JTL analysis with SLA verdicts), `jmeter_status` / `jmeter_list_results` / `jmeter_list_jobs`;
- Reports include overview, TPS (with peak), avg/min/max, P50/P90/P95/P99, SLA pass/fail, slowest APIs and error breakdown; saved as Markdown by default, optional JMeter HTML dashboard, and Word via the Office tool; the topology view also shows the JMeter load-testing node status.

### 🎨 Penpot Design (MCP)

- Penpot is now a default S-BOT plugin (**Penpot Design**): open the **Plugins** panel in the left rail, click the Penpot Design card under **Loaded plugins** to view details, and click **Configure** to open the right-side drawer. Enter the Penpot URL (default `http://10.200.26.183:9001/`) or paste the full MCP link copied from Penpot under Account → Integrations → MCP Server (URL and Key are split automatically) and the MCP Key, then click **Save and enable**; the key is encrypted locally and never echoed, and the execution engine restarts and loads the remote MCP tools. Existing legacy Penpot settings are migrated automatically on startup and mirrored back to the legacy settings fields for older clients;
- Clicking **Test** in the plugin configuration drawer verifies two layers: the MCP service/tool list (`execute_code`, `high_level_overview`, `penpot_api_info`, `export_shape`) and whether a Penpot design-file session is connected via a read-only `execute_code` probe (`high_level_overview` only returns instructions and does not require the plugin, so it cannot verify a session). If the service is connected but no design file session is present, open the design file in Penpot, click **MCP → Connect** in the toolbar/top-right (the button turns violet / Connected), then click **Test** again. If it disconnects after a few seconds, hard-refresh or clear Penpot site data, and check/upgrade to a Penpot version that fixes the known MCP disconnect issue;
- Design pages: agents inspect existing components, color / typography / spacing tokens and page structure, then create or edit pages while reusing the design system; large changes are explained first;
- Review pages: strictly read-only — agents analyze the design without modifying it and return issues with severity, location, evidence and suggestions;
- Design-to-code: supports Vue2, Vue3 and React, following the target project's framework, TypeScript, Tailwind / CSS Modules and existing conventions;
- Visual verification: after generating a page, agents can use the existing Playwright browser plugin to preview it, capture a screenshot at the design viewport and compare it with Penpot's `export_shape` output, then fix differences; if the model cannot see images or the plugin is disabled, the agent states that screenshot comparison was skipped;
- Design tasks reuse the normal workflow: home-page input identifies tasks, assigns agents and creates tasks automatically; direct chats with an agent keep the manual option to create a task;
- Self-signed HTTPS sites: add/remove custom sites from **Settings → HTTPS Trusted Sites** (for example `https://10.200.26.183:9443`) and choose either **ignore HTTPS certificate verification (internal self-signed only)** or paste a custom CA certificate in PEM format. Added sites apply to both S-BOT connection tests and the execution engine with no browser launch flags required;
- The topology view automatically shows a **Penpot Design** default-plugin node with configuration status and details, linking directly to the Plugins panel for configuration; the S-BOT manual includes Penpot default-plugin setup and usage instructions.

### 📚 Knowledge Base & Documents

- RAGFlow knowledge-base retrieval with citation badges that point to exact documents and snippets;
- Add/delete knowledge-base datasets in Settings;
- Preview or download agent output artifacts in the chat UI;
- Office tools (optional offline resource pack) and file preview.

### 💬 Mattermost Integration

- **Single Sign-On**: set Mattermost URL, OAuth Client ID / Secret and complete SSO in the browser; prefers the current user's Mattermost access token with optional Bot Token fallback;
- **DM sync**: Mattermost DMs and S-BOT DMs stay in sync, with auto-reply policies and manual reply write-back;
- **Channel / group `@me` sync**: messages mentioning you in Mattermost channels become S-BOT group chats, and replies go back to the channel;
- **Image sync**: png / jpg / gif / webp / bmp, up to 5MB each and 4 per message; vision models can recognize images, non-vision models fall back to text hints;
- **Forward & share**: copy / download Markdown, download standalone HTML, forward to Mattermost;
- **Group invites**: group owners can send an invite card with a join link to Mattermost or copy the link; links are valid for 7 days; the recipient opens a landing page that triggers the `sbot://` protocol and joins via the P2P group flow after confirmation;
- **Agent Mattermost tools (MCP)**: once Mattermost is configured, the engine gets `mattermost_list_channels` and `mattermost_send_channel` (with `@here`/`@channel` mentions and local file attachments); agents reuse the Mattermost identity from Settings without ever seeing the token.

### 🗂️ Seafile-to-Knowledge-Base Sync

- Configure Seafile URL, read-only account and sync mappings (library + folder ↔ RAGFlow dataset) in Settings;
- Sync interval, file-type whitelist, per-file size limit and content-hash deduplication;
- Incremental sync, parse polling, 3 retries on failure, reconciliation, state recovery and sync logs;
- Only deletes documents managed by this program, never manually uploaded files;
- Shows Seafile cloud nodes and green "file sync" links in the topology view.

### 🌐 LAN Collaboration & Extensions

- FeiQ-style LAN discovery (UDP broadcast/multicast) plus manual colleague IP:port;
- P2P DMs, P2P groups, member sync and remote agent execution;
- P2P group invites: LAN-pushed invites and 7-day invite links;
- Find colleagues: search local humans and Mattermost users; send invites via Mattermost;
- Server management (SSH / Web terminal), cloud terminal and network monitoring pages;
- Model services: built-in presets for DeepSeek / Qwen / OpenAI / Claude / Gemini / Kimi / Zhipu / SiliconFlow / Ollama, model ID fetching and custom OpenAI-compatible endpoints; a unified model scheduler enforces global / per-model concurrency limits with queue and running visibility, failure cooling, automatic routing (bound model > conversation model > default or task-based auto-pick), candidate-chain fallback, and explicit opencode session model switching;
- Conversation context menu "show count only, no notification": keep unread counts without desktop notifications, restorable anytime;
- Light / dark / system-follow themes, desktop notifications, tray, single instance and update check.

---

## 🛠️ Tech Stack

- **Desktop**: Electron + TypeScript, Windows installer (NSIS)
- **Frontend**: React + Vite, on-demand Monaco Editor, Markdown rendered with `@ant-design/x-markdown`, custom code panel / task management / workflow UI
- **Backend**: Node.js + Hono + SQLite (`node:sqlite`) + SSE, local-first single process
- **Execution engine**: opencode (Coding Agent) sidecar with MCP tools, permission approval and multi-turn tool calls
- **Integrations**: Mattermost (SSO / API / MCP), RAGFlow (retrieval augmentation), Seafile (knowledge sync), GitLab (MR / repositories), Component Center (tasks / reports / notices), JMeter (load-testing MCP), Penpot (design MCP), LAN P2P
- **Models**: any OpenAI-compatible API, intranet model gateway, local Ollama, DeepSeek, etc.

---

## 📦 Build & Package

```bash
# Type check
npm run typecheck

# Build server and web
npm run build

# Package Windows desktop installer
cd apps/desktop
npm run build:main
npm run dist
```

Output is in `apps/desktop/release/`: `S-BOT Setup <version>.exe` and `latest.json`.

If downloading Electron dependencies is slow on your intranet, configure mirrors first:

```powershell
$env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR="https://npmmirror.com/mirrors/electron-builder-binaries/"
```

GitHub Releases: <https://github.com/shihaor/s-bot/releases>

---

## 📁 Directory Structure

```
s-bot/
├─ apps/
│  ├─ web/            React + Vite frontend (chat / tasks / work / settings / code panel, etc.)
│  └─ desktop/        Electron shell and Windows installer packaging
├─ packages/
│  ├─ shared/         Shared TypeScript types
│  └─ server/         Hono + SQLite + SSE + agent execution + integrations
├─ scripts/           Dev startup and probe scripts
├─ .env.example       Environment variable example
├─ CHANGELOG.md       Release notes
└─ LICENSE            AGPL-3.0
```

Data is stored by default in `sbot.db` inside the data directory (configurable via `SBOT_DB` / `SBOT_DATA_DIR`); attachments, artifacts, sync state and logs also live there.

---

## 🔑 Keywords

> Keywords to help GitHub / search engines discover this project:

**English**: AI Agent Team, Multi-Agent Collaboration, Multi-Agent System, AI Coworker, AI Colleague, AI Coding Agent, Coding Assistant, Autonomous Agent, Agent Orchestration, Agent Workflow, Human-in-the-Loop, Local-First AI, Private AI Deployment, Self-Hosted AI, Intranet AI, Offline AI, Open Source AI, Free AI, Desktop AI App, Electron App, TypeScript, React, Node.js, SQLite, opencode, MCP, Model Context Protocol, Code Review, Git Worktree, GitLab MR, Task Management, Kanban, Knowledge Base, RAG, RAGFlow, Mattermost, Seafile, DeepSeek, Ollama, OpenAI-compatible API, LLM, AI Workspace, LAN P2P, Privacy, AGPL-3.0, JMeter, API Load Testing, Stress Testing, Performance Testing, Load Testing, SLA, TPS.

**中文**: AI 同事、AI 团队、AI 工作台、多智能体、多 Agent 协作、智能体、AI 编程助手、AI 写代码、代码智能体、Coding Agent、自主智能体、Agent 编排、Agent 工作流、真人在环、Human-in-the-Loop、本地优先、本地部署 AI、内网 AI、私有化 AI、离线 AI、开源 AI、免费 AI、Electron 桌面应用、AI 群聊、机器人协作、代码评审、Git 提交、GitLab MR、Worktree、任务管理、看板、知识库问答、RAG、RAGFlow、Mattermost、Seafile、MCP、模型网关、DeepSeek、Ollama、OpenAI 兼容接口、大模型应用、内网协作、局域网 P2P、文件同步、AI 办公、JMeter、接口压测、压力测试、性能测试、Load Testing、性能报告、SLA、TPS。

---

## 📈 Project Trends

<div align="center">

[![Star History Chart](https://api.star-history.com/svg?repos=shihaor/s-bot&type=Date)](https://star-history.com/#shihaor/s-bot&Date)

</div>

- ⭐ **Star history**: the chart above shows how the project grows; a Star helps keep the trend going
- 🍴 **Forks / Watchers / Issues / PRs**: click the badges at the top to see live project activity
- 🚀 **Continuous delivery**: see [CHANGELOG.md](./CHANGELOG.md) for release notes and [Releases](https://github.com/shihaor/s-bot/releases) for the latest installer

---

## 🤝 Contributing

S-BOT is evolving quickly, and contributions of any kind are welcome — reporting a bug, improving docs or implementing a new feature all make the project better.

### Ways to contribute

- ⭐ **Star / Watch**: give the repo a Star and follow releases
- 🐛 **Open an Issue**: report bugs, request features or share UX feedback (include repro steps, screenshots or environment info if possible)
- 🔧 **Submit a PR**: fix bugs, implement features, improve UI/performance
- 📝 **Improve docs**: fix typos, add examples, translate docs (Chinese and English READMEs are available)
- 💬 **Share your experience**: introduce S-BOT to your team and share your use cases or configuration tips
- 🧩 **Build integrations**: extend MCP tools, model adapters or intranet integrations (Mattermost / Seafile / RAGFlow / GitLab, etc.)

### Local development & PR workflow

1. Fork this repository and clone it locally
2. Install and run: `npm install` → `npm run dev`
3. Create a branch from `main`: `git checkout -b feat/your-feature`
4. Run checks after changes: `npm run typecheck` and `npm run build`
5. Open a PR describing the change, related issues (if any) and how you verified it

> Feel free to open an Issue first to discuss your idea; issues labeled `good first issue` / `help wanted` are great for first-time contributors.
> By contributing code, you agree to release it under the [AGPL-3.0](./LICENSE) license.

### Contributors

Thanks to everyone who contributes to S-BOT — we look forward to seeing your avatar here!

[![Contributors](https://contrib.rocks/image?repo=shihaor/s-bot)](https://github.com/shihaor/s-bot/graphs/contributors)

---

## 🙏 Acknowledgements

Thanks to these open-source projects and communities (in no particular order):

[opencode](https://github.com/sst/opencode) · [Electron](https://www.electronjs.org/) · [React](https://react.dev/) · [Vite](https://vitejs.dev/) · [Monaco Editor](https://microsoft.github.io/monaco-editor/) · [Hono](https://hono.dev/) · [SQLite](https://www.sqlite.org/) · [Apache JMeter](https://jmeter.apache.org/) · [Mattermost](https://mattermost.com/) · [RAGFlow](https://ragflow.io/) · [Seafile](https://www.seafile.com/) · [GitLab](https://about.gitlab.com/) · and everyone who filed issues, sent PRs or starred the project.

---

## 📝 Notes & Boundaries

- **Cost**: S-BOT software itself is free; it does not sell model tokens or subscriptions. Third-party model/service usage is billed by the provider, or use your own local model.
- **Data**: local-first by design; data stays in the local data directory by default, including Mattermost / Seafile / RAGFlow credentials stored locally. Protect and back up that directory.
- **Mattermost group invites**: recipients need a new S-BOT version supporting the `sbot://` protocol and network access to the inviter (port 17070); invite links are join credentials, share them only in trusted channels.
- **Upgrades**: back up the data directory before upgrading; see the built-in "User Manual" in the app for detailed usage.

---

## 📄 License

[AGPL-3.0](./LICENSE)

---

<div align="center">

**If S-BOT helps you, please give it a ⭐ Star so more people can find this AI collaboration workspace!**

</div>
