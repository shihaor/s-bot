import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Message } from '@sbot/shared';
import { fetchGitStatus, fetchWorkspaceChanges, fetchWorkspaceDir, fetchWorkspaceFile, fetchWorkspaceSearch, revealFile, statPath, type GitStatus, type WorkspaceChanges, type WorkspaceEntry, type WorkspaceFile } from './api';
import { GitPanel } from './GitPanel';
import { setFileDrag } from './drag';
import monaco, { languageOf, monacoTheme } from './monacoSetup';
import { rememberCopied } from './clip';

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

export function CodePanel({
  conversationId,
  messages,
  running,
  onRef,
  onPickFolder,
  onOpenExternal,
  hintPath,
  onRefLines,
  hintLine,
  onOpenGitLab,
}: {
  conversationId: string;
  messages: Message[];
  running: boolean;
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
  const [follow, setFollow] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme !== 'light');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [gotoText, setGotoText] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; size?: number } | null>(null);
  const [selLines, setSelLines] = useState<{ start: number; end: number } | null>(null);
  const [gitStatus, setGitStatus] = useState<GitStatus | null>(null);
  const [gitOpen, setGitOpen] = useState(false);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<monaco.editor.ITextModel[]>([]);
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

  const steps = useMemo(() => collectSteps(messages), [messages]);
  const changedMap = useMemo(() => {
    const m = new Map<string, { added: number; removed: number; status: string }>();
    for (const f of changes?.files ?? []) m.set(f.path, { added: f.added, removed: f.removed, status: f.status });
    return m;
  }, [changes]);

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
      if (ch) setChanges(ch);
      let newRoot = '';
      results.forEach((r, i) => {
        if (!r) return;
        const d = dirs[i]!;
        dirCacheRef.current = { ...dirCacheRef.current, [d]: r.entries };
        setDirTrunc((prev) => ({ ...prev, [d]: r.truncated }));
        if (d === '') newRoot = r.dir;
      });
      setDirCache({ ...dirCacheRef.current });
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

  // Git 状态单独降频刷新（15 秒）并在窗口聚焦时刷新；不跟随文件树 3 秒轮询，避免频繁 spawn git
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      void loadGit();
    };
    const timer = window.setInterval(tick, 15000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [loadGit]);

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
        ? (ed as monaco.editor.IStandaloneDiffEditor).getModifiedEditor()
        : (ed as monaco.editor.IStandaloneCodeEditor);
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
    setPath(rel);
  }, [hintPath, hintLine, root]);

  useEffect(() => {
    if (!path) {
      setFile(null);
      return;
    }
    void loadFile(path);
  }, [path, loadFile]);

  // 常驻轻量轮询：外部触发的任务（定时、其他设备）也能看到进度在长
  useEffect(() => {
    const tick = () => {
      if (document.hidden) return;
      void loadTree();
      if (path) void loadFile(path);
    };
    const timer = window.setInterval(tick, 3000);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', tick);
    };
  }, [path, loadTree, loadFile]);

  // 跑完刷新一次
  useEffect(() => {
    if (running) return;
    void loadTree();
  }, [running, loadTree]);

  /* ---------- 跟随最新编辑 ---------- */

  useEffect(() => {
    if (!follow) return;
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
  }, [steps, changes, follow, path, root, ensurePathVisible]);

  /* ---------- 主题 ---------- */

  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(root.dataset.theme !== 'light');
    const obs = new MutationObserver(update);
    obs.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  /* ---------- Monaco ---------- */

  // 只在「改动/文件」切换时重建编辑器，内容变化走 setValue，不闪
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const common = {
      readOnly: true,
      domReadOnly: true,
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 12,
      lineHeight: 18,
      renderLineHighlight: 'none' as const,
      wordWrap: 'off' as const,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
      padding: { top: 8 },
      contextmenu: false,
    };

    let ed: monaco.editor.IStandaloneCodeEditor | monaco.editor.IStandaloneDiffEditor;
    if (mode === 'diff') {
      const diff = monaco.editor.createDiffEditor(host, {
        ...common,
        renderSideBySide: false,
        // 行内 diff 时隐藏原始版本那列行号，只显示一列行号
        hideOriginalLineNumbers: true,
        enableSplitViewResizing: false,
        ignoreTrimWhitespace: false,
        renderOverviewRuler: false,
      } as monaco.editor.IDiffEditorConstructionOptions);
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

    // 记录选中的行范围：复制/「引用」按钮都用它
    const readSelection = () => {
      const target = mode === 'diff' ? (ed as monaco.editor.IStandaloneDiffEditor).getModifiedEditor() : (ed as monaco.editor.IStandaloneCodeEditor);
      const sel = target.getSelection();
      const value = sel && !sel.isEmpty() ? { start: sel.startLineNumber, end: sel.endLineNumber } : null;
      setSelLines((prev) => (prev?.start === value?.start && prev?.end === value?.end ? prev : value));
    };
    const sub = (mode === 'diff' ? (ed as monaco.editor.IStandaloneDiffEditor).getModifiedEditor() : (ed as monaco.editor.IStandaloneCodeEditor))
      .onDidChangeCursorSelection(readSelection);
    // 兜底：某些情况下 programmatic/键盘选择不一定触发事件
    const timer = window.setInterval(readSelection, 800);

    return () => {
      sub.dispose();
      window.clearInterval(timer);
      ed.dispose();
      editorRef.current = null;
      for (const m of modelsRef.current) m.dispose();
      modelsRef.current = [];
    };
    // dark 变化只需要换主题，不重建
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  // 内容更新
  useEffect(() => {
    const ed = editorRef.current;
    if (!ed || !file) return;
    const lang = languageOf(file.path);
    if (mode === 'diff') {
      const [original, modified] = modelsRef.current;
      if (!original || !modified) return;
      monaco.editor.setModelLanguage(original, lang);
      monaco.editor.setModelLanguage(modified, lang);
      if (original.getValue() !== (file.original ?? '')) original.setValue(file.original ?? '');
      if (modified.getValue() !== file.text) modified.setValue(file.text);
      if (lastRevealed.current !== file.path) {
        lastRevealed.current = file.path;
        const a = (file.original ?? '').split('\n');
        const b = file.text.split('\n');
        let first = 0;
        const n = Math.min(a.length, b.length);
        while (first < n && a[first] === b[first]) first++;
        window.setTimeout(() => {
          try { (ed as monaco.editor.IStandaloneDiffEditor).revealLineInCenter(first + 1); } catch { /* ignore */ }
        }, 60);
      }
    } else {
      const code = ed as monaco.editor.IStandaloneCodeEditor;
      const model = code.getModel();
      if (!model) return;
      monaco.editor.setModelLanguage(model, lang);
      if (model.getValue() !== file.text) code.setValue(file.text);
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
              range: new monaco.Range(line, 1, line, 1),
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
  }, [file, mode]);

  // 主题
  useEffect(() => {
    monaco.editor.setTheme(monacoTheme(dark));
  }, [dark]);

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
      ? (ed as monaco.editor.IStandaloneDiffEditor).getModifiedEditor()
      : (ed as monaco.editor.IStandaloneCodeEditor);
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
    return (
      <button
        key={`f:${n.path}`}
        className={`code-file-row ${path === n.path ? 'on' : ''} ${ch ? ch.status : ''}`}
        style={{ paddingLeft: 6 + depth * 11 + 12 }}
        title={`${n.path}\n左键预览 · 右键更多 · 可拖到输入框引用`}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'copy';
          setFileDrag(e, { path: absPath(n.path), name, size: n.size });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: e.clientX, y: e.clientY, path: n.path, size: n.size });
        }}
        onClick={() => setPath(n.path)}
      >
        <span className="p">{fullPath ? n.path : name}</span>
        {ch && (ch.status === 'added' ? <span className="s a">A</span> : ch.status === 'deleted' ? <span className="s d">D</span> : <span className="s m">M</span>)}
      </button>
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
        <div className="code-tree-loading" style={{ paddingLeft: 10 + depth * 11 }}>正在读取…</div>
      ) : null;
    }
    return list.map((n) => {
      if (n.type === 'dir') {
        const open = expanded.has(n.path);
        const loading = loadingDir.has(n.path);
        return (
          <div key={`d:${n.path}`} className="code-dir">
            <button
              className="code-dir-row"
              data-dir={n.path}
              style={{ paddingLeft: 4 + depth * 11 }}
              title={n.path}
              onClick={() => toggleDir(n.path)}
            >
              <span className="caret">{loading ? '…' : open ? '▾' : '▸'}</span>
              <span className="nm">{n.name}</span>
              {changedDirSet.has(n.path) && <span className="code-dir-chg" title="目录内有改动文件">●</span>}
            </button>
            {open && renderDir(n.path, depth + 1)}
          </div>
        );
      }
      return renderFileRow(n, depth);
    });
  };

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', close);
    };
  }, [menu]);

  const current = steps[steps.length - 1];
  const changedCount = changes?.files.length ?? 0;
  const busy = running || (messages.length > 0 && messages[messages.length - 1]!.status === 'streaming');

  return (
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
          <button
            className={`cp-git-badge ${gitStatus.dirty > 0 ? 'dirty' : ''}`}
            title={`${gitStatus.branch}${gitStatus.upstream ? ` → ${gitStatus.upstream}` : ''} · ↑${gitStatus.ahead} ↓${gitStatus.behind} · ${gitStatus.dirty} 个未提交改动\n点击打开 Git 面板`}
            onClick={() => setGitOpen(true)}
          >
            ⎇ {gitStatus.branch}
            {gitStatus.ahead > 0 ? ` ↑${gitStatus.ahead}` : ''}
            {gitStatus.behind > 0 ? ` ↓${gitStatus.behind}` : ''}
            {gitStatus.dirty > 0 ? ` · ${gitStatus.dirty}` : ''}
          </button>
        )}
        <button className="cp-toggle" onClick={() => setStepsOpen((v) => !v)}>
          {stepsOpen ? '收起' : '步骤'}
        </button>
      </div>
      {stepsOpen && (
        <div className="cp-steps">
          {steps.length === 0 ? (
            <div className="cp-empty">还没有执行步骤</div>
          ) : steps.slice(-40).map((s, i) => (
            <button
              key={`${s.id}_${i}`}
              className={`cp-step ${s.status}`}
              title={s.detail || s.name}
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
            </button>
          ))}
        </div>
      )}

      <div className="code-body">
        <div className="code-tree">
          <div className="code-tree-head" title={root}>
            <span>文件</span>
            <span className="n" title="已加载的文件数；目录按需加载">
              {query.trim() ? (searchHits?.length ?? 0) : loadedFileCount}
            </span>
            {onPickFolder && (
              <button className="code-pick" onClick={onPickFolder} title="换一个代码目录">
                切换
              </button>
            )}
          </div>
          <input
            className="code-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={searchBusy ? '搜索中…' : '过滤文件（按名称/路径搜索）'}
          />
          <div className="code-goto">
            <input
              value={gotoText}
              onChange={(e) => setGotoText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void doGoto();
                } else if (e.key === 'Escape') {
                  setGotoText('');
                }
              }}
              placeholder="输入文件 / 文件夹路径，回车打开"
              title="支持相对路径（src/main.py）或绝对路径"
            />
          </div>
          <div className="code-tree-list" ref={treeRef}>
            {query.trim() ? (
              searchBusy && !searchHits ? (
                <div className="cp-empty">正在搜索…</div>
              ) : (searchHits?.length ?? 0) === 0 ? (
                <div className="cp-empty">没有匹配的文件</div>
              ) : (
                (searchHits ?? []).map((f) => renderFileRow(f, 0, true))
              )
            ) : (
              <>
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
                  <div className="cp-empty">{loading ? '正在读取目录…' : '这个目录里还没有文件'}</div>
                ) : (
                  renderDir('', 0)
                )}
                {dirTrunc[''] && <div className="cp-empty">当前目录文件太多，只显示前 2000 个</div>}
              </>
            )}
            {query.trim() && searchTrunc && <div className="cp-empty">匹配结果太多，只显示前 200 个</div>}
          </div>
        </div>

        <div className="code-editor">
          <div className="code-editor-head">
            <span className="code-file" title={path ?? ''}>{path ?? '未选择文件'}</span>
            {onRefLines && (
              <button
                className="code-selref"
                disabled={!selLines || !file}
                title={selLines ? `引用第 ${selLines.start}-${selLines.end} 行到输入框` : '先在编辑器里选中几行'}
                onClick={refSelectedLines}
              >
                {selLines ? `引用 ${selLines.start}${selLines.end > selLines.start ? `-${selLines.end}` : ''} 行` : '引用所选行'}
              </button>
            )}
            <div className="code-seg">
              <button className={mode === 'diff' ? 'on' : ''} onClick={() => setMode('diff')}>改动</button>
              <button className={mode === 'file' ? 'on' : ''} onClick={() => setMode('file')}>文件</button>
            </div>
            <label className="code-follow" title="智能体改文件时自动打开">
              <input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
              跟随
            </label>
          </div>
          <div className="code-editor-host" ref={hostRef}>
            {!file && <div className="code-empty">{error || '选一个文件查看内容'}</div>}
            {file?.binary && <div className="code-empty">二进制文件，无法预览</div>}
            {file?.truncated && <div className="code-empty">文件超过 2 MB，未加载</div>}
          </div>
        </div>
      </div>

      {menu && (
        <div
          className="code-menu"
          style={{ left: Math.min(menu.x, window.innerWidth - 200), top: Math.min(menu.y, window.innerHeight - 140) }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={() => {
              void revealFile(absPath(menu.path));
              setMenu(null);
            }}
          >
            在电脑上打开位置
          </button>
          <button
            onClick={() => {
              void navigator.clipboard.writeText(absPath(menu.path)).catch(() => { /* ignore */ });
              setMenu(null);
            }}
          >
            复制完整路径
          </button>
          {onRef && (
            <button
              onClick={() => {
                const name = menu.path.split('/').pop() ?? menu.path;
                onRef(absPath(menu.path), name, menu.size);
                setMenu(null);
              }}
            >
              引用到会话
            </button>
          )}
        </div>
      )}

      {gitOpen && (
        <GitPanel
          conversationId={conversationId}
          running={running}
          onClose={() => { setGitOpen(false); void loadGit(); }}
          onChanged={() => { void loadTree(); void loadGit(); }}
          onOpenGitLab={onOpenGitLab}
        />
      )}
    </div>
  );
}
