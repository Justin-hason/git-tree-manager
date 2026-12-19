import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { createFixture, projectRoot } from './e2e-fixture.mjs';

const exePath = path.join(projectRoot, 'release', 'GitTree-win32-x64', 'GitTree.exe');
// Build a minimal self-contained fixture instead of depending on a previous E2E run.
const fixture = createFixture();
const dataDir = fixture.dataDir;
assert.ok(fs.existsSync(exePath), `packaged executable missing: ${exePath}`);
const asar = path.join(path.dirname(exePath), 'resources', 'app.asar');
assert.ok(fs.existsSync(asar), 'resources/app.asar missing');

const env = { ...process.env, GIT_TREE_DATA_DIR: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  executablePath: exePath,
  args: [],
  cwd: path.dirname(exePath),
  env,
  timeout: 60_000,
});
const page = await app.firstWindow({ timeout: 45_000 });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
try {
  await page.getByTestId('nav-worktrees').click();
  await page.waitForSelector('[data-testid="worktree-row-feature-login"]', { timeout: 25_000 });
  const title = await page.title();
  assert.match(title, /GitTree/);
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  assert.match(csp ?? '', /script-src 'self'/);
  assert.match(csp ?? '', /connect-src 'none'/);
  assert.equal((csp ?? '').includes('unsafe-inline'), false, 'packaged build must use the strict production CSP');
  assert.ok((await page.locator('.repo-item').count()) === 2);
  const worktreeCount = await page.locator('.wt-row').count();
  assert.ok(worktreeCount >= 5);
  await page.getByTestId('nav-branches').click();
  await page.waitForSelector('[data-testid="branch-row-main"]', { timeout: 15_000 });
  assert.ok((await page.locator('.branch-row').count()) >= 5);
  await page.screenshot({ path: path.join(projectRoot, 'screenshots', 'packaged-app-branches.png') });
  console.log(`Packaged smoke passed: title=${title}, worktrees=${worktreeCount}, errors=${errors.length}, strictCsp=true`);
  assert.deepEqual(errors, []);
} finally {
  await app.close();
}
assert.equal(fs.existsSync(path.join(path.dirname(exePath), 'data')), false, 'portable data folder should not be created when GIT_TREE_DATA_DIR overrides it');
