import { lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { LogoLoading } from './LogoLoading';
import { initTheme } from './theme';
import { installCloseGhosts } from './uiMotion';
import './styles.css';

const DetachedCodeApp = lazy(() => import('./DetachedCode').then((m) => ({ default: m.DetachedCodeApp })));
const PetWindowApp = lazy(() => import('./PetWindowApp'));

initTheme();
installCloseGhosts();
// 现在只支持本地模式：清掉历史遗留的「连接另一台 S-BOT」配置
localStorage.removeItem('sbot.server');
const params = new URLSearchParams(window.location.search);
const detached = params.get('detached');
const convId = params.get('conv') ?? '';
const isPetWindow = params.get('pet') === '1';
if (isPetWindow) document.documentElement.classList.add('pet-window');
createRoot(document.getElementById('root')!).render(
  isPetWindow
    ? (
      <Suspense fallback={null}>
        <PetWindowApp />
      </Suspense>
    )
    : detached === 'code' && convId
      ? (
        <Suspense fallback={<div className="detached-code-page"><LogoLoading className="logo-loading-page" text="正在加载代码面板…" /></div>}>
          <DetachedCodeApp conversationId={convId} />
        </Suspense>
      )
      : <App />,
);
