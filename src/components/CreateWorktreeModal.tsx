import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  FolderOpen,
  GitBranch,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import type {
  AppSettings,
  BranchList,
  CreateWorktreeInput,
  CreateWorktreeMode,
  RepositoryInfo,
  WorktreePreview,
} from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import type { AppErrorInfo } from '../shared/types';
import { deriveLocalBranch, joinPathPreview, makeFolderName } from '../lib/format';
import { handleRadioGroupKeyDown } from '../lib/a11y';
import { AlertBox, Modal } from './Modal';

export interface CreateDialogInitial {
  mode: CreateWorktreeMode;
  branch?: string;
  remoteBranch?: string;
  localBranch?: string;
  newBranch?: string;
  baseRef?: string;
  folderName?: string;
}

interface CreateWorktreeModalProps {
  repo: RepositoryInfo;
  settings: AppSettings;
  initial: CreateDialogInitial;
  platform: string;
  onClose: () => void;
  onSubmit: (input: CreateWorktreeInput) => Promise<void>;
  onPreview: (input: CreateWorktreeInput) => Promise<WorktreePreview>;
  onFailure?: () => Promise<void> | void;
}

const MODE_OPTIONS: { mode: CreateWorktreeMode; title: string; description: string; icon: typeof GitBranch }[] = [
  { mode: 'new', title: '新建分支', description: '从已有分支或提交新建，再检出', icon: Sparkles },
  { mode: 'existing', title: '已有本地分支', description: '为现有分支建立独立工作区', icon: GitBranch },
  { mode: 'remote', title: '远程分支', description: '创建本地跟踪分支并检出', icon: Radio },
];

export function CreateWorktreeModal({
  repo,
  settings,
  initial,
  platform,
  onClose,
  onSubmit,
  onPreview,
  onFailure,
}: CreateWorktreeModalProps) {
  const [branches, setBranches] = useState<BranchList | null>(null);
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchesError, setBranchesError] = useState<AppErrorInfo | null>(null);
  const initializedRef = useRef(false);

  const [mode, setMode] = useState<CreateWorktreeMode>(initial.mode);
  const [branch, setBranch] = useState(initial.branch ?? '');
  const [remoteBranch, setRemoteBranch] = useState(initial.remoteBranch ?? '');
  const [localBranch, setLocalBranch] = useState(initial.localBranch ?? '');
  const [newBranch, setNewBranch] = useState(initial.newBranch ?? (initial.mode === 'new' ? settings.branchPrefix : ''));
  const [baseRef, setBaseRef] = useState(initial.baseRef ?? '');
  const [parentDir, setParentDir] = useState(settings.worktreeRoot);
  const [folderName, setFolderName] = useState(initial.folderName ?? '');
  const [folderTouched, setFolderTouched] = useState(Boolean(initial.folderName));
  const [localTouched, setLocalTouched] = useState(false);

  const [preview, setPreview] = useState<WorktreePreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<AppErrorInfo | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<AppErrorInfo | null>(null);

  const stateRef = useRef({ mode, branch, remoteBranch, localBranch, newBranch, baseRef, folderName, folderTouched, localTouched });
  stateRef.current = { mode, branch, remoteBranch, localBranch, newBranch, baseRef, folderName, folderTouched, localTouched };

  const loadBranches = useCallback(async () => {
    setBranchesLoading(true);
    setBranchesError(null);
    try {
      const data = await call(window.gtm.branches.list(repo.id));
      setBranches(data);
      if (!initializedRef.current) {
        initializedRef.current = true;
        const current = stateRef.current;
        const available = data.local.filter((item) => !item.usedBy);
        const branchIsAvailable = Boolean(current.branch) && available.some((item) => item.name === current.branch);
        const nextBranch = branchIsAvailable ? current.branch : available[0]?.name ?? '';
        if (current.mode === 'existing' && !branchIsAvailable) setBranch(nextBranch);

        const nextRemote = current.remoteBranch || data.remote[0]?.name || '';
        if (current.mode === 'remote' && !current.remoteBranch) setRemoteBranch(nextRemote);

        let nextLocal = current.localBranch;
        if (current.mode === 'remote' && !nextLocal) {
          nextLocal = nextRemote ? deriveLocalBranch(nextRemote) : '';
          setLocalBranch(nextLocal);
        }
        setBaseRef((previous) => previous || data.mergedBase || 'HEAD');

        // Never overwrite text the user already typed (or a folder name that was
        // already derived from it) while the branch list was still loading.
        if (!current.folderTouched && !current.folderName) {
          const target =
            current.mode === 'existing'
              ? nextBranch
              : current.mode === 'remote'
                ? nextLocal
                : current.newBranch || settings.branchPrefix;
          if (target) setFolderName(makeFolderName(target));
        }
      }
    } catch (error) {
      setBranchesError(toErrorInfo(error));
    } finally {
      setBranchesLoading(false);
    }
  }, [repo.id, settings.branchPrefix]);

  useEffect(() => {
    void loadBranches();
    // Only reload when the repository changes; loadBranches reads the latest values through refs on first success.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repo.id]);

  const availableLocal = useMemo(() => branches?.local.filter((item) => !item.usedBy) ?? [], [branches]);
  const remoteList = branches?.remote ?? [];

  const baseOptions = useMemo(() => {
    const options: { value: string; label: string }[] = [];
    if (branches) {
      for (const item of branches.local) options.push({ value: item.name, label: `本地分支 · ${item.name}` });
      for (const item of branches.remote) options.push({ value: item.name, label: `远程分支 · ${item.name}` });
    }
    if (!options.some((option) => option.value === 'HEAD')) options.push({ value: 'HEAD', label: '当前 HEAD' });
    return options;
  }, [branches]);

  const handleMode = (nextMode: CreateWorktreeMode) => {
    if (submitting) return;
    const current = stateRef.current;
    setMode(nextMode);
    setSubmitError(null);
    let nextBranch = current.branch;
    let nextRemote = current.remoteBranch;
    let nextLocal = current.localBranch;
    let nextNew = current.newBranch;
    if (nextMode === 'existing' && !nextBranch) nextBranch = availableLocal[0]?.name ?? '';
    if (nextMode === 'remote') {
      if (!nextRemote) nextRemote = remoteList[0]?.name ?? '';
      if (!nextLocal && nextRemote) nextLocal = deriveLocalBranch(nextRemote);
    }
    if (nextMode === 'new' && !nextNew) nextNew = settings.branchPrefix;
    setBranch(nextBranch);
    setRemoteBranch(nextRemote);
    setLocalBranch(nextLocal);
    setNewBranch(nextNew);
    if (!current.folderTouched) {
      const target = nextMode === 'existing' ? nextBranch : nextMode === 'remote' ? nextLocal : nextNew;
      setFolderName(target ? makeFolderName(target) : '');
    }
  };

  const handleBranchChange = (value: string) => {
    setBranch(value);
    setSubmitError(null);
    if (!stateRef.current.folderTouched) setFolderName(makeFolderName(value));
  };

  const handleRemoteBranchChange = (value: string) => {
    setRemoteBranch(value);
    setSubmitError(null);
    const nextLocal = stateRef.current.localTouched ? stateRef.current.localBranch : deriveLocalBranch(value);
    if (!stateRef.current.localTouched) setLocalBranch(nextLocal);
    if (!stateRef.current.folderTouched) setFolderName(makeFolderName(nextLocal || value));
  };

  const handleLocalBranchChange = (value: string) => {
    setLocalBranch(value);
    setLocalTouched(true);
    setSubmitError(null);
    if (!stateRef.current.folderTouched) setFolderName(makeFolderName(value));
  };

  const handleNewBranchChange = (value: string) => {
    setNewBranch(value);
    setSubmitError(null);
    if (!stateRef.current.folderTouched) setFolderName(makeFolderName(value));
  };

  const handleFolderChange = (value: string) => {
    setFolderName(value);
    setFolderTouched(true);
    setSubmitError(null);
  };

  const browseParent = async () => {
    try {
      const selected = await call(window.gtm.dialogs.selectDirectory('选择工作区存放目录', parentDir));
      if (selected) {
        setParentDir(selected);
        setSubmitError(null);
      }
    } catch (error) {
      setSubmitError(toErrorInfo(error));
    }
  };

  const effectiveFolder = folderName.trim();
  const targetBranch =
    mode === 'existing' ? branch.trim() : mode === 'remote' ? localBranch.trim() : newBranch.trim();
  const readyForPreview = Boolean(
    parentDir.trim() &&
      effectiveFolder &&
      (mode === 'existing'
        ? branch.trim()
        : mode === 'remote'
          ? remoteBranch.trim() && localBranch.trim()
          : newBranch.trim() && (baseRef || 'HEAD')),
  );

  useEffect(() => {
    if (!readyForPreview) {
      setPreview(null);
      setPreviewLoading(false);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    const input: CreateWorktreeInput = {
      repoId: repo.id,
      mode,
      branch: mode === 'existing' ? branch.trim() : undefined,
      remoteBranch: mode === 'remote' ? remoteBranch.trim() : undefined,
      localBranch: mode === 'remote' ? localBranch.trim() : undefined,
      newBranch: mode === 'new' ? newBranch.trim() : undefined,
      baseRef: mode === 'new' ? baseRef.trim() || 'HEAD' : undefined,
      parentDir: parentDir.trim(),
      folderName: effectiveFolder,
    };
    const timer = window.setTimeout(async () => {
      try {
        const result = await onPreview(input);
        if (!cancelled) setPreview(result);
      } catch (error) {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(toErrorInfo(error));
        }
      } finally {
        if (!cancelled) setPreviewLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [repo.id, mode, branch, remoteBranch, localBranch, newBranch, baseRef, parentDir, effectiveFolder, readyForPreview, onPreview]);

  const issueFor = (field: 'parentDir' | 'folderName' | 'target' | 'branch' | 'general') =>
    (preview?.issues ?? []).find((item) => item.field === field);

  const folderIssue = issueFor('folderName') ?? issueFor('target');
  const parentIssue = issueFor('parentDir');
  const branchIssue = issueFor('branch');
  const generalIssues = (preview?.issues ?? []).filter((item) => item.field === 'general');
  const canSubmit =
    !submitting &&
    !previewLoading &&
    readyForPreview &&
    Boolean(preview) &&
    preview!.issues.length === 0 &&
    !previewError &&
    !branchesLoading &&
    !branchesError;

  const targetPath = preview?.targetPath ?? joinPathPreview(parentDir.trim(), effectiveFolder, platform);
  const confirmDisabled = !canSubmit;

  const buildInput = (): CreateWorktreeInput => ({
    repoId: repo.id,
    mode,
    branch: mode === 'existing' ? branch.trim() : undefined,
    remoteBranch: mode === 'remote' ? remoteBranch.trim() : undefined,
    localBranch: mode === 'remote' ? localBranch.trim() : undefined,
    newBranch: mode === 'new' ? newBranch.trim() : undefined,
    baseRef: mode === 'new' ? baseRef.trim() || 'HEAD' : undefined,
    parentDir: parentDir.trim(),
    folderName: effectiveFolder,
  });

  const handleSubmit = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit(buildInput());
      onClose();
    } catch (error) {
      setSubmitError(toErrorInfo(error));
      await onFailure?.();
    } finally {
      setSubmitting(false);
    }
  };

  const noLocalBranches = !branchesLoading && !branchesError && branches && availableLocal.length === 0;

  return (
    <Modal
      title="创建工作区"
      eyebrow={repo.name}
      icon={Plus}
      size="lg"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <div className="modal-footer-note">
            {previewLoading ? (
              <>
                <Loader2 size={14} className="spin" /> 正在检查路径与分支…
              </>
            ) : preview && preview.issues.length === 0 ? (
              <>
                <CheckCircle2 size={14} /> 检查通过，可以创建
              </>
            ) : (
              '创建前会自动检查路径与分支冲突'
            )}
          </div>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSubmit()}
            disabled={confirmDisabled || submitting}
            data-testid="create-submit"
          >
            {submitting ? <Loader2 size={15} className="spin" /> : <Plus size={15} />}
            {submitting ? '正在创建…' : '确认创建'}
          </button>
        </>
      }
    >
      <div className="create-dialog">
        <section className="form-section">
          <div className="form-label">创建方式</div>
          <div
            className="mode-grid"
            role="radiogroup"
            aria-label="创建方式"
            onKeyDown={(event) =>
              handleRadioGroupKeyDown(event, MODE_OPTIONS.map((item) => item.mode), mode, handleMode)
            }
          >
            {MODE_OPTIONS.map((option) => {
              const Icon = option.icon;
              const active = mode === option.mode;
              return (
                <button
                  key={option.mode}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active ? 0 : -1}
                  className={`mode-card ${active ? 'is-active' : ''}`}
                  onClick={() => handleMode(option.mode)}
                  disabled={submitting}
                  data-testid={`create-mode-${option.mode}`}
                >
                  <span className="mode-card-icon">
                    <Icon size={17} />
                  </span>
                  <span className="mode-card-text">
                    <strong>{option.title}</strong>
                    <small>{option.description}</small>
                  </span>
                  <span className="mode-radio" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        </section>

        {branchesError ? (
          <AlertBox
            tone="error"
            title="无法读取分支列表"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void loadBranches()}>
                <RefreshCw size={13} /> 重试
              </button>
            }
          >
            {branchesError.message}
          </AlertBox>
        ) : null}

        <section className="form-section">
          <div className="form-label">{mode === 'new' ? '分支信息' : mode === 'existing' ? '选择本地分支' : '选择远程分支'}</div>
          {mode === 'existing' ? (
            <div className="form-row">
              <label className="form-field form-field-grow">
                <span className="field-label">本地分支</span>
                <select
                  className={`select-control ${branchIssue ? 'has-error' : ''}`}
                  value={branch}
                  onChange={(event) => handleBranchChange(event.target.value)}
                  disabled={submitting || branchesLoading || availableLocal.length === 0}
                  data-testid="create-existing-branch"
                >
                  {availableLocal.length === 0 ? <option value="">没有可用的本地分支</option> : null}
                  {availableLocal.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {mode === 'remote' ? (
            <div className="form-grid-2">
              <label className="form-field">
                <span className="field-label">远程分支</span>
                <select
                  className={`select-control ${branchIssue ? 'has-error' : ''}`}
                  value={remoteBranch}
                  onChange={(event) => handleRemoteBranchChange(event.target.value)}
                  disabled={submitting || branchesLoading || remoteList.length === 0}
                  data-testid="create-remote-branch"
                >
                  {remoteList.length === 0 ? <option value="">没有可用的远程分支</option> : null}
                  {remoteList.map((item) => (
                    <option key={item.name} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="form-field">
                <span className="field-label">新本地分支名称</span>
                <input
                  className={`text-input mono ${branchIssue ? 'has-error' : ''}`}
                  value={localBranch}
                  onChange={(event) => handleLocalBranchChange(event.target.value)}
                  placeholder="feature/my-branch"
                  spellCheck={false}
                  disabled={submitting}
                  data-testid="create-local-branch"
                />
              </label>
            </div>
          ) : null}

          {mode === 'new' ? (
            <div className="form-grid-2">
              <label className="form-field">
                <span className="field-label">新分支名称</span>
                <input
                  className={`text-input mono ${branchIssue ? 'has-error' : ''}`}
                  value={newBranch}
                  onChange={(event) => handleNewBranchChange(event.target.value)}
                  placeholder={`${settings.branchPrefix || 'feature/'}branch-name`}
                  spellCheck={false}
                  autoFocus
                  disabled={submitting}
                  data-testid="create-new-branch"
                />
              </label>
              <label className="form-field">
                <span className="field-label">起点分支或提交</span>
                <select
                  className="select-control"
                  value={baseRef}
                  onChange={(event) => setBaseRef(event.target.value)}
                  disabled={submitting || branchesLoading}
                  data-testid="create-base-ref"
                >
                  {!baseOptions.some((option) => option.value === baseRef) && baseRef ? (
                    <option value={baseRef}>{baseRef}</option>
                  ) : null}
                  {baseOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          ) : null}

          {mode === 'existing' && noLocalBranches ? (
            <div className="field-hint field-hint-warn">所有本地分支都已被 Worktree 使用。可以改为“新建分支”来继续开发。</div>
          ) : null}
          {mode === 'remote' && !branchesLoading && remoteList.length === 0 ? (
            <div className="field-hint field-hint-warn">还没有远程分支。请先在终端执行 git fetch，再回来刷新。</div>
          ) : null}
          {branchIssue ? <div className="field-error">{branchIssue.message}</div> : null}
          {mode === 'new' ? (
            <div className="field-hint">
              新分支将从所选起点创建，并立即检出到这个独立工作区；分支默认前缀可在设置中修改。
            </div>
          ) : null}
          {mode === 'existing' ? (
            <div className="field-hint">
              当前选中：<code className="inline-code">{branch || '—'}</code>
              {branches?.local.find((item) => item.name === branch)?.upstream
                ? ` · 跟踪 ${branches.local.find((item) => item.name === branch)?.upstream}`
                : ''}
            </div>
          ) : null}
        </section>

        <section className="form-section">
          <div className="form-label">存放位置</div>
          <div className="form-field">
            <span className="field-label">存放目录</span>
            <div className="input-with-button">
              <input
                className={`text-input mono ${parentIssue ? 'has-error' : ''}`}
                value={parentDir}
                onChange={(event) => {
                  setParentDir(event.target.value);
                  setSubmitError(null);
                }}
                placeholder="选择或输入存放目录"
                aria-label="存放目录"
                spellCheck={false}
                disabled={submitting}
                data-testid="create-parent-dir"
              />
              <button type="button" className="btn btn-secondary" onClick={() => void browseParent()} disabled={submitting}>
                <FolderOpen size={15} /> 浏览…
              </button>
            </div>
            {parentIssue ? <div className="field-error">{parentIssue.message}</div> : null}
          </div>
          <div className="form-field">
            <span className="field-label">工作区目录名</span>
            <input
              className={`text-input mono ${folderIssue ? 'has-error' : ''}`}
              value={folderName}
              onChange={(event) => handleFolderChange(event.target.value)}
              placeholder="例如 feature-login"
              aria-label="工作区目录名"
              spellCheck={false}
              disabled={submitting}
              data-testid="create-folder-name"
            />
            {folderIssue ? <div className="field-error">{folderIssue.message}</div> : null}
            <div className="field-hint">
              会在存放目录下新建这个文件夹。目录名会随分支自动生成，也可以手动修改；目录不存在时自动创建。
            </div>
          </div>
        </section>

        <section className="create-summary" aria-label="即将创建的工作区">
          <div className="create-summary-head">
            <span>即将创建</span>
            {previewLoading ? <Loader2 size={14} className="spin" /> : preview && preview.issues.length === 0 ? <CheckCircle2 size={14} /> : null}
          </div>
          <dl>
            <div>
              <dt>工作区</dt>
              <dd>{effectiveFolder || '—'}</dd>
            </div>
            <div>
              <dt>检出分支</dt>
              <dd className="mono">
                <GitBranch size={13} /> {targetBranch || '—'}
                {mode === 'new' ? <span className="summary-base">从 {baseRef || 'HEAD'} 创建</span> : null}
              </dd>
            </div>
            <div>
              <dt>完整路径</dt>
              <dd className="mono create-summary-path">{targetPath || '—'}</dd>
            </div>
          </dl>
        </section>

        {generalIssues.map((issue) => (
          <div key={issue.code + issue.message} className="field-error">
            {issue.message}
          </div>
        ))}

        {previewError ? (
          <AlertBox tone="error" title="无法完成创建前检查">
            <div>{previewError.message}</div>
            {previewError.solution ? <div className="alert-solution">{previewError.solution}</div> : null}
          </AlertBox>
        ) : null}

        {submitError ? (
          <AlertBox tone="error" title="创建失败">
            <div>{submitError.message}</div>
            {submitError.detail ? <div className="alert-detail">{submitError.detail}</div> : null}
            {submitError.solution ? <div className="alert-solution">{submitError.solution}</div> : null}
            <div className="alert-persist-note">已保留当前填写的内容，你可以调整后重试。</div>
          </AlertBox>
        ) : null}
      </div>
    </Modal>
  );
}
