import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button, Tooltip } from 'antd';
import { CloseOutlined } from '@ant-design/icons';
import AntdThemeProvider from './AntdThemeProvider';

export type TourAction = 'settings' | 'agents' | 'chat' | 'new-group';
export const ONBOARDING_STORAGE_KEY = 'sbot.onboarding.v1.done';

interface TourStep {
  id: string;
  icon: string;
  title: string;
  desc: string;
  tips?: string[];
  /** 需要高亮的目标元素选择器；不填则居中显示 */
  target?: string;
  /** 进入该步骤时触发的导航动作 */
  action?: TourAction;
  buttonLabel?: string;
}

const STEPS: TourStep[] = [
  {
    id: 'welcome',
    icon: '👋',
    title: '欢迎使用 S-BOT',
    desc: '花 1 分钟完成新手引导：从配置第一个模型、检查执行引擎，到创建智能体、开始对话和拉群聊，一次跑通。',
    tips: [
      '本地优先、内网可用，数据保存在本机',
      '开源免费，模型可使用你自己的 API Key 或本地模型',
    ],
    buttonLabel: '开始引导',
  },
  {
    id: 'settings',
    icon: '⚙️',
    title: '第 1 步：打开设置面板',
    desc: '点击左下角的设置齿轮。模型服务、执行引擎、浏览器插件和 Office 工具都在这里配置。',
    target: '[data-tour="nav-settings"]',
    action: 'settings',
  },
  {
    id: 'model',
    icon: '🧠',
    title: '第 2 步：添加第一个模型',
    desc: '点击「+ 添加模型」，选择厂商预设或自定义 OpenAI 兼容接口，填写 Base URL、API Key 和模型名，并设为默认；保存并关闭弹窗后点下一步。',
    tips: [
      '也可以从执行引擎导入已配置的模型，或导入内置可用模型',
      '只有在这里添加的模型，才会出现在智能体和聊天的选择里',
    ],
    target: '[data-tour="settings-add-model"]',
  },
  {
    id: 'opencode',
    icon: '⚡',
    title: '第 3 步：确认执行引擎 opencode 可用',
    desc: '查看「执行引擎」状态是否为「● 可用」。如果未找到或版本过低，按页面提示安装/切换执行引擎。',
    tips: [
      '执行引擎负责读写文件、运行命令、操作 Git，是真正「动手干活」的核心',
      '没有执行引擎时也能聊天，但智能体无法实际生成或修改文件',
    ],
    target: '[data-tour="settings-opencode"]',
  },
  {
    id: 'browser',
    icon: '🌐',
    title: '第 4 步：加载浏览器插件',
    desc: '点击「加载浏览器插件」，解压内置的 Playwright MCP + Chromium，并确认开关已打开。',
    tips: ['加载后智能体可以打开网页、点击、填表、截图，做浏览器端测试与自动化'],
    target: '[data-tour="settings-browser"]',
  },
  {
    id: 'office',
    icon: '📄',
    title: '第 5 步：加载 Office 工具插件',
    desc: '安装并启用 Office 工具，让智能体可以读取、编辑和创建 Word / PowerPoint 文档。',
    tips: ['首次安装会释放内置 Python 并创建运行环境，大约需要 1 分钟'],
    target: '[data-tour="settings-office"]',
  },
  {
    id: 'agents',
    icon: '🤖',
    title: '第 6 步：添加一个智能体',
    desc: '在智能体库点击「+ 新建智能体」，或使用「✦ 对话生成」用一句话创建 AI 同事。',
    tips: [
      '可以给人设、模型、技能、知识库和可见范围',
      '卡片底部的「🧠 记忆」可以查看它记住的对话内容',
    ],
    target: '[data-tour="agents-new"]',
    action: 'agents',
  },
  {
    id: 'chat',
    icon: '💬',
    title: '第 7 步：开始第一次对话',
    desc: '在左侧选一个智能体进入单聊，在输入框描述你的需求，智能体会思考、调用工具并交付结果。',
    tips: [
      'Enter 发送，Shift+Enter 换行',
      '输入 @ 可引用智能体或工作区文件，输入 / 打开快捷命令',
    ],
    target: '[data-tour="composer-input"]',
    action: 'chat',
  },
  {
    id: 'group',
    icon: '👥',
    title: '第 8 步：拉一个群聊',
    desc: '点击消息列表右上角的「+」发起群聊，把多个智能体和真人拉进来一起讨论、评审和拆任务。',
    tips: [
      '支持聊天逻辑图工作流、自由讨论、@ 指定成员、@ 真人拍板',
      '也可以把左侧智能体或同事拖进群聊',
    ],
    target: '[data-tour="new-group"]',
    action: 'chat',
  },
  {
    id: 'done',
    icon: '🎉',
    title: '准备就绪，开始使用 S-BOT！',
    desc: '你已完成模型配置、执行引擎检查、插件加载、创建智能体、对话和群聊协作的引导。',
    tips: [
      '之后可随时点击标题栏的 🧭 按钮重新查看引导',
      '遇到问题可点击标题栏的「?」查看使用手册',
    ],
    buttonLabel: '开始使用',
  },
];

interface Rect {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function sameRect(a: Rect | null, b: Rect): boolean {
  return !!a && Math.abs(a.top - b.top) < 0.5 && Math.abs(a.left - b.left) < 0.5
    && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;
}

export function OnboardingTour({
  onNavigate,
  onClose,
}: {
  onNavigate: (action: TourAction) => void;
  onClose: () => void;
}) {
  const [idx, setIdx] = useState(0);
  const step = STEPS[idx]!;
  const total = STEPS.length;
  const [rect, setRect] = useState<Rect | null>(null);
  const [tipH, setTipH] = useState(200);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef(onNavigate);
  navRef.current = onNavigate;
  const stepRef = useRef<HTMLDivElement | null>(null);

  // 进入步骤时触发导航动作（打开设置 / 智能体 / 聊天）
  useEffect(() => {
    if (step.action) navRef.current(step.action);
  }, [idx, step.action]);

  // 定位高亮目标并跟随滚动/窗口变化
  useEffect(() => {
    setRect(null);
    const target = step.target;
    if (!target) return;
    let cancelled = false;
    let scrolled = false;
    const measure = () => {
      if (cancelled) return;
      const el = document.querySelector<HTMLElement>(target);
      if (!el) {
        setRect((prev) => (prev ? null : prev));
        return;
      }
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      const next: Rect = { top: r.top, left: r.left, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
      setRect((prev) => (sameRect(prev, next) ? prev : next));
    };
    const tryFind = () => {
      if (cancelled) return;
      const el = document.querySelector<HTMLElement>(target);
      if (!el) return;
      if (!scrolled) {
        scrolled = true;
        try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' }); } catch { el.scrollIntoView(); }
      }
      measure();
    };
    const first = window.setTimeout(tryFind, 140);
    const poll = window.setInterval(tryFind, 250);
    const onMove = () => measure();
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      cancelled = true;
      window.clearTimeout(first);
      window.clearInterval(poll);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [idx, step.target]);

  // 测量提示卡高度，用于智能定位
  useLayoutEffect(() => {
    const h = tipRef.current?.offsetHeight ?? 0;
    if (h > 0 && Math.abs(h - tipH) > 2) setTipH(h);
  }, [idx, rect, tipH]);

  // 键盘：Esc 关闭，← → 切换步骤；在输入框里或打开了弹窗时不抢占按键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      const modalOpen = !!document.querySelector('.overlay');
      if (e.key === 'Escape') {
        if (!modalOpen && !typing) { e.preventDefault(); onClose(); }
        return;
      }
      if (typing) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); setIdx((i) => Math.min(total - 1, i + 1)); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); setIdx((i) => Math.max(0, i - 1)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, total]);

  const tipPos = useMemo(() => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const W = Math.min(370, vw - 24);
    const H = Math.max(120, tipH);
    const pad = 12;
    const gap = 14;
    if (!rect) {
      return { left: clamp(vw / 2 - W / 2, pad, vw - W - pad), top: clamp(vh / 2 - H / 2, pad, vh - H - pad), width: W };
    }
    const topCenter = clamp(rect.top + rect.height / 2 - H / 2, pad, vh - H - pad);
    const leftCenter = clamp(rect.left + rect.width / 2 - W / 2, pad, vw - W - pad);
    if (rect.right + gap + W + pad <= vw) return { left: rect.right + gap, top: topCenter, width: W };
    if (rect.left - gap - W - pad >= 0) return { left: rect.left - gap - W, top: topCenter, width: W };
    if (rect.bottom + gap + H + pad <= vh) return { left: leftCenter, top: rect.bottom + gap, width: W };
    if (rect.top - gap - H - pad >= 0) return { left: leftCenter, top: rect.top - gap - H, width: W };
    return { left: clamp(vw - W - pad, pad, vw - W - pad), top: clamp(vh - H - pad, pad, vh - H - pad), width: W };
  }, [rect, tipH]);

  const isLast = idx === total - 1;
  const finish = () => {
    try { localStorage.setItem(ONBOARDING_STORAGE_KEY, '1'); } catch { /* ignore */ }
    onClose();
  };
  const next = () => {
    if (isLast) finish();
    else setIdx((i) => Math.min(total - 1, i + 1));
  };
  const prev = () => setIdx((i) => Math.max(0, i - 1));

  const spot = rect ? {
    top: Math.max(0, rect.top - 4),
    left: Math.max(0, rect.left - 4),
    width: rect.width + 8,
    height: rect.height + 8,
  } : null;

  return createPortal(
    <AntdThemeProvider>
    <div className="tour-root" role="dialog" aria-label="新手引导">
      {!rect && <div className="tour-dim" />}
      {spot && (
        <div
          className="tour-spot"
          style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }}
        />
      )}
      <div
        className={`tour-tip ${rect ? '' : 'centered'}`}
        ref={tipRef}
        style={{ left: tipPos.left, top: tipPos.top, width: tipPos.width }}
      >
        <div className="tour-tip-head">
          <span className="tour-tip-icon">{step.icon}</span>
          <div>
            <b>{step.title}</b>
            <span>步骤 {idx + 1} / {total}</span>
          </div>
          <Tooltip title="关闭引导">
            <Button type="text" size="small" className="tour-close" aria-label="关闭引导" icon={<CloseOutlined />} onClick={finish} />
          </Tooltip>
        </div>
        <p className="tour-tip-desc">{step.desc}</p>
        {!!step.tips?.length && (
          <ul className="tour-tip-tips">
            {step.tips.map((t) => <li key={t}>{t}</li>)}
          </ul>
        )}
        <div className="tour-tip-foot">
          <div className="tour-dots">
            {STEPS.map((s, i) => (
              <Tooltip key={s.id} title={s.title}>
                <Button
                  type={i === idx ? 'primary' : 'text'}
                  shape="circle"
                  size="small"
                  className={`tour-dot ${i === idx ? 'on' : ''}`}
                  aria-label={s.title}
                  onClick={() => setIdx(i)}
                />
              </Tooltip>
            ))}
          </div>
          <div className="tour-btns">
            {idx > 0 && <Button onClick={prev}>上一步</Button>}
            {!isLast && <Button type="text" className="tour-skip" onClick={finish}>跳过引导</Button>}
            <Button type="primary" onClick={next}>{step.buttonLabel ?? (isLast ? '开始使用' : '下一步')}</Button>
          </div>
        </div>
      </div>
    </div>
    </AntdThemeProvider>,
    document.body,
  );
}
