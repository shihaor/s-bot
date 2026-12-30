import type { CSSProperties } from 'react';

export interface AgentAvatarAgent {
  name: string;
  initial?: string;
  color: string;
  avatar?: string;
}

/** 智能体头像：配置了自定义头像时显示图片，否则显示颜色 + 名字首字 */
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
  const fontSize = size <= 24 ? 10 : size <= 30 ? 11.5 : size <= 40 ? 14 : 16;
  return (
    <div
      className={`av${agent.avatar ? ' has-img' : ''}${className ? ` ${className}` : ''}`}
      title={title ?? agent.name}
      style={{
        width: size,
        height: size,
        flexBasis: size,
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
