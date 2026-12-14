import { useEffect, useState } from 'react';
import {
  fetchMattermostChannels, fetchSettings, forwardToMattermost,
  type MattermostChannel,
} from './api';

/**
 * 把一段信息转发到 Mattermost 的指定频道。
 * 默认频道取自设置里的「默认转发频道」，没有配置时选第一个可用频道。
 */
export function MattermostForwardDialog({
  text,
  source,
  onClose,
  onToast,
}: {
  text: string;
  source?: string;
  onClose: () => void;
  onToast: (msg: string) => void;
}) {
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

  const channel = channels.find((c) => c.id === channelId) ?? null;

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

  const grouped = channels.reduce<Record<string, MattermostChannel[]>>((acc, c) => {
    (acc[c.teamName] ??= []).push(c);
    return acc;
  }, {});

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet mm-forward-sheet">
        <div className="sheet-head">
          <h3>转发到 Mattermost</h3>
          <p>{source ? `来自${source} · ` : ''}选一个频道，内容可以再改；发送后团队在 Mattermost 里直接看到。</p>
        </div>
        <div className="sheet-body">
          {loading ? (
            <div className="sub">正在读取可用频道…</div>
          ) : channels.length === 0 ? (
            <div className="colleague-note warn">
              没有可用频道。请先在 Mattermost 里把机器人拉进目标频道，再到设置里刷新频道列表。
            </div>
          ) : (
            <>
              <label className="field">
                <span>频道</span>
                <select className="input" value={channelId} onChange={(e) => { setChannelId(e.target.value); setDone(null); }}>
                  {Object.entries(grouped).map(([team, list]) => (
                    <optgroup key={team} label={team}>
                      {list.map((c) => (
                        <option key={c.id} value={c.id}>#{c.displayName}{c.type === 'P' ? '（私有）' : ''}</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>内容（支持 Markdown）</span>
                <textarea
                  className="input"
                  rows={10}
                  value={message}
                  onChange={(e) => { setMessage(e.target.value); setDone(null); }}
                />
              </label>
              {channel?.url && (
                <p className="sub" style={{ margin: 0 }}>
                  将发送到 <b>{channel.teamName} / #{channel.name}</b>
                </p>
              )}
              {error && <div className="colleague-note warn">{error}</div>}
              {done && (
                <div className="colleague-note">
                  已发送{done.mock ? '（模拟模式，只记录在服务端）' : ''}
                  {done.channel ? ` 到 #${done.channel.displayName}` : ''}
                  {done.url ? <> · <a href={done.url} target="_blank" rel="noreferrer">打开频道</a></> : null}
                </div>
              )}
            </>
          )}
        </div>
        <div className="sheet-foot">
          <button className="btn" onClick={onClose}>{done ? '关闭' : '取消'}</button>
          <button
            className="btn primary"
            disabled={busy || loading || !channelId || !message.trim()}
            onClick={() => void send()}
          >
            {busy ? '发送中…' : '发送到频道'}
          </button>
        </div>
      </div>
    </div>
  );
}
