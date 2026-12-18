import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  CircleDot,
  Copy,
  Ellipsis,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Loader2,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppErrorInfo,
  AppSettings,
  BranchInfo,
  BranchList,
  CreateBranchInput,
  DeleteBranchInput,
  RenameBranchInput,
  RepositoryInfo,
  TrackBranchInput,
} from '../shared/types';
import { call, toErrorInfo, type ToastTone } from '../lib/api';
import { deriveLocalBranch, formatFullDate, relativeTime } from '../lib/format';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import type { CreateDialogInitial } from './CreateWorktreeModal';
import { AlertBox, Modal } from './Modal';

interface BranchesViewProps {
  repo: RepositoryInfo;
  data: BranchList | null;
  loading: boolean;
  error: AppErrorInfo | null;
  settings: AppSettings;
  searchSignal: number;
  createSignal: number;
  onReload: () => void;
  onBranchesChanged: (list: BranchList) => void;
  onFailureLogs: () => Promise<void>;
  onOpenCreate: (initial: CreateDialogInitial) => void;
  notify: (tone: ToastTone, title: string, message?: string) => void;
  onCopy: (text: string, label: string) => Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Dialogs                                                                    */
/* -------------------------------------------------------------------------- */

interface BranchDialogBaseProps {
  repo: RepositoryInfo;
  onClose: () => void;
  onChanged: (list: BranchList) => void;
  onFailureLogs: () => Promise<void>;
  notify: (tone: ToastTone, title: string, message?: string) => void;
}

function branchNameProblem(name: string): string | null {
  if (!name) return '请输入分支名称。';
  if (/^[-/]/.test(name) || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) {
    return '分支名称不能以“-”或“/”开头，也不能以“/”、“.”或“.lock”结尾。';
  }
  if (name.includes('//') || name.includes('..') || name.includes('@{') || /[\s~^:?*[\\\u0000-\u001f]/.test(name)) {
    return '分支名称不能包含空格、~、^、:、?、*、[、\\，也不能包含“..”或“@{”。';
  }
  if (name === '@') return '分支名称不能只有一个“@”。';
  return null;
}

function CreateBranchDialog({
  repo,
  data,
  settings,
  onClose,
  onChanged,
  onFailureLogs,
  notify,
}: BranchDialogBaseProps & { data: BranchList; settings: AppSettings }) {
  const [name, setName] = useState(settings.branchPrefix);
  const [startRef, setStartRef] = useState(data.mergedBase || 'HEAD');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);

  const startOptions = useMemo(() => {
    const options: { value: string; label: string }[] = [
      { value: 'HEAD', label: '当前 HEAD' },
      ...data.local.map((item) => ({ value: item.name, label: `本地分支 · ${item.name}` })),
      ...data.remote.map((item) => ({ value: item.name, label: `远程分支 · ${item.name}` })),
    ];
    if (startRef && !options.some((option) => option.value === startRef)) {
      options.unshift({ value: startRef, label: startRef });
    }
    return options;
  }, [data, startRef]);

  const trimmed = name.trim();
  const clientError = useMemo(() => {
    const problem = branchNameProblem(trimmed);
    if (problem) return problem;
    if (data.local.some((item) => item.name === trimmed)) return `本地分支“${trimmed}”已经存在，请更换名称。`;
    return null;
  }, [trimmed, data.local]);

  const submit = async () => {
    if (clientError || !startRef || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const input: CreateBranchInput = { repoId: repo.id, name: trimmed, startRef };
      const list = await call(window.gtm.branches.create(input));
      onChanged(list);
      notify('success', `已创建分支「${trimmed}」`, `起点：${startRef}`);
      onClose();
    } catch (err) {
      setError(toErrorInfo(err));
      await onFailureLogs();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="创建本地分支"
      eyebrow={repo.name}
      icon={Plus}
      size="md"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <div className="modal-footer-note">只创建分支引用，不会创建新的工作区</div>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={Boolean(clientError) || !startRef || submitting}
            data-testid="branch-create-submit"
          >
            {submitting ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
            {submitting ? '正在创建…' : '创建分支'}
          </button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="form-field">
          <span className="field-label">分支名称</span>
          <input
            className={`text-input mono ${clientError ? 'has-error' : ''}`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            placeholder={`${settings.branchPrefix || 'feature/'}branch-name`}
            spellCheck={false}
            autoFocus
            disabled={submitting}
            data-testid="branch-create-name"
          />
          {clientError && trimmed !== settings.branchPrefix ? <span className="field-error">{clientError}</span> : null}
          <span className="field-hint">
            已填入默认前缀 “{settings.branchPrefix || ''}”，补全分支名称即可；前缀可以在设置中修改。
          </span>
        </label>
        <label className="form-field">
          <span className="field-label">作为新分支的起点</span>
          <select
            className="select-control"
            value={startRef}
            onChange={(event) => setStartRef(event.target.value)}
            disabled={submitting}
            data-testid="branch-create-start"
          >
            {startOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="field-hint">新分支会从这个本地分支、远程分支或提交开始，创建后不会自动切换当前工作区。</span>
        </label>
        {error ? (
          <AlertBox tone="error" title="创建分支失败">
            <div>{error.message}</div>
            {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
            {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
          </AlertBox>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function RenameBranchDialog({
  repo,
  branch,
  data,
  onClose,
  onChanged,
  onFailureLogs,
  notify,
}: BranchDialogBaseProps & { branch: BranchInfo; data: BranchList }) {
  const [name, setName] = useState(branch.name);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const trimmed = name.trim();
  const clientError = useMemo(() => {
    const problem = branchNameProblem(trimmed);
    if (problem) return problem;
    if (trimmed === branch.name) return '请输入一个不同的新名称。';
    if (data.local.some((item) => item.name === trimmed)) return `本地分支“${trimmed}”已经存在。`;
    return null;
  }, [trimmed, branch.name, data.local]);

  const submit = async () => {
    if (clientError || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const input: RenameBranchInput = { repoId: repo.id, oldName: branch.name, newName: trimmed };
      const list = await call(window.gtm.branches.rename(input));
      onChanged(list);
      notify('success', `分支已重命名为「${trimmed}」`, `原名称：${branch.name}`);
      onClose();
    } catch (err) {
      setError(toErrorInfo(err));
      await onFailureLogs();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="重命名本地分支"
      eyebrow={repo.name}
      icon={Pencil}
      size="sm"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={Boolean(clientError) || submitting}
            data-testid="branch-rename-submit"
          >
            {submitting ? <Loader2 size={15} className="spin" /> : <Pencil size={15} />}
            {submitting ? '正在重命名…' : '重命名分支'}
          </button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="rename-from">
          <span className="field-label">原分支名称</span>
          <code>{branch.name}</code>
        </div>
        <label className="form-field">
          <span className="field-label">新的分支名称</span>
          <input
            className={`text-input mono ${clientError ? 'has-error' : ''}`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            spellCheck={false}
            autoFocus
            disabled={submitting}
            data-testid="branch-rename-name"
          />
          {clientError ? <span className="field-error">{clientError}</span> : null}
          <span className="field-hint">只修改分支名称，不改变它指向的提交，也不会影响其它分支。</span>
        </label>
        {error ? (
          <AlertBox tone="error" title="重命名失败">
            <div>{error.message}</div>
            {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
            {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
          </AlertBox>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function TrackBranchDialog({
  repo,
  branch,
  data,
  onClose,
  onChanged,
  onFailureLogs,
  notify,
}: BranchDialogBaseProps & { branch: BranchInfo; data: BranchList }) {
  const [name, setName] = useState(deriveLocalBranch(branch.name));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const trimmed = name.trim();
  const clientError = useMemo(() => {
    const problem = branchNameProblem(trimmed);
    if (problem) return problem;
    if (data.local.some((item) => item.name === trimmed)) return `本地分支“${trimmed}”已经存在，请更换名称。`;
    return null;
  }, [trimmed, data.local]);

  const submit = async () => {
    if (clientError || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const input: TrackBranchInput = { repoId: repo.id, remoteRef: branch.name, localName: trimmed };
      const list = await call(window.gtm.branches.track(input));
      onChanged(list);
      notify('success', `已创建本地跟踪分支「${trimmed}」`, `上游：${branch.name}`);
      onClose();
    } catch (err) {
      setError(toErrorInfo(err));
      await onFailureLogs();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="创建本地跟踪分支"
      eyebrow={repo.name}
      icon={Radio}
      size="sm"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void submit()}
            disabled={Boolean(clientError) || submitting}
            data-testid="branch-track-submit"
          >
            {submitting ? <Loader2 size={15} className="spin" /> : <Radio size={15} />}
            {submitting ? '正在创建…' : '创建跟踪分支'}
          </button>
        </>
      }
    >
      <form
        className="dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="rename-from">
          <span className="field-label">跟踪的远程分支</span>
          <code>{branch.name}</code>
        </div>
        <label className="form-field">
          <span className="field-label">本地分支名称</span>
          <input
            className={`text-input mono ${clientError ? 'has-error' : ''}`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            spellCheck={false}
            autoFocus
            disabled={submitting}
            data-testid="branch-track-name"
          />
          {clientError ? <span className="field-error">{clientError}</span> : null}
          <span className="field-hint">
            创建后，本地分支 <code>{trimmed || '—'}</code> 的上游会设置为 <code>{branch.name}</code>。这个操作不会创建新的工作区。
          </span>
        </label>
        {error ? (
          <AlertBox tone="error" title="创建跟踪分支失败">
            <div>{error.message}</div>
            {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
            {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
          </AlertBox>
        ) : null}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
}

function DeleteBranchDialog({
  repo,
  branch,
  data,
  onClose,
  onChanged,
  onFailureLogs,
  notify,
}: BranchDialogBaseProps & { branch: BranchInfo; data: BranchList }) {
  const [forceMode, setForceMode] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);

  const usedBy = branch.usedBy;
  const unmerged = branch.merged === false;
  const mergedLabel = data.mergedBaseDetached ? '当前 HEAD' : data.mergedBase || '主分支';
  const typedMatches = confirmText.trim() === branch.name;

  const runDelete = async (force: boolean) => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const input: DeleteBranchInput = { repoId: repo.id, name: branch.name, force };
      const list = await call(window.gtm.branches.remove(input));
      onChanged(list);
      notify('success', `已删除本地分支「${branch.name}」`, force ? '已使用强制删除，工作区目录未受影响。' : '工作区目录不受影响。');
      onClose();
    } catch (err) {
      setError(toErrorInfo(err));
      await onFailureLogs();
    } finally {
      setSubmitting(false);
    }
  };

  const openAdvanced = () => {
    setError(null);
    setAcknowledged(false);
    setConfirmText('');
    setForceMode(true);
  };

  const footer = forceMode ? undefined : usedBy ? (
    <button type="button" className="btn btn-secondary" onClick={onClose}>
      关闭
    </button>
  ) : (
    <>
      <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
        取消
      </button>
      {unmerged || branch.merged === null ? (
        <button type="button" className="btn btn-danger" onClick={openAdvanced} disabled={submitting} data-testid="branch-delete-advanced">
          <ShieldAlert size={15} /> 高级：强制删除…
        </button>
      ) : (
        <button
          type="button"
          className="btn btn-danger"
          onClick={() => void runDelete(false)}
          disabled={submitting}
          data-testid="branch-delete-confirm"
        >
          {submitting ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />}
          {submitting ? '正在删除…' : '删除本地分支'}
        </button>
      )}
    </>
  );

  return (
    <Modal
      title={forceMode ? '确认强制删除本地分支' : '删除本地分支'}
      eyebrow={repo.name}
      icon={forceMode ? ShieldAlert : Trash2}
      size="md"
      tone="danger"
      busy={submitting}
      onClose={onClose}
      footer={footer}
    >
      <div className="delete-dialog">
        <div className="target-card">
          <span className={`target-icon ${usedBy ? 'is-locked' : unmerged ? 'is-dirty' : 'is-clean'}`}>
            <GitBranch size={20} />
          </span>
          <div className="target-info">
            <div className="target-name">
              {branch.name}
              {unmerged ? (
                <span className="badge badge-amber">
                  <GitMerge size={11} /> 尚未合并
                </span>
              ) : branch.merged ? (
                <span className="badge badge-green">
                  <CheckCircle2 size={11} /> 已合并
                </span>
              ) : (
                <span className="badge badge-neutral">合并状态未知</span>
              )}
            </div>
            <div className="target-branch">
              <GitCommitHorizontal size={13} />
              <span>{branch.commit?.subject || '暂无提交'}</span>
            </div>
          </div>
        </div>

        {usedBy ? (
          <AlertBox tone="warning" title="这个分支正被 Worktree 使用，不能删除">
            <div>
              它当前检出在工作区 <strong>{usedBy.worktreeName}</strong>（{usedBy.isMain ? '主工作区' : '附属工作区'}）中：
            </div>
            <div className="mono confirm-inline-path">{usedBy.path}</div>
            <div className="alert-solution">
              请先在对应的“工作区”页面把这个工作区切换到其他分支（或删除该 Worktree），然后再回来删除分支。
            </div>
          </AlertBox>
        ) : null}

        {!usedBy && !forceMode && unmerged ? (
          <AlertBox tone="warning" title={`分支还有尚未合并到 ${mergedLabel} 的提交`}>
            <div>
              普通删除会被 Git 拒绝，以免丢失尚未合并的工作。你可以在终端中先合并这个分支，或确认这些提交不再需要后使用高级强制删除。
            </div>
            <div className="alert-solution">强制删除只移除分支引用，不会删除对应的工作区目录或其中的文件。</div>
          </AlertBox>
        ) : null}

        {!usedBy && !forceMode && !unmerged && branch.merged ? (
          <div className="clean-note">
            <CheckCircle2 size={16} /> 这个分支已经合并到 {mergedLabel}，可以安全删除。
          </div>
        ) : null}

        {!usedBy && !forceMode && branch.merged === null ? (
          <AlertBox tone="info" title="暂时无法确认合并状态">
            <div>Git 会在删除时再次检查这个分支是否已经完全合并；如果尚未合并，删除会被拒绝，你可以随后使用高级强制删除。</div>
          </AlertBox>
        ) : null}

        {!usedBy && !forceMode ? (
          <>
            <div className="scope-note">
              <strong>只删除本地分支引用，不会删除工作区目录。</strong>
              <span>
                远程分支（如 <code>origin/{branch.name}</code>）不会受到影响，主工作区和其它 Worktree 中的文件也不会被改动。当前分支和已被 Worktree 使用的分支不能删除。
              </span>
            </div>
            {unmerged ? (
              <button type="button" className="link-btn subtle" onClick={openAdvanced} data-testid="branch-delete-advanced-link">
                <ShieldAlert size={13} /> 我确认这些提交不再需要，打开高级强制删除…
              </button>
            ) : null}
          </>
        ) : null}

        {error && !forceMode ? (
          <AlertBox tone="error" title="删除分支失败">
            <div>{error.message}</div>
            {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
            {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
          </AlertBox>
        ) : null}

        {forceMode && !usedBy ? (
          <div className="force-panel">
            <AlertBox tone="error" title="强制删除会丢弃尚未合并的提交">
              <div>
                分支 <code>{branch.name}</code> 中尚未合并到 {mergedLabel} 的提交将不再被这个分支引用，可能永久丢失。此操作无法通过 GitTree 撤销。
              </div>
              <div className="alert-solution">工作区目录和其中的文件不会被删除；远程分支也不会受影响。</div>
            </AlertBox>
            <label className="check-row">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
                disabled={submitting}
                data-testid="branch-force-check"
              />
              <span>我已知晓尚未合并的提交可能永久丢失，并确认不再需要这个分支。</span>
            </label>
            <label className="form-field">
              <span className="field-label">
                第二步确认：输入分支名称 <code>{branch.name}</code>
              </span>
              <input
                className="text-input mono"
                value={confirmText}
                onChange={(event) => setConfirmText(event.target.value)}
                placeholder={branch.name}
                spellCheck={false}
                autoComplete="off"
                disabled={submitting}
                autoFocus
                data-testid="branch-force-input"
              />
            </label>
            {error ? (
              <AlertBox tone="error" title="强制删除分支失败">
                <div>{error.message}</div>
                {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
                {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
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
                disabled={!acknowledged || !typedMatches || submitting}
                data-testid="branch-force-submit"
              >
                {submitting ? <Loader2 size={15} className="spin" /> : <ShieldAlert size={15} />}
                {submitting ? '正在强制删除…' : '强制删除分支'}
              </button>
            </div>
            <div className="force-footnote">
              <AlertTriangle size={13} /> 这是不可撤销的高级操作。如不确定，请返回并在终端中检查该分支的提交。
            </div>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}

function BranchCommitDialog({
  branch,
  data,
  onClose,
  onCopy,
  onOpenCreate,
  onTrack,
}: {
  branch: BranchInfo;
  data: BranchList;
  onClose: () => void;
  onCopy: (text: string, label: string) => void;
  onOpenCreate: (initial: CreateDialogInitial) => void;
  onTrack?: () => void;
}) {
  const baseLabel = data.mergedBaseDetached ? '当前 HEAD' : data.mergedBase || '主分支';
  return (
    <Modal
      title="分支提交信息"
      eyebrow={branch.name}
      icon={GitCommitHorizontal}
      size="md"
      onClose={onClose}
      footer={
        <>
          <div className="modal-footer-note">只读查看 · 不会修改分支</div>
          {branch.type === 'remote' ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                onClose();
                onOpenCreate({ mode: 'remote', remoteBranch: branch.name, localBranch: deriveLocalBranch(branch.name) });
              }}
            >
              <GitBranch size={15} /> 在新工作区中检出
            </button>
          ) : !branch.usedBy ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                onClose();
                onOpenCreate({ mode: 'existing', branch: branch.name });
              }}
            >
              <GitBranch size={15} /> 在新工作区中检出
            </button>
          ) : null}
          {branch.type === 'remote' && onTrack ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                onClose();
                onTrack();
              }}
            >
              <Radio size={15} /> 创建本地跟踪分支
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={onClose}>
            关闭
          </button>
        </>
      }
    >
      <div className="branch-detail">
        <div className="branch-detail-name">
          <GitBranch size={18} />
          <span className="mono">{branch.name}</span>
          <span className={`badge ${branch.type === 'local' ? 'badge-green' : 'badge-blue'}`}>
            {branch.type === 'local' ? '本地分支' : '远程跟踪分支'}
          </span>
          {branch.type === 'local' ? (
            branch.merged ? (
              <span className="badge badge-green">已合并</span>
            ) : branch.merged === false ? (
              <span className="badge badge-amber">未合并</span>
            ) : (
              <span className="badge badge-neutral">合并状态未知</span>
            )
          ) : null}
        </div>
        <dl className="info-list">
          <div>
            <dt>完整引用</dt>
            <dd className="mono">{branch.fullName}</dd>
          </div>
          <div>
            <dt>最新提交</dt>
            <dd>{branch.commit?.subject || '暂无提交'}</dd>
          </div>
          <div>
            <dt>提交哈希</dt>
            <dd className="mono copyable-row">
              <span>{branch.commit?.hash || '—'}</span>
              {branch.commit ? (
                <button type="button" className="inline-icon-btn" onClick={() => onCopy(branch.commit!.hash, '提交哈希')} title="复制完整哈希" aria-label="复制提交哈希">
                  <Copy size={13} />
                </button>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>作者</dt>
            <dd>{branch.commit?.author || '—'}</dd>
          </div>
          <div>
            <dt>提交时间</dt>
            <dd title={branch.commit?.date || ''}>
              {branch.commit ? `${formatFullDate(branch.commit.date)}（${relativeTime(branch.commit.date)}）` : '—'}
            </dd>
          </div>
          {branch.type === 'local' ? (
            <>
              <div>
                <dt>合并状态</dt>
                <dd>
                  {branch.merged === true
                    ? `已合并到 ${baseLabel}`
                    : branch.merged === false
                      ? `尚未合并到 ${baseLabel}`
                      : '当前无法判断'}
                </dd>
              </div>
              <div>
                <dt>上游分支</dt>
                <dd className="mono">{branch.upstream || '未设置'}</dd>
              </div>
              <div>
                <dt>关联 Worktree</dt>
                <dd>
                  {branch.usedBy ? (
                    <span>
                      {branch.usedBy.worktreeName}（{branch.usedBy.isMain ? '主工作区' : '附属工作区'}）
                      <div className="mono detail-subpath">{branch.usedBy.path}</div>
                    </span>
                  ) : (
                    '未被任何 Worktree 使用'
                  )}
                </dd>
              </div>
            </>
          ) : null}
        </dl>
      </div>
    </Modal>
  );
}

/* -------------------------------------------------------------------------- */
/* Branch row                                                                 */
/* -------------------------------------------------------------------------- */

function BranchBadges({ branch, baseLabel }: { branch: BranchInfo; baseLabel: string }) {
  return (
    <span className="badge-row">
      {branch.type === 'remote' ? <span className="badge badge-blue">远程跟踪</span> : null}
      {branch.type === 'local' && branch.usedBy ? (
        <span className="badge badge-green" title={`${branch.usedBy.isMain ? '主工作区' : '附属工作区'} · ${branch.usedBy.path}`}>
          <CircleDot size={11} /> 当前检出 · {branch.usedBy.worktreeName}
        </span>
      ) : null}
      {branch.type === 'local' && branch.merged === true ? (
        <span className="badge badge-green" title={`已合并到 ${baseLabel}`}>
          <CheckCircle2 size={11} /> 已合并
        </span>
      ) : null}
      {branch.type === 'local' && branch.merged === false ? (
        <span className="badge badge-amber" title={`尚未合并到 ${baseLabel}`}>
          <GitMerge size={11} /> 未合并
        </span>
      ) : null}
      {branch.type === 'local' && branch.merged === null ? <span className="badge badge-neutral">合并状态未知</span> : null}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Main branches view                                                         */
/* -------------------------------------------------------------------------- */

export function BranchesView({
  repo,
  data,
  loading,
  error,
  settings,
  searchSignal,
  createSignal,
  onReload,
  onBranchesChanged,
  onFailureLogs,
  onOpenCreate,
  notify,
  onCopy,
}: BranchesViewProps) {
  const [tab, setTab] = useState<'local' | 'remote'>('local');
  const [query, setQuery] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<BranchInfo | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<BranchInfo | null>(null);
  const [trackTarget, setTrackTarget] = useState<BranchInfo | null>(null);
  const [detailTarget, setDetailTarget] = useState<BranchInfo | null>(null);
  const [context, setContext] = useState<{ x: number; y: number; branch: BranchInfo } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const lastSearchSignalRef = useRef(searchSignal);
  const lastCreateSignalRef = useRef(createSignal);

  useEffect(() => {
    setTab('local');
    setQuery('');
    setContext(null);
    setRenameTarget(null);
    setDeleteTarget(null);
    setTrackTarget(null);
    setDetailTarget(null);
    setCreateOpen(false);
  }, [repo.id]);

  useEffect(() => {
    if (searchSignal === lastSearchSignalRef.current) return;
    lastSearchSignalRef.current = searchSignal;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [searchSignal]);

  useEffect(() => {
    if (createSignal === lastCreateSignalRef.current) return;
    lastCreateSignalRef.current = createSignal;
    setCreateOpen(true);
  }, [createSignal]);

  const baseLabel = data ? (data.mergedBaseDetached ? '当前 HEAD' : data.mergedBase || '主分支') : '主分支';

  const localSorted = useMemo(() => {
    if (!data) return [];
    return [...data.local].sort(
      (a, b) => Number(Boolean(b.usedBy)) - Number(Boolean(a.usedBy)) || a.name.localeCompare(b.name),
    );
  }, [data]);

  const remoteSorted = useMemo(() => {
    if (!data) return [];
    return [...data.remote].sort((a, b) => a.name.localeCompare(b.name));
  }, [data]);

  const localFiltered = useMemo(() => {
    if (!data) return [];
    const needle = query.trim().toLowerCase();
    return localSorted.filter((item) => {
      if (!needle) return true;
      return `${item.name}\n${item.commit?.subject ?? ''}\n${item.commit?.author ?? ''}\n${item.usedBy?.worktreeName ?? ''}`
        .toLowerCase()
        .includes(needle);
    });
  }, [localSorted, query]);

  const remoteFiltered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return remoteSorted.filter((item) => {
      if (!needle) return true;
      return `${item.name}\n${item.commit?.subject ?? ''}\n${item.commit?.author ?? ''}`.toLowerCase().includes(needle);
    });
  }, [remoteSorted, query]);

  const activeFiltered = tab === 'local' ? localFiltered : remoteFiltered;
  const searchActive = Boolean(query.trim());

  const usedCount = data?.local.filter((item) => item.usedBy).length ?? 0;
  const unmergedCount = data?.local.filter((item) => item.merged === false).length ?? 0;
  const localCount = data?.local.length ?? 0;
  const remoteCount = data?.remote.length ?? 0;

  const makeContextItems = useCallback(
    (branch: BranchInfo): ContextMenuItem[] => {
      const viewItem: ContextMenuItem = {
        id: 'details',
        label: '查看提交信息',
        icon: GitCommitHorizontal,
        onSelect: () => setDetailTarget(branch),
      };
      if (branch.type === 'remote') {
        return [
          viewItem,
          {
            id: 'worktree',
            label: '在新工作区中检出…',
            icon: GitBranch,
            onSelect: () => onOpenCreate({ mode: 'remote', remoteBranch: branch.name, localBranch: deriveLocalBranch(branch.name) }),
          },
          { id: 'track', label: '创建本地跟踪分支…', icon: Radio, onSelect: () => setTrackTarget(branch) },
        ];
      }
      return [
        viewItem,
        {
          id: 'worktree',
          label: '在新工作区中检出…',
          icon: GitBranch,
          disabled: Boolean(branch.usedBy),
          hint: branch.usedBy ? `已被 ${branch.usedBy.worktreeName} 使用` : undefined,
          onSelect: () => onOpenCreate({ mode: 'existing', branch: branch.name }),
        },
        { id: 'rename', label: '重命名分支…', icon: Pencil, disabled: Boolean(branch.usedBy), hint: branch.usedBy ? '该分支正被工作区使用' : undefined, onSelect: () => setRenameTarget(branch) },
        {
          id: 'delete',
          label: '删除分支…',
          icon: Trash2,
          danger: true,
          separatorBefore: true,
          disabled: Boolean(branch.usedBy),
          hint: branch.usedBy ? '正被 Worktree 使用，不能删除' : undefined,
          onSelect: () => setDeleteTarget(branch),
        },
      ];
    },
    [onOpenCreate],
  );

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next = tab === 'local' ? 'remote' : 'local';
    setTab(next);
    window.requestAnimationFrame(() => {
      document.getElementById(`branch-tab-${next}`)?.focus();
    });
  };

  const openContextAtButton = (event: React.MouseEvent, branch: BranchInfo) => {
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    setContext({ x: Math.max(12, rect.right - 220), y: rect.bottom + 4, branch });
  };

  const openTrack = (branch: BranchInfo) => setTrackTarget(branch);

  const noData = !data && loading;

  if (noData) {
    return (
      <div className="page-scroll">
        <div className="branch-skeleton-wrap">
          <div className="skeleton-row skeleton-stats">
            {[0, 1, 2, 3].map((item) => (
              <div key={item} className="skeleton skeleton-stat" />
            ))}
          </div>
          <div className="skeleton skeleton-toolbar" />
          {[0, 1, 2, 3].map((item) => (
            <div key={item} className="skeleton skeleton-card skeleton-branch" />
          ))}
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="page-scroll">
        <div className="empty-big">
          <span className="empty-big-icon">
            <GitBranch size={26} />
          </span>
          <strong>还没有读取分支信息</strong>
          <span>{error?.message || '点击刷新来读取这个仓库的分支列表。'}</span>
          {error?.solution ? <span>{error.solution}</span> : null}
          <button type="button" className="btn btn-primary" onClick={onReload}>
            <RefreshCw size={15} /> 读取分支
          </button>
        </div>
      </div>
    );
  }

  const activeDetail = detailTarget ? [...data.local, ...data.remote].find((item) => item.fullName === detailTarget.fullName) ?? null : null;

  return (
    <div className="page-scroll">
      <div className="overview-grid">
        <div className="stat-card stat-total">
          <span className="stat-icon tone-bg-green">
            <GitBranch size={19} />
          </span>
          <div className="stat-text">
            <span className="stat-label">本地分支</span>
            <span className="stat-value">{localCount}</span>
            <span className="stat-sub">同一分支同一时间只能在一个工作区检出</span>
          </div>
        </div>
        <div className="stat-card stat-clean">
          <span className="stat-icon tone-bg-blue">
            <Radio size={19} />
          </span>
          <div className="stat-text">
            <span className="stat-label">远程分支</span>
            <span className="stat-value">{remoteCount}</span>
            <span className="stat-sub">由本机已有的远程跟踪引用得出</span>
          </div>
        </div>
        <div className="stat-card stat-dirty">
          <span className="stat-icon tone-bg-green">
            <CircleDot size={19} />
          </span>
          <div className="stat-text">
            <span className="stat-label">正被使用</span>
            <span className="stat-value">{usedCount}</span>
            <span className="stat-sub">已检出到某个 Worktree 中</span>
          </div>
        </div>
        <div className="stat-card stat-attention">
          <span className="stat-icon tone-bg-amber">
            <GitMerge size={19} />
          </span>
          <div className="stat-text">
            <span className="stat-label">尚未合并</span>
            <span className="stat-value">{unmergedCount}</span>
            <span className="stat-sub">相对 {baseLabel} 还有未合并提交</span>
          </div>
        </div>
      </div>

      {error ? (
        <div className="inline-error-banner" role="alert">
          <AlertTriangle size={16} />
          <span>刷新分支列表失败：{error.message}</span>
          <button type="button" className="link-btn" onClick={onReload}>
            重试
          </button>
        </div>
      ) : null}

      <div className="branch-toolbar">
        <div className="branch-tabs" role="tablist" aria-label="分支类型">
          <button
            id="branch-tab-local"
            type="button"
            role="tab"
            aria-selected={tab === 'local'}
            aria-controls="branch-tabpanel"
            tabIndex={tab === 'local' ? 0 : -1}
            className={`branch-tab ${tab === 'local' ? 'is-active' : ''}`}
            onClick={() => setTab('local')}
            onKeyDown={handleTabKeyDown}
            data-testid="branch-tab-local"
          >
            本地分支 <span className="tab-count">{localCount}</span>
          </button>
          <button
            id="branch-tab-remote"
            type="button"
            role="tab"
            aria-selected={tab === 'remote'}
            aria-controls="branch-tabpanel"
            tabIndex={tab === 'remote' ? 0 : -1}
            className={`branch-tab ${tab === 'remote' ? 'is-active' : ''}`}
            onClick={() => setTab('remote')}
            onKeyDown={handleTabKeyDown}
            data-testid="branch-tab-remote"
          >
            远程分支 <span className="tab-count">{remoteCount}</span>
          </button>
        </div>
        <div className="search-field branch-search">
          <Search size={15} />
          <input
            ref={searchRef}
            className="search-input"
            placeholder="搜索分支名称、提交摘要或工作区…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
            aria-label="搜索分支"
            data-testid="branch-search"
          />
          {query ? (
            <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
              <X size={14} />
            </button>
          ) : (
            <kbd className="search-kbd">Ctrl K</kbd>
          )}
        </div>
      </div>

      <div className="list-meta-row branch-meta-row">
        <span>
          {tab === 'local' ? (
            <>
              合并状态以 <code className="inline-code">{baseLabel}</code> 为基准 · 显示 {localFiltered.length} / {localCount} 个本地分支
            </>
          ) : (
            <>显示 {remoteFiltered.length} / {remoteCount} 个远程分支 · 远程信息来自最近一次 git fetch</>
          )}
          {loading ? (
            <span className="inline-loading">
              <Loader2 size={12} className="spin" /> 正在刷新…
            </span>
          ) : null}
        </span>
        {searchActive ? (
          <button type="button" className="link-btn" onClick={() => setQuery('')}>
            清除搜索
          </button>
        ) : null}
      </div>

      {activeFiltered.length === 0 ? (
        <div className="empty-big branch-empty">
          <span className="empty-big-icon">
            {searchActive ? <Search size={26} /> : tab === 'local' ? <GitBranch size={26} /> : <Radio size={26} />}
          </span>
          {searchActive ? (
            <>
              <strong>没有找到匹配的分支</strong>
              <span>试试更换关键词，或切换到另一种分支类型。</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setQuery('')}>
                清除搜索
              </button>
            </>
          ) : tab === 'local' ? (
            <>
              <strong>这个仓库还没有本地分支</strong>
              <span>仓库可能还没有任何提交。请先在终端中完成首次提交，或点击“创建分支”从已有引用开始。</span>
              <div className="empty-actions">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setCreateOpen(true)}>
                  <Plus size={14} /> 创建分支
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>
                  <RefreshCw size={14} /> 刷新
                </button>
              </div>
            </>
          ) : (
            <>
              <strong>没有可显示的远程分支</strong>
              <span>这个仓库可能还没有远程仓库，或尚未拉取远程分支。在终端执行 git fetch 后刷新即可。</span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onReload}>
                <RefreshCw size={14} /> 刷新分支列表
              </button>
            </>
          )}
        </div>
      ) : (
        <div
          className="branch-list"
          role="tabpanel"
          id="branch-tabpanel"
          aria-labelledby={`branch-tab-${tab}`}
        >
          {activeFiltered.map((branch) => (
            <div
              className={`branch-row ${branch.usedBy ? 'is-used' : ''}`}
              key={branch.fullName}
              onContextMenu={(event) => {
                event.preventDefault();
                setContext({ x: event.clientX, y: event.clientY, branch });
              }}
              data-testid={`branch-row-${branch.name}`}
            >
              <div className="branch-main">
                <span className={`branch-icon ${branch.usedBy ? 'is-used' : branch.type === 'remote' ? 'is-remote' : ''}`}>
                  {branch.type === 'remote' ? <Radio size={17} /> : <GitBranch size={17} />}
                </span>
                <div className="branch-title-block">
                  <div className="branch-name-line">
                    <button type="button" className="branch-name-btn mono" onClick={() => setDetailTarget(branch)} title="查看分支提交信息">
                      {branch.name}
                    </button>
                    <BranchBadges branch={branch} baseLabel={baseLabel} />
                  </div>
                  <div className="branch-subline">
                    {branch.type === 'local' ? (
                      branch.usedBy ? (
                        <>
                          <FolderGit2 size={13} />
                          <span>关联工作区：{branch.usedBy.worktreeName}</span>
                          <span className="branch-sub-sep">·</span>
                          <span className="mono branch-sub-path" title={branch.usedBy.path}>{branch.usedBy.path}</span>
                        </>
                      ) : (
                        <>
                          <span className="branch-free-dot" />
                          <span>未被任何工作区使用，可以在新工作区中检出</span>
                        </>
                      )
                    ) : (
                      <>
                        <span>远程跟踪分支</span>
                        <span className="branch-sub-sep">·</span>
                        <span>可在新工作区中检出，或创建本地跟踪分支</span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="branch-commit">
                <div className="branch-commit-subject" title={branch.commit?.subject || ''}>
                  {branch.commit?.subject || '暂无提交'}
                </div>
                <div className="branch-commit-meta">
                  {branch.commit ? (
                    <>
                      <code>{branch.commit.shortHash}</code>
                      <span className="branch-sub-sep">·</span>
                      <span>{branch.commit.author}</span>
                      <span className="branch-sub-sep">·</span>
                      <span title={branch.commit.date}>{relativeTime(branch.commit.date)}</span>
                    </>
                  ) : (
                    <span>—</span>
                  )}
                  {branch.type === 'local' && branch.usedBy && (branch.ahead > 0 || branch.behind > 0) ? (
                    <span className="sync-chips branch-sync">
                      {branch.ahead > 0 ? (
                        <span className="sync-chip sync-ahead">
                          <ArrowUp size={11} /> {branch.ahead}
                        </span>
                      ) : null}
                      {branch.behind > 0 ? (
                        <span className="sync-chip sync-behind">
                          <ArrowDown size={11} /> {branch.behind}
                        </span>
                      ) : null}
                    </span>
                  ) : null}
                </div>
              </div>

              <div className="branch-actions">
                {branch.type === 'local' ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm branch-action-primary"
                      onClick={() => onOpenCreate({ mode: 'existing', branch: branch.name })}
                      disabled={Boolean(branch.usedBy)}
                      title={branch.usedBy ? '该分支正被一个工作区使用；同一分支同一时间只能在一个工作区检出' : '使用这个分支创建一个新的工作区'}
                    >
                      <GitBranch size={14} /> 在新工作区检出
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => setRenameTarget(branch)}
                      disabled={Boolean(branch.usedBy)}
                      title={branch.usedBy ? '该分支正在被工作区使用；请先在工作区中切换到其他分支后再重命名' : '重命名分支'}
                      aria-label={`重命名分支 ${branch.name}`}
                    >
                      <Pencil size={15} />
                    </button>
                    <button
                      type="button"
                      className="icon-btn icon-btn-danger"
                      onClick={() => setDeleteTarget(branch)}
                      disabled={Boolean(branch.usedBy)}
                      title={branch.usedBy ? '该分支正被一个工作区使用，不能删除' : '删除分支…'}
                      aria-label={`删除分支 ${branch.name}`}
                      data-testid={`branch-delete-${branch.name}`}
                    >
                      <Trash2 size={15} />
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm branch-action-primary"
                      onClick={() => onOpenCreate({ mode: 'remote', remoteBranch: branch.name, localBranch: deriveLocalBranch(branch.name) })}
                      title="创建一个新工作区，并同时建立一个跟踪这个远程分支的本地分支"
                    >
                      <GitBranch size={14} /> 在新工作区检出
                    </button>
                    <button
                      type="button"
                      className="icon-btn"
                      onClick={() => openTrack(branch)}
                      title="创建本地跟踪分支（不创建工作区）"
                      aria-label={`为 ${branch.name} 创建本地跟踪分支`}
                    >
                      <Radio size={15} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="icon-btn"
                  onClick={(event) => openContextAtButton(event, branch)}
                  title="更多操作"
                  aria-label={`${branch.name} 的更多操作`}
                >
                  <Ellipsis size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {context ? (
        <ContextMenu
          x={context.x}
          y={context.y}
          items={makeContextItems(context.branch)}
          onClose={() => setContext(null)}
          ariaLabel={`${context.branch.name} 的分支操作菜单`}
        />
      ) : null}

      {createOpen ? (
        <CreateBranchDialog
          repo={repo}
          data={data}
          settings={settings}
          onClose={() => setCreateOpen(false)}
          onChanged={onBranchesChanged}
          onFailureLogs={onFailureLogs}
          notify={notify}
        />
      ) : null}

      {renameTarget ? (
        <RenameBranchDialog
          repo={repo}
          branch={renameTarget}
          data={data}
          onClose={() => setRenameTarget(null)}
          onChanged={onBranchesChanged}
          onFailureLogs={onFailureLogs}
          notify={notify}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteBranchDialog
          repo={repo}
          branch={deleteTarget}
          data={data}
          onClose={() => setDeleteTarget(null)}
          onChanged={onBranchesChanged}
          onFailureLogs={onFailureLogs}
          notify={notify}
        />
      ) : null}

      {trackTarget ? (
        <TrackBranchDialog
          repo={repo}
          branch={trackTarget}
          data={data}
          onClose={() => setTrackTarget(null)}
          onChanged={onBranchesChanged}
          onFailureLogs={onFailureLogs}
          notify={notify}
        />
      ) : null}

      {activeDetail ? (
        <BranchCommitDialog
          branch={activeDetail}
          data={data}
          onClose={() => setDetailTarget(null)}
          onCopy={(text, label) => {
            void onCopy(text, label);
          }}
          onOpenCreate={onOpenCreate}
          onTrack={activeDetail.type === 'remote' ? () => setTrackTarget(activeDetail) : undefined}
        />
      ) : null}
    </div>
  );
}
