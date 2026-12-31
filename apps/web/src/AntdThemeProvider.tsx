import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { XProvider } from '@ant-design/x';
import { theme as antdTheme } from 'antd';
import { getThemeMode, onThemeChange, resolveTheme, type ResolvedTheme } from './theme';

function useResolvedTheme(): ResolvedTheme {
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(getThemeMode()));
  useEffect(() => {
    const update = () => setResolved(resolveTheme(getThemeMode()));
    const off = onThemeChange(update);
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    mq.addEventListener?.('change', update);
    return () => {
      off();
      mq.removeEventListener?.('change', update);
    };
  }, []);
  return resolved;
}

/** 为页面提供统一映射到 S-BOT 深色 / 浅色变量的 Ant Design / Ant Design X 主题 */
export default function AntdThemeProvider({ children }: { children: ReactNode }) {
  const resolved = useResolvedTheme();
  const config = useMemo(() => ({
    algorithm: resolved === 'dark' ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
    token: {
      colorPrimary: '#5b8cff',
      colorBgBase: resolved === 'dark' ? '#0a0c10' : '#f4f6fb',
      colorBgContainer: resolved === 'dark' ? '#11141a' : '#ffffff',
      colorBgElevated: resolved === 'dark' ? '#161a21' : '#ffffff',
      colorBorder: resolved === 'dark' ? '#222833' : '#d7dfeb',
      colorText: resolved === 'dark' ? '#e6eaf2' : '#1b2333',
      colorTextSecondary: resolved === 'dark' ? '#8a93a6' : '#59657c',
      colorFillSecondary: resolved === 'dark' ? '#171b22' : '#edf1f8',
      borderRadius: 10,
      fontSize: 13,
      fontFamily: "system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif",
    },
  }), [resolved]);
  return <XProvider theme={config}>{children}</XProvider>;
}
