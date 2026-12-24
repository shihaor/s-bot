import { memo, useState, type ReactNode } from 'react';

/**
 * 轻量 Markdown 渲染：支持标题 / 列表 / 引用 / 代码块 / 粗体 / 斜体 /
 * 行内代码 / 链接 / 引用角标 [数字]。
 * 用 React 元素渲染（不做 dangerouslySetInnerHTML），文本由 React 自动转义，天然防 XSS。
 */

const INLINE_RE = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|~~[^~\n]+~~|\[[^\]]+\]\([^)\s]+\)|\[\d+\])/g;
const FILE_REF_SOURCE = '([A-Za-z0-9_\\u4e00-\\u9fa5][A-Za-z0-9_\\u4e00-\\u9fa5./\\\\-]*\\.[A-Za-z0-9]{1,12})(?::(\\d+)(?:-(\\d+))?|#L(\\d+)(?:-L(\\d+))?| \\((?:line|L)\\s*(\\d+)\\))';
type FileRefHandler = (file: string, line: number) => void;

function fileRefLine(m: RegExpMatchArray): number {
  return Number(m[2] ?? m[4] ?? m[6] ?? 0) || 1;
}

function fullFileRef(text: string): { file: string; line: number } | null {
  const re = new RegExp(`^${FILE_REF_SOURCE}$`);
  const m = text.match(re);
  if (!m) return null;
  return { file: m[1]!, line: fileRefLine(m) };
}

function renderPlainWithFileRefs(text: string, keyBase: string, onFileRef?: FileRefHandler): ReactNode[] {
  if (!onFileRef) return [<span key={keyBase}>{text}</span>];
  const re = new RegExp(FILE_REF_SOURCE, 'g');
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let n = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(<span key={`${keyBase}-t${n++}`}>{text.slice(last, m.index)}</span>);
    const raw = m[0];
    const before = text.slice(Math.max(0, m.index - 3), m.index);
    const next = text[m.index + raw.length] ?? '';
    // 跳过 URL 主机:端口（http://host:8080/...）这类误匹配
    if (before.endsWith('://') || next === '/') continue;
    const file = m[1]!;
    const line = fileRefLine(m);
    out.push(
      <button
        key={`${keyBase}-f${n++}`}
        type="button"
        className="md-file-ref"
        title={`在代码面板中打开 ${file} 第 ${line} 行`}
        onClick={() => onFileRef(file, line)}
      >
        {raw}
      </button>,
    );
    last = m.index + raw.length;
  }
  if (last < text.length) out.push(<span key={`${keyBase}-t${n++}`}>{text.slice(last)}</span>);
  return out;
}

function renderInline(text: string, keyBase: string, onFileRef?: FileRefHandler): ReactNode[] {
  const parts = text.split(INLINE_RE);
  return parts.map((p, i) => {
    const key = `${keyBase}-${i}`;
    if (!p) return null;
    if (/^\[\d+\]$/.test(p)) return <sup key={key} className="cite-mark">{p}</sup>;
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={key}>{p.slice(2, -2)}</strong>;
    if (/^\*[^*\n]+\*$/.test(p)) return <em key={key}>{p.slice(1, -1)}</em>;
    if (/^~~[^~\n]+~~$/.test(p)) return <del key={key}>{p.slice(2, -2)}</del>;
    if (/^`[^`]+`$/.test(p)) {
      const inner = p.slice(1, -1);
      const ref = onFileRef ? fullFileRef(inner) : null;
      if (ref && onFileRef) {
        return (
          <button
            key={key}
            type="button"
            className="md-file-ref"
            title={`在代码面板中打开 ${ref.file} 第 ${ref.line} 行`}
            onClick={() => onFileRef(ref.file, ref.line)}
          >
            {inner}
          </button>
        );
      }
      return <code key={key} className="md-code">{inner}</code>;
    }
    const link = p.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    if (link) {
      return (
        <a key={key} href={link[2]} target="_blank" rel="noreferrer noopener" className="md-link">
          {link[1]}
        </a>
      );
    }
    const refs = renderPlainWithFileRefs(p, key, onFileRef);
    return refs.length === 1 ? refs[0] : refs;
  });
}

const CODE_PREVIEW_LINES = 14;

/** 聊天里的代码块：长代码默认只渲染前 14 行，按需展开/收起，避免大代码块拖慢界面 */
function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const lines = code.split('\n');
  const long = lines.length > CODE_PREVIEW_LINES;
  const [expanded, setExpanded] = useState(!long);
  const [copied, setCopied] = useState(false);
  const shown = expanded || !long ? code : lines.slice(0, CODE_PREVIEW_LINES).join('\n');
  return (
    <div className={`md-codeblock ${long && !expanded ? 'collapsed' : ''}`}>
      <div className="md-codeblock-head">
        <span className="lang">{lang || 'code'}</span>
        <span className="lines">{lines.length} 行</span>
        {long && (
          <button
            type="button"
            className="md-codeblock-btn"
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? '收起' : `展开全部（${lines.length} 行）`}
          </button>
        )}
        <button
          type="button"
          className="md-codeblock-btn"
          onClick={() => {
            void navigator.clipboard?.writeText(code).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            }).catch(() => {});
          }}
        >
          {copied ? '已复制' : '复制'}
        </button>
      </div>
      <pre className="md-pre">
        <code>{shown}{long && !expanded ? '\n…' : ''}</code>
      </pre>
    </div>
  );
}

/** 表格分隔行：|---|---| 或 | :--- | ---: | */
function isTableSep(line: string): boolean {
  const s = line.trim();
  if (!s.includes('|')) return false;
  if (!/^[\s|:-]+$/.test(s)) return false;
  return /-{2,}/.test(s);
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

export const Markdown = memo(function Markdown({ text, onFileRef }: { text: string; onFileRef?: FileRefHandler }): ReactNode {
  const lines = text.split('\n');
  const out: ReactNode[] = [];
  let key = 0;
  let i = 0;
  let list: { ordered: boolean; items: ReactNode[] } | null = null;
  let codeLines: string[] | null = null;
  let codeLang = '';

  const flushList = () => {
    if (!list) return;
    if (list.ordered) out.push(<ol key={`ol-${key++}`}>{list.items}</ol>);
    else out.push(<ul key={`ul-${key++}`}>{list.items}</ul>);
    list = null;
  };

  const flushCode = () => {
    if (!codeLines) return;
    out.push(
      <CodeBlock key={`pre-${key++}`} code={codeLines.join('\n')} lang={codeLang} />,
    );
    codeLines = null;
    codeLang = '';
  };

  while (i < lines.length) {
    const raw = lines[i]!;
    const line = raw.trimEnd();

    // 代码块
    if (line.trim().startsWith('```')) {
      if (codeLines) {
        flushCode();
      } else {
        flushList();
        codeLines = [];
        const fenceInfo = line.trim().slice(3).trim();
        codeLang = fenceInfo.split(/\s+/)[0] || '';
      }
      i++;
      continue;
    }
    if (codeLines) {
      codeLines.push(raw);
      i++;
      continue;
    }

    // 表格（GFM：| 表头 | 下一行 |---|）
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      flushList();
      const header = splitRow(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('|')) {
        rows.push(splitRow(lines[i]!));
        i++;
      }
      const tk = key++;
      out.push(
        <div className="md-table-wrap" key={`tbl-${tk}`}>
          <table className="md-table">
            <thead>
              <tr>
                {header.map((cell, ci) => (
                  <th key={ci}>{renderInline(cell, `th${tk}-${ci}`, onFileRef)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri}>
                  {header.map((_, ci) => (
                    <td key={ci}>{renderInline(row[ci] ?? '', `td${tk}-${ri}-${ci}`, onFileRef)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // 分隔线
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushList();
      out.push(<hr key={`hr-${key++}`} className="md-hr" />);
      i++;
      continue;
    }

    // 标题
    const h = line.match(/^(#{1,6})\s+(.+)/);
    if (h) {
      flushList();
      const level = Math.min(h[1]!.length + 2, 6); // # → h3，避免聊天里标题过大
      const Tag = `h${level}` as 'h3' | 'h4' | 'h5' | 'h6';
      out.push(<Tag key={`h-${key++}`}>{renderInline(h[2]!, `h${key}`, onFileRef)}</Tag>);
      i++;
      continue;
    }

    // 引用
    if (line.startsWith('>')) {
      flushList();
      const content = line.replace(/^>\s?/, '');
      out.push(
        <blockquote key={`q-${key++}`} className="md-quote">
          {renderInline(content, `q${key}`, onFileRef)}
        </blockquote>,
      );
      i++;
      continue;
    }

    // 列表（允许缩进，避免嵌套列表被当成普通段落）
    const bullet = line.match(/^\s*[-*+]\s+(.+)/);
    const num = line.match(/^\s*\d+\.\s+(.+)/);
    if (bullet || num) {
      if (bullet) {
        if (!list || list.ordered) {
          flushList();
          list = { ordered: false, items: [] };
        }
        list.items.push(<li key={`li-${key++}`}>{renderInline(bullet[1]!, `li${key}`, onFileRef)}</li>);
      } else if (num) {
        if (!list || !list.ordered) {
          flushList();
          list = { ordered: true, items: [] };
        }
        list.items.push(<li key={`li-${key++}`}>{renderInline(num[1]!, `li${key}`, onFileRef)}</li>);
      }
      i++;
      continue;
    }

    // 空行
    if (line.trim() === '') {
      flushList();
      i++;
      continue;
    }

    // 普通段落
    flushList();
    out.push(<p key={`p-${key++}`}>{renderInline(line, `p${key}`, onFileRef)}</p>);
    i++;
  }

  flushList();
  flushCode();
  return out;
});
