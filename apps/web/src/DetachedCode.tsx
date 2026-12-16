import { useState } from 'react';
import { bindConversationWorkspace, pickFolder, statPath } from './api';
import { CodePanel } from './CodePanel';

/**
 * 独立代码窗口（?detached=code&conv=...）：
 * 脱离主窗口后只显示代码面板，窗口本身可自由调整大小 / 最大化。
 */
export function DetachedCodeApp({ conversationId }: { conversationId: string }) {
  const [wsVersion, setWsVersion] = useState(0);

  async function bindDir(dir: string) {
    try {
      await bindConversationWorkspace(conversationId, dir);
      setWsVersion((v) => v + 1);
    } catch (e) {
      window.alert(String((e as Error)?.message ?? e));
    }
  }

  async function pickFolderAndBind() {
    try {
      const dir = await pickFolder();
      if (dir) await bindDir(dir);
    } catch (e) {
      window.alert(String((e as Error)?.message ?? e));
    }
  }

  async function openExternal(p: string) {
    try {
      const st = await statPath(p);
      if (!st.exists) {
        window.alert(`路径不存在：${p}`);
        return;
      }
      if (st.isDir) {
        await bindDir(st.path);
        return;
      }
      const parent = st.path.replace(/[\\/][^\\/]+$/, '');
      await bindDir(parent);
    } catch (e) {
      window.alert(String((e as Error)?.message ?? e));
    }
  }

  return (
    <div className="detached-code-page">
      <CodePanel
        key={`${conversationId}:${wsVersion}`}
        conversationId={conversationId}
        messages={[]}
        running={false}
        onPickFolder={() => void pickFolderAndBind()}
        onOpenExternal={(p) => void openExternal(p)}
      />
    </div>
  );
}
