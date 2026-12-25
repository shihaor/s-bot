import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { initTheme } from './theme';
import { installCloseGhosts } from './uiMotion';
import './styles.css';

const DetachedCodeApp = lazy(() => import('./DetachedCode').then((m) => ({ default: m.DetachedCodeApp })));

initTheme();
installCloseGhosts();
// 现在只支持本地模式：清掉历史遗留的「连接另一台 S-BOT」配置
localStorage.removeItem('sbot.server');
const params = new URLSearchParams(window.location.search);
const detached = params.get('detached');
const convId = params.get('conv') ?? '';
createRoot(document.getElementById('root')!).render(
  detached === 'code' && convId
    ? (
      <Suspense fallback={<div className="detached-code-page"><div className="cp-empty">正在加载代码面板…</div></div>}>
        <DetachedCodeApp conversationId={convId} />
      </Suspense>
    )
    : <App />,
);
