import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Spin,
  Typography,
} from 'antd';
import { LinkOutlined, SendOutlined } from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';
import {
  fetchMattermostChannels, fetchSettings, forwardToMattermost,
  type MattermostChannel,
} from './api';

interface Props {
  text: string;
  source?: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}

function MattermostForwardContent({ text, source, onClose, onToast }: Props) {
  const [channels, setChannels] = useState<MattermostChannel[]>([]);
  const [channelId, setChannelId] = useState('');
  const [message, setMessage] = useState(text);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState<{ mock?: boolean; channel?: MattermostChannel; url?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [list, settings] = await Promise.all([
          fetchMattermostChannels(),
          fetchSettings().catch(() => null),
        ]);
        if (cancelled) return;
        setChannels(list);
        const preferred = settings?.mattermostChannelId ?? '';
        setChannelId(list.some((c) => c.id === preferred) ? preferred : (list[0]?.id ?? ''));
      } catch (e) {
        if (!cancelled) setError(String((e as Error).message ?? e));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // 切换到另一条要转发的消息时，同步刷新编辑内容
  useEffect(() => {
    setMessage(text);
    setDone(null);
  }, [text]);

  const channel = channels.find((c) => c.id === channelId) ?? null;

  const channelOptions = useMemo(() => {
    const grouped = channels.reduce<Record<string, MattermostChannel[]>>((acc, c) => {
      (acc[c.teamName] ??= []).push(c);
      return acc;
    }, {});
    return Object.entries(grouped).map(([team, list]) => ({
      label: team,
      options: list.map((c) => ({
        label: `#${c.displayName}${c.type === 'P' ? '（私有）' : ''}`,
        value: c.id,
      })),
    }));
  }, [channels]);

  async function send() {
    if (!channelId) { setError('请选择要转发到的频道'); return; }
    if (!message.trim()) { setError('转发内容不能为空'); return; }
    setBusy(true);
    setError('');
    try {
      const r = await forwardToMattermost(channelId, message.trim());
      if (!r.ok) {
        setError(r.error ?? '转发失败');
        return;
      }
      setDone({ mock: r.mock, channel: r.channel ?? channel ?? undefined, url: r.channel?.url });
      onToast(r.mock
        ? `已转发到模拟频道 #${r.channel?.name ?? channel?.name ?? ''}（不会真的发出）`
        : `已转发到 #${r.channel?.name ?? channel?.name ?? ''}`);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(false);
    }
  }

  const canSend = !busy && !loading && !!channelId && !!message.trim();

  return (
    <Modal
      open
      centered
      width={640}
      onCancel={() => { if (!busy) onClose(); }}
      maskClosable={!busy}
      classNames={{ root: 'mm-forward-modal' }}
      title={(
        <Flex align="center" gap={8}>
          <SendOutlined className="mm-forward-title-icon" />
          <span>转发到 Mattermost</span>
        </Flex>
      )}
      footer={(
        <Flex className="mm-forward-foot" justify="space-between" align="center" gap={10} wrap>
          <Typography.Text type="secondary" className="mm-forward-foot-note">
            {done ? '消息已发送，可继续修改后再次发送' : '发送后团队在 Mattermost 里直接看到'}
          </Typography.Text>
          <Space size={8}>
            <Button onClick={onClose}>{done ? '关闭' : '取消'}</Button>
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={busy}
              disabled={!canSend}
              onClick={() => void send()}
            >
              {busy ? '发送中…' : '发送到频道'}
            </Button>
          </Space>
        </Flex>
      )}
    >
      <Typography.Paragraph type="secondary" className="mm-forward-desc">
        {source ? `来自${source} · ` : ''}选一个频道，内容可以再改；发送后团队在 Mattermost 里直接看到。
      </Typography.Paragraph>

      {loading ? (
        <div className="mm-forward-loading">
          <Spin size="large" />
          <Typography.Text type="secondary">正在读取可用频道…</Typography.Text>
        </div>
      ) : channels.length === 0 ? (
        <Alert
          type="warning"
          showIcon
          message="没有可用频道"
          description="请先在 Mattermost 里把机器人拉进目标频道，再到「设置 → Mattermost」里刷新频道列表。"
        />
      ) : (
        <Form layout="vertical" className="mm-forward-form" requiredMark>
          <Form.Item
            label="频道"
            required
            extra={channel ? (
              <Typography.Text type="secondary" className="mm-forward-channel-tip">
                将发送到 <b>{channel.teamName} / #{channel.name}</b>
              </Typography.Text>
            ) : undefined}
          >
            <Select
              value={channelId || undefined}
              options={channelOptions}
              placeholder="选择要转发到的频道"
              showSearch
              optionFilterProp="label"
              onChange={(v) => { setChannelId(v); setDone(null); setError(''); }}
              notFoundContent="没有匹配的频道"
            />
          </Form.Item>
          <Form.Item label="内容（支持 Markdown）" required>
            <Input.TextArea
              value={message}
              onChange={(e) => { setMessage(e.target.value); setDone(null); }}
              autoSize={{ minRows: 8, maxRows: 16 }}
              showCount
              maxLength={16000}
              placeholder="输入要转发到频道的内容"
            />
          </Form.Item>
        </Form>
      )}

      {error && (
        <Alert
          className="mm-forward-alert"
          type="error"
          showIcon
          closable
          message={error}
          onClose={() => setError('')}
        />
      )}
      {done && (
        <Alert
          className="mm-forward-alert"
          type="success"
          showIcon
          message={`已发送${done.mock ? '（模拟模式，只记录在服务端）' : ''}${done.channel ? ` 到 #${done.channel.displayName}` : ''}`}
          description={done.url ? (
            <Typography.Link href={done.url} target="_blank" rel="noreferrer">
              <LinkOutlined /> 打开频道
            </Typography.Link>
          ) : undefined}
          closable
          onClose={() => setDone(null)}
        />
      )}
    </Modal>
  );
}

/**
 * 把一段信息转发到 Mattermost 的指定频道。
 * 默认频道取自设置里的「默认转发频道」，没有配置时选第一个可用频道。
 */
export function MattermostForwardDialog(props: Props) {
  return (
    <AntdThemeProvider>
      <MattermostForwardContent {...props} />
    </AntdThemeProvider>
  );
}
