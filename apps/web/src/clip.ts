/**
 * 代码面板里复制代码后，粘贴到输入框时识别成「文件 12-18 行」引用。
 *
 * 剪贴板里只有纯文本，没法带自定义 MIME，所以复制时在内存里记一份：
 * 粘贴时如果内容完全一致，就转成引用参数而不是粘贴一大段代码。
 */

export interface CopiedLines {
  path: string;
  name: string;
  start: number;
  end: number;
  text: string;
  at: number;
}

let last: CopiedLines | null = null;

export function rememberCopied(value: Omit<CopiedLines, 'at'>): void {
  last = { ...value, at: Date.now() };
}

export function matchCopied(text: string): CopiedLines | null {
  if (!last) return null;
  if (Date.now() - last.at > 30 * 60 * 1000) return null;
  const a = text.replace(/\r\n/g, '\n').trim();
  const b = last.text.replace(/\r\n/g, '\n').trim();
  if (!a || !b) return null;
  return a === b ? last : null;
}
