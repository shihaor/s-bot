import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Folder, type FolderTreeData } from '@ant-design/x';
import { Button, Checkbox, Dropdown, Empty, Input, Segmented, Spin, Tooltip } from 'antd';
import { BranchesOutlined, CodeOutlined, CopyOutlined, DownOutlined, FolderOpenOutlined, FormOutlined, LinkOutlined, SearchOutlined, UpOutlined } from '@ant-design/icons';
import type { Message } from '@sbot/shared';
import type * as Monaco from 'monaco-editor';
import AntdThemeProvider from './AntdThemeProvider';
import { fetchGitFileDiff, fetchGitStatus, fetchWorkspaceChanges, fetchWorkspaceDir, fetchWorkspaceFile, fetchWorkspaceSearch, revealFile, statPath, type GitFileDiff, type GitStatus, type WorkspaceChanges, type WorkspaceEntry, type WorkspaceFile } from './api';
import { setFileDrag } from './drag';
import { languageOf, monacoTheme } from './codeLang';
import { rememberCopied } from './clip';
import { LogoLoading } from './LogoLoading';

const GitPanel = lazy(() => import('./GitPanel').then((m) => ({ default: m.GitPanel })));

/** Monaco 动态加载：只有真正切到 Monaco/文件视图时才下载 editor 包与 worker */
let monacoLoader: Promise<typeof import('./monacoSetup')> | null = null;
function loadMonaco() {
  monacoLoader ??= import('./monacoSetup');
  return monacoLoader;
}

/**
 * 右侧「代码」页签：本次编码进度 + 工作区文件树 + 只读 Monaco 编辑器（文件 / 改动两种视图）。
 * 智能体在改文件时自动跟随打开，改动行由 Monaco 的 diff 视图高亮。
 */

interface ToolStep {
  id: string;
  name: string;
  detail?: string;
  file?: string | null;
  status: 'running' | 'ok' | 'failed';
}

function collectSteps(messages: Message[]): ToolStep[] {
  const out: ToolStep[] = [];
  for (const m of messages) {
    if (!Array.isArray(m.parts)) continue;
    for (const p of m.parts as Array<Record<string, unknown>>) {
      if (!p || p.type !== 'tool') continue;
      out.push({
        id: String(p.toolId ?? p.id ?? `${m.id}_${out.length}`),
        name: String(p.name ?? 'tool'),
        detail: p.detail ? String(p.detail) : undefined,
        file: p.file ? String(p.file) : null,
        status: (p.status as ToolStep['status']) ?? 'ok',
      });
    }
  }
  return out;
}

const isFileTool = (name: string) => /write|edit|patch|create|append|multiedit|replace/i.test(name);

function stepLabel(s: ToolStep): string {
  if (s.name && s.name !== 'execute' && s.name !== 'tool') return s.name;
  const d = (s.detail ?? '').split('\n').find((l) => l.trim());
  return d ? d.trim().slice(0, 42) : (s.name || 'tool');
}

function shortPath(p: string): string {
  const parts = p.split('/');
  return parts.length > 2 ? `${parts[parts.length - 2]}/${parts[parts.length - 1]}` : p;
}

/** 把工具里出现的文件路径转成工作区相对路径（绝对路径必须在工作区内） */
function toWorkspaceRel(raw: string, root: string): string | null {
  const p = String(raw ?? '').replace(/\\/g, '/').trim();
  if (!p) return null;
  const rootN = root.replace(/\\/g, '/').replace(/\/+$/, '');
  if (rootN && p.toLowerCase().startsWith(`${rootN.toLowerCase()}/`)) return p.slice(rootN.length + 1);
  if (/^[a-zA-Z]:\//.test(p) || p.startsWith('/')) return null;
  return p.replace(/^\.?\//, '') || null;
}

/** 轮询结果去重：内容没变就不更新 state，避免整个面板每 4 秒无意义重绘、闪烁 */
function entriesKey(list: WorkspaceEntry[]): string {
  return list.map((e) => `${e.path}:${e.type}:${e.size ?? 0}:${e.mtime ?? 0}`).join('|');
}
function changesKey(c: WorkspaceChanges): string {
  return `${c.git}|${c.notice ?? ''}|${c.added}|${c.removed}|${c.files.map((f) => `${f.path}:${f.status}:${f.added}:${f.removed}:${f.mtime ?? 0}`).join(';')}`;
}
/** 增量更新 Monaco 模型：只替换变化的区间，保留滚动位置/选区，避免整文件 setValue 造成闪烁 */
function applyModelText(model: Monaco.editor.ITextModel, next: string, RangeCtor: typeof Monaco.Range): void {
  const prev = model.getValue();
  if (prev === next) return;
  const minLen = Math.min(prev.length, next.length);
  let start = 0;
  while (start < minLen && prev.charCodeAt(start) === next.charCodeAt(start)) start++;
  let endPrev = prev.length;
  let endNext = next.length;
  while (endPrev > start && endNext > start && prev.charCodeAt(endPrev - 1) === next.charCodeAt(endNext - 1)) {
    endPrev--;
    endNext--;
  }
  // 大文件整块变化时直接 setValue，避免构造超大 edit
  if ((endPrev - start > 100_000 || endNext - start > 100_000) && prev.length > 50_000) {
    model.setValue(next);
    return;
  }
  const startPos = model.getPositionAt(start);
  const endPos = model.getPositionAt(endPrev);
  model.pushEditOperations([], [{
    range: new RangeCtor(startPos.lineNumber, startPos.column, endPos.lineNumber, endPos.column),
    text: next.slice(start, endNext),
  }], () => null);
}

function lightHunksEqual(a: GitFileDiff['hunks'], b: GitFileDiff['hunks']): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.header !== y.header || x.lines.length !== y.lines.length) return false;
    for (let j = 0; j < x.lines.length; j++) {
      const xl = x.lines[j];
      const yl = y.lines[j];
      if (!xl || !yl || xl.type !== yl.type || xl.text !== yl.text) return false;
    }
  }
  return true;
}

export const CodePanel = memo(function CodePanel({
  conversationId,
  messages,
  running,
  visible = true,
  onRef,
  onPickFolder,
  onOpenExternal,
  hintPath,
  onRefLines,
  hintLine,
  hintAt,
  onOpenGitLab,
}: {
  conversationId: string;
  messages: Message[];
  running: boolean;
  /** 面板是否可见（隐藏时停止轮询与自动跟随，避免后台消耗） */
  visible?: boolean;
  /** 每次外部跳转/智能体改文件都会递增，保证同一个文件再次改动也能重新定位刷新 */
  hintAt?: number;
  onRef?: (path: string, name: string, size?: number) => void;
  onPickFolder?: () => void;
  /** 输入/粘贴的路径不在工作区里：交给外层决定（通常是绑定该目录） */
  onOpenExternal?: (path: string) => void;
  /** 绑定后要自动打开的文件（绝对路径） */
  hintPath?: string;
  /** 自动打开文件后要定位的行号（审查报告跳转用） */
  hintLine?: number;
  /** 把选中的代码行引用到输入框 */
  onRefLines?: (ref: { path: string; name: string; start: number; end: number; text: string }) => void;
  /** 去 GitLab 消息页（本地 remote 匹配到已绑定仓库时） */
  onOpenGitLab?: () => void;
}) {
  const [dirCache, setDirCache] = useState<Record<string, WorkspaceEntry[]>>({});
  const [dirTrunc, setDirTrunc] = useState<Record<string, boolean>>({});
  /** 每个目录默认只挂载前 200 项，大仓库可点击加载更多，避免一次渲染几千行 DOM */
  const [dirRenderLimit, setDirRenderLimit] = useState<Record<string, number>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loadingDir, setLoadingDir] = useState<Set<string>>(new Set());
  const [searchHits, setSearchHits] = useState<WorkspaceEntry[] | null>(null);
  const [searchTrunc, setSearchTrunc] = useState(false);
  const [searchBusy, setSearchBusy] = useState(false);
  const [changes, setChanges] = useState<WorkspaceChanges | null>(null);
  const [root, setRoot] = useState('');
  const [path, setPath] = useState<string | null>(null);
  const [file, setFile] = useState<WorkspaceFile | null>(null);
  const [mode, setMode] = useState<'diff' | 'file'>('diff');
  /** 默认用轻量 diff 渲染（不加载 Monaco），需要完整 diff/选中引用时再切 Monaco */
  const [lightDiff, setLightDiff] = useState(true);
  const [lightHunks, setLightHunks] = useState<GitFileDiff['hunks']>([]);
  const [lightNotice, setLightNotice] = useState('');
  const [lightLoading, setLightLoading] = useState(false);
  const [follow, setFollow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== 'light');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [gotoText, setGotoText] = useState('');
  const [selLines, setSelLines] = useState<{ start: number; end: number } | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitOpen, setGitOpen] = useState(false);
  /** 文件目录宽度（可拖动调整，持久化到本地） */
  const [treeWidth, setTreeWidth] = useState<number>(() => {
    try {
      const n = Number(localStorage.getItem('sbot.codeTreeWidth'));
      return Number.isFinite(n) && n >= 110 ? n : 170;
    } catch { return 170; }
  });
  const treeWidthRef = useRef(treeWidth);
  const [treeResizing, setTreeResizing] = useState(false);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  /** 拖动文件目录右边缘调整宽度（110px ~ 面板宽度的 60%，最多 560px） */
  function startTreeResize(e: { preventDefault: () => void; clientX: number }) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeWidthRef.current;
    const bodyW = bodyRef.current?.clientWidth ?? 800;
    const maxW = Math.max(140, Math.min(560, Math.floor(bodyW * 0.6)));
    setTreeResizing(true);
    const move = (ev: PointerEvent) => {
      const next = Math.max(110, Math.min(maxW, Math.round(startW + ev.clientX - startX)));
      treeWidthRef.current = next;
      setTreeWidth(next);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      setTreeResizing(false);
      try { localStorage.setItem('sbot.codeTreeWidth', String(treeWidthRef.current)); } catch { /* ignore */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }

  const hostRef = useRef<HTMLDivElement | null>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | Monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<Monaco.editor.ITextModel[]>([]);
  const monacoRef = useRef<{ editor: typeof Monaco.editor; Range: typeof Monaco.Range } | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);
  const treeBusy = useRef(false);
  const dirCacheRef = useRef<Record<string, WorkspaceEntry[]>>({});
  const expandedRef = useRef<Set<string>>(new Set());
  const dirBusyRef = useRef<Set<string>>(new Set());
  const searchSeqRef = useRef(0);
  const lastFollowed = useRef<string | null>(null);
  const lastFollowMtime = useRef<number>(0);
  const lastRevealed = useRef<string | null>(null);
  const pendingJumpRef = useRef<{ path: string; line: number } | null>(null);
  const fileRef = useRef<WorkspaceFile | null>(null);
  /** 轻量 diff 上一次加载的文件：同一文件刷新时保留旧内容，避免每次轮询都闪一下「正在读取改动…」 */
  const lightPathRef = useRef('');
  const pathRef = useRef<string | null>(path);
  pathRef.current = path;
  const lastChangesKeyRef = useRef('');
  const lastDirKeyRef = useRef<Record<string, string>>({});

  const steps = useMemo(() => collectSteps(messages), [messages]);
  const changedMap = useMemo(() => {
    const m = new Map<string, { added: number; removed: number; status: string }>();
    for (const f of changes?.files ?? []) m.set(f.path, { added: f.added, removed: f.removed, status: f.status });
    return m;
  }, [changes]);
  /** 当前文件在改动列表里的签名：只有这个文件真的变了才重新拉 diff，别的文件变动不打断当前视图 */
  const currentChangeSig = useMemo(() => {
    const f = changes?.files.find((x) => x.path === path);
    return f ? `${f.status}|${f.added}|${f.removed}|${f.mtime ?? 0}` : '';
  }, [changes, path]);

  /* ---------- 数据 ---------- */
  const loadGit = useCallback(async () => {
    try {
      setGitStatus(await fetchGitStatus(conversationId));
    } catch {
      setGitStatus(null);
    }
  }, [conversationId]);

  /** 按需读取某一层目录（懒加载文件树） */
  const loadDir = useCallback(async (dir: string) => {
    if (dirBusyRef.current.has(dir)) return;
    if (dirCacheRef.current[dir]) return;
    dirBusyRef.current.add(dir);
    setLoadingDir((prev) => new Set(prev).add(dir));
    try {
      const r = await fetchWorkspaceDir(conversationId, dir);
      dirCacheRef.current = { ...dirCacheRef.current, [dir]: r.entries };
      lastDirKeyRef.current[dir] = entriesKey(r.entries);
      setDirCache({ ...dirCacheRef.current });
      setDirTrunc((prev) => ({ ...prev, [dir]: r.truncated }));
      if (dir === '') setRoot(r.dir);
      setError(null);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      dirBusyRef.current.delete(dir);
      setLoadingDir((prev) => {
        const next = new Set(prev);
        next.delete(dir);
        return next;
      });
    }
  }, [conversationId]);

  /** 刷新根目录、改动列表，以及当前已展开的目录（轮询 / 手动刷新用） */
  const loadTree = useCallback(async () => {
    if (treeBusy.current) return;
    treeBusy.current = true;
    try {
      const dirs = Array.from(new Set(['', ...Array.from(expandedRef.current)]));
      const [ch, ...results] = await Promise.all([
        fetchWorkspaceChanges(conversationId).catch(() => null),
        ...dirs.map((d) => fetchWorkspaceDir(conversationId, d).catch(() => null)),
      ]);
      // 内容没变就不更新 state：避免每 4 秒整块重绘导致 diff/文件列表闪烁
      if (ch) {
        const key = changesKey(ch);
        if (key !== lastChangesKeyRef.current) {
          lastChangesKeyRef.current = key;
          setChanges(ch);
        }
      }
      let newRoot = '';
      let dirsChanged = false;
      const nextTrunc: Record<string, boolean> = {};
      results.forEach((r, i) => {
        if (!r) return;
        const d = dirs[i]!;
        const key = entriesKey(r.entries);
        if (lastDirKeyRef.current[d] !== key) {
          lastDirKeyRef.current[d] = key;
          dirCacheRef.current = { ...dirCacheRef.current, [d]: r.entries };
          dirsChanged = true;
        }
        nextTrunc[d] = r.truncated;
        if (d === '') newRoot = r.dir;
      });
      if (dirsChanged) setDirCache({ ...dirCacheRef.current });
      setDirTrunc((prev) => {
        let changed = false;
        for (const [d, v] of Object.entries(nextTrunc)) {
          if (prev[d] !== v) { changed = true; break; }
        }
        return changed ? { ...prev, ...nextTrunc } : prev;
      });
      if (newRoot) {
        setRoot(newRoot);
        setError(null);
      }
      // 没选文件时自动挑一个改动过的文件
      setPath((prev) => {
        if (prev) return prev;
        const chFiles = ch?.files ?? [];
        const firstChanged = chFiles.find((f) => f.status !== 'deleted')?.path;
        if (firstChanged) return firstChanged;
        return (dirCacheRef.current[''] ?? []).find((e) => e.type === 'file')?.path ?? null;
      });
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      treeBusy.current = false;
      setLoading(false);
    }
  }, [conversationId]);

  /** 确保某个文件路径的所有上级目录都已加载并展开 */
  const ensurePathVisible = useCallback(async (filePath: string) => {
    const parts = filePath.split('/');
    if (parts.length < 2) return;
    const chain: string[] = [];
    for (let i = 1; i < parts.length; i++) chain.push(parts.slice(0, i).join('/'));
    for (const d of chain) {
      if (!dirCacheRef.current[d]) await loadDir(d);
    }
    const next = new Set(expandedRef.current);
    let changed = false;
    for (const d of chain) {
      if (!next.has(d)) {
        next.add(d);
        changed = true;
      }
    }
    if (changed) {
      expandedRef.current = next;
      setExpanded(next);
    }
  }, [loadDir]);

  const loadFile = useCallback(async (p: string) => {
    try {
      const f = await fetchWorkspaceFile(conversationId, p);
      setFile(f);
      setError(null);
    } catch (e) {
      setFile(null);
      setError(String((e as Error).message ?? e));
    }
  }, [conversationId]);

  useEffect(() => {
    dirCacheRef.current = {};
    expandedRef.current = new Set();
    dirBusyRef.current = new Set();
    lastDirKeyRef.current = {};
    lastChangesKeyRef.current = '';
    lightPathRef.current = '';
    setLightHunks([]);
    setLightNotice('');
    setLightLoading(false);
    setDirRenderLimit({});
    setDirCache({});
    setDirTrunc({});
    setExpanded(new Set());
    setLoadingDir(new Set());
    setSearchHits(null);
    setSearchTrunc(false);
    setSearchBusy(false);
    setChanges(null);
    setPath(null);
    setFile(null);
    setError(null);
    setGitStatus(null);
    setGitOpen(false);
    setGotoText('');
    lastFollowed.current = null;
    lastFollowMtime.current = 0;
    lastRevealed.current = null;
    void loadTree();
    void loadGit();
  }, [conversationId, loadTree, loadGit]);

  // Git 状态降频到 30 秒且面板隐藏/窗口不可见时不刷新，避免频繁 spawn git 拖慢低配电脑
  useEffect(() => {
    if (!visible) return;
    const tick = () => {
      if (document.hidden) return;
      void loadGit();
    };
    const timer = window.setInterval(tick, 30000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [visible, loadGit]);

  // 从目录切回代码页签时刷新一次，并重新布局编辑器
  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => {
      try { editorRef.current?.layout(); } catch { /* ignore */ }
      void loadTree();
      void loadGit();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [visible, loadTree, loadGit]);

  // 复制编辑器里的代码 → 记住文件名和行号，粘贴到输入框时转成引用
  useEffect(() => {
    fileRef.current = file;
  }, [file]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onCopy = () => {
      const ed = editorRef.current;
      const f = fileRef.current;
      if (!ed || !f) return;
      const target = mode === 'diff'
        ? (ed as Monaco.editor.IStandaloneDiffEditor).getModifiedEditor()
        : (ed as Monaco.editor.IStandaloneCodeEditor);
      const sel = target.getSelection();
      const model = target.getModel();
      if (!sel || !model || sel.isEmpty()) return;
      const text = model.getValueInRange(sel);
      if (!text.trim()) return;
      rememberCopied({
        path: f.path,
        name: f.path.split('/').pop() ?? f.path,
        start: sel.startLineNumber,
        end: sel.endLineNumber,
        text,
      });
    };
    host.addEventListener('copy', onCopy);
    return () => host.removeEventListener('copy', onCopy);
  }, [mode]);

  // 绑定目录 / 外部跳转（审查报告文件:行号）时自动打开指定文件；带行号时打开「文件」视图并定位高亮该行
  useEffect(() => {
    if (!hintPath || !root) return;
    const rootN = root.replace(/\\/g, '/').replace(/\/+$/, '');
    const p = hintPath.replace(/\\/g, '/');
    if (!p.toLowerCase().startsWith(rootN.toLowerCase() + '/')) return;
    const rel = p.slice(rootN.length + 1);
    setFollow(false);
    setMode(hintLine ? 'file' : 'diff');
    if (hintLine) pendingJumpRef.current = { path: rel, line: hintLine };
    // 同一个文件又被改了：原地刷新内容，不重新整块加载
    if (pathRef.current === rel) void loadFile(rel);
    setPath(rel);
  }, [hintPath, hintLine, hintAt, root, loadFile]);

  useEffect(() => {
    if (!path) {
      setFile(null);
      return;
    }
    void loadFile(path);
  }, [path, loadFile]);

  // 轻量 diff：只拉服务端计算好的 hunk，不在主线程加载 Monaco / 计算大文件 diff。
  // 同一文件刷新时保留旧内容、有新数据再原地替换，避免每次轮询都闪成「正在读取改动…」。
  useEffect(() => {
    if (!visible || mode !== 'diff' || !lightDiff || !path || !root) return;
    let cancelled = false;
    const sameFile = lightPathRef.current === path;
    lightPathRef.current = path;
    // 切文件/文件刷新都保留上一帧差异内容，等新结果回来原地替换，避免中间闪一下空白或「正在读取改动…」
    if (!sameFile) setLightNotice('');
    setLightLoading(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          let d = await fetchGitFileDiff(conversationId, path, 'unstaged');
          if (!d.hunks?.length) {
            const c = await fetchGitFileDiff(conversationId, path, 'cached').catch(() => null);
            if (c?.hunks?.length) d = c;
          }
          if (cancelled) return;
          const next = d.hunks ?? [];
          setLightHunks((prev) => (lightHunksEqual(prev, next) ? prev : next));
          setLightNotice(d.binary ? '二进制文件，无法预览差异' : (d.notice ?? d.error ?? ''));
        } catch (e) {
          if (cancelled) return;
          setLightHunks([]);
          setLightNotice(String((e as Error)?.message ?? e));
        } finally {
          if (!cancelled) setLightLoading(false);
        }
      })();
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [visible, mode, lightDiff, path, conversationId, root, currentChangeSig]);

  useEffect(() => {
    if (mode === 'diff' && lightDiff) setSelLines(null);
  }, [mode, lightDiff]);

  // 运行中低频刷新文件树/改动（4 秒）；空闲时只保留 15 秒兜底，隐藏时完全停止
  useEffect(() => {
    if (!visible) return;
    const tick = () => {
      if (document.hidden) return;
      void loadTree();
    };
    const timer = window.setInterval(tick, running ? 4000 : 15000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [visible, running, loadTree]);

  // 跑完刷新一次
  useEffect(() => {
    if (running) return;
    void loadTree();
  }, [running, loadTree]);

  // 智能体刚改完文件（workspace.changed）立刻刷新改动列表/当前 diff，不等 4 秒轮询；
  // 150ms 内的连续改动合并成一次请求
  useEffect(() => {
    if (!hintAt || !visible) return;
    const timer = window.setTimeout(() => { void loadTree(); }, 150);
    return () => window.clearTimeout(timer);
  }, [hintAt, visible, loadTree]);

  /* ---------- 跟随最新编辑 ---------- */

  useEffect(() => {
    if (!visible || !follow) return;
    // 主信号：改动文件里 mtime 最新的那个（懒加载文件树没有完整 entries，直接用 changes 里的 mtime）
    let newest: { path: string; mtime: number } | null = null;
    for (const f of changes?.files ?? []) {
      if (!f.mtime || f.status === 'deleted') continue;
      if (!newest || f.mtime > newest.mtime) newest = { path: f.path, mtime: f.mtime };
    }
    if (newest && newest.mtime > lastFollowMtime.current) {
      lastFollowMtime.current = newest.mtime;
      if (newest.path !== path) {
        setMode('diff');
        setPath(newest.path);
      }
      return;
    }
    // 次信号：工具事件里带了文件路径
    for (let i = steps.length - 1; i >= 0; i--) {
      const s = steps[i]!;
      if (!s.file || !isFileTool(s.name)) continue;
      if (lastFollowed.current === s.id) break;
      lastFollowed.current = s.id;
      const rel = toWorkspaceRel(s.file, root);
      let target = rel;
      if (target) {
        const chMatch = (changes?.files ?? []).find((f) => f.path === target || f.path.endsWith(`/${target}`));
        if (chMatch) target = chMatch.path;
        else if (!/^[a-zA-Z]:/.test(s.file) && !s.file.startsWith('/')) {
          const rootFiles = dirCacheRef.current[''] ?? [];
          const m = rootFiles.find((e) => e.type === 'file' && (e.path === target || target!.endsWith(`/${e.path}`)));
          if (m) target = m.path;
        }
      }
      if (target) {
        setMode('diff');
        setPath(target);
        void ensurePathVisible(target);
      }
      break;
    }
  }, [visible, steps, changes, follow, path, root, ensurePathVisible]);

  /* ---------- 主题 ---------- */

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(root.dataset.theme !== 'light');
    const obs = new MutationObserver(update);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  /* ---------- Monaco ---------- */

  // 只在「改动/文件」切换时重建编辑器，内容变化走 setValue，不闪；轻量 diff 模式不创建 Monaco
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (mode === 'diff' && lightDiff) return;
    const common = {
      readOnly: true,
      domReadOnly: true,
      automaticLayout: false,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 12,
      lineHeight: 18,
      renderLineHighlight: 'none' as const,
      wordWrap: 'off' as const,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      padding: { top: 8 },
      contextmenu: false,
      // 低配电脑上关闭高开销特性，减少 tokenization / 布局计算
      folding: false,
      codeLens: false,
      colorDecorators: false,
      links: false,
      matchBrackets: 'never' as const,
      occurrencesHighlight: 'off' as const,
      selectionHighlight: false,
      bracketPairColorization: { enabled: false },
      stickyScroll: { enabled: false },
      smoothScrolling: false,
      renderWhitespace: 'none' as const,
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      parameterHints: { enabled: false },
      largeFileOptimizations: true,
    };

    let disposed = false;
    let ed: Monaco.editor.IStandaloneCodeEditor | Monaco.editor.IStandaloneDiffEditor | null = null;
    let sub: Monaco.IDisposable | null = null;
    let layoutRaf: number | null = null;
    let ro: ResizeObserver | null = null;
    const onResize = () => {
      if (layoutRaf != null) return;
      layoutRaf = window.requestAnimationFrame(() => {
        layoutRaf = null;
        try { ed?.layout(); } catch { /* ignore */ }
      });
    };

    void loadMonaco().then((mod) => {
      if (disposed) return;
      const monaco = mod.default;
      monacoRef.current = { editor: monaco.editor, Range: monaco.Range };
      if (mode === 'diff') {
        const diff = monaco.editor.createDiffEditor(host, {
          ...common,
          renderSideBySide: false,
          hideOriginalLineNumbers: true,
          enableSplitViewResizing: false,
          ignoreTrimWhitespace: false,
          renderOverviewRuler: false,
        } as Monaco.editor.IDiffEditorConstructionOptions);
        const original = monaco.editor.createModel('', 'plaintext');
        const modified = monaco.editor.createModel('', 'plaintext');
        modelsRef.current = [original, modified];
        diff.setModel({ original, modified });
        ed = diff;
      } else {
        modelsRef.current = [];
        ed = monaco.editor.create(host, { ...common, value: '', language: 'plaintext' });
      }
      editorRef.current = ed;
      monaco.editor.setTheme(monacoTheme(dark));
      setEditorVersion((v) => v + 1);

      const readSelection = () => {
        if (!ed) return;
        const target = mode === 'diff' ? (ed as Monaco.editor.IStandaloneDiffEditor).getModifiedEditor() : (ed as Monaco.editor.IStandaloneCodeEditor);
        const sel = target.getSelection();
        const value = sel && !sel.isEmpty() ? { start: sel.startLineNumber, end: sel.endLineNumber } : null;
        setSelLines((prev) => (prev?.start === value?.start && prev?.end === value?.end ? prev : value));
      };
      sub = (mode === 'diff' ? (ed as Monaco.editor.IStandaloneDiffEditor).getModifiedEditor() : (ed as Monaco.editor.IStandaloneCodeEditor))
        .onDidChangeCursorSelection(readSelection);

      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(onResize);
        ro.observe(host);
      }
      window.addEventListener('resize', onResize);
    }).catch(() => { /* Monaco 加载失败时保持占位 */ });

    return () => {
      disposed = true;
      sub?.dispose();
      if (layoutRaf != null) cancelAnimationFrame(layoutRaf);
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      ed?.dispose();
      editorRef.current = null;
      for (const m of modelsRef.current) m.dispose();
      modelsRef.current = [];
    };
    // dark 变化只需要换主题，不重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, lightDiff]);

  // 内容更新
  useEffect(() => {
    const ed = editorRef.current;
    const m = monacoRef.current;
    if (!ed || !file || !m) return;
    // 超大文件降级为纯文本，避免语法高亮 tokenization 卡住界面
    const tooLarge = (file.text?.length ?? 0) > 200_000 || (file.original?.length ?? 0) > 200_000;
    const lang = tooLarge ? 'plaintext' : languageOf(file.path);
    if (mode === 'diff') {
      const [original, modified] = modelsRef.current;
      if (!original || !modified) return;
      if (original.getLanguageId() !== lang) m.editor.setModelLanguage(original, lang);
      if (modified.getLanguageId() !== lang) m.editor.setModelLanguage(modified, lang);
      applyModelText(original, file.original ?? '', m.Range);
      applyModelText(modified, file.text, m.Range);
      if (lastRevealed.current !== file.path) {
        lastRevealed.current = file.path;
        const a = (file.original ?? '').split('\n');
        const b = file.text.split('\n');
        let first = 0;
        const n = Math.min(a.length, b.length);
        while (first < n && a[first] === b[first]) first++;
        window.setTimeout(() => {
          try { (ed as Monaco.editor.IStandaloneDiffEditor).revealLineInCenter(first + 1); } catch { /* ignore */ }
        }, 60);
      }
    } else {
      const code = ed as Monaco.editor.IStandaloneCodeEditor;
      const model = code.getModel();
      if (!model) return;
      if (model.getLanguageId() !== lang) m.editor.setModelLanguage(model, lang);
      applyModelText(model, file.text, m.Range);
      const jump = pendingJumpRef.current?.path === file.path ? pendingJumpRef.current : null;
      if (jump) {
        pendingJumpRef.current = null;
        lastRevealed.current = file.path;
        const line = Math.max(1, Math.min(model.getLineCount(), jump.line));
        window.setTimeout(() => {
          try {
            code.revealLineInCenter(line);
            code.setPosition({ lineNumber: line, column: 1 });
            code.focus();
            const dec = code.createDecorationsCollection([{
              range: new m.Range(line, 1, line, 1),
              options: { isWholeLine: true, className: 'code-line-hl' },
            }]);
            window.setTimeout(() => { try { dec.clear(); } catch { /* ignore */ } }, 3000);
          } catch { /* ignore */ }
        }, 80);
      } else if (lastRevealed.current !== file.path) {
        lastRevealed.current = file.path;
        code.revealLineInCenter(1);
      }
    }
  }, [file, mode, editorVersion]);

  // 主题
  useEffect(() => {
    monacoRef.current?.editor.setTheme(monacoTheme(dark));
  }, [dark, editorVersion]);

  /* ---------- 渲染 ---------- */

  // 按文件名/路径搜索：交给服务端递归过滤，避免一次渲染整棵树
  useEffect(() => {
    const q = query.trim();
    const seq = ++searchSeqRef.current;
    if (!q) {
      setSearchHits(null);
      setSearchTrunc(false);
      setSearchBusy(false);
      return;
    }
    setSearchBusy(true);
    const timer = window.setTimeout(() => {
      void fetchWorkspaceSearch(conversationId, q)
        .then((r) => {
          if (seq !== searchSeqRef.current) return;
          setSearchHits(r.entries);
          setSearchTrunc(r.truncated);
        })
        .catch((e) => { if (seq === searchSeqRef.current) setError(String((e as Error).message ?? e)); })
        .finally(() => { if (seq === searchSeqRef.current) setSearchBusy(false); });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [query, conversationId]);

  const changedFiles = useMemo(
    () => [...(changes?.files ?? [])].sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0)),
    [changes],
  );
  const changedDirSet = useMemo(() => {
    const set = new Set<string>();
    for (const f of changes?.files ?? []) {
      const parts = f.path.split('/');
      for (let i = 1; i < parts.length; i++) set.add(parts.slice(0, i).join('/'));
    }
    return set;
  }, [changes]);
  const loadedFileCount = useMemo(
    () => Object.values(dirCache).reduce((n, list) => n + list.filter((e) => e.type === 'file').length, 0),
    [dirCache],
  );

  /** 输入路径后打开：工作区内的目录展开定位、文件直接打开；工作区外交给外层绑定 */
  const doGoto = async () => {
    const raw = gotoText.trim();
    if (!raw) return;
    const v = raw.replace(/\\/g, '/');
    const rootN = root.replace(/\\/g, '/').replace(/\/+$/, '');
    const lower = v.toLowerCase();
    const isAbs = /^[a-zA-Z]:\//.test(v) || v.startsWith('/');
    let rel: string | null;
    if (isAbs) {
      if (lower === rootN.toLowerCase()) rel = '';
      else if (lower.startsWith(`${rootN.toLowerCase()}/`)) rel = v.slice(rootN.length + 1);
      else rel = null;
    } else {
      rel = v.replace(/^\.\//, '').replace(/^\/+/, '');
    }
    if (rel === null) {
      setGotoText('');
      onOpenExternal?.(v);
      return;
    }
    const clean = rel.replace(/\/+$/, '');
    setGotoText('');
    if (!clean) {
      if (!dirCacheRef.current['']) await loadDir('');
      return;
    }
    const st = await statPath(absPath(clean)).catch(() => null);
    if (!st?.exists) {
      setError(`路径不存在：${raw}`);
      return;
    }
    if (st.isDir) {
      const chain = clean.split('/').map((_, i, arr) => arr.slice(0, i + 1).join('/'));
      for (const d of chain) {
        if (!dirCacheRef.current[d]) await loadDir(d);
      }
      const next = new Set(expandedRef.current);
      for (const d of chain) next.add(d);
      expandedRef.current = next;
      setExpanded(next);
      window.setTimeout(() => {
        const el = treeRef.current?.querySelector(`[data-dir="${clean.replace(/"/g, '\\"')}"]`);
        el?.scrollIntoView({ block: 'nearest' });
      }, 80);
      return;
    }
    setMode('diff');
    setPath(clean);
    void ensurePathVisible(clean);
  };

  /** 把当前选中的代码行引用到输入框（和复制粘贴等价，但不用经过剪贴板） */
  const refSelectedLines = () => {
    const ed = editorRef.current;
    const f = fileRef.current;
    if (!ed || !f || !onRefLines) return;
    const target = mode === 'diff'
      ? (ed as Monaco.editor.IStandaloneDiffEditor).getModifiedEditor()
      : (ed as Monaco.editor.IStandaloneCodeEditor);
    const sel = target.getSelection();
    const model = target.getModel();
    if (!sel || !model || sel.isEmpty()) return;
    const text = model.getValueInRange(sel);
    const ref = {
      path: f.path,
      name: f.path.split('/').pop() ?? f.path,
      start: sel.startLineNumber,
      end: sel.endLineNumber,
      text,
    };
    rememberCopied(ref);
    onRefLines(ref);
  };

  const absPath = (rel: string) => {
    const sep = root.includes('\\') ? '\\' : '/';
    return `${root.replace(/[\\/]+$/, '')}${sep}${rel.split('/').join(sep)}`;
  };

  const toggleDir = (p: string) => {
    const next = new Set(expandedRef.current);
    if (next.has(p)) {
      next.delete(p);
    } else {
      next.add(p);
      if (!dirCacheRef.current[p]) void loadDir(p);
    }
    expandedRef.current = next;
    setExpanded(next);
  };

  // 打开文件时按需展开它的上级目录（懒加载）
  useEffect(() => {
    if (!path) return;
    void ensurePathVisible(path);
  }, [path, ensurePathVisible]);

  // 当前文件所在行滚动到可见区域
  useEffect(() => {
    if (!path) return;
    const timer = window.setTimeout(() => {
      const el = treeRef.current?.querySelector('.code-file-row.on');
      el?.scrollIntoView({ block: 'nearest' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [path, dirCache, expanded]);

  const renderFileRow = (n: WorkspaceEntry, depth: number, fullPath = false) => {
    const ch = changedMap.get(n.path);
    const name = n.path.split('/').pop() ?? n.name;
    const menuItems = [
      { key: 'reveal', icon: <FolderOpenOutlined />, label: '在电脑上打开位置' },
      { key: 'copy', icon: <CopyOutlined />, label: '复制完整路径' },
      ...(onRef ? [{ key: 'ref', icon: <LinkOutlined />, label: '引用到会话' }] : []),
    ];
    return (
      <Dropdown
        key={`f:${n.path}`}
        trigger={['contextMenu']}
        menu={{
          items: menuItems,
          onClick: ({ key, domEvent }) => {
            domEvent.stopPropagation();
            if (key === 'reveal') {
              void revealFile(absPath(n.path));
            } else if (key === 'copy') {
              void navigator.clipboard.writeText(absPath(n.path)).catch(() => { /* ignore */ });
            } else if (key === 'ref') {
              onRef?.(absPath(n.path), name, n.size);
            }
          },
        }}
      >
        <Button
          type="text"
          size="small"
          className={`code-file-row ${path === n.path ? 'on' : ''} ${ch ? ch.status : ''}`}
          style={{ padding: `3px 6px 3px ${6 + depth * 11 + 12}px`, height: 'auto', minHeight: 0, lineHeight: 1.45, fontSize: 10.5 }}
          title={`${n.path}\n左键预览 · 右键更多 · 可拖到输入框引用`}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = 'copy';
            setFileDrag(e, { path: absPath(n.path), name, size: n.size });
          }}
          onClick={() => setPath(n.path)}
        >
          <span className="p">{fullPath ? n.path : name}</span>
          {ch && (ch.status === 'added' ? <span className="s a">A</span> : ch.status === 'deleted' ? <span className="s d">D</span> : <span className="s m">M</span>)}
        </Button>
      </Dropdown>
    );
  };

  /** 按需渲染某一层目录：只渲染已加载的当前层，点开目录再加载下一层 */
  const renderDir = (dirPath: string, depth: number): React.ReactNode => {
    const list = [...(dirCache[dirPath] ?? [])].sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      if (a.type === 'dir') {
        const ca = changedDirSet.has(a.path) ? 0 : 1;
        const cb = changedDirSet.has(b.path) ? 0 : 1;
        if (ca !== cb) return ca - cb;
      }
      if (a.type === 'file') {
        const ca = changedMap.has(a.path) ? 0 : 1;
        const cb = changedMap.has(b.path) ? 0 : 1;
        if (ca !== cb) return ca - cb;
      }
      return a.name.localeCompare(b.name);
    });
    if (!list.length) {
      return loadingDir.has(dirPath) ? (
        <div className="code-tree-loading" style={{ paddingLeft: 10 + depth * 11, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Spin size="small" />
          <span>正在读取…</span>
        </div>
      ) : null;
    }
    const limit = dirRenderLimit[dirPath] ?? 200;
    const shown = list.slice(0, limit);
    const nodes: ReactNode[] = shown.map((n) => {
      if (n.type === 'dir') {
        const open = expanded.has(n.path);
        const loading = loadingDir.has(n.path);
        return (
          <div key={`d:${n.path}`} className="code-dir">
            <Button
              type="text"
              size="small"
              className="code-dir-row"
              data-dir={n.path}
              style={{ padding: `2px 6px 2px ${4 + depth * 11}px`, height: 'auto', minHeight: 0, lineHeight: 1.45, fontSize: 10.5 }}
              title={n.path}
              onClick={() => toggleDir(n.path)}
            >
              <span className="caret">{loading ? '…' : open ? '▾' : '▸'}</span>
              <span className="nm">{n.name}</span>
              {changedDirSet.has(n.path) && <span className="code-dir-chg" title="目录内有改动文件">●</span>}
            </Button>
            {open && renderDir(n.path, depth + 1)}
          </div>
        );
      }
      return renderFileRow(n, depth);
    });
    if (list.length > shown.length) {
      nodes.push(
        <Button
          key={`more:${dirPath}`}
          type="link"
          size="small"
          className="code-tree-more"
          icon={<DownOutlined />}
          style={{ width: '100%', height: 'auto', justifyContent: 'flex-start', padding: `5px 8px 5px ${10 + depth * 11}px`, fontSize: 11.5 }}
          onClick={() => setDirRenderLimit((prev) => ({ ...prev, [dirPath]: limit + 200 }))}
        >
          还有 {list.length - shown.length} 项，点击加载更多
        </Button>,
      );
    }
    return nodes;
  };

  /** Ant Design X Folder 目录树：由已加载的目录缓存构建，未展开目录保留占位节点支持懒加载 */
  const folderTreeData = useMemo<FolderTreeData[]>(() => {
    const sortEntries = (list: WorkspaceEntry[]) => [...list].sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      if (a.type === 'dir') {
        const ca = changedDirSet.has(a.path) ? 0 : 1;
        const cb = changedDirSet.has(b.path) ? 0 : 1;
        if (ca !== cb) return ca - cb;
      }
      if (a.type === 'file') {
        const ca = changedMap.has(a.path) ? 0 : 1;
        const cb = changedMap.has(b.path) ? 0 : 1;
        if (ca !== cb) return ca - cb;
      }
      return a.name.localeCompare(b.name);
    });
    const build = (dirPath: string, depth: number): FolderTreeData[] => {
      const list = sortEntries(dirCache[dirPath] ?? []);
      const limit = dirRenderLimit[dirPath] ?? 200;
      const shown = list.slice(0, limit);
      const nodes: FolderTreeData[] = [];
      for (const n of shown) {
        const name = n.path.split('/').pop() ?? n.name;
        if (n.type === 'dir') {
          const loaded = !!dirCache[n.path];
          const children = loaded ? build(n.path, depth + 1) : [];
          nodes.push({
            title: (
              <span className="code-folder-title">
                <span className="nm">{name}</span>
                {changedDirSet.has(n.path) && <i className="code-dir-chg" title="目录内有改动文件" />}
              </span>
            ),
            path: name,
            children: loaded && children.length > 0
              ? children
              : [{ title: <span className="code-folder-placeholder">{loadingDir.has(n.path) ? '正在读取…' : (loaded ? '空目录' : '展开加载…')}</span>, path: '__placeholder__' }],
          });
        } else {
          const ch = changedMap.get(n.path);
          nodes.push({
            title: (
              <span className="code-folder-title">
                <span className="nm">{name}</span>
                {ch && <span className={`code-chg-mini ${ch.status}`}>{ch.status === 'added' ? 'A' : ch.status === 'deleted' ? 'D' : 'M'}</span>}
              </span>
            ),
            path: name,
          });
        }
      }
      if (list.length > shown.length) {
        nodes.push({
          title: (
            <Button
              type="link"
              size="small"
              className="code-tree-more"
              onClick={(e) => {
                e.stopPropagation();
                setDirRenderLimit((prev) => ({ ...prev, [dirPath]: limit + 200 }));
              }}
            >
              还有 {list.length - shown.length} 项，点击加载更多
            </Button>
          ),
          path: '__more__',
        });
      }
      return nodes;
    };
    return build('', 0);
  }, [dirCache, changedDirSet, changedMap, loadingDir, dirRenderLimit]);

  const folderSearchTreeData = useMemo<FolderTreeData[]>(() => (
    (searchHits ?? []).map((f) => ({
      title: (
        <span className="code-folder-title">
          <span className="nm">{f.path}</span>
          {changedMap.get(f.path) && <span className={`code-chg-mini ${changedMap.get(f.path)!.status}`}>{changedMap.get(f.path)!.status === 'added' ? 'A' : changedMap.get(f.path)!.status === 'deleted' ? 'D' : 'M'}</span>}
        </span>
      ),
      path: f.path,
    }))
  ), [searchHits, changedMap]);

  const onFolderExpandedChange = (keys: string[]) => {
    const next = new Set(keys);
    expandedRef.current = next;
    setExpanded(next);
    for (const key of keys) {
      if (key && !dirCacheRef.current[key] && !dirBusyRef.current.has(key)) void loadDir(key);
    }
  };

  const onFolderSelectedFile = (file: { path: string[]; title?: FolderTreeData['title']; content?: string }) => {
    const full = file.path.join('/');
    if (!full || full.includes('__placeholder__') || full.includes('__more__')) return;
    setPath(full);
  };

  const folderContextMenu = (node: FolderTreeData, key: string) => {
    if (!key || key.includes('__placeholder__') || key.includes('__more__')) return [];
    const name = key.split('/').pop() ?? key;
    return [
      {
        key: 'reveal',
        icon: <FolderOpenOutlined />,
        label: '在电脑上打开位置',
        onClick: () => void revealFile(absPath(key)),
      },
      {
        key: 'copy',
        icon: <CopyOutlined />,
        label: '复制完整路径',
        onClick: () => { void navigator.clipboard.writeText(absPath(key)).catch(() => { /* ignore */ }); },
      },
      ...(onRef ? [{
        key: 'ref',
        icon: <LinkOutlined />,
        label: '引用到会话',
        onClick: () => onRef(absPath(key), name, 0),
      }] : []),
    ];
  };

  const current = steps[steps.length - 1];
  const changedCount = changes?.files.length ?? 0;
  const busy = running || (messages.length > 0 && messages[messages.length - 1]!.status === 'streaming');

  return (
    <AntdThemeProvider>
    <div className="code-panel">
      <div className="code-progress">
        <span className={`cp-dot ${busy ? 'on' : ''}`} />
        <span className="cp-title">{busy ? '编码中' : '本次编码'}</span>
        <span className="cp-now" title={current ? `${current.name}${current.detail ? ` · ${current.detail}` : ''}` : ''}>
          {current ? (current.file ? `${stepLabel(current)} · ${shortPath(current.file.replace(/\\/g, '/'))}` : stepLabel(current)) : '暂无步骤'}
        </span>
        <span className="cp-stat">
          {changedCount > 0 && <><b className="add">+{changes?.added ?? 0}</b> <b className="del">−{changes?.removed ?? 0}</b></>}
          {changedCount > 0 ? ` · ${changedCount} 文件` : ''}
        </span>
        {gitStatus?.isGit && (
          <Tooltip
            title={(
              <span style={{ whiteSpace: 'pre-line' }}>
                {`${gitStatus.branch}${gitStatus.upstream ? ` → ${gitStatus.upstream}` : ''} · ↑${gitStatus.ahead} ↓${gitStatus.behind} · ${gitStatus.dirty} 个未提交改动\n点击打开 Git 面板`}
              </span>
            )}
          >
            <Button
              size="small"
              className={`cp-git-badge ${gitStatus.dirty > 0 ? 'dirty' : ''}`}
              icon={<BranchesOutlined />}
              onMouseEnter={() => { void import('./GitPanel'); }}
              onFocus={() => { void import('./GitPanel'); }}
              onClick={() => setGitOpen(true)}
            >
              {gitStatus.branch}
              {gitStatus.ahead > 0 ? ` ↑${gitStatus.ahead}` : ''}
              {gitStatus.behind > 0 ? ` ↓${gitStatus.behind}` : ''}
              {gitStatus.dirty > 0 ? ` · ${gitStatus.dirty}` : ''}
            </Button>
          </Tooltip>
        )}
        <Tooltip title={stepsOpen ? '收起执行步骤' : '展开执行步骤'}>
          <Button
            type="text"
            size="small"
            className="cp-toggle"
            icon={stepsOpen ? <UpOutlined /> : <DownOutlined />}
            onClick={() => setStepsOpen((v) => !v)}
          >
            {stepsOpen ? '收起' : '步骤'}
          </Button>
        </Tooltip>
      </div>
      {stepsOpen && (
        <div className="cp-steps">
          {steps.length === 0 ? (
            <div className="cp-empty">
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有执行步骤" style={{ margin: 0 }} />
            </div>
          ) : steps.slice(-40).map((s, i) => (
            <Tooltip key={`${s.id}_${i}`} title={s.detail || s.name}>
              <Button
                type="text"
                size="small"
                className={`cp-step ${s.status}`}
                style={{ height: 'auto', padding: '3px 6px', justifyContent: 'flex-start', textAlign: 'left' }}
                onClick={() => {
                  if (!s.file) return;
                  let target = toWorkspaceRel(s.file, root);
                  if (!target) return;
                  const chMatch = (changes?.files ?? []).find((f) => f.path === target || f.path.endsWith(`/${target}`));
                  if (chMatch) target = chMatch.path;
                  setMode('diff');
                  setPath(target);
                  setFollow(false);
                  void ensurePathVisible(target);
                }}
              >
                <span className="dot" />
                <span className="n">{stepLabel(s)}</span>
                {s.file && <span className="f">{shortPath(s.file.replace(/\\/g, '/'))}</span>}
              </Button>
            </Tooltip>
          ))}
        </div>
      )}

      <div
        className={`code-body${treeResizing ? ' resizing' : ''}`}
        ref={bodyRef}
        style={{ '--code-tree-w': `${treeWidth}px` } as CSSProperties}
      >
        <div className="code-tree">
          <div className="code-tree-head" title={root}>
            <span>文件</span>
            <span className="n" title="已加载的文件数；目录按需加载">
              {query.trim() ? (searchHits?.length ?? 0) : loadedFileCount}
            </span>
            {onPickFolder && (
              <Tooltip title="换一个代码目录">
                <Button
                  type="text"
                  size="small"
                  className="code-pick"
                  icon={<FolderOpenOutlined />}
                  onClick={onPickFolder}
                >
                  切换
                </Button>
              </Tooltip>
            )}
          </div>
          <Input
            className="code-search"
            size="small"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchBusy ? '搜索中…' : '过滤文件（按名称/路径搜索）'}
            prefix={<SearchOutlined />}
            allowClear
          />
          <div className="code-goto">
            <Input
              size="small"
              value={gotoText}
              onChange={(e) => setGotoText(e.target.value)}
              onPressEnter={(e) => {
                e.preventDefault();
                void doGoto();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setGotoText('');
              }}
              placeholder="输入文件 / 文件夹路径，回车打开"
              title="支持相对路径（src/main.py）或绝对路径"
            />
          </div>
                    <div className="code-tree-list code-folder-list" ref={treeRef}>
            {query.trim() ? (
              searchBusy && !searchHits ? (
                <div className="cp-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  <Spin size="small" />
                  <span>正在搜索…</span>
                </div>
              ) : (searchHits?.length ?? 0) === 0 ? (
                <div className="cp-empty">
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的文件" style={{ margin: 0 }} />
                </div>
              ) : (
                <Folder
                  className="code-folder"
                  treeData={folderSearchTreeData}
                  selectedFile={path ? path.split('/').filter(Boolean) : []}
                  onSelectedFileChange={onFolderSelectedFile}
                  directoryIcons={false}
                  directoryTitle={false}
                  previewRender={() => null}
                  emptyRender={false}
                  directoryTreeWith="100%"
                />
              )
            ) : (
              <>
                {changes?.notice && <div className="code-notice">{changes.notice}</div>}
                {changedFiles.length > 0 && (
                  <div className="code-changed-group">
                    <div className="code-group-title">改动文件 <b>{changedFiles.length}</b></div>
                    {changedFiles.map((f) => (
                      <div key={`chg:${f.path}`} className="code-changed-item" onClick={() => { setMode('diff'); setPath(f.path); }}>
                        <span className={`code-chg-badge ${f.status}`}>{f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : 'M'}</span>
                        <span className="p" title={f.path}>{f.path}</span>
                        <span className="stat"><b className="add">+{f.added}</b> <b className="del">−{f.removed}</b></span>
                      </div>
                    ))}
                    <div className="code-group-sep" />
                  </div>
                )}
                {(dirCache[''] ?? []).length === 0 ? (
                  loading
                    ? (
                      <div className="cp-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                        <Spin size="small" />
                        <span>正在读取目录…</span>
                      </div>
                    )
                    : (
                      <div className="cp-empty">
                        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这个目录里还没有文件" style={{ margin: 0 }} />
                      </div>
                    )
                ) : (
                  <Folder
                    className="code-folder"
                    treeData={folderTreeData}
                    selectedFile={path ? path.split('/').filter(Boolean) : []}
                    expandedPaths={Array.from(expanded)}
                    onExpandedPathsChange={onFolderExpandedChange}
                    onSelectedFileChange={onFolderSelectedFile}
                    onFolderClick={(p) => { if (p && !dirCacheRef.current[p] && !dirBusyRef.current.has(p)) void loadDir(p); }}
                    contextMenu={folderContextMenu}
                    directoryIcons={false}
                    directoryTitle={false}
                    defaultExpandAll={false}
                    previewRender={() => null}
                    emptyRender={false}
                    directoryTreeWith="100%"
                  />
                )}
                {dirTrunc[''] && <div className="cp-empty">当前目录文件太多，只显示前 2000 个</div>}
              </>
            )}
            {query.trim() && searchTrunc && <div className="cp-empty">匹配结果太多，只显示前 200 个</div>}
          </div></div>

        <div
          className={`code-tree-resizer${treeResizing ? ' active' : ''}`}
          title="拖动调整文件目录宽度，双击恢复默认"
          onPointerDown={startTreeResize}
          onDoubleClick={() => {
            treeWidthRef.current = 170;
            setTreeWidth(170);
            try { localStorage.setItem('sbot.codeTreeWidth', '170'); } catch { /* ignore */ }
          }}
        />

        <div className="code-editor">
          <div className="code-editor-head">
            <span className="code-file" title={path ?? ''}>{path ?? '未选择文件'}</span>
            {onRefLines && (
              <Tooltip title={selLines ? `引用第 ${selLines.start}-${selLines.end} 行到输入框` : '先在编辑器里选中几行'}>
                <span style={{ display: 'inline-flex', flex: 'none' }}>
                  <Button
                    size="small"
                    className="code-selref"
                    icon={<FormOutlined />}
                    disabled={!selLines || !file}
                    onClick={refSelectedLines}
                  >
                    {selLines ? `引用 ${selLines.start}${selLines.end > selLines.start ? `-${selLines.end}` : ''} 行` : '引用所选行'}
                  </Button>
                </span>
              </Tooltip>
            )}
            <Segmented
              className="code-seg"
              size="small"
              value={mode}
              onChange={(v) => setMode(v as 'diff' | 'file')}
              options={[
                { label: '改动', value: 'diff' },
                { label: '文件', value: 'file' },
              ]}
            />
            {mode === 'diff' && (
              <Tooltip title="轻量渲染不加载 Monaco，低配电脑更流畅；需要完整 diff 时再切 Monaco">
                <Segmented
                  className="code-seg"
                  size="small"
                  value={lightDiff ? 'light' : 'monaco'}
                  onChange={(v) => setLightDiff(v === 'light')}
                  options={[
                    { label: '轻量', value: 'light' },
                    { label: 'Monaco', value: 'monaco' },
                  ]}
                />
              </Tooltip>
            )}
            <Tooltip title="智能体改文件时自动打开">
              <Checkbox
                className="code-follow"
                checked={follow}
                onChange={(e) => setFollow(e.target.checked)}
              >
                跟随
              </Checkbox>
            </Tooltip>
          </div>
          {mode === 'diff' && lightDiff ? (
            <div className="code-light-diff">
              {lightLoading && lightHunks.length === 0 && (
                <div className="cp-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                  <Spin size="small" />
                  <span>正在读取改动…</span>
                </div>
              )}
              {!lightLoading && lightHunks.length === 0 && (
                <div className="cp-empty">
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={(
                      <span style={{ fontSize: 11.5 }}>
                        {lightNotice || error || '没有可显示的代码改动（未跟踪文件或已暂存请切到「文件」/Git 面板查看）'}
                      </span>
                    )}
                    style={{ margin: 0 }}
                  />
                </div>
              )}
              {lightHunks.length > 0 && (() => {
                const nodes: ReactNode[] = [];
                let remaining = 500;
                let clipped = false;
                for (const h of lightHunks) {
                  nodes.push(<div key={`lc-h-${h.index}`} className="lc-hunk-head">{h.header}</div>);
                  for (let i = 0; i < h.lines.length; i++) {
                    if (remaining <= 0) { clipped = true; break; }
                    remaining--;
                    const ln = h.lines[i]!;
                    nodes.push(
                      <div key={`lc-${h.index}-${i}`} className={`lc-line ${ln.type}`}>
                        <span className="lc-sign">{ln.type === 'add' ? '+' : ln.type === 'del' ? '-' : ' '}</span>
                        <span>{ln.text}</span>
                      </div>,
                    );
                  }
                  if (clipped) break;
                }
                if (clipped) {
                  nodes.push(
                    <div key="lc-more" className="cp-empty" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span>差异较大，仅显示前 500 行。</span>
                      <Button
                        type="link"
                        size="small"
                        className="btn taskm-mini"
                        icon={<CodeOutlined />}
                        onClick={() => setLightDiff(false)}
                      >
                        用 Monaco 查看完整 diff
                      </Button>
                    </div>,
                  );
                }
                return nodes;
              })()}
              {lightHunks.length > 0 && lightNotice && <div className="cp-empty">{lightNotice}</div>}
            </div>
          ) : (
            <div className="code-editor-host" ref={hostRef}>
              {!file && <div className="code-empty">{error || '选一个文件查看内容'}</div>}
              {file?.binary && <div className="code-empty">二进制文件，无法预览</div>}
              {file?.truncated && <div className="code-empty">文件超过 2 MB，未加载</div>}
            </div>
          )}
        </div>
      </div>

      {gitOpen && (
        <Suspense fallback={<div className="overlay"><div className="sheet"><div className="sheet-body"><LogoLoading text="正在加载 Git 面板…" /></div></div></div>}>
          <GitPanel
            conversationId={conversationId}
            running={running}
            onClose={() => { setGitOpen(false); void loadGit(); }}
            onChanged={() => { void loadTree(); void loadGit(); }}
            onOpenGitLab={onOpenGitLab}
          />
        </Suspense>
      )}
    </div>
    </AntdThemeProvider>
  );
}, (prev, next) => (
  prev.conversationId === next.conversationId
  && prev.messages === next.messages
  && prev.running === next.running
  && prev.visible === next.visible
  && prev.hintPath === next.hintPath
  && prev.hintLine === next.hintLine
  && prev.hintAt === next.hintAt
));
