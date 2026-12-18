import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mapWithConcurrency } from '../electron/backend/concurrency';
import { AppError } from '../electron/backend/errors';
import { compareGitVersions, evaluateGitEnvironment, parseGitVersion } from '../electron/backend/git-capabilities';
import { IPC_CHANNELS, parseIpcArgs } from '../electron/backend/ipc-schemas';
import { isTrustedIpcFrame, isTrustedNavigation } from '../electron/backend/ipc-security';
import { CURRENT_SCHEMA_VERSION, FutureSchemaError, migrateState } from '../electron/backend/migrations';
import { folderNameProblem } from '../electron/backend/path-utils';
import { AppService, REPOSITORY_REFRESH_CONCURRENCY, WORKTREE_SCAN_CONCURRENCY } from '../electron/backend/service';
import { createDefaultSettings, Store, type StoredRepository } from '../electron/backend/store';
import { parseStatusPorcelainV2, parseWorktreePorcelain } from '../electron/backend/worktree-parser';
import {
  MIN_GIT_VERSION,
  WORKTREE_TASK_STATUSES,
  type AppSettings,
  type BranchList,
  type RepositoryInfo,
  type WorktreeInfo,
  type WorktreeTask,
} from '../src/shared/types';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Keep the backend fixture outside the project's own Git worktree. Tests create plain directories
// that must not be discovered as part of the GitTree source repository itself.
const runRoot = fs.mkdtempSync(path.join(path.dirname(projectRoot), '.gittree-backend-test-'));

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function expectCode(code: string) {
  return (error: unknown): boolean => {
    assert.ok(error instanceof AppError, `expected AppError ${code}, got ${String(error)}`);
    assert.equal(error.code, code, error.message);
    return true;
  };
}

function findWorktree(repo: RepositoryInfo, targetPath: string): WorktreeInfo {
  const item = repo.worktrees.find((worktree) => worktree.path === targetPath);
  assert.ok(item, `worktree not found: ${targetPath}\n${repo.worktrees.map((w) => w.path).join('\n')}`);
  return item;
}

function createFixtures(): { repoPath: string; worktreesRoot: string } {
  fs.mkdirSync(runRoot, { recursive: true });
  const origin = path.join(runRoot, 'origin.git');
  const seed = path.join(runRoot, 'seed');
  const repoPath = path.join(runRoot, 'sample repo');
  fs.mkdirSync(origin, { recursive: true });
  git(origin, 'init', '--bare', '-b', 'main');
  git(runRoot, 'init', '-b', 'main', seed);
  git(seed, 'config', 'user.email', 'tester@example.com');
  git(seed, 'config', 'user.name', 'GitTree Tester');
  write(path.join(seed, 'README.md'), '# Sample Repository\n\nA seed repository for backend tests.\n');
  write(path.join(seed, 'src', 'app.txt'), 'line one\nline two\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'initial commit');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-u', 'origin', 'main');

  git(seed, 'switch', '-c', 'feature/remote');
  fs.appendFileSync(path.join(seed, 'README.md'), '\nRemote feature line.\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'add remote feature');
  git(seed, 'push', 'origin', 'feature/remote');

  git(seed, 'switch', 'main');
  git(seed, 'switch', '-c', 'unmerged');
  write(path.join(seed, 'src', 'wip.txt'), 'work in progress\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'start unmerged work');
  git(seed, 'push', 'origin', 'unmerged');
  git(seed, 'switch', 'main');

  git(runRoot, 'clone', origin, repoPath);
  git(repoPath, 'config', 'user.email', 'tester@example.com');
  git(repoPath, 'config', 'user.name', 'GitTree Tester');
  git(repoPath, 'branch', 'already-merged', 'main');
  git(repoPath, 'branch', 'wip', 'origin/unmerged');
  git(repoPath, 'branch', 'switch-target', 'main');
  git(repoPath, 'branch', 'lock-branch', 'main');
  return { repoPath, worktreesRoot: path.join(runRoot, 'worktrees') };
}

test('GitTree backend: repositories, worktrees, branches, safety and persistence', async (t) => {
  const { repoPath, worktreesRoot } = createFixtures();
  const dataDir = path.join(runRoot, 'data');
  const service = new AppService({ dataDir });
  await service.init();

  const state = {
    repoId: '',
    mergedWt: path.join(worktreesRoot, 'merged-branch'),
    featureWt: path.join(worktreesRoot, 'feature login'),
    remoteWt: path.join(worktreesRoot, 'remote feature'),
    lockWt: path.join(worktreesRoot, 'locked-worktree'),
    goneWt: path.join(worktreesRoot, 'gone-worktree'),
  };

  await t.test('detects the local Git environment', async () => {
    assert.equal(service.gitEnv?.available, true);
    assert.equal(service.gitEnv?.meetsMinimum, true);
    assert.ok(service.gitEnv?.version);
    assert.equal(MIN_GIT_VERSION, '2.36.0');
    assert.equal(service.gitEnv?.minVersion, '2.36.0');
    assert.equal(service.cancelQueries(), 0);
  });

  await t.test('requires Git 2.36.0 and blocks older versions with an explicit GIT_VERSION error', async () => {
    assert.equal(parseGitVersion('git version 2.36.0.windows.1'), '2.36.0');
    assert.equal(parseGitVersion('git version 2.39.5'), '2.39.5');
    assert.equal(compareGitVersions('2.35.99', '2.36.0') < 0, true);
    assert.equal(evaluateGitEnvironment({ available: true, version: '2.36.0', executable: 'git' }).meetsMinimum, true);
    assert.equal(evaluateGitEnvironment({ available: true, version: '2.37.1', executable: 'git' }).meetsMinimum, true);

    const oldEnv = evaluateGitEnvironment({ available: true, version: '2.35.9', executable: 'git' });
    assert.equal(oldEnv.meetsMinimum, false);
    assert.match(oldEnv.message ?? '', /2\.35\.9/);
    assert.match(oldEnv.message ?? '', /2\.36\.0/);
    assert.match(oldEnv.solution ?? '', /2\.36\.0/);

    const oldService = new AppService({ dataDir: path.join(runRoot, 'old-git') });
    oldService.gitEnv = oldEnv;
    await assert.rejects(oldService.addRepository(repoPath), (error: AppError) => {
      assert.equal(error.code, 'GIT_VERSION');
      assert.match(error.message, /2\.35\.9/);
      assert.match(error.message, /2\.36\.0/);
      assert.match(error.solution ?? '', /2\.36\.0/);
      return true;
    });
    await assert.rejects(oldService.refreshRepository('repo-x'), expectCode('GIT_VERSION'));
    await assert.rejects(oldService.listBranches('repo-x'), expectCode('GIT_VERSION'));
    const missingEnv = evaluateGitEnvironment({ available: false, version: null, executable: 'git' });
    assert.equal(missingEnv.available, false);
    assert.match(missingEnv.message ?? '', /2\.36\.0/);
  });

  await t.test('adds a repository, rejects invalid and duplicate directories', async () => {
    const plain = path.join(runRoot, 'plain-folder');
    fs.mkdirSync(plain, { recursive: true });
    await assert.rejects(service.addRepository(plain), expectCode('NOT_A_REPOSITORY'));
    await assert.rejects(service.addRepository(path.join(runRoot, 'missing-folder')), expectCode('PATH_NOT_FOUND'));

    const added = await service.addRepository(repoPath);
    state.repoId = added.id;
    assert.equal(added.loaded, true);
    assert.equal(added.error, undefined);
    assert.equal(added.currentBranch, 'main');
    assert.equal(added.worktrees.length, 1);
    const main = added.worktrees[0];
    assert.equal(main.isMain, true);
    assert.equal(main.branch, 'main');
    assert.equal(main.state, 'clean');
    assert.equal(main.dirty, false);
    assert.equal(main.upstream, 'origin/main');
    assert.equal(main.ahead, 0);
    assert.equal(main.behind, 0);
    assert.equal(main.commit?.subject, 'initial commit');
    assert.equal(main.missing, false);

    await assert.rejects(service.addRepository(repoPath), expectCode('REPO_EXISTS'));
    // A subdirectory of the repository resolves to the same root and is treated as a duplicate.
    await assert.rejects(service.addRepository(path.join(repoPath, 'src')), expectCode('REPO_EXISTS'));
    const logs = await service.listLogs();
    assert.equal(logs[0].action, 'repo.add');
    assert.equal(logs[0].success, false);
    assert.ok(logs.some((log) => log.action === 'repo.add' && log.success));
  });

  await t.test('coalesces concurrent refreshes of the same repository', async () => {
    const original = (service as unknown as { doRefresh: (...args: unknown[]) => Promise<RepositoryInfo> }).doRefresh.bind(service);
    let calls = 0;
    (service as unknown as { doRefresh: (...args: unknown[]) => Promise<RepositoryInfo> }).doRefresh = (...args: unknown[]) => {
      calls += 1;
      return original(...args);
    };
    try {
      const results = await Promise.all([
        service.refreshRepository(state.repoId),
        service.refreshRepository(state.repoId),
        service.refreshRepository(state.repoId),
      ]);
      assert.equal(calls, 1);
      assert.equal(results.every((repo) => repo.id === state.repoId && repo.loaded), true);
    } finally {
      (service as unknown as { doRefresh: (...args: unknown[]) => Promise<RepositoryInfo> }).doRefresh = original;
    }
  });

  await t.test('previews conflicts before creating a worktree', async () => {
    const used = await service.previewWorktree({
      repoId: state.repoId,
      mode: 'existing',
      branch: 'main',
      parentDir: worktreesRoot,
      folderName: 'whatever',
    });
    assert.ok(used.issues.some((issue) => issue.code === 'BRANCH_IN_USE'));
    assert.ok(used.issues.some((issue) => issue.code === 'TARGET_EXISTS') === false);

    // Create a directory to trigger the target conflict.
    fs.mkdirSync(path.join(worktreesRoot, 'occupied'), { recursive: true });
    const occupied = await service.previewWorktree({
      repoId: state.repoId,
      mode: 'existing',
      branch: 'already-merged',
      parentDir: worktreesRoot,
      folderName: 'occupied',
    });
    assert.ok(occupied.issues.some((issue) => issue.code === 'TARGET_EXISTS'));

    const badName = await service.previewWorktree({
      repoId: state.repoId,
      mode: 'new',
      newBranch: 'bad name',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'valid-folder',
    });
    assert.ok(badName.issues.some((issue) => issue.code === 'INVALID_BRANCH'));

    const badBase = await service.previewWorktree({
      repoId: state.repoId,
      mode: 'new',
      newBranch: 'feature/good',
      baseRef: 'does-not-exist',
      parentDir: worktreesRoot,
      folderName: 'valid-folder',
    });
    assert.ok(badBase.issues.some((issue) => issue.code === 'INVALID_BASE'));

    const missingRemote = await service.previewWorktree({
      repoId: state.repoId,
      mode: 'remote',
      remoteBranch: 'origin/nope',
      localBranch: 'nope-local',
      parentDir: worktreesRoot,
      folderName: 'valid-folder',
    });
    assert.ok(missingRemote.issues.some((issue) => issue.code === 'REMOTE_NOT_FOUND'));

    await assert.rejects(
      service.createWorktree({
        repoId: state.repoId,
        mode: 'existing',
        branch: 'main',
        parentDir: worktreesRoot,
        folderName: 'conflict-wt',
      }),
      expectCode('BRANCH_IN_USE'),
    );
    assert.equal(fs.existsSync(path.join(worktreesRoot, 'conflict-wt')), false);
  });

  await t.test('creates worktrees from an existing local branch', async () => {
    const repo = await service.createWorktree({
      repoId: state.repoId,
      mode: 'existing',
      branch: 'already-merged',
      parentDir: worktreesRoot,
      folderName: 'merged-branch',
    });
    const wt = findWorktree(repo, state.mergedWt);
    assert.equal(wt.branch, 'already-merged');
    assert.equal(wt.isMain, false);
    assert.equal(wt.state, 'clean');
    assert.equal(fs.existsSync(path.join(state.mergedWt, 'README.md')), true);
    assert.equal(repo.worktrees.length, 2);
  });

  await t.test('creates a new branch with a worktree, including spaces in the path', async () => {
    const repo = await service.createWorktree({
      repoId: state.repoId,
      mode: 'new',
      newBranch: 'feature/login',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'feature login',
    });
    const wt = findWorktree(repo, state.featureWt);
    assert.equal(wt.branch, 'feature/login');
    assert.equal(wt.state, 'clean');
    assert.equal(wt.isMain, false);
    assert.equal(wt.commit?.subject, 'initial commit');
    assert.equal(fs.existsSync(path.join(state.featureWt, 'src', 'app.txt')), true);
    assert.ok(git(repoPath, 'branch', '--list', 'feature/login').includes('feature/login'));
    const logs = await service.listLogs();
    assert.equal(logs[0].action, 'worktree.create');
    assert.equal(logs[0].success, true);
    assert.ok(logs[0].command.includes('worktree add'));
    assert.ok(logs[0].command.includes('feature/login'));
  });

  await t.test('creates a worktree from a remote branch with tracking', async () => {
    const repo = await service.createWorktree({
      repoId: state.repoId,
      mode: 'remote',
      remoteBranch: 'origin/feature/remote',
      localBranch: 'feature/remote-local',
      parentDir: worktreesRoot,
      folderName: 'remote feature',
    });
    const wt = findWorktree(repo, state.remoteWt);
    assert.equal(wt.branch, 'feature/remote-local');
    assert.equal(wt.upstream, 'origin/feature/remote');
    assert.equal(wt.state, 'clean');
    assert.ok(wt.commit?.subject.includes('add remote feature'));
    assert.equal(git(repoPath, 'config', '--get', 'branch.feature/remote-local.merge'), 'refs/heads/feature/remote');
    assert.equal(git(repoPath, 'config', '--get', 'branch.feature/remote-local.remote'), 'origin');
    assert.match(fs.readFileSync(path.join(state.remoteWt, 'README.md'), 'utf8'), /Remote feature line/);
  });

  await t.test('reports modified, added, deleted, staged and unstaged files', async () => {
    fs.appendFileSync(path.join(state.featureWt, 'README.md'), '\nlocal edit\n');
    fs.rmSync(path.join(state.featureWt, 'src', 'app.txt'));
    write(path.join(state.featureWt, 'notes.txt'), 'a new file\n');
    git(state.featureWt, 'add', 'notes.txt');

    const repo = await service.refreshRepository(state.repoId);
    const wt = findWorktree(repo, state.featureWt);
    assert.equal(wt.state, 'dirty');
    assert.equal(wt.dirty, true);
    assert.equal(wt.changes.modified, 1);
    assert.equal(wt.changes.added, 1);
    assert.equal(wt.changes.deleted, 1);
    assert.deepEqual(wt.changes.addedFiles, ['notes.txt']);
    assert.deepEqual(wt.changes.deletedFiles, ['src/app.txt']);
    assert.deepEqual(wt.changes.modifiedFiles, ['README.md']);
    assert.deepEqual(wt.changes.stagedFiles, ['notes.txt']);
    assert.deepEqual([...wt.changes.unstagedFiles].sort(), ['README.md', 'src/app.txt']);
    assert.equal(wt.changes.untracked, 0);
    assert.equal(wt.changes.total, 3);
    assert.equal(wt.changes.conflicted, 0);
  });

  await t.test('branches: list merged state, usage and tracking information', async () => {
    const branches: BranchList = await service.listBranches(state.repoId);
    assert.equal(branches.mergedBase, 'main');
    assert.equal(branches.mergedBaseDetached, false);
    const byName = new Map(branches.local.map((branch) => [branch.name, branch]));
    assert.equal(byName.get('main')?.usedBy?.isMain, true);
    assert.equal(byName.get('main')?.merged, true);
    assert.equal(byName.get('already-merged')?.merged, true);
    assert.equal(byName.get('already-merged')?.usedBy?.worktreeName, 'merged-branch');
    assert.equal(byName.get('wip')?.merged, false);
    assert.equal(byName.get('wip')?.usedBy, null);
    assert.equal(byName.get('feature/login')?.usedBy?.path, state.featureWt);
    assert.equal(byName.get('feature/remote-local')?.upstream, 'origin/feature/remote');
    const remoteNames = branches.remote.map((branch) => branch.name);
    assert.ok(remoteNames.includes('origin/main'));
    assert.ok(remoteNames.includes('origin/feature/remote'));
    assert.ok(remoteNames.includes('origin/unmerged'));
    assert.equal(remoteNames.some((name) => name.endsWith('/HEAD')), false);
    assert.equal(branches.remote.find((branch) => branch.name === 'origin/feature/remote')?.merged, null);
  });

  await t.test('cancels an in-flight branch query without breaking later queries', async () => {
    const pending = service.listBranches(state.repoId);
    const cancelled = service.cancelQueries();
    assert.ok(cancelled >= 1);
    await assert.rejects(pending, expectCode('CANCELLED'));
    const again = await service.listBranches(state.repoId);
    assert.ok(again.local.length >= 5);
    assert.equal(service.cancelQueries(), 0);
  });

  await t.test('a cancelled repository refresh can be restarted immediately', async () => {
    const first = service.refreshRepository(state.repoId);
    const cancelled = service.cancelQueries();
    assert.ok(cancelled >= 1);
    const second = service.refreshRepository(state.repoId);
    await assert.rejects(first, expectCode('CANCELLED'));
    const repository = await second;
    assert.equal(repository.id, state.repoId);
    assert.ok(repository.worktrees.length > 0);
  });

  await t.test('switching branches respects dirtiness and branch occupancy', async () => {
    await assert.rejects(
      service.switchWorktreeBranch({ repoId: state.repoId, worktreePath: state.featureWt, branch: 'switch-target' }),
      expectCode('WORKTREE_DIRTY'),
    );
    await assert.rejects(
      service.switchWorktreeBranch({ repoId: state.repoId, worktreePath: state.mergedWt, branch: 'feature/login' }),
      expectCode('BRANCH_IN_USE'),
    );
    let repo = await service.switchWorktreeBranch({
      repoId: state.repoId,
      worktreePath: state.mergedWt,
      branch: 'switch-target',
    });
    assert.equal(findWorktree(repo, state.mergedWt).branch, 'switch-target');
    repo = await service.switchWorktreeBranch({
      repoId: state.repoId,
      worktreePath: state.mergedWt,
      branch: 'already-merged',
    });
    assert.equal(findWorktree(repo, state.mergedWt).branch, 'already-merged');
    const logs = await service.listLogs();
    assert.ok(logs.some((log) => log.action === 'worktree.switch' && log.success === false));
    assert.ok(logs.some((log) => log.action === 'worktree.switch' && log.success === true));
  });

  await t.test('deleting a dirty worktree requires force and keeps its branch', async () => {
    await assert.rejects(
      service.removeWorktree({ repoId: state.repoId, path: state.featureWt, force: false }),
      expectCode('DIRTY_WORKTREE'),
    );
    assert.equal(fs.existsSync(path.join(state.featureWt, 'README.md')), true);
    const repo = await service.removeWorktree({ repoId: state.repoId, path: state.featureWt, force: true });
    assert.equal(fs.existsSync(state.featureWt), false);
    assert.equal(repo.worktrees.some((wt) => wt.path === state.featureWt), false);
    assert.ok(git(repoPath, 'branch', '--list', 'feature/login').includes('feature/login'));
    const log = (await service.listLogs())[0];
    assert.equal(log.action, 'worktree.remove');
    assert.equal(log.success, true);
    assert.ok(log.command.includes('--force'));
    await assert.rejects(
      service.removeWorktree({ repoId: state.repoId, path: path.join(repoPath), force: true }),
      expectCode('MAIN_WORKTREE'),
    );
  });

  await t.test('locked worktrees are reported and require force to remove', async () => {
    await service.createWorktree({
      repoId: state.repoId,
      mode: 'existing',
      branch: 'lock-branch',
      parentDir: worktreesRoot,
      folderName: 'locked-worktree',
    });
    git(repoPath, 'worktree', 'lock', '--reason', 'held by backup job', state.lockWt);
    const repo = await service.refreshRepository(state.repoId);
    const wt = findWorktree(repo, state.lockWt);
    assert.equal(wt.locked, true);
    assert.equal(wt.lockReason, 'held by backup job');
    assert.equal(wt.state, 'locked');
    assert.equal(wt.dirty, false);
    await assert.rejects(
      service.removeWorktree({ repoId: state.repoId, path: state.lockWt, force: false }),
      expectCode('WORKTREE_LOCKED'),
    );
    const after = await service.removeWorktree({ repoId: state.repoId, path: state.lockWt, force: true });
    assert.equal(after.worktrees.some((item) => item.path === state.lockWt), false);
    assert.equal(fs.existsSync(state.lockWt), false);
    const branches = await service.listBranches(state.repoId);
    assert.equal(branches.local.find((branch) => branch.name === 'lock-branch')?.usedBy, null);
    await service.deleteBranch({ repoId: state.repoId, name: 'lock-branch', force: false });
  });

  await t.test('missing worktrees are detected, reported and pruned', async () => {
    const created = await service.createWorktree({
      repoId: state.repoId,
      mode: 'new',
      newBranch: 'ephemeral',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'gone-worktree',
    });
    assert.ok(created.worktrees.some((wt) => wt.path === state.goneWt));
    fs.rmSync(state.goneWt, { recursive: true, force: true });
    const repo = await service.refreshRepository(state.repoId);
    const wt = findWorktree(repo, state.goneWt);
    assert.equal(wt.missing, true);
    assert.equal(wt.state, 'missing');
    assert.ok(wt.prunable || wt.error);
    await assert.rejects(
      service.removeWorktree({ repoId: state.repoId, path: state.goneWt, force: false }),
      expectCode('WORKTREE_MISSING'),
    );
    const preview = await service.previewWorktree({
      repoId: state.repoId,
      mode: 'existing',
      branch: 'ephemeral',
      parentDir: worktreesRoot,
      folderName: 'gone-again',
    });
    assert.ok(preview.issues.some((issue) => issue.code === 'BRANCH_IN_USE'));
    const result = await service.pruneWorktrees(state.repoId);
    assert.equal(result.removed, 1);
    assert.equal(result.repository.worktrees.some((item) => item.path === state.goneWt), false);
    assert.equal(result.output.length > 0, true);
    assert.equal((await service.listLogs())[0].action, 'worktree.prune');
  });

  await t.test('creates, renames, tracks and safely deletes branches', async () => {
    let branches = await service.createBranch({ repoId: state.repoId, name: 'release/v1', startRef: 'main' });
    assert.ok(branches.local.some((branch) => branch.name === 'release/v1' && branch.merged === true));
    await assert.rejects(service.createBranch({ repoId: state.repoId, name: 'release/v1', startRef: 'main' }), expectCode('BRANCH_EXISTS'));
    await assert.rejects(service.createBranch({ repoId: state.repoId, name: 'bad name', startRef: 'main' }), expectCode('INVALID_BRANCH'));
    await assert.rejects(service.createBranch({ repoId: state.repoId, name: 'no-base', startRef: 'no-such-ref' }), expectCode('INVALID_REF'));

    branches = await service.renameBranch({ repoId: state.repoId, oldName: 'release/v1', newName: 'release/v1.1' });
    assert.equal(branches.local.some((branch) => branch.name === 'release/v1'), false);
    assert.equal(branches.local.some((branch) => branch.name === 'release/v1.1'), true);
    await assert.rejects(service.renameBranch({ repoId: state.repoId, oldName: 'release/v1.1', newName: 'wip' }), expectCode('BRANCH_EXISTS'));

    branches = await service.trackBranch({ repoId: state.repoId, remoteRef: 'origin/feature/remote', localName: 'tracker' });
    const tracker = branches.local.find((branch) => branch.name === 'tracker');
    assert.ok(tracker);
    assert.equal(tracker.upstream, 'origin/feature/remote');
    assert.equal(tracker.merged, false);
    await assert.rejects(
      service.deleteBranch({ repoId: state.repoId, name: 'tracker', force: false }),
      expectCode('BRANCH_UNMERGED'),
    );
    // A branch used by any worktree is protected even when force is requested.
    await assert.rejects(service.deleteBranch({ repoId: state.repoId, name: 'main', force: true }), expectCode('BRANCH_IN_USE'));
    await assert.rejects(
      service.deleteBranch({ repoId: state.repoId, name: 'feature/remote-local', force: true }),
      expectCode('BRANCH_IN_USE'),
    );
    branches = await service.deleteBranch({ repoId: state.repoId, name: 'tracker', force: true });
    assert.equal(branches.local.some((branch) => branch.name === 'tracker'), false);
    branches = await service.deleteBranch({ repoId: state.repoId, name: 'switch-target', force: false });
    assert.equal(branches.local.some((branch) => branch.name === 'switch-target'), false);
    assert.ok(git(repoPath, 'branch', '--list', 'feature/login').includes('feature/login'));

    const logs = await service.listLogs();
    assert.ok(logs.some((log) => log.action === 'branch.track' && log.success));
    assert.ok(logs.some((log) => log.action === 'branch.delete' && log.success === false && log.error?.includes('未合并')));
    assert.ok(logs.some((log) => log.action === 'branch.rename' && log.success));
  });

  await t.test('detects a worktree whose local branch was removed outside the app', async () => {
    const ghostPath = path.join(worktreesRoot, 'ghost-branch');
    const created = await service.createWorktree({
      repoId: state.repoId,
      mode: 'new',
      newBranch: 'ghost/branch',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'ghost-branch',
    });
    assert.equal(findWorktree(created, ghostPath).branchMissing, false);
    git(repoPath, 'update-ref', '-d', 'refs/heads/ghost/branch');
    const repo = await service.refreshRepository(state.repoId);
    const ghost = findWorktree(repo, ghostPath);
    assert.equal(ghost.branch, 'ghost/branch');
    assert.equal(ghost.branchMissing, true);
    assert.equal(ghost.missing, false);
    const cleaned = await service.removeWorktree({ repoId: state.repoId, path: ghostPath, force: true });
    assert.equal(cleaned.worktrees.some((item) => item.path === ghostPath), false);
  });

  await t.test('settings persist, validate, reset and survive a restart', async () => {
    const updated = await service.updateSettings({
      worktreeRoot: worktreesRoot,
      branchPrefix: 'feat/',
      editorCommand: 'code --wait',
      theme: 'dark',
      autoRefresh: true,
      autoLoadLastRepo: false,
      refreshOnStartup: false,
    });
    assert.equal(updated.theme, 'dark');
    assert.equal(updated.branchPrefix, 'feat/');
    assert.equal(updated.editorCommand, 'code --wait');
    await assert.rejects(service.updateSettings({ editorCommand: '   ' }), expectCode('INVALID_SETTING'));
    await assert.rejects(service.updateSettings({ terminalType: 'custom', terminalCustomCommand: '' }), expectCode('INVALID_SETTING'));
    await service.setLastRepository(state.repoId);
    await service.store.flush();

    const logCount = (await service.listLogs()).length;
    assert.ok(logCount > 5);
    const persistedRaw = JSON.parse(fs.readFileSync(path.join(dataDir, 'state.json'), 'utf8'));
    assert.equal(persistedRaw.settings.theme, 'dark');
    assert.equal(persistedRaw.logs.length, logCount);
    assert.equal(persistedRaw.repositories.length, 1);

    const second = new AppService({ dataDir });
    await second.init();
    assert.equal(second.store.settings.theme, 'dark');
    assert.equal(second.store.settings.branchPrefix, 'feat/');
    assert.equal(second.store.getRepository(state.repoId)?.path, repoPath);
    assert.equal(second.store.logs.length, logCount);
    const boot = await second.bootstrap();
    assert.equal(boot.settings.refreshOnStartup, false);
    assert.equal(boot.repositories[0].loaded, false);
    assert.equal(boot.lastRepoId, state.repoId);
    const refreshed = await second.refreshRepository(state.repoId);
    assert.equal(refreshed.loaded, true);
    assert.equal(refreshed.worktrees.some((wt) => wt.branch === 'feature/remote-local'), true);

    const reset = await second.resetSettings();
    assert.equal(reset.theme, 'system');
    assert.equal(reset.editorCommand, 'code');
    assert.equal(reset.autoRefresh, false);

    const cleared = await second.clearLogs();
    assert.equal(cleared.length, 0);
    assert.equal(second.store.logs.length, 0);

    assert.equal(await second.removeRepository(state.repoId), true);
    assert.equal(fs.existsSync(repoPath), true);
    assert.equal(fs.existsSync(path.join(repoPath, '.git')), true);
    assert.equal((await second.listLogs())[0].action, 'repo.remove');
  });

  await t.test('handles a missing repository and relocates it without losing the record', async () => {
    const moving = path.join(runRoot, 'moving-repo');
    git(runRoot, 'clone', path.join(runRoot, 'origin.git'), moving);
    git(moving, 'config', 'user.email', 'tester@example.com');
    git(moving, 'config', 'user.name', 'GitTree Tester');
    const third = new AppService({ dataDir: path.join(runRoot, 'data-3') });
    await third.init();
    const added = await third.addRepository(moving);
    const moved = path.join(runRoot, 'moved repo');
    fs.renameSync(moving, moved);
    const broken = await third.refreshRepository(added.id);
    assert.equal(broken.missing, true);
    assert.match(broken.error ?? '', /不存在/);
    assert.ok(broken.errorSolution);
    const relocated = await third.relocateRepository(added.id, moved);
    assert.equal(relocated.id, added.id);
    assert.equal(relocated.path, moved);
    assert.equal(relocated.loaded, true);
    assert.equal(relocated.error, undefined);
    assert.equal(relocated.worktrees.length, 1);
    assert.ok(relocated.worktrees[0].branch === 'main');
    const logs = await third.listLogs();
    assert.equal(logs[0].action, 'repo.relocate');
    assert.equal(logs[0].success, true);
  });
});

test('GitTree hardening: concurrency, IPC validation, navigation and state migrations', async (t) => {
  await t.test('mapWithConcurrency bounds 30 tasks to 4 in-flight and preserves order', async () => {
    assert.equal(WORKTREE_SCAN_CONCURRENCY, 4);
    assert.equal(REPOSITORY_REFRESH_CONCURRENCY, 2);
    const items = Array.from({ length: 30 }, (_, index) => index);
    let active = 0;
    let maxActive = 0;
    const results = await mapWithConcurrency(items, 4, async (item, index) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 3));
      active -= 1;
      return `${index}:${item}`;
    });
    assert.equal(results.length, 30);
    assert.equal(results[0], '0:0');
    assert.equal(results[29], '29:29');
    assert.equal(maxActive, 4);
    assert.deepEqual(await mapWithConcurrency([], 4, async () => { throw new Error('should not run'); }), []);

    let started = 0;
    await assert.rejects(
      mapWithConcurrency([1, 2, 3, 4, 5, 6], 2, async (item) => {
        started += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        if (item === 1) throw new Error('boom');
        return item;
      }),
      /boom/,
    );
    assert.ok(started <= 3, `a failing worker should stop new work, started=${started}`);
  });

  await t.test('mapWithConcurrency waits for in-flight work before rejecting', async () => {
    let finished = 0;
    await assert.rejects(
      mapWithConcurrency([1, 2], 2, async (item) => {
        if (item === 1) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          throw new Error('boom');
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
        finished += 1;
        return item;
      }),
      /boom/,
    );
    assert.equal(finished, 1);
  });

  await t.test('refreshAll limits multi-repository scanning to 2 concurrent tasks', async () => {
    const capDir = path.join(runRoot, 'cap-service');
    const capService = new AppService({ dataDir: capDir });
    await capService.init();
    const ids = ['cap-a', 'cap-b', 'cap-c', 'cap-d', 'cap-e'];
    const stored: StoredRepository[] = ids.map((id) => ({
      id,
      path: path.join(runRoot, id),
      name: id,
      addedAt: new Date().toISOString(),
    }));
    capService.store.repositories.push(...stored);
    let active = 0;
    let maxActive = 0;
    (capService as unknown as { refreshRepository: (id: string) => Promise<RepositoryInfo> }).refreshRepository = async (id) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 15));
      active -= 1;
      return {
        id,
        name: id,
        path: path.join(runRoot, id),
        addedAt: stored.find((repo) => repo.id === id)?.addedAt ?? '',
        loaded: true,
        missing: false,
        currentBranch: null,
        worktrees: [],
      };
    };
    const results = await capService.refreshAll();
    assert.equal(results.length, 5);
    assert.equal(maxActive, 2);
    assert.deepEqual(results.map((repo) => repo.id), ids);
  });

  await t.test('IPC argument validation rejects malformed input without coercion', () => {
    assert.ok(IPC_CHANNELS.length >= 30);
    assert.ok(IPC_CHANNELS.includes('worktree:create'));
    const validCreate = {
      repoId: 'repo-1',
      mode: 'new',
      newBranch: 'feature/x',
      baseRef: 'main',
      parentDir: 'C:\\worktrees',
      folderName: 'feature-x',
    };
    const [parsedCreate] = parseIpcArgs('worktree:create', [validCreate]);
    assert.deepEqual(parsedCreate, validCreate);
    assert.deepEqual(parseIpcArgs('worktree:remove', [{ repoId: 'repo-1', path: 'C:\\wt', force: false }]), [
      { repoId: 'repo-1', path: 'C:\\wt', force: false },
    ]);
    assert.deepEqual(parseIpcArgs('repo:set-last', [null]), [null]);
    assert.deepEqual(parseIpcArgs('settings:update', [{ theme: 'dark', autoRefresh: true }]), [
      { theme: 'dark', autoRefresh: true },
    ]);
    const validTaskCreate = {
      repoId: 'repo-1',
      worktreeId: 'worktree-1',
      title: '实现任务面板',
      description: '',
      status: 'todo',
    };
    assert.deepEqual(parseIpcArgs('tasks:create', [validTaskCreate]), [validTaskCreate]);
    assert.deepEqual(parseIpcArgs('tasks:update', ['task-1', { title: '新标题', status: 'review' }]), [
      'task-1',
      { title: '新标题', status: 'review' },
    ]);
    assert.deepEqual(parseIpcArgs('tasks:status', ['task-1', 'completed']), ['task-1', 'completed']);
    assert.deepEqual(parseIpcArgs('tasks:list', ['worktree-1']), ['worktree-1']);
    assert.deepEqual(parseIpcArgs('tasks:open', ['task-1']), ['task-1']);
    assert.deepEqual(parseIpcArgs('tasks:remove', ['task-1']), ['task-1']);
    assert.deepEqual(parseIpcArgs('tasks:reassign', ['task-1', 'repo-1', 'worktree-1']), [
      'task-1',
      'repo-1',
      'worktree-1',
    ]);
    assert.deepEqual(parseIpcArgs('tasks:orphans', []), []);
    assert.deepEqual(parseIpcArgs('tasks:targets', []), []);
    assert.deepEqual(parseIpcArgs('tasks:cleanup-queue', []), []);
    assert.deepEqual(parseIpcArgs('tasks:cleanup-retry', []), []);
    assert.deepEqual(parseIpcArgs('dialog:directory', []), [undefined, undefined]);
    assert.deepEqual(parseIpcArgs('dialog:directory', ['选择文件夹']), ['选择文件夹', undefined]);
    assert.deepEqual(parseIpcArgs('app:bootstrap', []), []);

    const invalidCases: [string, unknown[]][] = [
      ['repo:add-path', ['']],
      ['repo:add-path', [123]],
      ['repo:add-path', [null]],
      ['repo:add-path', ['a', 'extra']],
      ['repo:remove', ['']],
      ['repo:remove', [42]],
      ['repo:set-last', [12]],
      ['worktree:create', [{ ...validCreate, mode: 'bogus' }]],
      ['worktree:create', [{ ...validCreate, newBranch: undefined }]],
      ['worktree:create', [{ ...validCreate, extra: true }]],
      ['worktree:create', [validCreate, 'extra']],
      ['worktree:create', [null]],
      ['worktree:create', [{ ...validCreate, mode: 'existing', newBranch: undefined }]],
      ['worktree:remove', [{ repoId: 'repo-1', path: 'C:\\wt', force: 'true' }]],
      ['worktree:remove', [{ repoId: 1, path: 'C:\\wt', force: false }]],
      ['worktree:remove', [{ repoId: 'repo-1', path: '', force: false }]],
      ['branches:create', [{ repoId: 'repo-1', name: '' }]],
      ['branches:create', [{ repoId: 'repo-1', name: 'main', startRef: 5 }]],
      ['branches:create', [{ repoId: 'repo-1', name: 'main', extra: 'x' }]],
      ['branches:remove', [{ repoId: 'repo-1', name: 'main', force: 1 }]],
      ['branches:remove', [{ repoId: 'repo-1', name: 'main' }]],
      ['branches:rename', [{ repoId: 'repo-1', oldName: 'old' }]],
      ['branches:track', [{ repoId: 'repo-1', remoteRef: 3, localName: 'tracker' }]],
      ['settings:update', [{ theme: 'neon' }]],
      ['settings:update', [{ unknownKey: true }]],
      ['settings:update', [{ autoRefresh: 'yes' }]],
      ['settings:update', [null]],
      ['tasks:create', [{ ...validTaskCreate, title: '' }]],
      ['tasks:create', [{ ...validTaskCreate, title: 'x'.repeat(201) }]],
      ['tasks:create', [{ ...validTaskCreate, description: 'x'.repeat(2001) }]],
      ['tasks:create', [{ ...validTaskCreate, status: 'blocked' }]],
      ['tasks:create', [{ ...validTaskCreate, repoId: 'bad id' }]],
      ['tasks:create', [{ ...validTaskCreate, worktreeId: '' }]],
      ['tasks:create', [{ ...validTaskCreate, extra: true }]],
      ['tasks:update', ['task-1', { title: 'x', worktreeId: 'other' }]],
      ['tasks:update', ['', { title: 'x' }]],
      ['tasks:status', ['task-1', 'blocked']],
      ['tasks:status', ['task-1']],
      ['tasks:list', ['']],
      ['tasks:list', ['worktree-1', 'extra']],
      ['tasks:open', [1]],
      ['tasks:remove', [null]],
      ['tasks:reassign', ['task-1', 'repo-1']],
      ['tasks:reassign', ['task-1', 'bad repo', 'worktree-1']],
      ['tasks:reassign', ['task-1', 'repo-1', '']],
      ['tasks:orphans', ['unexpected']],
      ['tasks:targets', ['unexpected']],
      ['tasks:cleanup-queue', ['unexpected']],
      ['tasks:cleanup-retry', ['unexpected']],
      ['system:open-editor', ['']],
      ['system:open-editor', [42]],
      ['system:open-terminal', [null]],
      ['system:open-folder', ['']],
      ['system:copy', [null]],
      ['logs:list', ['unexpected']],
      ['dialog:directory', ['title', 'path', 'extra']],
      ['dialog:directory', [42, 'path']],
    ];
    for (const [channel, args] of invalidCases) {
      assert.throws(
        () => parseIpcArgs(channel, args),
        (error: unknown) => error instanceof AppError && error.code === 'INVALID_IPC_ARGS',
        `${channel} should reject ${JSON.stringify(args)}`,
      );
    }
    assert.throws(
      () => parseIpcArgs('not:a:channel', []),
      (error: unknown) => error instanceof AppError && error.code === 'IPC_CHANNEL_NOT_ALLOWED',
    );
  });

  await t.test('navigation whitelist compares parsed origins and exact production entry URL', () => {
    const productionEntryUrl = 'file:///F:/Git%20Tree%20Manager/dist/index.html';
    const options = { devServerUrl: undefined, productionEntryUrl };
    assert.equal(isTrustedNavigation(productionEntryUrl, options), true);
    assert.equal(isTrustedNavigation('file:///C:/Windows/win.ini', options), false);
    assert.equal(isTrustedNavigation('file:///F:/Git%20Tree%20Manager/dist/other.html', options), false);
    assert.equal(isTrustedNavigation(`${productionEntryUrl}#/evil`, options), false);
    assert.equal(isTrustedNavigation('https://example.com/', options), false);

    const devServerUrl = 'http://127.0.0.1:5173/';
    const devOptions = { devServerUrl, productionEntryUrl };
    assert.equal(isTrustedNavigation('http://127.0.0.1:5173/', devOptions), true);
    assert.equal(isTrustedNavigation('http://127.0.0.1:5173/src/main.tsx?t=1', devOptions), true);
    assert.equal(isTrustedNavigation('http://127.0.0.1:5174/', devOptions), false);
    assert.equal(isTrustedNavigation('http://localhost:5173/', devOptions), false);
    assert.equal(isTrustedNavigation('https://127.0.0.1:5173/', devOptions), false);
    assert.equal(isTrustedNavigation('http://127.0.0.1:5173.evil.example/', devOptions), false);
    assert.equal(isTrustedNavigation(productionEntryUrl, devOptions), false);
    assert.equal(isTrustedNavigation('not a url', devOptions), false);

    const mainFrame = { frame: 'main' };
    const childFrame = { frame: 'child' };
    assert.equal(isTrustedIpcFrame(mainFrame, mainFrame), true);
    assert.equal(isTrustedIpcFrame(childFrame, mainFrame), false);
    assert.equal(isTrustedIpcFrame(null, mainFrame), false);
    assert.equal(isTrustedIpcFrame(undefined, mainFrame), false);
    assert.equal(isTrustedIpcFrame(mainFrame, null), false);
  });

  await t.test('Windows reserved device names are rejected with or without extensions', async () => {
    for (const name of ['CON', 'con.txt', 'NUL.log', 'COM1', 'com9.cache', 'LPT1.txt', 'CONIN$', 'CONOUT$.txt', 'COM¹.log']) {
      assert.ok(folderNameProblem(name, 'win32'), `${name} should be rejected`);
    }
    for (const name of ['console', 'com10', 'lpt0', 'content.txt', 'nul-notes']) {
      assert.equal(folderNameProblem(name, 'win32'), null, `${name} should be allowed`);
    }
  });

  await t.test('porcelain parsers handle worktree and status records', () => {
    const worktrees = parseWorktreePorcelain(
      'worktree /tmp/alpha\0HEAD aaaa\0branch refs/heads/main\0\0' +
        'worktree /tmp/beta\0HEAD bbbb\0detached\0locked held by backup\0\0',
    );
    assert.equal(worktrees.length, 2);
    assert.equal(path.basename(worktrees[0].path), 'alpha');
    assert.equal(worktrees[0].isMain, true);
    assert.equal(worktrees[0].branch, 'main');
    assert.equal(worktrees[1].isMain, false);
    assert.equal(worktrees[1].detached, true);
    assert.equal(worktrees[1].locked, true);
    assert.equal(worktrees[1].lockReason, 'held by backup');

    const status = parseStatusPorcelainV2(
      '# branch.oid abcdef\0# branch.head feature/x\0# branch.upstream origin/feature/x\0# branch.ab +2 -3\0' +
        '1 M. N... 100644 100644 100644 hh ii src/a.ts\0' +
        '1 .D N... 100644 100644 100644 hh ii src/b.ts\0' +
        '? new.txt\0',
    );
    assert.equal(status.oid, 'abcdef');
    assert.equal(status.head, 'feature/x');
    assert.equal(status.upstream, 'origin/feature/x');
    assert.equal(status.ahead, 2);
    assert.equal(status.behind, 3);
    assert.deepEqual(status.changes.modifiedFiles, ['src/a.ts']);
    assert.deepEqual(status.changes.stagedFiles, ['src/a.ts']);
    assert.deepEqual(status.changes.unstagedFiles, ['src/b.ts']);
    assert.deepEqual(status.changes.deletedFiles, ['src/b.ts']);
    assert.deepEqual(status.changes.untrackedFiles, ['new.txt']);
    assert.deepEqual(status.changes.addedFiles, ['new.txt']);
    assert.equal(status.changes.total, 3);
  });

  await t.test('state migration backs up legacy JSON, rewrites schemaVersion and fills missing settings', async () => {
    const legacyDir = path.join(runRoot, 'migration', 'legacy');
    fs.mkdirSync(legacyDir, { recursive: true });
    const legacyRepo: StoredRepository = {
      id: 'repo-a',
      path: path.join(runRoot, 'legacy-not-on-disk'),
      name: 'Legacy',
      addedAt: '2026-01-01T00:00:00.000Z',
    };
    const legacyLog = {
      id: 'log-1',
      timestamp: '2026-01-01T00:00:01.000Z',
      action: 'repo.add',
      title: '添加仓库',
      target: legacyRepo.path,
      command: 'git -C x rev-parse --show-toplevel',
      output: 'ok',
      success: true,
      durationMs: 12,
    };
    const customRoot = path.join(legacyDir, 'custom-worktrees');
    const legacyState = {
      version: 1,
      repositories: [legacyRepo],
      settings: {
        theme: 'dark',
        branchPrefix: 'feat/',
        worktreeRoot: customRoot,
        editorCommand: 'code --wait',
      },
      logs: [legacyLog],
      lastRepoId: 'repo-a',
    };
    const legacyPath = path.join(legacyDir, 'state.json');
    write(legacyPath, JSON.stringify(legacyState, null, 2));

    const store = new Store(legacyDir);
    await store.load();
    assert.equal(store.readOnly, false);
    assert.equal(store.loadWarning, null);
    assert.equal(store.repositories.length, 1);
    assert.equal(store.repositories[0].id, 'repo-a');
    assert.equal(store.logs.length, 1);
    assert.equal(store.logs[0].id, 'log-1');
    assert.equal(store.lastRepoId, 'repo-a');
    assert.equal(store.settings.theme, 'dark');
    assert.equal(store.settings.branchPrefix, 'feat/');
    assert.equal(store.settings.worktreeRoot, customRoot);
    assert.equal(store.settings.editorCommand, 'code --wait');
    // Missing settings are filled from defaults, existing values are preserved.
    assert.equal(store.settings.autoRefresh, false);
    assert.equal(store.settings.refreshOnStartup, true);
    assert.equal(store.settings.terminalType, 'wt');
    assert.deepEqual(store.tasks, []);

    const backupFiles = fs.readdirSync(legacyDir).filter((name) => name.startsWith('state.backup-v1-'));
    assert.equal(backupFiles.length, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(legacyDir, backupFiles[0]), 'utf8')), legacyState);
    const rewritten = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
    assert.equal(rewritten.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal('version' in rewritten, false);
    assert.equal(rewritten.settings.theme, 'dark');
    assert.equal(rewritten.settings.branchPrefix, 'feat/');
    assert.equal(rewritten.logs.length, 1);
    assert.equal(rewritten.repositories.length, 1);
    assert.deepEqual(rewritten.tasks, []);

    // Loading an up-to-date file again is a no-op: no additional backup, no data loss.
    const second = new Store(legacyDir);
    await second.load();
    assert.equal(second.readOnly, false);
    assert.equal(second.repositories.length, 1);
    assert.equal(second.settings.theme, 'dark');
    assert.equal(fs.readdirSync(legacyDir).filter((name) => name.startsWith('state.backup-')).length, 1);

    // Current schema file is left byte-for-byte alone.
    const currentDir = path.join(runRoot, 'migration', 'current');
    fs.mkdirSync(currentDir, { recursive: true });
    const currentState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      repositories: [legacyRepo],
      settings: { ...createDefaultSettings(path.join(currentDir, 'worktrees')), theme: 'light' as const },
      logs: [legacyLog],
      lastRepoId: 'repo-a',
      tasks: [],
    };
    const currentPath = path.join(currentDir, 'state.json');
    const currentRaw = JSON.stringify(currentState, null, 2);
    write(currentPath, currentRaw);
    const currentStore = new Store(currentDir);
    await currentStore.load();
    assert.equal(currentStore.readOnly, false);
    assert.equal(currentStore.loadWarning, null);
    assert.equal(currentStore.settings.theme, 'light');
    assert.deepEqual(currentStore.tasks, []);
    assert.equal(fs.readFileSync(currentPath, 'utf8'), currentRaw);
    assert.deepEqual(fs.readdirSync(currentDir), ['state.json']);
  });

  await t.test('migrates shipped v1.0.1 (schemaVersion 1) state to v2 while preserving repositories, settings and logs', async () => {
    const v101Dir = path.join(runRoot, 'migration', 'v1.0.1');
    fs.mkdirSync(v101Dir, { recursive: true });
    const worktreeRoot = path.join(v101Dir, 'custom-worktrees');
    const repository: StoredRepository = {
      id: 'repo-v101',
      path: path.join(runRoot, 'v101-repo-not-on-disk'),
      name: 'V101 Project',
      addedAt: '2026-12-01T08:00:00.000Z',
    };
    const logs = [
      {
        id: 'log-v101-1',
        timestamp: '2026-12-17T10:00:00.000Z',
        action: 'worktree.create',
        title: '创建新分支并建立工作区',
        target: 'D:\\worktrees\\feature-login',
        repoId: 'repo-v101',
        repoName: 'V101 Project',
        command: 'git -C "D:\\v101" worktree add -b feature/login "D:\\worktrees\\feature-login" main',
        cwd: 'D:\\v101',
        output: 'HEAD is now at 1234567 initial commit',
        success: true,
        durationMs: 842,
      },
      {
        id: 'log-v101-2',
        timestamp: '2026-12-17T10:05:00.000Z',
        action: 'branch.delete',
        title: '删除本地分支',
        target: 'wip/old',
        repoId: 'repo-v101',
        repoName: 'V101 Project',
        command: 'git -C "D:\\v101" branch -d wip/old',
        cwd: 'D:\\v101',
        output: '',
        error: '分支还有尚未合并的提交。',
        success: false,
        durationMs: 120,
      },
    ];
    const settings: AppSettings = {
      ...createDefaultSettings(worktreeRoot),
      branchPrefix: 'feat/',
      editorCommand: 'code --wait',
      terminalType: 'custom',
      terminalCustomCommand: 'wt.exe',
      theme: 'dark',
      refreshOnStartup: false,
      autoRefresh: true,
      autoLoadLastRepo: false,
    };
    const v101State = {
      schemaVersion: 1,
      repositories: [repository],
      settings,
      logs,
      lastRepoId: repository.id,
    };
    const statePath = path.join(v101Dir, 'state.json');
    const originalRaw = JSON.stringify(v101State, null, 2);
    write(statePath, originalRaw);

    const store = new Store(v101Dir);
    await store.load();
    assert.equal(store.readOnly, false);
    assert.equal(store.loadWarning, null);
    assert.deepEqual(store.repositories, [repository]);
    assert.deepEqual(store.settings, settings);
    assert.deepEqual(store.logs, logs);
    assert.equal(store.lastRepoId, repository.id);
    assert.deepEqual(store.tasks, []);

    const backups = fs.readdirSync(v101Dir).filter((name) => name.startsWith('state.backup-v1-'));
    assert.equal(backups.length, 1);
    const backupRaw = fs.readFileSync(path.join(v101Dir, backups[0]), 'utf8');
    assert.equal(backupRaw, originalRaw, 'backup must contain the exact original v1.0.1 bytes');
    assert.equal('tasks' in JSON.parse(backupRaw), false);

    const rewrittenRaw = fs.readFileSync(statePath, 'utf8');
    const rewritten = JSON.parse(rewrittenRaw);
    assert.equal(rewritten.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(rewritten.tasks, []);
    assert.deepEqual(rewritten.repositories, [repository]);
    assert.deepEqual(rewritten.settings, settings);
    assert.deepEqual(rewritten.logs, logs);
    assert.equal(rewritten.lastRepoId, repository.id);
    assert.equal('version' in rewritten, false);

    // Reloading v2 must not create another backup or change the data.
    const reloaded = new Store(v101Dir);
    await reloaded.load();
    assert.equal(reloaded.readOnly, false);
    assert.deepEqual(reloaded.repositories, [repository]);
    assert.deepEqual(reloaded.settings, settings);
    assert.deepEqual(reloaded.logs, logs);
    assert.deepEqual(reloaded.tasks, []);
    assert.equal(fs.readdirSync(v101Dir).filter((name) => name.startsWith('state.backup-')).length, 1);
    assert.equal(fs.readFileSync(statePath, 'utf8'), rewrittenRaw);
  });

  await t.test('migrates schemaVersion 2 state to v3 with empty bindings and cleanup queue', async () => {
    const dir = path.join(runRoot, 'migration', 'v2-to-v3');
    fs.mkdirSync(dir, { recursive: true });
    const repository: StoredRepository = {
      id: 'repo-v2',
      path: path.join(runRoot, 'v2-repo-not-on-disk'),
      name: 'V2 Project',
      addedAt: '2026-12-18T08:00:00.000Z',
    };
    const task: WorktreeTask = {
      id: 'task-v2',
      worktreeId: 'worktree-v2',
      title: 'v2 任务',
      description: '升级到 v3 时保留',
      status: 'in-progress',
      createdAt: '2026-12-18T08:10:00.000Z',
      updatedAt: '2026-12-18T08:20:00.000Z',
      lastOpenedAt: null,
    };
    const log = {
      id: 'log-v2',
      timestamp: '2026-12-18T08:15:00.000Z',
      action: 'repo.add',
      title: '添加仓库',
      target: repository.path,
      command: 'git --version',
      output: 'ok',
      success: true,
      durationMs: 5,
    };
    const settings = { ...createDefaultSettings(path.join(dir, 'worktrees')), theme: 'dark' as const };
    const v2State = {
      schemaVersion: 2,
      repositories: [repository],
      settings,
      logs: [log],
      lastRepoId: repository.id,
      tasks: [task],
    };
    const statePath = path.join(dir, 'state.json');
    const originalRaw = JSON.stringify(v2State, null, 2);
    write(statePath, originalRaw);

    const store = new Store(dir);
    await store.load();
    assert.equal(store.readOnly, false);
    assert.equal(store.loadWarning, null);
    assert.deepEqual(store.repositories, [repository]);
    assert.deepEqual(store.settings, settings);
    assert.deepEqual(store.logs, [log]);
    assert.equal(store.lastRepoId, repository.id);
    assert.deepEqual(store.tasks, [task]);
    assert.deepEqual(store.worktreeBindings, []);
    assert.deepEqual(store.taskCleanupQueue, []);

    const backups = fs.readdirSync(dir).filter((name) => name.startsWith('state.backup-v2-'));
    assert.equal(backups.length, 1);
    assert.equal(fs.readFileSync(path.join(dir, backups[0]), 'utf8'), originalRaw);
    const rewritten = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(rewritten.schemaVersion, 3);
    assert.deepEqual(rewritten.repositories, [repository]);
    assert.deepEqual(rewritten.settings, settings);
    assert.deepEqual(rewritten.logs, [log]);
    assert.equal(rewritten.lastRepoId, repository.id);
    assert.deepEqual(rewritten.tasks, [task]);
    assert.deepEqual(rewritten.worktreeBindings, []);
    assert.deepEqual(rewritten.taskCleanupQueue, []);

    const reloaded = new Store(dir);
    await reloaded.load();
    assert.equal(reloaded.readOnly, false);
    assert.deepEqual(reloaded.tasks, [task]);
    assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith('state.backup-')).length, 1);
  });

  await t.test('fresh installs start with an empty task list and persist schemaVersion 2 with tasks', async () => {
    const freshDir = path.join(runRoot, 'migration', 'fresh-v2');
    fs.mkdirSync(freshDir, { recursive: true });
    const store = new Store(freshDir);
    await store.load();
    assert.equal(store.readOnly, false);
    assert.equal(store.loadWarning, null);
    assert.deepEqual(store.repositories, []);
    assert.deepEqual(store.logs, []);
    assert.deepEqual(store.tasks, []);
    assert.equal(fs.existsSync(path.join(freshDir, 'state.json')), false);

    await store.persist();
    await store.flush();
    const saved = JSON.parse(fs.readFileSync(path.join(freshDir, 'state.json'), 'utf8'));
    assert.equal(saved.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(saved.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(saved.tasks, []);
    assert.deepEqual(saved.repositories, []);
    assert.deepEqual(saved.logs, []);
    assert.equal(saved.lastRepoId, null);

    const reloaded = new Store(freshDir);
    await reloaded.load();
    assert.equal(reloaded.readOnly, false);
    assert.deepEqual(reloaded.tasks, []);

    // AppService keeps using Store in the same way and sees an empty task collection on a new install.
    const service = new AppService({ dataDir: path.join(runRoot, 'migration', 'fresh-v2-service') });
    await service.init();
    assert.deepEqual(service.store.tasks, []);
  });

  await t.test('v2 task data round-trips through save/load and only fixed statuses survive validation', async () => {
    assert.deepEqual([...WORKTREE_TASK_STATUSES], ['todo', 'in-progress', 'review', 'completed']);
    const taskDir = path.join(runRoot, 'migration', 'v2-tasks');
    fs.mkdirSync(taskDir, { recursive: true });
    const store = new Store(taskDir);
    await store.load();
    const repository: StoredRepository = {
      id: 'repo-task',
      path: path.join(runRoot, 'task-repo-not-on-disk'),
      name: 'Task Repo',
      addedAt: '2026-12-18T00:00:00.000Z',
    };
    store.repositories = [repository];
    store.settings = { ...store.settings, theme: 'dark', branchPrefix: 'task/' };
    store.lastRepoId = repository.id;

    const tasks: WorktreeTask[] = [
      {
        id: 'task-1',
        worktreeId: 'worktree-a',
        title: '实现任务数据层',
        description: '扩展共享类型、PersistedState 与迁移。',
        status: 'todo',
        createdAt: '2026-12-18T09:00:00.000Z',
        updatedAt: '2026-12-18T09:10:00.000Z',
        lastOpenedAt: null,
      },
      {
        id: 'task-2',
        worktreeId: 'worktree-a',
        title: '接入任务面板',
        description: '',
        status: 'in-progress',
        createdAt: '2026-12-18T09:20:00.000Z',
        updatedAt: '2026-12-18T09:25:00.000Z',
        lastOpenedAt: '2026-12-18T10:00:00.000Z',
      },
      {
        id: 'task-3',
        worktreeId: 'worktree-b',
        title: 'Review migration plan',
        description: '第一行\n第二行，保留换行与内容。',
        status: 'review',
        createdAt: '2026-12-18T09:30:00.000Z',
        updatedAt: '2026-12-18T09:40:00.000Z',
        lastOpenedAt: '2026-12-18T10:05:00.000Z',
      },
      {
        id: 'task-4',
        worktreeId: 'worktree-c',
        title: '完成数据层',
        description: '所有状态均已覆盖。',
        status: 'completed',
        createdAt: '2026-12-18T09:45:00.000Z',
        updatedAt: '2026-12-18T10:10:00.000Z',
        lastOpenedAt: '2026-12-18T10:10:00.000Z',
      },
    ];
    for (const task of tasks) await store.addTask(task);
    await store.flush();

    const statePath = path.join(taskDir, 'state.json');
    const saved = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    assert.equal(saved.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(saved.tasks, tasks);
    assert.deepEqual(saved.repositories, [repository]);
    assert.equal(saved.settings.theme, 'dark');
    assert.equal(saved.settings.branchPrefix, 'task/');
    assert.equal(saved.lastRepoId, repository.id);
    assert.deepEqual(fs.readdirSync(taskDir), ['state.json']);

    const reloaded = new Store(taskDir);
    await reloaded.load();
    assert.equal(reloaded.readOnly, false);
    assert.equal(reloaded.loadWarning, null);
    assert.deepEqual(reloaded.tasks, tasks);
    assert.deepEqual(reloaded.repositories, [repository]);
    assert.equal(reloaded.lastRepoId, repository.id);

    // Updating a task and persisting again keeps every task on disk.
    await reloaded.updateTask(tasks[1].id, {
      status: 'completed',
      updatedAt: '2026-12-18T11:00:00.000Z',
      lastOpenedAt: '2026-12-18T11:00:00.000Z',
    });
    await reloaded.flush();
    const third = new Store(taskDir);
    await third.load();
    assert.equal(third.tasks.length, 4);
    assert.equal(third.tasks[1].status, 'completed');
    assert.deepEqual(third.tasks.map((task) => task.id), ['task-1', 'task-2', 'task-3', 'task-4']);

    // Validation: all four valid statuses survive; invalid status / incomplete / duplicate entries are dropped.
    const outcome = migrateState(
      {
        schemaVersion: CURRENT_SCHEMA_VERSION,
        repositories: [repository],
        settings: store.settings,
        logs: [],
        lastRepoId: repository.id,
        tasks: [
          tasks[0],
          { ...tasks[1], status: 'blocked' },
          { id: 'incomplete-task' },
          { ...tasks[2], id: tasks[0].id },
          tasks[3],
        ],
      },
      createDefaultSettings(taskDir),
    );
    assert.deepEqual(outcome.state.tasks, [tasks[0], tasks[3]]);
    assert.equal(outcome.needsRewrite, false);
  });

  await t.test('task schema migration failures protect the original state file', async () => {
    for (const [label, schemaVersion] of [
      ['v1-invalid-tasks', 1],
      ['v2-invalid-tasks', 2],
    ] as const) {
      const dir = path.join(runRoot, 'migration', label);
      fs.mkdirSync(dir, { recursive: true });
      const statePath = path.join(dir, 'state.json');
      const raw = JSON.stringify(
        {
          schemaVersion,
          repositories: [
            { id: 'repo-safe', path: 'D:\\safe-repo', name: 'Safe Repo', addedAt: '2026-12-18T00:00:00.000Z' },
          ],
          settings: { theme: 'dark' },
          logs: [{ id: 'log-safe', action: 'repo.add' }],
          lastRepoId: 'repo-safe',
          tasks: 'not-an-array',
        },
        null,
        2,
      );
      write(statePath, raw);
      const store = new Store(dir);
      await store.load();
      assert.equal(store.readOnly, true, label);
      assert.match(store.loadWarning ?? '', /原始文件保持不变/);
      assert.match(store.loadWarning ?? '', /tasks/);
      assert.deepEqual(store.tasks, []);
      assert.equal(fs.readFileSync(statePath, 'utf8'), raw);
      await store.persist();
      await store.flush();
      assert.equal(fs.readFileSync(statePath, 'utf8'), raw);
      assert.deepEqual(fs.readdirSync(dir), ['state.json']);
    }
  });

  await t.test('state read failures other than ENOENT enter read-only protection', async () => {
    const dir = path.join(runRoot, 'hardening', 'state-read-error');
    const statePath = path.join(dir, 'state.json');
    fs.mkdirSync(statePath, { recursive: true });
    const markerPath = path.join(statePath, 'keep.txt');
    write(markerPath, 'keep');
    const store = new Store(dir);
    await store.load();
    assert.equal(store.readOnly, true);
    assert.match(store.loadWarning ?? '', /无法读取本地数据文件/);
    assert.match(store.loadWarning ?? '', /原文件保持不变/);
    assert.deepEqual(store.tasks, []);
    await assert.rejects(
      store.addTask({
        id: 'readonly-read-error',
        worktreeId: 'worktree-read-error',
        title: '不应写入',
        description: '',
        status: 'todo',
        createdAt: '2026-12-18T00:00:00.000Z',
        updatedAt: '2026-12-18T00:00:00.000Z',
        lastOpenedAt: null,
      }),
      expectCode('STATE_READ_ONLY'),
    );
    await store.persist();
    assert.equal(fs.readFileSync(markerPath, 'utf8'), 'keep');
    assert.equal(fs.statSync(statePath).isDirectory(), true);
  });

  await t.test('failed task persistence rolls back in-memory add, update and delete', async () => {
    const dir = path.join(runRoot, 'hardening', 'task-write-failure');
    fs.mkdirSync(dir, { recursive: true });
    const store = new Store(dir);
    await store.load();
    const baseTask: WorktreeTask = {
      id: 'task-write-failure',
      worktreeId: 'worktree-write-failure',
      title: '原始标题',
      description: '',
      status: 'todo',
      createdAt: '2026-12-18T00:00:00.000Z',
      updatedAt: '2026-12-18T00:00:00.000Z',
      lastOpenedAt: null,
    };
    const added = await store.addTask(baseTask);
    const statePath = path.join(dir, 'state.json');
    const savedCopy = path.join(dir, 'state.before-failure.json');
    fs.renameSync(statePath, savedCopy);
    // A directory at state.json makes the atomic rename fail deterministically on every platform.
    fs.mkdirSync(statePath);

    await assert.rejects(
      store.addTask({ ...baseTask, id: 'task-should-rollback', title: '应回滚' }),
      expectCode('STATE_WRITE_FAILED'),
    );
    assert.deepEqual(store.tasks, [added]);
    await assert.rejects(store.updateTask(baseTask.id, { title: '不应生效' }), expectCode('STATE_WRITE_FAILED'));
    assert.deepEqual(store.getTaskById(baseTask.id), added);
    await assert.rejects(store.deleteTask(baseTask.id), expectCode('STATE_WRITE_FAILED'));
    assert.deepEqual(store.getTaskById(baseTask.id), added);

    fs.rmdirSync(statePath);
    try {
      fs.unlinkSync(`${statePath}.${process.pid}.tmp`);
    } catch {
      // The failed rename may or may not have left a temporary file behind.
    }
    await store.persist();
    const reloaded = new Store(dir);
    await reloaded.load();
    assert.equal(reloaded.readOnly, false);
    assert.deepEqual(reloaded.tasks, [added]);
    assert.equal(fs.existsSync(savedCopy), true);
  });

  await t.test('future schema versions and failed migrations keep the original file untouched', async () => {
    const defaults = createDefaultSettings(path.join(runRoot, 'migration-defaults'));
    const futureState = {
      schemaVersion: 999,
      repositories: [{ id: 'repo-future', path: 'F:\\future', name: 'Future', addedAt: '2026-01-01T00:00:00.000Z' }],
      settings: { theme: 'dark' },
      logs: [{ id: 'log-future' }],
      lastRepoId: 'repo-future',
    };
    assert.throws(
      () => migrateState(futureState, defaults),
      (error: unknown) => error instanceof FutureSchemaError && error.schemaVersion === 999,
    );

    const futureDir = path.join(runRoot, 'migration', 'future');
    fs.mkdirSync(futureDir, { recursive: true });
    const futurePath = path.join(futureDir, 'state.json');
    const futureRaw = JSON.stringify(futureState, null, 2);
    write(futurePath, futureRaw);
    const futureStore = new Store(futureDir);
    await futureStore.load();
    assert.equal(futureStore.readOnly, true);
    assert.match(futureStore.loadWarning ?? '', /999/);
    assert.match(futureStore.loadWarning ?? '', /只读保护模式/);
    assert.equal(futureStore.repositories.length, 0);
    assert.deepEqual(futureStore.tasks, []);
    assert.equal(fs.readFileSync(futurePath, 'utf8'), futureRaw);
    // Persisting in protection mode must not overwrite the future-version file.
    await futureStore.persist();
    await futureStore.flush();
    await futureStore.addLog({
      id: 'would-overwrite',
      timestamp: new Date().toISOString(),
      action: 'repo.add',
      title: 'x',
      target: 'x',
      command: 'x',
      output: '',
      success: true,
      durationMs: 1,
    });
    assert.equal(fs.readFileSync(futurePath, 'utf8'), futureRaw);
    assert.deepEqual(fs.readdirSync(futureDir), ['state.json']);

    const brokenDir = path.join(runRoot, 'migration', 'broken');
    fs.mkdirSync(brokenDir, { recursive: true });
    const brokenPath = path.join(brokenDir, 'state.json');
    const brokenRaw = JSON.stringify({ version: 1, repositories: 'not-an-array', settings: {}, logs: [] }, null, 2);
    write(brokenPath, brokenRaw);
    const brokenStore = new Store(brokenDir);
    await brokenStore.load();
    assert.equal(brokenStore.readOnly, true);
    assert.match(brokenStore.loadWarning ?? '', /原始文件保持不变/);
    assert.match(brokenStore.loadWarning ?? '', /repositories/);
    assert.equal(brokenStore.repositories.length, 0);
    assert.deepEqual(brokenStore.tasks, []);
    assert.equal(fs.readFileSync(brokenPath, 'utf8'), brokenRaw);
    await brokenStore.persist();
    assert.equal(fs.readFileSync(brokenPath, 'utf8'), brokenRaw);
    assert.deepEqual(fs.readdirSync(brokenDir), ['state.json']);
  });

  await t.test('corrupt JSON is preserved as state.corrupt-*.json before starting fresh', async () => {
    const corruptDir = path.join(runRoot, 'migration', 'corrupt');
    fs.mkdirSync(corruptDir, { recursive: true });
    const corruptPath = path.join(corruptDir, 'state.json');
    const corruptRaw = '{ this is definitely not valid JSON';
    write(corruptPath, corruptRaw);
    const store = new Store(corruptDir);
    await store.load();
    assert.equal(store.readOnly, false);
    assert.match(store.loadWarning ?? '', /state\.corrupt-/);
    assert.equal(fs.existsSync(corruptPath), false);
    const corruptFiles = fs.readdirSync(corruptDir).filter((name) => name.startsWith('state.corrupt-'));
    assert.equal(corruptFiles.length, 1);
    assert.equal(fs.readFileSync(path.join(corruptDir, corruptFiles[0]), 'utf8'), corruptRaw);
    assert.equal(store.repositories.length, 0);
    await store.persist();
    const fresh = JSON.parse(fs.readFileSync(corruptPath, 'utf8'));
    assert.equal(fresh.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.equal(fs.readFileSync(path.join(corruptDir, corruptFiles[0]), 'utf8'), corruptRaw);
  });
});

test('GitTree v1.2 task management backend', async (t) => {
  const sleep = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const suiteRoot = path.join(runRoot, 'task-suite');

  const initTaskRepo = (repoDir: string, branches: string[]): void => {
    fs.mkdirSync(repoDir, { recursive: true });
    git(repoDir, 'init', '-b', 'main');
    git(repoDir, 'config', 'user.email', 'tester@example.com');
    git(repoDir, 'config', 'user.name', 'GitTree Tester');
    write(path.join(repoDir, 'README.md'), '# Task fixture repository\n');
    git(repoDir, 'add', '.');
    git(repoDir, 'commit', '-m', 'initial commit');
    for (const branch of branches) git(repoDir, 'branch', branch, 'main');
  };

  const setupMainEnv = async (root: string) => {
    const repoPath = path.join(root, 'repo');
    initTaskRepo(repoPath, ['feature/a', 'feature/b']);
    const worktreesRoot = path.join(root, 'worktrees');
    fs.mkdirSync(worktreesRoot, { recursive: true });
    const dataDir = path.join(root, 'data');
    const service = new AppService({ dataDir });
    await service.init();
    let repository = await service.addRepository(repoPath);
    const repoId = repository.id;
    const mainWorktree = repository.worktrees.find((item) => item.isMain);
    assert.ok(mainWorktree, 'main worktree should be reported');
    repository = await service.createWorktree({
      repoId,
      mode: 'existing',
      branch: 'feature/a',
      parentDir: worktreesRoot,
      folderName: 'wt-a',
    });
    const wtA = findWorktree(repository, path.join(worktreesRoot, 'wt-a'));
    repository = await service.createWorktree({
      repoId,
      mode: 'existing',
      branch: 'feature/b',
      parentDir: worktreesRoot,
      folderName: 'wt-b',
    });
    const wtB = findWorktree(repository, path.join(worktreesRoot, 'wt-b'));
    return { root, repoPath, worktreesRoot, dataDir, service, repoId, mainWorktree, wtA, wtB };
  };

  const env = await setupMainEnv(path.join(suiteRoot, 'main-env'));
  const { service, repoId, wtA, wtB, mainWorktree, repoPath, worktreesRoot, dataDir } = env;
  const statePath = path.join(dataDir, 'state.json');
  const state: { taskA1?: WorktreeTask; taskA2?: WorktreeTask; taskB1?: WorktreeTask } = {};

  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8'));

  await t.test('creates multiple tasks for one worktree and isolates tasks across worktrees', async () => {
    const taskA1 = await service.createTask({
      repoId,
      worktreeId: wtA.id,
      title: '实现任务后端',
      description: 'Store 与 AppService 任务接口',
    });
    assert.ok(taskA1.id.length > 0);
    assert.equal(taskA1.worktreeId, wtA.id);
    assert.equal(taskA1.title, '实现任务后端');
    assert.equal(taskA1.description, 'Store 与 AppService 任务接口');
    assert.equal(taskA1.status, 'todo');
    assert.equal(taskA1.lastOpenedAt, null);
    assert.equal(taskA1.createdAt, taskA1.updatedAt);
    assert.ok(Number.isFinite(Date.parse(taskA1.createdAt)));

    await sleep(5);
    const taskA2 = await service.createTask({
      repoId,
      worktreeId: wtA.id,
      title: '  第二项任务  ',
      description: '',
    });
    assert.equal(taskA2.title, '第二项任务', 'title should be trimmed');
    assert.equal(taskA2.description, '');
    assert.equal(taskA2.status, 'todo');
    assert.notEqual(taskA2.id, taskA1.id);
    assert.equal(taskA2.createdAt, taskA2.updatedAt);

    const taskB1 = await service.createTask({ repoId, worktreeId: wtB.id, title: 'B 工作区任务' });
    assert.equal(taskB1.worktreeId, wtB.id);

    assert.deepEqual((await service.listTasks(wtA.id)).map((task) => task.id), [taskA1.id, taskA2.id]);
    assert.deepEqual((await service.listTasks(wtB.id)).map((task) => task.id), [taskB1.id]);
    assert.deepEqual(await service.listTasks(mainWorktree.id), []);
    assert.equal((await service.listTasks(wtA.id)).some((task) => task.id === taskB1.id), false);

    // Store never exposes its internal task objects: mutating returned data has no effect.
    const listed = await service.listTasks(wtA.id);
    listed[0].title = '外部篡改';
    listed.push({ ...taskA1, id: 'injected-task' });
    assert.equal((await service.listTasks(wtA.id))[0].title, '实现任务后端');
    assert.equal((await service.listTasks(wtA.id)).length, 2);
    const storeCopy = service.store.getTaskById(taskA1.id);
    assert.ok(storeCopy);
    storeCopy.title = 'Storage tamper';
    assert.equal(service.store.getTaskById(taskA1.id)?.title, '实现任务后端');
    assert.equal(service.store.getTaskById('missing-task'), undefined);

    // Task writes only change state.json, never Git metadata or the worktree directories.
    const saved = readState();
    assert.equal(saved.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(saved.tasks.map((task: WorktreeTask) => task.id).sort(), [taskA1.id, taskA2.id, taskB1.id].sort());
    assert.equal(git(wtA.path, 'status', '--porcelain'), '');
    assert.equal(git(wtB.path, 'status', '--porcelain'), '');
    const userVisibleFiles = (dir: string) => fs.readdirSync(dir).filter((name) => name !== '.git').sort().join(',');
    assert.equal(userVisibleFiles(wtA.path), 'README.md');
    assert.equal(userVisibleFiles(wtB.path), 'README.md');

    state.taskA1 = taskA1;
    state.taskA2 = taskA2;
    state.taskB1 = taskB1;
  });

  await t.test('validates task creation input and requires an existing worktree', async () => {
    await assert.rejects(
      service.createTask({ repoId: 'no-such-repo', worktreeId: wtA.id, title: 'x' }),
      expectCode('REPO_NOT_FOUND'),
    );
    await assert.rejects(
      service.createTask({ repoId, worktreeId: 'no-such-worktree', title: 'x' }),
      expectCode('WORKTREE_NOT_FOUND'),
    );
    await assert.rejects(service.createTask({ repoId, worktreeId: wtA.id, title: '' }), expectCode('INVALID_TASK_TITLE'));
    await assert.rejects(service.createTask({ repoId, worktreeId: wtA.id, title: '   ' }), expectCode('INVALID_TASK_TITLE'));
    await assert.rejects(
      service.createTask({ repoId, worktreeId: wtA.id, title: 'x'.repeat(101) }),
      expectCode('INVALID_TASK_TITLE'),
    );
    await assert.rejects(
      service.createTask({ repoId, worktreeId: wtA.id, title: 123 as unknown as string }),
      expectCode('INVALID_TASK_TITLE'),
    );
    await assert.rejects(
      service.createTask({ repoId, worktreeId: wtA.id, title: 'ok', description: 'd'.repeat(2001) }),
      expectCode('INVALID_TASK_DESCRIPTION'),
    );
    await assert.rejects(
      service.createTask({ repoId, worktreeId: wtA.id, title: 'ok', description: 123 as unknown as string }),
      expectCode('INVALID_TASK_DESCRIPTION'),
    );
    await assert.rejects(
      service.createTask({ repoId, worktreeId: wtA.id, title: 'ok', status: 'blocked' as never }),
      expectCode('INVALID_TASK_STATUS'),
    );
    assert.equal((await service.listTasks(wtA.id)).length, 2, 'invalid creates must not add tasks');

    // Exact boundary values are accepted; status on creation is optional and validated when supplied.
    const boundary = await service.createTask({
      repoId,
      worktreeId: wtA.id,
      title: '标'.repeat(100),
      description: '描'.repeat(2000),
      status: 'review',
    });
    assert.equal(boundary.title.length, 100);
    assert.equal(boundary.description.length, 2000);
    assert.equal(boundary.status, 'review');
    assert.equal(await service.deleteTask(boundary.id), true);
    assert.equal((await service.listTasks(wtA.id)).length, 2);

    // A worktree that has been deleted (and is no longer listed by Git) cannot receive new tasks.
    const tempPath = path.join(worktreesRoot, 'wt-removed-before-task');
    let repository = await service.createWorktree({
      repoId,
      mode: 'new',
      newBranch: 'task/removed-target',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'wt-removed-before-task',
    });
    const tempWt = findWorktree(repository, tempPath);
    repository = await service.removeWorktree({ repoId, path: tempPath, force: false });
    assert.equal(repository.worktrees.some((item) => item.id === tempWt.id), false);
    await assert.rejects(
      service.createTask({ repoId, worktreeId: tempWt.id, title: '不应创建' }),
      expectCode('WORKTREE_NOT_FOUND'),
    );
    assert.deepEqual(await service.listTasks(tempWt.id), []);
  });

  await t.test('createTask validates a worktree with a single lightweight git query', async () => {
    const originalRun = service.runner.run;
    const calls: string[][] = [];
    service.runner.run = async (args, options) => {
      calls.push(args);
      return originalRun.call(service.runner, args, options);
    };
    try {
      const task = await service.createTask({ repoId, worktreeId: wtA.id, title: '单次扫描验证' });
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].slice(-4), ['worktree', 'list', '--porcelain', '-z']);
      await service.deleteTask(task.id);
    } finally {
      service.runner.run = originalRun;
    }
    assert.deepEqual((await service.listTasks(wtA.id)).map((item) => item.id), [state.taskA1!.id, state.taskA2!.id]);
  });

  await t.test('updates title and description, preserves immutable fields and updates updatedAt', async () => {
    const original = state.taskA1;
    assert.ok(original);
    await sleep(10);
    const updated = await service.updateTask(original.id, {
      title: '  更新后的标题  ',
      description: '更新后的描述',
    });
    assert.equal(updated.id, original.id);
    assert.equal(updated.worktreeId, original.worktreeId);
    assert.equal(updated.title, '更新后的标题');
    assert.equal(updated.description, '更新后的描述');
    assert.equal(updated.status, original.status);
    assert.equal(updated.createdAt, original.createdAt);
    assert.equal(updated.lastOpenedAt, original.lastOpenedAt);
    assert.ok(updated.updatedAt > original.updatedAt);

    await sleep(6);
    const descriptionOnly = await service.updateTask(original.id, { description: '只修改描述' });
    assert.equal(descriptionOnly.title, '更新后的标题');
    assert.equal(descriptionOnly.description, '只修改描述');
    assert.equal(descriptionOnly.createdAt, original.createdAt);
    assert.ok(descriptionOnly.updatedAt > updated.updatedAt);

    const snapshot = service.store.getTaskById(original.id);
    const forbiddenInputs: Record<string, unknown>[] = [
      { id: 'hacked' },
      { taskId: 'hacked' },
      { worktreeId: wtB.id },
      { createdAt: '2000-01-01T00:00:00.000Z' },
      { lastOpenedAt: '2026-01-01T00:00:00.000Z' },
    ];
    for (const forbidden of forbiddenInputs) {
      await assert.rejects(
        service.updateTask(original.id, { title: '不应生效', ...forbidden } as never),
        expectCode('TASK_FIELD_NOT_EDITABLE'),
      );
    }
    await assert.rejects(
      service.updateTask(original.id, { unknownField: 'x' } as never),
      expectCode('INVALID_TASK_UPDATE'),
    );
    await assert.rejects(service.updateTask(original.id, {}), expectCode('INVALID_TASK_UPDATE'));
    await assert.rejects(service.updateTask(original.id, { title: '   ' }), expectCode('INVALID_TASK_TITLE'));
    await assert.rejects(service.updateTask(original.id, { title: 'x'.repeat(101) }), expectCode('INVALID_TASK_TITLE'));
    await assert.rejects(
      service.updateTask(original.id, { description: 'd'.repeat(2001) }),
      expectCode('INVALID_TASK_DESCRIPTION'),
    );
    await assert.rejects(
      service.updateTask(original.id, { status: 'blocked' as never }),
      expectCode('INVALID_TASK_STATUS'),
    );
    assert.deepEqual(service.store.getTaskById(original.id), snapshot, 'failed updates must not change the task');
    state.taskA1 = descriptionOnly;
  });

  await t.test('supports all four statuses, rejects invalid statuses and records lastOpenedAt only via markTaskOpened', async () => {
    let task = state.taskA2;
    assert.ok(task);
    for (const status of WORKTREE_TASK_STATUSES) {
      await sleep(6);
      const previousUpdatedAt = task.updatedAt;
      const next = await service.updateTaskStatus(task.id, status);
      assert.equal(next.status, status);
      assert.equal(next.title, task.title);
      assert.equal(next.description, task.description);
      assert.equal(next.createdAt, task.createdAt);
      assert.equal(next.lastOpenedAt, null);
      assert.ok(next.updatedAt > previousUpdatedAt);
      task = next;
    }
    state.taskA2 = task;

    const beforeInvalid = service.store.getTaskById(task.id);
    for (const invalid of ['blocked', '', 'in_progress', undefined, null, 3]) {
      await assert.rejects(
        service.updateTaskStatus(task.id, invalid as never),
        expectCode('INVALID_TASK_STATUS'),
      );
    }
    assert.deepEqual(service.store.getTaskById(task.id), beforeInvalid);

    await sleep(8);
    const opened = await service.markTaskOpened(task.id);
    assert.ok(opened.lastOpenedAt);
    assert.ok(Number.isFinite(Date.parse(opened.lastOpenedAt)));
    assert.equal(opened.updatedAt, task.updatedAt, 'opening a task must not change updatedAt');
    assert.equal(opened.createdAt, task.createdAt);
    assert.equal(opened.status, task.status);
    assert.equal(opened.title, task.title);

    await sleep(8);
    const openedAgain = await service.markTaskOpened(task.id);
    assert.ok(openedAgain.lastOpenedAt && opened.lastOpenedAt);
    assert.ok(openedAgain.lastOpenedAt > opened.lastOpenedAt);
    assert.equal(openedAgain.updatedAt, task.updatedAt);
    state.taskA2 = openedAgain;
  });

  await t.test('deletes tasks and reports structured errors for missing tasks', async () => {
    const target = state.taskA1;
    assert.ok(target);
    assert.equal(await service.deleteTask(target.id), true);
    assert.equal(service.store.getTaskById(target.id), undefined);
    assert.deepEqual((await service.listTasks(wtA.id)).map((task) => task.id), [state.taskA2!.id]);
    assert.equal(await service.deleteTask(target.id).then(() => false, (error: AppError) => error.code === 'TASK_NOT_FOUND'), true);
    await assert.rejects(service.updateTask(target.id, { title: '已删除' }), expectCode('TASK_NOT_FOUND'));
    await assert.rejects(service.updateTaskStatus(target.id, 'todo'), expectCode('TASK_NOT_FOUND'));
    await assert.rejects(service.markTaskOpened(target.id), expectCode('TASK_NOT_FOUND'));
    assert.deepEqual(await service.listTasks('worktree-without-tasks'), []);
    state.taskA1 = undefined;
  });

  await t.test('persists tasks and reloads them intact without changing schemaVersion', async () => {
    await service.store.flush();
    const expectedA = await service.listTasks(wtA.id);
    const expectedB = await service.listTasks(wtB.id);
    const saved = readState();
    assert.equal(saved.schemaVersion, CURRENT_SCHEMA_VERSION);
    assert.deepEqual(saved.tasks, service.store.tasks);

    const reloaded = new AppService({ dataDir });
    await reloaded.init();
    assert.equal(reloaded.store.readOnly, false);
    assert.deepEqual(await reloaded.listTasks(wtA.id), expectedA);
    assert.deepEqual(await reloaded.listTasks(wtB.id), expectedB);
    assert.deepEqual(reloaded.store.tasks, service.store.tasks);
    assert.equal(reloaded.store.tasks.some((task) => task.id === state.taskA1?.id), false);
    assert.ok(reloaded.store.tasks.some((task) => task.id === state.taskA2?.id && task.status === 'completed' && task.lastOpenedAt));
    assert.ok(reloaded.store.tasks.some((task) => task.id === state.taskB1?.id));
    assert.deepEqual(fs.readdirSync(dataDir).filter((name) => name.startsWith('state.backup-')), []);
  });

  await t.test('handles concurrent updates and deletes without losing tasks or throwing unexpected errors', async () => {
    const concurrent = await service.createTask({ repoId, worktreeId: wtA.id, title: '并发测试任务' });
    const [titleResult, statusResult] = await Promise.all([
      service.updateTask(concurrent.id, { title: '并发标题', description: '并发描述' }),
      service.updateTaskStatus(concurrent.id, 'in-progress'),
    ]);
    assert.equal(titleResult.id, concurrent.id);
    assert.equal(statusResult.id, concurrent.id);
    const afterUpdates = service.store.getTaskById(concurrent.id);
    assert.ok(afterUpdates);
    assert.equal(afterUpdates.title, '并发标题');
    assert.equal(afterUpdates.description, '并发描述');
    assert.equal(afterUpdates.status, 'in-progress');

    const deleteOutcomes = await Promise.allSettled([
      service.deleteTask(concurrent.id),
      service.deleteTask(concurrent.id),
    ]);
    assert.equal(deleteOutcomes.filter((outcome) => outcome.status === 'fulfilled').length, 1);
    const rejectedDelete = deleteOutcomes.find((outcome) => outcome.status === 'rejected') as PromiseRejectedResult | undefined;
    assert.ok(rejectedDelete && rejectedDelete.reason instanceof AppError && rejectedDelete.reason.code === 'TASK_NOT_FOUND');
    assert.equal(service.store.getTaskById(concurrent.id), undefined);

    const racing = await service.createTask({ repoId, worktreeId: wtB.id, title: '删除与打开并发任务' });
    const raceOutcomes = await Promise.allSettled([service.markTaskOpened(racing.id), service.deleteTask(racing.id)]);
    assert.equal(raceOutcomes[1].status, 'fulfilled');
    if (raceOutcomes[0].status === 'rejected') {
      assert.equal((raceOutcomes[0].reason as AppError).code, 'TASK_NOT_FOUND');
    }
    assert.equal(service.store.getTaskById(racing.id), undefined);
    assert.deepEqual((await service.listTasks(wtA.id)).map((task) => task.id), [state.taskA2!.id]);
    assert.deepEqual((await service.listTasks(wtB.id)).map((task) => task.id), [state.taskB1!.id]);
  });

  await t.test('rejects task mutations in read-only protection mode and leaves the original file untouched', async () => {
    const readonlyDir = path.join(suiteRoot, 'readonly');
    fs.mkdirSync(readonlyDir, { recursive: true });
    const futureState = {
      schemaVersion: 999,
      repositories: [],
      settings: {},
      logs: [],
      lastRepoId: null,
      tasks: [],
    };
    const readonlyPath = path.join(readonlyDir, 'state.json');
    const originalRaw = JSON.stringify(futureState, null, 2);
    write(readonlyPath, originalRaw);
    const timestamp = '2026-12-18T12:00:00.000Z';
    const sampleTask: WorktreeTask = {
      id: 'readonly-task',
      worktreeId: 'readonly-worktree',
      title: '只读任务',
      description: '',
      status: 'todo',
      createdAt: timestamp,
      updatedAt: timestamp,
      lastOpenedAt: null,
    };
    const store = new Store(readonlyDir);
    await store.load();
    assert.equal(store.readOnly, true);
    await assert.rejects(store.addTask(sampleTask), expectCode('STATE_READ_ONLY'));
    await assert.rejects(store.updateTask(sampleTask.id, { title: 'x' }), expectCode('STATE_READ_ONLY'));
    await assert.rejects(store.deleteTask(sampleTask.id), expectCode('STATE_READ_ONLY'));
    await assert.rejects(store.deleteTasksByWorktree(sampleTask.worktreeId), expectCode('STATE_READ_ONLY'));
    await assert.rejects(store.removeRepositoryAndTasks('repo', [sampleTask.worktreeId]), expectCode('STATE_READ_ONLY'));
    assert.deepEqual(store.tasks, []);
    assert.equal(fs.readFileSync(readonlyPath, 'utf8'), originalRaw);

    const readonlyService = new AppService({ dataDir: readonlyDir });
    await readonlyService.init();
    await assert.rejects(readonlyService.updateTask(sampleTask.id, { title: 'x' }), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.updateTaskStatus(sampleTask.id, 'review'), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.deleteTask(sampleTask.id), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.markTaskOpened(sampleTask.id), expectCode('STATE_READ_ONLY'));
    const readonlySettings = structuredClone(readonlyService.store.settings);
    await assert.rejects(readonlyService.updateSettings({ theme: 'dark' }), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.resetSettings(), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.clearLogs(), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.addRepository(readonlyDir), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.setLastRepository(null), expectCode('STATE_READ_ONLY'));
    await assert.rejects(readonlyService.removeRepository('missing-repo'), expectCode('STATE_READ_ONLY'));
    assert.deepEqual(readonlyService.store.settings, readonlySettings);
    assert.deepEqual(readonlyService.store.logs, []);
    assert.equal(readonlyService.store.lastRepoId, null);
    assert.equal(fs.readFileSync(readonlyPath, 'utf8'), originalRaw);
  });

  await t.test('clears tasks only after a worktree is deleted successfully', async () => {
    const cleanupPath = path.join(worktreesRoot, 'task-remove');
    let repository = await service.createWorktree({
      repoId,
      mode: 'new',
      newBranch: 'task/remove-me',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'task-remove',
    });
    const cleanupWt = findWorktree(repository, cleanupPath);
    const cleanupTask1 = await service.createTask({ repoId, worktreeId: cleanupWt.id, title: '待清理任务 1' });
    const cleanupTask2 = await service.createTask({ repoId, worktreeId: cleanupWt.id, title: '待清理任务 2' });
    const unrelatedBefore = (await service.store.tasks)
      .filter((task) => task.worktreeId === wtA.id || task.worktreeId === wtB.id)
      .map((task) => task.id)
      .sort();

    // Failed Git deletion: tasks must be retained.
    write(path.join(cleanupPath, 'dirty.txt'), 'uncommitted change\n');
    await assert.rejects(
      service.removeWorktree({ repoId, path: cleanupPath, force: false }),
      expectCode('DIRTY_WORKTREE'),
    );
    assert.deepEqual((await service.listTasks(cleanupWt.id)).map((task) => task.id), [cleanupTask1.id, cleanupTask2.id]);
    assert.ok(fs.existsSync(path.join(cleanupPath, 'dirty.txt')));
    assert.deepEqual(readState().tasks.filter((task: WorktreeTask) => task.worktreeId === cleanupWt.id).map((task: WorktreeTask) => task.id), [cleanupTask1.id, cleanupTask2.id]);

    // Successful forced deletion: only this worktree's tasks are removed.
    repository = await service.removeWorktree({ repoId, path: cleanupPath, force: true });
    assert.equal(repository.worktrees.some((item) => item.id === cleanupWt.id), false);
    assert.deepEqual(await service.listTasks(cleanupWt.id), []);
    assert.equal(service.store.getTaskById(cleanupTask1.id), undefined);
    assert.equal(service.store.getTaskById(cleanupTask2.id), undefined);
    assert.equal(readState().tasks.some((task: WorktreeTask) => task.worktreeId === cleanupWt.id), false);
    assert.deepEqual(
      (await service.store.tasks).filter((task) => task.worktreeId === wtA.id || task.worktreeId === wtB.id).map((task) => task.id).sort(),
      unrelatedBefore,
    );
  });

  await t.test('prune clears tasks only for worktrees confirmed removed and never on scan failure', async () => {
    let repository = await service.createWorktree({
      repoId,
      mode: 'new',
      newBranch: 'task/prune-unlocked',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'task-prune-unlocked',
    });
    const unlockedWt = findWorktree(repository, path.join(worktreesRoot, 'task-prune-unlocked'));
    repository = await service.createWorktree({
      repoId,
      mode: 'new',
      newBranch: 'task/prune-locked',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'task-prune-locked',
    });
    const lockedWt = findWorktree(repository, path.join(worktreesRoot, 'task-prune-locked'));
    const unlockedTask = await service.createTask({ repoId, worktreeId: unlockedWt.id, title: '未锁定失效任务' });
    const lockedTask = await service.createTask({ repoId, worktreeId: lockedWt.id, title: '锁定失效任务' });
    const unrelatedBefore = (await service.store.tasks)
      .filter((task) => task.worktreeId === wtA.id || task.worktreeId === wtB.id)
      .map((task) => task.id)
      .sort();

    git(repoPath, 'worktree', 'lock', '--reason', 'prune test', lockedWt.path);
    fs.rmSync(unlockedWt.path, { recursive: true, force: true });
    fs.rmSync(lockedWt.path, { recursive: true, force: true });
    await assert.rejects(
      service.createTask({ repoId, worktreeId: unlockedWt.id, title: '目录缺失时不应创建任务' }),
      expectCode('WORKTREE_MISSING'),
    );

    // Repository inaccessible: Git worktree list fails; prune must fail and keep all tasks.
    const awayPath = `${repoPath}-temporarily-away`;
    fs.renameSync(repoPath, awayPath);
    try {
      await assert.rejects(
        service.pruneWorktrees(repoId),
        (error: unknown) =>
          error instanceof AppError && ['PATH_NOT_FOUND', 'GIT_FAILED', 'REPOSITORY_UNAVAILABLE'].includes(error.code),
      );
    } finally {
      fs.renameSync(awayPath, repoPath);
    }
    assert.equal(service.store.getTaskById(unlockedTask.id)?.id, unlockedTask.id);
    assert.equal(service.store.getTaskById(lockedTask.id)?.id, lockedTask.id);

    // First prune: the unlocked missing worktree is removed, the locked one survives.
    const firstPrune = await service.pruneWorktrees(repoId);
    assert.equal(firstPrune.removed, 1);
    assert.equal(service.store.getTaskById(unlockedTask.id), undefined);
    assert.equal(service.store.getTaskById(lockedTask.id)?.id, lockedTask.id);
    assert.equal(firstPrune.repository.worktrees.some((item) => item.id === unlockedWt.id), false);
    assert.equal(firstPrune.repository.worktrees.some((item) => item.id === lockedWt.id), true);
    assert.deepEqual(
      (await service.store.tasks).filter((task) => task.worktreeId === wtA.id || task.worktreeId === wtB.id).map((task) => task.id).sort(),
      unrelatedBefore,
    );

    // After unlocking, the second prune removes the record and its task.
    git(repoPath, 'worktree', 'unlock', lockedWt.path);
    const secondPrune = await service.pruneWorktrees(repoId);
    assert.equal(secondPrune.removed, 1);
    assert.equal(service.store.getTaskById(lockedTask.id), undefined);
    assert.equal(secondPrune.repository.worktrees.some((item) => item.id === lockedWt.id), false);
    assert.deepEqual(await service.listTasks(lockedWt.id), []);
  });

  await t.test('relocation keeps tasks and repository removal clears only that repository tasks atomically', async () => {
    const lifecycleRoot = path.join(suiteRoot, 'lifecycle');
    const repoAPath = path.join(lifecycleRoot, 'Repo A');
    const repoBPath = path.join(lifecycleRoot, 'Repo B');
    initTaskRepo(repoAPath, ['feature/x']);
    initTaskRepo(repoBPath, ['feature/x']);
    const lifecycleData = path.join(lifecycleRoot, 'data');
    const lifecycle = new AppService({ dataDir: lifecycleData });
    await lifecycle.init();

    let infoA = await lifecycle.addRepository(repoAPath);
    const idA = infoA.id;
    const worktreesA = path.join(lifecycleRoot, 'worktrees-a');
    fs.mkdirSync(worktreesA, { recursive: true });
    infoA = await lifecycle.createWorktree({
      repoId: idA,
      mode: 'existing',
      branch: 'feature/x',
      parentDir: worktreesA,
      folderName: 'wt-a',
    });
    const linkedA = findWorktree(infoA, path.join(worktreesA, 'wt-a'));
    const originalMainA = infoA.worktrees.find((item) => item.isMain);
    assert.ok(originalMainA);
    const taskALinked = await lifecycle.createTask({ repoId: idA, worktreeId: linkedA.id, title: 'A 仓库链接工作区任务' });
    const taskAMainBefore = await lifecycle.createTask({
      repoId: idA,
      worktreeId: originalMainA.id,
      title: 'A 仓库原主工作区任务',
    });

    let infoB = await lifecycle.addRepository(repoBPath);
    const idB = infoB.id;
    const worktreesB = path.join(lifecycleRoot, 'worktrees-b');
    fs.mkdirSync(worktreesB, { recursive: true });
    infoB = await lifecycle.createWorktree({
      repoId: idB,
      mode: 'existing',
      branch: 'feature/x',
      parentDir: worktreesB,
      folderName: 'wt-b',
    });
    const linkedB = findWorktree(infoB, path.join(worktreesB, 'wt-b'));
    const taskB = await lifecycle.createTask({ repoId: idB, worktreeId: linkedB.id, title: 'B 仓库任务' });

    // Relocating the repository changes its stored path but must not drop any task data.
    const movedAPath = path.join(lifecycleRoot, 'Repo A moved');
    fs.renameSync(repoAPath, movedAPath);
    const relocated = await lifecycle.relocateRepository(idA, movedAPath);
    assert.equal(relocated.id, idA);
    assert.equal(relocated.path, movedAPath);
    assert.deepEqual((await lifecycle.listTasks(linkedA.id)).map((task) => task.id), [taskALinked.id]);
    assert.equal(lifecycle.store.getTaskById(taskALinked.id)?.title, 'A 仓库链接工作区任务');
    const savedAfterRelocate = JSON.parse(fs.readFileSync(path.join(lifecycleData, 'state.json'), 'utf8'));
    assert.equal(savedAfterRelocate.repositories.find((repo: { id: string }) => repo.id === idA).path, movedAPath);
    assert.ok(savedAfterRelocate.tasks.some((task: WorktreeTask) => task.id === taskALinked.id));

    // A task on the relocated main worktree must also be cleared when the repository is removed.
    const relocatedMain = relocated.worktrees.find((item) => item.isMain);
    assert.ok(relocatedMain);
    assert.notEqual(originalMainA.id, relocatedMain.id);
    assert.deepEqual(
      (await lifecycle.listTasks(relocatedMain.id)).map((task) => task.id),
      [taskAMainBefore.id],
      'tasks of the old main worktree must follow the new main worktree ID after relocation',
    );
    const taskAMainAfter = await lifecycle.createTask({ repoId: idA, worktreeId: relocatedMain.id, title: 'A 仓库新主工作区任务' });
    assert.equal(await lifecycle.removeRepository(idA), true);
    assert.equal(lifecycle.store.getRepository(idA), undefined);
    assert.equal(lifecycle.store.getTaskById(taskALinked.id), undefined);
    assert.equal(lifecycle.store.getTaskById(taskAMainBefore.id), undefined);
    assert.equal(lifecycle.store.getTaskById(taskAMainAfter.id), undefined);
    assert.deepEqual(await lifecycle.listTasks(linkedA.id), []);
    assert.deepEqual(await lifecycle.listTasks(relocatedMain.id), []);

    // Repository B and its tasks are untouched.
    assert.ok(lifecycle.store.getRepository(idB));
    assert.deepEqual((await lifecycle.listTasks(linkedB.id)).map((task) => task.id), [taskB.id]);
    assert.equal(lifecycle.store.getTaskById(taskB.id)?.title, 'B 仓库任务');

    // Repository removal and task cleanup were persisted together in the same state file.
    await lifecycle.store.flush();
    const persisted = new Store(lifecycleData);
    await persisted.load();
    assert.equal(persisted.readOnly, false);
    assert.equal(persisted.repositories.some((repo) => repo.id === idA), false);
    assert.equal(persisted.repositories.some((repo) => repo.id === idB), true);
    assert.deepEqual(persisted.tasks.map((task) => task.id), [taskB.id]);
    assert.equal(persisted.lastRepoId === idA, false);
  });

  await t.test('rejects repository removal when the worktree scan fails, keeps all data, then succeeds after access is restored', async () => {
    const failRoot = path.join(suiteRoot, 'removal-scan-failure');
    const repoAPath = path.join(failRoot, 'Repo A');
    const repoBPath = path.join(failRoot, 'Repo B');
    initTaskRepo(repoAPath, ['feature/x']);
    initTaskRepo(repoBPath, ['feature/x']);
    const dataDir = path.join(failRoot, 'data');
    const lifecycle = new AppService({ dataDir });
    await lifecycle.init();

    let infoA = await lifecycle.addRepository(repoAPath);
    const idA = infoA.id;
    const mainA = infoA.worktrees.find((item) => item.isMain);
    assert.ok(mainA);
    const worktreesA = path.join(failRoot, 'worktrees-a');
    fs.mkdirSync(worktreesA, { recursive: true });
    infoA = await lifecycle.createWorktree({
      repoId: idA,
      mode: 'existing',
      branch: 'feature/x',
      parentDir: worktreesA,
      folderName: 'wt-a',
    });
    const linkedA = findWorktree(infoA, path.join(worktreesA, 'wt-a'));
    const taskAMain = await lifecycle.createTask({ repoId: idA, worktreeId: mainA.id, title: 'A 仓库主工作区任务' });
    const taskALinked = await lifecycle.createTask({ repoId: idA, worktreeId: linkedA.id, title: 'A 仓库关联工作区任务' });

    const infoB = await lifecycle.addRepository(repoBPath);
    const idB = infoB.id;
    const mainB = infoB.worktrees.find((item) => item.isMain);
    assert.ok(mainB);
    const taskBMain = await lifecycle.createTask({ repoId: idB, worktreeId: mainB.id, title: 'B 仓库主工作区任务' });

    await lifecycle.setLastRepository(idA);
    await lifecycle.store.flush();
    const statePath = path.join(dataDir, 'state.json');
    const stateBeforeFailure = fs.readFileSync(statePath, 'utf8');
    const awayPath = `${repoAPath}-unavailable`;
    fs.renameSync(repoAPath, awayPath);
    try {
      let failure: unknown;
      try {
        await lifecycle.removeRepository(idA);
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof AppError, 'removal must fail with a structured AppError');
      assert.equal(failure.code, 'REPOSITORY_SCAN_FAILED');
      assert.match(failure.message, /拒绝移除仓库/);
      assert.match(failure.solution ?? '', /重新定位仓库/);

      // No durable or in-memory state may change when the worktree scan is unavailable.
      assert.equal(lifecycle.store.getRepository(idA)?.id, idA);
      assert.equal(lifecycle.store.getRepository(idB)?.id, idB);
      assert.equal(lifecycle.store.lastRepoId, idA);
      assert.equal(lifecycle.store.getTaskById(taskAMain.id)?.id, taskAMain.id);
      assert.equal(lifecycle.store.getTaskById(taskALinked.id)?.id, taskALinked.id);
      assert.equal(lifecycle.store.getTaskById(taskBMain.id)?.id, taskBMain.id);
      await lifecycle.store.flush();
      assert.equal(fs.readFileSync(statePath, 'utf8'), stateBeforeFailure);
    } finally {
      fs.renameSync(awayPath, repoAPath);
    }

    // With access restored, removal succeeds and clears both main and linked worktree tasks.
    assert.equal(await lifecycle.removeRepository(idA), true);
    assert.equal(lifecycle.store.getRepository(idA), undefined);
    assert.equal(lifecycle.store.getTaskById(taskAMain.id), undefined);
    assert.equal(lifecycle.store.getTaskById(taskALinked.id), undefined);
    assert.deepEqual(await lifecycle.listTasks(mainA.id), []);
    assert.deepEqual(await lifecycle.listTasks(linkedA.id), []);
    assert.equal(lifecycle.store.lastRepoId, null);

    // Repository B and its task are untouched.
    assert.equal(lifecycle.store.getRepository(idB)?.id, idB);
    assert.equal(lifecycle.store.getTaskById(taskBMain.id)?.id, taskBMain.id);
    assert.deepEqual((await lifecycle.listTasks(mainB.id)).map((task) => task.id), [taskBMain.id]);

    await lifecycle.store.flush();
    const persisted = new Store(dataDir);
    await persisted.load();
    assert.equal(persisted.readOnly, false);
    assert.equal(persisted.repositories.some((repo) => repo.id === idA), false);
    assert.equal(persisted.repositories.some((repo) => repo.id === idB), true);
    assert.deepEqual(persisted.tasks.map((task) => task.id), [taskBMain.id]);
    assert.equal(persisted.lastRepoId, null);
  });

  await t.test('lists orphan tasks and supports manual re-association and deletion', async () => {
    const orphan = await service.store.addTask({
      id: 'orphan-manual-task',
      worktreeId: 'missing-worktree-for-orphan',
      title: '未关联任务',
      description: '用于手动重新关联',
      status: 'todo',
      createdAt: '2026-12-18T12:00:00.000Z',
      updatedAt: '2026-12-18T12:00:00.000Z',
      lastOpenedAt: null,
    });
    const orphans = await service.listOrphanTasks();
    assert.ok(orphans.some((entry) => entry.task.id === orphan.id && entry.binding === null));
    const targets = await service.listTaskTargets();
    assert.ok(targets.some((target) => target.repoId === repoId && target.worktreeId === wtA.id));
    assert.ok(targets.some((target) => target.repoId === repoId && target.worktreeId === wtB.id));

    await assert.rejects(service.reassignTask(orphan.id, 'missing-repo', wtA.id), expectCode('REPO_NOT_FOUND'));
    await assert.rejects(service.reassignTask(orphan.id, repoId, 'missing-worktree'), expectCode('WORKTREE_NOT_FOUND'));
    const reassigned = await service.reassignTask(orphan.id, repoId, wtA.id);
    assert.equal(reassigned.worktreeId, wtA.id);
    assert.equal((await service.listOrphanTasks()).some((entry) => entry.task.id === orphan.id), false);
    assert.ok((await service.listTasks(wtA.id)).some((task) => task.id === orphan.id));
    assert.equal(await service.deleteTask(orphan.id), true);
    assert.equal((await service.listTasks(wtA.id)).some((task) => task.id === orphan.id), false);
  });

  await t.test('reconciles bindings and migrates tasks for a branch-matched moved worktree', async () => {
    const originalPath = path.join(worktreesRoot, 'task-binding-move');
    const movedPath = path.join(worktreesRoot, 'task-binding-move-renamed');
    let repository = await service.refreshRepository(repoId);
    repository = await service.createWorktree({
      repoId,
      mode: 'new',
      newBranch: 'task/binding-move',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'task-binding-move',
    });
    const original = findWorktree(repository, originalPath);
    const bindingTask = await service.createTask({
      repoId,
      worktreeId: original.id,
      title: '路径移动后自动迁移',
    });
    await service.refreshRepository(repoId);

    fs.renameSync(originalPath, movedPath);
    git(repoPath, 'worktree', 'repair', movedPath);
    const refreshed = await service.refreshRepository(repoId);
    const moved = findWorktree(refreshed, movedPath);
    assert.notEqual(moved.id, original.id);
    assert.ok((await service.listTasks(moved.id)).some((task) => task.id === bindingTask.id));
    assert.deepEqual(await service.listTasks(original.id), []);

    await service.removeWorktree({ repoId, path: movedPath, force: false });
    assert.deepEqual(await service.listTasks(moved.id), []);
  });

  await t.test('persists cleanup warnings in a retry queue and completes them on manual retry', async () => {
    const failPath = path.join(worktreesRoot, 'task-cleanup-fail');
    let repository = await service.createWorktree({
      repoId,
      mode: 'new',
      newBranch: 'task/cleanup-fail',
      baseRef: 'main',
      parentDir: worktreesRoot,
      folderName: 'task-cleanup-fail',
    });
    const cleanupWt = findWorktree(repository, failPath);
    const cleanupTask = await service.createTask({ repoId, worktreeId: cleanupWt.id, title: '待清理队列任务' });
    await service.refreshRepository(repoId);

    const store = service.store;
    const originalDelete = store.deleteTasksByWorktrees.bind(store);
    const originalProcess = store.processTaskCleanupQueue.bind(store);
    let blockCleanup = true;
    store.deleteTasksByWorktrees = async (ids) => {
      if (blockCleanup) throw new AppError('STATE_WRITE_FAILED', '模拟任务写入失败');
      return originalDelete(ids);
    };
    store.processTaskCleanupQueue = async () => {
      if (blockCleanup) throw new AppError('STATE_WRITE_FAILED', '模拟队列重试失败');
      return originalProcess();
    };
    let taskWarnings: string[] | undefined;
    try {
      const updated = await service.removeWorktree({ repoId, path: failPath, force: false });
      taskWarnings = updated.taskWarnings;
      assert.ok(taskWarnings && taskWarnings.length > 0, 'Git success should return a non-fatal cleanup warning');
      assert.equal((await service.listTasks(cleanupWt.id)).length, 1);
      const queue = await service.listTaskCleanupQueue();
      assert.equal(queue.length, 1);
      assert.equal(queue[0].repoId, repoId);
      assert.equal(queue[0].worktreeId, cleanupWt.id);
    } finally {
      blockCleanup = false;
      store.deleteTasksByWorktrees = originalDelete;
      store.processTaskCleanupQueue = originalProcess;
    }

    const retried = await service.retryTaskCleanup();
    assert.equal(retried.processed, 1);
    assert.equal(retried.remaining, 0);
    assert.deepEqual(await service.listTasks(cleanupWt.id), []);
    assert.equal(service.store.getTaskById(cleanupTask.id), undefined);
    assert.deepEqual(await service.listTaskCleanupQueue(), []);
  });

  await t.test('repository refresh drains a pending task cleanup queue', async () => {
    const fakeTask = await service.store.addTask({
      id: 'refresh-cleanup-task',
      worktreeId: 'refresh-cleanup-worktree',
      title: '刷新时清理',
      description: '',
      status: 'todo',
      createdAt: '2026-12-18T12:00:00.000Z',
      updatedAt: '2026-12-18T12:00:00.000Z',
      lastOpenedAt: null,
    });
    await service.store.enqueueTaskCleanup(repoId, [fakeTask.worktreeId], 'simulated failure');
    assert.equal((await service.listTaskCleanupQueue()).length, 1);
    await service.refreshRepository(repoId);
    assert.equal(service.store.getTaskById(fakeTask.id), undefined);
    assert.deepEqual(await service.listTaskCleanupQueue(), []);
  });

  await t.test('startup drains a persisted cleanup queue without Git access', async () => {
    const startupDir = path.join(suiteRoot, 'cleanup-startup');
    const startup = new AppService({ dataDir: startupDir });
    await startup.init();
    startup.store.repositories.push({
      id: 'repo-startup-cleanup',
      path: path.join(suiteRoot, 'startup-repo-not-on-disk'),
      name: 'Startup Cleanup',
      addedAt: '2026-12-18T12:00:00.000Z',
    });
    await startup.store.persist();
    await startup.store.addTask({
      id: 'startup-cleanup-task',
      worktreeId: 'startup-cleanup-worktree',
      title: '启动时清理',
      description: '',
      status: 'todo',
      createdAt: '2026-12-18T12:00:00.000Z',
      updatedAt: '2026-12-18T12:00:00.000Z',
      lastOpenedAt: null,
    });
    await startup.store.enqueueTaskCleanup('repo-startup-cleanup', ['startup-cleanup-worktree'], 'simulated failure');

    const restarted = new AppService({ dataDir: startupDir });
    await restarted.init();
    assert.deepEqual(restarted.store.tasks, []);
    assert.deepEqual(restarted.store.taskCleanupQueue, []);
  });
});

after(() => {
  // Leave nothing behind except an ignored .runtime folder when a test failed midway.
  if (fs.existsSync(runRoot) && process.env.GITTREE_KEEP_TEST_FILES !== '1') {
    fs.rmSync(runRoot, { recursive: true, force: true });
  }
});
