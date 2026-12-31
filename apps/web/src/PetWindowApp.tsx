import { useEffect, useState } from 'react';
import AntdThemeProvider from './AntdThemeProvider';
import { StatusPet, type PetState } from './StatusPet';
import { initTheme } from './theme';

interface PetWindowState {
  state: PetState;
  detail?: string;
  runningCount?: number;
  waitingCount?: number;
  queuedCount?: number;
  unreadCount?: number;
}

/** 独立悬浮窗内的状态宠物入口（由 Electron 主进程创建，加载 ?pet=1） */
export default function PetWindowApp() {
  const [pet, setPet] = useState<PetWindowState>({ state: 'idle' });

  useEffect(() => {
    const sbot = (window as unknown as { sbot?: any }).sbot;
    const off = sbot?.onPetState?.((state: PetWindowState) => {
      if (state && typeof state === 'object') setPet({ ...state, state: state.state || 'idle' });
    });
    const onStorage = () => {
      try { initTheme(); } catch { /* ignore */ }
    };
    window.addEventListener('storage', onStorage);
    return () => {
      if (typeof off === 'function') off();
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const act = (action: string) => {
    (window as unknown as { sbot?: any }).sbot?.petAction?.(action);
  };

  return (
    <AntdThemeProvider>
      <div className="pet-window-root">
        <StatusPet
          state={pet.state}
          detail={pet.detail}
          runningCount={pet.runningCount}
          waitingCount={pet.waitingCount}
          queuedCount={pet.queuedCount}
          unreadCount={pet.unreadCount}
          onStop={() => act('stop')}
          onOpenMessages={() => act('messages')}
          onOpenWaiting={() => act('waiting')}
        />
      </div>
    </AntdThemeProvider>
  );
}
