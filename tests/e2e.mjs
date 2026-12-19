import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { _electron as electron } from 'playwright-core';
import { createEmptyDataDir, createFixture, e2eRoot, projectRoot, screenshotsDir } from './e2e-fixture.mjs';

const shotCounter = { value: 0 };
function shotPath(name) {
  shotCounter.value += 1;
  return path.join(screenshotsDir, `${String(shotCounter.value).padStart(2, '0')}-${name}.png`);
}

async function launchApp(dataDir) {
  const env = { ...process.env, GIT_TREE_DATA_DIR: dataDir, ELECTRON_DISABLE_SECURITY_WARNINGS: 'true' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await electron.launch({
    args: ['.'],
    cwd: projectRoot,
    env,
    timeout: 60_000,
  });
  try {
    const page = await app.firstWindow({ timeout: 45_000 });
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.stack || error.message));
    await page.waitForLoadState('domcontentloaded');
    // GitHub-hosted Windows runners do not guarantee foreground focus for a new window; without
    // this, focus-sensitive menus can be dismissed immediately by the OS.
    await page.bringToFront().catch(() => undefined);
    // production CSP rejects inline <style> injection, so use the media feature the app supports
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
    return { app, page, consoleErrors, pageErrors };
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }
}

async function waitEnabled(page, selector, timeout = 15_000) {
  await page.waitForFunction(
    (sel) => {
      const element = document.querySelector(sel);
      return Boolean(element && !element.disabled);
    },
    selector,
    { timeout },
  );
}

async function waitForSavedSettings(dataDir, predicate, timeout = 8000) {
  const statePath = path.join(dataDir, 'state.json');
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      if (predicate(state.settings)) return state;
    } catch {
      // State may be mid-write; try again.
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('Timed out waiting for settings to be persisted');
}

async function screenshot(page, name) {
  const file = shotPath(name);
  await page.screenshot({ path: file });
  console.log(`  screenshot: ${path.basename(file)}`);
}

async function waitForModalClosed(page) {
  await page.waitForFunction(() => !document.querySelector('.modal-backdrop'), undefined, { timeout: 20_000 });
}

async function runWelcomeSmoke() {
  console.log('— Welcome screen (empty data directory)');
  const dataDir = createEmptyDataDir();
  const session = await launchApp(dataDir);
  try {
    const { page } = session;
    await page.waitForSelector('[data-testid="start-view"]', { timeout: 20_000 });
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    assert.ok(csp && csp.includes("default-src 'self'"), 'production CSP meta tag should exist');
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(csp.includes("style-src 'self'"));
    assert.ok(csp.includes("connect-src 'none'"));
    assert.ok(csp.includes("object-src 'none'"));
    assert.ok(csp.includes("frame-src 'none'"));
    assert.equal(csp.includes('unsafe-inline'), false, 'production CSP must not allow unsafe-inline');
    assert.equal(csp.includes('unsafe-eval'), false, 'production CSP must not allow unsafe-eval');
    assert.match(await page.locator('.start-hero h1').innerText(), /先看懂/);
    assert.equal(await page.getByTestId('start-add-repo').isEnabled(), true);
    await page.waitForTimeout(250);
    await screenshot(page, 'welcome-light');
    await page.getByTestId('nav-settings').click();
    await page.waitForSelector('[data-testid="settings-worktree-root"]');
    await page.getByTestId('settings-theme-dark').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.waitForTimeout(900);
    await screenshot(page, 'settings-dark-frame');
    assert.equal(session.consoleErrors.some((text) => /Content Security Policy/i.test(text)), false);
    assert.deepEqual(session.pageErrors, []);

    // Main-frame navigation whitelist: arbitrary local files and remote pages must be blocked.
    // This runs last because Playwright keeps waiting for a prevented main-frame navigation.
    const trustedUrl = page.url();
    for (const untrusted of ['file:///C:/Windows/win.ini', 'https://example.com/']) {
      await page.evaluate((target) => {
        window.location.href = target;
      }, untrusted);
      await page.waitForTimeout(350);
      assert.equal(page.url(), trustedUrl, `navigation to ${untrusted} must be blocked`);
    }
  } finally {
    await session.app.close();
  }
}

async function runMainFlow() {
  console.log('— Prepare realistic fixture (two repositories, six worktrees)');
  const fx = createFixture();
  const first = await launchApp(fx.dataDir);
  let stateAfterDark;
  try {
    const { page, pageErrors, consoleErrors } = first;
    await page.getByTestId('nav-worktrees').click();
    await page.waitForSelector('[data-testid="worktree-row-feature-login"]', { timeout: 25_000 });
    await page.waitForFunction(() => document.querySelectorAll('.wt-row').length === 6);
    assert.equal(await page.locator('.wt-row').count(), 6);
    assert.equal(await page.locator('.stat-card .stat-value').nth(0).innerText(), '6');
    assert.equal(await page.locator('.stat-card .stat-value').nth(2).innerText(), '1');
    assert.equal(await page.locator('.stat-card .stat-value').nth(3).innerText(), '2');
    assert.match(await page.locator('body').innerText(), /1 个工作区的文件夹找不到了/);
    assert.match(await page.getByTestId('worktree-row-feature-login').innerText(), /修改 1/);
    assert.match(await page.getByTestId('worktree-row-feature-login').innerText(), /新增 2/);
    assert.match(await page.getByTestId('worktree-row-feature-login').innerText(), /删除 1/);
    await page.waitForTimeout(250);
    await screenshot(page, 'worktrees-light');

    console.log('  → context menu, detail panel, dark theme');
    const featureRow = page.getByTestId('worktree-row-feature-login');
    // Make sure the row is already in view (and any resulting scroll event has settled) before
    // opening the context menu; an in-flight scroll would legitimately dismiss the menu.
    await featureRow.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await first.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    });
    await page.bringToFront().catch(() => undefined);
    await page.waitForTimeout(450);
    await featureRow.click({ button: 'right', position: { x: 40, y: 24 } });
    try {
      await page.waitForSelector('.ctx-menu', { timeout: 6000 });
    } catch (error) {
      console.log(
        '  context menu diagnostics:',
        await page.evaluate(() => ({
          menus: document.querySelectorAll('.ctx-menu').length,
          focused: document.hasFocus(),
          viewport: [window.innerWidth, window.innerHeight],
          scrollY: window.scrollY,
          rowRect: document.querySelector('[data-testid="worktree-row-feature-login"]')?.getBoundingClientRect().toJSON(),
        })),
      );
      await screenshot(page, 'context-menu-failure');
      throw error;
    }
    const menuLabels = await page.locator('.ctx-menu .ctx-item').allTextContents();
    for (const expected of ['打开工作区文件夹', '在终端中打开', '使用 VS Code 打开', '复制工作区路径', '复制开发线名称', '查看详细信息', '刷新工作区状态', '删除工作区']) {
      assert.ok(menuLabels.some((label) => label.includes(expected)), `context menu should include ${expected}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ctx-menu'));

    await page.getByTestId('worktree-row-feature-login').locator('.wt-name').click();
    await page.waitForSelector('[data-testid="worktree-detail"]');
    const detailText = await page.getByTestId('worktree-detail').innerText();
    for (const expected of ['已暂存', '未暂存', '新增', '已删除', 'README.md', 'src/app.txt', 'src/login-panel.ts', 'design-notes.md', '领先', '落后']) {
      assert.ok(detailText.includes(expected), `detail should include ${expected}`);
    }

    console.log('  → worktree task panel');
    const taskPanel = page.getByTestId('worktree-tasks');
    await taskPanel.getByLabel('新任务标题').fill('验证任务面板');
    await taskPanel.getByLabel('新任务描述').fill('通过界面创建并编辑');
    await taskPanel.getByLabel('新任务状态').selectOption('in-progress');
    await taskPanel.getByTestId('task-add-submit').click();
    const createdTask = taskPanel.locator('[data-testid="task-title"]', { hasText: '验证任务面板' });
    await createdTask.waitFor();
    await createdTask.click();
    await taskPanel.locator('.task-detail').waitFor();
    assert.match(await taskPanel.innerText(), /通过界面创建并编辑/);
    assert.match(await taskPanel.innerText(), /最近打开/);
    await taskPanel.getByLabel('任务状态：验证任务面板').selectOption('review');
    await page.waitForFunction(() => {
      const select = document.querySelector('[aria-label="任务状态：验证任务面板"]');
      return select instanceof HTMLSelectElement && select.value === 'review';
    });
    await taskPanel.getByLabel('编辑任务：验证任务面板').click();
    await taskPanel.getByLabel('编辑任务标题').fill('更新后的任务标题');
    await taskPanel.getByLabel('编辑任务描述').fill('已编辑');
    await taskPanel.getByRole('button', { name: '保存' }).click();
    await taskPanel.locator('[data-testid="task-title"]', { hasText: '更新后的任务标题' }).waitFor();
    await taskPanel.getByLabel('删除任务：更新后的任务标题').click();
    await page.locator('.modal-footer').getByRole('button', { name: '删除任务' }).click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="worktree-tasks"] [data-testid="task-title"]'));
    await page.waitForFunction(() => !document.querySelector('.modal-backdrop'));
    await page.getByTestId('topbar-task-maintenance').click();
    await page.waitForSelector('[data-testid="task-maintenance"]');
    assert.match(await page.getByTestId('task-maintenance').innerText(), /未关联任务/);
    await page.locator('.modal-footer').getByRole('button', { name: '关闭' }).click();

    await page.locator('[data-testid="worktree-detail"] button[aria-label="复制工作区路径"]').click();
    assert.equal(await first.app.evaluate(({ clipboard }) => clipboard.readText()), fx.featureWt);
    await page.locator('[data-testid="worktree-detail"] button[aria-label="复制分支名称"]').click();
    assert.equal(await first.app.evaluate(({ clipboard }) => clipboard.readText()), 'feature/login');
    await page.waitForTimeout(150);
    await screenshot(page, 'worktree-detail-light');

    await page.getByTestId('topbar-toggle-theme').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.waitForTimeout(650);
    await screenshot(page, 'worktree-detail-dark');
    await page.getByTestId('topbar-toggle-theme').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.waitForTimeout(500);

    // Card view check.
    await page.locator('[data-testid="worktree-detail"] button[aria-label="关闭详情"]').click();
    await page.getByTestId('view-card').click();
    await page.waitForSelector('.wt-list.wt-grid');
    await page.waitForTimeout(150);
    await screenshot(page, 'worktrees-card-view');
    await page.getByTestId('view-list').click();
    await page.waitForSelector('.wt-list:not(.wt-grid)');

    console.log('  → compact window layout check');
    await first.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1120, 760);
    });
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      scrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      innerHeight: window.innerHeight,
    }));
    assert.ok(overflow.innerWidth <= 1120, `compact window width should change, got ${overflow.innerWidth}`);
    assert.ok(overflow.scrollWidth <= overflow.innerWidth + 1, `horizontal overflow at compact width: ${JSON.stringify(overflow)}`);
    assert.ok(overflow.bodyScrollWidth <= overflow.innerWidth + 1, `body horizontal overflow at compact width: ${JSON.stringify(overflow)}`);
    await screenshot(page, 'compact-window');
    await first.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900);
    });
    await page.waitForTimeout(400);

    console.log('  → create worktree (new branch) and preview conflict');
    await page.getByTestId('topbar-create-worktree').click();
    await page.waitForSelector('.modal');
    assert.equal(await page.locator('.modal-heading h2').innerText(), '创建工作区');
    await page.getByTestId('create-new-branch').fill('feature/checkout-flow');
    await page.getByTestId('create-parent-dir').fill(fx.worktrees);
    await page.waitForFunction(
      () => document.querySelector('[data-testid="create-folder-name"]')?.value === 'feature-checkout-flow',
      undefined,
      { timeout: 5000 },
    );
    await waitEnabled(page, '[data-testid="create-submit"]');
    await page.waitForTimeout(150);
    await screenshot(page, 'create-worktree-dialog');
    await page.getByTestId('create-submit').click();
    await waitForModalClosed(page);
    await page.waitForSelector('[data-testid="worktree-row-feature-checkout-flow"]', { timeout: 15_000 });
    assert.ok(fs.existsSync(path.join(fx.worktrees, 'feature-checkout-flow')));
    assert.equal(await page.locator('.wt-row').count(), 7);
    assert.ok((await page.locator('.toast').allInnerTexts()).some((text) => text.includes('已创建')));

    await page.getByTestId('topbar-create-worktree').click();
    await page.waitForSelector('.modal');
    await page.getByTestId('create-new-branch').fill('feature/another-branch');
    await page.getByTestId('create-parent-dir').fill(fx.worktrees);
    await page.waitForTimeout(150);
    await page.getByTestId('create-folder-name').fill('feature-checkout-flow');
    await page.waitForFunction(
      () => (document.querySelector('.modal')?.innerText || '').includes('目标目录已经存在'),
      undefined,
      { timeout: 8000 },
    );
    assert.equal(await page.getByTestId('create-submit').isDisabled(), true);
    await page.locator('.modal-footer').getByRole('button', { name: '取消' }).click();
    await waitForModalClosed(page);

    console.log('  → dirty worktree deletion guard and force confirmation');
    await page.getByTestId('worktree-row-feature-login').getByRole('button', { name: '删除 Worktree' }).click();
    await page.waitForSelector('.modal');
    await page.waitForFunction(() => (document.querySelector('.modal')?.innerText || '').includes('检测到 4 个未提交的修改'), undefined, { timeout: 8000 });
    assert.equal(await page.getByTestId('delete-confirm').count(), 0);
    assert.equal(await page.getByTestId('delete-open-force').isEnabled(), true);
    const deleteDialogText = await page.locator('.modal').innerText();
    for (const expected of ['删除 Worktree 不等于删除分支', 'feature/login', fx.featureWt, '已暂存']) {
      assert.ok(deleteDialogText.includes(expected), `delete dialog should include ${expected}`);
    }
    await page.waitForTimeout(150);
    await screenshot(page, 'delete-worktree-dirty-warning');

    await page.getByTestId('delete-open-force').click();
    await page.waitForSelector('[data-testid="force-confirm-check"]');
    assert.equal(await page.getByTestId('force-confirm-submit').isDisabled(), true);
    await page.getByTestId('force-confirm-check').check();
    await page.getByTestId('force-confirm-input').fill('feature-login');
    await page.waitForFunction(
      () => {
        const button = document.querySelector('[data-testid="force-confirm-submit"]');
        return Boolean(button && !button.disabled);
      },
      undefined,
      { timeout: 5000 },
    );
    await page.waitForTimeout(120);
    await screenshot(page, 'force-delete-confirm');
    // Do not destroy the fixture worktree; go back and close the dialog.
    await page.locator('.force-actions').getByRole('button', { name: '返回' }).click();
    await page.waitForSelector('[data-testid="delete-open-force"]');
    await page.locator('.modal-footer').getByRole('button', { name: '取消' }).click();
    await waitForModalClosed(page);
    assert.ok(fs.existsSync(path.join(fx.featureWt, 'README.md')));

    console.log('  → prune stale worktree metadata');
    await page.getByTestId('prune-open').click();
    await page.waitForSelector('.modal');
    assert.match(await page.locator('.modal').innerText(), /old-experiment/);
    await page.locator('.modal-footer .btn-primary').click();
    await waitForModalClosed(page);
    await page.waitForFunction(() => !document.querySelector('[data-testid="worktree-row-old-experiment"]'), undefined, { timeout: 12_000 });
    assert.equal(await page.locator('[data-testid="prune-open"]').count(), 0);
    assert.ok((await page.locator('.toast').allInnerTexts()).some((text) => text.includes('失效记录已清理')));

    console.log('  → switch worktree branch (clean worktree only)');
    await page.getByTestId('worktree-row-fix-navbar').locator('.wt-name').click();
    await page.waitForSelector('[data-testid="worktree-detail"]');
    await page.getByTestId('detail-switch-branch').click();
    await page.waitForSelector('.branch-pick');
    await page.locator('.branch-pick').filter({ hasText: 'release/v2' }).click();
    await page.getByTestId('switch-confirm').click();
    await waitForModalClosed(page);
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="worktree-row-fix-navbar"] .branch-chip')?.textContent || '').includes('release/v2'),
      undefined,
      { timeout: 8000 },
    );
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="worktree-detail"] .detail-branch-line')?.textContent || '').includes('release/v2'),
      undefined,
      { timeout: 8000 },
    );
    await page.getByTestId('detail-switch-branch').click();
    await page.waitForSelector('.branch-pick');
    await page.locator('.branch-pick').filter({ hasText: 'fix/navbar' }).click();
    await page.getByTestId('switch-confirm').click();
    await waitForModalClosed(page);
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="worktree-row-fix-navbar"] .branch-chip')?.textContent || '').includes('fix/navbar'),
      undefined,
      { timeout: 8000 },
    );
    await page.locator('[data-testid="worktree-detail"] button[aria-label="关闭详情"]').click();

    console.log('  → switch repository and check empty-linked state');
    await page.getByTestId('topbar-project-switch').selectOption({ label: 'Notes API' });
    await page.waitForTimeout(150);
    await page.locator('.topbar-project-switch').click({ button: 'right' });
    await page.waitForSelector('.ctx-menu');
    const repoMenuLabels = await page.locator('.ctx-menu .ctx-item').allTextContents();
    for (const expected of ['刷新仓库', '打开仓库目录', '复制路径', '移除仓库']) {
      assert.ok(repoMenuLabels.some((label) => label.includes(expected)), `repo context menu should include ${expected}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.ctx-menu'));
    await page.waitForSelector('[data-testid="worktree-row-Notes API"]');
    await page.waitForSelector('[data-testid="empty-create"]');
    await page.waitForTimeout(200);
    await screenshot(page, 'worktrees-empty-linked');
    await page.getByTestId('topbar-project-switch').selectOption({ label: 'Atlas Web' });
    await page.waitForSelector('[data-testid="worktree-row-feature-login"]');
    // Search + filters check.
    await page.getByTestId('worktree-search').fill('feature-login');
    await page.waitForFunction(() => document.querySelectorAll('.wt-row').length === 1);
    await page.getByTestId('worktree-search').fill('');
    await page.getByTestId('status-filter').selectOption('locked');
    await page.waitForFunction(() => document.querySelectorAll('.wt-row').length === 1);
    assert.match(await page.locator('.wt-row').innerText(), /review-locked/);
    await page.getByTestId('status-filter').selectOption('all');

    console.log('  → branch management dialogs');
    await page.getByTestId('nav-branches').click();
    await page.waitForSelector('[data-testid="branch-row-main"]', { timeout: 15_000 });
    await page.waitForFunction(() => document.querySelectorAll('.branch-row').length === 9, undefined, { timeout: 8000 });
    assert.equal(await page.getByTestId('branch-tab-local').innerText().then((text) => text.replace(/\s+/g, ' ')), '本地分支 9');
    assert.equal(await page.getByTestId('branch-tab-remote').innerText().then((text) => text.replace(/\s+/g, ' ')), '远程分支 3');
    const localText = await page.locator('.branch-list').innerText();
    for (const expected of ['当前检出', '已合并', '未合并', '关联工作区', '未被任何工作区使用']) {
      assert.ok(localText.includes(expected), `branch list should include ${expected}`);
    }
    await page.waitForTimeout(120);
    await screenshot(page, 'branches-local');

    await page.getByTestId('topbar-create-branch').click();
    await page.waitForSelector('[data-testid="branch-create-name"]');
    await page.getByTestId('branch-create-name').fill('feature/e2e-created');
    await page.getByTestId('branch-create-submit').click();
    await page.waitForSelector('[data-testid="branch-row-feature/e2e-created"]', { timeout: 12_000 });
    await waitForModalClosed(page);

    const createdRow = page.getByTestId('branch-row-feature/e2e-created');
    await createdRow.getByRole('button', { name: /重命名分支/ }).click();
    await page.waitForSelector('[data-testid="branch-rename-name"]');
    await page.getByTestId('branch-rename-name').fill('feature/e2e-renamed');
    await page.getByTestId('branch-rename-submit').click();
    await page.waitForSelector('[data-testid="branch-row-feature/e2e-renamed"]', { timeout: 12_000 });
    await waitForModalClosed(page);
    assert.equal(await page.getByTestId('branch-row-feature/e2e-created').count(), 0);

    await page.getByTestId('branch-delete-feature/e2e-renamed').click();
    await page.waitForSelector('.modal');
    assert.match(await page.locator('.modal').innerText(), /这个分支已经合并到 main/);
    await page.waitForTimeout(120);
    await screenshot(page, 'delete-branch-confirm');
    await page.getByTestId('branch-delete-confirm').click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="branch-row-feature/e2e-renamed"]'), undefined, { timeout: 12_000 });
    await waitForModalClosed(page);

    // Unmerged branch guard.
    await page.getByTestId('branch-delete-wip/experiments').click();
    await page.waitForSelector('[data-testid="branch-delete-advanced"]');
    assert.equal(await page.getByTestId('branch-delete-confirm').count(), 0);
    await page.getByTestId('branch-delete-advanced').click();
    await page.waitForSelector('[data-testid="branch-force-input"]');
    assert.equal(await page.getByTestId('branch-force-submit').isDisabled(), true);
    await page.getByTestId('branch-force-check').check();
    await page.getByTestId('branch-force-input').fill('wip/experiments');
    await page.waitForTimeout(100);
    await page.locator('.force-actions').getByRole('button', { name: '返回' }).click();
    await page.waitForSelector('[data-testid="branch-delete-advanced"]');
    await page.locator('.modal-footer').getByRole('button', { name: '取消' }).click();
    await waitForModalClosed(page);

    await page.getByTestId('branch-tab-remote').click();
    await page.waitForSelector('[data-testid="branch-row-origin/feature/search"]');
    const remoteText = await page.locator('.branch-list').innerText();
    assert.ok(remoteText.includes('远程跟踪'));
    assert.ok(remoteText.includes('在新工作区检出'));
    await page.waitForTimeout(120);
    await screenshot(page, 'branches-remote');

    console.log('  → operation logs');
    await page.getByTestId('nav-logs').click();
    await page.waitForSelector('.log-row', { timeout: 10000 });
    await page.waitForFunction(() => document.querySelectorAll('.log-row').length >= 5, undefined, { timeout: 8000 });
    await page.locator('.log-row').filter({ hasText: '建立工作区' }).first().click();
    await page.waitForSelector('[data-testid="log-detail"]');
    const logDetailText = await page.getByTestId('log-detail').innerText();
    assert.ok(logDetailText.toUpperCase().includes('GIT 命令'));
    assert.ok(logDetailText.includes('worktree'));
    assert.ok(logDetailText.includes('执行输出'));
    await page.waitForTimeout(120);
    await screenshot(page, 'operation-logs');
    await page.getByTestId('logs-filter').selectOption('failed');
    if ((await page.locator('.log-row').count()) === 0) {
      assert.equal(await page.locator('.logs-no-match').count(), 1);
    }
    await page.getByTestId('logs-filter').selectOption('all');

    console.log('  → GitHub projects page');
    await page.getByTestId('nav-github').click();
    await page.waitForSelector('#github-token');
    assert.match(await page.locator('.github-page').innerText(), /连接 GitHub，看看项目的成长/);
    await page.waitForTimeout(120);
    await screenshot(page, 'github-connect');

    console.log('  → settings auto-save and persistence');
    await page.getByTestId('nav-settings').click();
    await page.waitForSelector('[data-testid="settings-worktree-root"]');
    assert.equal(await page.getByTestId('settings-branch-prefix').inputValue(), 'feature/');
    await page.waitForTimeout(150);
    await screenshot(page, 'settings-light');
    await page.getByTestId('settings-theme-dark').click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    await page.getByTestId('settings-branch-prefix').fill('feat/');
    await page.waitForFunction(
      () => (document.querySelector('[data-testid="settings-save-state"]')?.innerText || '').includes('已保存到本地'),
      undefined,
      { timeout: 8000 },
    );
    stateAfterDark = await waitForSavedSettings(fx.dataDir, (settings) => settings.theme === 'dark' && settings.branchPrefix === 'feat/');
    assert.equal(stateAfterDark.settings.worktreeRoot, fx.worktrees);
    await page.waitForTimeout(150);
    await screenshot(page, 'settings-dark');
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('\n')}`);
    assert.equal(consoleErrors.some((text) => /Content Security Policy/i.test(text)), false, 'CSP should not block production resources');
    if (consoleErrors.length > 0) console.log('  console errors (first session):', consoleErrors);
  } finally {
    await first.app.close();
  }

  console.log('— Relaunch to verify persistence of settings, repositories, worktrees and logs');
  assert.ok(stateAfterDark);
  const second = await launchApp(fx.dataDir);
  try {
    const { page, pageErrors } = second;
    await page.getByTestId('nav-worktrees').click();
    await page.waitForSelector('[data-testid="worktree-row-feature-checkout-flow"]', { timeout: 25_000 });
    assert.equal(await page.locator('.wt-row').count(), 6); // old missing record was pruned; new worktree added
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
    assert.equal(await page.locator('.repo-item').count(), 2);
    await page.getByTestId('nav-logs').click();
    await page.waitForSelector('.log-row');
    await page.waitForFunction(() => document.querySelectorAll('.log-row').length >= 5, undefined, { timeout: 8000 });
    assert.ok((await page.locator('.log-row').filter({ hasText: '重命名本地分支' }).count()) >= 1);
    await page.getByTestId('nav-settings').click();
    await page.waitForSelector('[data-testid="settings-branch-prefix"]');
    assert.equal(await page.getByTestId('settings-branch-prefix').inputValue(), 'feat/');
    assert.equal(await page.getByTestId('settings-theme-dark').getAttribute('aria-checked'), 'true');

    await page.getByTestId('settings-reset-open').click();
    await page.waitForSelector('.modal');
    await page.locator('.modal-footer .btn-primary').click();
    await waitForModalClosed(page);
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', undefined, { timeout: 8000 });
    assert.equal(await page.getByTestId('settings-branch-prefix').inputValue(), 'feature/');
    assert.equal(await page.getByTestId('settings-theme-system').getAttribute('aria-checked'), 'true');
    await waitForSavedSettings(fx.dataDir, (settings) => settings.theme === 'system' && settings.branchPrefix === 'feature/');
    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('\n')}`);
  } finally {
    await second.app.close();
  }
}

fs.mkdirSync(screenshotsDir, { recursive: true });
for (const existing of fs.readdirSync(screenshotsDir)) {
  if (existing.endsWith('.png')) fs.rmSync(path.join(screenshotsDir, existing));
}

try {
  await runWelcomeSmoke();
  await runMainFlow();
  console.log(`\nE2E passed. Screenshots saved in ${screenshotsDir}`);
} catch (error) {
  console.error('\nE2E FAILED:', error);
  process.exitCode = 1;
}
