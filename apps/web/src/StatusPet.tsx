import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Button } from 'antd';

export type PetState =
  | 'idle'
  | 'thinking'
  | 'working'
  | 'waiting'
  | 'queued'
  | 'success'
  | 'error'
  | 'unread'
  | 'offline';

interface Props {
  state: PetState;
  detail?: string;
  runningCount?: number;
  waitingCount?: number;
  queuedCount?: number;
  unreadCount?: number;
  onStop?: () => void;
  onOpenMessages?: () => void;
  /** 点击等待状态时可以聚焦到当前确认入口 */
  onOpenWaiting?: () => void;
}

const PET_STATE_META: Record<PetState, { label: string; emoji: string }> = {
  idle: { label: '待命中', emoji: '☕' },
  thinking: { label: '正在思考', emoji: '💭' },
  working: { label: '正在运转', emoji: '⚙️' },
  waiting: { label: '等待确认', emoji: '✋' },
  queued: { label: '排队中', emoji: '📮' },
  success: { label: '已完成', emoji: '✨' },
  error: { label: '出现异常', emoji: '⚠️' },
  unread: { label: '有新消息', emoji: '💬' },
  offline: { label: '连接异常', emoji: '🔌' },
};

export function StatusPet({
  state,
  detail,
  runningCount = 0,
  waitingCount = 0,
  queuedCount = 0,
  unreadCount = 0,
  onStop,
  onOpenMessages,
  onOpenWaiting,
}: Props) {
  const [hover, setHover] = useState(false);
  const [open, setOpen] = useState(false);
  const [minimized, setMinimized] = useState(() => {
    try { return localStorage.getItem('sbot.pet.minimized') === '1'; } catch { return false; }
  });
  const [flash, setFlash] = useState<'success' | null>(null);
  const prevStateRef = useRef<PetState>(state);
  const dragRef = useRef<{ active: boolean; moved: boolean; x: number; y: number }>({ active: false, moved: false, x: 0, y: 0 });
  const suppressClickRef = useRef(false);

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    const wasBusy = prev === 'working' || prev === 'thinking';
    const isBusy = state === 'working' || state === 'thinking';
    if (wasBusy && !isBusy && state !== 'waiting' && state !== 'offline') {
      setFlash('success');
      const timer = window.setTimeout(() => setFlash(null), 2600);
      return () => window.clearTimeout(timer);
    }
  }, [state]);

  const displayState: PetState = flash ?? state;
  const meta = PET_STATE_META[displayState];
  const bubbleText = (() => {
    if (displayState === 'success') return '刚才的任务已完成';
    if (detail) return detail;
    if (displayState === 'working') return runningCount > 1 ? `正在执行 ${runningCount} 个任务` : '正在执行当前任务';
    if (displayState === 'thinking') return '智能体正在整理思路…';
    if (displayState === 'waiting') return waitingCount > 1 ? `有 ${waitingCount} 项需要你确认` : '有一项操作需要你确认';
    if (displayState === 'queued') return `有 ${queuedCount} 条消息等待发送`;
    if (displayState === 'unread') return unreadCount > 0 ? `有 ${unreadCount} 条未读消息` : '有新消息';
    if (displayState === 'offline') return '服务暂时无法连接';
    if (displayState === 'error') return '有任务执行失败';
    return '随时可以开始新的任务';
  })();
  const badge = displayState === 'waiting'
    ? waitingCount
    : displayState === 'queued'
      ? queuedCount
      : displayState === 'unread'
        ? unreadCount
        : 0;
  const showBubble = !minimized && (hover || open || displayState !== 'idle');

  function toggleMinimized() {
    setMinimized((v) => {
      const next = !v;
      try { localStorage.setItem('sbot.pet.minimized', next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }

  function onBodyClick() {
    if (minimized) {
      toggleMinimized();
      return;
    }
    setOpen((v) => !v);
  }

  function onPetPointerDown(e: ReactPointerEvent<HTMLButtonElement>) {
    if (e.button !== 0) return;
    const sbot = (window as unknown as { sbot?: { petDragStart?: () => void } }).sbot;
    if (!sbot?.petDragStart) return;
    dragRef.current = { active: true, moved: false, x: e.screenX, y: e.screenY };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    sbot.petDragStart();
  }

  function onPetPointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragRef.current.active) return;
    if (Math.hypot(e.screenX - dragRef.current.x, e.screenY - dragRef.current.y) > 4) {
      dragRef.current.moved = true;
    }
  }

  function onPetPointerUp(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragRef.current.active) return;
    const moved = dragRef.current.moved;
    dragRef.current.active = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    (window as unknown as { sbot?: { petDragEnd?: () => void } }).sbot?.petDragEnd?.();
    suppressClickRef.current = true;
    if (!moved) onBodyClick();
  }

  function onPetPointerCancel(e: ReactPointerEvent<HTMLButtonElement>) {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    (window as unknown as { sbot?: { petDragEnd?: () => void } }).sbot?.petDragEnd?.();
  }

  return (
    <div
      className={`status-pet state-${displayState}${minimized ? ' minimized' : ''}${open ? ' open' : ''}`}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {showBubble && (
        <div className="pet-bubble" role="status">
          <span className="pet-bubble-emoji">{meta.emoji}</span>
          <div className="pet-bubble-main">
            <b>{meta.label}</b>
            <span>{bubbleText}</span>
          </div>
        </div>
      )}

      {open && !minimized && (
        <div className="pet-panel" onClick={(e) => e.stopPropagation()}>
          <div className="pet-panel-head">
            <b>S-BOT 状态宠物</b>
            <span className={`pet-panel-state ${displayState}`}>{meta.label}</span>
          </div>
          <div className="pet-panel-msg">{bubbleText}</div>
          <div className="pet-panel-stats">
            {runningCount > 0 && <span>执行中 <b>{runningCount}</b></span>}
            {waitingCount > 0 && <span>待确认 <b>{waitingCount}</b></span>}
            {queuedCount > 0 && <span>队列 <b>{queuedCount}</b></span>}
            {unreadCount > 0 && <span>未读 <b>{unreadCount}</b></span>}
            {runningCount + waitingCount + queuedCount + unreadCount === 0 && <span>当前没有待处理事项</span>}
          </div>
          <div className="pet-panel-actions">
            {displayState === 'waiting' && onOpenWaiting && (
              <Button size="small" type="primary" onClick={() => { setOpen(false); onOpenWaiting(); }}>去处理</Button>
            )}
            {unreadCount > 0 && onOpenMessages && (
              <Button size="small" onClick={() => { setOpen(false); onOpenMessages(); }}>查看未读</Button>
            )}
            {onStop && (displayState === 'working' || displayState === 'thinking') && (
              <Button size="small" danger onClick={() => { setOpen(false); onStop(); }}>停止当前任务</Button>
            )}
            <Button size="small" type="text" onClick={() => setOpen(false)}>关闭</Button>
          </div>
        </div>
      )}

      <div className="pet-core">
        <button
          type="button"
          className="pet-body"
          title={`S-BOT 状态宠物 · ${meta.label}（可拖动）`}
          aria-label={`S-BOT 状态宠物：${meta.label}`}
          onPointerDown={onPetPointerDown}
          onPointerMove={onPetPointerMove}
          onPointerUp={onPetPointerUp}
          onPointerCancel={onPetPointerCancel}
          onClick={() => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false;
              return;
            }
            onBodyClick();
          }}
        >
          <span className="pet-logo" aria-hidden="true">
            <span className="pet-logo-ring" />
            <span className="pet-logo-mark"><span>S</span></span>
          </span>
          {badge > 0 && <span className="pet-badge">{badge > 99 ? '99+' : badge}</span>}
        </button>

        <button
          type="button"
          className="pet-mini-btn"
          title={minimized ? '展开状态宠物' : '收起状态宠物'}
          aria-label={minimized ? '展开状态宠物' : '收起状态宠物'}
          onClick={toggleMinimized}
        >
          {minimized ? '⌃' : '—'}
        </button>
      </div>
    </div>
  );
}
