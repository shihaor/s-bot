import { createRoot } from 'react-dom/client';
import App from './App';
import { DetachedCodeApp } from './DetachedCode';
import { initTheme } from './theme';
import './styles.css';

initTheme();
// 现在只支持本地模式：清掉历史遗留的「连接另一台 S-BOT」配置
localStorage.removeItem('sbot.server');
const params = new URLSearchParams(window.location.search);
const detached = params.get('detached');
const convId = params.get('conv') ?? '';
createRoot(document.getElementById('root')!).render(
  detached === 'code' && convId
    ? <DetachedCodeApp conversationId={convId} />
    : <App />,
);
