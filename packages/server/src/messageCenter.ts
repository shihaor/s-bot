import { listCenterNotices, listGitlabMessages } from './repo.js';

export type MessageSource = 'gitlab' | 'center-notice';

export interface UnifiedMessage {
  id: string;
  source: MessageSource;
  kind: string;
  title: string;
  body: string;
  summary: string;
  author: string;
  url: string;
  projectId: string;
  projectName: string;
  mrIid: number | null;
  unread: boolean;
  createdAt: number;
  pinned: boolean;
  externalId?: string;
  result?: string;
  meta?: Record<string, unknown>;
}

function summaryOf(text: string): string {
  const line = String(text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return line.length > 120 ? `${line.slice(0, 120)}…` : line;
}

/** 把不同来源的消息合并成统一列表：置顶优先，其余按时间倒序 */
export function listUnifiedMessages(source?: string, limit = 200): UnifiedMessage[] {
  const out: UnifiedMessage[] = [];

  if (!source || source === 'gitlab') {
    for (const m of listGitlabMessages(limit)) {
      out.push({
        id: m.id,
        source: 'gitlab',
        kind: m.kind,
        title: m.title,
        body: m.body,
        summary: summaryOf(m.body),
        author: String((m.meta as Record<string, unknown> | undefined)?.noteAuthor ?? m.projectName ?? ''),
        url: m.url,
        projectId: m.projectId,
        projectName: m.projectName,
        mrIid: m.mrIid,
        unread: m.unread,
        createdAt: m.createdAt,
        pinned: false,
        externalId: m.externalId,
        result: m.result,
        meta: m.meta ?? {},
      });
    }
  }

  if (!source || source === 'center-notice') {
    for (const n of listCenterNotices(limit)) {
      const stored = n.meta ?? {};
      const visibleBody = String(n.body ?? '')
        .replace(/\n?<!--\s*sbot:shared-agent:start\s*-->[\s\S]*?<!--\s*sbot:shared-agent:end\s*-->\n?/g, '')
        .replace(/\n?<!--\s*sbot:shared-plugin:start\s*-->[\s\S]*?<!--\s*sbot:shared-plugin:end\s*-->\n?/g, '')
        .trim();
      out.push({
        id: n.id,
        source: 'center-notice',
        kind: 'notice',
        title: n.title,
        body: n.body,
        summary: summaryOf(visibleBody),
        author: n.author,
        url: '',
        projectId: '',
        projectName: '',
        mrIid: null,
        unread: n.unread,
        createdAt: n.publishTime || n.createTime,
        pinned: n.top > 0,
        externalId: n.externalId,
        result: '',
        meta: {
          ...stored,
          noticeId: n.externalId,
          top: n.top,
          viewNums: n.viewNums,
          batterNums: n.batterNums,
          publishTime: n.publishTime,
          createTime: n.createTime,
          author: n.author,
        },
      });
    }
  }

  out.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.pinned && b.pinned) {
      const ta = Number((a.meta as Record<string, unknown> | undefined)?.top ?? 0);
      const tb = Number((b.meta as Record<string, unknown> | undefined)?.top ?? 0);
      if (ta !== tb) return tb - ta;
    }
    return b.createdAt - a.createdAt;
  });
  return out.slice(0, limit);
}
