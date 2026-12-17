import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderGit2,
  FolderX,
  Loader2,
  Lock,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { AppErrorInfo, DeleteWorktreeInput, RepositoryInfo, WorktreeInfo } from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import { AlertBox, Modal } from './Modal';

interface DeleteWorktreeModalProps {
  worktree: WorktreeInfo;
  repoId: string;
  repoName: string;
  onClose: () => void;
  onConfirm: (input: DeleteWorktreeInput) => Promise<void>;
  onRepositoryUpdated: (repo: RepositoryInfo) => void;
  onOpenFolder: (path: string) => Promise<boolean>;
}

export function DeleteWorktreeModal({
  worktree,
  repoId,
  repoName,
  onClose,
  onConfirm,
  onRepositoryUpdated,
  onOpenFolder,
}: DeleteWorktreeModalProps) {
  const [fresh, setFresh] = useState<WorktreeInfo>(worktree);
  const [checking, setChecking] = useState(true);
  const [checkError, setCheckError] = useState<AppErrorInfo | null>(null);
  const [forceMode, setForceMode] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<AppErrorInfo | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const repo = await call(window.gtm.repositories.refresh(repoId));
        if (!active) return;
        onRepositoryUpdated(repo);
        const latest = repo.worktrees.find((item) => item.path === worktree.path);
        if (latest) setFresh(latest);
        else {
          setCheckError({
            code: 'WORKTREE_GONE',
            message: '这个工作区已经不在仓库的 Worktree 列表中。',
            solution: '请关闭对话框并刷新工作区列表。',
          });
        }
      } catch (error) {
        if (!active) return;
        const info = toErrorInfo(error);
        if (info.code !== 'CANCELLED') setCheckError(info);
      } finally {
        if (active) setChecking(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [repoId, worktree.path, onRepositoryUpdated]);

  const counts = fresh.changes;
  const needsForce = fresh.dirty || fresh.locked || fresh.state === 'error';
  const unavailable = fresh.missing || fresh.isMain || checkError?.code === 'WORKTREE_GONE';
  const typedMatches = confirmText.trim() === fresh.name;
  const canForce = acknowledged && typedMatches && !submitting && !checking;

  const summary = useMemo(() => {
    const parts: string[] = [];
    if (counts.modified > 0) parts.push(`修改 ${counts.modified}`);
    if (counts.added > 0) parts.push(`新增 ${counts.added}`);
    if (counts.deleted > 0) parts.push(`删除 ${counts.deleted}`);
    return parts.join(' · ');
  }, [counts.modified, counts.added, counts.deleted]);

  const runDelete = async (force: boolean) => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onConfirm({ repoId, path: fresh.path, force });
      onClose();
    } catch (error) {
      setSubmitError(toErrorInfo(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handleOpenFolder = async () => {
    const opened = await onOpenFolder(fresh.path);
    if (opened) onClose();
  };

  const handleAdvanced = () => {
    setSubmitError(null);
    setAcknowledged(false);
    setConfirmText('');
    setForceMode(true);
  };

  const footer = forceMode ? undefined : unavailable ? (
    <button type="button" className="btn btn-secondary" onClick={onClose}>
      关闭
    </button>
  ) : (
    <>
      <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
        取消
      </button>
      {needsForce ? (
        <button
          type="button"
          className="btn btn-danger"
          onClick={handleAdvanced}
          disabled={checking || submitting}
          data-testid="delete-open-force"
        >
          <ShieldAlert size={15} /> 高级：强制删除…
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => void runDelete(false)}
          disabled={checking || submitting}
          data-testid="delete-confirm"
        >
          {submitting ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />}
          {submitting ? '正在删除…' : '删除工作区'}
        </button>
      )}
    </>
  );

  return (
    <Modal
      title={forceMode ? '确认强制删除工作区' : '删除工作区'}
      eyebrow={repoName}
      icon={forceMode ? ShieldAlert : fresh.missing ? FolderX : Trash2}
      tone={forceMode ? 'danger' : 'danger'}
      size="md"
      busy={submitting}
      onClose={onClose}
      footer={footer}
    >
      <div className="delete-dialog">
        <div className="target-card">
          <span className={`target-icon ${fresh.missing ? 'is-missing' : fresh.locked ? 'is-locked' : fresh.dirty ? 'is-dirty' : 'is-clean'}`}>
            <FolderGit2 size={20} />
          </span>
          <div className="target-info">
            <div className="target-name">
              {fresh.name}
              <span className="badge badge-neutral">{fresh.isMain ? '主工作区' : '附属工作区'}</span>
              {fresh.locked ? (
                <span className="badge badge-purple">
                  <Lock size={11} /> 已锁定
                </span>
              ) : null}
            </div>
            <div className="target-branch">
              <code>{fresh.branch || '分离 HEAD'}</code>
              {fresh.isDetached ? <span className="muted">（未关联分支）</span> : null}
            </div>
          </div>
        </div>

        <dl className="info-list">
          <div>
            <dt>工作区路径</dt>
            <dd className="mono">{fresh.path}</dd>
          </div>
          <div>
            <dt>关联分支</dt>
            <dd className="mono">{fresh.branch || '（分离 HEAD）'}</dd>
          </div>
        </dl>

        {checking ? (
          <div className="checking-row">
            <Loader2 size={15} className="spin" /> 正在检查最新的修改状态…
          </div>
        ) : null}

        {checkError && checkError.code !== 'WORKTREE_GONE' ? (
          <AlertBox tone="warning" title="无法确认最新的修改状态">
            <div>{checkError.message}</div>
            <div className="alert-solution">删除时 Git 还会再次检查；也可以在关闭后刷新列表再试。</div>
          </AlertBox>
        ) : null}

        {fresh.missing ? (
          <AlertBox tone="warning" title="工作区目录已经不存在">
            <div>这个 Worktree 的磁盘目录已被外部删除或移动，属于失效记录。</div>
            <div className="alert-solution">请关闭此窗口，然后在工作区列表顶部使用“清理失效记录”移除元数据；不需要强制删除命令。</div>
          </AlertBox>
        ) : null}

        {checkError?.code === 'WORKTREE_GONE' ? (
          <AlertBox tone="warning" title="工作区已不存在">
            {checkError.message} {checkError.solution}
          </AlertBox>
        ) : null}

        {!checking && !fresh.missing && !unavailable && fresh.dirty ? (
          <AlertBox
            tone="warning"
            title={`检测到 ${counts.total} 个未提交的修改`}
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void handleOpenFolder()}>
                <ExternalLink size={13} /> 前往工作区处理修改
              </button>
            }
          >
            <div className="dirty-summary">{summary || '工作区存在未提交的修改'}</div>
            <div className="dirty-stats">
              <span>已暂存 <strong>{counts.staged}</strong></span>
              <span>未暂存 <strong>{counts.unstaged}</strong></span>
              <span>未跟踪 <strong>{counts.untracked}</strong></span>
            </div>
            <div className="alert-solution">为避免丢失代码，普通删除已停用。请先在工作区中提交、暂存或清理这些修改。</div>
          </AlertBox>
        ) : null}

        {!checking && !fresh.missing && !unavailable && !fresh.dirty && fresh.locked ? (
          <AlertBox tone="warning" title="工作区已锁定">
            <div>
              锁定原因：{fresh.lockReason || '未填写'}
            </div>
            <div className="alert-solution">锁定的工作区不会被普通删除；请先确认锁定原因，确需移除时使用高级强制删除。</div>
          </AlertBox>
        ) : null}

        {!checking && !fresh.missing && !unavailable && !fresh.dirty && !fresh.locked && fresh.state === 'error' ? (
          <AlertBox tone="warning" title="工作区状态异常">
            <div>{fresh.error || '无法读取工作区状态。'}</div>
            <div className="alert-solution">请先刷新确认；如确认目录可以安全移除，可使用高级强制删除。</div>
          </AlertBox>
        ) : null}

        {!checking && !unavailable && !needsForce ? (
          <div className="clean-note">
            <CheckCircle2 size={16} /> 工作区干净，没有未提交的修改。
          </div>
        ) : null}

        {!forceMode && !unavailable ? (
          <>
            <div className="scope-note">
              <strong>删除 Worktree 不等于删除分支。</strong>
              <span>
                删除后会从磁盘移除这个工作区目录，但关联分支 <code>{fresh.branch || '（无）'}</code> 会保留，也不会触碰主工作区。如需删除分支，请前往“分支管理”单独操作。
              </span>
            </div>
            {!needsForce && !checking ? (
              <button type="button" className="link-btn subtle" onClick={handleAdvanced} data-testid="delete-open-advanced">
                <ShieldAlert size={13} /> 高级选项：强制删除这个工作区…
              </button>
            ) : null}
          </>
        ) : null}

        {submitError && !forceMode ? (
          <AlertBox tone="error" title="删除失败">
            <div>{submitError.message}</div>
            {submitError.detail ? <div className="alert-detail">{submitError.detail}</div> : null}
            {submitError.solution ? <div className="alert-solution">{submitError.solution}</div> : null}
          </AlertBox>
        ) : null}

        {forceMode ? (
          <div className="force-panel">
            <AlertBox tone="error" title="强制删除会丢弃未提交的修改">
              <div>Git 会直接移除工作区目录，未提交的修改和未跟踪的文件将永久丢失，无法撤销。</div>
              {fresh.dirty ? <div className="dirty-summary force-dirty">当前有 {counts.total} 个未提交的修改：{summary}</div> : null}
              {fresh.locked ? <div className="force-dirty">该工作区当前处于锁定状态（{fresh.lockReason || '未填写原因'}）。</div> : null}
              <div className="alert-solution">关联分支不会被删除。确认前请确保重要修改已经备份到其他位置。</div>
            </AlertBox>
            <label className="check-row">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={submitting}
                data-testid="force-confirm-check"
              />
              <span>我已知晓强制删除可能丢弃未提交的修改，并且无法恢复。</span>
            </label>
            <label className="form-field">
              <span className="field-label">
                第二步确认：输入工作区目录名 <code>{fresh.name}</code>
              </span>
              <input
                className="text-input mono"
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                placeholder={fresh.name}
                spellCheck={false}
                autoComplete="off"
                disabled={submitting}
                data-testid="force-confirm-input"
                autoFocus
              />
            </label>
            {submitError ? (
              <AlertBox tone="error" title="强制删除失败">
                <div>{submitError.message}</div>
                {submitError.detail ? <div className="alert-detail">{submitError.detail}</div> : null}
                {submitError.solution ? <div className="alert-solution">{submitError.solution}</div> : null}
              </AlertBox>
            ) : null}
            <div className="force-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setForceMode(false)} disabled={submitting}>
                返回
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => void runDelete(true)}
                disabled={!canForce}
                title={!acknowledged ? '请先勾选确认项' : !typedMatches ? '请输入完整的工作区目录名' : undefined}
                data-testid="force-confirm-submit"
              >
                {submitting ? <Loader2 size={15} className="spin" /> : <ShieldAlert size={15} />}
                {submitting ? '正在强制删除…' : '强制删除工作区'}
              </button>
            </div>
            <div className="force-footnote">
              <AlertTriangle size={13} /> 这是不可撤销的高级操作，仅在你确认工作区可以安全移除时使用。
            </div>
          </div>
        ) : null}

        {fresh.isMain && !fresh.missing ? (
          <AlertBox tone="info" title="不能删除主工作区">
            主工作区对应仓库本身。如果你不想继续管理它，请使用“移除仓库”，磁盘上的文件不会被删除。
          </AlertBox>
        ) : null}

        {submitError && unavailable && !forceMode ? (
          <AlertBox tone="error" title="操作失败">
            <div>{submitError.message}</div>
          </AlertBox>
        ) : null}

        {checking ? null : checkError?.code === 'WORKTREE_GONE' ? (
          <div className="force-footnote">
            <XCircle size={13} /> 请关闭后刷新列表。
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
