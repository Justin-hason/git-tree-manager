import assert from 'node:assert/strict';
import test from 'node:test';
import type { GitHubLocalRepository } from '../src/shared/types';
import { AppError } from '../electron/backend/errors';
import type { GitResult, GitRunner } from '../electron/backend/git-runner';
import { GitHubSyncService } from '../electron/backend/github-sync';
import { parseIpcArgs } from '../electron/backend/ipc-schemas';

type FakeState = {
  branch: string | null;
  headSha: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  dirty: number;
  conflicts: string[];
  mergeInProgress: boolean;
  remotes: string[];
  onWrite?: (args: string[]) => { ok: boolean; stdout?: string; stderr?: string } | undefined;
};

function result(ok: boolean, stdout = '', stderr = ''): GitResult {
  return {
    ok,
    code: ok ? 0 : 1,
    stdout,
    stderr,
    durationMs: 1,
    command: 'git',
    timedOut: false,
    aborted: false,
  };
}

function fakeRunner(state: FakeState) {
  const calls: string[][] = [];
  const runner = {
    async run(args: string[]): Promise<GitResult> {
      calls.push(args);
      const command = args[2];
      const rest = args.slice(3);
      if (command === 'status') return result(true, Array.from({ length: state.dirty }, (_, index) => ` M file-${index}.txt`).join('\n'));
      if (command === 'rev-parse' && rest.includes('--abbrev-ref')) return result(true, state.branch ?? 'HEAD');
      if (command === 'rev-parse' && rest.includes('--symbolic-full-name')) return state.upstream ? result(true, `${state.upstream}\n`) : result(false, '', 'no upstream');
      if (command === 'rev-parse' && rest.includes('-q')) return state.mergeInProgress ? result(true, 'merge-head\n') : result(false);
      if (command === 'rev-parse' && rest.includes('HEAD')) return result(true, `${state.headSha}\n`);
      if (command === 'rev-list') return result(true, `${state.ahead}\t${state.behind}\n`);
      if (command === 'diff') return result(true, state.conflicts.join('\n'));
      if (command === 'remote') return result(true, state.remotes.join('\n'));
      if (command === 'push' || command === 'pull' || command === 'merge' || command === 'fetch') {
        const write = state.onWrite?.(args);
        if (write) return result(write.ok, write.stdout, write.stderr);
        if (command === 'fetch' || command === 'push' || command === 'pull') return result(true);
      }
      return result(false, '', `unexpected git args: ${args.join(' ')}`);
    },
  };
  return { runner: runner as unknown as GitRunner, calls };
}

const repository: GitHubLocalRepository = {
  id: 'local-a',
  name: 'demo-clone',
  path: 'C:\\work\\demo',
  remotes: ['https://github.com/octo/demo.git'],
  githubRepositories: ['octo/demo'],
  worktrees: [{ path: 'C:\\work\\demo', branch: 'main', headSha: 'head-1', isMain: true }],
};

function state(overrides: Partial<FakeState> = {}): FakeState {
  return {
    branch: 'main',
    headSha: 'head-1',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    dirty: 0,
    conflicts: [],
    mergeInProgress: false,
    remotes: ['origin'],
    ...overrides,
  };
}

function syncFor(syncState: FakeState) {
  const { runner, calls } = fakeRunner(syncState);
  return { service: new GitHubSyncService(runner), calls };
}

test('sync preview blocks dirty Pull/Merge but permits Fetch and reports divergence', async () => {
  const syncState = state({ dirty: 2, behind: 1, ahead: 0 });
  const { service } = syncFor(syncState);
  const dirtyPull = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'pull' });
  assert.equal(dirtyPull.canExecute, false);
  assert.ok(dirtyPull.blockingReasons.some((reason) => reason.includes('未提交修改')));
  const dirtyMerge = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'merge' });
  assert.equal(dirtyMerge.canExecute, false);
  const fetch = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'fetch' });
  assert.equal(fetch.canExecute, true);
  assert.equal(fetch.risk, 'low');

  syncState.dirty = 0;
  syncState.ahead = 1;
  const diverged = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'pull' });
  assert.equal(diverged.canExecute, false);
  assert.ok(diverged.blockingReasons.some((reason) => reason.includes('分叉')));
});

test('Push is blocked when behind, while force-with-lease requires high-risk preview', async () => {
  const syncState = state({ ahead: 0, behind: 1 });
  const { service } = syncFor(syncState);
  const normal = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'push' });
  assert.equal(normal.canExecute, false);
  assert.ok(normal.blockingReasons.some((reason) => reason.includes('普通 Push')));
  const forced = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'push', options: { forceWithLease: true } });
  assert.equal(forced.canExecute, true);
  assert.equal(forced.risk, 'high');
  assert.equal(forced.recoverable, false);
  assert.match(forced.command, /--force-with-lease/);
  assert.ok(forced.warnings.some((warning) => warning.includes('高风险')));
});

test('sync confirmation is one-time and rejects stale repository state', async () => {
  const syncState = state({ ahead: 1 });
  const { service, calls } = syncFor(syncState);
  const preview = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'push' });
  assert.equal(preview.canExecute, true);
  syncState.headSha = 'changed-after-preview';
  await assert.rejects(service.execute('octo/demo', preview.confirmationId), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'GITHUB_SYNC_STALE');
    return true;
  });
  assert.equal(calls.some((args) => args.includes('push')), false);

  const fetchPreview = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'fetch' });
  const executed = await service.execute('octo/demo', fetchPreview.confirmationId);
  assert.equal(executed.ok, true);
  assert.ok(calls.some((args) => args.includes('fetch')));
  await assert.rejects(service.execute('octo/demo', fetchPreview.confirmationId), (error: unknown) => {
    assert.ok(error instanceof AppError);
    assert.equal(error.code, 'GITHUB_SYNC_PREVIEW_EXPIRED');
    return true;
  });
});

test('merge conflict reports files and abort-merge is available as a separate confirmed action', async () => {
  const syncState = state({ behind: 1 });
  syncState.onWrite = (args) => {
    if (args.includes('merge') && args.includes('--no-edit')) {
      syncState.conflicts = ['conflicted.ts'];
      syncState.mergeInProgress = true;
      syncState.dirty = 1;
      return { ok: false, stderr: 'CONFLICT (content): Merge conflict in conflicted.ts' };
    }
    if (args.includes('--abort')) {
      syncState.conflicts = [];
      syncState.mergeInProgress = false;
      syncState.dirty = 0;
      return { ok: true };
    }
    return undefined;
  };
  const { service } = syncFor(syncState);
  const merge = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'merge' });
  assert.equal(merge.canExecute, true);
  const failed = await service.execute('octo/demo', merge.confirmationId);
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.conflictFiles, ['conflicted.ts']);
  assert.equal(failed.mergeInProgress, true);

  const abort = await service.preview({ fullName: 'octo/demo', repository, worktreePath: repository.path, action: 'abort-merge' });
  assert.equal(abort.canExecute, true);
  const aborted = await service.execute('octo/demo', abort.confirmationId);
  assert.equal(aborted.ok, true);
  assert.equal(aborted.mergeInProgress, false);
});

test('sync IPC schemas validate action, worktree path and force option', () => {
  assert.deepEqual(parseIpcArgs('github:sync-preview', ['octo/demo', 'local-a', 'C:\\work\\demo', 'push', { forceWithLease: true }]), [
    'octo/demo', 'local-a', 'C:\\work\\demo', 'push', { forceWithLease: true },
  ]);
  for (const args of [
    ['octo/demo', 'local-a', 'C:\\work\\demo', 'bad-action', {}],
    ['octo/demo', 'local-a', 'C:\\work\\demo', 'push', { unexpected: true }],
    ['octo/demo', 'local-a', '', 'push', {}],
  ]) {
    assert.throws(
      () => parseIpcArgs('github:sync-preview', args),
      (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
    );
  }
  assert.deepEqual(parseIpcArgs('github:sync-preferences', []), []);
  assert.deepEqual(parseIpcArgs('github:sync-preferences-set', [true]), [true]);
  assert.throws(
    () => parseIpcArgs('github:sync-preferences-set', ['yes']),
    (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
  );
});

test('automatic fetch preference only runs fetch and never pull/push/merge', async () => {
  const syncState = state({ ahead: 1, behind: 1 });
  const { service, calls } = syncFor(syncState);
  assert.equal(await service.autoFetchRepository(repository), true);
  assert.ok(calls.some((args) => args.includes('fetch') && args.includes('--prune')));
  assert.equal(calls.some((args) => args.includes('pull') || args.includes('push') || args.includes('merge')), false);
});
