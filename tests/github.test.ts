import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AppError } from '../electron/backend/errors';
import { GitHubClient, type GitHubFetch } from '../electron/backend/github-client';
import { GitHubService } from '../electron/backend/github-service';
import { buildGitHubGraph } from '../electron/backend/github-graph';
import { computeGraphLayout } from '../src/lib/graph-layout';
import { parseGitHubRemoteUrl } from '../electron/backend/github-local';
import { parseIpcArgs } from '../electron/backend/ipc-schemas';
import {
  createSafeStorageVault,
  type GitHubTokenVault,
  type SafeStorageLike,
} from '../electron/backend/github-vault';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

class MemoryVault implements GitHubTokenVault {
  token: string | null = null;
  isAvailable(): boolean {
    return true;
  }
  async load(): Promise<string | null> {
    return this.token;
  }
  async save(token: string): Promise<void> {
    this.token = token;
  }
  async clear(): Promise<void> {
    this.token = null;
  }
}

interface CallRecord {
  url: string;
  headers: Record<string, string>;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function expectCode(code: string) {
  return (error: unknown) => error instanceof AppError && error.code === code;
}

const repoRaw = {
  id: 1,
  full_name: 'octo/demo',
  owner: { login: 'octo' },
  name: 'demo',
  description: 'Demo repository',
  default_branch: 'main',
  stargazers_count: 12,
  forks_count: 3,
  pushed_at: '2026-12-17T10:00:00Z',
  updated_at: '2026-12-17T10:00:00Z',
  language: 'TypeScript',
  html_url: 'https://github.com/octo/demo',
  private: false,
};

function repositoryPayloads() {
  return {
    releases: [
      {
        id: 10,
        tag_name: 'v1.0.0',
        name: 'First release',
        body: 'Initial features',
        draft: false,
        prerelease: false,
        created_at: '2026-12-10T10:00:00Z',
        published_at: '2026-12-10T10:00:00Z',
        target_commitish: 'main',
        html_url: 'https://github.com/octo/demo/releases/tag/v1.0.0',
        author: { login: 'octo' },
      },
    ],
    tags: [{ name: 'v1.0.0', commit: { sha: 'sha-1' } }],
    branches: [{ name: 'main', commit: { sha: 'sha-1' }, protected: true }],
    pulls: [
      {
        number: 4,
        title: 'Add graph',
        state: 'closed',
        merged_at: '2026-12-09T10:00:00Z',
        draft: false,
        user: { login: 'octo' },
        created_at: '2026-12-08T10:00:00Z',
        updated_at: '2026-12-09T10:00:00Z',
        head: { ref: 'feature/graph' },
        base: { ref: 'main' },
        merge_commit_sha: 'sha-2',
        html_url: 'https://github.com/octo/demo/pull/4',
      },
    ],
    commits: [
      {
        sha: 'sha-1',
        html_url: 'https://github.com/octo/demo/commit/sha-1',
        commit: {
          message: 'Initial commit',
          author: { name: 'Octo', date: '2026-12-01T10:00:00Z' },
          committer: { date: '2026-12-01T10:00:00Z' },
        },
        author: { login: 'octo' },
        parents: [],
      },
    ],
  };
}

function createMockFetch(options: { fail?: boolean } = {}) {
  const calls: CallRecord[] = [];
  const payloads = repositoryPayloads();
  const fetchImpl: GitHubFetch = async (url, init) => {
    if (options.fail) throw new Error('network offline');
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    const parsed = new URL(url);
    const pathname = parsed.pathname;
    if (pathname === '/user') {
      return jsonResponse({ login: 'octo', name: 'Octo Cat', avatar_url: 'https://example.invalid/avatar.png', html_url: 'https://github.com/octo' });
    }
    if (pathname === '/user/repos') {
      return jsonResponse([repoRaw], 200, { etag: 'repos-etag' });
    }
    if (pathname === '/repos/octo/demo') {
      return jsonResponse(repoRaw);
    }
    if (pathname === '/repos/octo/demo/releases') {
      if (headers['If-None-Match'] === 'releases-etag') return jsonResponse(null, 304, { etag: 'releases-etag' });
      return jsonResponse(payloads.releases, 200, { etag: 'releases-etag' });
    }
    if (pathname === '/repos/octo/demo/tags') return jsonResponse(payloads.tags, 200, { etag: 'tags-etag' });
    if (pathname === '/repos/octo/demo/branches') return jsonResponse(payloads.branches, 200, { etag: 'branches-etag' });
    if (pathname === '/repos/octo/demo/pulls') return jsonResponse(payloads.pulls, 200, { etag: 'pulls-etag' });
    if (pathname === '/repos/octo/demo/commits') return jsonResponse(payloads.commits, 200, { etag: 'commits-etag' });
    if (pathname === '/repos/octo/demo/commits/abcdef1') {
      return jsonResponse({
        sha: 'abcdef1',
        html_url: 'https://github.com/octo/demo/commit/sha-1',
        commit: {
          message: 'Initial commit',
          author: { name: 'Octo', date: '2026-12-01T10:00:00Z' },
          committer: { date: '2026-12-01T10:00:00Z' },
        },
        author: { login: 'octo' },
        parents: [],
        stats: { additions: 3, deletions: 1, total: 4 },
        files: [
          {
            filename: 'README.md',
            status: 'modified',
            additions: 3,
            deletions: 1,
            changes: 4,
            patch: '@@ -1 +1 @@\n-old\n+new',
          },
        ],
      });
    }
    return jsonResponse({ message: 'not found' }, 404);
  };
  return { fetchImpl, calls };
}

test('GitHub client paginates, authenticates and maps responses', async () => {
  const calls: CallRecord[] = [];
  const fetchImpl: GitHubFetch = async (url, init) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    const parsed = new URL(url);
    if (parsed.pathname === '/repos/octo/demo/tags') {
      if (parsed.searchParams.get('page') === '2') return jsonResponse([{ name: 'v2.0.0', commit: { sha: 'sha-2' } }]);
      return jsonResponse([{ name: 'v1.0.0', commit: { sha: 'sha-1' } }], 200, {
        etag: 'etag-1',
        link: '<https://api.github.com/repos/octo/demo/tags?per_page=100&page=2>; rel="next"',
      });
    }
    return jsonResponse({ message: 'not found' }, 404);
  };
  const client = new GitHubClient('secret-token', fetchImpl);
  const result = await client.listTags('octo/demo');
  assert.equal(result.notModified, false);
  assert.equal(result.etag, 'etag-1');
  assert.deepEqual(result.items.map((tag) => tag.name), ['v1.0.0', 'v2.0.0']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers.Authorization, 'Bearer secret-token');
});

test('GitHub client maps auth, rate limit and not-found errors without exposing tokens', async () => {
  const unauthorized = new GitHubClient('secret-token', async () => jsonResponse({ message: 'Bad credentials' }, 401));
  await assert.rejects(unauthorized.getAuthenticatedUser(), expectCode('GITHUB_AUTH_FAILED'));
  const rateLimited = new GitHubClient(
    'secret-token',
    async () => jsonResponse({ message: 'API rate limit exceeded' }, 403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1790000000' }),
  );
  await assert.rejects(rateLimited.getAuthenticatedUser(), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'GITHUB_RATE_LIMITED');
    assert.equal(`${error.message}${error.detail ?? ''}`.includes('secret-token'), false);
    return true;
  });
  const missing = new GitHubClient('secret-token', async () => jsonResponse({ message: 'Not Found' }, 404));
  await assert.rejects(missing.getRepository('octo/missing'), expectCode('GITHUB_NOT_FOUND'));
});

test('safe storage vault encrypts, loads and clears the PAT without plaintext on disk', async () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(projectRoot), '.gittree-github-vault-test-'));
  const fakeStorage: SafeStorageLike = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`encrypted:${Buffer.from(plain).toString('base64')}`),
    decryptString: (encrypted) => {
      const raw = encrypted.toString();
      return Buffer.from(raw.slice('encrypted:'.length), 'base64').toString();
    },
  };
  try {
    const vault = createSafeStorageVault(dir, fakeStorage);
    await vault.save('ghp_test_token');
    const tokenFile = fs.readFileSync(path.join(dir, 'github-token.bin'), 'utf8');
    assert.equal(tokenFile.includes('ghp_test_token'), false);
    assert.equal(await vault.load(), 'ghp_test_token');
    await vault.clear();
    assert.equal(await vault.load(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GitHubService validates PAT, caches repositories and preserves data when offline', async () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(projectRoot), '.gittree-github-service-test-'));
  const vault = new MemoryVault();
  const mock = createMockFetch();
  const service = new GitHubService({ dataDir: dir, vault, fetchImpl: mock.fetchImpl });
  try {
    assert.equal((await service.status()).connected, false);
    const status = await service.connect('ghp_test_token');
    assert.equal(status.connected, true);
    assert.equal(status.account?.login, 'octo');

    const accessible = await service.listAccessibleRepositories();
    assert.equal(accessible.repositories.length, 1);
    assert.equal(accessible.fromCache, false);
    assert.equal(accessible.repositories[0].fullName, 'octo/demo');

    const detail = await service.addRepository('octo/demo');
    assert.equal(detail.info.fullName, 'octo/demo');
    assert.equal(detail.releases.length, 1);
    assert.equal(detail.tags.length, 1);
    assert.equal(detail.branches.length, 1);
    assert.equal(detail.pullRequests.length, 1);
    assert.equal(detail.commits.length, 1);
    assert.ok(detail.lastSyncAt);
    assert.deepEqual((await service.addedRepositories()).map((repo) => repo.info.fullName), ['octo/demo']);
    const graph = await service.getRepositoryGraph('octo/demo');
    assert.ok(graph.nodes.some((node) => node.id === 'commit:sha-1'));
    assert.ok(graph.nodes.some((node) => node.id === 'release:10'));
    const history = await service.loadRepositoryHistory('octo/demo', 6);
    assert.equal(history.historyMonths, 6);
    const commitDetail = await service.getCommitDetail('octo/demo', 'abcdef1');
    assert.equal(commitDetail.fromCache, false);
    assert.equal(commitDetail.files.length, 1);
    assert.equal(commitDetail.files[0].filename, 'README.md');
    assert.match(commitDetail.files[0].patch ?? '', /\+new/);

    const offline = new GitHubService({ dataDir: dir, vault, fetchImpl: async () => { throw new Error('offline'); } });
    const cached = await offline.getRepositoryDetail('octo/demo');
    assert.equal(cached.fromCache, true);
    assert.equal(cached.releases.length, 1);
    const refreshed = await offline.refreshRepository('octo/demo');
    assert.equal(refreshed.fromCache, true);
    assert.ok(refreshed.warning);
    assert.equal(refreshed.releases.length, 1);
    const cachedCommit = await offline.getCommitDetail('octo/demo', 'abcdef1');
    assert.equal(cachedCommit.fromCache, true);
    assert.ok(cachedCommit.warning);
    assert.equal(cachedCommit.files.length, 1);

    const cacheRaw = fs.readFileSync(path.join(dir, 'github-cache.json'), 'utf8');
    assert.equal(cacheRaw.includes('ghp_test_token'), false);
    assert.equal((await service.disconnect()).connected, false);
    assert.equal(await vault.load(), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('GitHubService refreshes incrementally with conditional headers and cached commits', async () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(projectRoot), '.gittree-github-refresh-test-'));
  const vault = new MemoryVault();
  const mock = createMockFetch();
  let now = new Date('2026-12-18T12:00:00.000Z');
  const service = new GitHubService({ dataDir: dir, vault, fetchImpl: mock.fetchImpl, now: () => now });
  try {
    await service.connect('ghp_test_token');
    await service.addRepository('octo/demo');
    const before = mock.calls.length;
    now = new Date('2026-12-18T12:10:00.000Z');
    const refreshed = await service.refreshRepository('octo/demo');
    const newCalls = mock.calls.slice(before);
    assert.equal(refreshed.releases.length, 1);
    assert.ok(newCalls.some((call) => call.url.includes('/releases') && call.headers['If-None-Match'] === 'releases-etag'));
    assert.ok(newCalls.some((call) => call.url.includes('/commits') && call.url.includes('since=')));
    assert.equal(mock.calls.filter((call) => call.url.endsWith('/releases') || call.url.includes('/releases?')).length >= 2, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('version graph builder merges topology, tags/releases, branches, PRs and time range', () => {
  const commit = (sha: string, date: string, parents: string[], message = sha) => ({
    sha,
    message,
    authorLogin: 'octo',
    authorName: 'Octo',
    authoredAt: date,
    committedAt: date,
    htmlUrl: `https://github.com/octo/demo/commit/${sha}`,
    parents,
  });
  const graphDetail = {
    info: {
      id: 1,
      fullName: 'octo/demo',
      owner: 'octo',
      name: 'demo',
      description: 'Demo',
      defaultBranch: 'main',
      stars: 1,
      forks: 0,
      pushedAt: '2026-12-18T10:00:00Z',
      updatedAt: '2026-12-18T10:00:00Z',
      language: 'TypeScript',
      htmlUrl: 'https://github.com/octo/demo',
      private: false,
    },
    addedAt: '2026-12-18T10:00:00Z',
    lastSyncAt: '2026-12-18T10:00:00Z',
    fromCache: true,
    releases: [
      { id: 1, tagName: 'v1.0.0', name: 'v1.0.0', body: 'first', draft: false, prerelease: false, createdAt: '2026-12-01T00:00:00Z', publishedAt: '2026-12-01T00:00:00Z', targetCommitish: 'main', htmlUrl: '', authorLogin: 'octo' },
      { id: 2, tagName: 'v2.0.0', name: 'v2.0.0', body: 'second', draft: false, prerelease: false, createdAt: '2026-12-15T00:00:00Z', publishedAt: '2026-12-15T00:00:00Z', targetCommitish: 'main', htmlUrl: '', authorLogin: 'octo' },
      { id: 3, tagName: 'v0.1.0', name: 'v0.1.0', body: 'old', draft: false, prerelease: false, createdAt: '2026-08-15T00:00:00Z', publishedAt: '2026-08-15T00:00:00Z', targetCommitish: 'main', htmlUrl: '', authorLogin: 'octo' },
    ],
    tags: [
      { name: 'v1.0.0', commitSha: 'c1' },
      { name: 'v2.0.0', commitSha: 'c3' },
      { name: 'v0.1.0', commitSha: 'c4' },
    ],
    branches: [
      { name: 'main', commitSha: 'c3', protected: true },
      { name: 'feature/graph', commitSha: 'c2', protected: false },
      { name: 'old', commitSha: 'c4', protected: false },
    ],
    commits: [
      commit('c4', '2026-08-15T00:00:00Z', []),
      commit('c1', '2026-12-01T00:00:00Z', ['missing-parent']),
      commit('c2', '2026-12-10T00:00:00Z', ['c1']),
      commit('c3', '2026-12-15T00:00:00Z', ['c1', 'c2']),
    ],
    pullRequests: [
      { number: 7, title: 'Graph', state: 'closed', merged: true, draft: false, authorLogin: 'octo', createdAt: '2026-12-09T00:00:00Z', updatedAt: '2026-12-15T00:00:00Z', mergedAt: '2026-12-15T00:00:00Z', headRef: 'feature/graph', baseRef: 'main', mergeCommitSha: 'c3', htmlUrl: '' },
      { number: 1, title: 'Old PR', state: 'closed', merged: true, draft: false, authorLogin: 'octo', createdAt: '2026-08-10T00:00:00Z', updatedAt: '2026-08-15T00:00:00Z', mergedAt: '2026-08-15T00:00:00Z', headRef: 'old', baseRef: 'main', mergeCommitSha: 'c4', htmlUrl: '' },
    ],
  };
  const graph = buildGitHubGraph(graphDetail as never, 2, '2026-12-18T12:00:00Z');
  const node = (id: string) => graph.nodes.find((item) => item.id === id);
  assert.equal(node('commit:c3')?.type, 'merge');
  assert.equal(node('commit:c4'), undefined);
  assert.ok(node('release:1'));
  assert.ok(node('release:2'));
  assert.equal(node('release:3'), undefined);
  assert.ok(node('tag:v1.0.0'));
  assert.ok(node('branch:main'));
  assert.ok(node('branch:feature/graph'));
  assert.equal(node('branch:old'), undefined);
  assert.ok(node('pr:7'));
  assert.equal(node('pr:1'), undefined);
  assert.ok(graph.edges.some((edge) => edge.type === 'parent' && edge.from === 'commit:c1' && edge.to === 'commit:c2'));
  assert.ok(graph.edges.some((edge) => edge.id === 'release:1->tag:v1.0.0'));
  assert.ok(graph.edges.some((edge) => edge.id === 'tag:v1.0.0->commit:c1'));
  assert.ok(graph.edges.some((edge) => edge.id === 'pr:7->commit:c3'));
  assert.ok(graph.edges.some((edge) => edge.id === 'branch:main->commit:c3'));
  assert.equal(graph.missingParents, 1);
  assert.ok(graph.nodes.every((item) => item.source === 'remote'));

  const wider = buildGitHubGraph(graphDetail as never, 6, '2026-12-18T12:00:00Z');
  assert.ok(wider.nodes.some((item) => item.id === 'commit:c4'));
  assert.ok(wider.nodes.some((item) => item.id === 'branch:old'));
  assert.ok(wider.nodes.some((item) => item.id === 'pr:1'));
  assert.equal(wider.historyMonths, 6);
});

test('GitHub remote URL parser accepts HTTPS, SSH and git protocol forms', () => {
  assert.equal(parseGitHubRemoteUrl('https://github.com/Octo/Demo.git'), 'Octo/Demo');
  assert.equal(parseGitHubRemoteUrl('https://user@github.com/Octo/Demo/'), 'Octo/Demo');
  assert.equal(parseGitHubRemoteUrl('git@github.com:Octo/Demo.git'), 'Octo/Demo');
  assert.equal(parseGitHubRemoteUrl('ssh://git@github.com/Octo/Demo.git'), 'Octo/Demo');
  assert.equal(parseGitHubRemoteUrl('git://github.com/Octo/Demo'), 'Octo/Demo');
  assert.equal(parseGitHubRemoteUrl('https://gitlab.com/Octo/Demo.git'), null);
  assert.equal(parseGitHubRemoteUrl(''), null);
});

test('version graph fuses local-only commits and marks shared SHAs without duplicates', () => {
  const detail = {
    info: {
      id: 1,
      fullName: 'octo/demo',
      owner: 'octo',
      name: 'demo',
      description: 'Demo',
      defaultBranch: 'main',
      stars: 1,
      forks: 0,
      pushedAt: '2026-12-18T10:00:00Z',
      updatedAt: '2026-12-18T10:00:00Z',
      language: 'TypeScript',
      htmlUrl: '',
      private: false,
    },
    addedAt: '2026-12-18T10:00:00Z',
    lastSyncAt: '2026-12-18T10:00:00Z',
    fromCache: true,
    releases: [],
    tags: [],
    branches: [{ name: 'main', commitSha: 'c1', protected: true }],
    commits: [
      { sha: 'c1', message: 'remote', authorLogin: 'octo', authorName: 'Octo', authoredAt: '2026-12-01T00:00:00Z', committedAt: '2026-12-01T00:00:00Z', htmlUrl: '', parents: [] },
    ],
    pullRequests: [],
  };
  const localCommit = (sha: string, parents: string[], date: string, repositoryId: string) => ({
    sha, parents, message: `local ${sha}`, authorName: 'Octo', authoredAt: date, committedAt: date, repositoryId,
  });
  const fused = buildGitHubGraph(detail as never, 2, '2026-12-18T12:00:00Z', {
    commits: [
      localCommit('c1', [], '2026-12-01T00:00:00Z', 'local-a'),
      localCommit('c5', ['c1'], '2026-12-16T00:00:00Z', 'local-a'),
      localCommit('c5', ['c1'], '2026-12-16T00:00:00Z', 'local-b'),
      localCommit('c6', ['missing-local-parent'], '2026-12-17T00:00:00Z', 'local-a'),
    ],
  });
  const c1 = fused.nodes.find((node) => node.id === 'commit:c1');
  const c5 = fused.nodes.find((node) => node.id === 'commit:c5');
  const c6 = fused.nodes.find((node) => node.id === 'commit:c6');
  assert.equal(c1?.source, 'both');
  assert.deepEqual(c1?.localRepositoryIds, ['local-a']);
  assert.equal(fused.nodes.filter((node) => node.sha === 'c5').length, 1);
  assert.equal(c5?.source, 'local');
  assert.deepEqual(c5?.localRepositoryIds?.sort(), ['local-a', 'local-b']);
  assert.ok(fused.edges.some((edge) => edge.from === 'commit:c1' && edge.to === 'commit:c5'));
  assert.ok(c6);
  assert.equal(fused.missingParents, 1);
});

test('GitHubService auto-associates local clones and supports manual overrides', async () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(projectRoot), '.gittree-github-local-test-'));
  const vault = new MemoryVault();
  const mock = createMockFetch();
  let now = new Date('2026-12-18T12:00:00.000Z');
  const localRepository = {
    id: 'local-a',
    name: 'demo-clone',
    path: 'C:\\work\\demo',
    remotes: ['https://github.com/octo/demo.git'],
    githubRepositories: ['octo/demo'],
    worktrees: [{ path: 'C:\\work\\demo', branch: 'main', headSha: 'sha-1', isMain: true }],
  };
  const provider = {
    listRepositories: async () => [localRepository],
    readCommits: async (repo: typeof localRepository) => [
      { sha: 'local-only', parents: ['sha-1'], message: 'Local commit', authorName: 'Octo', authoredAt: '2026-12-18T09:00:00.000Z', committedAt: '2026-12-18T09:00:00.000Z', repositoryId: repo.id },
    ],
  };
  const service = new GitHubService({ dataDir: dir, vault, fetchImpl: mock.fetchImpl, localProvider: provider, now: () => now });
  try {
    await service.connect('ghp_test_token');
    await service.addRepository('octo/demo');
    const automatic = await service.getRepositoryGraph('octo/demo');
    assert.equal(automatic.associationManual, false);
    assert.equal(automatic.localRepositories.length, 1);
    assert.equal(automatic.localRepositories[0].worktrees.length, 1);
    assert.ok(automatic.nodes.some((node) => node.id === 'commit:local-only' && node.source === 'local'));
    assert.deepEqual(await service.getSyncPreferences(), { autoFetchEnabled: false });
    assert.deepEqual(await service.setSyncPreferences(true), { autoFetchEnabled: true });
    assert.equal((await service.getAutoFetchRepositories()).length, 1);
    assert.deepEqual(await service.setSyncPreferences(false), { autoFetchEnabled: false });
    assert.equal((await service.getAutoFetchRepositories()).length, 0);

    const manuallyCleared = await service.setLocalAssociations('octo/demo', []);
    assert.equal(manuallyCleared.associationManual, true);
    assert.equal(manuallyCleared.localRepositories.length, 0);
    assert.equal((await service.getRepositoryGraph('octo/demo')).localRepositories.length, 0);

    const manual = await service.setLocalAssociations('octo/demo', ['local-a', 'unknown-id']);
    assert.equal(manual.associationManual, true);
    assert.deepEqual(manual.localRepositories.map((repo) => repo.id), ['local-a']);
    assert.equal((await service.listLocalRepositories()).length, 1);
    now = new Date('2026-12-18T12:10:00.000Z');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remote non-default branch history is fetched for accurate local/remote classification', async () => {
  const dir = fs.mkdtempSync(path.join(path.dirname(projectRoot), '.gittree-github-branch-test-'));
  const vault = new MemoryVault();
  const base = createMockFetch();
  const historyCalls: string[] = [];
  const fetchImpl: GitHubFetch = async (url, init) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/repos/octo/demo/branches') {
      return jsonResponse(
        [
          { name: 'main', commit: { sha: 'sha-1' }, protected: true },
          { name: 'feature/graph', commit: { sha: 'feature-sha' }, protected: false },
        ],
        200,
        { etag: 'branches-etag' },
      );
    }
    if (parsed.pathname === '/repos/octo/demo/commits' && parsed.searchParams.get('sha') === 'feature/graph') {
      historyCalls.push(url);
      return jsonResponse([
        {
          sha: 'feature-sha',
          html_url: 'https://github.com/octo/demo/commit/feature-sha',
          commit: {
            message: 'Remote feature commit',
            author: { name: 'Octo', date: '2026-12-17T10:00:00Z' },
            committer: { date: '2026-12-17T10:00:00Z' },
          },
          author: { login: 'octo' },
          parents: ['sha-1'],
        },
      ]);
    }
    return base.fetchImpl(url, init);
  };
  const provider = {
    listRepositories: async () => [
      {
        id: 'local-a',
        name: 'demo-clone',
        path: 'C:\\work\\demo',
        remotes: ['https://github.com/octo/demo.git'],
        githubRepositories: ['octo/demo'],
        worktrees: [{ path: 'C:\\work\\demo', branch: 'feature/graph', headSha: 'feature-sha', isMain: true }],
      },
    ],
    readCommits: async () => [
      { sha: 'feature-sha', parents: ['sha-1'], message: 'Local feature commit', authorName: 'Octo', authoredAt: '2026-12-17T10:00:00Z', committedAt: '2026-12-17T10:00:00Z', repositoryId: 'local-a' },
    ],
  };
  const service = new GitHubService({ dataDir: dir, vault, fetchImpl, localProvider: provider, now: () => new Date('2026-12-18T12:00:00.000Z') });
  try {
    await service.connect('ghp_test_token');
    await service.addRepository('octo/demo');
    assert.ok(historyCalls.some((url) => url.includes('sha=feature%2Fgraph')));
    const graph = await service.getRepositoryGraph('octo/demo');
    const node = graph.nodes.find((item) => item.id === 'commit:feature-sha');
    assert.equal(node?.source, 'both');
    assert.ok(graph.nodes.some((item) => item.id === 'branch:feature/graph'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vertical graph layout handles a 2000-commit history within the performance budget', () => {
  const count = 2000;
  const commits = Array.from({ length: count }, (_, index) => ({
    sha: `sha-${String(index).padStart(4, '0')}`,
    message: `Commit ${index}`,
    authorLogin: 'octo',
    authorName: 'Octo',
    authoredAt: '2026-12-18T00:00:00Z',
    committedAt: '2026-12-18T00:00:00Z',
    htmlUrl: '',
    parents: index === 0 ? [] : [`sha-${String(index - 1).padStart(4, '0')}`],
  }));
  const detail = {
    info: {
      id: 1,
      fullName: 'octo/large',
      owner: 'octo',
      name: 'large',
      description: 'Large fixture',
      defaultBranch: 'main',
      stars: 0,
      forks: 0,
      pushedAt: '2026-12-18T00:00:00Z',
      updatedAt: '2026-12-18T00:00:00Z',
      language: 'TypeScript',
      htmlUrl: '',
      private: false,
    },
    addedAt: '2026-12-18T00:00:00Z',
    lastSyncAt: '2026-12-18T00:00:00Z',
    fromCache: true,
    releases: [],
    tags: [],
    branches: [{ name: 'main', commitSha: 'sha-1999', protected: true }],
    commits,
    pullRequests: [],
  };
  const graph = buildGitHubGraph(detail as never, 60, '2026-12-18T00:00:00Z');
  const started = performance.now();
  const layout = computeGraphLayout(graph, detail as never);
  const elapsed = performance.now() - started;
  assert.equal(layout.commitNodes.length, count);
  assert.equal(layout.positions.size, graph.nodes.length);
  assert.ok(layout.positions.size >= count + 1);
  assert.ok(elapsed < 2000, `2000-commit layout took ${elapsed.toFixed(1)}ms`);
  console.log(`2000-commit vertical graph layout: ${elapsed.toFixed(1)}ms`);
});

test('GitHub IPC schemas accept owner/repo and reject malformed repository names or tokens', () => {
  assert.deepEqual(parseIpcArgs('github:repo-add', ['octo/demo']), ['octo/demo']);
  assert.deepEqual(parseIpcArgs('github:connect', ['ghp_test_token']), ['ghp_test_token']);
  assert.deepEqual(parseIpcArgs('github:graph', ['octo/demo']), ['octo/demo']);
  assert.deepEqual(parseIpcArgs('github:history', ['octo/demo', 6]), ['octo/demo', 6]);
  assert.deepEqual(parseIpcArgs('github:commit-detail', ['octo/demo', 'abcdef1']), ['octo/demo', 'abcdef1']);
  for (const args of [[], ['demo'], ['octo/demo/extra'], ['octo/demo', 'extra'], [null]]) {
    assert.throws(
      () => parseIpcArgs('github:repo-add', args),
      (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
    );
  }
  for (const args of [[], ['token with space'], [123], ['x'.repeat(1025)]]) {
    assert.throws(
      () => parseIpcArgs('github:connect', args),
      (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
    );
  }
  for (const args of [[], ['octo/demo'], ['octo/demo', 0], ['octo/demo', 61], ['octo/demo', 1.5]]) {
    assert.throws(
      () => parseIpcArgs('github:history', args),
      (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
    );
  }
  for (const args of [[], ['octo/demo'], ['octo/demo', 'not-a-sha'], ['octo/demo', 'sha-1', 'extra']]) {
    assert.throws(
      () => parseIpcArgs('github:commit-detail', args),
      (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
    );
  }
});
