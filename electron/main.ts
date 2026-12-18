import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, net, safeStorage, shell, type IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { ApiResult, CreateWorktreeInput, DeleteWorktreeInput } from '../src/shared/types';
import { AppError, serializeError } from './backend/errors';
import { parseIpcArgs, IPC_ARG_PARSERS } from './backend/ipc-schemas';
import { isTrustedIpcFrame, isTrustedNavigation } from './backend/ipc-security';
import { openInEditor, openInTerminal } from './backend/launcher';
import { AppService } from './backend/service';
import { GitHubService } from './backend/github-service';
import { GitHubLocalGitProvider } from './backend/github-local';
import { GitHubSyncService } from './backend/github-sync';
import { createSafeStorageVault } from './backend/github-vault';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.setName('GitTree');

// GitTree is a portable, local-first application: settings, logs and Chromium's profile live in a
// "data" directory beside the executable (or inside the project in development). GIT_TREE_DATA_DIR
// overrides the location for tests and advanced setups.
const rawDataDir = process.env.GIT_TREE_DATA_DIR?.trim();
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR?.trim();
const dataDir = rawDataDir
  ? path.resolve(rawDataDir)
  : app.isPackaged
    ? path.join(portableDir ? path.resolve(portableDir) : path.dirname(app.getPath('exe')), 'data')
    : path.join(app.getAppPath(), '.runtime');
let dataDirInitError: unknown = null;
try {
  fs.mkdirSync(path.join(dataDir, 'electron-profile'), { recursive: true });
} catch (error) {
  dataDirInitError = error;
}
app.setPath('userData', path.join(dataDir, 'electron-profile'));

// A packaged build must never load a remote development document: the preload bridge
// grants local capabilities to whatever page is loaded in the main window.
const devServerUrl = app.isPackaged ? undefined : process.env.VITE_DEV_SERVER_URL;
let mainWindow: BrowserWindow | null = null;
let service: AppService;
let githubService: GitHubService;
let syncService: GitHubSyncService;

function navigationOptions(): { devServerUrl?: string; productionEntryUrl: string } {
  const productionEntryPath = path.join(app.getAppPath(), 'dist', 'index.html');
  return { devServerUrl, productionEntryUrl: pathToFileURL(productionEntryPath).href };
}

/** Reject IPC that did not originate from the main frame of GitTree's own window. */
function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const win = mainWindow;
  const frame = event.senderFrame;
  if (!win || win.isDestroyed()) {
    throw new AppError('UNTRUSTED_IPC', '拒绝来自非主窗口的 IPC 请求。');
  }
  const mainFrame = win.webContents.mainFrame;
  const sameWindow = event.sender === win.webContents;
  const sameMainFrame = frame !== null && isTrustedIpcFrame(frame, mainFrame) && frame.top === frame;
  const trustedUrl = frame !== null && isTrustedNavigation(frame.url, navigationOptions());
  if (!sameWindow || !sameMainFrame || !trustedUrl) {
    throw new AppError('UNTRUSTED_IPC', '拒绝来自非主窗口的 IPC 请求。');
  }
}

function registerIpc(): void {
  const handle = (channel: string, handler: (...args: any[]) => unknown) => {
    if (!Object.prototype.hasOwnProperty.call(IPC_ARG_PARSERS, channel)) {
      throw new Error(`No IPC argument validator is registered for channel "${channel}"`);
    }
    ipcMain.handle(channel, async (event, ...rawArgs: unknown[]): Promise<ApiResult<unknown>> => {
      try {
        assertTrustedSender(event);
        const args = parseIpcArgs(channel, rawArgs);
        const data = await handler(...args);
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: serializeError(error) };
      }
    });
  };

  const directoryDefault = (candidate?: string): string | undefined => {
    return candidate && candidate.trim() && fs.existsSync(candidate) ? candidate : undefined;
  };

  const pickDirectory = async (title: string, defaultPath?: string): Promise<string | null> => {
    const options: Electron.OpenDialogOptions = {
      title,
      properties: ['openDirectory'],
      defaultPath: directoryDefault(defaultPath),
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  };

  const requireDirectory = async (target: string): Promise<string> => {
    if (!target.trim()) throw new AppError('INVALID_PATH', '路径为空。');
    const resolved = path.resolve(target);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(resolved);
    } catch {
      throw new AppError('PATH_NOT_FOUND', '目录不存在，可能已被移动或删除。', resolved, '请刷新列表后重试。');
    }
    if (!stat.isDirectory()) throw new AppError('INVALID_PATH', '目标路径不是文件夹。', resolved);
    return resolved;
  };

  // ---------------------------- application ----------------------------
  handle('app:bootstrap', () => service.bootstrap());
  handle('app:check-env', async () => {
    const env = await service.checkEnvironment();
    return env;
  });

  // ---------------------------- repositories ---------------------------
  handle('repo:add-dialog', async () => {
    const selected = await pickDirectory('选择 Git 仓库目录');
    if (!selected) return null;
    return service.addRepository(selected);
  });
  handle('repo:add-path', (repoPath: string) => service.addRepository(repoPath));
  handle('repo:remove', (id: string) => service.removeRepository(id));
  handle('repo:relocate-dialog', async (id: string) => {
    const selected = await pickDirectory('重新选择 Git 仓库目录');
    if (!selected) return null;
    return service.relocateRepository(id, selected);
  });
  handle('repo:refresh', (id: string) => service.refreshRepository(id));
  handle('repo:refresh-all', () => service.refreshAll());
  handle('repo:cancel-queries', () => service.cancelQueries());
  handle('repo:set-last', (id: string | null) => service.setLastRepository(id));

  // ----------------------------- worktrees -----------------------------
  handle('worktree:preview', (input: CreateWorktreeInput) => service.previewWorktree(input));
  handle('worktree:create', (input: CreateWorktreeInput) => service.createWorktree(input));
  handle('worktree:remove', (input: DeleteWorktreeInput) => service.removeWorktree(input));
  handle('worktree:prune', (repoId: string) => service.pruneWorktrees(repoId));
  handle('worktree:switch-branch', (input: Parameters<AppService['switchWorktreeBranch']>[0]) =>
    service.switchWorktreeBranch(input),
  );

  // ----------------------------- branches ------------------------------
  handle('branches:list', (repoId: string) => service.listBranches(repoId));
  handle('branches:create', (input: Parameters<AppService['createBranch']>[0]) => service.createBranch(input));
  handle('branches:remove', (input: Parameters<AppService['deleteBranch']>[0]) => service.deleteBranch(input));
  handle('branches:rename', (input: Parameters<AppService['renameBranch']>[0]) => service.renameBranch(input));
  handle('branches:track', (input: Parameters<AppService['trackBranch']>[0]) => service.trackBranch(input));

  // ------------------------------- tasks -------------------------------
  handle('tasks:list', (worktreeId: string) => service.listTasks(worktreeId));
  handle('tasks:create', (input: Parameters<AppService['createTask']>[0]) => service.createTask(input));
  handle('tasks:update', (taskId: string, input: Parameters<AppService['updateTask']>[1]) =>
    service.updateTask(taskId, input),
  );
  handle('tasks:status', (taskId: string, status: Parameters<AppService['updateTaskStatus']>[1]) =>
    service.updateTaskStatus(taskId, status),
  );
  handle('tasks:remove', (taskId: string) => service.deleteTask(taskId));
  handle('tasks:open', (taskId: string) => service.markTaskOpened(taskId));
  handle('tasks:orphans', () => service.listOrphanTasks());
  handle('tasks:reassign', (taskId: string, repoId: string, worktreeId: string) =>
    service.reassignTask(taskId, repoId, worktreeId),
  );
  handle('tasks:targets', () => service.listTaskTargets());
  handle('tasks:cleanup-queue', () => service.listTaskCleanupQueue());
  handle('tasks:cleanup-retry', () => service.retryTaskCleanup());

  // ------------------------------- github -------------------------------
  handle('github:status', () => githubService.status());
  handle('github:connect', (token: string) => githubService.connect(token));
  handle('github:disconnect', () => githubService.disconnect());
  handle('github:repos', () => githubService.listAccessibleRepositories());
  handle('github:added', () => githubService.addedRepositories());
  handle('github:repo-add', (fullName: string) => githubService.addRepository(fullName));
  handle('github:repo-remove', (fullName: string) => githubService.removeRepository(fullName));
  handle('github:repo-detail', (fullName: string) => githubService.getRepositoryDetail(fullName));
  handle('github:repo-refresh', (fullName: string) => githubService.refreshRepository(fullName));
  handle('github:graph', (fullName: string) => githubService.getRepositoryGraph(fullName));
  handle('github:history', (fullName: string, months: number) => githubService.loadRepositoryHistory(fullName, months));
  handle('github:commit-detail', (fullName: string, sha: string) => githubService.getCommitDetail(fullName, sha));
  handle('github:local-repos', () => githubService.listLocalRepositories());
  handle('github:associations-set', (fullName: string, repoIds: string[]) => githubService.setLocalAssociations(fullName, repoIds));
  handle('github:sync-analysis', async (fullName: string) =>
    syncService.analyzeRepositories(await githubService.getAssociatedLocalRepositories(fullName)),
  );
  handle(
    'github:sync-preview',
    async (
      fullName: string,
      repositoryId: string,
      worktreePath: string,
      action: 'pull' | 'push' | 'merge' | 'fetch' | 'abort-merge',
      options: { forceWithLease?: boolean },
    ) => {
      const repositories = await githubService.getAssociatedLocalRepositories(fullName);
      const repository = repositories.find((item) => item.id === repositoryId);
      if (!repository) {
        throw new AppError('GITHUB_SYNC_REPO_NOT_ASSOCIATED', '该本地仓库没有关联到当前 GitHub 仓库。', repositoryId, '请在“管理关联”中重新关联后再试。');
      }
      return syncService.preview({ fullName, repository, worktreePath, action, options });
    },
  );
  handle('github:sync-execute', (fullName: string, confirmationId: string) => syncService.execute(fullName, confirmationId));
  handle('github:sync-preferences', () => githubService.getSyncPreferences());
  handle('github:sync-preferences-set', (enabled: boolean) => githubService.setSyncPreferences(enabled));

  // ------------------------------- logs --------------------------------
  handle('logs:list', () => service.listLogs());
  handle('logs:clear', () => service.clearLogs());

  // ----------------------------- settings ------------------------------
  handle('settings:update', (patch: Parameters<AppService['updateSettings']>[0]) => service.updateSettings(patch));
  handle('settings:reset', () => service.resetSettings());

  // ------------------------------ dialogs ------------------------------
  handle('dialog:directory', (title?: string, defaultPath?: string) =>
    pickDirectory(typeof title === 'string' && title.trim() ? title : '选择文件夹', defaultPath),
  );
  handle('dialog:file', async (title?: string, defaultPath?: string) => {
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, {
          title: typeof title === 'string' && title.trim() ? title : '选择程序',
          properties: ['openFile'],
          defaultPath: directoryDefault(defaultPath),
          filters: [
            { name: '程序', extensions: ['exe', 'cmd', 'bat', 'com'] },
            { name: '所有文件', extensions: ['*'] },
          ],
        })
      : await dialog.showOpenDialog({
          title: '选择程序',
          properties: ['openFile'],
          filters: [
            { name: '程序', extensions: ['exe', 'cmd', 'bat', 'com'] },
            { name: '所有文件', extensions: ['*'] },
          ],
        });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });

  // ------------------------------ system -------------------------------
  handle('system:open-folder', async (target: string) => {
    const resolved = await requireDirectory(target);
    const error = await shell.openPath(resolved);
    if (error) {
      throw new AppError('OPEN_FOLDER_FAILED', '无法打开文件夹。', error, '请检查系统文件管理器是否可用，或手动打开该路径。');
    }
    return true;
  });
  handle('system:open-editor', async (target: string) => {
    const resolved = await requireDirectory(target);
    const result = await openInEditor(resolved, service.store.settings.editorCommand);
    void result;
    return true;
  });
  handle('system:open-terminal', async (target: string) => {
    const resolved = await requireDirectory(target);
    const result = await openInTerminal(resolved, service.store.settings, service.runner.executable);
    void result;
    return true;
  });
  handle('system:copy', (text: string) => {
    clipboard.writeText(text);
    return true;
  });
  handle('system:join-path', (parent: string, child: string, platform: string) => {
    const api = platform === 'win32' ? path.win32 : path.posix;
    return api.join(parent, child);
  });
}

function buildMenu(): void {
  const template: Electron.MenuItemConstructorOptions[] = [];
  if (process.platform === 'darwin') template.push({ role: 'appMenu' });
  template.push(
    { role: 'editMenu' },
    { role: 'windowMenu' },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow(): void {
  const productionEntryPath = path.join(app.getAppPath(), 'dist', 'index.html');
  const trustedNavigation = navigationOptions();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    title: 'GitTree',
    backgroundColor: '#f4f6f3',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedNavigation(url, trustedNavigation)) event.preventDefault();
  });
  mainWindow.webContents.on('will-redirect', (event, url) => {
    if (!isTrustedNavigation(url, trustedNavigation)) event.preventDefault();
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12' && !input.control && !input.alt) {
      mainWindow?.webContents.toggleDevTools();
      event.preventDefault();
    }
  });

  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    void mainWindow.loadFile(productionEntryPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    if (dataDirInitError) throw dataDirInitError;
    await fs.promises.mkdir(dataDir, { recursive: true });
    service = new AppService({
      dataDir,
      gitCommand: process.env.GIT_TREE_GIT || undefined,
    });
    await service.init();
    githubService = new GitHubService({
      dataDir,
      vault: createSafeStorageVault(dataDir, safeStorage),
      fetchImpl: (url, init) => net.fetch(url, init as never),
      localProvider: new GitHubLocalGitProvider(service.runner, () => service.store.repositories),
    });
    syncService = new GitHubSyncService(service.runner);
    const autoFetchTimer = setInterval(() => {
      void (async () => {
        try {
          const repositories = await githubService.getAutoFetchRepositories();
          for (const repository of repositories) await syncService.autoFetchRepository(repository);
        } catch {
          // Automatic fetch is best-effort; manual sync remains available.
        }
      })();
    }, 5 * 60 * 1000);
    autoFetchTimer.unref();
    registerIpc();
    buildMenu();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((error) => {
    dialog.showErrorBox('GitTree 启动失败', error instanceof Error ? error.stack || error.message : String(error));
    app.quit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}

// Wait for the serialized state write chain before the process exits so the last successful
// operation is not lost between writeFile and rename. Bound the wait so quitting never hangs.
let quitFlushDone = false;
let quitFlushStarted = false;
app.on('before-quit', (event) => {
  if (quitFlushDone || !service) return;
  event.preventDefault();
  if (quitFlushStarted) return;
  quitFlushStarted = true;
  const timeout = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 3000);
    timer.unref();
  });
  void Promise.race([service.store.flush(), timeout]).finally(() => {
    quitFlushDone = true;
    app.quit();
  });
});
