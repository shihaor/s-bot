import type { CSSProperties } from 'react';
import { Avatar, Tooltip } from 'antd';

export interface AgentAvatarAgent {
  name: string;
  initial?: string;
  color: string;
  avatar?: string;
}

/** 智能体头像：配置了自定义头像时显示图片，否则显示颜色 + 名字首字（基于 antd Avatar） */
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
    <Tooltip title={title ?? agent.name}>
      <Avatar
        className={`av${agent.avatar ? ' has-img' : ''}${className ? ` ${className}` : ''}`}
        size={size}
        src={agent.avatar || undefined}
        alt={agent.name}
        draggable={false}
        style={{
          flexBasis: size,
          fontSize,
          background: `${agent.color}22`,
          border: `2px solid ${agent.color}`,
          color: agent.color,
          ...style,
        }}
      >
        {initial}
      </Avatar>
    </Tooltip>
  );
}
