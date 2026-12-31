import { Markdown } from './markdown';

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch] ?? ch));
}

const SHARE_HTML_STYLE = `
* { box-sizing: border-box; }
body { max-width: 860px; margin: 32px auto; padding: 0 20px; color: #1f2328; background: #fff; font: 14px/1.75 system-ui, -apple-system, 'Microsoft YaHei', sans-serif; }
.x-markdown { width: auto; max-width: 100%; font-size: inherit; line-height: inherit; color: inherit; white-space: normal; word-break: break-word; overflow-wrap: break-word; }
.x-markdown p { margin: 8px 0; white-space: pre-wrap; }
.x-markdown h1 { margin: 24px 0 12px; padding-bottom: 10px; font-size: 24px; line-height: 1.35; border-bottom: 1px solid #e5e7eb; }
.x-markdown h2 { margin: 28px 0 10px; font-size: 18px; line-height: 1.4; }
.x-markdown h3 { margin: 22px 0 8px; font-size: 14px; line-height: 1.5; color: #4b5563; }
.x-markdown h4, .x-markdown h5, .x-markdown h6 { margin: 18px 0 6px; font-size: 13px; line-height: 1.5; color: #4b5563; }
.x-markdown ul, .x-markdown ol { margin: 8px 0; padding-left: 22px; }
.x-markdown li { margin: 3px 0; }
.x-markdown blockquote.md-quote { margin: 8px 0; padding: 4px 12px; border-left: 3px solid #d1d5db; color: #6b7280; }
.x-markdown blockquote.md-quote p { margin: 4px 0; }
.x-markdown code { padding: 1px 5px; border-radius: 4px; background: #f3f4f6; font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace; font-size: .92em; }
.x-markdown .md-codeblock { margin: 10px 0; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; background: #f6f8fa; }
.x-markdown .md-codeblock-head { display: flex; align-items: center; gap: 8px; padding: 4px 10px; border-bottom: 1px solid #e5e7eb; background: #eef1f5; color: #6b7280; font-size: 11px; }
.x-markdown .md-codeblock-head .lines { margin-left: auto; }
.x-markdown .md-codeblock-btn { display: none; }
.x-markdown .md-pre { margin: 0; padding: 12px; overflow: auto; background: #f6f8fa; }
.x-markdown .md-pre code { padding: 0; background: transparent; font-size: 12px; line-height: 1.6; white-space: pre; }
.x-markdown .md-table-wrap { margin: 10px 0; max-width: 100%; overflow-x: auto; }
.x-markdown .md-table { border-collapse: collapse; font-size: 13px; line-height: 1.5; }
.x-markdown .md-table th, .x-markdown .md-table td { padding: 6px 10px; border: 1px solid #e5e7eb; text-align: left; vertical-align: top; }
.x-markdown .md-table th { background: #f3f4f6; font-weight: 600; }
.x-markdown .md-link { color: #2563eb; text-decoration: none; }
.x-markdown .md-link:hover { text-decoration: underline; }
.x-markdown .md-hr { margin: 18px 0; border: 0; border-top: 1px solid #e5e7eb; }
.x-markdown .md-img { display: block; max-width: 100%; height: auto; margin: 10px 0; border-radius: 6px; }
.x-markdown .md-file-ref { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .92em; color: #2563eb; background: #f3f4f6; padding: 0 4px; border-radius: 4px; }
.x-markdown input[type="checkbox"] { margin: 0 6px 0 0; vertical-align: -1px; }
.x-markdown .cite-mark { font-size: .75em; color: #2563eb; }
`;

/**
 * 导出独立 HTML：复用 XMarkdown 渲染器生成正文（关闭代码块折叠、保留 h1-h3 语义），
 * 载入仅在点击「下载 HTML」时按需加载的 react-dom/server，因此不会增加首屏包体积。
 */
export async function buildShareHtml(title: string, markdown: string): Promise<string> {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const body = renderToStaticMarkup(
    <Markdown text={markdown} headingOffset={0} collapsibleCode={false} />,
  );
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title><style>${SHARE_HTML_STYLE}</style></head><body>${body}</body></html>`;
}
