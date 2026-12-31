import { useEffect, useRef, useState } from 'react';
import type { Agent } from '@sbot/shared';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Divider,
  Drawer,
  Dropdown,
  Empty,
  Flex,
  Form,
  Input,
  List,
  Modal,
  Popconfirm,
  Row,
  Select,
  Spin,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  Upload,
  type MenuProps,
} from 'antd';
import {
  ApiOutlined,
  ArrowLeftOutlined,
  CloudServerOutlined,
  CodeOutlined,
  DeleteOutlined,
  EditOutlined,
  FileTextOutlined,
  HistoryOutlined,
  KeyOutlined,
  LockOutlined,
  PlusOutlined,
  ReloadOutlined,
  RightOutlined,
  RobotOutlined,
  SaveOutlined,
  SearchOutlined,
  UploadOutlined,
} from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import ServerTerminal, { type ServerTerminalStatus } from './ServerTerminal';
import {
  createServer,
  createTask,
  deleteServer,
  fetchAgents,
  fetchServerConnectionDetail,
  fetchServerConnections,
  fetchServers,
  installAgentKey,
  testServerConnection,
  updateServer,
  type ServerConnectionDetail,
  type ServerConnectionInfo,
  type ServerConnectionStatus,
  type ServerInfo,
} from './api';

interface Props {
  onToast: (message: string) => void;
}

interface Form {
  id?: string;
  name: string;
  host: string;
  port: string;
  username: string;
  note: string;
  keyPath: string;
  keyName: string;
  keyContent?: string;
  clearKey: boolean;
  password: string;
  passphrase: string;
  hasPassword: boolean;
  hasPassphrase: boolean;
  clearPassword: boolean;
  clearPassphrase: boolean;
  agentId: string;
}

const EMPTY: Form = {
  name: '',
  host: '',
  port: '22',
  username: 'root',
  note: '',
  keyPath: '',
  keyName: '',
  keyContent: undefined,
  clearKey: false,
  password: '',
  passphrase: '',
  hasPassword: false,
  hasPassphrase: false,
  clearPassword: false,
  clearPassphrase: false,
  agentId: '',
};

type BusyAction = '' | 'save' | 'install';

interface TerminalTab {
  key: string;
  serverId: string;
  name: string;
  serverLabel: string;
  status?: ServerTerminalStatus;
}

const MAX_SERVER_TERMINALS = 2;
const MAX_TERMINAL_TABS = 8;

const CONNECTION_STATUS_META: Record<ServerConnectionStatus, { text: string; color: string }> = {
  connecting: { text: '连接中', color: 'processing' },
  connected: { text: '已连接', color: 'success' },
  closed: { text: '已结束', color: 'default' },
  error: { text: '连接失败', color: 'error' },
};

function serverName(s: ServerInfo): string {
  return s.name || s.host;
}

function serverLabel(s: ServerInfo): string {
  return `${serverName(s)} · ${s.username ? `${s.username}@` : ''}${s.host}:${s.port}`;
}

function formatTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  if (minutes < 60) return `${minutes} 分 ${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return `${hours} 小时 ${restMinutes} 分`;
}

function formFromServer(s: ServerInfo): Form {
  return {
    id: s.id,
    name: s.name,
    host: s.host,
    port: String(s.port),
    username: s.username,
    note: s.note,
    keyPath: s.keyPath,
    keyName: s.keyName,
    keyContent: undefined,
    clearKey: false,
    password: '',
    passphrase: '',
    hasPassword: s.hasPassword,
    hasPassphrase: s.hasPassphrase,
    clearPassword: false,
    clearPassphrase: false,
    agentId: s.agentId || '',
  };
}

function ServersPageContent({ onToast }: Props) {
  const [servers, setServers] = useState<ServerInfo[]>([]);
  const [serverQuery, setServerQuery] = useState('');
  const [form, setForm] = useState<Form>({ ...EMPTY });
  const [modalOpen, setModalOpen] = useState(false);
  const [postCreateServer, setPostCreateServer] = useState<ServerInfo | null>(null);
  const [postKeyBusy, setPostKeyBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<BusyAction>('');
  const [testing, setTesting] = useState(false);

  const [deletingId, setDeletingId] = useState('');
  const [terminalTabs, setTerminalTabs] = useState<TerminalTab[]>([]);
  const [activeTerminalKey, setActiveTerminalKey] = useState('');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailTestingId, setDetailTestingId] = useState('');
  const [detailTestResult, setDetailTestResult] = useState<{ serverId: string; ok: boolean; message: string } | null>(null);
  const [connections, setConnections] = useState<ServerConnectionInfo[]>([]);
  const [connectionsLoading, setConnectionsLoading] = useState(false);
  const [connectionsError, setConnectionsError] = useState('');
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [connectionDetail, setConnectionDetail] = useState<ServerConnectionDetail | null>(null);
  const [connectionDetailLoading, setConnectionDetailLoading] = useState(false);
  const [connectionDetailError, setConnectionDetailError] = useState('');
  const [taskFor, setTaskFor] = useState<ServerInfo | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskDescription, setTaskDescription] = useState('');
  const [taskPriority, setTaskPriority] = useState<'high' | 'mid' | 'low'>('mid');
  const [taskSaving, setTaskSaving] = useState(false);
  const terminalSeqRef = useRef(0);
  const terminalTabsRef = useRef<TerminalTab[]>([]);
  const activeTerminalKeyRef = useRef('');
  const dockRef = useRef<HTMLDivElement>(null);
  terminalTabsRef.current = terminalTabs;
  activeTerminalKeyRef.current = activeTerminalKey;
  const busy = busyAction !== '';

  useEffect(() => {
    void refresh();
    void fetchAgents().then(setAgents).catch(() => { /* ignore */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function reloadAgents() {
    void fetchAgents().then(setAgents).catch(() => { /* ignore */ });
  }

  function openCreate() {
    reloadAgents();
    setForm({ ...EMPTY });
    setModalOpen(true);
  }

  function openEdit(s: ServerInfo) {
    reloadAgents();
    setForm(formFromServer(s));
    setModalOpen(true);
  }

  function openDetail(s: ServerInfo) {
    setDetailTestResult(null);
    setDetailId(s.id);
    setSelectedConnectionId(null);
    setConnectionDetail(null);
    setConnectionDetailError('');
    setConnections([]);
    void loadConnections(s.id);
  }

  function closeDetail() {
    setDetailId(null);
    setDetailTestResult(null);
    setSelectedConnectionId(null);
    setConnectionDetail(null);
    setConnectionDetailError('');
    setConnectionsError('');
  }

  async function loadConnections(serverId: string) {
    setConnectionsLoading(true);
    setConnectionsError('');
    try {
      setConnections(await fetchServerConnections(serverId, 100));
    } catch (e) {
      setConnectionsError(String((e as Error).message ?? e));
    } finally {
      setConnectionsLoading(false);
    }
  }

  async function loadConnectionDetail(serverId: string, connectionId: string) {
    setConnectionDetailLoading(true);
    setConnectionDetailError('');
    try {
      setConnectionDetail(await fetchServerConnectionDetail(serverId, connectionId));
    } catch (e) {
      setConnectionDetailError(String((e as Error).message ?? e));
    } finally {
      setConnectionDetailLoading(false);
    }
  }

  function openConnection(serverId: string, connectionId: string) {
    setSelectedConnectionId(connectionId);
    setConnectionDetail(null);
    void loadConnectionDetail(serverId, connectionId);
  }

  function backToConnections(serverId: string) {
    setSelectedConnectionId(null);
    setConnectionDetail(null);
    setConnectionDetailError('');
    void loadConnections(serverId);
  }

  function closeModal() {
    if (busy || testing) return;
    setModalOpen(false);
  }

  function commitTerminalTabs(next: TerminalTab[]) {
    terminalTabsRef.current = next;
    setTerminalTabs(next);
  }

  function setActiveTerminal(key: string) {
    activeTerminalKeyRef.current = key;
    setActiveTerminalKey(key);
  }

  function updateTerminalTabStatus(key: string, status: ServerTerminalStatus) {
    const prev = terminalTabsRef.current;
    const idx = prev.findIndex((t) => t.key === key);
    if (idx < 0 || prev[idx].status === status) return;
    const next = prev.slice();
    next[idx] = { ...next[idx], status };
    commitTerminalTabs(next);
  }

  function createTerminalTab(s: ServerInfo) {
    const current = terminalTabsRef.current;
    if (current.length >= MAX_TERMINAL_TABS) {
      onToast(`最多同时打开 ${MAX_TERMINAL_TABS} 个终端会话`);
      return;
    }
    if (current.filter((t) => t.serverId === s.id).length >= MAX_SERVER_TERMINALS) {
      onToast(`同一台服务器最多同时打开 ${MAX_SERVER_TERMINALS} 个终端会话`);
      return;
    }
    terminalSeqRef.current += 1;
    const tab: TerminalTab = {
      key: `${s.id}:${terminalSeqRef.current}`,
      serverId: s.id,
      name: serverName(s),
      serverLabel: serverLabel(s),
      status: 'connecting',
    };
    commitTerminalTabs([...current, tab]);
    setActiveTerminal(tab.key);
  }

  function openTerminalForServer(s: ServerInfo) {
    const existing = terminalTabsRef.current.filter((t) => t.serverId === s.id);
    if (existing.length > 0) {
      const current = existing.find((t) => t.key === activeTerminalKeyRef.current);
      setActiveTerminal(current ? current.key : existing[existing.length - 1].key);
      dockRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    createTerminalTab(s);
  }

  function removeTabs(predicate: (tab: TerminalTab) => boolean) {
    const prev = terminalTabsRef.current;
    const oldActive = activeTerminalKeyRef.current;
    const oldIdx = prev.findIndex((t) => t.key === oldActive);
    const next = prev.filter((t) => !predicate(t));
    if (next.length === prev.length) return;
    commitTerminalTabs(next);
    if (!next.some((t) => t.key === oldActive)) {
      const nextKey = next.length
        ? next[Math.min(Math.max(oldIdx, 0), next.length - 1)].key
        : '';
      setActiveTerminal(nextKey);
    }
  }

  function closeTerminalTab(key: string) {
    removeTabs((t) => t.key === key);
  }

  async function refresh() {
    try {
      const list = await fetchServers();
      setServers(list);
      const prev = terminalTabsRef.current;
      let changed = false;
      const next = prev.map((tab) => {
        const s = list.find((x) => x.id === tab.serverId);
        if (!s) return tab;
        const name = serverName(s);
        const label = serverLabel(s);
        if (tab.name === name && tab.serverLabel === label) return tab;
        changed = true;
        return { ...tab, name, serverLabel: label };
      });
      if (changed) commitTerminalTabs(next);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    }
  }

  async function uploadKey(file: File | null) {
    if (!file) return;
    if (file.size > 200_000) {
      onToast('私钥文件太大');
      return;
    }
    const text = await file.text();
    if (!/PRIVATE KEY/.test(text)) {
      onToast('这不是有效的私钥文件（缺少 PRIVATE KEY）');
      return;
    }
    setForm((f) => ({ ...f, keyContent: text, keyName: file.name, clearKey: false }));
  }

  async function save() {
    if (!form.host.trim()) {
      onToast('先填服务器地址');
      return;
    }
    setBusyAction('save');
    try {
      const base = {
        name: form.name.trim() || form.host.trim(),
        host: form.host.trim(),
        port: Number(form.port) || 22,
        username: form.username.trim(),
        note: form.note.trim(),
        keyContent: form.keyContent,
        keyName: form.keyName || undefined,
        clearKey: form.clearKey,
        password: form.password ? form.password : undefined,
        passphrase: form.passphrase ? form.passphrase : undefined,
        clearPassword: form.clearPassword,
        clearPassphrase: form.clearPassphrase,
        agentId: form.agentId,
      };
      const wasEdit = !!form.id;
      const saved = await (wasEdit ? updateServer(form.id!, base) : createServer(base));
      onToast(wasEdit ? '已保存' : '已添加服务器');
      setModalOpen(false);
      await refresh();
      if (!wasEdit) setPostCreateServer(saved);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusyAction('');
    }
  }

  async function removeServer(s: ServerInfo) {
    if (deletingId) return;
    setDeletingId(s.id);
    try {
      await deleteServer(s.id);
      onToast('已删除');
      removeTabs((t) => t.serverId === s.id);
      if (form.id === s.id && modalOpen) setModalOpen(false);
      if (detailId === s.id) closeDetail();
      await refresh();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setDeletingId('');
    }
  }

  async function configureKeyForCreated() {
    const s = postCreateServer;
    if (!s || postKeyBusy) return;
    setPostKeyBusy(true);
    try {
      await installAgentKey(s.id);
      onToast('已给智能体配置密钥');
      setPostCreateServer(null);
      await refresh();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setPostKeyBusy(false);
    }
  }

  async function installKey() {
    if (!form.id) {
      onToast('先保存服务器');
      return;
    }
    if (!form.password && !form.hasPassword && !form.keyPath && !form.keyContent) {
      onToast('先填密码或上传私钥，再给智能体配置密钥');
      return;
    }
    setBusyAction('install');
    try {
      // 刚填的密码还没保存：先落库，否则装密钥时用的还是旧密码
      if (form.password || form.passphrase || form.clearPassword || form.clearPassphrase) {
        await updateServer(form.id, {
          password: form.password || undefined,
          passphrase: form.passphrase || undefined,
          clearPassword: form.clearPassword,
          clearPassphrase: form.clearPassphrase,
        });
        setForm((f) => ({ ...f, hasPassword: f.hasPassword || !!f.password, password: '', passphrase: '', clearPassword: false, clearPassphrase: false }));
      }
      const s = await installAgentKey(form.id);
      onToast('已给智能体配置密钥');
      setForm((f) => (f.id === s.id ? {
        ...f,
        keyPath: s.keyPath,
        keyName: s.keyName,
        hasPassword: s.hasPassword,
        hasPassphrase: s.hasPassphrase,
        password: '',
        passphrase: '',
        clearPassword: false,
        clearPassphrase: false,
      } : f));
      await refresh();
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setBusyAction('');
    }
  }

  async function testConnection() {
    if (!form.host.trim()) {
      onToast('先填服务器地址');
      return;
    }
    setTesting(true);
    try {
      const r = await testServerConnection({
        serverId: form.id,
        host: form.host.trim(),
        port: Number(form.port) || 22,
        user: form.username.trim(),
        password: form.password || undefined,
        passphrase: form.passphrase || undefined,
        keyPath: form.clearKey ? '' : form.keyPath,
        keyContent: form.keyContent,
      });
      onToast(r.ok ? '连接成功，可以保存了' : '连接失败：' + (r.error || '未知错误'));
    } catch (e) {
      onToast('连接失败：' + String((e as Error).message ?? e));
    } finally {
      setTesting(false);
    }
  }

  async function testSavedServer(s: ServerInfo) {
    if (detailTestingId) return;
    setDetailTestingId(s.id);
    setDetailTestResult(null);
    try {
      const r = await testServerConnection({ serverId: s.id });
      const message = r.ok ? '连接成功，已保存的密码或密钥可以正常登录' : `连接失败：${r.error || '未知错误'}`;
      setDetailTestResult({ serverId: s.id, ok: r.ok, message });
      onToast(r.ok ? '连接成功' : message);
    } catch (e) {
      const message = '连接失败：' + String((e as Error).message ?? e);
      setDetailTestResult({ serverId: s.id, ok: false, message });
      onToast(message);
    } finally {
      setDetailTestingId('');
    }
  }

  function openTaskModal(s: ServerInfo) {
    reloadAgents();
    setTaskTitle('');
    setTaskDescription('');
    setTaskPriority('mid');
    setTaskFor(s);
  }

  async function submitServerTask() {
    if (!taskFor || taskSaving) return;
    const title = taskTitle.trim();
    if (!title) {
      onToast('先填任务标题');
      return;
    }
    setTaskSaving(true);
    try {
      const task = await createTask({
        title,
        description: taskDescription.trim(),
        priority: taskPriority,
        serverId: taskFor.id,
        creatorName: '服务器维护',
      });
      onToast(task.assigneeId ? `已创建任务并指派给 ${taskFor.agentName || '关联智能体'}` : '已创建任务（未指派智能体）');
      setTaskFor(null);
    } catch (e) {
      onToast(String((e as Error).message ?? e));
    } finally {
      setTaskSaving(false);
    }
  }

  const hasKey = !!(form.keyPath || form.keyContent);
  const detailServer = detailId ? servers.find((s) => s.id === detailId) ?? null : null;
  const agentOptions = agents.map((a) => ({
    value: a.id,
    label: `${a.name}${a.role ? ` · ${a.role}` : ''}`,
  }));
  const terminalMenuItems: MenuProps['items'] = [
    ...(terminalTabs.length >= MAX_TERMINAL_TABS
      ? [{ key: '__terminal_limit__', disabled: true, label: `已达全局上限（最多 ${MAX_TERMINAL_TABS} 个终端会话）` }]
      : []),
    ...servers.map((s) => {
      const count = terminalTabs.filter((t) => t.serverId === s.id).length;
      const atServerLimit = count >= MAX_SERVER_TERMINALS;
      const disabled = atServerLimit || terminalTabs.length >= MAX_TERMINAL_TABS;
      return {
        key: s.id,
        disabled,
        label: (
          <Flex className="server-terminal-menu-item" justify="space-between" align="center" gap={12}>
            <span className="server-terminal-menu-name">{serverName(s)}</span>
            <span className="server-terminal-menu-addr">
              {s.username ? `${s.username}@` : ''}{s.host}:{s.port}
              {atServerLimit ? ` · 已满 ${MAX_SERVER_TERMINALS} 个会话` : ''}
            </span>
          </Flex>
        ),
      };
    }),
  ];

  const serverKeyword = serverQuery.trim().toLowerCase();
  const shownServers = serverKeyword
    ? servers.filter((s) => [s.name, s.host, s.username, String(s.port), s.note, s.agentName, s.keyName]
      .some((v) => String(v || '').toLowerCase().includes(serverKeyword)))
    : servers;

  return (
    <div className="page servers servers-ui-page">
      <Flex className="servers-head" justify="space-between" align="flex-start" gap={16} wrap>
        <div>
          <Flex align="center" gap={10} wrap>
            <Typography.Title level={4}>服务器维护</Typography.Title>
            <Tag className="servers-count-tag">{servers.length} 台</Tag>
          </Flex>
          <Typography.Paragraph type="secondary" className="servers-head-sub">
            保存常用服务器和私钥；智能体会按这里的密钥非交互连接，临时登录可以用「打开终端」。
          </Typography.Paragraph>
        </div>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          新增服务器
        </Button>
      </Flex>

      {servers.length > 0 && (
        <Flex className="servers-toolbar" align="center" gap={10} wrap>
          <Input
            className="servers-search"
            prefix={<SearchOutlined />}
            allowClear
            value={serverQuery}
            onChange={(e) => setServerQuery(e.target.value)}
            placeholder="搜索服务器名称、地址、用户名、备注或关联智能体"
            aria-label="搜索服务器"
          />
          {serverKeyword && (
            <Typography.Text type="secondary" className="servers-search-result">
              找到 {shownServers.length} 台
            </Typography.Text>
          )}
        </Flex>
      )}

      {servers.length === 0 ? (
        <div className="servers-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="还没有服务器，点击下方按钮新增"
          >
            <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
              新增服务器
            </Button>
          </Empty>
        </div>
      ) : shownServers.length === 0 ? (
        <div className="servers-empty">
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={`没有找到匹配「${serverQuery.trim()}」的服务器`}
          >
            <Button onClick={() => setServerQuery('')}>清空搜索</Button>
          </Empty>
        </div>
      ) : (
        <div className="servers-grid">
          {shownServers.map((s) => {
            const agentReady = !!s.keyPath;
            const serverTabs = terminalTabs.filter((t) => t.serverId === s.id);
            const terminalOpen = serverTabs.length > 0;
            const terminalActive = serverTabs.some((t) => t.key === activeTerminalKey);
            const cardBusy = !!deletingId;
            return (
              <Card
                key={s.id}
                className={`server-card clickable${terminalActive ? ' active' : ''}`}
                styles={{ body: { padding: 14 } }}
                role="button"
                tabIndex={0}
                onClick={() => openDetail(s)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openDetail(s);
                  }
                }}
              >
                <Flex className="server-card-top" justify="space-between" align="flex-start" gap={10}>
                  <Flex className="server-card-identity" align="center" gap={10}>
                    <span className={`server-card-icon${agentReady ? ' ready' : ''}`}>
                      <CloudServerOutlined />
                    </span>
                    <div className="server-card-title-wrap">
                      <Typography.Text
                        strong
                        ellipsis={{ tooltip: s.name || s.host }}
                        className="server-card-name"
                      >
                        {s.name || s.host}
                      </Typography.Text>
                      <Typography.Text className="server-card-addr">
                        {s.username ? `${s.username}@` : ''}{s.host}:{s.port}
                      </Typography.Text>
                    </div>
                  </Flex>
                  <Tag color={agentReady ? 'success' : 'warning'} className="server-card-status">
                    {agentReady ? '智能体可连接' : '智能体不可用'}
                  </Tag>
                </Flex>

                <div className="server-card-note">
                  {s.note ? (
                    <Typography.Paragraph
                      type="secondary"
                      className="server-card-note-text"
                      ellipsis={{ rows: 2, tooltip: s.note }}
                    >
                      {s.note}
                    </Typography.Paragraph>
                  ) : (
                    <Typography.Text type="secondary" className="server-card-note-empty">
                      暂无备注
                    </Typography.Text>
                  )}
                </div>

                <Flex className="server-card-tags" gap={6} wrap align="center">
                  <Tooltip title={s.hasPassword ? '已在本机加密保存服务器登录密码' : '尚未保存登录密码'}>
                    <Tag color={s.hasPassword ? 'success' : 'default'} icon={<LockOutlined />} className="servers-mini-tag">
                      {s.hasPassword ? '已保存密码' : '未保存密码'}
                    </Tag>
                  </Tooltip>
                  <Tooltip
                    title={s.keyGenerated
                      ? '已自动生成智能体免密密钥并写入服务器 authorized_keys'
                      : s.keyPath
                        ? `已上传本地私钥${s.keyName ? `：${s.keyName}` : ''}（未生成智能体密钥）`
                        : '尚未生成智能体免密密钥'}
                  >
                    <Tag
                      color={s.keyGenerated ? 'success' : s.keyPath ? 'processing' : 'default'}
                      icon={<KeyOutlined />}
                      className="servers-mini-tag"
                    >
                      {s.keyGenerated ? '已生成密钥' : s.keyPath ? '已上传私钥' : '未生成密钥'}
                    </Tag>
                  </Tooltip>
                  {s.hasPassphrase && <Tag className="servers-mini-tag">私钥口令</Tag>}
                  {s.agentName && (
                    <Tooltip title={`关联智能体：${s.agentName}，该服务器产生的任务归它负责`}>
                      <Tag color="blue" icon={<RobotOutlined />} className="servers-mini-tag">
                        {s.agentName}
                      </Tag>
                    </Tooltip>
                  )}
                  {terminalOpen && (
                    <Tag color={terminalActive ? 'processing' : 'default'} className="servers-mini-tag">
                      终端已打开{serverTabs.length > 1 ? ` · ${serverTabs.length}` : ''}
                    </Tag>
                  )}
                </Flex>

                <Divider className="server-card-divider" />

                <Flex className="server-card-actions" gap={6} wrap={false} align="center" onClick={(e) => e.stopPropagation()}>
                  <Button
                    type={terminalActive ? 'default' : 'primary'}
                    icon={<CodeOutlined />}
                    onClick={() => openTerminalForServer(s)}
                  >
                    {terminalOpen ? '查看终端' : '打开终端'}
                  </Button>
                  <Button icon={<EditOutlined />} onClick={() => openEdit(s)}>
                    编辑
                  </Button>
                  <Popconfirm
                    title="删除服务器"
                    description={`删除「${s.name || s.host}」？私钥文件也会一并删除。`}
                    okText="删除"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    disabled={cardBusy}
                    onConfirm={() => removeServer(s)}
                  >
                    <Button
                      danger
                      icon={<DeleteOutlined />}
                      loading={deletingId === s.id}
                      disabled={cardBusy}
                    >
                      删除
                    </Button>
                  </Popconfirm>
                </Flex>
              </Card>
            );
          })}
        </div>
      )}

      {terminalTabs.length > 0 && (
        <div className="server-terminal-dock" ref={dockRef}>
          <Tabs
            className="server-terminal-tabs"
            type="editable-card"
            size="small"
            hideAdd
            activeKey={activeTerminalKey}
            onChange={setActiveTerminalKey}
            onEdit={(targetKey, action) => {
              if (action === 'remove' && typeof targetKey === 'string') closeTerminalTab(targetKey);
            }}
            tabBarExtraContent={{
              right: (
                <Dropdown
                  trigger={['click']}
                  disabled={servers.length === 0}
                  menu={{
                    items: terminalMenuItems,
                    onClick: ({ key }) => {
                      const s = servers.find((x) => x.id === key);
                      if (s) createTerminalTab(s);
                    },
                  }}
                >
                  <Tooltip title={terminalTabs.length >= MAX_TERMINAL_TABS ? `最多同时打开 ${MAX_TERMINAL_TABS} 个终端会话` : '新建终端会话'}>
                    <Button
                      size="small"
                      type="text"
                      icon={<PlusOutlined />}
                      className="server-terminal-add-btn"
                      aria-label="新建终端会话"
                    />
                  </Tooltip>
                </Dropdown>
              ),
            }}
            items={terminalTabs.map((tab) => ({
              key: tab.key,
              closable: true,
              label: (
                <Flex className="server-terminal-tab-label" align="center" gap={6} title={tab.serverLabel}>
                  <span className={`server-terminal-tab-dot${tab.status ? ` ${tab.status}` : ''}`} />
                  <span className="server-terminal-tab-name">{tab.name}</span>
                </Flex>
              ),
              children: (
                <ServerTerminal
                  key={tab.key}
                  serverId={tab.serverId}
                  serverLabel={tab.serverLabel}
                  active={tab.key === activeTerminalKey}
                  onToast={onToast}
                  onStatusChange={(status) => updateTerminalTabStatus(tab.key, status)}
                />
              ),
            }))}
          />
        </div>
      )}

      <Drawer
        open={!!detailServer}
        classNames={{ root: 'servers-detail-drawer' }}
        width={580}
        title={detailServer ? (
          <Flex className="servers-detail-title" align="center" gap={10}>
            <span className={`server-card-icon${detailServer.keyPath ? ' ready' : ''}`}>
              <CloudServerOutlined />
            </span>
            <div className="servers-detail-title-main">
              <Typography.Text strong ellipsis={{ tooltip: serverName(detailServer) }} className="servers-detail-name">
                {serverName(detailServer)}
              </Typography.Text>
              <Typography.Text type="secondary" className="servers-detail-sub">
                {detailServer.username ? `${detailServer.username}@` : ''}{detailServer.host}:{detailServer.port}
              </Typography.Text>
            </div>
          </Flex>
        ) : null}
        onClose={closeDetail}
      >
        {detailServer && (
          <div className="servers-detail-body">
            <Flex className="servers-detail-tags" gap={6} wrap align="center">
              <Tag color={detailServer.keyPath ? 'success' : 'warning'}>
                {detailServer.keyPath ? '智能体可连接' : '智能体不可用'}
              </Tag>
              <Tag color={detailServer.hasPassword ? 'success' : 'default'} icon={<LockOutlined />}>
                {detailServer.hasPassword ? '已保存密码' : '未保存密码'}
              </Tag>
              <Tag
                color={detailServer.keyGenerated ? 'success' : detailServer.keyPath ? 'processing' : 'default'}
                icon={<KeyOutlined />}
              >
                {detailServer.keyGenerated ? '已生成密钥' : detailServer.keyPath ? '已上传私钥' : '未生成密钥'}
              </Tag>
              <Tag color={detailServer.agentName ? 'blue' : 'default'} icon={<RobotOutlined />}>
                {detailServer.agentName ? `关联：${detailServer.agentName}` : '未关联智能体'}
              </Tag>
            </Flex>

            <Flex className="servers-detail-actions" gap={8} wrap align="center">
              <Button
                type="primary"
                icon={<ApiOutlined />}
                loading={detailTestingId === detailServer.id}
                disabled={!!detailTestingId}
                onClick={() => void testSavedServer(detailServer)}
              >
                {detailTestingId === detailServer.id ? '测试中…' : '测试连接'}
              </Button>
              <Button
                icon={<CodeOutlined />}
                onClick={() => {
                  closeDetail();
                  openTerminalForServer(detailServer);
                }}
              >
                {terminalTabs.some((t) => t.serverId === detailServer.id) ? '查看终端' : '打开终端'}
              </Button>
              <Button icon={<EditOutlined />} onClick={() => { closeDetail(); openEdit(detailServer); }}>
                编辑
              </Button>
              <Button icon={<FileTextOutlined />} onClick={() => openTaskModal(detailServer)}>
                新建任务
              </Button>
              <Popconfirm
                title="删除服务器"
                description={`删除「${serverName(detailServer)}」？私钥文件也会一并删除。`}
                okText="删除"
                cancelText="取消"
                okButtonProps={{ danger: true }}
                disabled={!!deletingId}
                onConfirm={() => removeServer(detailServer)}
              >
                <Button danger icon={<DeleteOutlined />} loading={deletingId === detailServer.id} disabled={!!deletingId}>
                  删除
                </Button>
              </Popconfirm>
            </Flex>

            {detailTestResult?.serverId === detailServer.id && (
              <Alert
                className="servers-detail-test-alert"
                type={detailTestResult.ok ? 'success' : 'error'}
                showIcon
                message={detailTestResult.message}
              />
            )}

            <section className="servers-detail-section">
              <Typography.Title level={5}>基本信息</Typography.Title>
              <Descriptions
                bordered
                size="small"
                column={1}
                items={[
                  { key: 'name', label: '名称', children: serverName(detailServer) },
                  { key: 'addr', label: '服务器地址', children: `${detailServer.host}:${detailServer.port}` },
                  { key: 'username', label: '用户名', children: detailServer.username || '—' },
                  {
                    key: 'agent',
                    label: '关联智能体',
                    children: detailServer.agentName
                      ? <Tag color="blue" icon={<RobotOutlined />}>{detailServer.agentName}</Tag>
                      : <Typography.Text type="secondary">未指定</Typography.Text>,
                  },
                  { key: 'note', label: '备注', children: detailServer.note || '—' },
                  { key: 'updated', label: '更新时间', children: formatTime(detailServer.updatedAt) },
                ]}
              />
            </section>

            <section className="servers-detail-section">
              <Typography.Title level={5}>凭据与连接</Typography.Title>
              <Descriptions
                bordered
                size="small"
                column={1}
                items={[
                  {
                    key: 'password',
                    label: '已保存密码',
                    children: detailServer.hasPassword
                      ? <Tag color="success">已保存</Tag>
                      : <Tag>未保存</Tag>,
                  },
                  {
                    key: 'passphrase',
                    label: '私钥口令',
                    children: detailServer.hasPassphrase
                      ? <Tag color="success">已保存</Tag>
                      : <Tag>未保存</Tag>,
                  },
                  {
                    key: 'keyGenerated',
                    label: '是否生成密钥',
                    children: detailServer.keyGenerated
                      ? <Tag color="success" icon={<KeyOutlined />}>已生成智能体密钥</Tag>
                      : <Tag icon={<KeyOutlined />}>未生成</Tag>,
                  },
                  {
                    key: 'keyFile',
                    label: '私钥文件',
                    children: detailServer.keyName
                      ? `${detailServer.keyName}（${detailServer.keyGenerated ? '智能体生成' : '本地上传'}）`
                      : '未配置私钥',
                  },
                  {
                    key: 'agentReady',
                    label: '智能体连接',
                    children: detailServer.keyPath
                      ? <Tag color="success">可非交互连接</Tag>
                      : <Tag color="warning">不可连接（缺少私钥）</Tag>,
                  },
                ]}
              />
            </section>

            <section className="servers-detail-section servers-connection-section">
              {selectedConnectionId ? (
                <>
                  <Flex className="servers-connection-head" justify="space-between" align="center" gap={8} wrap>
                    <Flex align="center" gap={8} wrap>
                      <Button
                        size="small"
                        icon={<ArrowLeftOutlined />}
                        onClick={() => backToConnections(detailServer.id)}
                      >
                        返回连接列表
                      </Button>
                      <Typography.Title level={5} className="servers-connection-heading">
                        本次连接执行的命令
                      </Typography.Title>
                    </Flex>
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      loading={connectionDetailLoading}
                      onClick={() => void loadConnectionDetail(detailServer.id, selectedConnectionId)}
                    >
                      刷新
                    </Button>
                  </Flex>

                  {connectionDetailError && (
                    <Alert
                      className="servers-detail-test-alert"
                      type="error"
                      showIcon
                      message={`读取连接详情失败：${connectionDetailError}`}
                    />
                  )}
                  {connectionDetailLoading && !connectionDetail && (
                    <div className="servers-connection-loading">
                      <Spin size="small" />
                      <span>正在读取连接详情…</span>
                    </div>
                  )}
                  {connectionDetail && (() => {
                    const conn = connectionDetail.connection;
                    const statusMeta = CONNECTION_STATUS_META[conn.status];
                    const endAt = conn.endedAt ?? (conn.status === 'connected' || conn.status === 'connecting' ? Date.now() : conn.startedAt);
                    return (
                      <>
                        <div className="servers-connection-summary">
                          <Flex align="center" gap={8} wrap>
                            <Tag color={statusMeta.color} className="servers-mini-tag">{statusMeta.text}</Tag>
                            <Typography.Text strong>{conn.operator || '本机用户'}</Typography.Text>
                            <Typography.Text type="secondary" className="servers-connection-time">
                              {formatTime(conn.startedAt)}
                            </Typography.Text>
                          </Flex>
                          <div className="servers-connection-summary-meta">
                            <span>连接账号：{conn.username ? `${conn.username}@` : ''}{conn.host}:{conn.port}</span>
                            <span>开始时间：{formatTime(conn.startedAt)}</span>
                            <span>结束时间：{conn.endedAt ? formatTime(conn.endedAt) : '进行中'}</span>
                            <span>持续时长：{formatDuration(Math.max(0, endAt - conn.startedAt))}</span>
                            <span>执行命令：{conn.commandCount} 条</span>
                            {conn.closeReason && <span>结束原因：{conn.closeReason}</span>}
                          </div>
                        </div>
                        <Divider className="server-card-divider" />
                        <Spin spinning={connectionDetailLoading} size="small">
                          {connectionDetail.commands.length === 0 ? (
                            <Empty
                              image={Empty.PRESENTED_IMAGE_SIMPLE}
                              description="本次连接还没有执行命令"
                            />
                          ) : (
                            <List
                              className="servers-command-list"
                              dataSource={connectionDetail.commands}
                              split={false}
                              renderItem={(cmd, index) => (
                                <List.Item key={cmd.id} className="servers-command-item">
                                  <Flex vertical gap={4} className="servers-command-main">
                                    <Flex className="servers-command-meta" align="center" gap={8} wrap>
                                      <span className="servers-command-index">#{index + 1}</span>
                                      <span className="servers-command-time">{formatTime(cmd.executedAt)}</span>
                                      <Tag color={cmd.source === 'ai' ? 'purple' : 'default'} className="servers-mini-tag">
                                        {cmd.source === 'ai' ? 'AI 指令' : '手动输入'}
                                      </Tag>
                                    </Flex>
                                    <pre className="servers-command-text">{cmd.command}</pre>
                                  </Flex>
                                </List.Item>
                              )}
                            />
                          )}
                        </Spin>
                      </>
                    );
                  })()}
                </>
              ) : (
                <>
                  <Flex className="servers-connection-head" justify="space-between" align="center" gap={8} wrap>
                    <Flex align="center" gap={8} wrap>
                      <HistoryOutlined className="servers-connection-head-icon" />
                      <Typography.Title level={5} className="servers-connection-heading">
                        连接记录
                      </Typography.Title>
                      <Tag className="servers-count-tag">{connections.length} 次</Tag>
                    </Flex>
                    <Button
                      size="small"
                      icon={<ReloadOutlined />}
                      loading={connectionsLoading}
                      onClick={() => void loadConnections(detailServer.id)}
                    >
                      刷新
                    </Button>
                  </Flex>

                  {connectionsError && (
                    <Alert
                      className="servers-detail-test-alert"
                      type="error"
                      showIcon
                      message={`读取连接记录失败：${connectionsError}`}
                    />
                  )}
                  {connectionsLoading && connections.length === 0 ? (
                    <div className="servers-connection-loading">
                      <Spin size="small" />
                      <span>正在读取连接记录…</span>
                    </div>
                  ) : connections.length === 0 ? (
                    <Empty
                      image={Empty.PRESENTED_IMAGE_SIMPLE}
                      description={connectionsError ? '读取连接记录失败' : '暂无连接记录，打开终端连接后会显示在这里'}
                    />
                  ) : (
                    <Spin spinning={connectionsLoading} size="small">
                      <List
                        className="servers-connection-list"
                        dataSource={connections}
                        split={false}
                        renderItem={(conn) => {
                          const statusMeta = CONNECTION_STATUS_META[conn.status];
                          const endAt = conn.endedAt ?? (conn.status === 'connected' || conn.status === 'connecting' ? Date.now() : conn.startedAt);
                          return (
                            <List.Item
                              key={conn.id}
                              className="servers-connection-item"
                              role="button"
                              tabIndex={0}
                              onClick={() => openConnection(detailServer.id, conn.id)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  openConnection(detailServer.id, conn.id);
                                }
                              }}
                            >
                              <Flex className="servers-connection-row" align="flex-start" justify="space-between" gap={10}>
                                <Flex vertical gap={4} className="servers-connection-main">
                                  <Flex align="center" gap={8} wrap>
                                    <Tag color={statusMeta.color} className="servers-mini-tag">{statusMeta.text}</Tag>
                                    <Typography.Text strong className="servers-connection-operator">
                                      {conn.operator || '本机用户'}
                                    </Typography.Text>
                                    <Typography.Text type="secondary" className="servers-connection-time">
                                      {formatTime(conn.startedAt)}
                                    </Typography.Text>
                                  </Flex>
                                  <Flex className="servers-connection-meta" align="center" gap={10} wrap>
                                    <span>账号 {conn.username ? `${conn.username}@` : ''}{conn.host}:{conn.port}</span>
                                    <span>
                                      时长 {formatDuration(Math.max(0, endAt - conn.startedAt))}
                                      {!conn.endedAt && conn.status === 'connected' ? '（进行中）' : ''}
                                    </span>
                                    <span>命令 {conn.commandCount} 条</span>
                                  </Flex>
                                  {conn.closeReason && (
                                    <Typography.Text
                                      type="secondary"
                                      className="servers-connection-reason"
                                      ellipsis={{ tooltip: conn.closeReason }}
                                    >
                                      {conn.closeReason}
                                    </Typography.Text>
                                  )}
                                </Flex>
                                <RightOutlined className="servers-connection-arrow" />
                              </Flex>
                            </List.Item>
                          );
                        }}
                      />
                    </Spin>
                  )}
                </>
              )}
            </section>

            <Alert
              className="servers-detail-agent-alert"
              type="info"
              showIcon
              message={detailServer.agentName
                ? `已关联智能体「${detailServer.agentName}」：从本页面新建的任务和点名该服务器的首页任务链都会自动指派给它。`
                : '尚未关联智能体：可点击「编辑」选择关联智能体，之后这台服务器产生的任务会自动指派给它。'}
            />
          </div>
        )}
      </Drawer>

      <Modal
        open={!!taskFor}
        classNames={{ root: 'servers-modal servers-task-modal' }}
        title={(
          <span className="servers-modal-title">
            <FileTextOutlined />
            <span>新建服务器任务</span>
          </span>
        )}
        width={600}
        centered
        destroyOnHidden
        maskClosable={!taskSaving}
        closable={!taskSaving}
        keyboard={!taskSaving}
        okText={taskSaving ? '创建中…' : '创建任务'}
        cancelText="取消"
        confirmLoading={taskSaving}
        okButtonProps={{ disabled: !taskTitle.trim() || taskSaving }}
        cancelButtonProps={{ disabled: taskSaving }}
        onOk={() => void submitServerTask()}
        onCancel={() => { if (!taskSaving) setTaskFor(null); }}
      >
        {taskFor && (
          <Form layout="vertical" className="servers-form servers-task-form" colon={false}>
            <Alert
              className="servers-task-agent-alert"
              type={taskFor.agentName ? 'info' : 'warning'}
              showIcon
              message={taskFor.agentName
                ? `任务会自动指派给关联智能体「${taskFor.agentName}」`
                : '该服务器尚未关联智能体，任务创建后不会自动指派；可先编辑服务器指定关联智能体。'}
            />
            <Form.Item label="关联服务器">
              <Input value={serverLabel(taskFor)} disabled />
            </Form.Item>
            <Form.Item label="任务标题" required>
              <Input
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="例如：检查磁盘占用并清理临时文件"
                maxLength={80}
              />
            </Form.Item>
            <Form.Item label="任务描述">
              <Input.TextArea
                value={taskDescription}
                onChange={(e) => setTaskDescription(e.target.value)}
                placeholder="补充要执行的命令、目标或验收标准（会自动附带关联服务器信息）"
                rows={4}
                maxLength={2000}
              />
            </Form.Item>
            <Form.Item label="优先级">
              <Select
                value={taskPriority}
                onChange={setTaskPriority}
                options={[
                  { value: 'high', label: '高' },
                  { value: 'mid', label: '中' },
                  { value: 'low', label: '低' },
                ]}
              />
            </Form.Item>
          </Form>
        )}
      </Modal>

      <Modal
        open={modalOpen}
        classNames={{ root: 'servers-modal' }}
        title={(
          <span className="servers-modal-title">
            <CloudServerOutlined />
            <span>{form.id ? '编辑服务器' : '新增服务器'}</span>
          </span>
        )}
        width={720}
        centered
        destroyOnHidden
        maskClosable={!busy && !testing}
        closable={!busy && !testing}
        keyboard={!busy && !testing}
        onCancel={closeModal}
        footer={(
          <Flex className="servers-modal-footer" justify="space-between" align="center" gap={10} wrap>
            <Button
              icon={<ApiOutlined />}
              loading={testing}
              disabled={busy || testing}
              onClick={() => void testConnection()}
            >
              {testing ? '测试中…' : '测试连接'}
            </Button>
            <Flex gap={8} align="center">
              <Button disabled={busy || testing} onClick={closeModal}>取消</Button>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={busyAction === 'save'}
                disabled={busy || testing}
                onClick={() => void save()}
              >
                {busyAction === 'save' ? '保存中…' : form.id ? '保存修改' : '保存'}
              </Button>
            </Flex>
          </Flex>
        )}
      >
        <Form layout="vertical" className="servers-form" colon={false}>
          <Row gutter={12}>
            <Col xs={24} md={12}>
              <Form.Item label="名称">
                <Input
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="堡垒机 / 测试服"
                  maxLength={80}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item label="服务器地址" required>
                <Input
                  value={form.host}
                  onChange={(e) => setForm({ ...form, host: e.target.value })}
                  placeholder="10.201.2.38 或 example.com"
                  maxLength={255}
                />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={12}>
            <Col xs={24} md={12}>
              <Form.Item label="端口">
                <Input
                  value={form.port}
                  onChange={(e) => setForm({ ...form, port: e.target.value.replace(/[^\d]/g, '') })}
                  placeholder="22"
                  inputMode="numeric"
                  maxLength={5}
                />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item label="用户名">
                <Input
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  placeholder="root"
                  maxLength={80}
                />
              </Form.Item>
            </Col>
          </Row>
          <Form.Item label="备注">
            <Input
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
              placeholder="用途 / 负责人"
              maxLength={200}
            />
          </Form.Item>
          <Form.Item
            label="关联智能体"
            extra="关联后，这台服务器产生的任务（包括本页面新建的任务和点名该服务器的首页任务链）都会自动指派给这个智能体；不选则保持未指派。"
          >
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="不关联智能体"
              value={form.agentId || undefined}
              onChange={(value) => setForm({ ...form, agentId: value ?? '' })}
              options={agentOptions}
            />
          </Form.Item>

          <Form.Item label="私钥文件（上传后保存在本机，供智能体非交互连接）" className="servers-key-item">
            <Flex gap={8} align="center" wrap>
              <Upload
                showUploadList={false}
                multiple={false}
                beforeUpload={(file) => {
                  void uploadKey(file);
                  return false;
                }}
              >
                <Button icon={<UploadOutlined />}>上传私钥</Button>
              </Upload>
              <Typography.Text
                type={form.keyContent ? 'warning' : form.keyPath ? undefined : 'secondary'}
                className="servers-key-status"
              >
                {form.keyContent
                  ? `待保存：${form.keyName}`
                  : form.keyPath
                    ? `已有：${form.keyName || '私钥'}`
                    : '未上传（用密码连接）'}
              </Typography.Text>
              {hasKey && (
                <Button
                  icon={<DeleteOutlined />}
                  onClick={() => setForm({ ...form, keyContent: undefined, keyName: '', keyPath: '', clearKey: true })}
                >
                  移除
                </Button>
              )}
              <Tooltip title="用保存的密码登录一次，把公钥写到服务器，之后智能体可非交互连接">
                <span className="servers-key-install-wrap">
                  <Popconfirm
                    title="为智能体配置密钥"
                    description="会用保存的密码登录一次，把公钥写入服务器 ~/.ssh/authorized_keys，之后智能体就能非交互连接。继续？"
                    okText="继续"
                    cancelText="取消"
                    disabled={busy || !form.id}
                    onConfirm={() => installKey()}
                  >
                    <Button
                      icon={<KeyOutlined />}
                      disabled={busy || !form.id}
                      loading={busyAction === 'install'}
                    >
                      为智能体配置密钥
                    </Button>
                  </Popconfirm>
                </span>
              </Tooltip>
            </Flex>
          </Form.Item>

          <Row gutter={12}>
            <Col xs={24} md={12}>
              <Form.Item label="密码（保存后可直接连接）">
                <Flex className="servers-password-row" gap={8} align="center">
                  <Input.Password
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value, clearPassword: false })}
                    placeholder={form.hasPassword && !form.clearPassword ? '已保存密码，留空不修改' : '服务器登录密码'}
                    autoComplete="new-password"
                  />
                  {form.hasPassword && !form.clearPassword && (
                    <Tooltip title="清除已保存的密码，保存后生效">
                      <Button
                        onClick={() => setForm({ ...form, clearPassword: true, password: '' })}
                      >
                        清除
                      </Button>
                    </Tooltip>
                  )}
                </Flex>
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item label="私钥口令（可选）">
                <Input.Password
                  value={form.passphrase}
                  onChange={(e) => setForm({ ...form, passphrase: e.target.value, clearPassphrase: false })}
                  placeholder={form.hasPassphrase && !form.clearPassphrase ? '已保存口令，留空不修改' : '私钥有口令时填写'}
                  autoComplete="new-password"
                />
              </Form.Item>
            </Col>
          </Row>

          {!hasKey && (
            <Alert
              className="servers-key-alert"
              type="warning"
              showIcon
              message="智能体还连不了这台服务器：上传私钥，或保存密码后点「为智能体配置密钥」。"
            />
          )}
          <Alert
            className="servers-info-alert"
            type="info"
            showIcon
            message="私钥只保存在本机数据目录，不会上传到服务端。只有密码的服务器：保存密码后点「为智能体配置密钥」，会用密码登录一次、自动把公钥写进服务器的 ~/.ssh/authorized_keys，之后智能体就能非交互连接（密码不会给模型）。"
          />
        </Form>
      </Modal>

      <Modal
        open={!!postCreateServer}
        classNames={{ root: 'servers-modal servers-key-prompt-modal' }}
        title={(<span className="servers-modal-title"><KeyOutlined /><span>是否配置密钥</span></span>)}
        width={480}
        centered
        maskClosable={!postKeyBusy}
        closable={!postKeyBusy}
        keyboard={!postKeyBusy}
        onCancel={() => { if (!postKeyBusy) setPostCreateServer(null); }}
        footer={postCreateServer && !(postCreateServer.hasPassword || postCreateServer.keyPath) ? (
          <Flex justify="flex-end" gap={8}>
            <Button disabled={postKeyBusy} onClick={() => setPostCreateServer(null)}>暂不配置</Button>
            <Button type="primary" onClick={() => { const s = postCreateServer; setPostCreateServer(null); if (s) openEdit(s); }}>去补充凭据</Button>
          </Flex>
        ) : (
          <Flex justify="flex-end" gap={8}>
            <Button disabled={postKeyBusy} onClick={() => setPostCreateServer(null)}>暂不配置</Button>
            <Button
              type="primary"
              icon={<KeyOutlined />}
              loading={postKeyBusy}
              onClick={() => void configureKeyForCreated()}
            >
              {postKeyBusy ? '配置中…' : '配置密钥'}
            </Button>
          </Flex>
        )}
      >
        {postCreateServer && (
          <Flex vertical gap={10}>
            <Typography.Text>
              已添加服务器「{serverName(postCreateServer)}」。是否为智能体配置免密密钥？
            </Typography.Text>
            {(postCreateServer.hasPassword || postCreateServer.keyPath) ? (
              <Alert
                type="info"
                showIcon
                className="servers-info-alert"
                message="会用刚保存的密码或私钥登录一次，把公钥写入服务器 ~/.ssh/authorized_keys，之后智能体就能非交互连接；密码不会交给模型。"
              />
            ) : (
              <Alert
                type="warning"
                showIcon
                className="servers-key-alert"
                message="当前没有保存登录密码或私钥，无法自动配置密钥。请先到编辑服务器里补充凭据，再为智能体配置密钥。"
              />
            )}
          </Flex>
        )}
      </Modal>
    </div>
  );
}

export default function ServersPage(props: Props) {
  return (
    <AntdThemeProvider>
      <ServersPageContent {...props} />
    </AntdThemeProvider>
  );
}
