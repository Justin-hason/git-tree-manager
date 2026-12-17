import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApiResult, CreateWorktreeInput, DeleteWorktreeInput } from '../src/shared/types';
import { AppError, serializeError } from './backend/errors';
import { openInEditor, openInTerminal } from './backend/launcher';
import { AppService } from './backend/service';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

app.setName('GitTree');

// GitTree is a portable, local-first application: settings, logs and Chromium's profile live in a
// "data" directory beside the executable (or inside the project in development). GIT_TREE_DATA_DIR
// overrides the location for tests and advanced setups.
const rawDataDir = process.env.GIT_TREE_DATA_DIR?.trim();
const dataDir = rawDataDir
  ? path.resolve(rawDataDir)
  : app.isPackaged
    ? path.join(path.dirname(app.getPath('exe')), 'data')
    : path.join(app.getAppPath(), '.runtime');
fs.mkdirSync(path.join(dataDir, 'electron-profile'), { recursive: true });
app.setPath('userData', path.join(dataDir, 'electron-profile'));

const devServerUrl = process.env.VITE_DEV_SERVER_URL;
let mainWindow: BrowserWindow | null = null;
let service: AppService;

function registerIpc(): void {
  const handle = (channel: string, handler: (...args: any[]) => unknown) => {
    ipcMain.handle(channel, async (_event, ...args: unknown[]): Promise<ApiResult<unknown>> => {
      try {
        const data = await handler(...args);
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error: serializeError(error) };
      }
    });
  };

  const directoryDefault = (candidate: unknown): string | undefined => {
    return typeof candidate === 'string' && candidate.trim() && fs.existsSync(candidate) ? candidate : undefined;
  };

  const pickDirectory = async (title: string, defaultPath?: unknown): Promise<string | null> => {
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

  const requireDirectory = async (target: unknown): Promise<string> => {
    if (typeof target !== 'string' || !target.trim()) throw new AppError('INVALID_PATH', '路径为空。');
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
  handle('repo:add-path', (repoPath: unknown) => service.addRepository(String(repoPath ?? '')));
  handle('repo:remove', (id: unknown) => service.removeRepository(String(id ?? '')));
  handle('repo:relocate-dialog', async (id: unknown) => {
    const selected = await pickDirectory('重新选择 Git 仓库目录');
    if (!selected) return null;
    return service.relocateRepository(String(id ?? ''), selected);
  });
  handle('repo:refresh', (id: unknown) => service.refreshRepository(String(id ?? '')));
  handle('repo:refresh-all', () => service.refreshAll());
  handle('repo:cancel-queries', () => service.cancelQueries());
  handle('repo:set-last', (id: unknown) => service.setLastRepository(id === null ? null : String(id)));

  // ----------------------------- worktrees -----------------------------
  handle('worktree:preview', (input: CreateWorktreeInput) => service.previewWorktree(input));
  handle('worktree:create', (input: CreateWorktreeInput) => service.createWorktree(input));
  handle('worktree:remove', (input: DeleteWorktreeInput) => service.removeWorktree(input));
  handle('worktree:prune', (repoId: unknown) => service.pruneWorktrees(String(repoId ?? '')));
  handle('worktree:switch-branch', (input: Parameters<AppService['switchWorktreeBranch']>[0]) =>
    service.switchWorktreeBranch(input),
  );

  // ----------------------------- branches ------------------------------
  handle('branches:list', (repoId: unknown) => service.listBranches(String(repoId ?? '')));
  handle('branches:create', (input: Parameters<AppService['createBranch']>[0]) => service.createBranch(input));
  handle('branches:remove', (input: Parameters<AppService['deleteBranch']>[0]) => service.deleteBranch(input));
  handle('branches:rename', (input: Parameters<AppService['renameBranch']>[0]) => service.renameBranch(input));
  handle('branches:track', (input: Parameters<AppService['trackBranch']>[0]) => service.trackBranch(input));

  // ------------------------------- logs --------------------------------
  handle('logs:list', () => service.listLogs());
  handle('logs:clear', () => service.clearLogs());

  // ----------------------------- settings ------------------------------
  handle('settings:update', (patch: Parameters<AppService['updateSettings']>[0]) => service.updateSettings(patch));
  handle('settings:reset', () => service.resetSettings());

  // ------------------------------ dialogs ------------------------------
  handle('dialog:directory', (title: unknown, defaultPath: unknown) =>
    pickDirectory(typeof title === 'string' && title.trim() ? title : '选择文件夹', defaultPath),
  );
  handle('dialog:file', async (title: unknown, defaultPath: unknown) => {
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
  handle('system:open-folder', async (target: unknown) => {
    const resolved = await requireDirectory(target);
    const error = await shell.openPath(resolved);
    if (error) {
      throw new AppError('OPEN_FOLDER_FAILED', '无法打开文件夹。', error, '请检查系统文件管理器是否可用，或手动打开该路径。');
    }
    return true;
  });
  handle('system:open-editor', async (target: unknown) => {
    const resolved = await requireDirectory(target);
    const result = await openInEditor(resolved, service.store.settings.editorCommand);
    void result;
    return true;
  });
  handle('system:open-terminal', async (target: unknown) => {
    const resolved = await requireDirectory(target);
    const result = await openInTerminal(resolved, service.store.settings, service.runner.executable);
    void result;
    return true;
  });
  handle('system:copy', (text: unknown) => {
    clipboard.writeText(typeof text === 'string' ? text : String(text ?? ''));
    return true;
  });
  handle('system:join-path', (parent: unknown, child: unknown, platform: unknown) => {
    const api = platform === 'win32' ? path.win32 : path.posix;
    return api.join(String(parent ?? ''), String(child ?? ''));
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
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (devServerUrl && url.startsWith(devServerUrl)) return;
    if (!devServerUrl && url.startsWith('file:')) return;
    event.preventDefault();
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
    void mainWindow.loadFile(path.join(app.getAppPath(), 'dist', 'index.html'));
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
    await fs.promises.mkdir(dataDir, { recursive: true });
    service = new AppService({
      dataDir,
      gitCommand: process.env.GIT_TREE_GIT || undefined,
    });
    await service.init();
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
