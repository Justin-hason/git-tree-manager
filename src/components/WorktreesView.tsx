import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  CheckCircle2,
  ChevronRight,
  Code2,
  Copy,
  FileMinus2,
  FilePenLine,
  FilePlus2,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  FolderX,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  HardDrive,
  Layers,
  LayoutGrid,
  List,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DeleteWorktreeInput,
  RepositoryInfo,
  SwitchBranchInput,
  WorktreeChanges,
  WorktreeInfo,
} from '../shared/types';
import { toErrorInfo } from '../lib/api';
import { relativeTime } from '../lib/format';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { AlertBox, ConfirmDialog } from './Modal';
import { DeleteWorktreeModal } from './DeleteWorktreeModal';
import { SwitchBranchModal } from './SwitchBranchModal';
import { WorktreeTasksPanel } from './WorktreeTasksPanel';

type ViewMode = 'list' | 'card';
type StatusFilter = 'all' | 'clean' | 'dirty' | 'locked' | 'missing';
type BranchFilter = 'all' | 'local' | 'detached';

interface WorktreesViewProps {
  repo: RepositoryInfo | null;
  gitReady: boolean;
  loading: boolean;
  onCreate: () => void;
  onAddRepository: () => void;
  onRefresh: () => void;
  onOpenFolder: (path: string) => Promise<boolean>;
  onOpenTerminal: (path: string) => Promise<boolean>;
  onOpenEditor: (path: string) => Promise<boolean>;
  onCopy: (text: string, label: string) => Promise<void>;
  onApplyRepository: (repo: RepositoryInfo) => void;
  onRemoveWorktree: (input: DeleteWorktreeInput) => Promise<void>;
  onPrune: (repoId: string) => Promise<void>;
  onSwitchBranch: (input: SwitchBranchInput) => Promise<void>;
  searchSignal: number;
}

function toneOf(worktree: WorktreeInfo): 'green' | 'amber' | 'red' | 'purple' | 'blue' {
  if (worktree.missing || worktree.state === 'error' || worktree.branchMissing) return 'red';
  if (worktree.locked) return 'purple';
  if (worktree.dirty) return 'amber';
  if (worktree.isDetached) return 'blue';
  return 'green';
}

function WorktreeBadges({ worktree, showKind = true }: { worktree: WorktreeInfo; showKind?: boolean }) {
  return (
    <span className="badge-row">
      {showKind ? (
        <span className={`badge ${worktree.isMain ? 'badge-main' : 'badge-neutral'}`}>
          {worktree.isMain ? <HardDrive size={11} /> : <Layers size={11} />}
          {worktree.isMain ? '主工作区' : '附属工作区'}
        </span>
      ) : null}
      {!worktree.missing && worktree.state !== 'error' && !worktree.locked && !worktree.dirty && !worktree.branchMissing ? (
        <span className="badge badge-green">
          <CheckCircle2 size={11} /> 干净
        </span>
      ) : null}
      {worktree.dirty ? (
        <span className="badge badge-amber">
          <FilePenLine size={11} /> 有修改
        </span>
      ) : null}
      {worktree.locked ? (
        <span className="badge badge-purple">
          <Lock size={11} /> 已锁定
        </span>
      ) : null}
      {worktree.missing ? (
        <span className="badge badge-red">
          <FolderX size={11} /> 目录缺失
        </span>
      ) : null}
      {worktree.state === 'error' ? (
        <span className="badge badge-red">
          <AlertCircle size={11} /> 状态异常
        </span>
      ) : null}
      {worktree.branchMissing ? (
        <span className="badge badge-red">
          <AlertCircle size={11} /> 分支缺失
        </span>
      ) : null}
      {worktree.isDetached ? (
        <span className="badge badge-blue">
          <GitCommitHorizontal size={11} /> 分离 HEAD
        </span>
      ) : null}
    </span>
  );
}

function SyncChips({ worktree }: { worktree: WorktreeInfo }) {
  if (!worktree.upstream) return null;
  if (worktree.ahead === 0 && worktree.behind === 0) return null;
  return (
    <span className="sync-chips" title={`与 ${worktree.upstream} 的差异`}>
      {worktree.ahead > 0 ? (
        <span className="sync-chip sync-ahead">
          <ArrowUp size={11} /> {worktree.ahead}
        </span>
      ) : null}
      {worktree.behind > 0 ? (
        <span className="sync-chip sync-behind">
          <ArrowDown size={11} /> {worktree.behind}
        </span>
      ) : null}
    </span>
  );
}

interface WorktreeRowProps {
  worktree: WorktreeInfo;
  selected: boolean;
  view: ViewMode;
  onSelect: () => void;
  onOpenFolder: () => void;
  onOpenTerminal: () => void;
  onOpenEditor: () => void;
  onCopyPath: () => void;
  onCopyBranch: () => void;
  onDelete: () => void;
  onContextMenu: (event: React.MouseEvent) => void;
}

function WorktreeRow({
  worktree,
  selected,
  view,
  onSelect,
  onOpenFolder,
  onOpenTerminal,
  onOpenEditor,
  onCopyPath,
  onCopyBranch,
  onDelete,
  onContextMenu,
}: WorktreeRowProps) {
  const tone = toneOf(worktree);
  const unavailable = worktree.missing;
  const changes = worktree.changes;
  const branchLabel = worktree.branch || '分离 HEAD';
  const stop = (handler: () => void) => (event: React.MouseEvent) => {
    event.stopPropagation();
    handler();
  };
  const cardClass = view === 'card' ? 'is-card' : '';
  return (
    <article
      className={`wt-row tone-${tone} ${cardClass} ${selected ? 'is-selected' : ''}`}
      onClick={onSelect}
      onDoubleClick={() => !unavailable && onOpenFolder()}
      onContextMenu={onContextMenu}
      aria-label={`${worktree.name}，分支 ${branchLabel}`}
      data-testid={`worktree-row-${worktree.name}`}
    >
      <div className="wt-main">
        <div className="wt-top">
          <span className={`wt-icon tone-bg-${tone}`}>
            {worktree.missing ? <FolderX size={19} /> : worktree.isMain ? <HardDrive size={19} /> : <GitBranch size={19} />}
          </span>
          <div className="wt-title-block">
            <div className="wt-name-line">
              <h3 className="wt-name">
                <button type="button" className="wt-name-btn" onClick={stop(onSelect)}>
                  {worktree.name}
                </button>
              </h3>
              <WorktreeBadges worktree={worktree} />
            </div>
            <div className="wt-path-line">
              <span className="wt-path-text" title={worktree.path}>
                {worktree.path}
              </span>
              <button type="button" className="inline-icon-btn" onClick={stop(onCopyPath)} title="复制工作区路径" aria-label="复制工作区路径">
                <Copy size={12} />
              </button>
            </div>
          </div>
          <div className="wt-quick-actions">
            <button type="button" className="icon-btn" onClick={stop(onOpenFolder)} disabled={unavailable} title={unavailable ? '目录已不存在' : '打开文件夹'} aria-label="打开文件夹">
              <FolderOpen size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={stop(onOpenTerminal)} disabled={unavailable} title={unavailable ? '目录已不存在' : '在终端中打开'} aria-label="在终端中打开">
              <Terminal size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={stop(onOpenEditor)} disabled={unavailable} title={unavailable ? '目录已不存在' : '使用 VS Code 打开'} aria-label="使用 VS Code 打开">
              <Code2 size={16} />
            </button>
            {!worktree.isMain ? (
              <button
                type="button"
                className="icon-btn icon-btn-danger"
                onClick={stop(onDelete)}
                disabled={unavailable}
                title={unavailable ? '目录已不存在，请清理失效记录' : '删除 Worktree…'}
                aria-label="删除 Worktree"
              >
                <Trash2 size={16} />
              </button>
            ) : null}
          </div>
        </div>

        <div className="wt-meta">
          <button
            type="button"
            className="branch-chip"
            onClick={stop(worktree.branch ? onCopyBranch : onSelect)}
            title={worktree.branch ? '点击复制分支名称' : '当前处于分离 HEAD 状态'}
          >
            <GitBranch size={13} />
            <span>{branchLabel}</span>
            {worktree.branch ? <Copy size={11} className="branch-chip-copy" /> : null}
          </button>

          {worktree.dirty ? (
            <span className="change-chips">
              {changes.modified > 0 ? (
                <span className="change-chip chip-mod">
                  <FilePenLine size={12} /> 修改 {changes.modified}
                </span>
              ) : null}
              {changes.added > 0 ? (
                <span className="change-chip chip-add">
                  <FilePlus2 size={12} /> 新增 {changes.added}
                </span>
              ) : null}
              {changes.deleted > 0 ? (
                <span className="change-chip chip-del">
                  <FileMinus2 size={12} /> 删除 {changes.deleted}
                </span>
              ) : null}
            </span>
          ) : !worktree.missing && worktree.state !== 'error' ? (
            <span className="wt-clean-text">
              <CheckCircle2 size={13} /> 工作区干净
            </span>
          ) : null}

          <SyncChips worktree={worktree} />

          <span className="wt-commit" title={worktree.commit ? `${worktree.commit.subject}\n${worktree.commit.author} · ${worktree.commit.date}` : '暂无提交'}>
            <GitCommitHorizontal size={13} />
            {worktree.missing ? (
              <span>工作区目录已不存在</span>
            ) : worktree.state === 'error' ? (
              <span>无法读取提交状态</span>
            ) : (
              <>
                <span className="wt-commit-subject">{worktree.commit?.subject || '尚无提交'}</span>
                {worktree.commit ? <span className="wt-commit-time">· {relativeTime(worktree.commit.date)}</span> : null}
              </>
            )}
          </span>
        </div>
      </div>
    </article>
  );
}

/* -------------------------------------------------------------------------- */
/* Detail panel                                                               */
/* -------------------------------------------------------------------------- */

function FileGroup({ label, files, tone, icon }: { label: string; files: string[]; tone: string; icon: React.ReactNode }) {
  if (files.length === 0) return null;
  return (
    <div className={`file-group tone-${tone}`}>
      <div className="file-group-head">
        <span className="file-group-title">
          {icon}
          {label}
        </span>
        <span className="file-group-count">{files.length}</span>
      </div>
      <ul className="file-list">
        {files.map((file) => (
          <li key={file} title={file}>
            <span className="file-bullet" />
            <span className="file-name">{file}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

interface WorktreeDetailProps {
  repo: RepositoryInfo;
  worktree: WorktreeInfo;
  onClose: () => void;
  onOpenFolder: () => void;
  onOpenTerminal: () => void;
  onOpenEditor: () => void;
  onCopy: (text: string, label: string) => void;
  onSwitchBranch: () => void;
}

function WorktreeDetail({
  repo,
  worktree,
  onClose,
  onOpenFolder,
  onOpenTerminal,
  onOpenEditor,
  onCopy,
  onSwitchBranch,
}: WorktreeDetailProps) {
  const tone = toneOf(worktree);
  const unavailable = worktree.missing;
  const changes: WorktreeChanges = worktree.changes;
  const switchDisabled = worktree.dirty || unavailable || worktree.state === 'error';
  const switchTitle = worktree.dirty
    ? '工作区有未提交的修改，请先处理后再切换分支'
    : unavailable
      ? '工作区目录已不存在'
      : worktree.state === 'error'
        ? '工作区状态异常，暂时不能切换分支'
        : '切换这个工作区检出的分支';
  return (
    <aside className="detail-panel" aria-label="工作区详情" data-testid="worktree-detail">
      <div className="detail-head">
        <div>
          <div className="eyebrow">工作区详情</div>
          <div className="detail-head-sub">{worktree.isMain ? '主工作区' : `附属工作区 · ${repo.name}`}</div>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭详情" title="关闭详情">
          <X size={18} />
        </button>
      </div>

      <div className="detail-body">
        <div className="detail-hero">
          <span className={`detail-hero-icon tone-bg-${tone}`}>
            {worktree.missing ? <FolderX size={22} /> : worktree.isMain ? <HardDrive size={22} /> : <GitBranch size={22} />}
          </span>
          <div className="detail-hero-text">
            <h2>{worktree.name}</h2>
            <div className="detail-branch-line">
              <GitBranch size={14} />
              <span className="mono">{worktree.branch || '分离 HEAD'}</span>
              {worktree.branch === repo.currentBranch && worktree.isMain ? <span className="dot-current" title="仓库当前分支" /> : null}
              {worktree.branch ? (
                <button
                  type="button"
                  className="inline-icon-btn"
                  onClick={() => onCopy(worktree.branch as string, '分支名称')}
                  title="复制分支名称"
                  aria-label="复制分支名称"
                >
                  <Copy size={12} />
                </button>
              ) : null}
            </div>
            <WorktreeBadges worktree={worktree} />
          </div>
        </div>

        <div className="path-box">
          <span className="path-box-icon">
            <FolderGit2 size={15} />
          </span>
          <span className="path-box-text mono" title={worktree.path}>
            {worktree.path}
          </span>
          <button type="button" className="icon-btn icon-btn-sm" onClick={() => onCopy(worktree.path, '工作区路径')} title="复制完整路径" aria-label="复制工作区路径">
            <Copy size={14} />
          </button>
        </div>

        <div className="quick-tiles">
          <button type="button" className="quick-tile" onClick={onOpenFolder} disabled={unavailable} title={unavailable ? '目录已不存在' : '打开文件夹'}>
            <span className="quick-tile-icon tone-green">
              <FolderOpen size={18} />
            </span>
            <span>打开文件夹</span>
          </button>
          <button type="button" className="quick-tile" onClick={onOpenTerminal} disabled={unavailable} title={unavailable ? '目录已不存在' : '在此目录下打开终端'}>
            <span className="quick-tile-icon tone-blue">
              <Terminal size={18} />
            </span>
            <span>打开终端</span>
          </button>
          <button type="button" className="quick-tile" onClick={onOpenEditor} disabled={unavailable} title={unavailable ? '目录已不存在' : '使用配置的编辑器打开（默认 VS Code）'}>
            <span className="quick-tile-icon tone-purple">
              <Code2 size={18} />
            </span>
            <span>VS Code 打开</span>
          </button>
        </div>

        {worktree.missing ? (
          <AlertBox tone="error" title="工作区目录已不存在">
            <div>{worktree.error || '这个目录可能被外部程序删除或移动了。'}</div>
            <div className="alert-solution">请刷新列表，然后通过列表上方的“清理失效记录”移除它的 Git 元数据。</div>
          </AlertBox>
        ) : null}
        {!worktree.missing && worktree.state === 'error' ? (
          <AlertBox tone="error" title="工作区状态异常">
            <div>{worktree.error || '无法读取工作区状态。'}</div>
            <div className="alert-solution">请刷新重试；如果问题持续出现，请在终端中运行 git status 检查仓库。</div>
          </AlertBox>
        ) : null}
        {worktree.locked ? (
          <AlertBox tone="warning" title="工作区已锁定">
            <div>锁定原因：{worktree.lockReason || '未填写'}</div>
            <div className="alert-solution">锁定的工作区不会被 git worktree prune 自动清理。如需删除，请在删除对话框中使用高级强制删除。</div>
          </AlertBox>
        ) : null}
        {worktree.branchMissing ? (
          <AlertBox tone="warning" title="关联的本地分支已不存在">
            <div>
              这个工作区记录的分支 <code>{worktree.branch}</code> 已不在本地分支列表中，可能是被外部工具删除或修改了 Git 引用。
            </div>
            <div className="alert-solution">
              可以在工作区干净时使用“切换分支”检出其他分支，或删除这个 Worktree；如目录中还有需要保留的修改，请先备份。
            </div>
          </AlertBox>
        ) : null}

        <section className="detail-section">
          <div className="section-heading">
            <span>分支与同步</span>
            <button type="button" className="link-btn" onClick={onSwitchBranch} disabled={switchDisabled} title={switchTitle} data-testid="detail-switch-branch">
              <ArrowLeftRight size={13} /> 切换分支
            </button>
          </div>
          <dl className="kv-list">
            <div>
              <dt>当前分支</dt>
              <dd>
                <code>{worktree.branch || '（分离 HEAD）'}</code>
              </dd>
            </div>
            <div>
              <dt>分支类型</dt>
              <dd>{worktree.isDetached ? '分离 HEAD（未关联本地分支）' : '本地分支'}</dd>
            </div>
            <div>
              <dt>上游分支</dt>
              <dd className="mono">{worktree.upstream || '未设置'}</dd>
            </div>
            <div>
              <dt>领先 / 落后</dt>
              <dd>
                {worktree.upstream ? (
                  <span className="ahead-behind">
                    <span className="ahead-pill">
                      <ArrowUp size={12} /> 领先 {worktree.ahead}
                    </span>
                    <span className="behind-pill">
                      <ArrowDown size={12} /> 落后 {worktree.behind}
                    </span>
                  </span>
                ) : (
                  <span className="muted">未设置上游分支，无法比较</span>
                )}
              </dd>
            </div>
          </dl>
        </section>

        <section className="detail-section">
          <div className="section-heading">
            <span>最近一次提交</span>
            {worktree.commit ? (
              <button type="button" className="link-btn" onClick={() => onCopy(worktree.commit!.hash, '提交哈希')}>
                <Copy size={13} /> 复制哈希
              </button>
            ) : null}
          </div>
          {worktree.commit ? (
            <div className="commit-card">
              <div className="commit-subject">{worktree.commit.subject}</div>
              <div className="commit-meta">
                <span>{worktree.commit.author}</span>
                <span className="dot-sep">·</span>
                <span title={worktree.commit.date}>{relativeTime(worktree.commit.date)}</span>
              </div>
              <div className="commit-hash-row">
                <code className="commit-hash" title={worktree.commit.hash}>
                  {worktree.commit.shortHash}
                </code>
              </div>
            </div>
          ) : (
            <div className="muted-block">还没有任何提交。完成首次提交后，这里会显示最近提交信息。</div>
          )}
        </section>

        <section className="detail-section">
          <div className="section-heading">
            <span>文件修改</span>
            {changes.total > 0 ? <span className="section-count">{changes.total} 个文件有变化</span> : null}
          </div>
          {worktree.missing || worktree.state === 'error' ? (
            <div className="muted-block">当前无法读取文件修改状态。</div>
          ) : changes.total === 0 ? (
            <div className="clean-state">
              <span className="clean-state-icon">
                <CheckCircle2 size={19} />
              </span>
              <div>
                <strong>工作区干净</strong>
                <span>没有未提交的修改，也没有未跟踪的文件。</span>
              </div>
            </div>
          ) : (
            <>
              {changes.conflicted > 0 ? (
                <AlertBox tone="error" title={`存在 ${changes.conflicted} 个合并冲突`}>
                  <div>请先在工作区中解决冲突并完成提交，再进行切换或删除操作。</div>
                </AlertBox>
              ) : null}
              <div className="change-count-grid">
                <div className="change-count tone-blue">
                  <span className="change-count-value">{changes.staged}</span>
                  <span className="change-count-label">已暂存</span>
                </div>
                <div className="change-count tone-amber">
                  <span className="change-count-value">{changes.unstaged}</span>
                  <span className="change-count-label">未暂存</span>
                </div>
                <div className="change-count tone-green">
                  <span className="change-count-value">{changes.added}</span>
                  <span className="change-count-label">新增文件</span>
                </div>
                <div className="change-count tone-red">
                  <span className="change-count-value">{changes.deleted}</span>
                  <span className="change-count-label">删除文件</span>
                </div>
              </div>
              <div className="file-groups">
                <FileGroup label="已暂存" files={changes.stagedFiles} tone="blue" icon={<CheckCircle2 size={13} />} />
                <FileGroup label="未暂存" files={changes.unstagedFiles} tone="amber" icon={<FilePenLine size={13} />} />
                <FileGroup label="新增" files={changes.addedFiles} tone="green" icon={<FilePlus2 size={13} />} />
                <FileGroup label="已删除" files={changes.deletedFiles} tone="red" icon={<FileMinus2 size={13} />} />
                <FileGroup label="已修改" files={changes.modifiedFiles} tone="amber" icon={<FilePenLine size={13} />} />
                <FileGroup label="未跟踪" files={changes.untrackedFiles} tone="blue" icon={<FilePlus2 size={13} />} />
                <FileGroup label="合并冲突" files={changes.conflictedFiles} tone="red" icon={<AlertTriangle size={13} />} />
              </div>
              <div className="changes-footnote">
                同一文件可能同时出现在“已暂存”和“未暂存”中（例如暂存后又继续修改）。
              </div>
            </>
          )}
        </section>

        <WorktreeTasksPanel
          repoId={repo.id}
          worktreeId={worktree.id}
          disabled={unavailable || worktree.state === 'error'}
        />

        <div className="detail-footnote">
          <GitMerge size={13} /> 状态读取于 {relativeTime(repo.fetchedAt)}
          {worktree.upstream ? ` · 上游 ${worktree.upstream}` : ''}
        </div>
      </div>
    </aside>
  );
}

/* -------------------------------------------------------------------------- */
/* Welcome / empty states                                                     */
/* -------------------------------------------------------------------------- */

function Welcome({ onAddRepository, gitReady }: { onAddRepository: () => void; gitReady: boolean }) {
  return (
    <div className="welcome">
      <div className="welcome-copy">
        <span className="eyebrow">LOCAL-FIRST GIT WORKTREES</span>
        <h1>
          把多个分支，
          <br />
          放进各自的<span className="welcome-accent">工作区</span>。
        </h1>
        <p>
          GitTree 把 Git Worktree 的常用操作变成清晰的可视化步骤。每个分支拥有独立目录，同时开发、互不打扰，所有版本控制仍然由本机 Git 完成。
        </p>
        <div className="welcome-steps">
          <div className="welcome-step">
            <span className="step-no">01</span>
            <div>
              <strong>添加本地仓库</strong>
              <span>选择已有的 Git 仓库文件夹，无需登录</span>
            </div>
          </div>
          <div className="welcome-step">
            <span className="step-no">02</span>
            <div>
              <strong>创建 Worktree</strong>
              <span>从已有分支、远程分支或新分支开始</span>
            </div>
          </div>
          <div className="welcome-step">
            <span className="step-no">03</span>
            <div>
              <strong>并行开发</strong>
              <span>一键打开文件夹、终端或 VS Code</span>
            </div>
          </div>
        </div>
        <div className="welcome-cta">
          <button type="button" className="btn btn-primary btn-lg" onClick={onAddRepository} disabled={!gitReady} data-testid="welcome-add-repo">
            <FolderPlus size={17} /> 添加本地仓库
          </button>
          <span className="welcome-note">
            <Lock size={13} /> 纯本地运行 · 不需要账号 · 不联网也能管理
          </span>
        </div>
      </div>
      <div className="welcome-visual" aria-hidden="true">
        <div className="visual-glow glow-one" />
        <div className="visual-glow glow-two" />
        <div className="visual-trunk" />
        <div className="visual-node node-trunk" />
        <div className="visual-branch branch-a" />
        <div className="visual-branch branch-b" />
        <div className="visual-window vw-main">
          <div className="vw-top">
            <span className="vw-dots"><i /><i /><i /></span>
            <span className="vw-label">主工作区</span>
          </div>
          <div className="vw-branch">
            <GitBranch size={14} /> main
          </div>
          <div className="vw-line w-70" />
          <div className="vw-line w-45" />
          <div className="vw-status"><CheckCircle2 size={12} /> 工作区干净</div>
        </div>
        <div className="visual-window vw-feature">
          <div className="vw-top">
            <span className="vw-dots"><i /><i /><i /></span>
            <span className="vw-label">附属工作区</span>
          </div>
          <div className="vw-branch amber">
            <GitBranch size={14} /> feature/login
          </div>
          <div className="vw-line w-60" />
          <div className="vw-status amber"><FilePenLine size={12} /> 2 个文件有修改</div>
        </div>
        <div className="visual-window vw-fix">
          <div className="vw-top">
            <span className="vw-dots"><i /><i /><i /></span>
            <span className="vw-label">附属工作区</span>
          </div>
          <div className="vw-branch blue">
            <GitBranch size={14} /> fix/urgent
          </div>
          <div className="vw-line w-50" />
          <div className="vw-status blue"><ArrowUp size={12} /> 领先上游 1 个提交</div>
        </div>
        <div className="visual-tree-icon">
          <svg viewBox="0 0 48 48" width="46" height="46" fill="none">
            <circle cx="13" cy="12" r="5" fill="currentColor" />
            <circle cx="35" cy="12" r="5" fill="currentColor" opacity="0.55" />
            <circle cx="13" cy="36" r="5" fill="currentColor" opacity="0.55" />
            <circle cx="35" cy="36" r="5" fill="currentColor" />
            <path d="M13 17v19M13 24c0-6 5-12 17-12M35 17v19M35 24c0 6-5 12-17 12" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
}

function EmptyLinked({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="empty-linked">
      <div className="empty-linked-graphic">
        <span className="el-node el-main" />
        <span className="el-line el-line-a" />
        <span className="el-line el-line-b" />
        <span className="el-node el-child el-child-a">
          <Plus size={15} />
        </span>
      </div>
      <div className="empty-linked-text">
        <strong>还没有附属工作区</strong>
        <span>为下一个分支创建一个独立目录，不影响你正在进行的开发。</span>
      </div>
      <button type="button" className="btn btn-primary" onClick={onCreate} data-testid="empty-create">
        <Plus size={15} /> 创建工作区
      </button>
    </div>
  );
}

function NoMatches({ onReset }: { onReset: () => void }) {
  return (
    <div className="no-matches">
      <span className="no-matches-icon">
        <Search size={24} />
      </span>
      <strong>没有找到匹配的工作区</strong>
      <span>试试更换关键词，或放宽状态与分支类型筛选。</span>
      <button type="button" className="btn btn-secondary btn-sm" onClick={onReset}>
        清除筛选条件
      </button>
    </div>
  );
}

function WorktreesSkeleton() {
  return (
    <div className="wt-skeleton-wrap" aria-label="正在加载工作区">
      <div className="skeleton-row skeleton-stats">
        {[0, 1, 2, 3].map((item) => (
          <div key={item} className="skeleton skeleton-stat" />
        ))}
      </div>
      <div className="skeleton skeleton-toolbar" />
      {[0, 1, 2].map((item) => (
        <div key={item} className="skeleton skeleton-card" />
      ))}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main worktrees view                                                        */
/* -------------------------------------------------------------------------- */

export function WorktreesView({
  repo,
  gitReady,
  loading,
  onCreate,
  onAddRepository,
  onRefresh,
  onOpenFolder,
  onOpenTerminal,
  onOpenEditor,
  onCopy,
  onApplyRepository,
  onRemoveWorktree,
  onPrune,
  onSwitchBranch,
  searchSignal,
}: WorktreesViewProps) {
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [branchFilter, setBranchFilter] = useState<BranchFilter>('all');
  const [view, setView] = useState<ViewMode>(() => {
    try {
      return localStorage.getItem('gtm.view') === 'card' ? 'card' : 'list';
    } catch {
      return 'list';
    }
  });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [context, setContext] = useState<{ x: number; y: number; worktree: WorktreeInfo } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorktreeInfo | null>(null);
  const [switchTarget, setSwitchTarget] = useState<WorktreeInfo | null>(null);
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [pruneError, setPruneError] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const lastSearchSignalRef = useRef(searchSignal);

  useEffect(() => {
    try {
      localStorage.setItem('gtm.view', view);
    } catch {
      // View preference is optional.
    }
  }, [view]);

  useEffect(() => {
    setSelectedId(null);
    setQuery('');
    setStatusFilter('all');
    setBranchFilter('all');
    setContext(null);
    setDeleteTarget(null);
    setSwitchTarget(null);
    setPruneOpen(false);
  }, [repo?.id]);

  useEffect(() => {
    if (searchSignal === lastSearchSignalRef.current) return;
    lastSearchSignalRef.current = searchSignal;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [searchSignal]);

  const worktrees = repo?.worktrees ?? [];

  useEffect(() => {
    if (selectedId && !worktrees.some((item) => item.id === selectedId)) {
      setSelectedId(null);
    }
  }, [worktrees, selectedId]);

  const selected = selectedId ? worktrees.find((item) => item.id === selectedId) ?? null : null;
  const linkedCount = worktrees.filter((item) => !item.isMain).length;
  const missing = worktrees.filter((item) => item.missing);
  const dirtyCount = worktrees.filter((item) => item.dirty).length;
  const cleanCount = worktrees.filter((item) => !item.missing && item.state !== 'error' && !item.dirty).length;
  const attentionCount = worktrees.filter(
    (item) => item.missing || item.locked || item.state === 'error' || item.branchMissing,
  ).length;

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return worktrees.filter((item) => {
      if (needle) {
        const haystack = `${item.name}\n${item.branch ?? ''}\n${item.path}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      if (statusFilter === 'clean' && (item.missing || item.state === 'error' || item.dirty)) return false;
      if (statusFilter === 'dirty' && !item.dirty) return false;
      if (statusFilter === 'locked' && !item.locked) return false;
      if (statusFilter === 'missing' && !item.missing) return false;
      if (branchFilter === 'detached' && !item.isDetached) return false;
      if (branchFilter === 'local' && item.isDetached) return false;
      return true;
    });
  }, [worktrees, query, statusFilter, branchFilter]);

  const filtersActive = Boolean(query.trim()) || statusFilter !== 'all' || branchFilter !== 'all';
  const resetFilters = () => {
    setQuery('');
    setStatusFilter('all');
    setBranchFilter('all');
  };

  const handleOpenFolder = useCallback(
    (path: string) => {
      void onOpenFolder(path);
    },
    [onOpenFolder],
  );
  const handleOpenTerminal = useCallback(
    (path: string) => {
      void onOpenTerminal(path);
    },
    [onOpenTerminal],
  );
  const handleOpenEditor = useCallback(
    (path: string) => {
      void onOpenEditor(path);
    },
    [onOpenEditor],
  );
  const handleCopyPath = useCallback(
    (path: string) => {
      void onCopy(path, '工作区路径');
    },
    [onCopy],
  );
  const handleCopyBranch = useCallback(
    (branch: string | null) => {
      if (branch) void onCopy(branch, '分支名称');
    },
    [onCopy],
  );

  const handlePrune = async () => {
    if (!repo || pruning) return;
    setPruning(true);
    setPruneError(null);
    try {
      await onPrune(repo.id);
      setPruneOpen(false);
      setSelectedId(null);
    } catch (error) {
      setPruneError(toErrorInfo(error).message);
    } finally {
      setPruning(false);
    }
  };

  if (!repo) {
    return (
      <div className="page-scroll welcome-page">
        <Welcome onAddRepository={onAddRepository} gitReady={gitReady} />
      </div>
    );
  }

  if (!repo.loaded) {
    return (
      <div className="worktrees-view">
        <div className="worktrees-scroll">
          {loading ? (
            <WorktreesSkeleton />
          ) : (
            <div className="empty-big">
              <span className="empty-big-icon">
                <GitBranch size={26} />
              </span>
              <strong>{gitReady ? '还没有读取这个仓库的工作区' : 'Git 环境尚未就绪'}</strong>
              <span>
                {gitReady
                  ? '点击刷新来扫描本地仓库。所有扫描都在后台进行，不会阻塞界面。'
                  : '需要本机 Git 才能扫描仓库。请先完成安装或修复 PATH，然后点击上方的“重新检测”。'}
              </span>
              <button type="button" className="btn btn-primary" onClick={onRefresh} disabled={!gitReady}>
                <RefreshCw size={15} /> 扫描工作区
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const makeContextItems = (worktree: WorktreeInfo): ContextMenuItem[] => {
    const unavailable = worktree.missing;
    return [
      {
        id: 'open-folder',
        label: '打开工作区文件夹',
        icon: FolderOpen,
        disabled: unavailable,
        hint: unavailable ? '目录已不存在' : undefined,
        onSelect: () => handleOpenFolder(worktree.path),
      },
      {
        id: 'open-terminal',
        label: '在终端中打开',
        icon: Terminal,
        disabled: unavailable,
        onSelect: () => handleOpenTerminal(worktree.path),
      },
      {
        id: 'open-editor',
        label: '使用 VS Code 打开',
        icon: Code2,
        disabled: unavailable,
        onSelect: () => handleOpenEditor(worktree.path),
      },
      { id: 'copy-path', label: '复制工作区路径', icon: Copy, onSelect: () => handleCopyPath(worktree.path) },
      {
        id: 'copy-branch',
        label: '复制分支名称',
        icon: GitBranch,
        disabled: !worktree.branch,
        hint: !worktree.branch ? '分离 HEAD 状态' : undefined,
        onSelect: () => handleCopyBranch(worktree.branch),
      },
      {
        id: 'copy-commands',
        label: '复制常用 Git 命令',
        icon: Terminal,
        onSelect: () => {
          void onCopy(
            `git -C "${worktree.path}" status\ngit -C "${worktree.path}" log --oneline --decorate -10`,
            '常用 Git 命令',
          );
        },
      },
      { id: 'view-detail', label: '查看详细信息', icon: ChevronRight, onSelect: () => setSelectedId(worktree.id) },
      { id: 'refresh', label: '刷新工作区状态', icon: RefreshCw, onSelect: onRefresh },
      {
        id: 'delete',
        label: '删除 Worktree…',
        icon: Trash2,
        danger: true,
        separatorBefore: true,
        disabled: worktree.isMain || unavailable,
        hint: worktree.isMain ? '主工作区不可删除' : unavailable ? '请清理失效记录' : undefined,
        onSelect: () => setDeleteTarget(worktree),
      },
    ];
  };

  return (
    <div className="worktrees-view">
      <div className="worktrees-scroll">
        <div className="overview-grid">
          <div className="stat-card stat-total">
            <span className="stat-icon tone-bg-green">
              <Layers size={19} />
            </span>
            <div className="stat-text">
              <span className="stat-label">工作区总数</span>
              <span className="stat-value">{worktrees.length}</span>
              <span className="stat-sub">
                {linkedCount > 0 ? `${linkedCount} 个附属 · 1 个主工作区` : '仅主工作区'}
              </span>
            </div>
          </div>
          <div className="stat-card stat-clean">
            <span className="stat-icon tone-bg-green">
              <CheckCircle2 size={19} />
            </span>
            <div className="stat-text">
              <span className="stat-label">干净工作区</span>
              <span className="stat-value">{cleanCount}</span>
              <span className="stat-sub">没有未提交的修改</span>
            </div>
          </div>
          <div className="stat-card stat-dirty">
            <span className="stat-icon tone-bg-amber">
              <FilePenLine size={19} />
            </span>
            <div className="stat-text">
              <span className="stat-label">有修改</span>
              <span className="stat-value">{dirtyCount}</span>
              <span className="stat-sub">{dirtyCount > 0 ? '切换或删除前需要先处理' : '所有修改都已提交'}</span>
            </div>
          </div>
          <div className="stat-card stat-attention">
            <span className={`stat-icon ${attentionCount > 0 ? 'tone-bg-red' : 'tone-bg-neutral'}`}>
              {attentionCount > 0 ? <AlertCircle size={19} /> : <Sparkles size={19} />}
            </span>
            <div className="stat-text">
              <span className="stat-label">需要关注</span>
              <span className="stat-value">{attentionCount}</span>
              <span className="stat-sub">{attentionCount > 0 ? '锁定、失效或状态异常' : '一切正常'}</span>
            </div>
          </div>
        </div>

        {missing.length > 0 ? (
          <div className="missing-banner" role="status">
            <span className="missing-banner-icon">
              <AlertTriangle size={17} />
            </span>
            <div className="missing-banner-text">
              <strong>{missing.length} 个 Worktree 的目录已经不存在</strong>
              <span>清理只会移除这些失效的 Git 元数据，不会删除任何实际文件；对应分支会保留。</span>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPruneOpen(true)} data-testid="prune-open">
              清理失效记录…
            </button>
          </div>
        ) : null}

        <div className="filter-bar">
          <div className="search-field filter-search">
            <Search size={15} />
            <input
              ref={searchRef}
              className="search-input"
              placeholder="搜索工作区名称、分支或路径…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              spellCheck={false}
              aria-label="搜索工作区"
              data-testid="worktree-search"
            />
            {query ? (
              <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
                <X size={14} />
              </button>
            ) : (
              <kbd className="search-kbd">Ctrl K</kbd>
            )}
          </div>
          <label className="filter-select-wrap">
            <span className="sr-only">按状态筛选</span>
            <select
              className={`select-control select-sm ${statusFilter !== 'all' ? 'is-active' : ''}`}
              value={statusFilter}
              onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
              aria-label="按状态筛选"
              data-testid="status-filter"
            >
              <option value="all">全部状态</option>
              <option value="clean">干净</option>
              <option value="dirty">有修改</option>
              <option value="locked">已锁定</option>
              <option value="missing">目录缺失</option>
            </select>
          </label>
          <label className="filter-select-wrap">
            <span className="sr-only">按分支类型筛选</span>
            <select
              className={`select-control select-sm ${branchFilter !== 'all' ? 'is-active' : ''}`}
              value={branchFilter}
              onChange={(event) => setBranchFilter(event.target.value as BranchFilter)}
              aria-label="按分支类型筛选"
            >
              <option value="all">全部分支</option>
              <option value="local">本地分支</option>
              <option value="detached">分离 HEAD</option>
            </select>
          </label>
          <div className="view-toggle" role="group" aria-label="切换显示方式">
            <button
              type="button"
              className={`view-toggle-btn ${view === 'list' ? 'is-active' : ''}`}
              onClick={() => setView('list')}
              title="列表视图"
              aria-pressed={view === 'list'}
              data-testid="view-list"
            >
              <List size={16} />
            </button>
            <button
              type="button"
              className={`view-toggle-btn ${view === 'card' ? 'is-active' : ''}`}
              onClick={() => setView('card')}
              title="卡片视图"
              aria-pressed={view === 'card'}
              data-testid="view-card"
            >
              <LayoutGrid size={16} />
            </button>
          </div>
        </div>

        <div className="list-meta-row">
          <span>
            显示 <strong>{filtered.length}</strong> / {worktrees.length} 个工作区
            {filtersActive ? ' · 已应用筛选' : ''}
          </span>
          {filtersActive ? (
            <button type="button" className="link-btn" onClick={resetFilters}>
              清除筛选
            </button>
          ) : null}
        </div>

        {worktrees.length === 0 ? (
          <div className="empty-big">
            <span className="empty-big-icon">
              <GitBranch size={26} />
            </span>
            <strong>这个仓库还没有可显示的工作区</strong>
            <span>Git 没有返回 Worktree 信息。可以刷新重试，或在终端中运行 git worktree list 检查仓库。</span>
            <button type="button" className="btn btn-secondary" onClick={onRefresh}>
              重新扫描
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <NoMatches onReset={resetFilters} />
        ) : (
          <div className={`wt-list ${view === 'card' ? 'wt-grid' : ''}`} data-testid="worktree-list">
            {filtered.map((worktree) => (
              <WorktreeRow
                key={worktree.id}
                worktree={worktree}
                selected={selectedId === worktree.id}
                view={view}
                onSelect={() => setSelectedId(worktree.id)}
                onOpenFolder={() => handleOpenFolder(worktree.path)}
                onOpenTerminal={() => handleOpenTerminal(worktree.path)}
                onOpenEditor={() => handleOpenEditor(worktree.path)}
                onCopyPath={() => handleCopyPath(worktree.path)}
                onCopyBranch={() => handleCopyBranch(worktree.branch)}
                onDelete={() => setDeleteTarget(worktree)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setContext({ x: event.clientX, y: event.clientY, worktree });
                }}
              />
            ))}
            {!filtersActive ? (
              view === 'card' ? (
                <button type="button" className="add-card" onClick={onCreate}>
                  <span className="add-card-icon">
                    <Plus size={22} />
                  </span>
                  <strong>创建工作区</strong>
                  <span>为另一个分支准备独立目录</span>
                </button>
              ) : null
            ) : null}
          </div>
        )}

        {worktrees.length > 0 && linkedCount === 0 && !filtersActive ? <EmptyLinked onCreate={onCreate} /> : null}
      </div>

      {selected ? (
        <WorktreeDetail
          repo={repo}
          worktree={selected}
          onClose={() => setSelectedId(null)}
          onOpenFolder={() => handleOpenFolder(selected.path)}
          onOpenTerminal={() => handleOpenTerminal(selected.path)}
          onOpenEditor={() => handleOpenEditor(selected.path)}
          onCopy={(text, label) => {
            void onCopy(text, label);
          }}
          onSwitchBranch={() => setSwitchTarget(selected)}
        />
      ) : null}

      {context ? (
        <ContextMenu
          x={context.x}
          y={context.y}
          items={makeContextItems(context.worktree)}
          onClose={() => setContext(null)}
          ariaLabel={`${context.worktree.name} 的操作菜单`}
        />
      ) : null}

      {deleteTarget ? (
        <DeleteWorktreeModal
          worktree={deleteTarget}
          repoId={repo.id}
          repoName={repo.name}
          onClose={() => setDeleteTarget(null)}
          onConfirm={onRemoveWorktree}
          onRepositoryUpdated={onApplyRepository}
          onOpenFolder={onOpenFolder}
        />
      ) : null}

      {switchTarget ? (
        <SwitchBranchModal repo={repo} worktree={switchTarget} onClose={() => setSwitchTarget(null)} onConfirm={onSwitchBranch} />
      ) : null}

      {pruneOpen ? (
        <ConfirmDialog
          title="清理失效的工作区记录"
          eyebrow={repo.name}
          icon={FolderX}
          tone="warning"
          confirmLabel={pruning ? '正在清理…' : '清理失效记录'}
          busy={pruning}
          onClose={() => {
            if (!pruning) {
              setPruneOpen(false);
              setPruneError(null);
            }
          }}
          onConfirm={() => void handlePrune()}
        >
          <p className="confirm-lead">
            以下 <strong>{missing.length}</strong> 个 Worktree 的磁盘目录已经不存在，清理后会从 Git 的 Worktree 列表中移除它们的元数据：
          </p>
          <ul className="confirm-path-list">
            {missing.map((item) => (
              <li key={item.id}>
                <span className="mono">{item.path}</span>
                <span className="badge badge-neutral">{item.branch || '分离 HEAD'}</span>
              </li>
            ))}
          </ul>
          <p className="confirm-note">不会删除任何实际文件，也不会删除关联分支。清理后可以重新为这些分支创建 Worktree。</p>
          {pruneError ? (
            <AlertBox tone="error" title="清理失败">
              {pruneError}
            </AlertBox>
          ) : null}
        </ConfirmDialog>
      ) : null}

    </div>
  );
}
