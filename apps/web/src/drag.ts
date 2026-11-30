export type MemberPayload = {
  kind: 'agent' | 'human';
  id: string;
  name: string;
};

export const MEMBER_MIME = 'application/x-sbot-member';

export function setMemberDrag(
  e: { dataTransfer: DataTransfer },
  payload: MemberPayload,
): void {
  e.dataTransfer.setData(MEMBER_MIME, JSON.stringify(payload));
  // 兼容只读 text/plain 的旧代码路径
  e.dataTransfer.setData('text/plain', payload.id);
  e.dataTransfer.effectAllowed = 'copy';
}

export function hasMemberDrag(e: { dataTransfer: DataTransfer }): boolean {
  try {
    return Array.from(e.dataTransfer.types || []).includes(MEMBER_MIME);
  } catch {
    return false;
  }
}

export function readMemberDrag(e: { dataTransfer: DataTransfer }): MemberPayload | null {
  try {
    const raw = e.dataTransfer.getData(MEMBER_MIME);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<MemberPayload>;
      if ((parsed.kind === 'agent' || parsed.kind === 'human') && typeof parsed.id === 'string') {
        return { kind: parsed.kind, id: parsed.id, name: String(parsed.name ?? '') };
      }
    }
  } catch {
    /* ignore */
  }
  const id = e.dataTransfer.getData('text/plain');
  return id ? { kind: 'agent', id, name: '' } : null;
}

/** 代码面板里的文件拖到输入框时用的 MIME */
export const FILE_REF_MIME = 'application/x-sbot-file';

export function setFileDrag(e: { dataTransfer: DataTransfer }, file: { path: string; name: string; size?: number }): void {
  e.dataTransfer.setData(FILE_REF_MIME, JSON.stringify(file));
  e.dataTransfer.setData('text/plain', file.path);
  e.dataTransfer.effectAllowed = 'copy';
}

export function hasFileDrag(e: { dataTransfer: DataTransfer }): boolean {
  try {
    return Array.from(e.dataTransfer.types || []).includes(FILE_REF_MIME);
  } catch {
    return false;
  }
}

export function readFileDrag(e: { dataTransfer: DataTransfer }): { path: string; name: string; size?: number } | null {
  try {
    const raw = e.dataTransfer.getData(FILE_REF_MIME);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { path?: string; name?: string; size?: number };
    if (!parsed.path) return null;
    return { path: String(parsed.path), name: String(parsed.name ?? ''), size: parsed.size };
  } catch {
    return null;
  }
}

/** 从系统拖进来的是不是文件夹（Electron 里能拿到绝对路径） */
export function isDirectoryDrag(e: { dataTransfer: DataTransfer }): boolean {
  try {
    const items = e.dataTransfer.items;
    if (!items || items.length === 0) return false;
    const first = items[0];
    if (!first || first.kind !== 'file') return false;
    const entry = (first as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.();
    if (entry) return entry.isDirectory === true;
    return false;
  } catch {
    return false;
  }
}

/** 从拖放事件里取本地绝对路径（Electron 的 webUtils 优先） */
export function droppedPath(e: { dataTransfer: DataTransfer }): string {
  const file = e.dataTransfer.files?.[0];
  if (!file) return '';
  const api = (window as unknown as { sbot?: { getPathForFile?: (f: File) => string } }).sbot;
  const fromBridge = api?.getPathForFile?.(file) ?? '';
  return String(fromBridge || (file as File & { path?: string }).path || '');
}
