import { useEffect, useState } from 'react';
import { Alert, Button, Input, Modal, Select, Spin, Typography } from 'antd';
import type { Conversation } from '@sbot/shared';
import {
  createP2PInviteLink,
  fetchMattermostChannelsForInvite,
  fetchMattermostStatus,
  fetchSettings,
  sendMattermostGroupInvite,
  type MattermostChannel,
  type MattermostMeta,
} from './api';
import AntdThemeProvider from './AntdThemeProvider';
import './dialog-antd.css';

function fmtExpire(ts?: number | null): string {
  if (!ts) return '';
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function GroupInviteDialog({
  conversation,
  onClose,
  onToast,
}: {
  conversation: Conversation;
  onClose: () => void;
  onToast: (msg: string) => void;
}) {
  return (
    <AntdThemeProvider>
      <GroupInviteDialogContent conversation={conversation} onClose={onClose} onToast={onToast} />
    </AntdThemeProvider>
  );
}

function GroupInviteDialogContent({
  conversation,
  onClose,
  onToast,
}: {
  conversation: Conversation;
  onClose: () => void;
  onToast: (msg: string) => void;
}) {
  const [channels, setChannels] = useState<MattermostChannel[]>([]);
  const [channelId, setChannelId] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<MattermostMeta | null>(null);
  const [error, setError] = useState('');
  const [busySend, setBusySend] = useState(false);
  const [busyLink, setBusyLink] = useState(false);
  const [link, setLink] = useState<{ url: string; expiresAt?: number } | null>(null);
  const [sent, setSent] = useState<{ mock?: boolean; channel?: MattermostChannel } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [statusRes, channelRes, settings] = await Promise.allSettled([
        fetchMattermostStatus(),
        fetchMattermostChannelsForInvite(conversation.id),
        fetchSettings(),
      ]);
      if (cancelled) return;
      setStatus(statusRes.status === 'fulfilled' ? statusRes.value : null);
      if (channelRes.status === 'fulfilled') {
        const list = channelRes.value.channels;
        setChannels(list);
        const linked = channelRes.value.defaultChannelId;
        const preferred = linked
          || (settings.status === 'fulfilled' ? settings.value.mattermostChannelId : '')
          || '';
        setChannelId(list.some((c) => c.id === preferred) ? preferred : (list[0]?.id ?? ''));
      } else {
        setError(String((channelRes.reason as Error)?.message ?? channelRes.reason));
      }
      setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [conversation.id]);

  const channel = channels.find((c) => c.id === channelId) ?? null;
  const grouped = channels.reduce<Record<string, MattermostChannel[]>>((acc, c) => {
    (acc[c.teamName] ??= []).push(c);
    return acc;
  }, {});

  async function copyLink() {
    setBusyLink(true);
    setError('');
    try {
      let target = link;
      if (!target) {
        const r = await createP2PInviteLink(conversation.id);
        if (!r.ok || !r.url) {
          setError(r.error ?? '生成邀请链接失败');
          return;
        }
        target = { url: r.url, expiresAt: r.expiresAt };
        setLink(target);
      }
      try {
        await navigator.clipboard.writeText(target.url);
        onToast('已复制群邀请链接');
      } catch {
        window.prompt('复制群邀请链接', target.url);
      }
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusyLink(false);
    }
  }

  async function send() {
    if (!channelId) {
      setError('请选择要发送到的 Mattermost 频道');
      return;
    }
    setBusySend(true);
    setError('');
    try {
      const r = await sendMattermostGroupInvite({
        conversationId: conversation.id,
        channelId,
        message: message.trim() || undefined,
      });
      if (!r.ok) {
        setError(r.error ?? '发送邀请失败');
        return;
      }
      if (r.url) setLink({ url: r.url, expiresAt: r.expiresAt });
      setSent({ mock: r.mock, channel: r.channel ?? channel ?? undefined });
      onToast(r.mock
        ? `已把群邀请发送到模拟频道 #${r.channel?.name ?? channel?.name ?? ''}`
        : `已把群邀请发送到 #${r.channel?.displayName ?? r.channel?.name ?? channel?.displayName ?? channel?.name ?? ''}`);
    } catch (e) {
      setError(String((e as Error)?.message ?? e));
    } finally {
      setBusySend(false);
    }
  }

  const channelOptions = Object.entries(grouped).map(([team, list]) => ({
    label: team,
    options: list.map((c) => ({
      value: c.id,
      label: `#${c.displayName}${c.type === 'P' ? '（私有）' : ''}`,
    })),
  }));

  return (
    <Modal
      open
      centered
      width={600}
      onCancel={onClose}
      title={(
        <div>
          <Typography.Title level={5} className="sbot-dialog-title">邀请到 Mattermost</Typography.Title>
          <Typography.Text type="secondary" className="sbot-dialog-desc">
            把「{conversation.title}」的群邀请卡片发送到 Mattermost 频道；频道里的同事点击链接即可唤起 S-BOT，确认后加入这个群聊。
          </Typography.Text>
        </div>
      )}
      footer={(
        <div className="sbot-dialog-foot">
          <Button onClick={onClose}>{sent ? '关闭' : '取消'}</Button>
          <Button disabled={busyLink} loading={busyLink} onClick={() => void copyLink()}>
            {busyLink ? '生成中…' : '复制邀请链接'}
          </Button>
          <Button
            type="primary"
            disabled={busySend || loading || !channelId}
            loading={busySend}
            onClick={() => void send()}
          >
            {busySend ? '发送中…' : '发送到 Mattermost 频道'}
          </Button>
        </div>
      )}
    >
      <div className="sbot-dialog-stack">
        <Alert
          type="info"
          showIcon
          title="只有群主能发送邀请；链接 7 天内有效，频道内成员均可点击加入。接收方需要安装并启动新版 S-BOT，并与你网络互通。"
        />

        {status?.mock && (
          <Alert
            type="info"
            showIcon
            title="当前使用服务端模拟 Mattermost：邀请会记录在模拟频道里，不会真的发到 Mattermost。"
          />
        )}
        {status && !status.mock && !status.configured && (
          <Alert
            type="warning"
            showIcon
            title="还没配置 Mattermost。请先在设置里完成 Mattermost 单点登录或配置 Token，才能发送频道邀请。"
          />
        )}
        {status?.configured && !status.ok && (
          <Alert
            type="warning"
            showIcon
            title={`Mattermost 连接失败：${status.error ?? '请检查配置'}`}
          />
        )}

        {loading ? (
          <div className="sbot-dialog-loading">
            <Spin />
            <Typography.Text type="secondary">正在读取 Mattermost 频道…</Typography.Text>
          </div>
        ) : channels.length === 0 ? (
          <Alert
            type="warning"
            showIcon
            title="没有可用频道。请确认 Mattermost 已连接，并且当前账号已加入要发送邀请的频道，然后再打开此窗口。"
          />
        ) : (
          <label className="field sbot-dialog-field" style={{ marginBottom: 0 }}>
            <span>发送到频道</span>
            <Select
              value={channelId || undefined}
              options={channelOptions}
              placeholder="选择要发送到的频道"
              onChange={(value: string) => { setChannelId(value); setSent(null); setError(''); }}
            />
          </label>
        )}

        <label className="field sbot-dialog-field" style={{ marginBottom: 0 }}>
          <span>邀请附言（可选）</span>
          <Input.TextArea
            rows={3}
            value={message}
            onChange={(e) => { setMessage(e.target.value); setSent(null); }}
            placeholder={`例如：来 S-BOT 一起讨论「${conversation.title}」。不填会自动生成标准邀请卡片。`}
          />
        </label>

        {channel?.url && (
          <Typography.Text type="secondary" style={{ display: 'block', fontSize: 11.5 }}>
            将发送到 <b>{channel.teamName} / #{channel.name}</b>
          </Typography.Text>
        )}

        {link && (
          <div className="field sbot-dialog-field" style={{ marginBottom: 0 }}>
            <span>邀请链接{link.expiresAt ? `（有效期至 ${fmtExpire(link.expiresAt)}）` : ''}</span>
            <div className="sbot-dialog-link-row">
              <Input readOnly value={link.url} onFocus={(e) => e.currentTarget.select()} />
              <Button
                onClick={() => {
                  navigator.clipboard.writeText(link.url)
                    .then(() => onToast('已复制群邀请链接'))
                    .catch(() => window.prompt('复制群邀请链接', link.url));
                }}
              >
                复制
              </Button>
            </div>
          </div>
        )}

        {error && <Alert type="error" showIcon title={error} />}
        {sent && (
          <Alert
            type="success"
            showIcon
            title={(
              <>
                邀请已发送{sent.mock ? '（模拟模式，仅记录在服务端）' : ''}
                {sent.channel ? ` 到 #${sent.channel.displayName ?? sent.channel.name}` : ''}，可在频道里点击链接加入。
              </>
            )}
          />
        )}
      </div>
    </Modal>
  );
}
