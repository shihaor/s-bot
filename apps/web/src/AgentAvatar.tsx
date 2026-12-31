import type { CSSProperties } from 'react';

export interface AgentAvatarAgent {
  name: string;
  initial?: string;
  color: string;
  avatar?: string;
}

/** 智能体头像：与消息框保持一致的自定义圆头像（有自定义头像时显示图片，否则显示底色 + 首字） */
export default function AgentAvatar({
  agent,
  size = 30,
  className = '',
  style,
  title,
}: {
  agent: AgentAvatarAgent;
  size?: number;
  className?: string;
  style?: CSSProperties;
  title?: string;
}) {
  const initial = agent.initial || agent.name.slice(0, 1) || 'AI';
  const fontSize = size <= 24 ? 10 : size <= 30 ? 11.5 : 13;
  return (
    <div
      className={`av${agent.avatar ? ' has-img' : ''}${className ? ` ${className}` : ''}`}
      title={title ?? agent.name}
      style={{
        width: size,
        height: size,
        flexBasis: size,
        flex: `0 0 ${size}px`,
        fontSize,
        background: `${agent.color}22`,
        border: `2px solid ${agent.color}`,
        color: agent.color,
        ...style,
      }}
    >
      {agent.avatar
        ? <img className="av-img" src={agent.avatar} alt="" draggable={false} />
        : initial}
    </div>
  );
}
