// Shared types used by the Electron main process, preload bridge and React renderer.

export type ThemeMode = 'system' | 'light' | 'dark';
export type TerminalType = 'wt' | 'powershell' | 'cmd' | 'git-bash' | 'custom';

export interface AppSettings {
  /** Parent directory used as the default place for new worktrees. */
  worktreeRoot: string;
  /** Default prefix offered when creating a new branch. */
  branchPrefix: string;
  /** Editor command or full executable path. The worktree path is appended as the last argument. */
  editorCommand: string;
  terminalType: TerminalType;
  terminalCustomCommand: string;
  theme: ThemeMode;
  /** Refresh every saved repository during application start. */
  refreshOnStartup: boolean;
  /** Periodically refresh the active repository while the window is focused. */
  autoRefresh: boolean;
  /** Restore the repository that was selected when the app was last closed. */
  autoLoadLastRepo: boolean;
}

export interface GitEnvStatus {
  available: boolean;
  version: string | null;
  executable: string;
  meetsMinimum: boolean;
  minVersion: string;
  message?: string;
  solution?: string;
}

export interface CommitInfo {
  hash: string;
  shortHash: string;
  date: string;
  subject: string;
  author: string;
}

export interface ChangeCounts {
  modified: number;
  added: number;
  deleted: number;
  staged: number;
  unstaged: number;
  untracked: number;
  conflicted: number;
  total: number;
}

export interface WorktreeChanges extends ChangeCounts {
  modifiedFiles: string[];
  addedFiles: string[];
  deletedFiles: string[];
  stagedFiles: string[];
  unstagedFiles: string[];
  untrackedFiles: string[];
  conflictedFiles: string[];
}

export type WorktreeState = 'clean' | 'dirty' | 'locked' | 'missing' | 'error';

export interface WorktreeInfo {
  id: string;
  repositoryId: string;
  /** Last path segment of the worktree directory. */
  name: string;
  path: string;
  branch: string | null;
  head: string | null;
  isMain: boolean;
  isDetached: boolean;
  isBare: boolean;
  locked: boolean;
  lockReason?: string;
  missing: boolean;
  /** True when the worktree metadata points to a local branch that no longer exists. */
  branchMissing: boolean;
  prunable: boolean;
  prunableReason?: string;
  state: WorktreeState;
  dirty: boolean;
  changes: WorktreeChanges;
  ahead: number;
  behind: number;
  upstream: string | null;
  commit: CommitInfo | null;
  error?: string;
}

export const WORKTREE_TASK_STATUSES = ['todo', 'in-progress', 'review', 'completed'] as const;
export type WorktreeTaskStatus = (typeof WORKTREE_TASK_STATUSES)[number];

/**
 * Local task metadata attached to one Worktree. Tasks live only in GitTree's own
 * data/state.json and are never written into Git repositories or worktree directories.
 */
export interface WorktreeTask {
  id: string;
  /** Matches WorktreeInfo.id (derived from repository id + normalized worktree path). */
  worktreeId: string;
  title: string;
  description: string;
  status: WorktreeTaskStatus;
  /** ISO-8601 timestamps. */
  createdAt: string;
  updatedAt: string;
  /** ISO-8601 timestamp, or null when the task has never been opened. */
  lastOpenedAt: string | null;
}

export interface CreateWorktreeTaskInput {
  /** Repository used to verify that the worktree currently exists. */
  repoId: string;
  worktreeId: string;
  title: string;
  description?: string;
  /** Defaults to 'todo' when omitted. */
  status?: WorktreeTaskStatus;
}

/** Only mutable fields are accepted; task ID, worktree ID and createdAt are system-managed. */
export interface UpdateWorktreeTaskInput {
  title?: string;
  description?: string;
  status?: WorktreeTaskStatus;
}

/** Persistent binding between a derived worktree ID and its last confirmed location. */
export interface WorktreeBinding {
  repoId: string;
  worktreeId: string;
  path: string;
  branch: string | null;
  isMain: boolean;
  /** False after a successful scan confirmed the Worktree no longer exists. */
  active: boolean;
  lastSeenAt: string;
}

/** A task cleanup deferred because the task state write failed. */
export interface TaskCleanupItem {
  repoId: string;
  worktreeId: string;
  createdAt: string;
  attempts: number;
  lastError: string | null;
}

export interface OrphanTaskInfo {
  task: WorktreeTask;
  binding: WorktreeBinding | null;
}

export interface TaskTargetOption {
  repoId: string;
  repoName: string;
  worktreeId: string;
  worktreeName: string;
  path: string;
  branch: string | null;
  isMain: boolean;
}

export interface TaskCleanupRetryResult {
  processed: number;
  remaining: number;
}

/* --------------------------------- GitHub --------------------------------- */

export interface GitHubAccount {
  login: string;
  name: string | null;
  avatarUrl: string | null;
  htmlUrl: string;
}

export interface GitHubRepoSummary {
  id: number;
  fullName: string;
  owner: string;
  name: string;
  description: string | null;
  defaultBranch: string;
  stars: number;
  forks: number;
  pushedAt: string | null;
  updatedAt: string | null;
  language: string | null;
  htmlUrl: string;
  private: boolean;
}

export interface GitHubRelease {
  id: number;
  tagName: string;
  name: string | null;
  body: string | null;
  draft: boolean;
  prerelease: boolean;
  createdAt: string;
  publishedAt: string | null;
  targetCommitish: string;
  htmlUrl: string;
  authorLogin: string | null;
}

export interface GitHubTag {
  name: string;
  commitSha: string;
}

export interface GitHubBranch {
  name: string;
  commitSha: string;
  protected: boolean;
}

export interface GitHubCommit {
  sha: string;
  message: string;
  authorLogin: string | null;
  authorName: string | null;
  authoredAt: string | null;
  committedAt: string | null;
  htmlUrl: string;
  parents: string[];
}

export interface GitHubCommitFile {
  filename: string;
  previousFilename: string | null;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch: string | null;
}

export interface GitHubCommitDetail {
  sha: string;
  message: string;
  authorLogin: string | null;
  authorName: string | null;
  authoredAt: string | null;
  committedAt: string | null;
  htmlUrl: string;
  parents: string[];
  stats: { additions: number; deletions: number; total: number };
  files: GitHubCommitFile[];
  fromCache?: boolean;
  warning?: string;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  state: string;
  merged: boolean;
  draft: boolean;
  authorLogin: string | null;
  createdAt: string;
  updatedAt: string;
  mergedAt: string | null;
  headRef: string;
  baseRef: string;
  mergeCommitSha: string | null;
  htmlUrl: string;
}

export interface GitHubAccountStatus {
  connected: boolean;
  secureStorageAvailable: boolean;
  account: GitHubAccount | null;
}

export interface GitHubAccessibleRepos {
  repositories: GitHubRepoSummary[];
  fetchedAt: string | null;
  fromCache: boolean;
  warning?: string;
}

export interface GitHubAddedRepository {
  info: GitHubRepoSummary;
  addedAt: string;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface GitHubRepositoryDetail {
  info: GitHubRepoSummary;
  addedAt: string;
  lastSyncAt: string | null;
  fromCache: boolean;
  warning?: string;
  releases: GitHubRelease[];
  tags: GitHubTag[];
  branches: GitHubBranch[];
  commits: GitHubCommit[];
  pullRequests: GitHubPullRequest[];
}

export interface GitHubLocalWorktree {
  path: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
}

export interface GitHubLocalRepository {
  id: string;
  name: string;
  path: string;
  remotes: string[];
  githubRepositories: string[];
  worktrees: GitHubLocalWorktree[];
}

export type GitHubGraphNodeType = 'release' | 'tag' | 'branch' | 'pr' | 'merge' | 'commit';
export type GitHubCommitSource = 'remote' | 'local' | 'both';

export interface GitHubGraphNode {
  id: string;
  type: GitHubGraphNodeType;
  level: 1 | 2 | 3;
  label: string;
  sublabel: string | null;
  date: string | null;
  sha: string | null;
  ref: string | number | null;
  source: GitHubCommitSource;
  localRepositoryIds?: string[];
}

export interface GitHubGraphEdge {
  id: string;
  from: string;
  to: string;
  type: 'parent' | 'release-tag' | 'tag-commit' | 'branch-head' | 'pr-merge';
}

export interface GitHubRepositoryGraph {
  repoFullName: string;
  defaultBranch: string;
  historyMonths: number;
  generatedAt: string;
  nodes: GitHubGraphNode[];
  edges: GitHubGraphEdge[];
  missingParents: number;
  localRepositories: GitHubLocalRepository[];
  associationManual: boolean;
  localWarnings: string[];
}

export type GitHubSyncAction = 'pull' | 'push' | 'merge' | 'fetch' | 'abort-merge';

export interface GitHubSyncWorktreeAnalysis {
  repositoryId: string;
  repositoryName: string;
  repositoryPath: string;
  worktreePath: string;
  branch: string | null;
  detached: boolean;
  headSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirtyCount: number;
  conflictFiles: string[];
  mergeInProgress: boolean;
  error?: string;
}

export interface GitHubSyncRepositoryAnalysis {
  repositoryId: string;
  repositoryName: string;
  repositoryPath: string;
  worktrees: GitHubSyncWorktreeAnalysis[];
}

export interface GitHubSyncPreview {
  confirmationId: string;
  action: GitHubSyncAction;
  repositoryId: string;
  repositoryName: string;
  worktreePath: string;
  branch: string | null;
  headSha: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirtyCount: number;
  mergeInProgress: boolean;
  command: string;
  title: string;
  summary: string;
  impact: string[];
  warnings: string[];
  risk: 'low' | 'medium' | 'high';
  recoverable: boolean;
  canExecute: boolean;
  blockingReasons: string[];
  createdAt: string;
}

export interface GitHubSyncResult {
  ok: boolean;
  action: GitHubSyncAction;
  repositoryId: string;
  worktreePath: string;
  message: string;
  output: string;
  conflictFiles: string[];
  mergeInProgress: boolean;
  analysis: GitHubSyncWorktreeAnalysis | null;
}

export interface GitHubSyncPreferences {
  autoFetchEnabled: boolean;
}

export interface RepositoryInfo {
  id: string;
  name: string;
  path: string;
  addedAt: string;
  /** False when the repository has been loaded from disk but not scanned yet. */
  loaded: boolean;
  missing: boolean;
  error?: string;
  errorSolution?: string;
  currentBranch: string | null;
  worktrees: WorktreeInfo[];
  fetchedAt?: string;
  /** Non-fatal maintenance warnings (for example a deferred task cleanup). */
  taskWarnings?: string[];
}

export interface WorktreeUsage {
  worktreeId: string;
  worktreeName: string;
  path: string;
  isMain: boolean;
  missing: boolean;
}

export interface BranchInfo {
  name: string;
  fullName: string;
  type: 'local' | 'remote';
  commit: CommitInfo | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  merged: boolean | null;
  usedBy: WorktreeUsage | null;
  isHead: boolean;
  isRemoteDefault: boolean;
}

export interface BranchList {
  local: BranchInfo[];
  remote: BranchInfo[];
  mergedBase: string | null;
  /** True when the base used for merge analysis is a detached HEAD. */
  mergedBaseDetached: boolean;
}

export interface PreviewIssue {
  field: 'parentDir' | 'folderName' | 'target' | 'branch' | 'general';
  code: string;
  message: string;
}

export interface WorktreePreview {
  targetPath: string;
  folderName: string;
  localBranch: string | null;
  issues: PreviewIssue[];
}

export type CreateWorktreeMode = 'existing' | 'remote' | 'new';

export interface CreateWorktreeInput {
  repoId: string;
  mode: CreateWorktreeMode;
  /** Local branch to check out (mode = existing). */
  branch?: string;
  /** Remote-tracking branch such as origin/feature/login (mode = remote). */
  remoteBranch?: string;
  /** Local branch created for a remote branch (mode = remote). */
  localBranch?: string;
  /** New branch name (mode = new). */
  newBranch?: string;
  /** Start point for the new branch (mode = new). */
  baseRef?: string;
  parentDir: string;
  folderName: string;
}

export interface DeleteWorktreeInput {
  repoId: string;
  path: string;
  force: boolean;
}

export interface SwitchBranchInput {
  repoId: string;
  worktreePath: string;
  branch: string;
}

export interface CreateBranchInput {
  repoId: string;
  name: string;
  startRef?: string;
}

export interface DeleteBranchInput {
  repoId: string;
  name: string;
  force: boolean;
}

export interface RenameBranchInput {
  repoId: string;
  oldName: string;
  newName: string;
}

export interface TrackBranchInput {
  repoId: string;
  remoteRef: string;
  localName: string;
}

export type LogAction =
  | 'worktree.create'
  | 'worktree.remove'
  | 'worktree.prune'
  | 'worktree.switch'
  | 'branch.create'
  | 'branch.delete'
  | 'branch.rename'
  | 'branch.track'
  | 'repo.add'
  | 'repo.remove'
  | 'repo.relocate';

export interface OperationLog {
  id: string;
  timestamp: string;
  action: LogAction;
  title: string;
  target: string;
  repoId?: string;
  repoName?: string;
  command: string;
  cwd?: string;
  output: string;
  error?: string;
  success: boolean;
  durationMs: number;
}

export interface BootstrapData {
  repositories: RepositoryInfo[];
  settings: AppSettings;
  logs: OperationLog[];
  gitEnv: GitEnvStatus;
  lastRepoId: string | null;
  platform: string;
  dataDir: string;
  /** Startup warning about state.json (corrupt, read-only protection, failed migration). */
  dataWarning?: string;
}

export interface PruneResult {
  removed: number;
  output: string;
  repository: RepositoryInfo;
  taskWarnings?: string[];
}

export interface AppErrorInfo {
  code: string;
  message: string;
  detail?: string;
  solution?: string;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: AppErrorInfo };

export interface RendererApi {
  bootstrap(): Promise<ApiResult<BootstrapData>>;
  checkEnvironment(): Promise<ApiResult<GitEnvStatus>>;
  repositories: {
    addFromDialog(): Promise<ApiResult<RepositoryInfo | null>>;
    addPath(path: string): Promise<ApiResult<RepositoryInfo>>;
    remove(id: string): Promise<ApiResult<boolean>>;
    relocateFromDialog(id: string): Promise<ApiResult<RepositoryInfo | null>>;
    refresh(id: string): Promise<ApiResult<RepositoryInfo>>;
    refreshAll(): Promise<ApiResult<RepositoryInfo[]>>;
    cancelQueries(): Promise<ApiResult<number>>;
    setLast(id: string | null): Promise<ApiResult<boolean>>;
  };
  worktrees: {
    preview(input: CreateWorktreeInput): Promise<ApiResult<WorktreePreview>>;
    create(input: CreateWorktreeInput): Promise<ApiResult<RepositoryInfo>>;
    remove(input: DeleteWorktreeInput): Promise<ApiResult<RepositoryInfo>>;
    prune(repoId: string): Promise<ApiResult<PruneResult>>;
    switchBranch(input: SwitchBranchInput): Promise<ApiResult<RepositoryInfo>>;
  };
  branches: {
    list(repoId: string): Promise<ApiResult<BranchList>>;
    create(input: CreateBranchInput): Promise<ApiResult<BranchList>>;
    remove(input: DeleteBranchInput): Promise<ApiResult<BranchList>>;
    rename(input: RenameBranchInput): Promise<ApiResult<BranchList>>;
    track(input: TrackBranchInput): Promise<ApiResult<BranchList>>;
  };
  tasks: {
    list(worktreeId: string): Promise<ApiResult<WorktreeTask[]>>;
    create(input: CreateWorktreeTaskInput): Promise<ApiResult<WorktreeTask>>;
    update(taskId: string, input: UpdateWorktreeTaskInput): Promise<ApiResult<WorktreeTask>>;
    updateStatus(taskId: string, status: WorktreeTaskStatus): Promise<ApiResult<WorktreeTask>>;
    remove(taskId: string): Promise<ApiResult<boolean>>;
    markOpened(taskId: string): Promise<ApiResult<WorktreeTask>>;
    listOrphans(): Promise<ApiResult<OrphanTaskInfo[]>>;
    reassign(taskId: string, repoId: string, worktreeId: string): Promise<ApiResult<WorktreeTask>>;
    listTargets(): Promise<ApiResult<TaskTargetOption[]>>;
    cleanupQueue(): Promise<ApiResult<TaskCleanupItem[]>>;
    retryCleanup(): Promise<ApiResult<TaskCleanupRetryResult>>;
  };
  github: {
    status(): Promise<ApiResult<GitHubAccountStatus>>;
    connect(token: string): Promise<ApiResult<GitHubAccountStatus>>;
    disconnect(): Promise<ApiResult<GitHubAccountStatus>>;
    accessibleRepos(): Promise<ApiResult<GitHubAccessibleRepos>>;
    addedRepositories(): Promise<ApiResult<GitHubAddedRepository[]>>;
    addRepository(fullName: string): Promise<ApiResult<GitHubRepositoryDetail>>;
    removeRepository(fullName: string): Promise<ApiResult<boolean>>;
    repository(fullName: string): Promise<ApiResult<GitHubRepositoryDetail>>;
    refreshRepository(fullName: string): Promise<ApiResult<GitHubRepositoryDetail>>;
    graph(fullName: string): Promise<ApiResult<GitHubRepositoryGraph>>;
    loadHistory(fullName: string, months: number): Promise<ApiResult<GitHubRepositoryGraph>>;
    commitDetail(fullName: string, sha: string): Promise<ApiResult<GitHubCommitDetail>>;
    localRepositories(): Promise<ApiResult<GitHubLocalRepository[]>>;
    setLocalAssociations(fullName: string, repoIds: string[]): Promise<ApiResult<GitHubRepositoryGraph>>;
    syncAnalysis(fullName: string): Promise<ApiResult<GitHubSyncRepositoryAnalysis[]>>;
    previewSync(
      fullName: string,
      repositoryId: string,
      worktreePath: string,
      action: GitHubSyncAction,
      options: { forceWithLease?: boolean },
    ): Promise<ApiResult<GitHubSyncPreview>>;
    executeSync(fullName: string, confirmationId: string): Promise<ApiResult<GitHubSyncResult>>;
    syncPreferences(): Promise<ApiResult<GitHubSyncPreferences>>;
    setSyncPreferences(enabled: boolean): Promise<ApiResult<GitHubSyncPreferences>>;
  };
  logs: {
    list(): Promise<ApiResult<OperationLog[]>>;
    clear(): Promise<ApiResult<OperationLog[]>>;
  };
  settings: {
    update(patch: Partial<AppSettings>): Promise<ApiResult<AppSettings>>;
    reset(): Promise<ApiResult<AppSettings>>;
  };
  dialogs: {
    selectDirectory(title?: string, defaultPath?: string): Promise<ApiResult<string | null>>;
    selectFile(title?: string, defaultPath?: string): Promise<ApiResult<string | null>>;
  };
  system: {
    openFolder(path: string): Promise<ApiResult<boolean>>;
    openInEditor(path: string): Promise<ApiResult<boolean>>;
    openInTerminal(path: string): Promise<ApiResult<boolean>>;
    copyText(text: string): Promise<ApiResult<boolean>>;
    joinPath(parent: string, child: string, platform: string): Promise<ApiResult<string>>;
  };
}

// `git worktree list --porcelain -z` (used for every worktree scan) requires Git 2.36.0.
export const MIN_GIT_VERSION = '2.36.0';
