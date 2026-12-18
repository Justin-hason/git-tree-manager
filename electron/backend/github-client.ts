import type {
  GitHubAccount,
  GitHubBranch,
  GitHubCommit,
  GitHubCommitDetail,
  GitHubPullRequest,
  GitHubRelease,
  GitHubRepoSummary,
  GitHubTag,
} from '../../src/shared/types';
import { AppError } from './errors';

export type GitHubFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface GitHubPageResult<T> {
  items: T[];
  etag: string | null;
  notModified: boolean;
}

interface GitHubRequestResult<T> {
  data: T;
  etag: string | null;
  notModified: boolean;
  next: string | null;
}

interface GitHubErrorPayload {
  message?: string;
  documentation_url?: string;
}

const API_BASE = 'https://api.github.com';
const PAGE_SIZE = 100;
const MAX_RETRIES = 1;

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

function repoPath(fullName: string): string {
  return `/repos/${fullName.split('/').map(encodeURIComponent).join('/')}`;
}

export class GitHubClient {
  constructor(
    private readonly token: string | null,
    private readonly fetchImpl: GitHubFetch,
    private readonly apiBase = API_BASE,
  ) {}

  private headers(etag?: string | null): Record<string, string> {
    return {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'GitTree',
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...(etag ? { 'If-None-Match': etag } : {}),
    };
  }

  private async send(url: string, etag?: string | null): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        const response = await this.fetchImpl(url, { method: 'GET', headers: this.headers(etag), signal: controller.signal });
        if (response.status >= 500 && attempt < MAX_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }
        return response;
      } catch (error) {
        lastError = error;
        if (attempt < MAX_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          continue;
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw new AppError(
      'GITHUB_NETWORK_ERROR',
      '无法连接 GitHub，请检查网络或代理设置后重试。',
      lastError instanceof Error ? lastError.message : String(lastError),
      '已缓存的仓库信息仍可离线查看；网络恢复后点击刷新。',
    );
  }

  private async request<T>(url: string, etag?: string | null): Promise<GitHubRequestResult<T>> {
    const response = await this.send(url, etag);
    if (response.status === 304) {
      return { data: undefined as T, etag: response.headers.get('etag') ?? etag ?? null, notModified: true, next: null };
    }
    if (!response.ok) {
      let payload: GitHubErrorPayload = {};
      try {
        payload = (await response.json()) as GitHubErrorPayload;
      } catch {
        // Keep the status-based error when the response is not JSON.
      }
      const remaining = response.headers.get('x-ratelimit-remaining');
      const reset = Number(response.headers.get('x-ratelimit-reset'));
      const resetText = Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toLocaleTimeString() : '';
      if (response.status === 401) {
        throw new AppError('GITHUB_AUTH_FAILED', 'GitHub 授权失败，Personal Access Token 无效或已过期。', payload.message, '请在 GitHub 重新生成 Token，并在设置中重新连接。');
      }
      if (response.status === 403 && remaining === '0') {
        throw new AppError(
          'GITHUB_RATE_LIMITED',
          'GitHub API 请求已达到速率限制。',
          resetText ? `限额重置时间约为 ${resetText}。` : payload.message,
          '稍后重试；已缓存的数据仍可离线查看。',
        );
      }
      if (response.status === 404) {
        throw new AppError('GITHUB_NOT_FOUND', '找不到对应的 GitHub 仓库或资源。', payload.message, '请确认仓库名称以及 Token 是否有权访问该仓库。');
      }
      if (response.status === 422) {
        throw new AppError('GITHUB_VALIDATION_FAILED', 'GitHub 拒绝了请求参数。', payload.message, '请检查仓库名称后重试。');
      }
      throw new AppError(
        'GITHUB_API_FAILED',
        `GitHub API 请求失败（HTTP ${response.status}）。`,
        payload.message,
        '请稍后重试；如果持续失败，请检查网络或 Token 权限。',
      );
    }
    const data = (await response.json()) as T;
    return {
      data,
      etag: response.headers.get('etag'),
      notModified: false,
      next: parseNextLink(response.headers.get('link')),
    };
  }

  private url(path: string, params?: Record<string, string | undefined>): string {
    const full = path.startsWith('http') ? path : `${this.apiBase}${path}`;
    const url = new URL(full);
    for (const [key, value] of Object.entries(params ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    return url.toString();
  }

  private async pages<T>(
    path: string,
    params: Record<string, string | undefined>,
    options: { etag?: string | null; maxPages?: number } = {},
  ): Promise<GitHubPageResult<T>> {
    const first = await this.request<T[]>(this.url(path, { per_page: String(PAGE_SIZE), ...params }), options.etag);
    if (first.notModified) return { items: [], etag: first.etag, notModified: true };
    const items = [...first.data];
    let next = first.next;
    let pages = 1;
    const maxPages = options.maxPages ?? 10;
    while (next && pages < maxPages) {
      const page = await this.request<T[]>(next);
      items.push(...page.data);
      next = page.next;
      pages += 1;
    }
    return { items, etag: first.etag, notModified: false };
  }

  async getAuthenticatedUser(): Promise<GitHubAccount> {
    const { data } = await this.request<{
      login: string;
      name: string | null;
      avatar_url: string | null;
      html_url: string;
    }>(this.url('/user'));
    return {
      login: data.login,
      name: data.name ?? null,
      avatarUrl: data.avatar_url ?? null,
      htmlUrl: data.html_url,
    };
  }

  async listAccessibleRepositories(etag?: string | null): Promise<GitHubPageResult<GitHubRepoSummary>> {
    const result = await this.pages<Record<string, unknown>>(
      '/user/repos',
      { sort: 'updated', affiliation: 'owner,collaborator,organization_member' },
      { etag, maxPages: 10 },
    );
    return {
      ...result,
      items: result.items.map((raw) => mapRepository(raw)),
    };
  }

  async getRepository(fullName: string): Promise<GitHubRepoSummary> {
    const { data } = await this.request<Record<string, unknown>>(this.url(repoPath(fullName)));
    return mapRepository(data);
  }

  async listReleases(fullName: string, etag?: string | null): Promise<GitHubPageResult<GitHubRelease>> {
    const result = await this.pages<Record<string, unknown>>(`${repoPath(fullName)}/releases`, {}, { etag, maxPages: 10 });
    return {
      ...result,
      items: result.items.filter((raw) => !raw.draft).map((raw) => mapRelease(raw)),
    };
  }

  async listTags(fullName: string, etag?: string | null): Promise<GitHubPageResult<GitHubTag>> {
    const result = await this.pages<Record<string, unknown>>(`${repoPath(fullName)}/tags`, {}, { etag, maxPages: 10 });
    return {
      ...result,
      items: result.items.map((raw) => ({
        name: String(raw.name ?? ''),
        commitSha: String((raw.commit as { sha?: unknown } | undefined)?.sha ?? ''),
      })),
    };
  }

  async listBranches(fullName: string, etag?: string | null): Promise<GitHubPageResult<GitHubBranch>> {
    const result = await this.pages<Record<string, unknown>>(`${repoPath(fullName)}/branches`, {}, { etag, maxPages: 10 });
    return {
      ...result,
      items: result.items.map((raw) => ({
        name: String(raw.name ?? ''),
        commitSha: String((raw.commit as { sha?: unknown } | undefined)?.sha ?? ''),
        protected: Boolean(raw.protected),
      })),
    };
  }

  async listPulls(fullName: string, etag?: string | null): Promise<GitHubPageResult<GitHubPullRequest>> {
    const result = await this.pages<Record<string, unknown>>(
      `${repoPath(fullName)}/pulls`,
      { state: 'all', sort: 'updated', direction: 'desc' },
      { etag, maxPages: 10 },
    );
    return {
      ...result,
      items: result.items.map((raw) => ({
        number: Number(raw.number ?? 0),
        title: String(raw.title ?? ''),
        state: String(raw.state ?? ''),
        merged: Boolean(raw.merged_at || raw.merged),
        draft: Boolean(raw.draft),
        authorLogin: (raw.user as { login?: unknown } | null | undefined)?.login
          ? String((raw.user as { login: unknown }).login)
          : null,
        createdAt: String(raw.created_at ?? ''),
        updatedAt: String(raw.updated_at ?? ''),
        mergedAt: raw.merged_at ? String(raw.merged_at) : null,
        headRef: String((raw.head as { ref?: unknown } | undefined)?.ref ?? ''),
        baseRef: String((raw.base as { ref?: unknown } | undefined)?.ref ?? ''),
        mergeCommitSha: raw.merge_commit_sha ? String(raw.merge_commit_sha) : null,
        htmlUrl: String(raw.html_url ?? ''),
      })),
    };
  }

  async listCommits(
    fullName: string,
    options: { since?: string; sha?: string; etag?: string | null } = {},
  ): Promise<GitHubPageResult<GitHubCommit>> {
    const result = await this.pages<Record<string, unknown>>(
      `${repoPath(fullName)}/commits`,
      { since: options.since, sha: options.sha },
      { etag: options.etag, maxPages: 20 },
    );
    return {
      ...result,
      items: result.items.map((raw) => {
        const commit = (raw.commit as Record<string, unknown> | undefined) ?? {};
        const author = (commit.author as Record<string, unknown> | undefined) ?? {};
        const committer = (commit.committer as Record<string, unknown> | undefined) ?? {};
        return {
          sha: String(raw.sha ?? ''),
          message: String(commit.message ?? ''),
          authorLogin: (raw.author as { login?: unknown } | null | undefined)?.login
            ? String((raw.author as { login: unknown }).login)
            : null,
          authorName: author.name ? String(author.name) : null,
          authoredAt: author.date ? String(author.date) : null,
          committedAt: committer.date ? String(committer.date) : null,
          htmlUrl: String(raw.html_url ?? ''),
          parents: Array.isArray(raw.parents)
            ? raw.parents.map((parent) => String((parent as { sha?: unknown }).sha ?? '')).filter(Boolean)
            : [],
        };
      }),
    };
  }

  async getCommitDetail(fullName: string, sha: string): Promise<GitHubCommitDetail> {
    const { data } = await this.request<Record<string, unknown>>(
      this.url(`${repoPath(fullName)}/commits/${encodeURIComponent(sha)}`),
    );
    const commit = (data.commit as Record<string, unknown> | undefined) ?? {};
    const author = (commit.author as Record<string, unknown> | undefined) ?? {};
    const committer = (commit.committer as Record<string, unknown> | undefined) ?? {};
    const stats = (data.stats as Record<string, unknown> | undefined) ?? {};
    const rawFiles = Array.isArray(data.files) ? data.files : [];
    return {
      sha: String(data.sha ?? sha),
      message: String(commit.message ?? ''),
      authorLogin: (data.author as { login?: unknown } | null | undefined)?.login
        ? String((data.author as { login: unknown }).login)
        : null,
      authorName: author.name ? String(author.name) : null,
      authoredAt: author.date ? String(author.date) : null,
      committedAt: committer.date ? String(committer.date) : null,
      htmlUrl: String(data.html_url ?? ''),
      parents: Array.isArray(data.parents)
        ? data.parents.map((parent) => String((parent as { sha?: unknown }).sha ?? '')).filter(Boolean)
        : [],
      stats: {
        additions: Number(stats.additions ?? 0),
        deletions: Number(stats.deletions ?? 0),
        total: Number(stats.total ?? 0),
      },
      files: rawFiles.map((file) => {
        const raw = file as Record<string, unknown>;
        return {
          filename: String(raw.filename ?? ''),
          previousFilename: raw.previous_filename ? String(raw.previous_filename) : null,
          status: String(raw.status ?? 'modified'),
          additions: Number(raw.additions ?? 0),
          deletions: Number(raw.deletions ?? 0),
          changes: Number(raw.changes ?? 0),
          patch: raw.patch == null ? null : String(raw.patch),
        };
      }),
    };
  }
}

function mapRepository(raw: Record<string, unknown>): GitHubRepoSummary {
  const owner = (raw.owner as Record<string, unknown> | undefined) ?? {};
  return {
    id: Number(raw.id ?? 0),
    fullName: String(raw.full_name ?? ''),
    owner: String(owner.login ?? ''),
    name: String(raw.name ?? ''),
    description: raw.description == null ? null : String(raw.description),
    defaultBranch: String(raw.default_branch ?? 'main'),
    stars: Number(raw.stargazers_count ?? 0),
    forks: Number(raw.forks_count ?? 0),
    pushedAt: raw.pushed_at ? String(raw.pushed_at) : null,
    updatedAt: raw.updated_at ? String(raw.updated_at) : null,
    language: raw.language == null ? null : String(raw.language),
    htmlUrl: String(raw.html_url ?? ''),
    private: Boolean(raw.private),
  };
}

function mapRelease(raw: Record<string, unknown>): GitHubRelease {
  return {
    id: Number(raw.id ?? 0),
    tagName: String(raw.tag_name ?? ''),
    name: raw.name == null ? null : String(raw.name),
    body: raw.body == null ? null : String(raw.body),
    draft: Boolean(raw.draft),
    prerelease: Boolean(raw.prerelease),
    createdAt: String(raw.created_at ?? ''),
    publishedAt: raw.published_at ? String(raw.published_at) : null,
    targetCommitish: String(raw.target_commitish ?? ''),
    htmlUrl: String(raw.html_url ?? ''),
    authorLogin: (raw.author as { login?: unknown } | null | undefined)?.login
      ? String((raw.author as { login: unknown }).login)
      : null,
  };
}
