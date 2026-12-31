import { useEffect, useState } from 'react';
import { Alert, Button, Modal, Spin, Typography } from 'antd';
import { fetchManual } from './api';
import AntdThemeProvider from './AntdThemeProvider';
import { Markdown } from './markdown';
import './dialog-antd.css';

export default function ManualDialog({ onClose }: { onClose: () => void }) {
  return (
    <AntdThemeProvider>
      <ManualDialogContent onClose={onClose} />
    </AntdThemeProvider>
  );
}

function ManualDialogContent({ onClose }: { onClose: () => void }) {
  const [content, setContent] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    void fetchManual()
      .then((d) => { if (alive) setContent(d.content); })
      .catch((e) => { if (alive) setError(String(e)); });
    return () => { alive = false; };
  }, []);

  return (
    <Modal
      open
      centered
      width={680}
      onCancel={onClose}
      title={(
        <div>
          <Typography.Title level={5} className="sbot-dialog-title">使用手册</Typography.Title>
          <Typography.Text type="secondary" className="sbot-dialog-desc">
            也可以直接问消息列表里的「S-BOT 助手」。
          </Typography.Text>
        </div>
      )}
      footer={(
        <div className="sbot-dialog-foot">
          <Button type="primary" onClick={onClose}>关闭</Button>
        </div>
      )}
    >
      <div className="manual-body" style={{ padding: 0, maxHeight: '62vh', minHeight: 120 }}>
        {error && <Alert type="error" showIcon title={error} />}
        {content === null && !error && (
          <div className="sbot-dialog-loading">
            <Spin />
            <Typography.Text type="secondary">加载中…</Typography.Text>
          </div>
        )}
        {content && <div className="manual-content"><Markdown text={content} headingOffset={1} /></div>}
      </div>
    </Modal>
  );
}
