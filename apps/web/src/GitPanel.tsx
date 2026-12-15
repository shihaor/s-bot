import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchGitCommitDetail, fetchGitConflictFile, fetchGitLog, fetchGitStatus, fetchGitlabLinks, fetchGitlabStatus,
  gitCommitChanges, gitMarkConflictResolved, gitMergeAbort, gitMergeContinue, gitPullRepo, gitPushRepo, gitResolveConflict, gitStageFile,
  openLocalFile, revealFile,
  type GitActionResult, type GitCommitDetail, type GitCommitSummary, type GitConflictContent, type GitFileStatus, type GitStatus, type GlLink,
} from './api';
import monaco, { languageOf, monacoTheme } from './monacoSetup';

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
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    monaco.editor.setTheme(monacoTheme(dark));
    const editor = monaco.editor.createDiffEditor(host, {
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
    const original = monaco.editor.createModel(ours.exists ? ours.text : '', lang);
    const modified = monaco.editor.createModel(theirs.exists ? theirs.text : '', lang);
    editor.setModel({ original, modified });
    return () => {
      editor.dispose();
      original.dispose();
      modified.dispose();
    };
  }, [path, ours, theirs, dark]);
  return <div className="git-conflict-diff" ref={hostRef} />;
}

/** 从 remote URL 里取项目路径：支持 https / ssh / git@host:path 形式 */
function parseRemotePath(url: string): string {
  const s = String(url ?? '').trim();
  if (!s) return '';
  const m1 = s.match(/^(?:https?|ssh|git):\/\/(?:[^@/]+@)?[^/]+\/(.+)$/i);
  if (m1) return decodeURIComponent(m1[1]!).replace(/^\/+/, '').replace(/\.git$/i, '');
  const m2 = s.match(/^[^@\s]+@[^:]+:(.+)$/);
  if (m2) return m2[1]!.replace(/^\/+/, '').replace(/\.git$/i, '');
  return '';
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

  const refresh = useCallback(async (silent = false) => {
    try {
      const [s, l] = await Promise.all([
        fetchGitStatus(conversationId),
        fetchGitLog(conversationId, 30).catch(() => ({ isGit: false, commits: [] as GitCommitSummary[] })),
      ]);
      setSt(s);
      setConflictFiles(s.conflicts ?? []);
      setLog((l as { commits?: GitCommitSummary[] }).commits ?? []);
      setError(s.isGit ? '' : (s.error ?? '当前目录不是 Git 仓库'));
      const [ls, gl] = await Promise.all([
        fetchGitlabLinks().catch(() => [] as GlLink[]),
        fetchGitlabStatus().catch(() => null),
      ]);
      setLinks(ls);
      setGlConfigured(!!gl?.configured);
    } catch (e) {
      if (!silent) setError(String((e as Error).message ?? e));
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => { void refresh(); }, [refresh]);

  const remotePath = useMemo(() => parseRemotePath(st?.remoteUrl ?? ''), [st?.remoteUrl]);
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
    <div className="overlay git-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sheet git-sheet">
        <div className="sheet-head git-head">
          <div className="git-head-main">
            <h3>
              Git
              {st?.isGit && <span className="git-branch-chip">⎇ {branchText}</span>}
              {st?.isGit && st.detached && <span className="cap-src guess">分离 HEAD</span>}
            </h3>
            <p className="git-remote" title={st?.remoteUrl || ''}>
              {loading ? '正在读取仓库…' : !st?.isGit ? (st?.error || '当前目录不是 Git 仓库') : (
                <>
                  <span>{st.remoteName ? `${st.remoteName}: ${st.remoteUrl}` : '未配置远程仓库（remote）'}</span>
                  {st.upstream && <span> · 上游 {st.upstream}</span>}
                  <span> · ↑{st.ahead} ↓{st.behind}</span>
                </>
              )}
            </p>
          </div>
          <div className="git-head-actions">
            {st?.isGit && matchLink && onOpenGitLab && (
              <button className="btn" onClick={() => { onClose(); onOpenGitLab(); }} title={`已匹配 GitLab 项目 ${matchLink.projectPath}`}>
                去 MR 页
              </button>
            )}
            <button className="btn" disabled={!!busy} onClick={() => void refresh()}>刷新</button>
            <button className="btn" onClick={onClose}>关闭</button>
          </div>
        </div>

        {st?.isGit && (
          <div className="git-toolbar">
            <div className="git-tabs">
              <button className={tab === 'changes' ? 'on' : ''} onClick={() => setTab('changes')}>
                改动 {st.dirty > 0 ? <b>{st.dirty}</b> : null}
              </button>
              <button className={tab === 'history' ? 'on' : ''} onClick={() => { setTab('history'); if (!detailHash && log[0]) void openCommit(log[0].hash); }}>
                历史 {log.length > 0 ? <i>{log.length}</i> : null}
              </button>
            </div>
            <div className="git-actions">
              <button className="btn" disabled={blocked || !st.upstream} title={st.upstream ? '执行 git pull --ff-only' : '当前分支还没有上游分支'} onClick={() => void doPull()}>
                {busy === 'pull' ? '拉取中…' : '拉取 Pull'}
              </button>
              <button className="btn" disabled={blocked} title="执行 git push（不会强推）" onClick={() => void doPush()}>
                {busy === 'push' ? '推送中…' : '推送 Push'}
              </button>
            </div>
          </div>
        )}

        {st?.isGit && remotePath && !matchLink && (
          <div className="git-glab-hint">
            {glConfigured
              ? `本地 remote 指向 ${remotePath}，未匹配到已绑定的 GitLab 仓库；可在「GitLab 消息 → 仓库绑定」里绑定对应项目。`
              : `本地 remote 指向 ${remotePath}；还没配置 GitLab（去设置里填地址和 Token，再在 GitLab 消息里绑定仓库）。`}
          </div>
        )}
        {running && st?.isGit && (
          <div className="git-glab-hint">智能体正在执行任务，提交 / 拉取 / 推送暂时禁用，等这一轮结束再操作。</div>
        )}
        {st?.isGit && st.merging && (
          <div className="git-conflict-banner">
            <span>
              {st.conflicts.length > 0
                ? `正在合并中：还有 ${st.conflicts.length} 个冲突文件待解决`
                : '合并冲突已全部解决，请完成合并提交'}
            </span>
            <div className="git-conflict-banner-actions">
              {st.conflicts.length > 0 ? (
                <button className="btn primary" onClick={() => { setConflictFiles(st.conflicts); setConflictOpen(true); }}>
                  处理冲突
                </button>
              ) : (
                <button className="btn primary" disabled={!!conflictBusy} onClick={() => void finishMerge()}>
                  {conflictBusy === 'continue' ? '合并中…' : '完成合并'}
                </button>
              )}
              <button className="btn" disabled={!!conflictBusy} onClick={() => void abortMerge()}>终止合并</button>
            </div>
          </div>
        )}
        {!st?.isGit && !loading && (
          <div className="git-empty">绑定一个 Git 仓库目录后，这里会显示分支、改动、提交历史和拉取/推送。</div>
        )}

        {st?.isGit && tab === 'changes' && (
          <div className="git-body git-changes">
            <div className="git-file-list">
              {st.files.length === 0 ? (
                <div className="git-empty">工作区干净，没有未提交的改动。</div>
              ) : st.files.map((f) => (
                <label key={f.path} className={`git-file-row ${f.staged ? 'staged' : ''}`} title={f.path}>
                  <input
                    type="checkbox"
                    checked={f.staged}
                    disabled={blocked}
                    onChange={() => void toggleStage(f)}
                  />
                  <span className={`git-st ${f.status}`}>{STATUS_TEXT[f.status] ?? 'M'}</span>
                  <span className="git-file-path">{f.path}</span>
                  <span className="git-file-state">{f.staged ? '已暂存' : '未暂存'}</span>
                </label>
              ))}
            </div>
            <div className="git-commit-box">
              <div className="git-commit-head">
                <span>提交说明</span>
                <span className="sub">{staged.length > 0 ? `已暂存 ${staged.length} 个文件` : '先勾选要提交的文件'}</span>
              </div>
              <textarea
                className="input"
                rows={3}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="例如：fix: 修复批量更新缺少事务的问题"
              />
              <div className="git-commit-actions">
                <button
                  className="btn primary"
                  disabled={blocked || !message.trim() || staged.length === 0}
                  onClick={() => void doCommit()}
                >
                  {busy === 'commit' ? '提交中…' : `提交 Commit${staged.length ? ` (${staged.length})` : ''}`}
                </button>
              </div>
            </div>
          </div>
        )}

        {st?.isGit && tab === 'history' && (
          <div className="git-body git-history">
            <div className="git-log-list">
              {log.length === 0 ? (
                <div className="git-empty">还没有提交记录。</div>
              ) : log.map((c) => (
                <button
                  key={c.hash}
                  className={`git-log-row ${detailHash === c.hash ? 'on' : ''}`}
                  onClick={() => void openCommit(c.hash)}
                  title={c.hash}
                >
                  <code>{c.short}</code>
                  <span className="t">{c.subject}</span>
                  <span className="s">{c.author} · {fmtCommitTime(c.date)}{c.refs ? ` · ${c.refs}` : ''}</span>
                </button>
              ))}
            </div>
            <div className="git-commit-detail">
              {detailBusy ? (
                <div className="git-empty">正在读取提交详情…</div>
              ) : !detail ? (
                <div className="git-empty">选择左侧一次提交查看文件与 diff。</div>
              ) : detail.error ? (
                <div className="git-empty">{detail.error}</div>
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
                        <span className={`git-st ${f.status === 'A' || f.status === 'added' ? 'added' : f.status === 'D' || f.status === 'deleted' ? 'deleted' : 'modified'}`}>
                          {String(f.status || 'M').slice(0, 1)}
                        </span>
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
              {output && <button className="btn" onClick={copyOutput}>{copied ? '已复制' : '复制输出'}</button>}
            </div>
            {output && <pre>{output}</pre>}
          </div>
        )}
      </div>

      {conflictOpen && (
        <div className="overlay git-conflict-overlay" onMouseDown={(e) => { e.stopPropagation(); }}>
          <div className="sheet git-conflict-sheet">
            <div className="sheet-head">
              <h3>处理合并冲突</h3>
              <p>左侧是冲突文件，右侧对照「本地版本（ours，左）」和「远程版本（theirs，右）」的差异；可以整体采用某一版本，也可以用外部编辑器手动改好后点「标记已解决」。</p>
            </div>
            <div className="sheet-body git-conflict-body">
              {conflictFiles.length === 0 ? (
                <div className="git-conflict-done">所有冲突已解决，可以点「完成合并并提交」。</div>
              ) : (
                <div className="git-conflict-layout">
                  <div className="git-conflict-list">
                    {conflictFiles.map((file) => (
                      <button
                        key={file}
                        className={`git-conflict-item ${conflictSelected === file ? 'on' : ''}`}
                        onClick={() => void loadConflictDiff(file)}
                        title={file}
                      >
                        <span className="git-st conflict">U</span>
                        <span className="p">{file}</span>
                      </button>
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
                        <div className="git-conflict-view-actions">
                          <button className="btn" disabled={!!conflictBusy} title="用本地当前分支的内容覆盖该文件" onClick={() => void resolveConflict(conflictSelected, 'ours')}>
                            {conflictBusy === `${conflictSelected}:ours` ? '处理中…' : '用本地版本'}
                          </button>
                          <button className="btn" disabled={!!conflictBusy} title="用拉取下来的远程内容覆盖该文件" onClick={() => void resolveConflict(conflictSelected, 'theirs')}>
                            {conflictBusy === `${conflictSelected}:theirs` ? '处理中…' : '用远程版本'}
                          </button>
                          <button className="btn" disabled={!!conflictBusy} title="在资源管理器中显示该文件" onClick={() => void openConflictInExplorer(conflictSelected)}>
                            打开所在位置
                          </button>
                          <button className="btn" disabled={!!conflictBusy} title="用系统默认编辑器打开，改完回来点「标记已解决」" onClick={() => void openConflictExternally(conflictSelected)}>
                            用外部编辑器打开
                          </button>
                          <button className="btn primary" disabled={!!conflictBusy} title="编辑完并去掉冲突标记后，标记为已解决" onClick={() => void markResolved(conflictSelected)}>
                            {conflictBusy === `mark:${conflictSelected}` ? '标记中…' : '标记已解决'}
                          </button>
                        </div>
                      </div>
                    )}
                    {conflictDiffBusy ? (
                      <div className="git-empty">正在读取两边版本…</div>
                    ) : conflictDiffError ? (
                      <div className="git-empty">{conflictDiffError}</div>
                    ) : conflictDiff?.error ? (
                      <div className="git-empty">{conflictDiff.error}</div>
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
                          <div className="git-empty">二进制文件，无法显示差异，请用外部编辑器处理或直接选择保留某一版本。</div>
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
              {error && <div className="git-conflict-error">错误：{error}</div>}
            </div>
            <div className="sheet-foot">
              <button className="btn" disabled={!!conflictBusy} onClick={() => void abortMerge()}>
                {conflictBusy === 'abort' ? '终止中…' : '终止合并'}
              </button>
              <span style={{ flex: 1 }} />
              <button
                className="btn primary"
                disabled={!!conflictBusy || conflictFiles.length > 0 || !st?.merging}
                onClick={() => void finishMerge()}
              >
                {conflictBusy === 'continue' ? '合并中…' : '完成合并并提交'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
