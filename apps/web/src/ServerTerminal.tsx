import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Flex, Input, Modal, Tag, Typography } from 'antd';
import { CopyOutlined, ExclamationCircleOutlined, RobotOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Terminal, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getThemeMode, onThemeChange, resolveTheme } from './theme';
import {
  closeServerTerminal,
  generateServerTerminalCommand,
  openServerTerminal,
  resizeServerTerminal,
  streamServerTerminal,
  writeServerTerminal,
  type ServerTerminalAiPlan,
  type ServerTerminalSession,
} from './api';

interface Props {
  serverId: string;
  serverLabel: string;
  /** 是否为当前激活的终端页签；隐藏的页签保持连接，切回时重新适配尺寸 */
  active?: boolean;
  onToast?: (msg: string) => void;
  onStatusChange?: (status: ServerTerminalStatus) => void;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export type ServerTerminalStatus = 'connecting' | 'connected' | 'closed' | 'error';

const STATUS_TEXT: Record<ServerTerminalStatus, string> = {
  connecting: '连接中…',
  connected: '已连接',
  closed: '已断开',
  error: '连接失败',
};

const STATUS_COLOR: Record<ServerTerminalStatus, string> = {
  connecting: 'processing',
  connected: 'success',
  closed: 'default',
  error: 'error',
};

const RISK_TEXT: Record<ServerTerminalAiPlan['riskLevel'], string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
};

const RISK_COLOR: Record<ServerTerminalAiPlan['riskLevel'], string> = {
  low: 'success',
  medium: 'warning',
  high: 'error',
};

const TERMINAL_THEMES: Record<'dark' | 'light', ITheme> = {
  dark: {
    background: '#0b0e14',
    foreground: '#d7dce5',
    cursor: '#5B8CFF',
    cursorAccent: '#0b0e14',
    selectionBackground: 'rgba(91,140,255,0.35)',
    black: '#10131a',
    red: '#f26d6d',
    green: '#3ddc97',
    yellow: '#f5a524',
    blue: '#5b8cff',
    magenta: '#c77dff',
    cyan: '#37c3d6',
    white: '#d7dce5',
    brightBlack: '#687387',
    brightRed: '#ff8b8b',
    brightGreen: '#6fe7b8',
    brightYellow: '#ffc35c',
    brightBlue: '#83a8ff',
    brightMagenta: '#dca6ff',
    brightCyan: '#6cdbe9',
    brightWhite: '#ffffff',
  },
  light: {
    background: '#ffffff',
    foreground: '#1b2333',
    cursor: '#3b6ef0',
    cursorAccent: '#ffffff',
    selectionBackground: 'rgba(59,110,240,0.22)',
    black: '#1b2333',
    red: '#d93a45',
    green: '#0e8f5f',
    yellow: '#b26a00',
    blue: '#3b6ef0',
    magenta: '#7b2fbe',
    cyan: '#0b7285',
    white: '#59657c',
    brightBlack: '#8a94a8',
    brightRed: '#e05661',
    brightGreen: '#11a06a',
    brightYellow: '#c47b00',
    brightBlue: '#5b8cff',
    brightMagenta: '#9455d6',
    brightCyan: '#1596a8',
    brightWhite: '#1b2333',
  },
};

function AiPlanContent({ plan, className }: { plan: ServerTerminalAiPlan; className?: string }) {
  return (
    <div className={className}>
      <Flex className="server-terminal-plan-head" align="center" gap={8}>
        <Tag color={RISK_COLOR[plan.riskLevel]} className="server-terminal-risk-tag">
          {RISK_TEXT[plan.riskLevel]}
        </Tag>
        <Typography.Text className="server-terminal-plan-desc">
          {plan.explanation || 'AI 生成的命令'}
        </Typography.Text>
      </Flex>
      <pre className="server-terminal-cmd">{plan.command}</pre>
      {plan.warning && (
        <Alert
          className="server-terminal-plan-warn"
          type="warning"
          showIcon
          message={plan.warning}
        />
      )}
    </div>
  );
}

/** 单个 SSH 终端页签内容：xterm.js + 服务端 ssh2 会话 */
export default function ServerTerminal({
  serverId,
  serverLabel,
  active = true,
  onToast,
  onStatusChange,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingInputRef = useRef('');
  const inputTimerRef = useRef<number | null>(null);
  const resizeTimerRef = useRef<number | null>(null);
  const statusCbRef = useRef(onStatusChange);
  statusCbRef.current = onStatusChange;
  const [status, setStatus] = useState<ServerTerminalStatus>('connecting');
  const [message, setMessage] = useState('');
  const [info, setInfo] = useState<ServerTerminalSession | null>(null);
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiPlan, setAiPlan] = useState<ServerTerminalAiPlan | null>(null);
  const [authPlan, setAuthPlan] = useState<ServerTerminalAiPlan | null>(null);
  const lastAuthPlanRef = useRef<ServerTerminalAiPlan | null>(null);
  if (authPlan) lastAuthPlanRef.current = authPlan;
  const authView = authPlan ?? lastAuthPlanRef.current;

  useEffect(() => {
    statusCbRef.current?.(status);
  }, [status]);

  useEffect(() => {
    if (!active) {
      setAuthPlan(null);
      return;
    }
    const raf = requestAnimationFrame(() => {
      try {
        const el = containerRef.current;
        if (el && el.clientWidth > 0 && el.clientHeight > 0) fitRef.current?.fit();
      } catch { /* 容器暂时不可见 */ }
      terminalRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setStatus('connecting');
    setMessage('');
    setInfo(null);
    paneRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 8000,
      theme: TERMINAL_THEMES[resolveTheme(getThemeMode())],
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    terminalRef.current = term;
    fitRef.current = fit;
    const applyTerminalTheme = () => {
      term.options.theme = TERMINAL_THEMES[resolveTheme(getThemeMode())];
    };
    const offTheme = onThemeChange(applyTerminalTheme);
    const themeMq = window.matchMedia('(prefers-color-scheme: light)');
    themeMq.addEventListener?.('change', applyTerminalTheme);

    let disposed = false;
    const ac = new AbortController();
    abortRef.current = ac;
    const safeFit = () => {
      try {
        if (el.clientWidth > 0 && el.clientHeight > 0) fit.fit();
      } catch { /* 容器暂时不可见 */ }
    };
    safeFit();
    const raf = requestAnimationFrame(() => safeFit());

    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyC') {
        const sel = term.getSelection();
        if (sel) {
          void navigator.clipboard.writeText(sel).catch(() => { /* ignore */ });
          return false;
        }
      }
      if (e.ctrlKey && e.shiftKey && e.code === 'KeyV') {
        void navigator.clipboard.readText()
          .then((text) => { if (text) term.paste(text); })
          .catch(() => { /* ignore */ });
        return false;
      }
      return true;
    });

    const disposeData = term.onData((data) => {
      if (disposed || !sessionIdRef.current) return;
      pendingInputRef.current += data;
      if (inputTimerRef.current != null) return;
      inputTimerRef.current = window.setTimeout(() => {
        inputTimerRef.current = null;
        const text = pendingInputRef.current;
        pendingInputRef.current = '';
        const sid = sessionIdRef.current;
        if (disposed || !sid || !text) return;
        void writeServerTerminal(serverId, sid, text).catch((e) => {
          if (disposed) return;
          const msg = String((e as Error)?.message ?? e);
          if (/不存在|已关闭|断开/.test(msg)) {
            sessionIdRef.current = null;
            setStatus('closed');
            setMessage(msg);
          }
        });
      }, 8);
    });

    const disposeResize = term.onResize(() => {
      if (disposed || !sessionIdRef.current) return;
      if (resizeTimerRef.current != null) window.clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = window.setTimeout(() => {
        resizeTimerRef.current = null;
        const sid = sessionIdRef.current;
        if (disposed || !sid) return;
        void resizeServerTerminal(serverId, sid, Math.max(20, term.cols), Math.max(5, term.rows)).catch(() => { /* ignore */ });
      }, 120);
    });

    const ro = new ResizeObserver(() => {
      if (disposed) return;
      requestAnimationFrame(() => safeFit());
    });
    ro.observe(el);

    const run = async () => {
      try {
        safeFit();
        const cols = Math.max(20, Math.min(300, term.cols || 100));
        const rows = Math.max(5, Math.min(120, term.rows || 30));
        const sess = await openServerTerminal(serverId, cols, rows);
        if (disposed) {
          void closeServerTerminal(serverId, sess.sessionId).catch(() => { /* ignore */ });
          return;
        }
        sessionIdRef.current = sess.sessionId;
        setInfo(sess);
        setStatus('connected');
        setMessage('');
        term.focus();
        await streamServerTerminal(serverId, sess.sessionId, (ev) => {
          if (disposed) return;
          if (ev.type === 'ready') {
            setInfo(ev.info);
          } else if (ev.type === 'data') {
            term.write(b64ToBytes(ev.b64));
          } else if (ev.type === 'error') {
            setStatus('error');
            setMessage(ev.message);
            term.write(`\r\n\x1b[31m${ev.message}\x1b[0m\r\n`);
          } else if (ev.type === 'close') {
            if (sessionIdRef.current === sess.sessionId) sessionIdRef.current = null;
            setStatus((prev) => (prev === 'error' ? prev : 'closed'));
            setMessage(ev.reason);
            term.write(`\r\n\x1b[33m[${ev.reason}]\x1b[0m\r\n`);
          }
        }, ac.signal);
        if (!disposed && !ac.signal.aborted) {
          setStatus((prev) => (prev === 'closed' || prev === 'error' ? prev : 'closed'));
        }
      } catch (e) {
        if (disposed || (e as Error)?.name === 'AbortError') return;
        const msg = String((e as Error)?.message ?? e);
        setStatus('error');
        setMessage(msg);
        term.write(`\x1b[31m连接失败：${msg}\x1b[0m\r\n`);
        onToast?.('打开内嵌终端失败：' + msg);
      }
    };
    void run();

    return () => {
      disposed = true;
      offTheme();
      themeMq.removeEventListener?.('change', applyTerminalTheme);
      cancelAnimationFrame(raf);
      if (inputTimerRef.current != null) {
        window.clearTimeout(inputTimerRef.current);
        inputTimerRef.current = null;
      }
      if (resizeTimerRef.current != null) {
        window.clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
      pendingInputRef.current = '';
      ro.disconnect();
      disposeData.dispose();
      disposeResize.dispose();
      ac.abort();
      const sid = sessionIdRef.current;
      sessionIdRef.current = null;
      abortRef.current = null;
      if (sid) void closeServerTerminal(serverId, sid).catch(() => { /* ignore */ });
      try { term.dispose(); } catch { /* ignore */ }
      terminalRef.current = null;
      fitRef.current = null;
    };
    // onToast 只用于失败提示，不随父组件渲染变化重连终端
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId]);

  async function generateAiCommand() {
    const sid = sessionIdRef.current;
    if (!sid) {
      setAiError('终端尚未连接');
      return;
    }
    const instruction = aiInstruction.trim();
    if (!instruction) {
      setAiError('请输入要让 AI 执行的指令');
      return;
    }
    setAiBusy(true);
    setAiError('');
    try {
      const plan = await generateServerTerminalCommand(serverId, sid, instruction);
      setAiPlan(plan);
    } catch (e) {
      setAiPlan(null);
      setAiError(String((e as Error)?.message ?? e));
    } finally {
      setAiBusy(false);
    }
  }

  async function executeAiPlan(plan: ServerTerminalAiPlan) {
    const sid = sessionIdRef.current;
    if (!sid) {
      setAiPlan(null);
      onToast?.('终端会话已断开，请重新打开终端');
      return;
    }
    try {
      const command = plan.command.replace(/\r?\n/g, '\r');
      await writeServerTerminal(serverId, sid, command + '\r', 'ai');
      setAiPlan(null);
      setAiError('');
      setAiInstruction('');
      setStatus('connected');
      terminalRef.current?.focus();
    } catch (e) {
      setAiError(String((e as Error)?.message ?? e));
    }
  }

  function requestExecuteAiPlan(plan: ServerTerminalAiPlan) {
    if (!plan.command.trim()) return;
    if (plan.riskLevel === 'low') {
      void executeAiPlan(plan);
      return;
    }
    setAuthPlan(plan);
  }

  function confirmAuthExecute() {
    const plan = authPlan;
    if (!plan) return;
    setAuthPlan(null);
    void executeAiPlan(plan);
  }

  const target = info ? `${info.username}@${info.host}:${info.port}` : serverLabel;

  return (
    <div className="server-terminal-pane" ref={paneRef}>
      <Flex className="server-terminal-bar" align="center" justify="space-between" gap={10} wrap>
        <Flex className="server-terminal-bar-main" align="center" gap={8}>
          <Tag color={STATUS_COLOR[status]} className="server-terminal-status-tag">
            {STATUS_TEXT[status]}
          </Tag>
          <Typography.Text className="server-terminal-target" ellipsis={{ tooltip: target }}>
            {target}
          </Typography.Text>
        </Flex>
        <Typography.Text className="server-terminal-bar-hint">Ctrl+Shift+C / V 复制粘贴</Typography.Text>
      </Flex>

      {message && (
        <Alert
          className="server-terminal-msg"
          type={status === 'error' ? 'error' : 'warning'}
          showIcon
          message={message}
        />
      )}

      <div className="server-terminal-ai">
        <Flex className="server-terminal-ai-row" gap={8} align="center" wrap>
          <Input
            className="server-terminal-ai-input"
            value={aiInstruction}
            disabled={aiBusy || status !== 'connected'}
            placeholder="用自然语言描述要执行的命令，例如：查看磁盘占用最高的目录"
            aria-label="AI 终端指令"
            prefix={<RobotOutlined />}
            onChange={(e) => { setAiInstruction(e.target.value); setAiError(''); }}
            onPressEnter={(e) => {
              if (!e.nativeEvent.isComposing) {
                e.preventDefault();
                if (!aiBusy && status === 'connected' && aiInstruction.trim()) void generateAiCommand();
              }
            }}
          />
          <Button
            type="primary"
            icon={<ThunderboltOutlined />}
            loading={aiBusy}
            disabled={aiBusy || status !== 'connected' || !aiInstruction.trim()}
            onClick={() => void generateAiCommand()}
          >
            {aiBusy ? 'AI 生成中…' : 'AI 生成命令'}
          </Button>
        </Flex>
        {aiError && (
          <Alert
            className="server-terminal-ai-alert"
            type="error"
            showIcon
            message={aiError}
          />
        )}
        {aiPlan && (
          <div className={`server-terminal-ai-plan risk-${aiPlan.riskLevel}`}>
            <AiPlanContent plan={aiPlan} />
            <Flex className="server-terminal-ai-actions" justify="flex-end" align="center" gap={6} wrap>
              <Button size="small" onClick={() => setAiPlan(null)}>取消</Button>
              <Button
                size="small"
                icon={<CopyOutlined />}
                onClick={() => {
                  void navigator.clipboard?.writeText(aiPlan.command)
                    .then(() => onToast?.('已复制命令'))
                    .catch(() => onToast?.('复制失败'));
                }}
              >
                复制命令
              </Button>
              <Button
                size="small"
                type="primary"
                danger={aiPlan.riskLevel !== 'low'}
                onClick={() => requestExecuteAiPlan(aiPlan)}
              >
                {aiPlan.riskLevel === 'low' ? '执行' : '授权并执行'}
              </Button>
            </Flex>
          </div>
        )}
      </div>

      <div className="server-terminal-body" ref={containerRef} />
      <div className="server-terminal-foot">
        <Typography.Text className="server-terminal-foot-text">
          凭据只在服务端使用，不会出现在页面或日志中。Ctrl+Shift+C 复制选中内容，Ctrl+Shift+V 粘贴；AI 生成的命令需预览确认后才会写入终端。
        </Typography.Text>
      </div>

      <Modal
        open={!!authPlan}
        className="server-terminal-auth-modal"
        classNames={{ root: 'server-terminal-auth-modal' }}
        title={(
          <span className="server-terminal-auth-title">
            <ExclamationCircleOutlined />
            <span>关键命令需要授权确认</span>
          </span>
        )}
        width={560}
        centered
        okText="确认授权并执行"
        cancelText="取消"
        okButtonProps={{ danger: true }}
        onOk={confirmAuthExecute}
        onCancel={() => setAuthPlan(null)}
        afterClose={() => { lastAuthPlanRef.current = null; }}
      >
        {authView && (
          <>
            <Typography.Paragraph type="secondary" className="server-terminal-auth-desc">
              该命令被判定为{RISK_TEXT[authView.riskLevel]}，确认后才会写入当前 SSH 终端执行。
            </Typography.Paragraph>
            <div className="server-terminal-auth-plan">
              <AiPlanContent plan={authView} />
            </div>
            <Typography.Paragraph type="secondary" className="server-terminal-auth-target">
              目标服务器：{info ? `${info.username}@${info.host}:${info.port}` : serverLabel}
            </Typography.Paragraph>
          </>
        )}
      </Modal>
    </div>
  );
}
