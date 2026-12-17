import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AppService } from '../electron/backend/service';
import { AppError } from '../electron/backend/errors';
import type { BranchList, RepositoryInfo, WorktreeInfo } from '../src/shared/types';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runRoot = path.join(projectRoot, '.runtime', `backend-test-${Date.now()}-${process.pid}`);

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
    assert.equal(service.cancelQueries(), 0);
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

after(() => {
  // Leave nothing behind except an ignored .runtime folder when a test failed midway.
  if (fs.existsSync(runRoot) && process.env.GITTREE_KEEP_TEST_FILES !== '1') {
    fs.rmSync(runRoot, { recursive: true, force: true });
  }
});
