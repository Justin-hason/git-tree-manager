import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const e2eRoot = path.join(projectRoot, '.runtime', 'e2e');
export const screenshotsDir = path.join(projectRoot, 'screenshots');

export function git(cwd, ...args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

export function createFixture() {
  fs.rmSync(e2eRoot, { recursive: true, force: true });
  fs.mkdirSync(e2eRoot, { recursive: true });
  const origin = path.join(e2eRoot, 'origin.git');
  const seed = path.join(e2eRoot, 'seed');
  const repo = path.join(e2eRoot, 'Atlas Web');
  const notesRepo = path.join(e2eRoot, 'Notes API');
  const worktrees = path.join(e2eRoot, 'worktrees');
  const dataDir = path.join(e2eRoot, 'data');
  fs.mkdirSync(origin, { recursive: true });
  git(origin, 'init', '--bare', '-b', 'main');
  git(e2eRoot, 'init', '-b', 'main', seed);
  git(seed, 'config', 'user.email', 'tester@example.com');
  git(seed, 'config', 'user.name', 'GitTree Tester');
  write(
    path.join(seed, 'README.md'),
    '# Atlas Web\n\nA sample product dashboard used to demonstrate GitTree worktrees.\n\n## Development\n\nRun the local build before opening a pull request.\n',
  );
  write(path.join(seed, 'src', 'app.txt'), 'Atlas Web bootstrap\nversion 1.4\n');
  write(path.join(seed, 'src', 'navbar.txt'), 'Navigation: Overview, Projects, Reports, Settings\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'initial commit');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-u', 'origin', 'main');

  git(seed, 'switch', '-c', 'feature/search');
  fs.appendFileSync(path.join(seed, 'README.md'), '\nSearch indexing notes.\n');
  write(path.join(seed, 'src', 'search.ts'), 'export const search = () => "Atlas";\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'feat: add project search');
  git(seed, 'push', 'origin', 'feature/search');

  git(seed, 'switch', 'main');
  git(seed, 'switch', '-c', 'unmerged');
  write(path.join(seed, 'src', 'wip.ts'), 'export const experiment = true;\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'experiment: prototype dashboard widgets');
  git(seed, 'push', 'origin', 'unmerged');

  git(seed, 'switch', 'main');
  git(e2eRoot, 'clone', origin, repo);
  git(repo, 'config', 'user.email', 'tester@example.com');
  git(repo, 'config', 'user.name', 'GitTree Tester');

  // Advance origin/main after cloning, then fetch in the local repository so "behind" is visible.
  git(seed, 'switch', 'main');
  write(path.join(seed, 'CHANGELOG.md'), '# Changelog\n\n- Refreshed onboarding checklist\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-m', 'docs: add changelog');
  git(seed, 'push', 'origin', 'main');
  git(repo, 'fetch', 'origin');

  // Notes API is a second repository used to demonstrate multi-repository management.
  fs.mkdirSync(notesRepo, { recursive: true });
  git(notesRepo, 'init', '-b', 'main');
  git(notesRepo, 'config', 'user.email', 'tester@example.com');
  git(notesRepo, 'config', 'user.name', 'GitTree Tester');
  write(path.join(notesRepo, 'README.md'), '# Notes API\n\nA small notes service.\n');
  git(notesRepo, 'add', '.');
  git(notesRepo, 'commit', '-m', 'initial notes api');
  git(notesRepo, 'branch', 'feature/tags');

  const localBranches = ['feature/login', 'fix/navbar', 'review-branch', 'release/v2', 'wip/experiments', 'old-feature'];
  for (const branch of localBranches) git(repo, 'branch', branch, 'main');
  git(repo, 'branch', '-f', 'wip/experiments', 'origin/unmerged');

  fs.mkdirSync(worktrees, { recursive: true });
  const featureWt = path.join(worktrees, 'feature-login');
  const fixWt = path.join(worktrees, 'fix-navbar');
  const reviewWt = path.join(worktrees, 'review-locked');
  const detachedWt = path.join(worktrees, 'detached-snapshot');
  const missingWt = path.join(worktrees, 'old-experiment');
  git(repo, 'worktree', 'add', featureWt, 'feature/login');
  git(repo, 'worktree', 'add', fixWt, 'fix/navbar');
  git(repo, 'worktree', 'add', reviewWt, 'review-branch');
  git(repo, 'worktree', 'add', '--detach', detachedWt, 'HEAD');
  git(repo, 'worktree', 'add', '-b', 'old/experiment', missingWt, 'HEAD');
  git(repo, 'worktree', 'lock', '--reason', '等待设计评审', reviewWt);

  // A worktree with every kind of uncommitted change.
  fs.appendFileSync(path.join(featureWt, 'README.md'), '\n## Login flow\n\nWork in progress.\n');
  fs.rmSync(path.join(featureWt, 'src', 'app.txt'));
  write(path.join(featureWt, 'src', 'login-panel.ts'), 'export const LoginPanel = () => "sign in";\n');
  git(featureWt, 'add', 'src/login-panel.ts');
  write(path.join(featureWt, 'design-notes.md'), '# Login design notes\n\n- Keep the primary action visible\n- Add remember-me option\n');

  // Delete one linked worktree directory outside the app to create prunable metadata.
  fs.rmSync(missingWt, { recursive: true, force: true });

  const now = new Date().toISOString();
  const state = {
    version: 1,
    repositories: [
      { id: 'repo-atlas', path: repo, name: 'Atlas Web', addedAt: now },
      { id: 'repo-notes', path: notesRepo, name: 'Notes API', addedAt: now },
    ],
    settings: {
      worktreeRoot: worktrees,
      branchPrefix: 'feature/',
      editorCommand: 'code',
      terminalType: 'wt',
      terminalCustomCommand: '',
      theme: 'light',
      refreshOnStartup: true,
      autoRefresh: false,
      autoLoadLastRepo: true,
    },
    logs: [],
    lastRepoId: 'repo-atlas',
  };
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify(state, null, 2), 'utf8');

  return { origin, seed, repo, notesRepo, worktrees, dataDir, featureWt, fixWt, reviewWt, detachedWt, missingWt };
}

export function createEmptyDataDir() {
  const dir = path.join(e2eRoot, 'empty-data');
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
