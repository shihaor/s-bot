import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Empty, Input, List, Modal, Spin, Tag, Typography, type InputRef } from 'antd';
import { SearchOutlined } from '@ant-design/icons';
import {
  addLanPeer,
  fetchColleagues,
  fetchLanPeers,
  fetchLanSelf,
  fetchMattermostStatus,
  inviteMattermostUser,
  type Colleague,
  type LanPeer,
  type LanSelf,
  type MattermostMeta,
} from './api';
import AntdThemeProvider from './AntdThemeProvider';
import './dialog-antd.css';

const STATUS_LABEL: Record<string, string> = {
  online: '在线',
  away: '离开',
  dnd: '勿扰',
  offline: '离线',
};

export function ColleagueSearchDialog({
  onClose,
  onOpenLocal,
  onInviteMattermost,
  inviteConversationId,
  onInviteLan,
  onToast,
}: {
  onClose: () => void;
  onOpenLocal: (id: string) => void;
  onInviteMattermost: (username: string) => void;
  inviteConversationId?: string;
  onInviteLan?: (peer: LanPeer) => void;
  onToast: (msg: string) => void;
}) {
  return (
    <AntdThemeProvider>
      <ColleagueSearchDialogContent
        onClose={onClose}
        onOpenLocal={onOpenLocal}
        onInviteMattermost={onInviteMattermost}
        inviteConversationId={inviteConversationId}
        onInviteLan={onInviteLan}
        onToast={onToast}
      />
    </AntdThemeProvider>
  );
}

function ColleagueSearchDialogContent({
  onClose,
  onOpenLocal,
  onInviteMattermost,
  inviteConversationId,
  onInviteLan,
  onToast,
}: {
  onClose: () => void;
  onOpenLocal: (id: string) => void;
  onInviteMattermost: (username: string) => void;
  inviteConversationId?: string;
  onInviteLan?: (peer: LanPeer) => void;
  onToast: (msg: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<Colleague[]>([]);
  const [mm, setMm] = useState<MattermostMeta | null>(null);
  const [lanPeers, setLanPeers] = useState<LanPeer[]>([]);
  const [lanSelf, setLanSelf] = useState<LanSelf | null>(null);
  const [manualAddr, setManualAddr] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<InputRef | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 飞秋式内网发现：每 4 秒刷新一次在线客户端
  useEffect(() => {
    let alive = true;
    const load = () => {
      void fetchLanPeers()
        .then((list) => { if (alive) setLanPeers(list); })
        .catch(() => { /* 本地服务不支持时忽略 */ });
      void fetchLanSelf()
        .then((self) => { if (alive) setLanSelf(self); })
        .catch(() => { /* ignore */ });
    };
    load();
    const timer = window.setInterval(load, 4000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  async function addManualPeer() {
    const host = manualAddr.trim();
    if (!host || manualBusy) return;
    // 只填 IP：桌面端内置服务固定监听 17070 端口
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
      setManualError('请填写正确的 IP，例如 10.201.2.5');
      return;
    }
    setManualBusy(true);
    setManualError('');
    try {
      const peer = await addLanPeer(host);
      onToast(`已添加 ${peer.name}（${host}）`);
      setManualAddr('');
      setLanPeers((prev) => {
        const next = prev.filter((p) => p.id !== peer.id);
        return [...next, peer];
      });
    } catch (e) {
      setManualError(String((e as Error).message ?? e));
    } finally {
      setManualBusy(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError('');
      try {
        const r = await fetchColleagues(query.trim());
        if (cancelled) return;
        setRows(r.data);
        setMm(r.mattermost);
      } catch (e) {
        if (!cancelled) {
          setError(String(e));
          onToast('搜索同事失败');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, query ? 260 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const onlineCount = rows.filter((r) => r.online).length;

  return (
    <Modal
      open
      centered
      width={720}
      onCancel={onClose}
      title={(
        <div>
          <Typography.Title level={5} className="sbot-dialog-title">找同事</Typography.Title>
          <Typography.Text type="secondary" className="sbot-dialog-desc">
            服务端搜索 S-BOT 同事和 Mattermost 账号，在线 / 离线都会列出来。
            {mm?.mock ? ' 当前使用服务端模拟 Mattermost。' : mm?.configured ? ` Mattermost 已连接${mm.bot ? ` · ${mm.bot.name}` : ''}。` : ''}
          </Typography.Text>
        </div>
      )}
      footer={(
        <div className="sbot-dialog-foot">
          <Typography.Text type="secondary" className="sbot-dialog-foot-note">
            点击本地同事直接单聊；Mattermost 账号走私信邀请。
          </Typography.Text>
          <Button onClick={onClose}>关闭</Button>
        </div>
      )}
    >
      <div className="colleague-body" style={{ padding: 0, maxHeight: 'none', overflow: 'visible' }}>
        <Input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="输入姓名、角色或 Mattermost 账号"
          prefix={<SearchOutlined style={{ color: 'var(--text-faint)' }} />}
          suffix={loading ? (
            <span className="sbot-dialog-search-suffix">
              <Spin size="small" />
              <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>搜索中…</Typography.Text>
            </span>
          ) : undefined}
        />

        {mm?.mock && (
          <Alert
            style={{ marginTop: 10 }}
            type="info"
            showIcon
            title="Mattermost 还没接真实服务，当前用服务端模拟数据（周敏/李强/王璐）。填了地址和 Token 后自动切换。"
          />
        )}
        {mm && !mm.mock && !mm.configured && (
          <Alert
            style={{ marginTop: 10 }}
            type="info"
            showIcon
            title="还没配置 Mattermost，现在只能搜到 S-BOT 里的同事。配置地址和 Token 后，这里会同时搜索公司通讯录。"
          />
        )}
        {mm?.configured && !mm.ok && (
          <Alert
            style={{ marginTop: 10 }}
            type="warning"
            showIcon
            title={`Mattermost 连接失败：${mm.error ?? '请检查地址和 Token'}`}
          />
        )}
        {error && <Alert style={{ marginTop: 10 }} type="error" showIcon title={error} />}

        <div className="lan-manual">
          <div className="colleague-count" style={{ margin: 0 }}>
            <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>手动添加同事</Typography.Text>
            <Tag color="blue" style={{ marginInlineStart: 6, fontSize: 9.5, lineHeight: '16px', padding: '0 4px' }}>内网互通</Tag>
          </div>
          {lanSelf && lanSelf.addrs.length > 0 && (
            <div className="lan-self">
              本机地址：<b>{lanSelf.addrs.join('　')}</b>
              <span className="lan-self-port">端口 17070</span>
            </div>
          )}
          <div className="lan-manual-row">
            <Input
              value={manualAddr}
              onChange={(e) => setManualAddr(e.target.value)}
              placeholder="对方 IP，如 10.201.2.5"
              onPressEnter={() => void addManualPeer()}
            />
            <Button disabled={manualBusy || !manualAddr.trim()} loading={manualBusy} onClick={() => void addManualPeer()}>
              {manualBusy ? '添加中…' : '添加'}
            </Button>
          </div>
          {manualError && <Alert style={{ margin: 0 }} type="error" showIcon title={manualError} />}
          {lanPeers.length === 0 && (
            <Alert
              style={{ margin: 0 }}
              type="info"
              showIcon
              title="没自动发现到同事？如果公司网络屏蔽了广播/组播，把上面的「本机地址」告诉对方，让对方在这里输入你的 IP 即可。"
            />
          )}
        </div>

        {lanPeers.length > 0 && (
          <div className="lan-peers">
            <div className="colleague-count">
              <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>内网发现 {lanPeers.length} 位同事</Typography.Text>
              <Tag color="blue" style={{ marginInlineStart: 6, fontSize: 9.5, lineHeight: '16px', padding: '0 4px' }}>自动发现</Tag>
            </div>
            <List
              className="sbot-dialog-list"
              split={false}
              dataSource={lanPeers}
              renderItem={(p) => (
                <List.Item key={p.id}>
                  <div
                    className="colleague-row"
                    title={`${p.host} · ${p.role || '同事'}`}
                    onClick={() => {
                      if (inviteConversationId && onInviteLan) onInviteLan(p);
                      else onToast('打开一个群聊后，可以把内网同事邀请进来');
                    }}
                  >
                    <span
                      className="colleague-av"
                      style={{ background: `${p.color}22`, borderColor: p.color, color: p.color }}
                    >
                      {p.initial || p.name.slice(0, 1)}
                      <i className="human-online" />
                    </span>
                    <span className="colleague-main">
                      <span className="colleague-name">{p.name}</span>
                      <span className="colleague-role">{p.role || '同事'} · {p.host}</span>
                    </span>
                    <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 10.5 }}>在线</Tag>
                    <span className="colleague-action">{inviteConversationId ? '邀请入群' : '已发现'}</span>
                  </div>
                </List.Item>
              )}
            />
          </div>
        )}

        <div className="colleague-count">
          <Typography.Text type="secondary" style={{ fontSize: 10.5 }}>
            {rows.length ? `${rows.length} 个结果 · ${onlineCount} 个在线` : query ? '没有匹配的同事' : 'S-BOT 里的同事'}
          </Typography.Text>
        </div>

        <div className="colleague-list">
          {rows.length > 0 ? (
            <List
              className="sbot-dialog-list"
              split={false}
              dataSource={rows}
              renderItem={(r) => (
                <List.Item key={`${r.source}-${r.id}`}>
                  <div
                    className={`colleague-row ${r.online ? 'on' : 'off'}`}
                    onClick={() => {
                      if (r.source === 'local') onOpenLocal(r.id);
                      else onInviteMattermost(r.username ?? r.name);
                    }}
                    title={r.source === 'local' ? '打开单聊' : '用 Mattermost 给 TA 发消息'}
                  >
                    <span
                      className="colleague-av"
                      style={r.color ? { background: `${r.color}22`, borderColor: r.color, color: r.color } : undefined}
                    >
                      {r.initial || r.name.slice(0, 1)}
                      {r.online && <i className="human-online" />}
                    </span>
                    <span className="colleague-main">
                      <span className="colleague-name">
                        {r.name}
                        {r.source === 'mattermost' && <em>@{r.username}</em>}
                        {r.simulated && (
                          <Tag color="success" style={{ marginInlineEnd: 0, fontSize: 9.5, lineHeight: '16px', padding: '0 4px' }}>模拟</Tag>
                        )}
                      </span>
                      <span className="colleague-role">{r.role}</span>
                    </span>
                    <Tag color={r.online ? 'success' : 'default'} style={{ marginInlineEnd: 0, fontSize: 10.5 }}>
                      {STATUS_LABEL[r.status] ?? (r.online ? '在线' : '离线')}
                    </Tag>
                    <span className="colleague-action">
                      {r.source === 'local' ? '单聊' : '发消息'}
                    </span>
                  </div>
                </List.Item>
              )}
            />
          ) : !loading ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={(
                <Typography.Text type="secondary" style={{ fontSize: 11.5 }}>
                  {query ? '换个名字或账号再试试' : '还没有同事，去「邀请更多」发个 Mattermost 邀请。'}
                </Typography.Text>
              )}
            />
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

export function MattermostInviteDialog({
  username: initialUsername = '',
  message: initialMessage = '',
  onClose,
  onOpenSettings,
  onToast,
}: {
  username?: string;
  message?: string;
  onClose: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
}) {
  return (
    <AntdThemeProvider>
      <MattermostInviteDialogContent
        username={initialUsername}
        message={initialMessage}
        onClose={onClose}
        onOpenSettings={onOpenSettings}
        onToast={onToast}
      />
    </AntdThemeProvider>
  );
}

function MattermostInviteDialogContent({
  username: initialUsername = '',
  message: initialMessage = '',
  onClose,
  onOpenSettings,
  onToast,
}: {
  username?: string;
  message?: string;
  onClose: () => void;
  onOpenSettings: () => void;
  onToast: (msg: string) => void;
}) {
  const [username, setUsername] = useState(initialUsername);
  const [message, setMessage] = useState(initialMessage || '来 S-BOT 一起协作吧，打开就能看到我们的会话。');
  const [status, setStatus] = useState<MattermostMeta | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const inputRef = useRef<InputRef | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    void fetchMattermostStatus().then(setStatus).catch(() => setStatus({ configured: false, ok: false }));
  }, []);

  async function send() {
    const name = username.trim().replace(/^@/, '');
    if (!name) {
      setError('请填写 Mattermost 账号');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await inviteMattermostUser(name, message.trim());
      if (!r.ok) {
        setError(r.error ?? '发送失败');
        onToast(r.error ?? '发送失败');
        return;
      }
      onToast(r.mock
        ? `模拟发送成功：@${r.user?.username ?? name}（服务端已记录）`
        : `已通过 Mattermost 发给 @${r.user?.username ?? name}`);
      onClose();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      centered
      width={560}
      onCancel={onClose}
      title={(
        <div>
          <Typography.Title level={5} className="sbot-dialog-title">邀请更多同事</Typography.Title>
          <Typography.Text type="secondary" className="sbot-dialog-desc">
            服务端会通过 Mattermost 给指定账号发一条私信。
          </Typography.Text>
        </div>
      )}
      footer={(
        <div className="sbot-dialog-foot">
          <Button onClick={onOpenSettings}>打开设置</Button>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" disabled={busy} loading={busy} onClick={() => void send()}>
            {busy ? '发送中…' : '发送邀请'}
          </Button>
        </div>
      )}
    >
      {status?.mock && (
        <Alert
          style={{ marginBottom: 10 }}
          type="info"
          showIcon
          title="当前使用服务端模拟 Mattermost：邀请会记录在服务端，不会真的发到 Mattermost。填了地址和 Token 后自动切到真实发送。"
        />
      )}
      {status && !status.mock && !status.configured && (
        <Alert
          style={{ marginBottom: 10 }}
          type="warning"
          showIcon
          title="还没配置 Mattermost。先在设置里填地址和 Token，才能给账号发消息。"
        />
      )}
      {status?.configured && !status.ok && (
        <Alert
          style={{ marginBottom: 10 }}
          type="warning"
          showIcon
          title={`Mattermost 连接失败：${status.error ?? '请检查配置'}`}
        />
      )}
      {status?.ok && !status.mock && status.bot && (
        <Alert
          style={{ marginBottom: 10 }}
          type="info"
          showIcon
          title={`Mattermost 已连接 · 发送身份 ${status.bot.name}`}
        />
      )}

      <label className="field">
        <span>Mattermost 账号</span>
        <Input
          ref={inputRef}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="例如 zhangsan 或 @zhangsan"
          onPressEnter={() => void send()}
        />
      </label>

      <label className="field">
        <span>邀请消息</span>
        <Input.TextArea
          rows={4}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="告诉对方为什么邀请他，以及去哪里打开"
        />
      </label>

      {error && <Alert type="error" showIcon title={error} />}
    </Modal>
  );
}
