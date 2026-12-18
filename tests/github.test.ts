import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { AppError } from '../electron/backend/errors';
import { GitHubClient, type GitHubFetch } from '../electron/backend/github-client';
import { GitHubService } from '../electron/backend/github-service';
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

    const offline = new GitHubService({ dataDir: dir, vault, fetchImpl: async () => { throw new Error('offline'); } });
    const cached = await offline.getRepositoryDetail('octo/demo');
    assert.equal(cached.fromCache, true);
    assert.equal(cached.releases.length, 1);
    const refreshed = await offline.refreshRepository('octo/demo');
    assert.equal(refreshed.fromCache, true);
    assert.ok(refreshed.warning);
    assert.equal(refreshed.releases.length, 1);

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

test('GitHub IPC schemas accept owner/repo and reject malformed repository names or tokens', () => {
  assert.deepEqual(parseIpcArgs('github:repo-add', ['octo/demo']), ['octo/demo']);
  assert.deepEqual(parseIpcArgs('github:connect', ['ghp_test_token']), ['ghp_test_token']);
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
});
