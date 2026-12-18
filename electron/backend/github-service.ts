import fs from 'node:fs';
import path from 'node:path';
import type {
  GitHubAccessibleRepos,
  GitHubAccount,
  GitHubAccountStatus,
  GitHubAddedRepository,
  GitHubBranch,
  GitHubCommit,
  GitHubCommitDetail,
  GitHubLocalRepository,
  GitHubPullRequest,
  GitHubRelease,
  GitHubRepositoryGraph,
  GitHubRepoSummary,
  GitHubRepositoryDetail,
  GitHubSyncPreferences,
  GitHubTag,
} from '../../src/shared/types';
import { AppError, toAppError } from './errors';
import { GitHubClient, type GitHubFetch } from './github-client';
import { buildGitHubGraph } from './github-graph';
import type { GitHubLocalCommit, GitHubLocalProvider } from './github-local';
import type { GitHubTokenVault } from './github-vault';

interface CachedGitHubRepository {
  info: GitHubRepoSummary;
  addedAt: string;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  historyMonths: number;
  etags: Record<string, string>;
  releases: GitHubRelease[];
  tags: GitHubTag[];
  branches: GitHubBranch[];
  commits: GitHubCommit[];
  pullRequests: GitHubPullRequest[];
  commitDetails: Record<string, GitHubCommitDetail>;
}

interface GitHubCacheFile {
  version: 1;
  account: GitHubAccount | null;
  accessibleRepos: GitHubRepoSummary[];
  accessibleFetchedAt: string | null;
  accessibleEtag: string | null;
  repositories: Record<string, CachedGitHubRepository>;
  manualAssociations: Record<string, string[]>;
  autoFetchEnabled: boolean;
}

interface GitHubServiceOptions {
  dataDir: string;
  vault: GitHubTokenVault;
  fetchImpl: GitHubFetch;
  localProvider?: GitHubLocalProvider;
  now?: () => Date;
}

function emptyCache(): GitHubCacheFile {
  return {
    version: 1,
    account: null,
    accessibleRepos: [],
    accessibleFetchedAt: null,
    accessibleEtag: null,
    repositories: {},
    manualAssociations: {},
    autoFetchEnabled: false,
  };
}

function isCacheFile(value: unknown): value is GitHubCacheFile {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<GitHubCacheFile>;
  return candidate.version === 1 && typeof candidate.repositories === 'object' && candidate.repositories !== null;
}

function normalizeFullName(fullName: string): string {
  const trimmed = String(fullName ?? '').trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(trimmed)) {
    throw new AppError('INVALID_REPO_NAME', 'GitHub 仓库名称格式应为 owner/repo。', trimmed, '例如 octocat/Hello-World。');
  }
  return trimmed;
}

function detailFromCache(
  entry: CachedGitHubRepository,
  options: { fromCache: boolean; warning?: string },
): GitHubRepositoryDetail {
  return {
    info: { ...entry.info },
    addedAt: entry.addedAt,
    lastSyncAt: entry.lastSyncAt,
    fromCache: options.fromCache,
    ...(options.warning ? { warning: options.warning } : {}),
    releases: entry.releases.map((item) => ({ ...item })),
    tags: entry.tags.map((item) => ({ ...item })),
    branches: entry.branches.map((item) => ({ ...item })),
    commits: entry.commits.map((item) => ({ ...item, parents: [...item.parents] })),
    pullRequests: entry.pullRequests.map((item) => ({ ...item })),
  };
}

export class GitHubService {
  private readonly dataDir: string;
  private readonly vault: GitHubTokenVault;
  private readonly fetchImpl: GitHubFetch;
  private readonly localProvider?: GitHubLocalProvider;
  private readonly now: () => Date;
  private readonly cachePath: string;
  private cache: GitHubCacheFile = emptyCache();
  private cacheLoaded: Promise<void> | null = null;
  private client: GitHubClient | null = null;

  constructor(options: GitHubServiceOptions) {
    this.dataDir = options.dataDir;
    this.vault = options.vault;
    this.fetchImpl = options.fetchImpl;
    this.localProvider = options.localProvider;
    this.now = options.now ?? (() => new Date());
    this.cachePath = path.join(this.dataDir, 'github-cache.json');
  }

  private async ensureCache(): Promise<void> {
    if (!this.cacheLoaded) this.cacheLoaded = this.loadCache();
    await this.cacheLoaded;
  }

  private async loadCache(): Promise<void> {
    try {
      const raw = await fs.promises.readFile(this.cachePath, 'utf8');
      const parsed: unknown = JSON.parse(raw);
      if (isCacheFile(parsed)) {
        this.cache = {
          ...emptyCache(),
          ...parsed,
          repositories: parsed.repositories ?? {},
          accessibleRepos: Array.isArray(parsed.accessibleRepos) ? parsed.accessibleRepos : [],
          manualAssociations: parsed.manualAssociations ?? {},
          autoFetchEnabled: parsed.autoFetchEnabled === true,
        };
        for (const entry of Object.values(this.cache.repositories)) {
          entry.historyMonths = Number.isFinite(entry.historyMonths) ? Math.min(60, Math.max(1, entry.historyMonths)) : 2;
          entry.commitDetails = entry.commitDetails ?? {};
        }
        return;
      }
      await this.preserveCorruptCache();
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') await this.preserveCorruptCache();
    }
    this.cache = emptyCache();
  }

  private async preserveCorruptCache(): Promise<void> {
    try {
      await fs.promises.rename(this.cachePath, path.join(this.dataDir, `github-cache.corrupt-${Date.now()}.json`));
    } catch {
      // Preserve the original when possible; cache failures must not break local Git features.
    }
  }

  private async saveCache(): Promise<void> {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    const temp = `${this.cachePath}.${process.pid}.tmp`;
    try {
      await fs.promises.writeFile(temp, JSON.stringify(this.cache), 'utf8');
      await fs.promises.rename(temp, this.cachePath);
    } catch (error) {
      throw new AppError(
        'GITHUB_CACHE_FAILED',
        'GitHub 缓存写入失败。',
        error instanceof Error ? error.message : String(error),
        '请检查 data 目录的写入权限和磁盘空间后重试。',
      );
    }
  }

  private async getClient(): Promise<GitHubClient> {
    if (this.client) return this.client;
    let token: string | null = null;
    try {
      token = await this.vault.load();
    } catch {
      token = null;
    }
    if (!token) {
      throw new AppError('GITHUB_NOT_CONNECTED', '尚未连接 GitHub 账号。', undefined, '请在“GitHub 项目”中输入 Personal Access Token 并连接。');
    }
    this.client = new GitHubClient(token, this.fetchImpl);
    return this.client;
  }

  async status(): Promise<GitHubAccountStatus> {
    await this.ensureCache();
    let connected = false;
    try {
      connected = Boolean(await this.vault.load());
    } catch {
      connected = false;
    }
    return {
      connected,
      secureStorageAvailable: this.vault.isAvailable(),
      account: connected ? this.cache.account : null,
    };
  }

  async connect(token: string): Promise<GitHubAccountStatus> {
    await this.ensureCache();
    const clean = String(token ?? '').trim();
    if (!clean || clean.length > 1024 || /\s/.test(clean)) {
      throw new AppError('INVALID_GITHUB_TOKEN', 'GitHub Token 格式不正确。', undefined, '请粘贴完整的 Personal Access Token。');
    }
    const candidate = new GitHubClient(clean, this.fetchImpl);
    const account = await candidate.getAuthenticatedUser();
    await this.vault.save(clean);
    const previousLogin = this.cache.account?.login ?? null;
    this.cache.account = account;
    if (previousLogin && previousLogin !== account.login) {
      this.cache.accessibleRepos = [];
      this.cache.accessibleFetchedAt = null;
      this.cache.accessibleEtag = null;
    }
    await this.saveCache();
    this.client = candidate;
    return this.status();
  }

  async disconnect(): Promise<GitHubAccountStatus> {
    await this.ensureCache();
    await this.vault.clear();
    this.client = null;
    this.cache.account = null;
    this.cache.accessibleRepos = [];
    this.cache.accessibleFetchedAt = null;
    this.cache.accessibleEtag = null;
    await this.saveCache();
    return this.status();
  }

  async listAccessibleRepositories(): Promise<GitHubAccessibleRepos> {
    await this.ensureCache();
    try {
      const client = await this.getClient();
      const result = await client.listAccessibleRepositories(this.cache.accessibleEtag);
      if (!result.notModified) {
        this.cache.accessibleRepos = result.items;
        this.cache.accessibleEtag = result.etag;
        this.cache.accessibleFetchedAt = this.now().toISOString();
        await this.saveCache();
      }
      return {
        repositories: this.cache.accessibleRepos.map((repo) => ({ ...repo })),
        fetchedAt: this.cache.accessibleFetchedAt,
        fromCache: result.notModified,
      };
    } catch (error) {
      const appError = toAppError(error);
      if (this.cache.accessibleRepos.length > 0) {
        return {
          repositories: this.cache.accessibleRepos.map((repo) => ({ ...repo })),
          fetchedAt: this.cache.accessibleFetchedAt,
          fromCache: true,
          warning: appError.message,
        };
      }
      throw appError;
    }
  }

  async addedRepositories(): Promise<GitHubAddedRepository[]> {
    await this.ensureCache();
    return Object.values(this.cache.repositories)
      .map((entry) => ({
        info: { ...entry.info },
        addedAt: entry.addedAt,
        lastSyncAt: entry.lastSyncAt,
        lastError: entry.lastError,
      }))
      .sort((a, b) => (b.info.updatedAt ?? '').localeCompare(a.info.updatedAt ?? '') || a.info.fullName.localeCompare(b.info.fullName));
  }

  private findEntry(fullName: string): { key: string; entry: CachedGitHubRepository } | null {
    const key = fullName.trim().toLowerCase();
    const entry = this.cache.repositories[key];
    return entry ? { key, entry } : null;
  }

  async getRepositoryDetail(fullName: string): Promise<GitHubRepositoryDetail> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先从 GitHub 仓库列表中添加它。');
    }
    return detailFromCache(found.entry, { fromCache: true });
  }

  async addRepository(fullName: string): Promise<GitHubRepositoryDetail> {
    await this.ensureCache();
    const requested = normalizeFullName(fullName);
    const client = await this.getClient();
    const info = await client.getRepository(requested);
    const key = info.fullName.toLowerCase();
    let entry = this.cache.repositories[key];
    if (!entry) {
      entry = {
        info,
        addedAt: this.now().toISOString(),
        lastSyncAt: null,
        lastAttemptAt: null,
        lastError: null,
        historyMonths: 2,
        etags: {},
        releases: [],
        tags: [],
        branches: [],
        commits: [],
        pullRequests: [],
        commitDetails: {},
      };
      this.cache.repositories[key] = entry;
    } else {
      entry.info = info;
    }
    await this.saveCache();
    try {
      return await this.refreshRepository(info.fullName);
    } catch (error) {
      const appError = toAppError(error);
      entry.lastError = appError.message;
      await this.saveCache().catch(() => undefined);
      return detailFromCache(entry, { fromCache: true, warning: appError.message });
    }
  }

  async removeRepository(fullName: string): Promise<boolean> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) return false;
    delete this.cache.repositories[found.key];
    await this.saveCache();
    return true;
  }

  async refreshRepository(fullName: string): Promise<GitHubRepositoryDetail> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先添加该仓库。');
    }
    const { entry } = found;
    let client: GitHubClient;
    try {
      client = await this.getClient();
    } catch (error) {
      return detailFromCache(entry, { fromCache: true, warning: toAppError(error).message });
    }

    const warnings: string[] = [];
    const nowIso = this.now().toISOString();
    let info = entry.info;
    try {
      info = await client.getRepository(entry.info.fullName);
      entry.info = info;
    } catch (error) {
      warnings.push(`仓库概要：${toAppError(error).message}`);
    }

    const applyList = async <T>(
      etagKey: string,
      label: string,
      load: (etag: string | undefined) => Promise<{ items: T[]; etag: string | null; notModified: boolean }>,
      apply: (items: T[], etag: string | null) => void,
    ) => {
      try {
        const result = await load(entry.etags[etagKey]);
        if (!result.notModified) {
          apply(result.items, result.etag);
        }
      } catch (error) {
        warnings.push(`${label}：${toAppError(error).message}`);
      }
    };

    let commitsOk = false;
    const lastSync = entry.lastSyncAt ? Date.parse(entry.lastSyncAt) : Number.NaN;
    const since = Number.isFinite(lastSync)
      ? new Date(lastSync - 60_000).toISOString()
      : new Date(this.now().getTime() - 60 * 24 * 60 * 60 * 1000).toISOString();
    await Promise.all([
      applyList(
        'releases',
        'Release',
        (etag) => client.listReleases(info.fullName, etag),
        (items, etag) => {
          entry.releases = items;
          if (etag) entry.etags.releases = etag;
        },
      ),
      applyList(
        'tags',
        'Tag',
        (etag) => client.listTags(info.fullName, etag),
        (items, etag) => {
          entry.tags = items;
          if (etag) entry.etags.tags = etag;
        },
      ),
      applyList(
        'branches',
        'Branch',
        (etag) => client.listBranches(info.fullName, etag),
        (items, etag) => {
          entry.branches = items;
          if (etag) entry.etags.branches = etag;
        },
      ),
      applyList(
        'pulls',
        'Pull Request',
        (etag) => client.listPulls(info.fullName, etag),
        (items, etag) => {
          entry.pullRequests = items;
          if (etag) entry.etags.pulls = etag;
        },
      ),
      (async () => {
        try {
          const result = await client.listCommits(info.fullName, { since, etag: entry.etags.commits });
          if (!result.notModified) {
            const merged = new Map(entry.commits.map((commit) => [commit.sha, commit]));
            for (const commit of result.items) merged.set(commit.sha, commit);
            entry.commits = [...merged.values()].sort((a, b) =>
              (b.committedAt ?? b.authoredAt ?? '').localeCompare(a.committedAt ?? a.authoredAt ?? ''),
            );
            if (result.etag) entry.etags.commits = result.etag;
          }
          commitsOk = true;
        } catch (error) {
          warnings.push(`Commit：${toAppError(error).message}`);
        }
      })(),
    ]);

    let branchCommitsOk = true;
    try {
      branchCommitsOk = await this.fetchBranchCommits(client, entry, since, warnings);
    } catch (error) {
      branchCommitsOk = false;
      warnings.push(`分支历史：${toAppError(error).message}`);
    }

    entry.lastAttemptAt = nowIso;
    entry.lastError = warnings.length > 0 ? warnings.join('; ') : null;
    if (commitsOk && branchCommitsOk) entry.lastSyncAt = nowIso;
    let warning = warnings.length > 0 ? warnings.join('；') : undefined;
    try {
      await this.saveCache();
    } catch (error) {
      warnings.push(toAppError(error).message);
      warning = warnings.join('；');
    }
    return detailFromCache(entry, { fromCache: warnings.length > 0, ...(warning ? { warning } : {}) });
  }

  async getRepositoryGraph(fullName: string): Promise<GitHubRepositoryGraph> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先添加该仓库。');
    }
    return this.buildGraphForEntry(found.entry, found.entry.historyMonths ?? 2);
  }

  async loadRepositoryHistory(fullName: string, months: number): Promise<GitHubRepositoryGraph> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先添加该仓库。');
    }
    const normalizedMonths = Math.min(60, Math.max(1, Math.round(months)));
    const client = await this.getClient();
    const since = new Date(this.now().getTime() - normalizedMonths * 30 * 24 * 60 * 60 * 1000).toISOString();
    const result = await client.listCommits(found.entry.info.fullName, { since });
    const merged = new Map(found.entry.commits.map((commit) => [commit.sha, commit]));
    for (const commit of result.items) merged.set(commit.sha, commit);
    found.entry.commits = [...merged.values()].sort((a, b) =>
      (b.committedAt ?? b.authoredAt ?? '').localeCompare(a.committedAt ?? a.authoredAt ?? ''),
    );
    await this.fetchBranchCommits(client, found.entry, since, []);
    found.entry.historyMonths = normalizedMonths;
    found.entry.lastAttemptAt = this.now().toISOString();
    await this.saveCache();
    return this.buildGraphForEntry(found.entry, normalizedMonths);
  }

  /**
   * Fetch history for remote branches whose head is not yet in the default-branch cache.
   * This keeps local-only/both classification faithful for active non-default branches
   * without downloading commit history for every branch on every refresh.
   */
  private async fetchBranchCommits(
    client: GitHubClient,
    entry: CachedGitHubRepository,
    since: string,
    warnings: string[],
  ): Promise<boolean> {
    const known = new Set(entry.commits.map((commit) => commit.sha));
    const branches = entry.branches
      .filter((branch) => branch.name !== entry.info.defaultBranch && branch.commitSha && !known.has(branch.commitSha))
      .slice(0, 10);
    if (branches.length === 0) return true;
    let ok = true;
    const results = await Promise.all(
      branches.map(async (branch) => {
        try {
          return await client.listCommits(entry.info.fullName, { since, sha: branch.name });
        } catch (error) {
          ok = false;
          warnings.push(`分支 ${branch.name}：${toAppError(error).message}`);
          return null;
        }
      }),
    );
    const merged = new Map(entry.commits.map((commit) => [commit.sha, commit]));
    for (const result of results) {
      if (!result) continue;
      for (const commit of result.items) merged.set(commit.sha, commit);
    }
    entry.commits = [...merged.values()].sort((a, b) =>
      (b.committedAt ?? b.authoredAt ?? '').localeCompare(a.committedAt ?? a.authoredAt ?? ''),
    );
    return ok;
  }

  private async resolveLocalRepositories(fullName: string): Promise<{ repositories: GitHubLocalRepository[]; manual: boolean }> {
    if (!this.localProvider) return { repositories: [], manual: false };
    let all: GitHubLocalRepository[] = [];
    try {
      all = await this.localProvider.listRepositories();
    } catch {
      return { repositories: [], manual: false };
    }
    const manualIds = this.cache.manualAssociations[fullName.toLowerCase()];
    if (Array.isArray(manualIds)) {
      return { repositories: all.filter((repo) => manualIds.includes(repo.id)), manual: true };
    }
    return {
      repositories: all.filter((repo) =>
        repo.githubRepositories.some((remote) => remote.toLowerCase() === fullName.toLowerCase()),
      ),
      manual: false,
    };
  }

  private async buildGraphForEntry(
    entry: CachedGitHubRepository,
    months: number,
  ): Promise<GitHubRepositoryGraph> {
    const detail = detailFromCache(entry, { fromCache: true });
    const { repositories, manual } = await this.resolveLocalRepositories(entry.info.fullName);
    const localCommits: GitHubLocalCommit[] = [];
    const localWarnings: string[] = [];
    if (this.localProvider) {
      const since = new Date(this.now().getTime() - months * 30 * 24 * 60 * 60 * 1000).toISOString();
      for (const repository of repositories) {
        try {
          localCommits.push(...(await this.localProvider.readCommits(repository, since)));
        } catch (error) {
          localWarnings.push(toAppError(error).message);
        }
      }
    }
    const graph = buildGitHubGraph(detail, months, this.now().toISOString(), { commits: localCommits });
    return {
      ...graph,
      localRepositories: repositories,
      associationManual: manual,
      localWarnings,
    };
  }

  async listLocalRepositories(): Promise<GitHubLocalRepository[]> {
    if (!this.localProvider) return [];
    try {
      return await this.localProvider.listRepositories();
    } catch {
      return [];
    }
  }

  async setLocalAssociations(fullName: string, repoIds: string[]): Promise<GitHubRepositoryGraph> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先添加该仓库。');
    }
    const all = await this.listLocalRepositories();
    const available = new Set(all.map((repo) => repo.id));
    const valid = [...new Set(repoIds.filter((id) => available.has(id)))];
    this.cache.manualAssociations[found.entry.info.fullName.toLowerCase()] = valid;
    await this.saveCache();
    return this.buildGraphForEntry(found.entry, found.entry.historyMonths ?? 2);
  }

  async getAssociatedLocalRepositories(fullName: string): Promise<GitHubLocalRepository[]> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先添加该仓库。');
    }
    return (await this.resolveLocalRepositories(found.entry.info.fullName)).repositories;
  }

  async getCommitDetail(fullName: string, sha: string): Promise<GitHubCommitDetail> {
    await this.ensureCache();
    const found = this.findEntry(normalizeFullName(fullName));
    if (!found) {
      throw new AppError('GITHUB_REPO_NOT_ADDED', '该仓库尚未添加到 GitHub 项目列表。', fullName, '请先添加该仓库。');
    }
    if (!/^[0-9a-fA-F]{7,40}$/.test(sha)) {
      throw new AppError('INVALID_GITHUB_COMMIT_SHA', 'Commit SHA 格式不正确。');
    }
    const key = sha.toLowerCase();
    const cached = found.entry.commitDetails[key];
    try {
      const client = await this.getClient();
      const fresh = await client.getCommitDetail(found.entry.info.fullName, sha);
      found.entry.commitDetails[key] = { ...fresh, fromCache: false };
      await this.saveCache();
      return { ...fresh, fromCache: false };
    } catch (error) {
      const appError = toAppError(error);
      if (cached) return { ...cached, fromCache: true, warning: appError.message };
      throw appError;
    }
  }

  async getSyncPreferences(): Promise<GitHubSyncPreferences> {
    await this.ensureCache();
    return { autoFetchEnabled: this.cache.autoFetchEnabled === true };
  }

  async setSyncPreferences(enabled: boolean): Promise<GitHubSyncPreferences> {
    await this.ensureCache();
    this.cache.autoFetchEnabled = Boolean(enabled);
    await this.saveCache();
    return { autoFetchEnabled: this.cache.autoFetchEnabled };
  }

  /** Schedules only remote-ref fetches; Pull/Push/Merge remain manual. */
  async getAutoFetchRepositories(): Promise<GitHubLocalRepository[]> {
    await this.ensureCache();
    if (this.cache.autoFetchEnabled !== true) return [];
    const unique = new Map<string, GitHubLocalRepository>();
    for (const entry of Object.values(this.cache.repositories)) {
      const { repositories } = await this.resolveLocalRepositories(entry.info.fullName);
      for (const repository of repositories) unique.set(repository.id, repository);
    }
    return [...unique.values()];
  }
}
