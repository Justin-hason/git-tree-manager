import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type {
  GitHubLocalRepository,
  GitHubLocalWorktree,
  GitHubSyncAction,
  GitHubSyncPreview,
  GitHubSyncRepositoryAnalysis,
  GitHubSyncResult,
  GitHubSyncWorktreeAnalysis,
} from '../../src/shared/types';
import { AppError } from './errors';
import { combineOutput, formatCommand, GitRunner, type GitResult } from './git-runner';

interface SyncPlanEntry {
  plan: GitHubSyncPreview;
  fullName: string;
  repository: GitHubLocalRepository;
  worktree: GitHubLocalWorktree;
  args: string[];
  createdAt: number;
}

interface PreviewInput {
  fullName: string;
  repository: GitHubLocalRepository;
  worktreePath: string;
  action: GitHubSyncAction;
  options?: { forceWithLease?: boolean };
}

const PLAN_TTL_MS = 10 * 60 * 1000;

function lines(output: string): string[] {
  return output
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function truncateOutput(output: string, max = 12_000): string {
  return output.length > max ? `${output.slice(0, max)}\n…（输出已截断）` : output;
}

function syntheticWorktree(repository: GitHubLocalRepository): GitHubLocalWorktree {
  return { path: repository.path, branch: null, headSha: null, isMain: true };
}

/**
 * Sync operations are manual, previewed and bound to a one-time confirmation token.
 * The service never pushes, pulls or merges implicitly.
 */
export class GitHubSyncService {
  private readonly plans = new Map<string, SyncPlanEntry>();

  constructor(
    private readonly runner: GitRunner,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private git(args: string[], options: { timeoutMs?: number; readOnly?: boolean } = {}): Promise<GitResult> {
    return this.runner.run(args, {
      timeoutMs: options.timeoutMs ?? 20_000,
      readOnly: options.readOnly ?? true,
    });
  }

  async analyzeWorktree(repository: GitHubLocalRepository, worktree: GitHubLocalWorktree): Promise<GitHubSyncWorktreeAnalysis> {
    const base = ['-C', worktree.path];
    const analysisBase: GitHubSyncWorktreeAnalysis = {
      repositoryId: repository.id,
      repositoryName: repository.name,
      repositoryPath: repository.path,
      worktreePath: worktree.path,
      branch: worktree.branch,
      detached: !worktree.branch,
      headSha: worktree.headSha,
      upstream: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      conflictFiles: [],
      mergeInProgress: false,
    };
    const [statusResult, branchResult, headResult, upstreamResult, conflictsResult, mergeHeadResult] = await Promise.all([
      this.git([...base, 'status', '--porcelain=v1']),
      this.git([...base, 'rev-parse', '--abbrev-ref', 'HEAD']),
      this.git([...base, 'rev-parse', 'HEAD']),
      this.git([...base, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
      this.git([...base, 'diff', '--name-only', '--diff-filter=U']),
      this.git([...base, 'rev-parse', '-q', '--verify', 'MERGE_HEAD']),
    ]);
    const branchValue = branchResult.ok ? branchResult.stdout.trim() : '';
    const detached = !branchValue || branchValue === 'HEAD';
    const upstream = upstreamResult.ok ? upstreamResult.stdout.trim() || null : null;
    let ahead = 0;
    let behind = 0;
    if (upstream) {
      const counts = await this.git([...base, 'rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
      if (counts.ok) {
        const [left, right] = counts.stdout.trim().split(/\s+/).map((value) => Number(value));
        if (Number.isFinite(left)) ahead = left;
        if (Number.isFinite(right)) behind = right;
      }
    }
    return {
      ...analysisBase,
      branch: detached ? null : branchValue,
      detached,
      headSha: headResult.ok ? headResult.stdout.trim() || null : null,
      upstream,
      ahead,
      behind,
      dirtyCount: statusResult.ok ? lines(statusResult.stdout).length : 0,
      conflictFiles: conflictsResult.ok ? lines(conflictsResult.stdout) : [],
      mergeInProgress: mergeHeadResult.ok,
      ...(statusResult.ok && headResult.ok
        ? {}
        : { error: '无法完整读取该 Worktree 的 Git 状态，请确认目录仍然存在且可访问。' }),
    };
  }

  async analyzeRepositories(repositories: GitHubLocalRepository[]): Promise<GitHubSyncRepositoryAnalysis[]> {
    return Promise.all(
      repositories.map(async (repository) => {
        const worktrees = repository.worktrees.length > 0 ? repository.worktrees : [syntheticWorktree(repository)];
        return {
          repositoryId: repository.id,
          repositoryName: repository.name,
          repositoryPath: repository.path,
          worktrees: await Promise.all(worktrees.map((worktree) => this.analyzeWorktree(repository, worktree))),
        };
      }),
    );
  }

  async autoFetchRepository(repository: GitHubLocalRepository): Promise<boolean> {
    const result = await this.git(
      ['-C', repository.path, 'fetch', '--prune'],
      { timeoutMs: 120_000, readOnly: false },
    );
    return result.ok;
  }

  private async remoteNames(worktreePath: string): Promise<string[]> {
    const result = await this.git(['-C', worktreePath, 'remote']);
    return result.ok ? lines(result.stdout) : [];
  }

  async preview(input: PreviewInput): Promise<GitHubSyncPreview> {
    this.pruneExpired();
    const worktrees = input.repository.worktrees.length > 0 ? input.repository.worktrees : [syntheticWorktree(input.repository)];
    const worktree = worktrees.find((item) => path.resolve(item.path) === path.resolve(input.worktreePath));
    if (!worktree) {
      throw new AppError('GITHUB_SYNC_WORKTREE_NOT_FOUND', '找不到该 Worktree，无法生成同步计划。', input.worktreePath, '请重新读取本地仓库关联后重试。');
    }
    const analysis = await this.analyzeWorktree(input.repository, worktree);
    const blockingReasons: string[] = [];
    const warnings: string[] = [];
    const impact: string[] = [];
    let risk: GitHubSyncPreview['risk'] = 'low';
    let recoverable = true;
    let title = '';
    let summary = '';
    let commandArgs: string[] = [];
    const force = Boolean(input.options?.forceWithLease);
    const base = ['-C', worktree.path];

    const requireUpstream = (): void => {
      if (!analysis.upstream) blockingReasons.push('当前分支没有配置上游（upstream），无法执行该操作。');
    };
    const requireClean = (actionLabel: string): void => {
      if (analysis.dirtyCount > 0) blockingReasons.push(`当前 Worktree 有 ${analysis.dirtyCount} 项未提交修改，${actionLabel}前需要先提交、暂存或清理。`);
    };
    const requireBranch = (): void => {
      if (analysis.detached || !analysis.branch) blockingReasons.push('当前处于游离 HEAD，没有可操作的分支。');
    };

    switch (input.action) {
      case 'pull': {
        title = 'Pull（仅快进）';
        summary = `从上游 ${analysis.upstream ?? '（未设置）'} 快进当前分支。`;
        commandArgs = [...base, 'pull', '--ff-only'];
        requireUpstream();
        requireClean('Pull');
        requireBranch();
        if (analysis.behind === 0) blockingReasons.push('当前分支已经包含上游最新提交，无需 Pull。');
        if (analysis.behind > 0 && analysis.ahead > 0) blockingReasons.push('本地与上游已经分叉；--ff-only Pull 无法完成，请使用 Merge 或先处理分叉。');
        impact.push('快进更新当前分支，不会创建合并提交。');
        if (analysis.dirtyCount > 0) warnings.push('未提交修改不会被自动覆盖。');
        break;
      }
      case 'merge': {
        title = 'Merge 上游分支';
        summary = `把上游 ${analysis.upstream ?? '（未设置）'} 合并进当前分支。`;
        commandArgs = [...base, 'merge', '--no-edit', '@{upstream}'];
        requireUpstream();
        requireClean('Merge');
        requireBranch();
        if (analysis.behind === 0) blockingReasons.push('上游没有需要合并的新提交。');
        risk = 'medium';
        impact.push('可能创建合并提交；如果存在冲突，工作区会停在合并冲突状态。');
        warnings.push('如果发生冲突，可检查冲突文件；在确认安全后使用“中止合并”恢复合并前状态。');
        break;
      }
      case 'push': {
        requireBranch();
        if (force) {
          title = 'Push（force-with-lease）';
          summary = '使用 force-with-lease 推送当前分支，可能覆盖远程已有提交。';
          risk = 'high';
          recoverable = false;
          if (analysis.upstream) {
            commandArgs = [...base, 'push', '--force-with-lease'];
          } else {
            const remotes = await this.remoteNames(worktree.path);
            const remote = remotes.includes('origin') ? 'origin' : remotes[0];
            if (!remote || !analysis.branch) {
              blockingReasons.push('当前分支没有可用 Remote，无法执行强制推送。');
              commandArgs = [...base, 'push', '--force-with-lease'];
            } else {
              commandArgs = [...base, 'push', '-u', '--force-with-lease', remote, analysis.branch];
            }
          }
          if (analysis.ahead === 0 && analysis.behind === 0) blockingReasons.push('当前分支与上游没有差异，无需推送。');
          impact.push('强制改写远程分支历史；远程上已经存在但本地没有的提交可能被覆盖。');
          warnings.push('这是高风险操作：请确认远程分支没有其他协作者的新提交；force-with-lease 只在远程引用仍符合本地预期时执行。');
        } else {
          title = 'Push 当前分支';
          summary = analysis.upstream ? `把当前分支推送到 ${analysis.upstream}。` : '把当前分支推送到远程并建立上游跟踪。';
          risk = 'medium';
          commandArgs = [...base, 'push'];
          impact.push('把本地已提交内容写入远程分支。');
          if (analysis.behind > 0) blockingReasons.push('远程存在本地尚未包含的提交，普通 Push 会被拒绝；请先 Pull/Merge，或明确使用 force-with-lease。');
          if (!analysis.upstream) {
            const remotes = await this.remoteNames(worktree.path);
            const remote = remotes.includes('origin') ? 'origin' : remotes[0];
            if (!remote || !analysis.branch) {
              blockingReasons.push('当前分支没有可用 Remote，无法建立上游。');
              commandArgs = [...base, 'push'];
            } else {
              commandArgs = [...base, 'push', '-u', remote, analysis.branch];
              warnings.push(`当前分支尚未设置上游，推送后将建立 ${remote}/${analysis.branch} 上游跟踪。`);
            }
          }
          if (analysis.ahead === 0) blockingReasons.push('没有需要推送的本地提交。');
          if (analysis.dirtyCount > 0) warnings.push('未提交修改不会包含在 Push 中。');
        }
        if (!force && analysis.ahead === 0 && !blockingReasons.some((reason) => reason.includes('没有需要推送'))) {
          blockingReasons.push('没有需要推送的本地提交。');
        }
        break;
      }
      case 'fetch': {
        title = 'Fetch 远程引用';
        summary = '从默认远程获取最新引用，不改动当前工作区文件。';
        risk = 'low';
        commandArgs = [...base, 'fetch', '--prune'];
        impact.push('更新远程跟踪引用；不会自动合并、重置或覆盖本地分支。');
        break;
      }
      case 'abort-merge': {
        title = '中止合并';
        summary = '取消当前尚未完成的合并，恢复到合并前状态。';
        commandArgs = [...base, 'merge', '--abort'];
        if (!analysis.mergeInProgress) blockingReasons.push('当前 Worktree 没有正在进行的合并。');
        impact.push('丢弃本次合并的冲突解决进度，恢复合并前的分支 HEAD 与工作区。');
        warnings.push('仅应在确实要放弃本次合并时执行。');
        break;
      }
      default:
        throw new AppError('GITHUB_SYNC_UNKNOWN_ACTION', '不支持的同步操作。', String(input.action), '请刷新页面后重试。');
    }

    const canExecute = blockingReasons.length === 0;
    const confirmationId = randomUUID();
    const plan: GitHubSyncPreview = {
      confirmationId,
      action: input.action,
      repositoryId: input.repository.id,
      repositoryName: input.repository.name,
      worktreePath: worktree.path,
      branch: analysis.branch,
      headSha: analysis.headSha,
      upstream: analysis.upstream,
      ahead: analysis.ahead,
      behind: analysis.behind,
      dirtyCount: analysis.dirtyCount,
      mergeInProgress: analysis.mergeInProgress,
      command: formatCommand(commandArgs, 'git'),
      title,
      summary,
      impact,
      warnings,
      risk,
      recoverable,
      canExecute,
      blockingReasons,
      createdAt: this.now().toISOString(),
    };
    this.plans.set(confirmationId, {
      plan,
      fullName: input.fullName,
      repository: input.repository,
      worktree,
      args: commandArgs,
      createdAt: this.now().getTime(),
    });
    return plan;
  }

  async execute(fullName: string, confirmationId: string): Promise<GitHubSyncResult> {
    this.pruneExpired();
    const entry = this.plans.get(confirmationId);
    if (!entry) {
      throw new AppError('GITHUB_SYNC_PREVIEW_EXPIRED', '同步确认已失效，请重新检查并生成确认信息。', undefined, '仓库状态可能已经变化；请重新预览后再确认。');
    }
    if (entry.fullName.toLowerCase() !== fullName.toLowerCase()) {
      throw new AppError('GITHUB_SYNC_PREVIEW_MISMATCH', '同步确认与当前 GitHub 仓库不匹配。');
    }
    if (!entry.plan.canExecute) {
      this.plans.delete(confirmationId);
      throw new AppError('GITHUB_SYNC_BLOCKED', '该同步操作存在阻止执行的情况，请重新检查。', entry.plan.blockingReasons.join('；'));
    }
    const analysis = await this.analyzeWorktree(entry.repository, entry.worktree);
    const changed =
      analysis.headSha !== entry.plan.headSha ||
      analysis.branch !== entry.plan.branch ||
      analysis.upstream !== entry.plan.upstream ||
      analysis.ahead !== entry.plan.ahead ||
      analysis.behind !== entry.plan.behind ||
      analysis.dirtyCount !== entry.plan.dirtyCount ||
      analysis.mergeInProgress !== entry.plan.mergeInProgress;
    if (changed) {
      this.plans.delete(confirmationId);
      throw new AppError('GITHUB_SYNC_STALE', '仓库状态在确认后发生变化，操作已取消。', undefined, '请重新检查并再次确认，避免在过期的状态下执行同步。');
    }
    this.plans.delete(confirmationId);
    const result = await this.git(entry.args, { timeoutMs: 120_000, readOnly: false });
    const updated = await this.analyzeWorktree(entry.repository, entry.worktree);
    const conflicts = updated.conflictFiles;
    const ok = result.ok;
    let message = ok ? '同步操作已完成。' : '同步操作未完成。';
    if (!ok && conflicts.length > 0) {
      message = '同步操作因合并冲突未完成；请检查冲突文件，解决后提交，或使用“中止合并”。';
    } else if (!ok) {
      message = result.stderr.trim() || result.stdout.trim() || 'Git 命令执行失败。';
    } else if (conflicts.length > 0) {
      message = 'Git 命令已完成，但工作区仍存在冲突文件。';
    }
    return {
      ok,
      action: entry.plan.action,
      repositoryId: entry.repository.id,
      worktreePath: entry.worktree.path,
      message,
      output: truncateOutput(combineOutput(result)),
      conflictFiles: conflicts,
      mergeInProgress: updated.mergeInProgress,
      analysis: updated,
    };
  }

  private pruneExpired(): void {
    const now = this.now().getTime();
    for (const [id, entry] of this.plans) {
      if (now - entry.createdAt > PLAN_TTL_MS) this.plans.delete(id);
    }
  }
}
