import { useEffect, useState } from 'react';
import { fetchSettings, patchSettings } from './api';

interface Props {
  onToast: (msg: string) => void;
  onSaved: () => void;
}

/** 设置页「扩展插件」：只负责配置插件市场地址；插件加载与配置在左侧「插件」面板完成 */
export function PluginSettingsCard({ onToast, onSaved }: Props) {
  const [marketUrl, setMarketUrl] = useState('');
  const [marketBusy, setMarketBusy] = useState(false);

  useEffect(() => {
    void fetchSettings().then((s) => setMarketUrl(s.pluginMarketUrl ?? '')).catch(() => { /* ignore */ });
  }, []);

  async function saveMarketUrl() {
    if (marketBusy) return;
    const url = marketUrl.trim();
    if (url && !/^https?:\/\//i.test(url)) {
      onToast('插件市场地址需要以 http:// 或 https:// 开头');
      return;
    }
    setMarketBusy(true);
    try {
      const saved = await patchSettings({ pluginMarketUrl: url });
      setMarketUrl(saved.pluginMarketUrl ?? url);
      onToast('插件市场地址已保存，可在左侧「插件」面板浏览并加载插件');
      onSaved();
    } catch (e) {
      onToast(String((e as Error)?.message ?? e));
    } finally {
      setMarketBusy(false);
    }
  }

  return (
    <div className="set-card" data-tour="settings-plugins">
      <div className="card-head">
        <div>
          <h3>扩展插件</h3>
          <p className="sub" style={{ marginBottom: 0 }}>
            这里只配置插件市场地址。插件加载、详情查看与配置都在左侧菜单「插件」面板中进行：加载后的插件卡片会直接显示在插件面板「已加载插件」区域，点击卡片查看详情，点击「配置」打开配置抽屉。
          </p>
        </div>
      </div>
      <div className="plugin-market-row">
        <div className="field" style={{ margin: 0, flex: 1 }}>
          <span>插件市场地址</span>
          <input
            className="input"
            value={marketUrl}
            onChange={(e) => setMarketUrl(e.target.value)}
            placeholder="例如 http://10.201.2.38:8085/item/sbot/plugin/market"
          />
        </div>
        <button className="btn primary" disabled={marketBusy} onClick={() => void saveMarketUrl()}>
          {marketBusy ? '保存中…' : '保存市场地址'}
        </button>
      </div>
      <p className="sub" style={{ margin: '8px 0 0' }}>
        默认连接技术组件中心插件市场：http://10.201.2.38:8085/item/sbot/plugin/market；留空也会回退到该默认地址。
      </p>
    </div>
  );
}
