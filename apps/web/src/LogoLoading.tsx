import type { CSSProperties, ReactNode } from 'react';

export type LogoLoadingSize = 'xs' | 'small' | 'default' | 'large';

interface LogoLoadingProps {
  text?: ReactNode;
  size?: LogoLoadingSize;
  /** 与文字同行的小尺寸加载标识 */
  inline?: boolean;
  className?: string;
  style?: CSSProperties;
}

/**
 * 全局统一的 S-BOT LOGO 加载效果。
 * 复用进入软件时启动动画的 LOGO 结构（燃烧旋转的 S 标），按尺寸缩放。
 */
export function LogoLoading({ text, size = 'default', inline = false, className, style }: LogoLoadingProps) {
  const cls = [
    'logo-loading',
    `logo-loading-${size}`,
    inline ? 'is-inline' : '',
    className ?? '',
  ].filter(Boolean).join(' ');
  return (
    <span className={cls} style={style} role="status" aria-live="polite">
      <span className="boot-logo" aria-hidden="true">
        <span className="boot-ring" />
        <span className="boot-mark"><span>S</span></span>
      </span>
      {text !== undefined && text !== null && text !== '' && <span className="boot-text">{text}</span>}
    </span>
  );
}

interface LogoSpinProps {
  spinning: boolean;
  tip?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** 带 LOGO 加载遮罩的容器（替代 antd Spin 的嵌套加载模式） */
export function LogoSpin({ spinning, tip, children, className }: LogoSpinProps) {
  return (
    <div className={['logo-spin-wrap', className ?? ''].filter(Boolean).join(' ')}>
      {children}
      {spinning && (
        <div className="logo-spin-mask">
          <LogoLoading text={tip} />
        </div>
      )}
    </div>
  );
}
