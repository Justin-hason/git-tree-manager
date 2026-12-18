import type { GitHubLocalRepository, GitHubLocalWorktree } from '../../src/shared/types';
import type { StoredRepository } from './migrations';
import { AppError } from './errors';
import { GitRunner } from './git-runner';

export interface GitHubLocalCommit {
  sha: string;
  parents: string[];
  message: string;
  authorName: string | null;
  authoredAt: string | null;
  committedAt: string | null;
  repositoryId: string;
}

export interface GitHubLocalProvider {
  listRepositories(): Promise<GitHubLocalRepository[]>;
  readCommits(repository: GitHubLocalRepository, since: string): Promise<GitHubLocalCommit[]>;
}

export function parseGitHubRemoteUrl(input: string): string | null {
  const value = String(input ?? '').trim();
  if (!value) return null;
  let match = value.match(/^https?:\/\/(?:[^@/\s]+@)?github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (!match) match = value.match(/^(?:ssh:\/\/)?(?:git@)?github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (!match) match = value.match(/^git:\/\/github\.com\/([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  if (!match) return null;
  try {
    return `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`;
  } catch {
    return `${match[1]}/${match[2]}`;
  }
}

function parseWorktrees(output: string): GitHubLocalWorktree[] {
  const result: GitHubLocalWorktree[] = [];
  const blocks = output.replace(/\r\n/g, '\n').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) continue;
    const pathLine = lines.find((line) => line.startsWith('worktree '));
    if (!pathLine) continue;
    const headLine = lines.find((line) => line.startsWith('HEAD '));
    const branchLine = lines.find((line) => line.startsWith('branch '));
    const branch = branchLine ? branchLine.slice('branch '.length).replace(/^refs\/heads\//, '') : null;
    result.push({
      path: pathLine.slice('worktree '.length),
      branch,
      headSha: headLine ? headLine.slice('HEAD '.length) : null,
      isMain: result.length === 0,
    });
  }
  return result;
}

function parseRemotes(output: string): { remotes: string[]; githubRepositories: string[] } {
  const remotes = new Set<string>();
  const githubRepositories = new Set<string>();
  for (const line of output.replace(/\r\n/g, '\n').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 3 || parts[parts.length - 1] !== '(fetch)') continue;
    const url = parts[1];
    if (!url) continue;
    remotes.add(url);
    const github = parseGitHubRemoteUrl(url);
    if (github) githubRepositories.add(github);
  }
  return { remotes: [...remotes], githubRepositories: [...githubRepositories] };
}

/**
 * Reads user-owned local repositories through the same Git CLI runner used by the local module.
 * It is read-only: remotes and worktree metadata are never modified.
 */
export class GitHubLocalGitProvider implements GitHubLocalProvider {
  constructor(
    private readonly runner: GitRunner,
    private readonly getRepositories: () => readonly StoredRepository[],
  ) {}

  async listRepositories(): Promise<GitHubLocalRepository[]> {
    const repositories = [...this.getRepositories()];
    return Promise.all(
      repositories.map(async (repository) => {
        const [remoteResult, worktreeResult] = await Promise.all([
          this.runner.run(['-C', repository.path, 'remote', '-v'], { timeoutMs: 8_000, readOnly: true }),
          this.runner.run(['-C', repository.path, 'worktree', 'list', '--porcelain'], { timeoutMs: 8_000, readOnly: true }),
        ]);
        const remotes = remoteResult.ok ? parseRemotes(remoteResult.stdout) : { remotes: [], githubRepositories: [] };
        return {
          id: repository.id,
          name: repository.name,
          path: repository.path,
          remotes: remotes.remotes,
          githubRepositories: remotes.githubRepositories,
          worktrees: worktreeResult.ok ? parseWorktrees(worktreeResult.stdout) : [],
        };
      }),
    );
  }

  async readCommits(repository: GitHubLocalRepository, since: string): Promise<GitHubLocalCommit[]> {
    const result = await this.runner.run(
      [
        '-C',
        repository.path,
        '--no-pager',
        'log',
        '--all',
        `--since=${since}`,
        '--max-count=2000',
        '--format=%H%x1f%P%x1f%an%x1f%aI%x1f%cI%x1f%s%x1e',
      ],
      { timeoutMs: 20_000, readOnly: true },
    );
    if (!result.ok) {
      throw new AppError(
        'GITHUB_LOCAL_GIT_FAILED',
        `无法读取本地仓库“${repository.name}”的提交历史。`,
        result.stderr || result.stdout || undefined,
        '请确认该本地仓库仍然存在且可被 Git 访问，然后在关联面板中调整关联。',
      );
    }
    const commits: GitHubLocalCommit[] = [];
    for (const record of result.stdout.split('\x1e')) {
      const fields = record.trim().split('\x1f');
      if (fields.length < 6) continue;
      const [sha, parents, authorName, authoredAt, committedAt, ...messageParts] = fields;
      if (!sha) continue;
      commits.push({
        sha,
        parents: parents.split(/\s+/).filter(Boolean),
        message: messageParts.join('\x1f'),
        authorName: authorName || null,
        authoredAt: authoredAt || null,
        committedAt: committedAt || null,
        repositoryId: repository.id,
      });
    }
    return commits;
  }
}
