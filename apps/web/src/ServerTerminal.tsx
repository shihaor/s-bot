import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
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
  onClose: () => void;
  onToast?: (msg: string) => void;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

type TerminalStatus = 'connecting' | 'connected' | 'closed' | 'error';

const STATUS_TEXT: Record<TerminalStatus, string> = {
  connecting: '连接中…',
  connected: '已连接',
  closed: '已断开',
  error: '连接失败',
};

const RISK_TEXT: Record<ServerTerminalAiPlan['riskLevel'], string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
};

/** 页面内嵌 SSH 终端：xterm.js + 服务端 ssh2 会话 */
export default function ServerTerminal({ serverId, serverLabel, onClose, onToast }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pendingInputRef = useRef('');
  const inputTimerRef = useRef<number | null>(null);
  const resizeTimerRef = useRef<number | null>(null);
  const [status, setStatus] = useState<TerminalStatus>('connecting');
  const [message, setMessage] = useState('');
  const [info, setInfo] = useState<ServerTerminalSession | null>(null);
  const [aiInstruction, setAiInstruction] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiPlan, setAiPlan] = useState<ServerTerminalAiPlan | null>(null);
  const [authPlan, setAuthPlan] = useState<ServerTerminalAiPlan | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setStatus('connecting');
    setMessage('');
    setInfo(null);
    cardRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily: 'Consolas, "Cascadia Mono", "Courier New", monospace',
      fontSize: 13,
      lineHeight: 1.2,
      scrollback: 8000,
      theme: {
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
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    terminalRef.current = term;
    fitRef.current = fit;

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
      await writeServerTerminal(serverId, sid, command + '\r');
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
    <>
      <div className="server-terminal-card" ref={cardRef}>
        <div className="server-terminal-head">
          <div className="server-terminal-title">
            <b>内嵌 SSH 终端</b>
            <span className={`server-terminal-status ${status}`}>{STATUS_TEXT[status]}</span>
          </div>
          <span className="server-terminal-target" title={target}>{target}</span>
          <button className="btn" onClick={onClose}>关闭终端</button>
        </div>
        {message && <div className={`server-terminal-msg ${status}`}>{message}</div>}
        <div className="server-terminal-ai">
          <div className="server-terminal-ai-row">
            <input
              className="input"
              value={aiInstruction}
              disabled={aiBusy || status !== 'connected'}
              placeholder="用自然语言描述要执行的命令，例如：查看磁盘占用最高的目录"
              aria-label="AI 终端指令"
              onChange={(e) => { setAiInstruction(e.target.value); setAiError(''); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  if (!aiBusy && status === 'connected' && aiInstruction.trim()) void generateAiCommand();
                }
              }}
            />
            <button
              type="button"
              className="btn primary"
              disabled={aiBusy || status !== 'connected' || !aiInstruction.trim()}
              onClick={() => void generateAiCommand()}
            >
              {aiBusy ? 'AI 生成中…' : 'AI 生成命令'}
            </button>
          </div>
          {aiError && <div className="server-terminal-ai-error">{aiError}</div>}
          {aiPlan && (
            <div className={`server-terminal-ai-plan risk-${aiPlan.riskLevel}`}>
              <div className="server-terminal-ai-plan-head">
                <span className={`server-terminal-risk ${aiPlan.riskLevel}`}>{RISK_TEXT[aiPlan.riskLevel]}</span>
                <span className="server-terminal-ai-desc">{aiPlan.explanation || 'AI 生成的命令'}</span>
              </div>
              <pre className="server-terminal-ai-cmd">{aiPlan.command}</pre>
              {aiPlan.warning && <div className="server-terminal-ai-warn">{aiPlan.warning}</div>}
              <div className="server-terminal-ai-actions">
                <button type="button" className="btn" onClick={() => setAiPlan(null)}>取消</button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    void navigator.clipboard?.writeText(aiPlan.command)
                      .then(() => onToast?.('已复制命令'))
                      .catch(() => onToast?.('复制失败'));
                  }}
                >
                  复制命令
                </button>
                <button
                  type="button"
                  className={`btn ${aiPlan.riskLevel === 'low' ? 'primary' : 'danger'}`}
                  onClick={() => requestExecuteAiPlan(aiPlan)}
                >
                  {aiPlan.riskLevel === 'low' ? '执行' : '授权并执行'}
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="server-terminal-body" ref={containerRef} />
        <div className="server-terminal-foot">凭据只在服务端使用，不会出现在页面或日志中。Ctrl+Shift+C 复制选中内容，Ctrl+Shift+V 粘贴；AI 生成的命令需预览确认后才会写入终端。</div>
      </div>

      {authPlan && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setAuthPlan(null); }}>
          <div className="sheet server-terminal-auth-sheet">
            <div className="sheet-head">
              <h3>关键命令需要授权确认</h3>
              <p>该命令被判定为{RISK_TEXT[authPlan.riskLevel]}，确认后才会写入当前 SSH 终端执行。</p>
            </div>
            <div className="sheet-body">
              <div className="server-terminal-ai-plan-head">
                <span className={`server-terminal-risk ${authPlan.riskLevel}`}>{RISK_TEXT[authPlan.riskLevel]}</span>
                <span className="server-terminal-ai-desc">{authPlan.explanation || 'AI 生成的命令'}</span>
              </div>
              <pre className="server-terminal-ai-cmd">{authPlan.command}</pre>
              {authPlan.warning && <div className="server-terminal-ai-warn">{authPlan.warning}</div>}
              <p className="sub" style={{ margin: '10px 0 0' }}>
                目标服务器：{info ? `${info.username}@${info.host}:${info.port}` : serverLabel}
              </p>
            </div>
            <div className="sheet-foot">
              <button type="button" className="btn" onClick={() => setAuthPlan(null)}>取消</button>
              <button type="button" className="btn danger" onClick={confirmAuthExecute}>确认授权并执行</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
