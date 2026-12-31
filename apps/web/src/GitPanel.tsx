import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert, Button, Checkbox, Drawer, Empty, Flex, Form, Input, Modal, Segmented, Select, Space, Spin, Tag, Tooltip, Typography,
  type ButtonProps,
} from 'antd';
import {
  BranchesOutlined, CloudDownloadOutlined, CopyOutlined, FolderOpenOutlined, ReloadOutlined,
} from '@ant-design/icons';
import {
  cancelGitOperation, createGitlabMr, fetchGitBranches, fetchGitCachedDiff, fetchGitCommitDetail, fetchGitConflictFile, fetchGitFileDiff,
  fetchGitLog, fetchGitStashList, fetchGitStatus, fetchGitlabBranches, fetchGitlabLinks, fetchGitlabMembers, fetchGitlabStatus,
  gitCommitChanges, gitCreateBranch, gitDiscardFile, gitFetchRepo, gitMarkConflictResolved, gitMergeAbort, gitMergeContinue,
  gitPullRepo, gitPushRepo, gitResolveConflict, gitStageFile, gitStageHunks, gitStashDrop, gitStashFinish, gitStashPopRef, gitStashSave,
  gitSwitchBranch, gitUndoLastCommit,
  openLocalFile, parseGitRemotePath, revealFile,
  type GitActionResult, type GitBranch, type GitCommitDetail, type GitCommitSummary, type GitConflictContent, type GitFileDiff,
  type GitFileStatus, type GitStatus, type GitlabCreatedMr, type GitlabMember, type GlLink,
} from './api';
import type * as Monaco from 'monaco-editor';
import { languageOf, monacoTheme } from './codeLang';
import AntdThemeProvider from './AntdThemeProvider';
import './GitPanel.css';

/** 带 Tooltip 的按钮：禁用时包一层 span，保证仍能显示提示 */
function TipButton({ tip, ...rest }: { tip?: string } & ButtonProps) {
  const btn = <Button {...rest} />;
  if (!tip) return btn;
  return (
    <Tooltip title={tip}>
      {rest.disabled ? <span className="gp-tip-wrap">{btn}</span> : btn}
    </Tooltip>
  );
}

/** Monaco 按需加载：打开 Git 面板不再连带下载 4MB 编辑器包，只有查看冲突 diff 时才加载 */
let monacoLoader: Promise<typeof import('./monacoSetup')> | null = null;
function loadMonaco() {
  monacoLoader ??= import('./monacoSetup');
  return monacoLoader;
}

/** 冲突文件本地（ours）与远程（theirs）版本并排 diff 对照 */
function ConflictDiffView({
  path,
  ours,
  theirs,
  dark,
}: {
  path: string;
  ours: GitConflictContent['ours'];
  theirs: GitConflictContent['theirs'];
  dark: boolean;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let editor: Monaco.editor.IStandaloneDiffEditor | null = null;
    let original: Monaco.editor.ITextModel | null = null;
    let modified: Monaco.editor.ITextModel | null = null;
    setLoading(true);
    setFailed(false);
    void loadMonaco().then((mod) => {
      if (cancelled) return;
      const monaco = mod.default;
      monaco.editor.setTheme(monacoTheme(dark));
      editor = monaco.editor.createDiffEditor(host, {
        readOnly: true,
        originalEditable: false,
        renderSideBySide: true,
        enableSplitViewResizing: true,
        minimap: { enabled: false },
        automaticLayout: true,
        scrollBeyondLastLine: false,
        fontSize: 12,
        ignoreTrimWhitespace: false,
      });
      const lang = languageOf(path);
      original = monaco.editor.createModel(ours.exists ? ours.text : '', lang);
      modified = monaco.editor.createModel(theirs.exists ? theirs.text : '', lang);
      editor.setModel({ original, modified });
      setLoading(false);
    }).catch(() => {
      if (cancelled) return;
      setFailed(true);
      setLoading(false);
    });
    return () => {
      cancelled = true;
      try { editor?.dispose(); } catch { /* ignore */ }
      try { original?.dispose(); } catch { /* ignore */ }
      try { modified?.dispose(); } catch { /* ignore */ }
    };
  }, [path, ours, theirs, dark]);
  return (
    <div className="git-conflict-diff-wrap">
      <div className="git-conflict-diff" ref={hostRef} />
      {loading && (
        <Flex className="git-conflict-diff-status" align="center" gap={6}>
          <Spin size="small" />
          <span>正在加载差异视图…</span>
        </Flex>
      )}
      {failed && <Alert type="error" showIcon message="差异视图加载失败" />}
    </div>
  );
}

const STATUS_TEXT: Record<string, string> = {
  added: 'A', modified: 'M', deleted: 'D', renamed: 'R', untracked: '?', conflict: 'U',
};

function fmtCommitTime(ts: number): string {
  if (!ts) return '';
  return new Date(ts).toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/**
 * 代码面板的 Git 面板（第一阶段）：
 * 状态 / 暂存勾选 / 提交 / 历史与提交 diff / pull / push / remote 与 GitLab 绑定匹配。
 */
export function GitPanel({
  conversationId,
  running,
  onClose,
  onChanged,
  onOpenGitLab,
}: {
  conversationId: string;
  running: boolean;
  onClose: () => void;
  onChanged: () => void;
  onOpenGitLab?: () => void;
}) {
  const [st, setSt] = useState<GitStatus | null>(null);
  const [log, setLog] = useState<GitCommitSummary[]>([]);
  const [tab, setTab] = useState<'changes' | 'history'>('changes');
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const [detailHash, setDetailHash] = useState('');
  const [detailBusy, setDetailBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [output, setOutput] = useState('');
  const [error, setError] = useState('');
  const [links, setLinks] = useState<GlLink[]>([]);
  const [glConfigured, setGlConfigured] = useState(false);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(true);
  /** 合并冲突处理弹窗 */
  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictFiles, setConflictFiles] = useState<string[]>([]);
  const [conflictDone, setConflictDone] = useState<string[]>([]);
  const [conflictBusy, setConflictBusy] = useState<string | null>(null);
  const [conflictSelected, setConflictSelected] = useState<string | null>(null);
  const [conflictDiff, setConflictDiff] = useState<GitConflictContent | null>(null);
  const [conflictDiffBusy, setConflictDiffBusy] = useState(false);
  const [conflictDiffError, setConflictDiffError] = useState('');
  /** 刷新并 fetch */
  const [fetching, setFetching] = useState(false);
  const didAutoFetch = useRef(false);
  /** 文件改动 / 按块暂存弹窗 */
  const [fileDiffTarget, setFileDiffTarget] = useState<{ file: string; scope: 'unstaged' | 'cached' } | null>(null);
  const [fileDiff, setFileDiff] = useState<GitFileDiff | null>(null);
  const [fileDiffBusy, setFileDiffBusy] = useState(false);
  const [fileDiffError, setFileDiffError] = useState('');
  const [hunkBusy, setHunkBusy] = useState<number | null>(null);
  /** 暂存区 diff 弹窗 */
  const [cachedOpen, setCachedOpen] = useState(false);
  const [cachedPatch, setCachedPatch] = useState('');
  const [cachedBusy, setCachedBusy] = useState(false);
  /** 分支管理弹窗 */
  const [branchesOpen, setBranchesOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranch[]>([]);
  const [branchBusy, setBranchBusy] = useState<string | null>(null);
  const [newBranch, setNewBranch] = useState('');
  /** 一键创建 MR 弹窗 */
  const [mrOpen, setMrOpen] = useState(false);
  const [mrTargets, setMrTargets] = useState<Array<{ name: string; default: boolean }>>([]);
  const [mrMembers, setMrMembers] = useState<GitlabMember[]>([]);
  const [mrForm, setMrForm] = useState({ target: '', title: '', description: '', assigneeId: '', labels: '', removeSourceBranch: false });
  const [mrBusy, setMrBusy] = useState(false);
  const [mrError, setMrError] = useState('');
  const [mrResult, setMrResult] = useState<GitlabCreatedMr | null>(null);
  const [pathCopied, setPathCopied] = useState(false);
  /** Stash 列表弹窗 */
  const [stashOpen, setStashOpen] = useState(false);
  const [stashEntries, setStashEntries] = useState<Array<{ ref: string; message: string }>>([]);
  const [stashBusy, setStashBusy] = useState<string | null>(null);
  /** stash pop 产生冲突时记录对应 ref，解决后用于“提交并清理 stash” */
  const [stashConflictRef, setStashConflictRef] = useState<string | null>(null);

  const refresh = useCallback(async (silent = false) => {
    try {
      const [s, l, ls, gl] = await Promise.all([
        fetchGitStatus(conversationId),
        fetchGitLog(conversationId, 30).catch(() => ({ isGit: false, commits: [] as GitCommitSummary[] })),
        fetchGitlabLinks().catch(() => [] as GlLink[]),
        fetchGitlabStatus().catch(() => null),
      ]);
      setSt(s);
      setConflictFiles(s.conflicts ?? []);
      setLog((l as { commits?: GitCommitSummary[] }).commits ?? []);
      setError(s.isGit ? '' : (s.error ?? '当前目录不是 Git 仓库'));
      setLinks(ls);
      setGlConfigured(!!gl?.configured);
    } catch (e) {
      if (!silent) setError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    void (async () => {
      await refresh();
      if (!didAutoFetch.current) {
        didAutoFetch.current = true;
        // 打开面板自动 fetch 一次（带超时、不阻塞界面），让 ahead/behind 是最新的
        if (!running) void doFetch(true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const remotePath = useMemo(() => parseGitRemotePath(st?.remoteUrl ?? ''), [st?.remoteUrl]);
  const matchLink = useMemo(() => {
    if (!remotePath) return null;
    const p = remotePath.toLowerCase();
    return links.find((l) => l.projectPath.toLowerCase() === p) ?? null;
  }, [remotePath, links]);

  const applyResult = (cmd: string, r: GitActionResult) => {
    const out = [r.output, r.error && !r.output.includes(r.error) ? r.error : ''].filter(Boolean).join('\n').trim();
    setOutput(`$ ${cmd}${out ? `\n${out}` : ''}`);
    if (!r.ok) setError(r.error || '操作失败');
    if (r.status) setSt(r.status);
  };

  async function toggleStage(f: GitFileStatus) {
    if (busy) return;
    setBusy(`stage:${f.path}`);
    setError('');
    try {
      const r = await gitStageFile(conversationId, f.path, !f.staged);
      applyResult(`git ${f.staged ? 'reset HEAD' : 'add'} -- ${f.path}`, r);
      if (r.ok) onChanged();
      await refresh(true);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function doCommit() {
    const msg = message.trim();
    if (busy || !msg || !st || st.staged === 0) return;
    setBusy('commit');
    setError('');
    try {
      const r = await gitCommitChanges(conversationId, msg);
      applyResult(`git commit -m "${msg.replace(/\n/g, ' ').slice(0, 60)}"`, r);
      if (r.ok) {
        setMessage('');
        onChanged();
        void refresh(true);
      } else {
        await refresh(true);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function doPull() {
    if (busy || running || !st?.isGit) return;
    if (!window.confirm('将执行：git pull（fast-forward 或 merge）\n\n确定从远程拉取？')) return;
    setBusy('pull');
    setError('');
    try {
      const r = await gitPullRepo(conversationId);
      applyResult('git pull', r);
      await refresh(true);
      if (r.code === 'conflict' || (r.conflicts && r.conflicts.length > 0)) {
        setConflictFiles(r.conflicts ?? r.status?.conflicts ?? []);
        setConflictDone([]);
        setError('');
        setConflictOpen(true);
      }
      if (r.ok) onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function doPush() {
    if (busy || running || !st?.isGit) return;
    const cmd = st.upstream ? 'git push' : `git push -u ${st.remoteName || 'origin'} ${st.branch}`;
    if (!window.confirm(`将执行：${cmd}\n\n确定推送到远程？`)) return;
    setBusy('push');
    setError('');
    try {
      let r = await gitPushRepo(conversationId, false);
      if (!r.ok && r.code === 'no-upstream') {
        const ok = window.confirm(`${r.error}\n\n是否推送并设置上游分支？`);
        if (!ok) {
          applyResult(cmd, { ...r, ok: true, output: r.error ?? '', error: '' });
          setError('');
          return;
        }
        r = await gitPushRepo(conversationId, true);
      }
      applyResult(r.status?.upstream ? `git push  # → ${r.status.upstream}` : cmd, r);
      await refresh(true);
      if (r.ok) onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function doFetch(silent = false) {
    if (fetching) return;
    setFetching(true);
    if (!silent) { setBusy('fetch'); setError(''); }
    try {
      const r = await gitFetchRepo(conversationId);
      applyResult('git fetch --prune', r);
      await refresh(true);
      if (r.ok && !silent) onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setFetching(false);
      if (!silent) setBusy(null);
    }
  }

  async function doDiscard(file: string) {
    const entry = st?.files.find((f) => f.path === file);
    if (!entry || busy) return;
    const cmd = entry.untracked
      ? `git clean -f -- ${file}`
      : entry.status === 'added' && entry.staged
        ? `git reset HEAD -- ${file} && git clean -f -- ${file}`
        : `${entry.staged ? `git reset HEAD -- ${file} && ` : ''}git checkout -- ${file}`;
    if (!window.confirm(`将执行：${cmd}\n\n确定丢弃该文件的改动？丢弃前会自动备份原文件，备份路径会显示在输出里。`)) return;
    setBusy(`discard:${file}`);
    setError('');
    try {
      const r = await gitDiscardFile(conversationId, file);
      applyResult(cmd, r);
      await refresh(true);
      if (r.ok) onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function doUndoCommit() {
    if (blocked) return;
    if (!window.confirm('将执行：git reset --soft HEAD~1\n\n撤销上一次提交，改动会保留在暂存区。确定继续？')) return;
    setBusy('undo');
    setError('');
    try {
      const r = await gitUndoLastCommit(conversationId);
      applyResult('git reset --soft HEAD~1', r);
      await refresh(true);
      if (r.ok) onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function doStash() {
    if (blocked) return;
    if (!window.confirm('将执行：git stash push -u -m "S-BOT 暂存 ..."\n\n把当前所有改动（含未跟踪文件）暂存起来，工作区恢复干净。确定继续？')) return;
    setBusy('stash');
    setError('');
    try {
      const r = await gitStashSave(conversationId);
      applyResult('git stash push -u', r);
      await refresh(true);
      if (r.ok) {
        onChanged();
        if (stashOpen) await loadStashes();
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
    }
  }

  async function loadStashes() {
    const r = await fetchGitStashList(conversationId);
    setStashEntries(r.stashes ?? []);
    if (r.error) setError(r.error);
  }

  async function openStashModal() {
    setStashOpen(true);
    setStashBusy('load');
    setError('');
    try {
      await loadStashes();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setStashBusy(null);
    }
  }

  async function doStashPop(ref?: string) {
    if (blocked) return;
    const target = ref || 'stash@{0}';
    if (!window.confirm(`将执行：git stash pop ${target}\n\n恢复这条暂存记录到工作区（冲突时需要解决）？`)) return;
    setBusy('stash-pop');
    setStashBusy(`pop:${target}`);
    setError('');
    try {
      const r = await gitStashPopRef(conversationId, ref);
      applyResult(`git stash pop ${target}`, r);
      await refresh(true);
      if (r.code === 'conflict' || (r.conflicts && r.conflicts.length > 0)) {
        setStashConflictRef(target);
        setConflictFiles(r.conflicts ?? r.status?.conflicts ?? []);
        setConflictDone([]);
        setConflictOpen(true);
      }
      if (r.ok) {
        onChanged();
        await loadStashes();
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBusy(null);
      setStashBusy(null);
    }
  }

  async function doStashDrop(ref: string) {
    if (blocked) return;
    if (!window.confirm(`将执行：git stash drop ${ref}\n\n永久删除这条暂存记录？确定继续？`)) return;
    setStashBusy(`drop:${ref}`);
    setError('');
    try {
      const r = await gitStashDrop(conversationId, ref);
      applyResult(`git stash drop ${ref}`, r);
      await refresh(true);
      await loadStashes();
      if (r.ok) onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setStashBusy(null);
    }
  }

  async function doStashFinish() {
    if (conflictBusy) return;
    if (!window.confirm('将解决冲突后的改动提交，并删除产生冲突的 stash 记录。\n\n将执行：git commit -m "Apply stash: ..." && git stash drop <ref>\n\n确定继续？')) return;
    setConflictBusy('continue');
    setError('');
    try {
      const r = await gitStashFinish(conversationId, stashConflictRef ?? undefined);
      applyResult('git commit -m "Apply stash: ..." && git stash drop', r);
      await refresh(true);
      if (r.ok) {
        setConflictOpen(false);
        setConflictDone([]);
        setStashConflictRef(null);
        setConflictFiles([]);
        if (stashOpen) await loadStashes();
        onChanged();
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setConflictBusy(null);
    }
  }

  async function doCancel() {
    try {
      const r = await cancelGitOperation(conversationId);
      setOutput((prev) => `${prev ? `${prev}\n` : ''}$ 取消网络操作${r.cancelled ? `（已终止 ${r.cancelled} 个 git 进程）` : '（当前没有进行中的进程）'}`);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  async function openCreateMr() {
    if (!matchLink || !st?.isGit) return;
    setMrOpen(true);
    setMrResult(null);
    setMrError('');
    setMrBusy(true);
    try {
      const [bs, ms] = await Promise.all([
        fetchGitlabBranches(matchLink.projectId).catch(() => [] as Array<{ name: string; default: boolean; commit: string }>),
        fetchGitlabMembers(matchLink.projectId).catch(() => [] as GitlabMember[]),
      ]);
      setMrTargets(bs.map((b) => ({ name: b.name, default: !!b.default })));
      setMrMembers(ms);
      const target = bs.find((b) => b.name === matchLink.branch)?.name
        || bs.find((b) => b.default)?.name
        || matchLink.branch
        || bs[0]?.name
        || '';
      setMrForm({ target, title: `Merge ${st.branch} into ${target || 'main'}`, description: '', assigneeId: '', labels: '', removeSourceBranch: false });
    } catch (e) {
      setMrError(String((e as Error).message ?? e));
      setMrForm({ target: matchLink.branch || '', title: `Merge ${st.branch} into ${matchLink.branch || 'main'}`, description: '', assigneeId: '', labels: '', removeSourceBranch: false });
    } finally {
      setMrBusy(false);
    }
  }

  async function doCreateMr() {
    if (!matchLink || !st?.isGit || mrBusy) return;
    const title = mrForm.title.trim();
    const target = mrForm.target.trim();
    if (!title) { setMrError('请填写 MR 标题'); return; }
    if (!target) { setMrError('请选择目标分支'); return; }
    if (!st.upstream || st.ahead > 0) {
      setMrError('当前分支还有未推送的提交，请先在 Git 面板点「推送 Push」把分支推送到远程后再创建 MR');
      return;
    }
    setMrBusy(true);
    setMrError('');
    try {
      const mr = await createGitlabMr({
        projectId: matchLink.projectId,
        sourceBranch: st.branch,
        targetBranch: target,
        title,
        description: mrForm.description,
        assigneeId: mrForm.assigneeId ? Number(mrForm.assigneeId) : null,
        labels: mrForm.labels.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
        removeSourceBranch: mrForm.removeSourceBranch,
      });
      setMrResult(mr);
      applyResult(`GitLab 创建 MR !${mr.iid}`, { ok: true, output: `${mr.title}\n${mr.webUrl}` });
    } catch (e) {
      setMrError(String((e as Error).message ?? e));
    } finally {
      setMrBusy(false);
    }
  }

  async function openBranches() {
    setBranchesOpen(true);
    setBranchBusy('load');
    setError('');
    try {
      const r = await fetchGitBranches(conversationId);
      setBranches(r.branches ?? []);
      if (r.error) setError(r.error);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBranchBusy(null);
    }
  }

  async function doSwitchBranch(name: string) {
    if (branchBusy) return;
    if (!window.confirm(`将执行：git checkout ${name}\n\n确定切换到分支「${name}」？`)) return;
    setBranchBusy(name);
    setError('');
    try {
      const r = await gitSwitchBranch(conversationId, name);
      applyResult(`git checkout ${name}`, r);
      await refresh(true);
      if (r.ok) {
        onChanged();
        setBranchesOpen(false);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBranchBusy(null);
    }
  }

  async function doCreateBranch() {
    const name = newBranch.trim();
    if (branchBusy || !name) return;
    if (!window.confirm(`将执行：git checkout -b ${name}\n\n确定新建并切换到分支「${name}」？`)) return;
    setBranchBusy('create');
    setError('');
    try {
      const r = await gitCreateBranch(conversationId, name);
      applyResult(`git checkout -b ${name}`, r);
      await refresh(true);
      if (r.ok) {
        setNewBranch('');
        onChanged();
        setBranchesOpen(false);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setBranchBusy(null);
    }
  }

  async function loadFileDiff(file: string, scope: 'unstaged' | 'cached') {
    setFileDiffTarget({ file, scope });
    setFileDiff(null);
    setFileDiffError('');
    setFileDiffBusy(true);
    try {
      setFileDiff(await fetchGitFileDiff(conversationId, file, scope));
    } catch (e) {
      setFileDiffError(String((e as Error).message ?? e));
    } finally {
      setFileDiffBusy(false);
    }
  }

  async function doStageHunk(index: number) {
    const target = fileDiffTarget;
    if (!target || hunkBusy !== null) return;
    setHunkBusy(index);
    setError('');
    const action = target.scope === 'cached' ? '取消暂存' : '暂存';
    try {
      const r = await gitStageHunks(conversationId, target.file, target.scope, [index]);
      applyResult(`git apply --cached${target.scope === 'cached' ? ' --reverse' : ''} --recount  # ${action}第 ${index + 1} 块`, r);
      await refresh(true);
      await loadFileDiff(target.file, target.scope);
      if (r.ok) onChanged();
    } catch (e) {
      setFileDiffError(String((e as Error).message ?? e));
    } finally {
      setHunkBusy(null);
    }
  }

  async function openCachedDiff() {
    setCachedOpen(true);
    setCachedBusy(true);
    setCachedPatch('');
    setError('');
    try {
      const r = await fetchGitCachedDiff(conversationId);
      if (r.error) setError(r.error);
      setCachedPatch(r.empty ? '' : r.patch);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setCachedBusy(false);
    }
  }

  async function resolveConflict(file: string, strategy: 'ours' | 'theirs') {
    if (conflictBusy) return;
    setConflictBusy(`${file}:${strategy}`);
    setError('');
    try {
      const r = await gitResolveConflict(conversationId, file, strategy);
      applyResult(`git checkout --${strategy} -- ${file} && git add -- ${file}`, r);
      if (r.ok) {
        setConflictDone((prev) => (prev.includes(file) ? prev : [...prev, file]));
      }
      const next = r.conflicts ?? r.status?.conflicts ?? [];
      setConflictFiles(next);
      await refresh(true);
      setConflictFiles(next);
      onChanged();
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setConflictBusy(null);
    }
  }

  async function loadConflictDiff(file: string) {
    setConflictSelected(file);
    setConflictDiff(null);
    setConflictDiffError('');
    setConflictDiffBusy(true);
    try {
      setConflictDiff(await fetchGitConflictFile(conversationId, file));
    } catch (e) {
      setConflictDiffError(String((e as Error).message ?? e));
    } finally {
      setConflictDiffBusy(false);
    }
  }

  useEffect(() => {
    if (!conflictOpen) return;
    if (conflictFiles.length === 0) {
      setConflictSelected(null);
      setConflictDiff(null);
      setConflictDiffError('');
      return;
    }
    if (!conflictSelected || !conflictFiles.includes(conflictSelected)) {
      void loadConflictDiff(conflictFiles[0]!);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conflictOpen, conflictFiles, conflictSelected]);

  async function markResolved(file: string) {
    if (conflictBusy) return;
    setConflictBusy(`mark:${file}`);
    setError('');
    try {
      const r = await gitMarkConflictResolved(conversationId, file);
      applyResult(`git add -A -- ${file}  # 标记冲突已解决`, r);
      if (r.ok) {
        setConflictDone((prev) => (prev.includes(file) ? prev : [...prev, file]));
        const next = r.conflicts ?? r.status?.conflicts ?? [];
        setConflictFiles(next);
        await refresh(true);
        setConflictFiles(next);
        onChanged();
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setConflictBusy(null);
    }
  }

  function conflictAbsPath(file: string): string {
    const root = (st?.root ?? '').replace(/[\\/]+$/, '');
    return `${root}/${file}`;
  }

  async function openConflictInExplorer(file: string) {
    try {
      await revealFile(conflictAbsPath(file));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  async function openConflictExternally(file: string) {
    try {
      await openLocalFile(conflictAbsPath(file));
    } catch (e) {
      setError(String((e as Error).message ?? e));
    }
  }

  async function finishMerge() {
    if (conflictBusy) return;
    if (!window.confirm('将执行：git commit --no-edit（生成合并提交）\n\n确定完成合并？')) return;
    setConflictBusy('continue');
    setError('');
    try {
      const r = await gitMergeContinue(conversationId);
      applyResult('git commit --no-edit  # 完成合并', r);
      await refresh(true);
      if (r.ok) {
        onChanged();
        setConflictOpen(false);
        setConflictDone([]);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setConflictBusy(null);
    }
  }

  async function abortMerge() {
    if (conflictBusy) return;
    if (!window.confirm('将执行：git merge --abort\n\n放弃本次合并，恢复到拉取前的状态？')) return;
    setConflictBusy('abort');
    setError('');
    try {
      const r = await gitMergeAbort(conversationId);
      applyResult('git merge --abort', r);
      await refresh(true);
      if (r.ok) {
        onChanged();
        setConflictOpen(false);
        setConflictFiles([]);
        setConflictDone([]);
      }
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setConflictBusy(null);
    }
  }

  async function openCommit(hash: string) {
    setDetailHash(hash);
    setDetailBusy(true);
    setError('');
    try {
      setDetail(await fetchGitCommitDetail(conversationId, hash));
    } catch (e) {
      setDetail(null);
      setError(String((e as Error).message ?? e));
    } finally {
      setDetailBusy(false);
    }
  }

  function copyOutput() {
    if (!output) return;
    void navigator.clipboard.writeText(output).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }).catch(() => { /* ignore */ });
  }

  const staged = st ? st.files.filter((f) => f.staged) : [];
  const blocked = !!busy || running || !!st?.merging || !!conflictBusy;
  const branchText = st?.branch || '';
  const dark = document.documentElement.dataset.theme !== 'light';

  return (
    <>
      <AntdThemeProvider>
        <Drawer
          open
          onClose={onClose}
          width="min(1040px, 96vw)"
          placement="right"
          classNames={{ root: 'git-drawer-ant' }}
          styles={{
            root: { top: 'var(--titlebar-h)' },
            header: { padding: '12px 18px', borderBottom: '1px solid var(--border-soft)' },
            body: { padding: 0, flex: 1, minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column' },
          }}
          title={(
            <div className="git-head-main">
              <Flex align="center" gap={8} wrap="wrap">
                <span className="git-drawer-title">Git</span>
                {st?.isGit && <Tag className="git-branch-chip">⎇ {branchText}</Tag>}
                {st?.isGit && st.detached && <Tag color="orange" className="cap-src guess" style={{ marginInlineEnd: 0 }}>分离 HEAD</Tag>}
              </Flex>
              <div className="git-remote" title={st?.remoteUrl || ''}>
                {loading ? (
                  <span className="gp-inline-loading">
                    <Spin size="small" />
                    <span>正在读取仓库…</span>
                  </span>
                ) : !st?.isGit ? (st?.error || '当前目录不是 Git 仓库') : (
                  <>
                    <span>{st.remoteName ? `${st.remoteName}: ${st.remoteUrl}` : '未配置远程仓库（remote）'}</span>
                    {st.upstream && <span> · 上游 {st.upstream}</span>}
                    <span> · ↑{st.ahead} ↓{st.behind}</span>
                  </>
                )}
              </div>
            </div>
          )}
          extra={(
            <Flex className="git-head-actions" gap={6} wrap justify="flex-end" align="center">
              {st?.isGit && matchLink && (
                <TipButton
                  size="small"
                  disabled={!!busy}
                  tip={`从当前分支 ${st.branch} 向 ${matchLink.branch || '默认分支'} 创建 Merge Request`}
                  onClick={() => void openCreateMr()}
                >
                  创建 MR
                </TipButton>
              )}
              {st?.isGit && matchLink && onOpenGitLab && (
                <TipButton
                  size="small"
                  tip={`已匹配 GitLab 项目 ${matchLink.projectPath}`}
                  onClick={() => { onClose(); onOpenGitLab(); }}
                >
                  去 MR 页
                </TipButton>
              )}
              {st?.isGit && st.root && (
                <>
                  <TipButton
                    size="small"
                    icon={<FolderOpenOutlined />}
                    tip={`在文件管理器中打开仓库目录：${st.root}`}
                    onClick={() => { void revealFile(st.root).catch((e) => setError(String((e as Error).message ?? e))); }}
                  >
                    在文件夹中打开
                  </TipButton>
                  <TipButton
                    size="small"
                    icon={<CopyOutlined />}
                    tip={`复制仓库路径：${st.root}`}
                    onClick={() => {
                      void navigator.clipboard.writeText(st.root).then(() => {
                        setPathCopied(true);
                        window.setTimeout(() => setPathCopied(false), 1500);
                      }).catch(() => setError('复制路径失败'));
                    }}
                  >
                    {pathCopied ? '已复制路径' : '复制仓库路径'}
                  </TipButton>
                </>
              )}
              <TipButton
                size="small"
                icon={<CloudDownloadOutlined />}
                loading={fetching}
                disabled={!!busy || running || fetching}
                tip="执行 git fetch --prune 并刷新状态（已禁用交互式认证提示）"
                onClick={() => void doFetch(false)}
              >
                {fetching ? '获取远程中…' : '刷新并 Fetch'}
              </TipButton>
              <TipButton
                size="small"
                icon={<ReloadOutlined />}
                disabled={!!busy || fetching}
                onClick={() => void refresh()}
              >
                刷新
              </TipButton>
              <TipButton size="small" tip="关闭 Git 面板（后台操作会继续进行）" onClick={onClose}>
                关闭
              </TipButton>
            </Flex>
          )}
        >
          {st?.isGit && (
            <Flex className="git-toolbar" align="center" justify="space-between" gap={10} wrap>
              <Segmented
                className="gp-seg"
                value={tab}
                onChange={(value) => {
                  const next = value as 'changes' | 'history';
                  setTab(next);
                  if (next === 'history' && !detailHash && log[0]) void openCommit(log[0].hash);
                }}
                options={[
                  {
                    value: 'changes',
                    label: (
                      <span className="gp-seg-label">
                        改动
                        {st.dirty > 0 ? <Tag className="gp-seg-count">{st.dirty}</Tag> : null}
                      </span>
                    ),
                  },
                  {
                    value: 'history',
                    label: (
                      <span className="gp-seg-label">
                        历史
                        {log.length > 0 ? <Tag className="gp-seg-count">{log.length}</Tag> : null}
                      </span>
                    ),
                  },
                ]}
              />
              <Space className="git-actions" size={6} wrap>
                <TipButton
                  size="small"
                  loading={busy === 'pull'}
                  disabled={blocked || !st.upstream}
                  tip={st.upstream ? '执行 git pull --ff-only / merge' : '当前分支还没有上游分支'}
                  onClick={() => void doPull()}
                >
                  {busy === 'pull' ? '拉取中…' : '拉取 Pull'}
                </TipButton>
                <TipButton
                  size="small"
                  loading={busy === 'push'}
                  disabled={blocked}
                  tip="执行 git push（不会强推）"
                  onClick={() => void doPush()}
                >
                  {busy === 'push' ? '推送中…' : '推送 Push'}
                </TipButton>
                <TipButton
                  size="small"
                  loading={busy === 'stash'}
                  disabled={blocked || st.dirty === 0}
                  tip="git stash push -u：把当前改动暂存起来"
                  onClick={() => void doStash()}
                >
                  {busy === 'stash' ? '暂存中…' : '暂存 Stash'}
                </TipButton>
                <TipButton
                  size="small"
                  disabled={!!busy || running}
                  tip="查看 / 恢复 / 删除 stash 列表"
                  onClick={() => void openStashModal()}
                >
                  Stash 列表{st.stashCount > 0 ? ` (${st.stashCount})` : ''}
                </TipButton>
                {(busy === 'pull' || busy === 'push' || busy === 'fetch' || fetching) && (
                  <TipButton
                    size="small"
                    tip="终止正在进行的 git fetch / pull / push 进程"
                    onClick={() => void doCancel()}
                  >
                    取消
                  </TipButton>
                )}
                <TipButton
                  size="small"
                  icon={<BranchesOutlined />}
                  disabled={!!busy || running}
                  tip="查看 / 切换 / 新建本地分支"
                  onClick={() => void openBranches()}
                >
                  分支…
                </TipButton>
              </Space>
            </Flex>
          )}

          {st?.isGit && remotePath && !matchLink && (
            <Alert
              className="gp-banner-alert"
              banner
              showIcon
              type={glConfigured ? 'info' : 'warning'}
              message={glConfigured
                ? `本地 remote 指向 ${remotePath}，未匹配到已绑定的 GitLab 仓库；可在「GitLab 消息 → 仓库绑定」里绑定对应项目。`
                : `本地 remote 指向 ${remotePath}；还没配置 GitLab（去设置里填地址和 Token，再在 GitLab 消息里绑定仓库）。`}
            />
          )}
          {running && st?.isGit && (
            <Alert
              className="gp-banner-alert"
              banner
              showIcon
              type="info"
              message="智能体正在执行任务，提交 / 拉取 / 推送暂时禁用，等这一轮结束再操作。"
            />
          )}
          {st?.isGit && st.merging && (
            <Alert
              className="gp-banner-alert"
              banner
              showIcon
              type="error"
              message={st.conflicts.length > 0
                ? `还有 ${st.conflicts.length} 个冲突文件待解决${st.mergeInProgress ? '（合并中）' : '（来自 stash pop）'}`
                : st.mergeInProgress
                  ? '合并冲突已全部解决，请完成合并提交'
                  : 'stash 冲突已全部解决，可提交改动'}
              action={(
                <Space size={6} wrap>
                  {st.conflicts.length > 0 ? (
                    <Button size="small" type="primary" onClick={() => { setConflictFiles(st.conflicts); setConflictOpen(true); }}>
                      处理冲突
                    </Button>
                  ) : st.mergeInProgress ? (
                    <Button
                      size="small"
                      type="primary"
                      loading={conflictBusy === 'continue'}
                      disabled={!!conflictBusy}
                      onClick={() => void finishMerge()}
                    >
                      {conflictBusy === 'continue' ? '合并中…' : '完成合并'}
                    </Button>
                  ) : null}
                  {st.mergeInProgress && (
                    <Button
                      size="small"
                      loading={conflictBusy === 'abort'}
                      disabled={!!conflictBusy}
                      onClick={() => void abortMerge()}
                    >
                      终止合并
                    </Button>
                  )}
                </Space>
              )}
            />
          )}
          {!st?.isGit && !loading && (
            <div className="gp-empty-wrap">
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="绑定一个 Git 仓库目录后，这里会显示分支、改动、提交历史和拉取/推送。"
              />
            </div>
          )}

          {st?.isGit && tab === 'changes' && (
            <div className="git-body git-changes">
              <div className="git-file-list">
                {st.files.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="工作区干净，没有未提交的改动。" />
                ) : st.files.map((f) => (
                  <div key={f.path} className={`git-file-row ${f.staged ? 'staged' : ''}`} title={f.path}>
                    <div
                      className="git-file-main"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('.ant-checkbox-wrapper')) return;
                        if (!blocked) void toggleStage(f);
                      }}
                    >
                      <Checkbox
                        checked={f.staged}
                        disabled={blocked}
                        onChange={() => void toggleStage(f)}
                      />
                      <Tag className={`gp-st ${f.status}`}>{STATUS_TEXT[f.status] ?? 'M'}</Tag>
                      <span className="git-file-path">{f.path}</span>
                      <span className="git-file-state">{f.staged ? '已暂存' : '未暂存'}</span>
                    </div>
                    <div className="git-file-actions">
                      {!f.untracked && (
                        <Tooltip title="查看改动并按块（hunk）暂存 / 取消暂存">
                          <Button
                            size="small"
                            className="git-file-btn"
                            disabled={!!busy}
                            onClick={() => void loadFileDiff(f.path, f.staged ? 'cached' : 'unstaged')}
                          >
                            按块
                          </Button>
                        </Tooltip>
                      )}
                      <Tooltip title="丢弃这个文件的改动（会二次确认）">
                        <Button
                          size="small"
                          danger
                          className="git-file-btn danger"
                          disabled={blocked}
                          onClick={() => void doDiscard(f.path)}
                        >
                          丢弃
                        </Button>
                      </Tooltip>
                    </div>
                  </div>
                ))}
              </div>
              <div className="git-commit-box">
                <div className="git-commit-head">
                  <span>提交说明</span>
                  <span className="sub">{staged.length > 0 ? `已暂存 ${staged.length} 个文件` : '先勾选要提交的文件'}</span>
                </div>
                <Input.TextArea
                  rows={3}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  placeholder="例如：fix: 修复批量更新缺少事务的问题"
                  style={{ resize: 'none' }}
                />
                <div className="git-commit-actions">
                  <Space className="git-commit-actions-left" size={6} wrap>
                    <TipButton
                      size="small"
                      disabled={staged.length === 0}
                      tip="查看暂存区 diff（git diff --cached）"
                      onClick={() => void openCachedDiff()}
                    >
                      查看暂存区 diff
                    </TipButton>
                    <TipButton
                      size="small"
                      loading={busy === 'undo'}
                      disabled={blocked || log.length === 0}
                      tip="git reset --soft HEAD~1：撤销上一次提交，改动保留在暂存区"
                      onClick={() => void doUndoCommit()}
                    >
                      {busy === 'undo' ? '撤销中…' : '撤销上次提交'}
                    </TipButton>
                  </Space>
                  <Button
                    type="primary"
                    loading={busy === 'commit'}
                    disabled={blocked || !message.trim() || staged.length === 0}
                    onClick={() => void doCommit()}
                  >
                    {busy === 'commit' ? '提交中…' : `提交 Commit${staged.length ? ` (${staged.length})` : ''}`}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {st?.isGit && tab === 'history' && (
            <div className="git-body git-history">
              <div className="git-log-list">
                {log.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有提交记录。" />
                ) : log.map((c) => (
                  <Button
                    key={c.hash}
                    type="text"
                    className={`git-log-row gp-log-row ${detailHash === c.hash ? 'on' : ''}`}
                    onClick={() => void openCommit(c.hash)}
                    title={c.hash}
                  >
                    <code>{c.short}</code>
                    <span className="t">{c.subject}</span>
                    <span className="s">{c.author} · {fmtCommitTime(c.date)}{c.refs ? ` · ${c.refs}` : ''}</span>
                  </Button>
                ))}
              </div>
              <div className="git-commit-detail">
                {detailBusy ? (
                  <Flex className="gp-center-state" align="center" justify="center" gap={8}>
                    <Spin size="small" />
                    <span>正在读取提交详情…</span>
                  </Flex>
                ) : !detail ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择左侧一次提交查看文件与 diff。" />
                ) : detail.error ? (
                  <Alert type="error" showIcon message={detail.error} />
                ) : detail.commit && (
                  <>
                    <div className="git-detail-meta">
                      <b>{detail.commit.subject}</b>
                      <span>{detail.commit.author} · {fmtCommitTime(detail.commit.date)} · <code>{detail.commit.short}</code></span>
                      {detail.commit.body && <pre className="git-detail-body">{detail.commit.body}</pre>}
                    </div>
                    <div className="git-detail-files">
                      {detail.files.map((f) => (
                        <div key={f.path} className="git-detail-file">
                          <Tag className={`gp-st ${f.status === 'A' || f.status === 'added' ? 'added' : f.status === 'D' || f.status === 'deleted' ? 'deleted' : 'modified'}`}>
                            {String(f.status || 'M').slice(0, 1)}
                          </Tag>
                          <span className="p">{f.path}</span>
                          <span className="stat"><b className="add">+{f.additions}</b> <b className="del">−{f.deletions}</b></span>
                        </div>
                      ))}
                    </div>
                    <pre className="git-detail-diff">{detail.diff || '（没有 diff 内容）'}</pre>
                  </>
                )}
              </div>
            </div>
          )}

          {(output || error) && (
            <div className="git-output">
              <div className="git-output-head">
                <span>{error ? `错误：${error}` : '命令输出'}</span>
                {output && <Button size="small" onClick={copyOutput}>{copied ? '已复制' : '复制输出'}</Button>}
              </div>
              {output && <pre>{output}</pre>}
            </div>
          )}
        </Drawer>
      </AntdThemeProvider>

      {conflictOpen && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width="min(1080px, 96vw)"
            title="处理合并冲突"
            closable={false}
            maskClosable={false}
            keyboard={false}
            classNames={{ root: 'gp-modal-root' }}
            styles={{ body: { padding: '12px 16px' } }}
            footer={(
              <Flex align="center" gap={8} style={{ width: '100%' }}>
                {st?.mergeInProgress ? (
                  <Button loading={conflictBusy === 'abort'} disabled={!!conflictBusy} onClick={() => void abortMerge()}>
                    {conflictBusy === 'abort' ? '终止中…' : '终止合并'}
                  </Button>
                ) : (
                  <Button disabled={!!conflictBusy} onClick={() => setConflictOpen(false)}>关闭</Button>
                )}
                <span style={{ flex: 1 }} />
                {st?.mergeInProgress && (
                  <Button
                    type="primary"
                    loading={conflictBusy === 'continue'}
                    disabled={!!conflictBusy || conflictFiles.length > 0}
                    onClick={() => void finishMerge()}
                  >
                    {conflictBusy === 'continue' ? '合并中…' : '完成合并并提交'}
                  </Button>
                )}
                {!st?.mergeInProgress && stashConflictRef && (
                  <TipButton
                    type="primary"
                    loading={conflictBusy === 'continue'}
                    disabled={!!conflictBusy || conflictFiles.length > 0 || !(st?.staged)}
                    tip={`提交解决冲突后的改动并删除 ${stashConflictRef}`}
                    onClick={() => void doStashFinish()}
                  >
                    {conflictBusy === 'continue' ? '处理中…' : '提交并清理 Stash'}
                  </TipButton>
                )}
              </Flex>
            )}
          >
            <div className="gp-conflict-body">
              <Typography.Paragraph type="secondary" className="gp-modal-desc">
                左侧是冲突文件，右侧对照「本地版本（ours，左）」和「远程版本（theirs，右）」的差异；可以整体采用某一版本，也可以用外部编辑器手动改好后点「标记已解决」。
              </Typography.Paragraph>
              {conflictFiles.length === 0 ? (
                <div className="git-conflict-done">
                  {st?.mergeInProgress
                    ? '所有冲突已解决，可以点「完成合并并提交」。'
                    : stashConflictRef
                      ? `所有冲突已解决，可以点「提交并清理 Stash」把改动提交并删除 ${stashConflictRef}。`
                      : '所有冲突已解决。'}
                </div>
              ) : (
                <div className="git-conflict-layout">
                  <div className="git-conflict-list">
                    {conflictFiles.map((file) => (
                      <Button
                        key={file}
                        type="text"
                        className={`git-conflict-item gp-conflict-item ${conflictSelected === file ? 'on' : ''}`}
                        onClick={() => void loadConflictDiff(file)}
                        title={file}
                      >
                        <Tag className="gp-st conflict">U</Tag>
                        <span className="p">{file}</span>
                      </Button>
                    ))}
                    {conflictDone.length > 0 && (
                      <div className="git-conflict-resolved">
                        已解决：{conflictDone.join('、')}
                      </div>
                    )}
                  </div>
                  <div className="git-conflict-view">
                    {conflictSelected && (
                      <div className="git-conflict-view-head">
                        <div className="p" title={conflictSelected}>{conflictSelected}</div>
                        <Flex className="git-conflict-view-actions" gap={6} wrap>
                          <TipButton
                            size="small"
                            loading={conflictBusy === `${conflictSelected}:ours`}
                            disabled={!!conflictBusy}
                            tip="用本地当前分支的内容覆盖该文件"
                            onClick={() => void resolveConflict(conflictSelected, 'ours')}
                          >
                            {conflictBusy === `${conflictSelected}:ours` ? '处理中…' : '用本地版本'}
                          </TipButton>
                          <TipButton
                            size="small"
                            loading={conflictBusy === `${conflictSelected}:theirs`}
                            disabled={!!conflictBusy}
                            tip="用拉取下来的远程内容覆盖该文件"
                            onClick={() => void resolveConflict(conflictSelected, 'theirs')}
                          >
                            {conflictBusy === `${conflictSelected}:theirs` ? '处理中…' : '用远程版本'}
                          </TipButton>
                          <TipButton
                            size="small"
                            disabled={!!conflictBusy}
                            tip="在资源管理器中显示该文件"
                            onClick={() => void openConflictInExplorer(conflictSelected)}
                          >
                            打开所在位置
                          </TipButton>
                          <TipButton
                            size="small"
                            disabled={!!conflictBusy}
                            tip="用系统默认编辑器打开，改完回来点「标记已解决」"
                            onClick={() => void openConflictExternally(conflictSelected)}
                          >
                            用外部编辑器打开
                          </TipButton>
                          <TipButton
                            size="small"
                            type="primary"
                            loading={conflictBusy === `mark:${conflictSelected}`}
                            disabled={!!conflictBusy}
                            tip="编辑完并去掉冲突标记后，标记为已解决"
                            onClick={() => void markResolved(conflictSelected)}
                          >
                            {conflictBusy === `mark:${conflictSelected}` ? '标记中…' : '标记已解决'}
                          </TipButton>
                        </Flex>
                      </div>
                    )}
                    {conflictDiffBusy ? (
                      <Flex className="gp-center-state" align="center" justify="center" gap={8}>
                        <Spin size="small" />
                        <span>正在读取两边版本…</span>
                      </Flex>
                    ) : conflictDiffError ? (
                      <Alert type="error" showIcon message={conflictDiffError} />
                    ) : conflictDiff?.error ? (
                      <Alert type="error" showIcon message={conflictDiff.error} />
                    ) : conflictDiff && (
                      <>
                        <div className="git-conflict-legend">
                          <span className="ours">左：本地版本（ours）</span>
                          <span className="theirs">右：远程版本（theirs）</span>
                          {(conflictDiff.ours.binary || conflictDiff.theirs.binary) && <em>二进制文件无法预览 diff</em>}
                          {!conflictDiff.ours.exists && <em>本地已删除该文件</em>}
                          {!conflictDiff.theirs.exists && <em>远程已删除该文件</em>}
                          {(conflictDiff.ours.truncated || conflictDiff.theirs.truncated) && <em>文件过大，仅预览前 200K 字符</em>}
                        </div>
                        {(conflictDiff.ours.binary || conflictDiff.theirs.binary) ? (
                          <Empty
                            image={Empty.PRESENTED_IMAGE_SIMPLE}
                            description="二进制文件，无法显示差异，请用外部编辑器处理或直接选择保留某一版本。"
                          />
                        ) : (
                          <ConflictDiffView
                            path={conflictSelected ?? conflictDiff.path}
                            ours={conflictDiff.ours}
                            theirs={conflictDiff.theirs}
                            dark={dark}
                          />
                        )}
                      </>
                    )}
                  </div>
                </div>
              )}
              {error && <Alert type="error" showIcon message={`错误：${error}`} />}
            </div>
          </Modal>
        </AntdThemeProvider>
      )}

      {fileDiffTarget && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width="min(880px, 94vw)"
            closable={false}
            maskClosable={false}
            keyboard={false}
            footer={null}
            classNames={{ root: 'gp-modal-root', body: 'gp-diff-modal-body' }}
            styles={{ body: { padding: 0 } }}
            title={<span>文件改动 <span className="git-diff-file">{fileDiffTarget.file}</span></span>}
          >
            <Typography.Paragraph type="secondary" className="gp-modal-desc gp-diff-desc">
              可以逐块（hunk）暂存或取消暂存；新文件不支持按块暂存，请用整文件勾选。
            </Typography.Paragraph>
            <Flex className="git-toolbar" align="center" justify="space-between" gap={10} wrap style={{ borderTop: '1px solid var(--border-soft)' }}>
              <Segmented
                className="gp-seg"
                value={fileDiffTarget.scope}
                onChange={(value) => void loadFileDiff(fileDiffTarget.file, value as 'unstaged' | 'cached')}
                options={[
                  { value: 'unstaged', label: '未暂存改动' },
                  { value: 'cached', label: '已暂存改动' },
                ]}
              />
              <Space className="git-actions" size={6} wrap>
                <TipButton
                  size="small"
                  disabled={fileDiffBusy || hunkBusy !== null || running}
                  onClick={() => { setFileDiffTarget(null); setFileDiff(null); }}
                >
                  关闭
                </TipButton>
              </Space>
            </Flex>
            <div className="git-diff-body">
              {fileDiffBusy ? (
                <Flex className="gp-center-state" align="center" justify="center" gap={8}>
                  <Spin size="small" />
                  <span>正在读取改动…</span>
                </Flex>
              ) : fileDiffError ? (
                <Alert type="error" showIcon message={fileDiffError} />
              ) : fileDiff?.error ? (
                <Alert type="error" showIcon message={fileDiff.error} />
              ) : fileDiff?.notice ? (
                <Alert type="info" showIcon message={fileDiff.notice} />
              ) : fileDiff?.binary ? (
                <Empty
                  image={Empty.PRESENTED_IMAGE_SIMPLE}
                  description="二进制文件不支持按块暂存，请用整文件勾选或外部编辑器处理。"
                />
              ) : fileDiff && fileDiff.hunks.length === 0 ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可显示的改动块。" />
              ) : fileDiff && fileDiff.hunks.map((h) => (
                <div key={h.index} className="git-hunk">
                  <div className="git-hunk-head">
                    <span>{h.header}</span>
                    <Button
                      size="small"
                      loading={hunkBusy === h.index}
                      disabled={hunkBusy !== null || running || !!st?.merging}
                      onClick={() => void doStageHunk(h.index)}
                    >
                      {hunkBusy === h.index ? '处理中…' : fileDiffTarget.scope === 'cached' ? '取消暂存此块' : '暂存此块'}
                    </Button>
                  </div>
                  <div className="git-hunk-lines">
                    {h.lines.map((line, i) => (
                      <div key={i} className={`git-hunk-line ${line.type}`}>
                        {line.type === 'add' ? '+' : line.type === 'del' ? '-' : line.type === 'ctx' ? ' ' : ''}
                        {line.text}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Modal>
        </AntdThemeProvider>
      )}

      {cachedOpen && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width="min(880px, 94vw)"
            closable={false}
            maskClosable={false}
            keyboard={false}
            classNames={{ root: 'gp-modal-root' }}
            title={<span>暂存区 diff <span className="git-diff-file">git diff --cached</span></span>}
            footer={(
              <Flex align="center" gap={8} style={{ width: '100%' }}>
                <Button
                  disabled={!cachedPatch}
                  onClick={() => {
                    void navigator.clipboard.writeText(cachedPatch).then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1500);
                    }).catch(() => { /* ignore */ });
                  }}
                >
                  {copied ? '已复制' : '复制 diff'}
                </Button>
                <span style={{ flex: 1 }} />
                <Button disabled={cachedBusy} onClick={() => setCachedOpen(false)}>关闭</Button>
              </Flex>
            )}
          >
            <Typography.Paragraph type="secondary" className="gp-modal-desc">
              提交前确认暂存区里到底包含哪些改动。
            </Typography.Paragraph>
            <div className="gp-cached-body">
              {cachedBusy ? (
                <Flex className="gp-center-state" align="center" justify="center" gap={8}>
                  <Spin size="small" />
                  <span>正在读取暂存区 diff…</span>
                </Flex>
              ) : cachedPatch ? (
                <pre className="git-detail-diff">{cachedPatch}</pre>
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂存区没有改动。" />
              )}
            </div>
          </Modal>
        </AntdThemeProvider>
      )}

      {branchesOpen && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width="min(560px, 94vw)"
            closable={false}
            maskClosable={false}
            keyboard={false}
            classNames={{ root: 'gp-modal-root' }}
            title="分支管理"
            footer={(
              <Flex align="center" gap={8} style={{ width: '100%' }}>
                <span style={{ flex: 1 }} />
                <Button disabled={!!branchBusy} onClick={() => setBranchesOpen(false)}>关闭</Button>
              </Flex>
            )}
          >
            <Typography.Paragraph type="secondary" className="gp-modal-desc">
              切换 / 新建分支都会二次确认并显示将执行的命令；工作区有未提交改动时请先提交或 Stash。
            </Typography.Paragraph>
            {st && st.dirty > 0 && (
              <Alert
                type="warning"
                showIcon
                message={`工作区还有 ${st.dirty} 个未提交改动，切换前请先提交或点「暂存 Stash」。`}
                style={{ marginBottom: 8 }}
              />
            )}
            {branchBusy === 'load' ? (
              <Flex className="gp-center-state" align="center" justify="center" gap={8}>
                <Spin size="small" />
                <span>正在读取分支…</span>
              </Flex>
            ) : (
              <div className="git-branch-list">
                {branches.length === 0 && (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有本地分支（空仓库请先提交一次）。" />
                )}
                {branches.map((b) => (
                  <div key={b.name} className={`git-branch-row ${b.current ? 'on' : ''}`}>
                    <div className="p">
                      <b>{b.name}</b>
                      {b.current && <Tag color="success" className="cap-src real">当前</Tag>}
                      {b.upstream && <span className="sub"> → {b.upstream}</span>}
                    </div>
                    {!b.current && (
                      <TipButton
                        size="small"
                        loading={branchBusy === b.name}
                        disabled={!!branchBusy || !!st?.dirty || running || !!st?.merging}
                        tip={st?.dirty ? '工作区有未提交改动，请先提交或 Stash' : `git checkout ${b.name}`}
                        onClick={() => void doSwitchBranch(b.name)}
                      >
                        {branchBusy === b.name ? '切换中…' : '切换'}
                      </TipButton>
                    )}
                  </div>
                ))}
              </div>
            )}
            <div className="git-branch-new">
              <Input
                value={newBranch}
                onChange={(e) => setNewBranch(e.target.value)}
                placeholder="新分支名，例如 feature/xxx"
                onKeyDown={(e) => { if (e.key === 'Enter') void doCreateBranch(); }}
              />
              <Button
                type="primary"
                loading={branchBusy === 'create'}
                disabled={!!branchBusy || !newBranch.trim() || running || !!st?.merging}
                onClick={() => void doCreateBranch()}
              >
                {branchBusy === 'create' ? '创建中…' : '新建并切换'}
              </Button>
            </div>
            {error && <Alert type="error" showIcon message={`错误：${error}`} style={{ marginTop: 8 }} />}
          </Modal>
        </AntdThemeProvider>
      )}

      {stashOpen && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width="min(580px, 94vw)"
            closable={false}
            maskClosable={false}
            keyboard={false}
            classNames={{ root: 'gp-modal-root' }}
            title="Stash 列表"
            footer={(
              <Flex align="center" gap={8} style={{ width: '100%' }}>
                <span style={{ flex: 1 }} />
                <Button disabled={!!stashBusy || !!busy} onClick={() => setStashOpen(false)}>关闭</Button>
              </Flex>
            )}
          >
            <Typography.Paragraph type="secondary" className="gp-modal-desc">
              查看、恢复或删除暂存的改动；恢复（git stash pop）产生冲突时会进入冲突处理，解决后可提交并清理对应记录。
            </Typography.Paragraph>
            <div className="gp-stash-head">
              <span className="sub">
                共 {stashEntries.length} 条{st ? ` · 当前工作区 ${st.dirty} 个改动` : ''}
              </span>
              <Button
                size="small"
                loading={busy === 'stash'}
                disabled={!!stashBusy || !!busy || running || (st?.dirty ?? 0) === 0}
                onClick={() => void doStash()}
              >
                暂存当前改动
              </Button>
            </div>
            {stashBusy === 'load' ? (
              <Flex className="gp-center-state" align="center" justify="center" gap={8}>
                <Spin size="small" />
                <span>正在读取 stash…</span>
              </Flex>
            ) : stashEntries.length === 0 ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有 stash 记录。" />
            ) : (
              <div className="git-branch-list">
                {stashEntries.map((s) => (
                  <div key={s.ref} className="git-branch-row">
                    <div className="gp-stash-row-main">
                      <b>{s.ref}</b>
                      <span className="sub">{s.message}</span>
                    </div>
                    <div className="gp-stash-actions">
                      <Button
                        size="small"
                        loading={stashBusy === `pop:${s.ref}`}
                        disabled={!!stashBusy || !!busy || running || !!st?.merging}
                        onClick={() => void doStashPop(s.ref)}
                      >
                        {stashBusy === `pop:${s.ref}` ? '恢复中…' : '恢复'}
                      </Button>
                      <Button
                        size="small"
                        loading={stashBusy === `drop:${s.ref}`}
                        disabled={!!stashBusy || !!busy || running}
                        onClick={() => void doStashDrop(s.ref)}
                      >
                        {stashBusy === `drop:${s.ref}` ? '删除中…' : '删除'}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {error && <Alert type="error" showIcon message={`错误：${error}`} style={{ marginTop: 8 }} />}
          </Modal>
        </AntdThemeProvider>
      )}

      {mrOpen && matchLink && st?.isGit && (
        <AntdThemeProvider>
          <Modal
            open
            centered
            width="min(640px, 94vw)"
            closable={false}
            maskClosable={false}
            keyboard={false}
            classNames={{ root: 'gp-modal-root' }}
            title="创建 Merge Request"
            footer={(
              <Flex align="center" gap={8} style={{ width: '100%' }}>
                <Button disabled={mrBusy} onClick={() => setMrOpen(false)}>{mrResult ? '关闭' : '取消'}</Button>
                <span style={{ flex: 1 }} />
                {mrResult ? (
                  onOpenGitLab && (
                    <Button type="primary" onClick={() => { setMrOpen(false); onClose(); onOpenGitLab(); }}>
                      去 GitLab 页
                    </Button>
                  )
                ) : (
                  <Button
                    type="primary"
                    loading={mrBusy}
                    disabled={mrBusy || !mrForm.title.trim() || !mrForm.target || mrForm.target === st.branch || !st.upstream || st.ahead > 0}
                    onClick={() => void doCreateMr()}
                  >
                    {mrBusy ? '创建中…' : '创建 MR'}
                  </Button>
                )}
              </Flex>
            )}
          >
            <Form layout="vertical" component="div" className="gp-mr-form" requiredMark={false}>
              <Typography.Paragraph type="secondary" className="gp-modal-desc">
                从本地当前分支向 GitLab 项目 {matchLink.projectPath} 创建 MR；MR 只包含已经推送到远程的提交。
              </Typography.Paragraph>
              {(!st.upstream || st.ahead > 0) && (
                <Alert
                  type="warning"
                  showIcon
                  message={`当前分支还有未推送的提交（${!st.upstream ? '未设置上游分支' : `领先远程 ${st.ahead} 个提交`}），请先点 Git 面板的「推送 Push」后再创建 MR。`}
                  style={{ marginBottom: 12 }}
                />
              )}
              <div className="two">
                <Form.Item label="源分支">
                  <Input value={st.branch} readOnly />
                </Form.Item>
                <Form.Item label="目标分支">
                  <Select
                    value={mrForm.target}
                    onChange={(v: string) => setMrForm({ ...mrForm, target: v })}
                    options={mrTargets.length === 0
                      ? [{ value: mrForm.target, label: mrForm.target || '加载中…' }]
                      : mrTargets.map((b) => ({
                        value: b.name,
                        label: `${b.name}${b.default ? '（默认）' : ''}`,
                      }))}
                  />
                </Form.Item>
              </div>
              <Form.Item label="标题">
                <Input
                  value={mrForm.title}
                  onChange={(e) => setMrForm({ ...mrForm, title: e.target.value })}
                  placeholder="MR 标题"
                />
              </Form.Item>
              <div className="two">
                <Form.Item label="指派给（可选）">
                  <Select
                    value={mrForm.assigneeId}
                    onChange={(v: string) => setMrForm({ ...mrForm, assigneeId: v })}
                    options={[
                      { value: '', label: '不指派' },
                      ...mrMembers.map((m) => ({
                        value: String(m.id),
                        label: `${m.name} (@${m.username})`,
                      })),
                    ]}
                  />
                </Form.Item>
                <Form.Item label="标签（逗号分隔，可选）">
                  <Input
                    value={mrForm.labels}
                    onChange={(e) => setMrForm({ ...mrForm, labels: e.target.value })}
                    placeholder="例如 review-needed, hotfix"
                  />
                </Form.Item>
              </div>
              <Form.Item>
                <Checkbox
                  checked={mrForm.removeSourceBranch}
                  onChange={(e) => setMrForm({ ...mrForm, removeSourceBranch: e.target.checked })}
                >
                  合并后删除源分支
                </Checkbox>
              </Form.Item>
              <Form.Item label="描述（可选）">
                <Input.TextArea
                  rows={4}
                  value={mrForm.description}
                  onChange={(e) => setMrForm({ ...mrForm, description: e.target.value })}
                  placeholder="变更说明、测试方式等"
                />
              </Form.Item>
              {mrError && <Alert type="error" showIcon message={`错误：${mrError}`} style={{ marginBottom: 8 }} />}
              {mrResult && (
                <Alert
                  className="gp-mr-result"
                  type="success"
                  showIcon
                  message={(
                    <span>
                      MR !{mrResult.iid} 已创建：{mrResult.title}
                      {mrResult.webUrl && <> · <a href={mrResult.webUrl} target="_blank" rel="noreferrer">打开 MR</a></>}
                    </span>
                  )}
                />
              )}
            </Form>
          </Modal>
        </AntdThemeProvider>
      )}
    </>
  );
}
