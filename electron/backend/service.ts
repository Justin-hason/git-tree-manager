import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  MIN_GIT_VERSION,
  type AppSettings,
  type BootstrapData,
  type BranchInfo,
  type BranchList,
  type CommitInfo,
  type CreateBranchInput,
  type CreateWorktreeInput,
  type DeleteBranchInput,
  type DeleteWorktreeInput,
  type GitEnvStatus,
  type LogAction,
  type OperationLog,
  type PreviewIssue,
  type PruneResult,
  type RenameBranchInput,
  type RepositoryInfo,
  type SwitchBranchInput,
  type TrackBranchInput,
  type WorktreeChanges,
  type WorktreeInfo,
  type WorktreePreview,
  type WorktreeState,
} from '../../src/shared/types';
import { AppError, firstLine, toAppError } from './errors';
import { combineOutput, formatCommand, GitRunner, type GitResult, type GitRunOptions } from './git-runner';
import { Store, type StoredRepository } from './store';

/* -------------------------------------------------------------------------- */
/* Parsing helpers                                                            */
/* -------------------------------------------------------------------------- */

interface RawWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  isMain: boolean;
  locked: boolean;
  lockReason?: string;
  prunable: boolean;
  prunableReason?: string;
}

interface ParsedStatus {
  oid: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: WorktreeChanges;
}

const EMPTY_CHANGES: WorktreeChanges = {
  modified: 0,
  added: 0,
  deleted: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  total: 0,
  modifiedFiles: [],
  addedFiles: [],
  deletedFiles: [],
  stagedFiles: [],
  unstagedFiles: [],
  untrackedFiles: [],
  conflictedFiles: [],
};

function emptyChanges(): WorktreeChanges {
  return { ...EMPTY_CHANGES, modifiedFiles: [], addedFiles: [], deletedFiles: [], stagedFiles: [], unstagedFiles: [], untrackedFiles: [], conflictedFiles: [] };
}

function parseWorktreePorcelain(stdout: string): RawWorktree[] {
  const result: RawWorktree[] = [];
  let current: RawWorktree | null = null;
  for (const token of stdout.split('\0')) {
    if (!token) {
      if (current) {
        result.push(current);
        current = null;
      }
      continue;
    }
    if (token.startsWith('worktree ')) {
      if (current) result.push(current);
      const rawPath = token.slice('worktree '.length);
      current = {
        path: canonicalPath(rawPath),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        isMain: false,
        locked: false,
        prunable: false,
      };
    } else if (current) {
      if (token.startsWith('HEAD ')) current.head = token.slice(5);
      else if (token.startsWith('branch ')) current.branch = token.slice(7).replace(/^refs\/heads\//, '');
      else if (token === 'detached') current.detached = true;
      else if (token === 'bare') current.bare = true;
      else if (token === 'locked' || token.startsWith('locked ')) {
        current.locked = true;
        current.lockReason = token.slice(7).trim() || undefined;
      } else if (token === 'prunable' || token.startsWith('prunable ')) {
        current.prunable = true;
        current.prunableReason = token.slice(9).trim() || undefined;
      }
    }
  }
  if (current) result.push(current);
  result.forEach((item, index) => {
    item.isMain = index === 0;
  });
  return result;
}

function parseStatusPorcelainV2(stdout: string): ParsedStatus {
  let oid: string | null = null;
  let head: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const modified = new Set<string>();
  const added = new Set<string>();
  const deleted = new Set<string>();
  const staged = new Set<string>();
  const unstaged = new Set<string>();
  const untracked = new Set<string>();
  const conflicted = new Set<string>();

  const classify = (filePath: string, x: string, y: string, renamed = false) => {
    if (x !== '.' && x !== '?') staged.add(filePath);
    if (y !== '.' && y !== '?') unstaged.add(filePath);
    if (x === 'A' || y === 'A') added.add(filePath);
    if (x === 'D' || y === 'D') deleted.add(filePath);
    if (['M', 'R', 'T', 'C', 'U'].includes(x) || ['M', 'R', 'T', 'C', 'U'].includes(y) || renamed) {
      modified.add(filePath);
    }
  };

  const tokens = stdout.split('\0');
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith('# ')) {
      const body = token.slice(2);
      if (body.startsWith('branch.oid ')) {
        const value = body.slice('branch.oid '.length).trim();
        oid = value && value !== '(initial)' ? value : null;
      } else if (body.startsWith('branch.head ')) {
        const value = body.slice('branch.head '.length).trim();
        head = value === '(detached)' ? null : value;
      } else if (body.startsWith('branch.upstream ')) {
        upstream = body.slice('branch.upstream '.length).trim() || null;
      } else if (body.startsWith('branch.ab ')) {
        const match = body.match(/\+(\d+)\s+-(\d+)/);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }
    const kind = token[0];
    if (kind === '?') {
      const filePath = token.slice(2);
      untracked.add(filePath);
      added.add(filePath);
      continue;
    }
    if (kind === '!') continue;
    if (kind === '1' || kind === '2') {
      const parts = token.split(' ');
      const xy = parts[1] ?? '..';
      const filePath = (kind === '1' ? parts.slice(8) : parts.slice(9)).join(' ');
      // In -z output, type 2 records are followed by the original path as its own token.
      if (kind === '2') index += 1;
      if (filePath) classify(filePath, xy[0] ?? '.', xy[1] ?? '.', kind === '2');
      continue;
    }
    if (kind === 'u') {
      const parts = token.split(' ');
      const xy = parts[1] ?? 'UU';
      const filePath = parts.slice(10).join(' ');
      if (filePath) {
        classify(filePath, xy[0] ?? 'U', xy[1] ?? 'U');
        conflicted.add(filePath);
      }
    }
  }

  const totalSet = new Set<string>();
  for (const set of [modified, added, deleted, staged, unstaged, untracked, conflicted]) {
    for (const file of set) totalSet.add(file);
  }

  return {
    oid,
    head,
    upstream,
    ahead,
    behind,
    changes: {
      modified: modified.size,
      added: added.size,
      deleted: deleted.size,
      staged: staged.size,
      unstaged: unstaged.size,
      untracked: untracked.size,
      conflicted: conflicted.size,
      total: totalSet.size,
      modifiedFiles: [...modified],
      addedFiles: [...added],
      deletedFiles: [...deleted],
      stagedFiles: [...staged],
      unstagedFiles: [...unstaged],
      untrackedFiles: [...untracked],
      conflictedFiles: [...conflicted],
    },
  };
}

function parseCommitLine(line: string): CommitInfo | null {
  const fields = line.trim().split('\x1f');
  if (fields.length < 5) return null;
  const [hash, shortHash, date, author, subject] = fields;
  if (!hash) return null;
  return { hash, shortHash: shortHash || hash.slice(0, 7), date, author, subject };
}

function parseVersion(text: string): string | null {
  const match = text.match(/git version\s+(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3] ?? '0'}`;
}

function compareVersions(a: string, b: string): number {
  const left = a.split('.').map((item) => Number(item) || 0);
  const right = b.split('.').map((item) => Number(item) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/* -------------------------------------------------------------------------- */
/* Path helpers                                                               */
/* -------------------------------------------------------------------------- */

function canonicalPath(input: string): string {
  const resolved = path.resolve(input);
  try {
    return fs.realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

function pathKey(input: string): string {
  const resolved = path.resolve(input);
  const trimmed = resolved.length > 3 ? resolved.replace(/[\\/]+$/, '') : resolved;
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

function folderNameProblem(folderName: string, platform: string): string | null {
  if (!folderName) return '请输入工作区目录名。';
  if (folderName === '.' || folderName === '..') return '目录名不能是“.”或“..”。';
  if (/[<>:"|?*\u0000-\u001f]/.test(folderName)) return '目录名包含系统不允许的字符（< > : " | ? *）。';
  if (folderName.includes('/') || folderName.includes('\\')) return '目录名只能是一级文件夹名称，不能包含斜杠。';
  if (platform === 'win32') {
    if (/[. ]$/.test(folderName)) return 'Windows 目录名不能以空格或句点结尾。';
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(folderName)) return '该名称是 Windows 保留的设备名，请更换目录名。';
  }
  return null;
}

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
  if (/is not a working tree|not a valid directory|not a directory/.test(lower) && context === 'removeWorktree') {
    return new AppError('WORKTREE_NOT_FOUND', '没有找到对应的 Worktree 记录。', detail, '请刷新工作区列表后重试。');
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
    this.gitEnv = await this.checkEnvironment();
    this.initialized = true;
  }

  /* ------------------------------ environment ----------------------------- */

  async checkEnvironment(): Promise<GitEnvStatus> {
    const resolved = await this.runner.resolveExecutable(this.configuredGit);
    if (!resolved.available) {
      this.gitEnv = {
        available: false,
        version: null,
        executable: resolved.executable,
        meetsMinimum: false,
        minVersion: MIN_GIT_VERSION,
        message: '未检测到本机 Git。请安装 Git for Windows，并确认 git 已加入 PATH 环境变量。',
        solution: '安装 Git 后重新打开本应用；如果已安装，请检查系统环境变量 PATH 中是否包含 Git 的 cmd 目录，然后点击“重新检测”。',
      };
      return this.gitEnv;
    }
    const probe = await this.runner.run(['--version'], { timeoutMs: 8_000 });
    const version = parseVersion(probe.stdout) ?? parseVersion(probe.stderr);
    if (!version) {
      this.gitEnv = {
        available: true,
        version: null,
        executable: resolved.executable,
        meetsMinimum: false,
        minVersion: MIN_GIT_VERSION,
        message: '已找到 Git，但无法读取它的版本号。',
        solution: '请在终端执行 git --version 检查安装是否完整，或重新安装 Git 后重试。',
      };
      return this.gitEnv;
    }
    const meetsMinimum = compareVersions(version, MIN_GIT_VERSION) >= 0;
    this.gitEnv = {
      available: true,
      version,
      executable: resolved.executable,
      meetsMinimum,
      minVersion: MIN_GIT_VERSION,
      ...(meetsMinimum
        ? {}
        : {
            message: `检测到 Git ${version}，但当前功能至少需要 Git ${MIN_GIT_VERSION}。`,
            solution: '请升级 Git 后点击“重新检测”。',
          }),
    };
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
        this.gitEnv.message || `Git 版本过低，至少需要 ${MIN_GIT_VERSION}。`,
        this.gitEnv.version ?? undefined,
        this.gitEnv.solution || '请升级 Git 后重试。',
      );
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
      await this.store.persist();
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
    const started = Date.now();
    const repo = this.ensureStoredRepository(id);
    this.store.repositories = this.store.repositories.filter((item) => item.id !== id);
    if (this.store.lastRepoId === id) this.store.lastRepoId = null;
    await this.store.persist();
    await this.recordLog(
      { action: 'repo.remove', title: '移除仓库', target: repo.path, repoId: id, cwd: repo.path, command: '从应用列表移除（不删除磁盘上的文件）' },
      started,
      { success: true, command: '从应用列表移除（不删除磁盘上的文件）', output: '仓库已从应用列表移除；磁盘上的仓库与 Worktree 文件保持不变。' },
    );
    return true;
  }

  async relocateRepository(id: string, newPath: string): Promise<RepositoryInfo> {
    const started = Date.now();
    const repo = this.ensureStoredRepository(id);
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
      repo.path = root;
      repo.name = path.basename(root) || root;
      await this.store.persist();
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
  }

  async setLastRepository(id: string | null): Promise<boolean> {
    if (id !== null && !this.store.getRepository(id)) return false;
    this.store.lastRepoId = id;
    await this.store.persist();
    return true;
  }

  async refreshRepository(id: string): Promise<RepositoryInfo> {
    this.ensureGit();
    const existing = this.refreshInFlight.get(id);
    if (existing) return existing.promise;
    const stored = this.ensureStoredRepository(id);
    const controller = new AbortController();
    const promise = this.doRefresh(stored, controller.signal).finally(() => {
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
    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          return await this.refreshRepository(id);
        } catch (error) {
          const stored = this.ensureStoredRepository(id);
          return this.placeholderRepository(stored, true, toAppError(error));
        }
      }),
    );
    return results;
  }

  cancelQueries(): number {
    let count = 0;
    for (const entry of this.refreshInFlight.values()) {
      if (!entry.controller.signal.aborted) {
        entry.controller.abort();
        count += 1;
      }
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
      return {
        ...base,
        missing: true,
        error: '仓库目录不存在，可能已被移动、重命名或删除。',
        errorSolution: '请点击“重新选择目录”，指向该仓库的新位置；或将该仓库从应用列表中移除。',
      };
    }
    if (!stat.isDirectory()) {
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

    const worktrees = await Promise.all(
      rawWorktrees.map((raw) => this.buildWorktreeInfo(raw, base, signal, localRefs)),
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
    const lowerKey = process.platform === 'win32' ? normalizedPath.toLowerCase() : normalizedPath;
    const id = createHash('sha1').update(`${repo.id}|${lowerKey}`).digest('hex').slice(0, 16);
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
      return await this.refreshAfterMutation(repo.id);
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
      const stale = rawList.filter((item) => {
        try {
          return !fs.statSync(item.path).isDirectory();
        } catch {
          return true;
        }
      });
      const output = await this.logged(meta, started, async () => {
        const result = await this.runner.run(args, { timeoutMs: 30_000 });
        if (!result.ok) throw mapFailure(result, 'prune');
        return { data: combineOutput(result), result };
      });
      const repository = await this.refreshAfterMutation(repo.id);
      return {
        removed: stale.length,
        output: output || '没有需要清理的失效记录。',
        repository,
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

    const local: BranchInfo[] = [];
    const remote: BranchInfo[] = [];
    const seen = new Set<string>();
    for (const line of refsResult.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const fields = line.split('\0');
      if (fields.length < 10) continue;
      const [fullName, hash, shortHash, date, author, subject, upstreamRaw, trackRaw, headMark, symref] = fields;
      if (fullName.startsWith('refs/remotes/')) {
        const name = fullName.slice('refs/remotes/'.length);
        if (!name || symref) continue;
        if (seen.has(fullName)) continue;
        seen.add(fullName);
        const { ahead, behind } = parseTrack(trackRaw);
        remote.push({
          name,
          fullName,
          type: 'remote',
          commit: { hash, shortHash, date, author, subject },
          upstream: upstreamRaw || null,
          ahead,
          behind,
          merged: null,
          usedBy: null,
          isHead: false,
          isRemoteDefault: false,
        });
        continue;
      }
      if (!fullName.startsWith('refs/heads/')) continue;
      const name = fullName.slice('refs/heads/'.length);
      if (!name || seen.has(fullName)) continue;
      seen.add(fullName);
      const rawUsage = usage.get(name);
      const { ahead, behind } = parseTrack(trackRaw);
      local.push({
        name,
        fullName,
        type: 'local',
        commit: { hash, shortHash, date, author, subject },
        upstream: upstreamRaw || null,
        ahead,
        behind,
        merged: mergedKnown ? mergedSet.has(fullName) : null,
        usedBy: rawUsage
          ? {
              worktreeId: createHash('sha1')
                .update(`${repo.id}|${process.platform === 'win32' ? rawUsage.path.toLowerCase() : rawUsage.path}`)
                .digest('hex')
                .slice(0, 16),
              worktreeName: path.basename(rawUsage.path) || rawUsage.path,
              path: rawUsage.path,
              isMain: rawUsage.isMain,
              missing: !fs.existsSync(rawUsage.path),
            }
          : null,
        isHead: headMark === '*',
        isRemoteDefault: false,
      });
    }

    local.sort((a, b) => a.name.localeCompare(b.name));
    remote.sort((a, b) => a.name.localeCompare(b.name));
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

  /* -------------------------------- logs ---------------------------------- */

  async listLogs(): Promise<OperationLog[]> {
    return this.store.logs;
  }

  async clearLogs(): Promise<OperationLog[]> {
    await this.store.clearLogs();
    return [];
  }

  /* ------------------------------ settings -------------------------------- */

  async updateSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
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
    this.store.settings = next;
    await this.store.persist();
    return next;
  }

  async resetSettings(): Promise<AppSettings> {
    this.store.settings = { ...this.store.defaultSettings };
    await this.store.persist();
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

function parseTrack(track: string): { ahead: number; behind: number } {
  const match = track.match(/ahead\s+(\d+)/);
  const behindMatch = track.match(/behind\s+(\d+)/);
  return { ahead: match ? Number(match[1]) : 0, behind: behindMatch ? Number(behindMatch[1]) : 0 };
}

function isAbort(result: GitResult, signal?: AbortSignal): boolean {
  return result.aborted || Boolean(signal?.aborted);
}

function cancelledError(): AppError {
  return new AppError('CANCELLED', '查询已取消。');
}
