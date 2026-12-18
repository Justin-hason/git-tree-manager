import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MIN_GIT_VERSION,
  WORKTREE_TASK_STATUSES,
  type AppSettings,
  type BootstrapData,
  type BranchList,
  type CreateBranchInput,
  type CreateWorktreeTaskInput,
  type CreateWorktreeInput,
  type DeleteBranchInput,
  type DeleteWorktreeInput,
  type GitEnvStatus,
  type LogAction,
  type OperationLog,
  type OrphanTaskInfo,
  type PreviewIssue,
  type PruneResult,
  type RenameBranchInput,
  type RepositoryInfo,
  type SwitchBranchInput,
  type TaskCleanupItem,
  type TaskCleanupRetryResult,
  type TaskTargetOption,
  type TrackBranchInput,
  type UpdateWorktreeTaskInput,
  type WorktreeInfo,
  type WorktreePreview,
  type WorktreeState,
  type WorktreeTask,
  type WorktreeTaskStatus,
} from '../../src/shared/types';
import { parseBranchRefs } from './branch-parser';
import { mapWithConcurrency } from './concurrency';
import { AppError, firstLine, toAppError } from './errors';
import { evaluateGitEnvironment, parseGitVersion } from './git-capabilities';
import { combineOutput, formatCommand, GitRunner, type GitResult, type GitRunOptions } from './git-runner';
import { canonicalPath, folderNameProblem, pathKey, samePath } from './path-utils';
import { Store, type StoredRepository } from './store';
import {
  emptyChanges,
  parseCommitLine,
  parseStatusPorcelainV2,
  parseWorktreePorcelain,
  type RawWorktree,
} from './worktree-parser';

/** Upper bound for parallel per-worktree Git queries inside one repository refresh. */
export const WORKTREE_SCAN_CONCURRENCY = 4;
/** Upper bound for how many repositories refreshAll scans at the same time. */
export const REPOSITORY_REFRESH_CONCURRENCY = 2;

function branchSyntaxProblem(name: string): string | null {
  if (!name) return '请输入分支名称。';
  if (/^[-/]/.test(name) || name.endsWith('/') || name.endsWith('.') || name.endsWith('.lock')) {
    return '分支名称不能以“-”或“/”开头，也不能以“/”、“.”或“.lock”结尾。';
  }
  if (name.includes('//') || name.includes('..') || name.includes('@{') || /[\s~^:?*[\\\u0000-\u001f]/.test(name)) {
    return '分支名称不符合 Git 规则：不能包含空格、~、^、:、?、*、[、\\，也不能包含“..”或“@{”。';
  }
  if (name === '@') return '分支名称不能只有一个“@”。';
  return null;
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new AppError('INVALID_INPUT', `参数 ${field} 缺失或格式不正确。`);
  }
  return value.trim();
}

const TASK_STATUS_SET = new Set<string>(WORKTREE_TASK_STATUSES);
const TASK_TITLE_MAX = 100;
const TASK_DESCRIPTION_MAX = 2000;

function requireTaskTitle(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_TASK_TITLE', '任务标题必须是字符串。');
  }
  const title = value.trim();
  if (title.length < 1 || title.length > TASK_TITLE_MAX) {
    throw new AppError(
      'INVALID_TASK_TITLE',
      `任务标题不能为空，长度必须在 1～${TASK_TITLE_MAX} 个字符之间。`,
      `去除首尾空白后的长度为 ${title.length}。`,
    );
  }
  return title;
}

function requireTaskDescription(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError('INVALID_TASK_DESCRIPTION', '任务描述必须是字符串。');
  }
  if (value.length > TASK_DESCRIPTION_MAX) {
    throw new AppError(
      'INVALID_TASK_DESCRIPTION',
      `任务描述不能超过 ${TASK_DESCRIPTION_MAX} 个字符。`,
      `当前长度为 ${value.length}。`,
    );
  }
  return value;
}

function requireTaskStatus(value: unknown): WorktreeTaskStatus {
  if (typeof value !== 'string' || !TASK_STATUS_SET.has(value)) {
    throw new AppError(
      'INVALID_TASK_STATUS',
      '任务状态无效，必须是 todo、in-progress、review 或 completed。',
      typeof value === 'string' ? `收到的状态：${value}` : `收到的状态类型：${typeof value}`,
      '请使用任务状态选择器提供的四种状态之一。',
    );
  }
  return value as WorktreeTaskStatus;
}

/* -------------------------------------------------------------------------- */
/* Failure mapping                                                            */
/* -------------------------------------------------------------------------- */

type FailureContext =
  | 'generic'
  | 'repoCheck'
  | 'addWorktree'
  | 'removeWorktree'
  | 'deleteBranch'
  | 'createBranch'
  | 'renameBranch'
  | 'switchBranch'
  | 'trackBranch'
  | 'prune';

function mapFailure(result: GitResult, context: FailureContext, extra?: { branch?: string; target?: string }): AppError {
  const detail = combineOutput(result) || result.spawnError || `退出码 ${String(result.code ?? 'unknown')}`;
  if (result.aborted) return new AppError('CANCELLED', '操作已取消。', detail);
  if (result.timedOut) {
    return new AppError(
      'GIT_TIMEOUT',
      'Git 操作超时，仓库可能过大或磁盘响应缓慢。',
      detail,
      '请稍后重试；也可以先关闭占用仓库的其他程序，或在终端中检查仓库状态。',
    );
  }
  if (result.spawnError === 'ENOENT') {
    return new AppError('GIT_NOT_FOUND', '未找到 Git 可执行文件。', detail, '请安装 Git 并确保 git.exe 位于 PATH 中，然后重新检测环境。');
  }
  if (result.spawnError === 'EACCES' || result.spawnError === 'EPERM') {
    return new AppError('PERMISSION_DENIED', '没有权限执行 Git 命令或访问该目录。', detail, '请检查目录权限，并确认没有其他程序正在占用相关文件。');
  }
  const lower = detail.toLowerCase();

  if (/is already checked out at|already used by worktree|is already checked out in another worktree/.test(lower)) {
    return new AppError(
      'BRANCH_IN_USE',
      `分支${extra?.branch ? `“${extra.branch}”` : ''}已被另一个工作区占用。同一个本地分支同一时间只能在一个 Worktree 中检出。`,
      detail,
      '请选择其他分支，或先在那 个工作区切换到别的分支后再试。',
    );
  }
  if (/cannot remove.*main working tree|is a main working tree/.test(lower)) {
    return new AppError('MAIN_WORKTREE', '主工作区不能通过 Worktree 操作删除。', detail, '主工作区对应仓库本身；如需停止管理，请使用“移除仓库”。');
  }
  if (/contains modified or untracked files|use --force to delete/.test(lower)) {
    return new AppError(
      'DIRTY_WORKTREE',
      '工作区里还有未提交的修改，Git 已拒绝删除。',
      detail,
      '请先提交或清理修改；如确认不需要这些修改，可在高级选项中使用强制删除。',
    );
  }
  if (/is locked/.test(lower) && context === 'removeWorktree') {
    return new AppError(
      'WORKTREE_LOCKED',
      '目标工作区已处于锁定状态，不能直接删除。',
      detail,
      '请先确认锁定原因；如确需删除，可使用高级强制删除，或先在终端执行 git worktree unlock。',
    );
  }
  if (/not fully merged/.test(lower)) {
    return new AppError(
      'BRANCH_UNMERGED',
      `分支${extra?.branch ? `“${extra.branch}”` : ''}包含尚未合并的提交。`,
      detail,
      '如这些提交不再需要，可在确认分支名称后使用高级强制删除。',
    );
  }
  if (/cannot delete branch.*used by worktree|cannot delete branch.*checked out at/.test(lower)) {
    return new AppError(
      'BRANCH_IN_USE',
      `分支${extra?.branch ? `“${extra.branch}”` : ''}正被某个 Worktree 使用，不能删除。`,
      detail,
      '请先在该工作区切换到其他分支，或删除对应 Worktree 后再删除分支。',
    );
  }
  if (/is not a working tree|not a valid directory|not a directory/.test(lower) && context === 'removeWorktree') {
    return new AppError('WORKTREE_NOT_FOUND', '没有找到对应的 Worktree 记录。', detail, '请刷新工作区列表后重试。');
  }
  if (/not a git repository|this operation must be run in a work tree|not a working tree/.test(lower)) {
    return new AppError(
      context === 'repoCheck' ? 'NOT_A_REPOSITORY' : 'REPOSITORY_UNAVAILABLE',
      context === 'repoCheck' ? '所选目录不是有效的 Git 工作仓库。' : '仓库不可用，目录可能已损坏或不再是 Git 仓库。',
      detail,
      context === 'repoCheck'
        ? '请选择包含 .git 的仓库根目录（或其子目录），不要选择普通文件夹或裸仓库。'
        : '请确认仓库目录仍然存在且 .git 完整，然后刷新或重新选择目录。',
    );
  }
  if (/not a valid object name|not a valid commit name|not something we can merge|unknown revision|bad revision|invalid reference|not a valid ref/.test(lower)) {
    return new AppError('INVALID_REF', '找不到指定的分支或提交。', detail, '请刷新列表，确认目标分支仍然存在。');
  }
  if (/branch named .* already exists|a branch named/.test(lower)) {
    return new AppError('BRANCH_EXISTS', '同名分支已经存在。', detail, '请更换分支名称，或直接选择该分支创建 Worktree。');
  }
  if (/already exists/.test(lower) && context === 'addWorktree') {
    return new AppError('TARGET_EXISTS', '目标工作区目录已经存在。', detail, '请更换工作区目录名或存放位置后重试。');
  }
  if (/already exists/.test(lower) && context === 'createBranch') {
    return new AppError('BRANCH_EXISTS', '同名分支已经存在。', detail, '请更换分支名称，或直接选择该分支创建 Worktree。');
  }
  if (/invalid branch name|not a valid branch name|is not a valid branch name/.test(lower)) {
    return new AppError('INVALID_BRANCH', '分支名称不符合 Git 命名规则。', detail, '请使用不含空格、~、^、:、?、*、[、\\ 的名称，并避免以“-”开头或以“.lock”结尾。');
  }
  if (/permission denied|access is denied|eacces|eperm/.test(lower)) {
    return new AppError('PERMISSION_DENIED', '没有权限修改目标文件或目录。', detail, '请关闭正在占用文件的程序（编辑器、终端等），并检查目录权限后重试。');
  }
  if (/no such file or directory|does not exist|cannot change to|not found/.test(lower)) {
    if (context === 'removeWorktree') {
      return new AppError('WORKTREE_MISSING', '工作区目录已经不存在，可能是被外部程序删除了。', detail, '请使用“清理失效记录”移除它的元数据。');
    }
    return new AppError('PATH_NOT_FOUND', '找不到需要的文件或目录。', detail, '请刷新列表确认路径仍然有效。');
  }
  return new AppError('GIT_FAILED', 'Git 操作没有完成。', detail, '请查看操作日志中的 Git 输出以了解详细原因。');
}

/* -------------------------------------------------------------------------- */
/* Service                                                                    */
/* -------------------------------------------------------------------------- */

interface LogMeta {
  action: LogAction;
  title: string;
  target: string;
  repoId?: string;
  cwd?: string;
  command?: string;
}

interface LoggedResult<T> {
  data: T;
  result?: GitResult;
  output?: string;
}

interface MergeBase {
  ref: string | null;
  label: string | null;
  detached: boolean;
}

export interface AppServiceOptions {
  dataDir: string;
  gitCommand?: string;
  runner?: GitRunner;
}

export class AppService {
  readonly runner: GitRunner;
  readonly store: Store;
  readonly dataDir: string;
  private readonly configuredGit?: string;
  gitEnv: GitEnvStatus | null = null;
  private initialized = false;

  private readonly refreshInFlight = new Map<
    string,
    { promise: Promise<RepositoryInfo>; controller: AbortController }
  >();
  private readonly branchQueryControllers = new Set<AbortController>();
  private readonly mutationsInFlight = new Set<string>();

  constructor(options: AppServiceOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.configuredGit = options.gitCommand;
    this.runner = options.runner ?? new GitRunner(options.gitCommand || process.env.GIT_TREE_GIT || 'git', Boolean(options.gitCommand));
    this.store = new Store(this.dataDir);
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.store.load();
    if (!this.store.readOnly && this.store.hasPendingTaskCleanup()) {
      try {
        await this.store.processTaskCleanupQueue();
      } catch {
        // Keep the persistent queue for the next repository refresh or manual retry.
      }
    }
    this.gitEnv = await this.checkEnvironment();
    this.initialized = true;
  }

  /* ------------------------------ environment ----------------------------- */

  async checkEnvironment(): Promise<GitEnvStatus> {
    const resolved = await this.runner.resolveExecutable(this.configuredGit);
    if (!resolved.available) {
      this.gitEnv = evaluateGitEnvironment({ available: false, version: null, executable: resolved.executable });
      return this.gitEnv;
    }
    const probe = await this.runner.run(['--version'], { timeoutMs: 8_000 });
    const version = parseGitVersion(probe.stdout) ?? parseGitVersion(probe.stderr);
    this.gitEnv = evaluateGitEnvironment({ available: true, version, executable: resolved.executable });
    return this.gitEnv;
  }

  private ensureGit(): void {
    if (!this.gitEnv?.available) {
      throw new AppError(
        'GIT_NOT_FOUND',
        this.gitEnv?.message || '未检测到本机 Git。',
        this.gitEnv?.executable,
        this.gitEnv?.solution || '请安装 Git 并检查 PATH 环境变量后重试。',
      );
    }
    if (!this.gitEnv.meetsMinimum) {
      throw new AppError(
        'GIT_VERSION',
        this.gitEnv.message || `Git 版本过低，GitTree 至少需要 Git ${MIN_GIT_VERSION}。`,
        this.gitEnv.version ?? undefined,
        this.gitEnv.solution || `请升级 Git 到 ${MIN_GIT_VERSION} 或更高版本后重试。`,
      );
    }
  }

  private ensureWritable(): void {
    this.store.assertWritable();
  }

  private async withRepositoryMutation<T>(repoId: string, operation: () => Promise<T>): Promise<T> {
    if (this.mutationsInFlight.has(repoId)) {
      throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。', undefined, '等待当前操作结束后再发起新操作。');
    }
    this.mutationsInFlight.add(repoId);
    try {
      return await operation();
    } finally {
      this.mutationsInFlight.delete(repoId);
    }
  }

  /* ------------------------------- bootstrap ------------------------------ */

  async bootstrap(): Promise<BootstrapData> {
    const settings = this.store.settings;
    // Keep bootstrap instant: the renderer shows the window immediately and starts scans in the
    // background (with progress and cancellation) instead of blocking the UI on repository I/O.
    const repositories = this.store.repositories.map((stored) => this.placeholderRepository(stored, false));
    return {
      repositories,
      settings,
      logs: this.store.logs,
      gitEnv: this.gitEnv ?? (await this.checkEnvironment()),
      lastRepoId: this.store.lastRepoId,
      platform: process.platform,
      dataDir: this.dataDir,
      dataWarning: this.store.loadWarning ?? undefined,
    };
  }

  private placeholderRepository(stored: StoredRepository, loaded: boolean, error?: AppError): RepositoryInfo {
    return {
      id: stored.id,
      name: stored.name,
      path: stored.path,
      addedAt: stored.addedAt,
      loaded,
      missing: false,
      error: error?.message,
      errorSolution: error?.solution,
      currentBranch: null,
      worktrees: [],
    };
  }

  private ensureStoredRepository(id: string): StoredRepository {
    const repo = this.store.getRepository(id);
    if (!repo) {
      throw new AppError('REPO_NOT_FOUND', '找不到该仓库，它可能已从列表中被移除。', undefined, '请刷新页面后重试。');
    }
    return repo;
  }

  /* ------------------------------- repositories --------------------------- */

  private async resolveRepositoryRoot(inputPath: string): Promise<string> {
    const raw = (inputPath || '').trim();
    if (!raw) throw new AppError('INVALID_PATH', '请选择一个仓库目录。');
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(raw);
    } catch {
      throw new AppError('PATH_NOT_FOUND', '所选目录不存在，或者当前账户没有访问权限。', raw, '请确认目录仍然存在，然后重新选择。');
    }
    if (!stat.isDirectory()) {
      throw new AppError('INVALID_PATH', '所选路径不是文件夹。', raw, '请选择一个包含 Git 仓库的目录。');
    }
    const resolved = canonicalPath(raw);
    const probe = await this.runner.run(['-C', resolved, 'rev-parse', '--show-toplevel'], {
      readOnly: true,
      timeoutMs: 15_000,
    });
    if (!probe.ok) throw mapFailure(probe, 'repoCheck');
    const topLevel = probe.stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (!topLevel) throw new AppError('NOT_A_REPOSITORY', '所选目录不是有效的 Git 工作仓库。', undefined, '请选择包含 .git 的仓库根目录。');
    const root = canonicalPath(topLevel);
    try {
      const rootStat = await fs.promises.stat(root);
      if (!rootStat.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new AppError('PATH_NOT_FOUND', 'Git 返回的仓库根目录不存在。', root);
    }
    return root;
  }

  async addRepository(inputPath: string): Promise<RepositoryInfo> {
    this.ensureWritable();
    const started = Date.now();
    const rawTarget = typeof inputPath === 'string' ? inputPath.trim() : '';
    const previewCommand = rawTarget ? formatCommand(['-C', rawTarget, 'rev-parse', '--show-toplevel']) : '';
    const meta: LogMeta = { action: 'repo.add', title: '添加仓库', target: rawTarget || '(未选择)', cwd: rawTarget || undefined, command: previewCommand };
    try {
      this.ensureGit();
      const root = await this.resolveRepositoryRoot(rawTarget);
      const duplicate = this.store.repositories.find((repo) => samePath(repo.path, root));
      if (duplicate) {
        throw new AppError('REPO_EXISTS', `仓库“${duplicate.name}”已经在管理列表中。`, root, '可以直接在左侧仓库列表中选择它并刷新。');
      }
      const record: StoredRepository = {
        id: randomUUID(),
        path: root,
        name: path.basename(root) || root,
        addedAt: new Date().toISOString(),
      };
      this.store.repositories.push(record);
      try {
        await this.store.persist();
      } catch (error) {
        this.store.repositories = this.store.repositories.filter((item) => item.id !== record.id);
        throw new AppError(
          'STATE_WRITE_FAILED',
          '仓库添加未能写入本地数据文件。',
          error instanceof Error ? error.message : String(error),
          '请检查 data 目录的写入权限和磁盘空间，然后重试。',
        );
      }
      const repository = await this.refreshRepository(record.id);
      meta.repoId = record.id;
      meta.target = root;
      meta.cwd = root;
      await this.recordLog(meta, started, { success: true, command: previewCommand, output: `已添加仓库 ${record.name}（${root}）` });
      return repository;
    } catch (error) {
      const appError = toAppError(error);
      await this.recordLog(meta, started, { success: false, error: this.formatError(appError) });
      throw appError;
    }
  }

  async removeRepository(id: string): Promise<boolean> {
    this.ensureWritable();
    const repo = this.ensureStoredRepository(id);
    return this.withRepositoryMutation(repo.id, async () => {
      const started = Date.now();
      const worktreeIds = await this.collectRepositoryWorktreeIds(repo);
      // The complete worktree set is confirmed before this single persisted mutation.
      await this.store.removeRepositoryAndTasks(id, worktreeIds);
      await this.recordLog(
        { action: 'repo.remove', title: '移除仓库', target: repo.path, repoId: id, cwd: repo.path, command: '从应用列表移除（不删除磁盘上的文件）' },
        started,
        { success: true, command: '从应用列表移除（不删除磁盘上的文件）', output: '仓库已从应用列表移除；磁盘上的仓库与 Worktree 文件保持不变。' },
      );
      return true;
    });
  }

  async relocateRepository(id: string, newPath: string): Promise<RepositoryInfo> {
    this.ensureWritable();
    const repo = this.ensureStoredRepository(id);
    return this.withRepositoryMutation(repo.id, async () => {
      const started = Date.now();
      const rawTarget = typeof newPath === 'string' ? newPath.trim() : '';
      const previewCommand = rawTarget ? formatCommand(['-C', rawTarget, 'rev-parse', '--show-toplevel']) : '';
      const meta: LogMeta = { action: 'repo.relocate', title: '重新定位仓库', target: rawTarget || '(未选择)', repoId: id, cwd: rawTarget || undefined, command: previewCommand };
      try {
        this.ensureGit();
        const root = await this.resolveRepositoryRoot(rawTarget);
        const duplicate = this.store.repositories.find((item) => item.id !== id && samePath(item.path, root));
        if (duplicate) {
          throw new AppError('REPO_EXISTS', `该目录已被仓库“${duplicate.name}”使用。`, root, '请选择另一个目录，或直接切换到已有仓库。');
        }
        if (this.refreshInFlight.has(id)) {
          this.refreshInFlight.get(id)?.controller.abort();
          this.refreshInFlight.delete(id);
        }
        const previousPath = repo.path;
        await this.store.relocateRepositoryAndReassignTasks(
          id,
          root,
          path.basename(root) || root,
          this.worktreeIdFor(id, previousPath),
          this.worktreeIdFor(id, root),
        );
        const repository = await this.refreshRepository(id);
        meta.target = root;
        meta.cwd = root;
        await this.recordLog(meta, started, { success: true, command: previewCommand, output: `仓库已重新定位到 ${root}` });
        return repository;
      } catch (error) {
        const appError = toAppError(error);
        await this.recordLog(meta, started, { success: false, error: this.formatError(appError) });
        throw appError;
      }
    });
  }

  async setLastRepository(id: string | null): Promise<boolean> {
    this.ensureWritable();
    if (id !== null && !this.store.getRepository(id)) return false;
    const previous = this.store.lastRepoId;
    this.store.lastRepoId = id;
    try {
      await this.store.persist();
    } catch (error) {
      this.store.lastRepoId = previous;
      throw new AppError(
        'STATE_WRITE_FAILED',
        '上次仓库状态未能写入本地数据文件。',
        error instanceof Error ? error.message : String(error),
        '请检查 data 目录的写入权限和磁盘空间，然后重试。',
      );
    }
    return true;
  }

  async refreshRepository(id: string): Promise<RepositoryInfo> {
    this.ensureGit();
    const existing = this.refreshInFlight.get(id);
    if (existing) return existing.promise;
    const stored = this.ensureStoredRepository(id);
    const controller = new AbortController();
    const promise = this.doRefresh(stored, controller.signal)
      .then(async (repository) => {
        if (!this.store.readOnly && !repository.missing && !repository.error && repository.worktrees.length > 0) {
          await this.store.reconcileRepositoryBindings(
            repository.id,
            repository.worktrees.map((worktree) => ({
              id: worktree.id,
              path: worktree.path,
              branch: worktree.branch,
              isMain: worktree.isMain,
            })),
            new Date().toISOString(),
          );
        }
        if (!this.store.readOnly && this.store.hasPendingTaskCleanup()) {
          try {
            await this.store.processTaskCleanupQueue();
          } catch {
            // The queue is persistent; the next refresh, startup or manual retry will try again.
          }
        }
        return repository;
      })
      .finally(() => {
        const current = this.refreshInFlight.get(id);
        if (current?.controller === controller) this.refreshInFlight.delete(id);
      });
    this.refreshInFlight.set(id, { promise, controller });
    return promise;
  }

  private async refreshAfterMutation(id: string): Promise<RepositoryInfo> {
    const existing = this.refreshInFlight.get(id);
    if (existing) {
      existing.controller.abort();
      try {
        await existing.promise;
      } catch {
        // The stale scan was cancelled on purpose before starting a fresh one.
      }
      if (this.refreshInFlight.get(id)?.controller === existing.controller) this.refreshInFlight.delete(id);
    }
    return this.refreshRepository(id);
  }

  async refreshAll(): Promise<RepositoryInfo[]> {
    this.ensureGit();
    const ids = this.store.repositories.map((repo) => repo.id);
    const results = await mapWithConcurrency(ids, REPOSITORY_REFRESH_CONCURRENCY, async (id) => {
      try {
        return await this.refreshRepository(id);
      } catch (error) {
        const stored = this.store.getRepository(id);
        // The repository may have been removed while this refresh was queued.
        if (!stored) return null;
        return this.placeholderRepository(stored, true, toAppError(error));
      }
    });
    return results.filter((item): item is RepositoryInfo => item !== null);
  }

  cancelQueries(): number {
    let count = 0;
    for (const [id, entry] of [...this.refreshInFlight]) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
        count += 1;
      }
      // Detach the cancelled scan so an immediate refresh starts a fresh one instead of
      // joining a promise that is already doomed to reject with CANCELLED.
      this.refreshInFlight.delete(id);
    }
    for (const controller of this.branchQueryControllers) {
      if (!controller.signal.aborted) {
        controller.abort();
        count += 1;
      }
    }
    return count;
  }

  private async doRefresh(stored: StoredRepository, signal: AbortSignal): Promise<RepositoryInfo> {
    const base: RepositoryInfo = {
      id: stored.id,
      name: stored.name,
      path: stored.path,
      addedAt: stored.addedAt,
      loaded: true,
      missing: false,
      currentBranch: null,
      worktrees: [],
      fetchedAt: new Date().toISOString(),
    };
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(stored.path);
    } catch {
      if (signal.aborted) throw cancelledError();
      return {
        ...base,
        missing: true,
        error: '仓库目录不存在，可能已被移动、重命名或删除。',
        errorSolution: '请点击“重新选择目录”，指向该仓库的新位置；或将该仓库从应用列表中移除。',
      };
    }
    if (!stat.isDirectory()) {
      if (signal.aborted) throw cancelledError();
      return {
        ...base,
        missing: true,
        error: '仓库路径不再是一个文件夹。',
        errorSolution: '请点击“重新选择目录”，指向该仓库的新位置。',
      };
    }

    const listResult = await this.runner.run(['-C', stored.path, 'worktree', 'list', '--porcelain', '-z'], {
      readOnly: true,
      timeoutMs: 20_000,
      signal,
    });
    if (isAbort(listResult, signal)) throw cancelledError();
    if (!listResult.ok) {
      const failure = mapFailure(listResult, 'generic');
      return {
        ...base,
        error: failure.message,
        errorSolution: failure.solution,
      };
    }
    const rawWorktrees = parseWorktreePorcelain(listResult.stdout);
    if (rawWorktrees.length === 0) {
      return {
        ...base,
        error: 'Git 没有返回任何工作区信息，仓库可能已损坏。',
        errorSolution: '请在终端中运行 git worktree list 检查仓库状态。',
      };
    }

    // One extra lightweight query detects worktrees whose associated local branch was removed
    // outside the application (for example with git update-ref -d).
    const localRefsResult = await this.runner.run(['-C', stored.path, 'for-each-ref', '--format=%(refname)', 'refs/heads'], {
      readOnly: true,
      timeoutMs: 10_000,
      signal,
    });
    if (isAbort(localRefsResult, signal)) throw cancelledError();
    const localRefs = localRefsResult.ok
      ? new Set(localRefsResult.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))
      : null;

    const worktrees = await mapWithConcurrency(rawWorktrees, WORKTREE_SCAN_CONCURRENCY, (raw) =>
      this.buildWorktreeInfo(raw, base, signal, localRefs),
    );
    const main = worktrees.find((item) => item.isMain);
    const currentBranch = main?.branch ?? worktrees.find((item) => item.branch)?.branch ?? null;
    return {
      ...base,
      worktrees,
      currentBranch: currentBranch ?? null,
    };
  }

  private async buildWorktreeInfo(
    raw: RawWorktree,
    repo: RepositoryInfo,
    signal: AbortSignal,
    localRefs: Set<string> | null,
  ): Promise<WorktreeInfo> {
    const normalizedPath = canonicalPath(raw.path);
    const id = this.worktreeIdFor(repo.id, normalizedPath);
    const name = path.basename(normalizedPath) || normalizedPath;
    let missing = false;
    try {
      const stat = await fs.promises.stat(normalizedPath);
      missing = !stat.isDirectory();
    } catch {
      missing = true;
    }
    const base: WorktreeInfo = {
      id,
      repositoryId: repo.id,
      name,
      path: normalizedPath,
      branch: raw.branch,
      head: raw.head,
      isMain: raw.isMain,
      isDetached: raw.detached || (!raw.branch && !raw.bare),
      isBare: raw.bare,
      locked: raw.locked,
      lockReason: raw.lockReason,
      missing,
      branchMissing: Boolean(raw.branch && localRefs && !localRefs.has(`refs/heads/${raw.branch}`)),
      prunable: raw.prunable,
      prunableReason: raw.prunableReason,
      state: 'clean',
      dirty: false,
      changes: emptyChanges(),
      ahead: 0,
      behind: 0,
      upstream: null,
      commit: null,
    };
    if (missing) {
      return { ...base, state: 'missing', error: '工作区目录已不存在，可能是被外部程序删除或移动了。' };
    }
    if (raw.bare) {
      return { ...base, state: 'error', error: '这是裸仓库条目，不能在图形界面中作为工作区管理。' };
    }

    const opts: GitRunOptions = { readOnly: true, timeoutMs: 20_000, signal };
    const [statusResult, logResult] = await Promise.all([
      this.runner.run(['-C', normalizedPath, 'status', '--porcelain=v2', '--branch', '-z'], opts),
      this.runner.run(['-C', normalizedPath, 'log', '-1', '--format=%H%x1f%h%x1f%cI%x1f%an%x1f%s'], opts),
    ]);
    if (isAbort(statusResult, signal) || isAbort(logResult, signal)) throw cancelledError();

    const commit = logResult.ok ? parseCommitLine(logResult.stdout) : null;
    if (!statusResult.ok) {
      const failure = mapFailure(statusResult, 'generic');
      const state: WorktreeState = raw.locked ? 'locked' : 'error';
      return { ...base, commit, state, error: `${failure.message}${failure.detail ? `（${firstLine(failure.detail)}）` : ''}` };
    }

    const parsed = parseStatusPorcelainV2(statusResult.stdout);
    const statusError = parsed.changes.conflicted > 0 ? '工作区存在未解决的合并冲突。' : undefined;
    const dirty = parsed.changes.total > 0;
    const state: WorktreeState = raw.locked ? 'locked' : dirty ? 'dirty' : 'clean';
    const branch = raw.branch ?? parsed.head;
    return {
      ...base,
      branch,
      head: parsed.oid ?? raw.head,
      isDetached: raw.detached || !branch,
      state,
      dirty,
      changes: parsed.changes,
      ahead: parsed.ahead,
      behind: parsed.behind,
      upstream: parsed.upstream,
      commit,
      error: statusError,
    };
  }

  /* --------------------------- worktree preview --------------------------- */

  private async refExists(repoPath: string, fullRef: string, signal?: AbortSignal): Promise<boolean> {
    const result = await this.runner.run(['-C', repoPath, 'show-ref', '--verify', '--quiet', fullRef], {
      readOnly: true,
      timeoutMs: 10_000,
      signal,
    });
    if (result.aborted) throw cancelledError();
    return result.ok;
  }

  private async getRawWorktrees(repoPath: string, context: FailureContext = 'generic', signal?: AbortSignal): Promise<RawWorktree[]> {
    const result = await this.runner.run(['-C', repoPath, 'worktree', 'list', '--porcelain', '-z'], {
      readOnly: true,
      timeoutMs: 20_000,
      signal,
    });
    if (isAbort(result, signal)) throw cancelledError();
    if (!result.ok) throw mapFailure(result, context);
    return parseWorktreePorcelain(result.stdout);
  }

  private async validateBranchName(repoPath: string, name: string): Promise<void> {
    const syntax = branchSyntaxProblem(name);
    if (syntax) throw new AppError('INVALID_BRANCH', syntax);
    const result = await this.runner.run(['-C', repoPath, 'check-ref-format', '--branch', name], {
      readOnly: true,
      timeoutMs: 10_000,
    });
    if (!result.ok) {
      throw new AppError('INVALID_BRANCH', `分支名称“${name}”不符合 Git 命名规则。`, firstLine(result.stderr), '请更换为合法名称，例如 feature/login-page。');
    }
  }

  private async previewSolution(issue: PreviewIssue): Promise<string | undefined> {
    switch (issue.code) {
      case 'TARGET_EXISTS':
        return '请更换工作区目录名，或选择其他存放位置。';
      case 'INVALID_FOLDER':
        return '目录名只能是一级文件夹名称，不能包含 < > : " | ? * 等字符。';
      case 'BRANCH_IN_USE':
        return '请选择其他分支，或先在该工作区切换到别的分支。';
      case 'BRANCH_EXISTS':
        return '请更换分支名称，或直接使用已有的本地分支创建 Worktree。';
      case 'INVALID_BRANCH':
        return '分支名称不能包含空格、~、^、:、?、*、[、\\，也不能以“-”或“/”开头。';
      case 'BRANCH_NOT_FOUND':
        return '请刷新分支列表，确认该分支仍然存在。';
      case 'REMOTE_NOT_FOUND':
        return '请先在终端执行 git fetch 更新远程分支列表，或选择其他远程分支。';
      case 'INVALID_BASE':
        return '请选择仍然存在的本地分支、远程分支或 HEAD 作为起点。';
      default:
        return undefined;
    }
  }

  private async buildWorktreePreview(repo: StoredRepository, input: CreateWorktreeInput, signal?: AbortSignal): Promise<WorktreePreview> {
    const issues: PreviewIssue[] = [];
    const rawParent = typeof input.parentDir === 'string' ? input.parentDir.trim() : '';
    let folderName = typeof input.folderName === 'string' ? input.folderName.trim() : '';
    let parentDir = '';
    let targetPath = '';
    let localBranch: string | null = null;

    if (!rawParent) {
      issues.push({ field: 'parentDir', code: 'INVALID_PARENT', message: '请选择工作区的存放目录。' });
    } else {
      parentDir = path.resolve(rawParent);
      try {
        const parentStat = await fs.promises.stat(parentDir);
        if (!parentStat.isDirectory()) {
          issues.push({ field: 'parentDir', code: 'PARENT_NOT_DIR', message: '存放位置不是文件夹，请重新选择。' });
        }
      } catch {
        // A missing parent is allowed and will be created when the worktree is created.
      }
    }

    const nameProblem = folderNameProblem(folderName, process.platform);
    if (nameProblem) {
      issues.push({ field: 'folderName', code: 'INVALID_FOLDER', message: nameProblem });
    }
    if (!folderName) folderName = '';

    if (parentDir && folderName && !nameProblem) {
      targetPath = path.resolve(parentDir, folderName);
      const parentKey = pathKey(parentDir);
      const targetParentKey = pathKey(path.dirname(targetPath));
      if (parentKey !== targetParentKey) {
        issues.push({ field: 'folderName', code: 'INVALID_FOLDER', message: '目录名只能是一级文件夹名称，不能包含路径分隔符。' });
      } else {
        try {
          await fs.promises.access(targetPath);
          issues.push({ field: 'target', code: 'TARGET_EXISTS', message: `目标目录已经存在：${targetPath}` });
        } catch {
          // Path does not exist yet - good.
        }
      }
    }

    const rawWorktrees = await this.getRawWorktrees(repo.path, 'generic', signal);
    const usage = new Map<string, RawWorktree>();
    for (const item of rawWorktrees) {
      if (item.branch) usage.set(item.branch, item);
    }
    const checkBranch = async (branchName: string, mode: 'existing' | 'newLocal' | 'remoteLocal'): Promise<void> => {
      const syntax = branchSyntaxProblem(branchName);
      if (syntax) {
        issues.push({ field: 'branch', code: 'INVALID_BRANCH', message: syntax });
        return;
      }
      const validResult = await this.runner.run(['-C', repo.path, 'check-ref-format', '--branch', branchName], { readOnly: true, timeoutMs: 10_000, signal });
      if (isAbort(validResult, signal)) throw cancelledError();
      if (!validResult.ok) {
        issues.push({ field: 'branch', code: 'INVALID_BRANCH', message: `分支名称“${branchName}”不符合 Git 命名规则。` });
        return;
      }
      const occupied = usage.get(branchName);
      if (occupied) {
        issues.push({
          field: 'branch',
          code: 'BRANCH_IN_USE',
          message: `分支“${branchName}”已被工作区“${path.basename(occupied.path) || occupied.path}”使用。`,
        });
        return;
      }
      const exists = await this.refExists(repo.path, `refs/heads/${branchName}`, signal);
      if (mode === 'existing' && !exists) {
        issues.push({ field: 'branch', code: 'BRANCH_NOT_FOUND', message: `本地分支“${branchName}”不存在，可能已被删除。` });
      } else if (mode !== 'existing' && exists) {
        issues.push({ field: 'branch', code: 'BRANCH_EXISTS', message: `本地分支“${branchName}”已经存在，请更换名称。` });
      }
    };

    if (input.mode === 'existing') {
      const branch = typeof input.branch === 'string' ? input.branch.trim() : '';
      localBranch = branch || null;
      if (!branch) issues.push({ field: 'branch', code: 'INVALID_BRANCH', message: '请选择要检出的本地分支。' });
      else await checkBranch(branch, 'existing');
    } else if (input.mode === 'remote') {
      let remoteBranch = typeof input.remoteBranch === 'string' ? input.remoteBranch.trim() : '';
      remoteBranch = remoteBranch.replace(/^refs\/remotes\//, '');
      const localName = typeof input.localBranch === 'string' && input.localBranch.trim()
        ? input.localBranch.trim()
        : remoteBranch.split('/').slice(1).join('/');
      localBranch = localName || null;
      if (!remoteBranch) {
        issues.push({ field: 'branch', code: 'REMOTE_NOT_FOUND', message: '请选择要检出的远程分支。' });
      } else if (remoteBranch.startsWith('-') || !(await this.refExists(repo.path, `refs/remotes/${remoteBranch}`, signal))) {
        issues.push({ field: 'branch', code: 'REMOTE_NOT_FOUND', message: `远程分支“${remoteBranch}”不存在，可能尚未拉取。` });
      }
      if (!localName) issues.push({ field: 'branch', code: 'INVALID_BRANCH', message: '请输入要创建的本地分支名称。' });
      else await checkBranch(localName, 'remoteLocal');
    } else if (input.mode === 'new') {
      const newName = typeof input.newBranch === 'string' ? input.newBranch.trim() : '';
      localBranch = newName || null;
      if (!newName) issues.push({ field: 'branch', code: 'INVALID_BRANCH', message: '请输入新分支名称。' });
      else await checkBranch(newName, 'newLocal');
      const baseRef = typeof input.baseRef === 'string' && input.baseRef.trim() ? input.baseRef.trim() : 'HEAD';
      if (baseRef.startsWith('-')) {
        issues.push({ field: 'branch', code: 'INVALID_BASE', message: '新分支的起点无效。' });
      } else {
        const baseProbe = await this.runner.run(['-C', repo.path, 'rev-parse', '--verify', `${baseRef}^{commit}`], {
          readOnly: true,
          timeoutMs: 10_000,
          signal,
        });
        if (isAbort(baseProbe, signal)) throw cancelledError();
        if (!baseProbe.ok) {
          issues.push({ field: 'branch', code: 'INVALID_BASE', message: `找不到起点“${baseRef}”。仓库可能还没有任何提交，或该分支已被删除。` });
        }
      }
    } else {
      issues.push({ field: 'general', code: 'INVALID_MODE', message: '创建方式无效，请重新选择。' });
    }

    return { targetPath, folderName, localBranch, issues };
  }

  async previewWorktree(input: CreateWorktreeInput): Promise<WorktreePreview> {
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    return this.buildWorktreePreview(repo, input);
  }

  /* ----------------------------- worktree create -------------------------- */

  async createWorktree(input: CreateWorktreeInput): Promise<RepositoryInfo> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const started = Date.now();
    const preview = await this.buildWorktreePreview(repo, input);
    const targetPath = preview.targetPath;
    const remoteRef = typeof input.remoteBranch === 'string' ? input.remoteBranch.trim().replace(/^refs\/remotes\//, '') : '';
    const localBranch = preview.localBranch ?? '';
    const baseRef = typeof input.baseRef === 'string' && input.baseRef.trim() ? input.baseRef.trim() : 'HEAD';
    const args = ['-C', repo.path, 'worktree', 'add'];
    if (input.mode === 'new') {
      args.push('-b', localBranch, targetPath || '.', baseRef);
    } else if (input.mode === 'remote') {
      args.push('--track', '-b', localBranch, targetPath || '.', remoteRef);
    } else {
      args.push(targetPath || '.', localBranch);
    }
    const previewCommand = formatCommand(args);
    const titles: Record<string, string> = {
      existing: '基于已有分支创建工作区',
      remote: '基于远程分支创建工作区',
      new: '创建新分支并建立工作区',
    };
    const meta: LogMeta = {
      action: 'worktree.create',
      title: titles[input.mode] ?? '创建工作区',
      target: targetPath || localBranch || '(未知)',
      repoId: repo.id,
      cwd: repo.path,
      command: previewCommand,
    };
    if (this.mutationsInFlight.has(repo.id)) {
      throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。', undefined, '等待当前操作结束后再发起新操作。');
    }
    this.mutationsInFlight.add(repo.id);
    try {
      if (preview.issues.length > 0) {
        const issue = preview.issues[0];
        throw new AppError(issue.code, issue.message, undefined, await this.previewSolution(issue));
      }
      await this.logged(meta, started, async () => {
        try {
          await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
        } catch (error) {
          throw new AppError('WRITE_FAILED', '无法创建存放目录。', error instanceof Error ? error.message : String(error), '请检查路径是否正确以及当前账户是否有写入权限。');
        }
        const result = await this.runner.run(args, { timeoutMs: 120_000 });
        if (!result.ok) throw mapFailure(result, 'addWorktree', { branch: localBranch || undefined, target: targetPath });
        return { data: undefined, result };
      });
      return await this.refreshAfterMutation(repo.id);
    } catch (error) {
      const appError = toAppError(error);
      if (preview.issues.length > 0) {
        // The validation failure happens before logged() so it still needs an operation record.
        await this.recordLog(meta, started, { success: false, command: previewCommand, error: this.formatError(appError) });
      }
      throw appError;
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  /* ----------------------------- worktree remove -------------------------- */

  async removeWorktree(input: DeleteWorktreeInput): Promise<RepositoryInfo> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const requestedPath = requireString(input?.path, 'path');
    const started = Date.now();
    const meta: LogMeta = {
      action: 'worktree.remove',
      title: input.force ? '强制删除工作区' : '删除工作区',
      target: requestedPath,
      repoId: repo.id,
      cwd: repo.path,
      command: formatCommand(['-C', repo.path, 'worktree', 'remove', ...(input.force ? ['--force', '--force'] : []), requestedPath]),
    };
    if (this.mutationsInFlight.has(repo.id)) {
      throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。', undefined, '等待当前操作结束后再发起新操作。');
    }
    this.mutationsInFlight.add(repo.id);
    let loggedAlready = false;
    try {
      const rawList = await this.getRawWorktrees(repo.path, 'removeWorktree');
      const raw = rawList.find((item) => samePath(item.path, requestedPath));
      if (!raw) {
        throw new AppError('WORKTREE_NOT_FOUND', '没有找到要删除的工作区，列表可能已经变化。', requestedPath, '请刷新工作区列表后重试。');
      }
      meta.target = raw.path;
      const args = ['-C', repo.path, 'worktree', 'remove'];
      if (input.force) args.push('--force', '--force');
      args.push(raw.path);
      meta.command = formatCommand(args);
      const removedWorktreeId = this.worktreeIdFor(repo.id, raw.path);
      await this.logged(meta, started, async () => {
        loggedAlready = true;
        if (raw.isMain || raw.bare) {
          throw new AppError('MAIN_WORKTREE', '主工作区对应仓库本身，不能作为 Worktree 删除。', undefined, '如不再管理该仓库，请使用“移除仓库”；磁盘文件不会被删除。');
        }
        try {
          const stat = await fs.promises.stat(raw.path);
          if (!stat.isDirectory()) throw new Error('not a directory');
        } catch {
          throw new AppError('WORKTREE_MISSING', '工作区目录已经不存在，可能是被外部程序删除了。', undefined, '请使用“清理失效记录”移除它的元数据。');
        }

        const statusResult = await this.runner.run(['-C', raw.path, 'status', '--porcelain=v2', '--branch', '-z'], {
          readOnly: true,
          timeoutMs: 20_000,
        });
        if (!statusResult.ok) {
          if (!input.force) {
            throw new AppError(
              'STATUS_UNAVAILABLE',
              '无法读取工作区的修改状态，为避免丢失数据已停止删除。',
              combineOutput(statusResult),
              '请先刷新重试；如确认目录可以安全删除，可在高级选项中使用强制删除，或在终端中手动检查。',
            );
          }
        } else {
          const parsed = parseStatusPorcelainV2(statusResult.stdout);
          if (parsed.changes.total > 0 && !input.force) {
            throw new AppError(
              'DIRTY_WORKTREE',
              `工作区里还有 ${parsed.changes.total} 个未提交的修改，不能直接删除。`,
              `已修改 ${parsed.changes.modified}，新增 ${parsed.changes.added}，删除 ${parsed.changes.deleted}，已暂存 ${parsed.changes.staged}，未暂存 ${parsed.changes.unstaged}。`,
              '请先在工作区中提交、暂存或清理这些修改；如确认不再需要，可使用高级强制删除。',
            );
          }
        }
        if (raw.locked && !input.force) {
          throw new AppError(
            'WORKTREE_LOCKED',
            `工作区已锁定${raw.lockReason ? `（${raw.lockReason}）` : ''}，不能直接删除。`,
            undefined,
            '请先确认锁定原因；如确需删除，可使用高级强制删除。',
          );
        }
        const result = await this.runner.run(args, { timeoutMs: 120_000 });
        if (!result.ok) throw mapFailure(result, 'removeWorktree', { target: raw.path });
        return { data: undefined, result };
      });
      // Git deletion has succeeded: only now remove the tasks that belong to this worktree.
      const taskWarnings = await this.cleanupTasksAfterGitSuccess(repo.id, [removedWorktreeId]);
      const repository = await this.refreshAfterMutation(repo.id);
      return taskWarnings.length > 0 ? { ...repository, taskWarnings } : repository;
    } catch (error) {
      const appError = toAppError(error);
      if (!loggedAlready) {
        await this.recordLog(meta, started, { success: false, command: meta.command, error: this.formatError(appError) });
      }
      throw appError;
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  async pruneWorktrees(repoId: string): Promise<PruneResult> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(repoId, 'repoId'));
    const started = Date.now();
    const args = ['-C', repo.path, 'worktree', 'prune', '--expire', 'now', '-v'];
    const meta: LogMeta = {
      action: 'worktree.prune',
      title: '清理失效工作区记录',
      target: repo.path,
      repoId: repo.id,
      cwd: repo.path,
      command: formatCommand(args),
    };
    if (this.mutationsInFlight.has(repo.id)) {
      throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。');
    }
    this.mutationsInFlight.add(repo.id);
    try {
      const rawList = await this.getRawWorktrees(repo.path, 'prune');
      const output = await this.logged(meta, started, async () => {
        const result = await this.runner.run(args, { timeoutMs: 30_000 });
        if (!result.ok) throw mapFailure(result, 'prune');
        return { data: combineOutput(result), result };
      });
      // Git prune succeeded. The exact removals are the difference between the two worktree
      // lists, which also covers records pruned without a missing directory (for example a
      // broken .git pointer). If the post-prune scan fails, skip cleanup entirely.
      let afterPrune: RawWorktree[] | null = null;
      let taskWarnings: string[] = [];
      try {
        afterPrune = await this.getRawWorktrees(repo.path, 'prune');
      } catch {
        afterPrune = null;
      }
      let removedCount = 0;
      if (afterPrune) {
        const removed = rawList.filter((before) => !afterPrune.some((after) => samePath(after.path, before.path)));
        removedCount = removed.length;
        const removedIds = removed.map((item) => this.worktreeIdFor(repo.id, item.path));
        taskWarnings = await this.cleanupTasksAfterGitSuccess(repo.id, removedIds);
      }
      const repository = await this.refreshAfterMutation(repo.id);
      return {
        removed: removedCount,
        output: output || '没有需要清理的失效记录。',
        repository,
        ...(taskWarnings.length > 0 ? { taskWarnings } : {}),
      };
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  /* -------------------------------- branches ------------------------------ */

  private async resolveMergeBase(
    repo: StoredRepository,
    rawWorktrees: RawWorktree[],
    signal?: AbortSignal,
  ): Promise<MergeBase> {
    const main = rawWorktrees.find((item) => item.isMain);
    if (main?.branch) {
      const exists = await this.refExists(repo.path, `refs/heads/${main.branch}`, signal);
      if (exists) return { ref: `refs/heads/${main.branch}`, label: main.branch, detached: false };
    }
    const probe = await this.runner.run(['-C', repo.path, 'rev-parse', '--verify', 'HEAD^{commit}'], {
      readOnly: true,
      timeoutMs: 10_000,
      signal,
    });
    if (probe.aborted || signal?.aborted) throw cancelledError();
    if (probe.ok) return { ref: 'HEAD', label: 'HEAD', detached: true };
    return { ref: null, label: null, detached: false };
  }

  /** Cancellable branch list used by the branch management page. */
  async listBranches(repoId: string): Promise<BranchList> {
    const controller = new AbortController();
    this.branchQueryControllers.add(controller);
    try {
      return await this.buildBranchList(repoId, controller.signal);
    } finally {
      this.branchQueryControllers.delete(controller);
    }
  }

  /** Internal variant without a cancellation token so mutations never get interrupted mid-commit. */
  private async buildBranchList(repoId: string, signal?: AbortSignal): Promise<BranchList> {
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(repoId, 'repoId'));
    const rawWorktrees = await this.getRawWorktrees(repo.path, 'generic', signal);
    const format = '%(refname)%00%(objectname)%00%(objectname:short)%00%(committerdate:iso-strict)%00%(authorname)%00%(subject)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(HEAD)%00%(symref)';
    const refsResult = await this.runner.run(['-C', repo.path, 'for-each-ref', `--format=${format}`, 'refs/heads', 'refs/remotes'], {
      readOnly: true,
      timeoutMs: 20_000,
      signal,
    });
    if (isAbort(refsResult, signal)) throw cancelledError();
    if (!refsResult.ok) throw mapFailure(refsResult, 'generic');

    const usage = new Map<string, RawWorktree>();
    for (const item of rawWorktrees) {
      if (item.branch) usage.set(item.branch, item);
    }
    const base = await this.resolveMergeBase(repo, rawWorktrees, signal);
    let mergedSet = new Set<string>();
    let mergedKnown = false;
    if (base.ref) {
      const mergedResult = await this.runner.run(
        ['-C', repo.path, 'for-each-ref', `--merged=${base.ref}`, '--format=%(refname)', 'refs/heads'],
        { readOnly: true, timeoutMs: 20_000, signal },
      );
      if (isAbort(mergedResult, signal)) throw cancelledError();
      if (mergedResult.ok) {
        mergedKnown = true;
        mergedSet = new Set(mergedResult.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
      }
    }

    const { local, remote } = parseBranchRefs(refsResult.stdout, {
      repoId: repo.id,
      usage,
      mergedKnown,
      mergedSet,
    });
    return {
      local,
      remote,
      mergedBase: base.label,
      mergedBaseDetached: base.detached,
    };
  }

  private async localBranchExists(repoPath: string, name: string): Promise<boolean> {
    return this.refExists(repoPath, `refs/heads/${name}`);
  }

  async createBranch(input: CreateBranchInput): Promise<BranchList> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const name = requireString(input?.name, 'name');
    const startRef = typeof input.startRef === 'string' && input.startRef.trim() ? input.startRef.trim() : undefined;
    const started = Date.now();
    const meta: LogMeta = {
      action: 'branch.create',
      title: '创建本地分支',
      target: name,
      repoId: repo.id,
      cwd: repo.path,
      command: formatCommand(['-C', repo.path, 'branch', name, ...(startRef ? [startRef] : [])]),
    };
    if (this.mutationsInFlight.has(repo.id)) throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。');
    this.mutationsInFlight.add(repo.id);
    let entered = false;
    try {
      await this.logged(meta, started, async () => {
        entered = true;
        await this.validateBranchName(repo.path, name);
        if (await this.localBranchExists(repo.path, name)) {
          throw new AppError('BRANCH_EXISTS', `本地分支“${name}”已经存在。`, undefined, '请更换分支名称。');
        }
        if (startRef) {
          if (startRef.startsWith('-')) throw new AppError('INVALID_REF', '起点分支或提交无效。');
          const probe = await this.runner.run(['-C', repo.path, 'rev-parse', '--verify', `${startRef}^{commit}`], { readOnly: true, timeoutMs: 10_000 });
          if (!probe.ok) {
            throw new AppError('INVALID_REF', `找不到起点“${startRef}”。`, firstLine(probe.stderr), '请选择一个仍然存在的分支作为起点；如果仓库还没有提交，请先创建首次提交。');
          }
        }
        const args = ['-C', repo.path, 'branch', name, ...(startRef ? [startRef] : [])];
        const result = await this.runner.run(args, { timeoutMs: 30_000 });
        if (!result.ok) throw mapFailure(result, 'createBranch', { branch: name });
        return { data: undefined, result };
      });
      return await this.buildBranchList(repo.id);
    } catch (error) {
      if (!entered) {
        await this.recordLog(meta, started, { success: false, error: this.formatError(toAppError(error)) });
      }
      throw error;
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  private async isAncestor(repoPath: string, ancestorRef: string, descendantRef: string): Promise<boolean | null> {
    const result = await this.runner.run(['-C', repoPath, 'merge-base', '--is-ancestor', ancestorRef, descendantRef], {
      readOnly: true,
      timeoutMs: 15_000,
    });
    if (result.ok) return true;
    if (result.code === 1) return false;
    return null;
  }

  async deleteBranch(input: DeleteBranchInput): Promise<BranchList> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const name = requireString(input?.name, 'name');
    const force = Boolean(input.force);
    const started = Date.now();
    const meta: LogMeta = {
      action: 'branch.delete',
      title: force ? '强制删除本地分支' : '删除本地分支',
      target: name,
      repoId: repo.id,
      cwd: repo.path,
      command: formatCommand(['-C', repo.path, 'branch', force ? '-D' : '-d', name]),
    };
    if (this.mutationsInFlight.has(repo.id)) throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。');
    this.mutationsInFlight.add(repo.id);
    try {
      await this.logged(meta, started, async () => {
        await this.validateBranchName(repo.path, name);
        const rawWorktrees = await this.getRawWorktrees(repo.path, 'deleteBranch');
        const occupied = rawWorktrees.find((item) => item.branch === name);
        if (occupied) {
          throw new AppError(
            'BRANCH_IN_USE',
            `分支“${name}”正被工作区“${path.basename(occupied.path) || occupied.path}”使用，不能删除。`,
            occupied.path,
            '请先在该工作区切换到其他分支，或删除对应 Worktree 后再删除分支。',
          );
        }
        if (!(await this.localBranchExists(repo.path, name))) {
          throw new AppError('BRANCH_NOT_FOUND', `本地分支“${name}”不存在，可能已被删除。`, undefined, '请刷新分支列表后重试。');
        }
        const base = await this.resolveMergeBase(repo, rawWorktrees);
        if (!force && base.ref) {
          const merged = await this.isAncestor(repo.path, `refs/heads/${name}`, base.ref);
          if (merged === false) {
            throw new AppError(
              'BRANCH_UNMERGED',
              `分支“${name}”还有尚未合并到 ${base.label ?? '主分支'} 的提交。`,
              undefined,
              '请先合并该分支；如确认不再需要这些提交，可使用高级选项强制删除。',
            );
          }
        }
        const args = ['-C', repo.path, 'branch', force ? '-D' : '-d', name];
        const result = await this.runner.run(args, { timeoutMs: 30_000 });
        if (!result.ok) throw mapFailure(result, 'deleteBranch', { branch: name });
        return { data: undefined, result };
      });
      return await this.buildBranchList(repo.id);
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  async renameBranch(input: RenameBranchInput): Promise<BranchList> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const oldName = requireString(input?.oldName, 'oldName');
    const newName = requireString(input?.newName, 'newName');
    const started = Date.now();
    const meta: LogMeta = {
      action: 'branch.rename',
      title: '重命名本地分支',
      target: `${oldName} → ${newName}`,
      repoId: repo.id,
      cwd: repo.path,
      command: formatCommand(['-C', repo.path, 'branch', '-m', oldName, newName]),
    };
    if (this.mutationsInFlight.has(repo.id)) throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。');
    this.mutationsInFlight.add(repo.id);
    try {
      await this.logged(meta, started, async () => {
        await this.validateBranchName(repo.path, oldName);
        await this.validateBranchName(repo.path, newName);
        if (oldName === newName) throw new AppError('SAME_BRANCH_NAME', '新分支名称与原名称相同。', undefined, '请输入一个不同的名称。');
        if (!(await this.localBranchExists(repo.path, oldName))) {
          throw new AppError('BRANCH_NOT_FOUND', `本地分支“${oldName}”不存在，可能已被删除。`, undefined, '请刷新分支列表后重试。');
        }
        if (await this.localBranchExists(repo.path, newName)) {
          throw new AppError('BRANCH_EXISTS', `本地分支“${newName}”已经存在。`, undefined, '请更换新的名称。');
        }
        const args = ['-C', repo.path, 'branch', '-m', oldName, newName];
        const result = await this.runner.run(args, { timeoutMs: 30_000 });
        if (!result.ok) {
          const failure = mapFailure(result, 'renameBranch', { branch: oldName });
          if (/cannot rename branch|checked out at/.test(combineOutput(result).toLowerCase())) {
            throw new AppError('BRANCH_RENAME_FAILED', `无法重命名分支“${oldName}”，它可能正被某个 Worktree 占用。`, combineOutput(result), '请先切换到其他分支后再重命名。');
          }
          throw failure;
        }
        return { data: undefined, result };
      });
      return await this.buildBranchList(repo.id);
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  async trackBranch(input: TrackBranchInput): Promise<BranchList> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const remoteRef = requireString(input?.remoteRef, 'remoteRef').replace(/^refs\/remotes\//, '');
    const localName = requireString(input?.localName, 'localName');
    const started = Date.now();
    const meta: LogMeta = {
      action: 'branch.track',
      title: '创建本地跟踪分支',
      target: `${localName} → ${remoteRef}`,
      repoId: repo.id,
      cwd: repo.path,
      command: formatCommand(['-C', repo.path, 'branch', '--track', localName, remoteRef]),
    };
    if (this.mutationsInFlight.has(repo.id)) throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。');
    this.mutationsInFlight.add(repo.id);
    try {
      await this.logged(meta, started, async () => {
        await this.validateBranchName(repo.path, localName);
        if (remoteRef.startsWith('-') || !(await this.refExists(repo.path, `refs/remotes/${remoteRef}`))) {
          throw new AppError('REMOTE_NOT_FOUND', `远程分支“${remoteRef}”不存在，可能尚未拉取。`, undefined, '请先在终端执行 git fetch 更新远程分支。');
        }
        if (await this.localBranchExists(repo.path, localName)) {
          throw new AppError('BRANCH_EXISTS', `本地分支“${localName}”已经存在。`, undefined, '请更换本地分支名称，或直接使用已有分支。');
        }
        const args = ['-C', repo.path, 'branch', '--track', localName, remoteRef];
        const result = await this.runner.run(args, { timeoutMs: 30_000 });
        if (!result.ok) throw mapFailure(result, 'trackBranch', { branch: localName });
        return { data: undefined, result };
      });
      return await this.buildBranchList(repo.id);
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  async switchWorktreeBranch(input: SwitchBranchInput): Promise<RepositoryInfo> {
    this.ensureWritable();
    this.ensureGit();
    const repo = this.ensureStoredRepository(requireString(input?.repoId, 'repoId'));
    const worktreePath = requireString(input?.worktreePath, 'worktreePath');
    const branch = requireString(input?.branch, 'branch');
    const started = Date.now();
    const meta: LogMeta = {
      action: 'worktree.switch',
      title: '切换工作区分支',
      target: worktreePath,
      repoId: repo.id,
      cwd: worktreePath,
      command: formatCommand(['-C', worktreePath, 'switch', branch]),
    };
    if (this.mutationsInFlight.has(repo.id)) throw new AppError('OPERATION_RUNNING', '该仓库正在执行另一个写操作，请稍候再试。');
    this.mutationsInFlight.add(repo.id);
    try {
      await this.logged(meta, started, async () => {
        await this.validateBranchName(repo.path, branch);
        const rawWorktrees = await this.getRawWorktrees(repo.path, 'switchBranch');
        const target = rawWorktrees.find((item) => samePath(item.path, worktreePath));
        if (!target) {
          throw new AppError('WORKTREE_NOT_FOUND', '找不到要切换分支的工作区。', worktreePath, '请刷新工作区列表后重试。');
        }
        meta.target = target.path;
        if (target.branch === branch) {
          throw new AppError('SAME_BRANCH', `工作区已经位于分支“${branch}”上。`, undefined, '请选择另一个分支。');
        }
        const occupied = rawWorktrees.find((item) => item.branch === branch && !samePath(item.path, target.path));
        if (occupied) {
          throw new AppError(
            'BRANCH_IN_USE',
            `分支“${branch}”已被工作区“${path.basename(occupied.path) || occupied.path}”使用。`,
            occupied.path,
            '同一个本地分支同一时间只能在一个 Worktree 中检出，请选择其他分支。',
          );
        }
        if (!(await this.localBranchExists(repo.path, branch))) {
          throw new AppError('BRANCH_NOT_FOUND', `本地分支“${branch}”不存在，可能已被删除。`, undefined, '请刷新分支列表后重试。');
        }
        try {
          const stat = await fs.promises.stat(target.path);
          if (!stat.isDirectory()) throw new Error('not a directory');
        } catch {
          throw new AppError('WORKTREE_MISSING', '工作区目录已经不存在，无法切换分支。', undefined, '请使用“清理失效记录”移除失效元数据。');
        }
        const statusResult = await this.runner.run(['-C', target.path, 'status', '--porcelain=v2', '--branch', '-z'], {
          readOnly: true,
          timeoutMs: 20_000,
        });
        if (!statusResult.ok) {
          throw new AppError('STATUS_UNAVAILABLE', '无法读取工作区状态，已停止切换分支。', combineOutput(statusResult), '请先刷新重试。');
        }
        const parsed = parseStatusPorcelainV2(statusResult.stdout);
        if (parsed.changes.total > 0) {
          throw new AppError(
            'WORKTREE_DIRTY',
            `工作区里还有 ${parsed.changes.total} 个未提交的修改，切换分支可能导致冲突。`,
            `已暂存 ${parsed.changes.staged}，未暂存 ${parsed.changes.unstaged}，未跟踪 ${parsed.changes.untracked}。`,
            '请先提交、暂存（git stash）或撤销这些修改后再切换分支。',
          );
        }
        const args = ['-C', target.path, 'switch', branch];
        const result = await this.runner.run(args, { timeoutMs: 60_000 });
        if (!result.ok) throw mapFailure(result, 'switchBranch', { branch });
        return { data: undefined, result };
      });
      return await this.refreshAfterMutation(repo.id);
    } finally {
      this.mutationsInFlight.delete(repo.id);
    }
  }

  /* -------------------------------- tasks --------------------------------- */

  async listTasks(worktreeId: string): Promise<WorktreeTask[]> {
    const id = requireString(worktreeId, 'worktreeId');
    return this.store.getTasksByWorktree(id);
  }

  async createTask(input: CreateWorktreeTaskInput): Promise<WorktreeTask> {
    this.ensureWritable();
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new AppError('INVALID_TASK_INPUT', '创建任务时缺少有效的参数。');
    }
    const repoId = requireString(input.repoId, 'repoId');
    const worktreeId = requireString(input.worktreeId, 'worktreeId');
    const title = requireTaskTitle(input.title);
    const description = input.description === undefined ? '' : requireTaskDescription(input.description);
    const status = input.status === undefined ? 'todo' : requireTaskStatus(input.status);

    // A task may only be attached to a worktree that Git still reports for the repository.
    // Only one `git worktree list` query is needed here; a full repository refresh would run
    // status/log for every worktree just to validate a single ID.
    const storedRepo = this.ensureStoredRepository(repoId);
    return this.withRepositoryMutation(storedRepo.id, async () => {
      this.ensureGit();
      let repoStat: fs.Stats;
      try {
        repoStat = await fs.promises.stat(storedRepo.path);
      } catch {
        throw new AppError('REPOSITORY_UNAVAILABLE', '仓库目录不存在，无法验证 Worktree 是否存在，任务未创建。', storedRepo.path, '请刷新仓库或重新选择目录后再试。');
      }
      if (!repoStat.isDirectory()) {
        throw new AppError('REPOSITORY_UNAVAILABLE', '仓库路径不再是一个文件夹，无法验证 Worktree 是否存在，任务未创建。', storedRepo.path, '请刷新仓库或重新选择目录后再试。');
      }
      let rawWorktrees: RawWorktree[];
      try {
        rawWorktrees = await this.getRawWorktrees(storedRepo.path, 'generic');
      } catch (error) {
        const appError = toAppError(error);
        throw new AppError(
          'REPOSITORY_UNAVAILABLE',
          '仓库当前不可访问，无法验证 Worktree 是否存在，任务未创建。',
          [appError.message, appError.detail].filter(Boolean).join('\n'),
          appError.solution ?? '请刷新仓库或重新选择目录后再试。',
        );
      }
      if (rawWorktrees.length === 0) {
        throw new AppError('REPOSITORY_UNAVAILABLE', 'Git 没有返回任何工作区信息，仓库可能已损坏。', storedRepo.path, '请在终端中运行 git worktree list 检查仓库状态。');
      }
      const matchingWorktree = rawWorktrees
        .map((raw) => {
          const normalizedPath = canonicalPath(raw.path);
          return { path: normalizedPath, id: this.worktreeIdFor(storedRepo.id, normalizedPath) };
        })
        .find((item) => item.id === worktreeId);
      if (!matchingWorktree) {
        throw new AppError('WORKTREE_NOT_FOUND', '找不到指定的 Worktree，无法创建任务。', worktreeId, '请刷新工作区列表后重试。');
      }
      let worktreeIsDirectory = false;
      try {
        worktreeIsDirectory = (await fs.promises.stat(matchingWorktree.path)).isDirectory();
      } catch {
        worktreeIsDirectory = false;
      }
      if (!worktreeIsDirectory) {
        throw new AppError(
          'WORKTREE_MISSING',
          '指定的 Worktree 目录已不存在，无法创建任务。',
          matchingWorktree.path,
          '请刷新工作区列表，或清理失效记录后再试。',
        );
      }

      const now = new Date().toISOString();
      return this.store.addTask({
        id: randomUUID(),
        worktreeId,
        title,
        description,
        status,
        createdAt: now,
        updatedAt: now,
        lastOpenedAt: null,
      });
    });
  }

  async updateTask(taskId: string, input: UpdateWorktreeTaskInput): Promise<WorktreeTask> {
    this.ensureWritable();
    const id = requireString(taskId, 'taskId');
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new AppError('INVALID_TASK_UPDATE', '任务更新内容格式不正确。');
    }
    const allowedKeys = new Set(['title', 'description', 'status']);
    const notAllowed = Object.keys(input).filter((key) => !allowedKeys.has(key));
    if (notAllowed.length > 0) {
      const immutableAttempt = notAllowed.some((key) =>
        ['id', 'taskId', 'worktreeId', 'createdAt', 'lastOpenedAt'].includes(key),
      );
      if (immutableAttempt) {
        throw new AppError(
          'TASK_FIELD_NOT_EDITABLE',
          '禁止通过更新接口修改任务 ID、Worktree ID、创建时间或最后打开时间。',
          `不允许更新的字段：${notAllowed.join(', ')}。`,
        );
      }
      throw new AppError(
        'INVALID_TASK_UPDATE',
        `不支持更新的任务字段：${notAllowed.join(', ')}。`,
        undefined,
        '只能更新 title、description 或 status。',
      );
    }

    const patch: { title?: string; description?: string; status?: WorktreeTaskStatus; updatedAt: string } = {
      updatedAt: new Date().toISOString(),
    };
    let hasChange = false;
    if (input.title !== undefined) {
      patch.title = requireTaskTitle(input.title);
      hasChange = true;
    }
    if (input.description !== undefined) {
      patch.description = requireTaskDescription(input.description);
      hasChange = true;
    }
    if (input.status !== undefined) {
      patch.status = requireTaskStatus(input.status);
      hasChange = true;
    }
    if (!hasChange) {
      throw new AppError('INVALID_TASK_UPDATE', '没有提供可更新的任务字段。', undefined, '请至少提供 title、description 或 status 之一。');
    }
    return this.store.updateTask(id, patch);
  }

  async updateTaskStatus(taskId: string, status: WorktreeTaskStatus): Promise<WorktreeTask> {
    this.ensureWritable();
    const id = requireString(taskId, 'taskId');
    const nextStatus = requireTaskStatus(status);
    return this.store.updateTask(id, { status: nextStatus, updatedAt: new Date().toISOString() });
  }

  async deleteTask(taskId: string): Promise<boolean> {
    this.ensureWritable();
    const id = requireString(taskId, 'taskId');
    return this.store.deleteTask(id);
  }

  /** Mark that a specific task's detail view was opened; title/description/status timestamps stay untouched. */
  async markTaskOpened(taskId: string): Promise<WorktreeTask> {
    this.ensureWritable();
    const id = requireString(taskId, 'taskId');
    return this.store.updateTask(id, { lastOpenedAt: new Date().toISOString() });
  }

  async listOrphanTasks(): Promise<OrphanTaskInfo[]> {
    return this.store.getOrphanTasks();
  }

  async listTaskTargets(): Promise<TaskTargetOption[]> {
    const repositories = new Map(this.store.repositories.map((repo) => [repo.id, repo]));
    return this.store
      .getActiveWorktreeBindings()
      .filter((binding) => repositories.has(binding.repoId))
      .map((binding) => ({
        repoId: binding.repoId,
        repoName: repositories.get(binding.repoId)!.name,
        worktreeId: binding.worktreeId,
        worktreeName: path.basename(binding.path) || binding.path,
        path: binding.path,
        branch: binding.branch,
        isMain: binding.isMain,
      }))
      .sort(
        (a, b) =>
          a.repoName.localeCompare(b.repoName) ||
          Number(b.isMain) - Number(a.isMain) ||
          a.worktreeName.localeCompare(b.worktreeName),
      );
  }

  async reassignTask(taskId: string, repoId: string, worktreeId: string): Promise<WorktreeTask> {
    this.ensureWritable();
    const id = requireString(taskId, 'taskId');
    const targetRepoId = requireString(repoId, 'repoId');
    const targetWorktreeId = requireString(worktreeId, 'worktreeId');
    this.ensureStoredRepository(targetRepoId);
    const target = this.store
      .getActiveWorktreeBindings()
      .find((binding) => binding.repoId === targetRepoId && binding.worktreeId === targetWorktreeId);
    if (!target) {
      throw new AppError(
        'WORKTREE_NOT_FOUND',
        '找不到目标 Worktree，无法重新关联任务。',
        targetWorktreeId,
        '请刷新仓库后重试。',
      );
    }
    return this.store.reassignOrphanTask(id, targetWorktreeId);
  }

  async listTaskCleanupQueue(): Promise<TaskCleanupItem[]> {
    return this.store.taskCleanupQueue;
  }

  async retryTaskCleanup(): Promise<TaskCleanupRetryResult> {
    this.ensureWritable();
    return this.store.processTaskCleanupQueue();
  }

  /* --------------------------- task lifecycle helpers --------------------- */

  /** Stable WorktreeInfo.id derivation; must stay identical for task association. */
  private worktreeIdFor(repoId: string, worktreePath: string): string {
    const normalizedPath = canonicalPath(worktreePath);
    const lowerKey = process.platform === 'win32' ? normalizedPath.toLowerCase() : normalizedPath;
    return createHash('sha1').update(`${repoId}|${lowerKey}`).digest('hex').slice(0, 16);
  }

  /**
   * Clean tasks after a successful Git deletion/prune. A failed cleanup is persisted into the
   * retry queue; the Git operation still succeeded and returns a non-fatal warning.
   */
  private async cleanupTasksAfterGitSuccess(repoId: string, worktreeIds: readonly string[]): Promise<string[]> {
    const uniqueIds = [...new Set(worktreeIds)];
    if (uniqueIds.length === 0 || this.store.readOnly) return [];
    try {
      await this.store.deleteTasksByWorktrees(uniqueIds);
      return [];
    } catch (error) {
      const cleanupError = toAppError(error);
      try {
        await this.store.enqueueTaskCleanup(repoId, uniqueIds, `${cleanupError.code}: ${cleanupError.message}`);
      } catch (queueError) {
        const queueFailure = toAppError(queueError);
        return [`Worktree 已从 Git 删除，但关联任务清理未完成，待清理队列也未能写入：${queueFailure.message}`];
      }
      return ['Worktree 已从 Git 删除，关联任务清理暂未完成，已加入待清理队列。'];
    }
  }

  /**
   * Collect the worktree IDs of a stored repository for task cleanup on repository removal.
   * Removal must abort when the complete worktree set cannot be confirmed: deleting only a
   * known subset would leave orphaned tasks for linked worktrees.
   */
  private async collectRepositoryWorktreeIds(repo: StoredRepository): Promise<string[]> {
    try {
      const rawList = await this.getRawWorktrees(repo.path, 'generic');
      return [...new Set(rawList.map((raw) => this.worktreeIdFor(repo.id, raw.path)))];
    } catch (error) {
      const appError = toAppError(error);
      const detail = [appError.message, appError.detail].filter(Boolean).join('\n');
      throw new AppError(
        'REPOSITORY_SCAN_FAILED',
        '无法读取仓库的 Worktree 列表，已拒绝移除仓库，相关任务未被删除。',
        detail || undefined,
        '请确认仓库目录存在且可访问后重试；如果仓库已移动，请先重新定位仓库。',
      );
    }
  }

  /* -------------------------------- logs ---------------------------------- */

  async listLogs(): Promise<OperationLog[]> {
    return this.store.logs;
  }

  async clearLogs(): Promise<OperationLog[]> {
    this.ensureWritable();
    await this.store.clearLogs();
    return [];
  }

  /* ------------------------------ settings -------------------------------- */

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
    this.ensureWritable();
    if (!patch || typeof patch !== 'object') throw new AppError('INVALID_INPUT', '设置内容格式不正确。');
    const next: AppSettings = { ...this.store.settings };
    if (typeof patch.worktreeRoot === 'string') {
      const trimmed = patch.worktreeRoot.trim();
      if (!trimmed) throw new AppError('INVALID_SETTING', '默认 Worktree 存储目录不能为空。', undefined, '请选择一个有效的文件夹。');
      next.worktreeRoot = path.resolve(trimmed);
    }
    if (typeof patch.branchPrefix === 'string') {
      next.branchPrefix = patch.branchPrefix.trim();
      if (/[\s~^:?*[\\]/.test(next.branchPrefix)) {
        throw new AppError('INVALID_SETTING', '默认分支前缀包含 Git 分支名称不允许的字符。', next.branchPrefix, '请使用类似 feature/ 的前缀。');
      }
    }
    if (typeof patch.editorCommand === 'string') {
      const trimmed = patch.editorCommand.trim();
      if (!trimmed) throw new AppError('INVALID_SETTING', '编辑器命令不能为空。', undefined, '请填写 code，或 VS Code 等编辑器的可执行文件完整路径。');
      next.editorCommand = trimmed;
    }
    if (typeof patch.terminalType === 'string') {
      if (!['wt', 'powershell', 'cmd', 'git-bash', 'custom'].includes(patch.terminalType)) {
        throw new AppError('INVALID_SETTING', '终端类型无效。');
      }
      next.terminalType = patch.terminalType as AppSettings['terminalType'];
    }
    if (typeof patch.terminalCustomCommand === 'string') next.terminalCustomCommand = patch.terminalCustomCommand.trim();
    if (next.terminalType === 'custom' && !next.terminalCustomCommand) {
      throw new AppError('INVALID_SETTING', '已选择自定义终端，但还没有填写终端程序。', undefined, '请填写终端可执行文件路径，或改选其他终端类型。');
    }
    if (typeof patch.theme === 'string') {
      if (!['system', 'light', 'dark'].includes(patch.theme)) throw new AppError('INVALID_SETTING', '主题设置无效。');
      next.theme = patch.theme as AppSettings['theme'];
    }
    for (const key of ['refreshOnStartup', 'autoRefresh', 'autoLoadLastRepo'] as const) {
      if (typeof patch[key] === 'boolean') next[key] = Boolean(patch[key]);
    }
    const previous = this.store.settings;
    this.store.settings = next;
    try {
      await this.store.persist();
    } catch (error) {
      this.store.settings = previous;
      throw new AppError(
        'STATE_WRITE_FAILED',
        '设置未能写入本地数据文件。',
        error instanceof Error ? error.message : String(error),
        '请检查 data 目录的写入权限和磁盘空间，然后重试。',
      );
    }
    return next;
  }

  async resetSettings(): Promise<AppSettings> {
    this.ensureWritable();
    const previous = this.store.settings;
    this.store.settings = { ...this.store.defaultSettings };
    try {
      await this.store.persist();
    } catch (error) {
      this.store.settings = previous;
      throw new AppError(
        'STATE_WRITE_FAILED',
        '默认设置未能写入本地数据文件。',
        error instanceof Error ? error.message : String(error),
        '请检查 data 目录的写入权限和磁盘空间，然后重试。',
      );
    }
    return this.store.settings;
  }

  /* ------------------------------ log helpers ----------------------------- */

  private formatError(error: AppError): string {
    const detail = error.detail ? `\n${error.detail}` : '';
    return `${error.message}${detail}`;
  }

  private async recordLog(meta: LogMeta, started: number, outcome: { success: boolean; result?: GitResult; command?: string; output?: string; error?: string }): Promise<void> {
    const repo = meta.repoId ? this.store.getRepository(meta.repoId) : undefined;
    const log: OperationLog = {
      id: randomUUID(),
      timestamp: new Date().toISOString(),
      action: meta.action,
      title: meta.title,
      target: meta.target,
      repoId: meta.repoId,
      repoName: repo?.name,
      command: outcome.command ?? outcome.result?.command ?? meta.command ?? '',
      cwd: meta.cwd,
      output: outcome.output ?? (outcome.result ? combineOutput(outcome.result) : ''),
      error: outcome.error,
      success: outcome.success,
      durationMs: Math.max(0, Date.now() - started),
    };
    await this.store.addLog(log);
  }

  private async logged<T>(meta: LogMeta, started: number, fn: () => Promise<LoggedResult<T>>): Promise<T> {
    try {
      const outcome = await fn();
      await this.recordLog(meta, started, { success: true, result: outcome.result, output: outcome.output });
      return outcome.data;
    } catch (error) {
      const appError = toAppError(error);
      await this.recordLog(meta, started, { success: false, error: this.formatError(appError) });
      throw appError;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Small free functions                                                       */
/* -------------------------------------------------------------------------- */

function isAbort(result: GitResult, signal?: AbortSignal): boolean {
  return result.aborted || Boolean(signal?.aborted);
}

function cancelledError(): AppError {
  return new AppError('CANCELLED', '查询已取消。');
}
