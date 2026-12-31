import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { S_BOT_HELPER_ID, S_BOT_MANUAL } from './manual.js';

const file = resolve(process.env.SBOT_DB || './data/sbot.db');
mkdirSync(dirname(file), { recursive: true });

export const db = new DatabaseSync(file);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  color TEXT NOT NULL,
  initial TEXT NOT NULL,
  model_id TEXT,
  system_prompt TEXT NOT NULL DEFAULT '',
  skills TEXT NOT NULL DEFAULT '[]',
  kb_ids TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  model_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  muted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_members (
  conversation_id TEXT NOT NULL,
  member_type TEXT NOT NULL,
  member_id TEXT NOT NULL,
  muted INTEGER NOT NULL DEFAULT 0,
  talk TEXT NOT NULL DEFAULT 'normal',
  PRIMARY KEY (conversation_id, member_id),
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  author_type TEXT NOT NULL,
  author_id TEXT,
  role TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  parts TEXT NOT NULL DEFAULT '[]',
  model_id TEXT,
  author_name TEXT,
  author_color TEXT,
  author_initial TEXT,
  status TEXT NOT NULL DEFAULT 'done',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scheduled_jobs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'mattermost_channel',
  payload TEXT NOT NULL DEFAULT '{}',
  repeat_type TEXT NOT NULL DEFAULT 'once',
  run_at INTEGER NOT NULL,
  next_run_at INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_run_at INTEGER,
  last_result TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_due ON scheduled_jobs(enabled, next_run_at);

CREATE TABLE IF NOT EXISTS models (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  model TEXT NOT NULL,
  base_url TEXT NOT NULL,
  api_key TEXT NOT NULL DEFAULT '',
  tools INTEGER NOT NULL DEFAULT 1,
  stream INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  conversation_id TEXT,
  creator_name TEXT NOT NULL DEFAULT '未知',
  status TEXT NOT NULL DEFAULT 'todo',
  priority TEXT NOT NULL DEFAULT 'mid',
  assignee_id TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);

CREATE TABLE IF NOT EXISTS task_chains (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  prompt TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'running',
  data TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_chains_updated ON task_chains(updated_at);

CREATE TABLE IF NOT EXISTS agent_sessions (
  conversation_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  workspace TEXT NOT NULL,
  last_message_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, agent_id)
);

CREATE TABLE IF NOT EXISTS humans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#5B8CFF',
  initial TEXT NOT NULL DEFAULT '人',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS group_workflows (
  conversation_id TEXT PRIMARY KEY,
  graph TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  graph_version INTEGER NOT NULL DEFAULT 1,
  input_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  current_node TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS workflow_steps (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  agent_id TEXT,
  status TEXT NOT NULL DEFAULT 'running',
  verdict TEXT,
  text TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);

CREATE TABLE IF NOT EXISTS servers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  host TEXT NOT NULL,
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL DEFAULT '',
  key_path TEXT NOT NULL DEFAULT '',
  key_name TEXT NOT NULL DEFAULT '',
  key_generated INTEGER NOT NULL DEFAULT 0,
  password_enc TEXT NOT NULL DEFAULT '',
  passphrase_enc TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS server_connections (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  host TEXT NOT NULL DEFAULT '',
  port INTEGER NOT NULL DEFAULT 22,
  username TEXT NOT NULL DEFAULT '',
  operator TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'terminal',
  status TEXT NOT NULL DEFAULT 'connecting',
  close_reason TEXT NOT NULL DEFAULT '',
  started_at INTEGER NOT NULL,
  connected_at INTEGER,
  ended_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_server_connections_server ON server_connections(server_id, started_at);

CREATE TABLE IF NOT EXISTS server_connection_commands (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  server_id TEXT NOT NULL,
  command TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'keyboard',
  executed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_server_connection_commands_conn ON server_connection_commands(connection_id, executed_at);
CREATE INDEX IF NOT EXISTS idx_server_connection_commands_server ON server_connection_commands(server_id, executed_at);
`);

/* 轻量迁移：给老库补列 */
function ensureColumn(table: string, column: string, ddl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

ensureColumn('agents', 'description', "description TEXT NOT NULL DEFAULT ''");
ensureColumn('agents', 'visibility', "visibility TEXT NOT NULL DEFAULT 'team'");
ensureColumn('agents', 'tools', "tools TEXT NOT NULL DEFAULT '{}'");
ensureColumn('agents', 'greeting', "greeting TEXT NOT NULL DEFAULT ''");
ensureColumn('agents', 'starter_questions', "starter_questions TEXT NOT NULL DEFAULT '[]'");
ensureColumn('agents', 'speaking_style', "speaking_style TEXT NOT NULL DEFAULT 'balanced'");
ensureColumn('agents', 'reply_length', "reply_length TEXT NOT NULL DEFAULT 'medium'");
ensureColumn('agents', 'tone', "tone TEXT NOT NULL DEFAULT 'neutral'");
ensureColumn('agents', 'default_activity', "default_activity TEXT NOT NULL DEFAULT 'realtime'");
ensureColumn('agents', 'default_interval_secs', 'default_interval_secs INTEGER NOT NULL DEFAULT 30');
ensureColumn('agents', 'subagents', 'subagents INTEGER NOT NULL DEFAULT 1');
ensureColumn('agents', 'model_params', "model_params TEXT NOT NULL DEFAULT '{}'");
ensureColumn('conversations', 'auto_reply', 'auto_reply INTEGER NOT NULL DEFAULT 1');
ensureColumn('conversations', 'sup_model', 'sup_model TEXT');
ensureColumn('conversations', 'max_turns', 'max_turns INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'p2p_group_id', 'p2p_group_id TEXT');
ensureColumn('conversations', 'p2p_host_id', 'p2p_host_id TEXT');
ensureColumn('conversations', 'p2p_token', 'p2p_token TEXT');
ensureColumn('conversations', 'p2p_peers', "p2p_peers TEXT NOT NULL DEFAULT '[]'");
/** 会话绑定的外部代码目录（拖入仓库目录时设置）；空表示用默认工作区 */
ensureColumn('conversations', 'workspace_dir', "workspace_dir TEXT NOT NULL DEFAULT ''");
ensureColumn('conversations', 'permission_mode', "permission_mode TEXT NOT NULL DEFAULT 'supervised'");
ensureColumn('conversations', 'max_humans', 'max_humans INTEGER NOT NULL DEFAULT 10');
ensureColumn('humans', 'avatar', "avatar TEXT NOT NULL DEFAULT ''");
/** 模型的能力画像（JSON：标签、上下文长度、测评结果）和价格（每百万 token 美元） */
ensureColumn('models', 'meta', "meta TEXT NOT NULL DEFAULT '{}'");
ensureColumn('models', 'input_price', 'input_price REAL NOT NULL DEFAULT 0');
ensureColumn('models', 'output_price', 'output_price REAL NOT NULL DEFAULT 0');
/** 智能体的模型策略：bound=强绑定 model_id；auto=参与智能路由 */
ensureColumn('agents', 'route_mode', "route_mode TEXT NOT NULL DEFAULT 'bound'");
/** 结构化定义（YAML/JSON 的 JSON 形式）与版本 */
ensureColumn('agents', 'manifest', "manifest TEXT NOT NULL DEFAULT ''");
ensureColumn('agents', 'agent_version', "agent_version TEXT NOT NULL DEFAULT '1.0.0'");
ensureColumn('agents', 'owner', "owner TEXT NOT NULL DEFAULT ''");
/** 同步/导入自其他终端的智能体原始归属（中心端按原始归属去重，不重复计数） */
ensureColumn('agents', 'origin_agent_id', "origin_agent_id TEXT NOT NULL DEFAULT ''");
ensureColumn('agents', 'origin_instance_id', "origin_instance_id TEXT NOT NULL DEFAULT ''");
ensureColumn('agents', 'origin_owner', "origin_owner TEXT NOT NULL DEFAULT ''");

db.exec(`
CREATE TABLE IF NOT EXISTS gitlab_links (
  conversation_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  project_path TEXT NOT NULL,
  project_name TEXT NOT NULL DEFAULT '',
  branch TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS gitlab_messages (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'mr',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  project_id TEXT NOT NULL DEFAULT '',
  project_name TEXT NOT NULL DEFAULT '',
  mr_iid INTEGER,
  unread INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
`);

ensureColumn('gitlab_messages', 'external_id', "external_id TEXT NOT NULL DEFAULT ''");
ensureColumn('gitlab_messages', 'result', "result TEXT NOT NULL DEFAULT ''");
ensureColumn('gitlab_messages', 'meta', "meta TEXT NOT NULL DEFAULT '{}'");

db.exec(`
CREATE TABLE IF NOT EXISTS center_notices (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  publish_time INTEGER NOT NULL DEFAULT 0,
  create_time INTEGER NOT NULL DEFAULT 0,
  top INTEGER NOT NULL DEFAULT 0,
  view_nums INTEGER NOT NULL DEFAULT 0,
  batter_nums INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  first_seen_at INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  meta TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_center_notices_visible ON center_notices(hidden, top, publish_time);
`);

ensureColumn('tasks', 'mr_url', "mr_url TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'mr_title', "mr_title TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'due_date', 'due_date INTEGER');
ensureColumn('tasks', 'project_id', 'project_id TEXT');
ensureColumn('tasks', 'project_title', "project_title TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'center_task_id', 'center_task_id TEXT');
ensureColumn('tasks', 'center_task_url', "center_task_url TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'source', "source TEXT NOT NULL DEFAULT 'manual'");
ensureColumn('tasks', 'category', "category TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'pinned', 'pinned INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS agent_runs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  agent_name TEXT NOT NULL DEFAULT '',
  task_id TEXT,
  category TEXT NOT NULL DEFAULT '',
  model_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'done',
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  steps TEXT NOT NULL DEFAULT '[]',
  tools TEXT NOT NULL DEFAULT '[]',
  error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_agent ON agent_runs(agent_id, started_at);
CREATE INDEX IF NOT EXISTS idx_agent_runs_conv ON agent_runs(conversation_id, started_at);
CREATE TABLE IF NOT EXISTS agent_evaluations (
  agent_id TEXT PRIMARY KEY,
  scores TEXT NOT NULL DEFAULT '{}',
  composite REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT '',
  suggestions TEXT NOT NULL DEFAULT '[]',
  analyzed_at INTEGER NOT NULL DEFAULT 0,
  analyzer TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
`);
ensureColumn('tasks', 'snoozed_until', 'snoozed_until INTEGER');
ensureColumn('tasks', 'archived_at', 'archived_at INTEGER');
ensureColumn('tasks', 'parent_task_id', 'parent_task_id TEXT');
ensureColumn('tasks', 'checklist_json', "checklist_json TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'workspace_mode', "workspace_mode TEXT NOT NULL DEFAULT 'shared'");
ensureColumn('tasks', 'repo_dir', "repo_dir TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'worktree_path', "worktree_path TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'base_branch', "base_branch TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'branch_name', "branch_name TEXT NOT NULL DEFAULT ''");
ensureColumn('tasks', 'base_commit', "base_commit TEXT NOT NULL DEFAULT ''");

db.exec(`
CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS agent_versions (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  version TEXT NOT NULL,
  manifest TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  author TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
`);
/* 版本治理：完整配置快照 / 哈希 / 父版本 / 生命周期状态 / 创建来源 */
ensureColumn('agent_versions', 'config_hash', "config_hash TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_versions', 'config_json', "config_json TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_versions', 'parent_version_id', "parent_version_id TEXT NOT NULL DEFAULT ''");
ensureColumn('agent_versions', 'status', "status TEXT NOT NULL DEFAULT 'released'");
ensureColumn('agent_versions', 'source', "source TEXT NOT NULL DEFAULT 'manual'");

db.exec(`
CREATE TABLE IF NOT EXISTS agent_releases (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  from_version_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT 'release',
  actor TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_releases ON agent_releases(agent_id, created_at);

CREATE TABLE IF NOT EXISTS agent_feedback (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  rating TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'user',
  conversation_id TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  task_id TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_feedback ON agent_feedback(agent_id, created_at);

CREATE TABLE IF NOT EXISTS optimization_tasks (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  base_version_id TEXT NOT NULL DEFAULT '',
  diagnosis TEXT NOT NULL DEFAULT '{}',
  objective TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'running',
  error TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  finished_at INTEGER
);

CREATE TABLE IF NOT EXISTS optimization_proposals (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  candidate_version_id TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  diagnosis TEXT NOT NULL DEFAULT '{}',
  changes TEXT NOT NULL DEFAULT '[]',
  reasoning TEXT NOT NULL DEFAULT '',
  expected_effect TEXT NOT NULL DEFAULT '{}',
  risk_assessment TEXT NOT NULL DEFAULT '{}',
  test_cases TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_optimization_proposals ON optimization_proposals(agent_id, created_at);
`);

/** 旧版本记录：每个智能体只保留最新一条为 released，其余归档 */
try {
  db.exec(`
    UPDATE agent_versions SET status = 'archived'
     WHERE status = 'released' AND EXISTS (
       SELECT 1 FROM agent_versions newer
        WHERE newer.agent_id = agent_versions.agent_id
          AND (newer.created_at > agent_versions.created_at OR (newer.created_at = agent_versions.created_at AND newer.id > agent_versions.id))
     )
  `);
} catch { /* ignore */ }

db.exec(`
CREATE TABLE IF NOT EXISTS usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  conversation_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cost REAL NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'plain',
  created_at INTEGER NOT NULL
);
`);

ensureColumn('messages', 'author_name', 'author_name TEXT');
ensureColumn('messages', 'author_color', 'author_color TEXT');
ensureColumn('messages', 'author_initial', 'author_initial TEXT');
ensureColumn('agents', 'owner_id', 'owner_id TEXT');
ensureColumn('agents', 'agent_group', "agent_group TEXT NOT NULL DEFAULT ''");
ensureColumn('agents', 'tags', "tags TEXT NOT NULL DEFAULT '[]'");
ensureColumn('agents', 'avatar', "avatar TEXT NOT NULL DEFAULT ''");
ensureColumn('humans', 'simulated', 'simulated INTEGER NOT NULL DEFAULT 0');
ensureColumn('servers', 'password_enc', "password_enc TEXT NOT NULL DEFAULT ''");
ensureColumn('servers', 'passphrase_enc', "passphrase_enc TEXT NOT NULL DEFAULT ''");
ensureColumn('servers', 'key_generated', 'key_generated INTEGER NOT NULL DEFAULT 0');
ensureColumn('servers', 'agent_id', "agent_id TEXT NOT NULL DEFAULT ''");
// 老数据里由「为智能体配置密钥」生成的私钥文件名以 _agent_ed25519 结尾，升级后补记为已生成密钥
db.exec("UPDATE servers SET key_generated = 1 WHERE key_generated = 0 AND key_name LIKE '%_agent_ed25519'");
// 服务重启后内存里的 SSH 会话已不存在，把上次遗留的未结束连接记录标记为已结束
db.exec("UPDATE server_connections SET status = 'closed', close_reason = CASE WHEN close_reason = '' THEN '服务重启，连接已结束' ELSE close_reason END, ended_at = COALESCE(ended_at, started_at) WHERE ended_at IS NULL");
/** 是否共享到技术组件中心（默认不共享） */
ensureColumn('agents', 'shared', 'shared INTEGER NOT NULL DEFAULT 0');
/** 共享智能体时是否同时共享私聊记忆（默认允许；关闭后其他人同步时无法拉取记忆） */
ensureColumn('agents', 'share_memory', 'share_memory INTEGER NOT NULL DEFAULT 1');
ensureColumn('tasks', 'assignee_id', 'assignee_id TEXT');
/** 备注：给真人起的别名，只在本机显示 */
ensureColumn('humans', 'remark', "remark TEXT NOT NULL DEFAULT ''");
/** 最后一次心跳时间：重启服务后也不会把所有人误判成离线 */
ensureColumn('humans', 'last_seen', 'last_seen INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'workflow_done', 'workflow_done INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'discussion_mode', "discussion_mode TEXT NOT NULL DEFAULT 'workflow'");
/** 智能体分身会话：同一智能体可拥有多个独立并发的私聊式会话 */
ensureColumn('conversations', 'clone_of_agent_id', 'clone_of_agent_id TEXT');
ensureColumn('conversation_members', 'activity', "activity TEXT NOT NULL DEFAULT 'realtime'");
ensureColumn('conversation_members', 'interval_secs', 'interval_secs INTEGER NOT NULL DEFAULT 30');

/** 一次性默认：群聊发言不限制，让智能体多轮讨论 */
function migrateUnlimitedTurns() {
  const done = db.prepare("SELECT value FROM settings WHERE key = 'max_turns_unlimited_v2'").get();
  if (done) return;
  db.exec('UPDATE conversations SET max_turns = 0');
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('max_turns_unlimited_v2', '1')").run();
}
migrateUnlimitedTurns();

/** 一次性：把「远端真人/导入」的历史消息从 author_type=user 纠正为 human，
 *  否则会渲染成本人消息（右侧 + 「导入」）。本地未登录用户的发言 author_name 为空，不受影响。 */
function migrateHumanMessages() {
  const done = db.prepare("SELECT value FROM settings WHERE key = 'msg_human_fix_v1'").get();
  if (done) return;
  db.exec("UPDATE messages SET author_type = 'human' WHERE author_type = 'user' AND author_name IS NOT NULL AND author_name != ''");
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('msg_human_fix_v1', '1')").run();
}
migrateHumanMessages();

/** 一次性：清掉历史消息里那些没意义的工具摘要（旧的 {"shellID":"sh_..."}） */
function migrateToolDetails() {
  const done = db.prepare("SELECT value FROM settings WHERE key = 'tool_detail_shellid_v1'").get();
  if (done) return;
  const rows = db.prepare("SELECT id, parts FROM messages WHERE parts IS NOT NULL AND parts LIKE '%shellID%'").all() as Array<{ id: string; parts: string }>;
  const update = db.prepare('UPDATE messages SET parts = ? WHERE id = ?');
  for (const row of rows) {
    try {
      const parts = JSON.parse(row.parts);
      if (!Array.isArray(parts)) continue;
      let changed = false;
      for (const p of parts) {
        if (p && p.type === 'tool' && typeof p.detail === 'string' && /^\s*\{\s*"(shellID|id|sessionID)"/.test(p.detail)) {
          delete p.detail;
          changed = true;
        }
      }
      if (changed) update.run(JSON.stringify(parts), row.id);
    } catch {
      /* ignore */
    }
  }
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('tool_detail_shellid_v1', '1')").run();
}
migrateToolDetails();

function seedModels() {
  const row = db.prepare('SELECT count(*) AS c FROM models').get() as { c: number } | undefined;
  if ((row?.c ?? 0) > 0) return;

  const insert = db.prepare(
    'INSERT INTO models (id, name, model, base_url, api_key, tools, stream, is_default, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const envBase = process.env.LLM_BASE_URL?.trim() ?? '';
  const envKey = process.env.LLM_API_KEY?.trim() ?? '';
  const envModel = process.env.LLM_MODEL?.trim() || 'deepseek-chat';

  const at = Date.now();
  insert.run('m_deepseek', 'DeepSeek Chat', envBase ? envModel : 'deepseek-chat', envBase || 'https://api.deepseek.com/v1', envKey, 1, 1, 1, at);
  insert.run('m_qwen', 'Qwen Turbo', 'qwen-turbo', 'https://dashscope.aliyuncs.com/compatible-mode/v1', '', 1, 1, 0, at);
  insert.run('m_local', '本地 vLLM', 'qwen2.5-32b-instruct', 'http://127.0.0.1:8000/v1', '', 0, 1, 0, at);
}
seedModels();

const now = () => Date.now();

/**
 * 演示/测试数据的固定 ID（老版本预置的 5 个智能体、2 个群、3 条任务、3 个模拟真人）。
 * 升级时一次性清理，保证用户装完就是一个干净环境。
 */
const DEMO_AGENT_IDS = ['ag_pm', 'ag_arch', 'ag_rev', 'ag_writer', 'ag_data'];
const DEMO_CONV_IDS = ['cv_g1', 'cv_g2', ...DEMO_AGENT_IDS.map((id) => `cv_dm_${id}`)];
const DEMO_TASK_IDS = ['task_seed_1', 'task_seed_2', 'task_seed_3'];
const DEMO_HUMAN_IDS = ['hu_sim_lina', 'hu_sim_wang', 'hu_sim_chen'];

function cleanupDemoData() {
  const done = db.prepare("SELECT value FROM settings WHERE key = 'demo_cleanup_v2'").get();
  if (done) return;

  for (const id of DEMO_AGENT_IDS) {
    db.prepare('DELETE FROM conversation_members WHERE member_id = ?').run(id);
    db.prepare('DELETE FROM agent_sessions WHERE agent_id = ?').run(id);
    db.prepare('DELETE FROM agents WHERE id = ?').run(id);
  }
  for (const id of DEMO_CONV_IDS) {
    db.prepare('DELETE FROM group_workflows WHERE conversation_id = ?').run(id);
    db.prepare('DELETE FROM conversation_members WHERE conversation_id = ?').run(id);
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(id);
    db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
  }
  for (const id of DEMO_TASK_IDS) db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  for (const id of DEMO_HUMAN_IDS) db.prepare('DELETE FROM humans WHERE id = ?').run(id);
  db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_cleanup_v2', '1')").run();
}
cleanupDemoData();

/**
 * 预置唯一一个「S-BOT 助手」：内置本软件使用手册，用户问它怎么用即可。
 * 只在没有同名智能体时创建，不覆盖用户后续的修改。
 * 同时在消息列表里默认放一个它的单聊，方便用户直接问。
 */
function seedHelper() {
  const exists = db.prepare('SELECT id FROM agents WHERE id = ?').get(S_BOT_HELPER_ID);
  if (!exists) {
    db.prepare(
      'INSERT INTO agents (id, name, role, color, initial, model_id, system_prompt, description, skills, kb_ids, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)',
    ).run(
      S_BOT_HELPER_ID,
      'S-BOT 助手',
      '使用向导',
      '#5B8CFF',
      '助',
      S_BOT_MANUAL,
      'S-BOT 的使用手册都在我这里，问我怎么用就行。',
      JSON.stringify(['使用帮助', '功能讲解', '问题排查']),
      '[]',
      now(),
    );
  }

  // 默认开一个 S-BOT 助手的单聊，让它在左侧消息列表里直接可见
  const dmId = `cv_dm_${S_BOT_HELPER_ID}`;
  const dm = db.prepare('SELECT id FROM conversations WHERE id = ?').get(dmId);
  if (!dm) {
    const at = now();
    db.prepare(
      'INSERT INTO conversations (id, type, title, model_id, pinned, muted, max_turns, created_at, updated_at) VALUES (?, ?, ?, NULL, 0, 0, 0, ?, ?)',
    ).run(dmId, 'dm', 'S-BOT 助手', at, at);
    db.prepare(
      "INSERT INTO conversation_members (conversation_id, member_type, member_id, muted, talk) VALUES (?, 'agent', ?, 0, 'normal')",
    ).run(dmId, S_BOT_HELPER_ID);
  }
}
seedHelper();
