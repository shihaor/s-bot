import { createContext, memo, useContext, useMemo, useState, type ReactNode } from 'react';
import XMarkdown, { type XMarkdownProps } from '@ant-design/x-markdown';
import { Button } from 'antd';

/**
 * 全局 Markdown 渲染适配层：基于 @ant-design/x-markdown（marked + DOMPurify）。
 * 沿用原有 <Markdown text onFileRef /> 接口，并在其上保留：
 * - 文件行号引用（file:12 / file#L12 / (line 12) / 行内代码）可点击
 * - 引用角标 [1]
 * - 代码块长文折叠 / 复制
 * - 标题降级、表格、引用、分隔线、链接等原有类名，兼容现有样式
 * 原始 HTML 一律按纯文本显示（escapeRawHtml），与旧渲染器行为一致。
 */

type FileRefHandler = (file: string, line: number) => void;

interface MarkdownCtxValue {
  onFileRef?: FileRefHandler;
  headingOffset: number;
  collapsibleCode: boolean;
}

const MarkdownContext = createContext<MarkdownCtxValue>({ headingOffset: 2, collapsibleCode: true });

const FILE_REF_SOURCE = '([A-Za-z0-9_\\u4e00-\\u9fa5][A-Za-z0-9_\\u4e00-\\u9fa5./\\\\-]*\\.[A-Za-z0-9]{1,12})(?::(\\d+)(?:-(\\d+))?|#L(\\d+)(?:-L(\\d+))?| \\((?:line|L)\\s*(\\d+)\\))';
const FILE_REF_G = new RegExp(FILE_REF_SOURCE, 'g');
const FILE_REF_ANCHORED = new RegExp(`^${FILE_REF_SOURCE}`);
const FILE_REF_FULL = new RegExp(`^${FILE_REF_SOURCE}$`);
const CITATION_SOURCE = '\\[(\\d+)\\](?!\\(|\\[)';
const CITATION_G = new RegExp(CITATION_SOURCE, 'g');
const CITATION_ANCHORED = new RegExp(`^${CITATION_SOURCE}`);

function fileRefLine(m: RegExpMatchArray): number {
  return Number(m[2] ?? m[4] ?? m[6] ?? 0) || 1;
}

function escapeAttr(s: string): string {
  return String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] ?? ch));
}

/** 渲染成受控锚点，由下方 Anchor 组件在点击时转成打开代码面板的回调 */
function fileRefAnchor(file: string, line: number, label: string): string {
  return `<a class="md-file-ref" href="#" data-md-file="${escapeAttr(file)}" data-md-line="${line}">${escapeAttr(label)}</a>`;
}

function findFileRefStart(src: string): number | undefined {
  FILE_REF_G.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FILE_REF_G.exec(src)) !== null) {
    const before = src.slice(Math.max(0, m.index - 3), m.index);
    const next = src[m.index + m[0].length] ?? '';
    // 跳过 URL 主机:端口 这类误匹配
    if (before.endsWith('://') || next === '/') continue;
    return m.index;
  }
  return undefined;
}

function findCitationStart(src: string): number | undefined {
  CITATION_G.lastIndex = 0;
  const m = CITATION_G.exec(src);
  return m ? m.index : undefined;
}

type MarkdownConfig = NonNullable<XMarkdownProps['config']>;

const markdownConfig: MarkdownConfig = {
  extensions: [
    {
      name: 'sbotFileRef',
      level: 'inline',
      start(src: string) {
        return findFileRefStart(src);
      },
      tokenizer(src: string) {
        const m = FILE_REF_ANCHORED.exec(src);
        if (!m) return undefined;
        const next = src[m[0].length] ?? '';
        if (next === '/') return undefined;
        return {
          type: 'sbotFileRef',
          raw: m[0],
          file: m[1]!,
          line: fileRefLine(m),
          label: m[0],
        };
      },
      renderer(token: any) {
        return fileRefAnchor(String(token.file), Number(token.line) || 1, String(token.label ?? ''));
      },
    },
    {
      name: 'sbotCitation',
      level: 'inline',
      start(src: string) {
        return findCitationStart(src);
      },
      tokenizer(src: string) {
        const m = CITATION_ANCHORED.exec(src);
        if (!m) return undefined;
        return { type: 'sbotCitation', raw: m[0], num: m[1]! };
      },
      renderer(token: any) {
        return `<sup class="cite-mark">[${String(token.num ?? '')}]</sup>`;
      },
    },
  ],
  renderer: {
    codespan(token: any) {
      // token.text 已由 marked 做过 HTML 转义；整段行内代码是文件引用时转为可点击引用
      const m = FILE_REF_FULL.exec(token.text ?? '');
      if (m) return fileRefAnchor(m[1]!, fileRefLine(m), m[0]);
      return `<code>${token.text ?? ''}</code>`;
    },
  },
} as MarkdownConfig;

const DOMPURIFY_CONFIG = {
  // 原始 HTML 已由 escapeRawHtml 转成文本；这里再做一层兜底收窄
  FORBID_TAGS: ['style', 'script', 'iframe', 'form', 'button', 'textarea', 'select', 'option', 'object', 'embed', 'link', 'meta', 'base'],
  FORBID_ATTR: ['style'],
};

/** 流式 Markdown 基础配置：开启增量分段与未闭合语法补全，关闭打字机/淡入/自带尾部光标（沿用各场景自己的光标与滚动逻辑） */
const STREAMING_BASE_OPTIONS = {
  incremental: true,
  incompleteMarkdown: 'complete' as const,
  typewriter: false,
  enableAnimation: false,
};

function textFromChildren(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map((n) => textFromChildren(n)).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return textFromChildren((node as { props?: { children?: ReactNode } }).props?.children);
  }
  return '';
}

const CODE_PREVIEW_LINES = 14;

/** 聊天里的代码块：长代码默认只渲染前 14 行，按需展开/收起，避免大代码块拖慢界面 */
function CodeBlock({ code, lang, collapsible = true }: { code: string; lang?: string; collapsible?: boolean }) {
  const lines = code.split('\n');
  const long = collapsible && lines.length > CODE_PREVIEW_LINES;
  const [expanded, setExpanded] = useState(!long);
  const [copied, setCopied] = useState(false);
  const shown = expanded || !long ? code : lines.slice(0, CODE_PREVIEW_LINES).join('\n');
  return (
    <div className={`md-codeblock ${long && !expanded ? 'collapsed' : ''}`}>
      <div className="md-codeblock-head">
        <span className="lang">{lang || 'code'}</span>
        <span className="lines">{lines.length} 行</span>
        {long && (
          <Button
            type="text"
            size="small"
            className="md-codeblock-btn"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起' : `展开全部（${lines.length} 行）`}
          </Button>
        )}
        <Button
          type="text"
          size="small"
          className="md-codeblock-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }).catch(() => {});
          }}
        >
          {copied ? '已复制' : '复制'}
        </Button>
      </div>
      <pre className="md-pre">
        <code>{shown}{long && !expanded ? '\n…' : ''}</code>
      </pre>
    </div>
  );
}

function Pre({ children }: { children?: ReactNode }) {
  // 代码块由 Code 组件直接渲染成 CodeBlock，这里不再套一层 <pre>
  return <>{children}</>;
}

function Code({ block, lang, children, className }: {
  block?: boolean;
  lang?: string;
  children?: ReactNode;
  className?: string;
}) {
  const { collapsibleCode } = useContext(MarkdownContext);
  if (block) {
    const code = textFromChildren(children).replace(/\r?\n$/, '');
    return <CodeBlock code={code} lang={String(lang ?? '').split(/\s+/)[0] || undefined} collapsible={collapsibleCode} />;
  }
  return <code className={className ? `md-code ${className}` : 'md-code'}>{children}</code>;
}

function Anchor({ href, title, children, className, domNode, ...rest }: {
  href?: string;
  title?: string;
  children?: ReactNode;
  className?: string;
  domNode?: unknown;
  [key: string]: unknown;
}) {
  const ctx = useContext(MarkdownContext);
  const attribs = ((domNode as { attribs?: Record<string, string> } | undefined)?.attribs) ?? {};
  const dataFile = (rest['data-md-file'] as string | undefined) ?? attribs['data-md-file'];
  const dataLine = (rest['data-md-line'] as string | undefined) ?? attribs['data-md-line'];
  if (dataFile) {
    const label = textFromChildren(children);
    const file = String(dataFile);
    const line = Number(dataLine) || 1;
    if (!ctx.onFileRef) return <span>{label}</span>;
    return (
      <Button
        type="link"
        size="small"
        className="md-file-ref"
        title={`在代码面板中打开 ${file} 第 ${line} 行`}
        onClick={() => ctx.onFileRef?.(file, line)}
      >
        {label}
      </Button>
    );
  }
  const cls = ['md-link', className].filter(Boolean).join(' ');
  return <a href={href} title={title} target="_blank" rel="noreferrer noopener" className={cls}>{children}</a>;
}

function Blockquote({ children }: { children?: ReactNode }) {
  return <blockquote className="md-quote">{children}</blockquote>;
}

function Table({ children }: { children?: ReactNode }) {
  return <div className="md-table-wrap"><table className="md-table">{children}</table></div>;
}

function Hr() {
  return <hr className="md-hr" />;
}

function Heading({ domNode, children }: { domNode?: unknown; children?: ReactNode }) {
  const { headingOffset } = useContext(MarkdownContext);
  const raw = String((domNode as { name?: string } | undefined)?.name ?? 'h3').toLowerCase();
  const depth = Number(raw.slice(1)) || 3;
  const level = Math.min(Math.max(depth + headingOffset, 1), 6);
  const Tag = `h${level}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  return <Tag>{children}</Tag>;
}

function Image({ src, alt }: { src?: string; alt?: string }) {
  if (!src) return null;
  return <img src={src} alt={alt ?? ''} className="md-img" loading="lazy" />;
}

// 保持引用稳定，避免每次渲染都让 XMarkdown 重新挂载自定义组件
const COMPONENTS = {
  a: Anchor,
  pre: Pre,
  code: Code,
  blockquote: Blockquote,
  table: Table,
  hr: Hr,
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  img: Image,
} as NonNullable<XMarkdownProps['components']>;

interface MarkdownProps {
  text: string;
  onFileRef?: FileRefHandler;
  /** 标题降级级数：默认 # → h3（和旧渲染器一致），使用手册传 1 保留 # → h2，导出 HTML 传 0 保留 h1-h3 */
  headingOffset?: number;
  /** 代码块是否启用 14 行折叠；静态导出 HTML 时传 false，确保内容不被折叠 */
  collapsibleCode?: boolean;
  /** 透传 @ant-design/x-markdown 的流式渲染配置；不传则按最终态一次性渲染 */
  streaming?: XMarkdownProps['streaming'];
}

export const Markdown = memo(function Markdown({ text, onFileRef, headingOffset = 2, collapsibleCode = true, streaming }: MarkdownProps): ReactNode {
  const ctx = useMemo<MarkdownCtxValue>(
    () => ({ onFileRef, headingOffset, collapsibleCode }),
    [onFileRef, headingOffset, collapsibleCode],
  );
  return (
    <MarkdownContext.Provider value={ctx}>
      <XMarkdown
        content={text}
        className="md-root"
        components={COMPONENTS}
        config={markdownConfig}
        streaming={streaming}
        escapeRawHtml
        disableDefaultStyles
        dompurifyConfig={DOMPURIFY_CONFIG}
      />
    </MarkdownContext.Provider>
  );
});

/**
 * 流式 Markdown 封装：按 Ant Design X 推荐用 useMemo 固定 streaming 配置对象，
 * 并让 hasNextChunk 跟随真实流式状态（流结束后置 false 才会刷新缓存并完成渲染）。
 */
export const StreamingMarkdown = memo(function StreamingMarkdown({ text, hasNextChunk = true, ...rest }: Omit<MarkdownProps, 'streaming'> & { hasNextChunk?: boolean }): ReactNode {
  const streaming = useMemo<NonNullable<XMarkdownProps['streaming']>>(
    () => ({ ...STREAMING_BASE_OPTIONS, hasNextChunk }),
    [hasNextChunk],
  );
  return <Markdown text={text} streaming={streaming} {...rest} />;
});
