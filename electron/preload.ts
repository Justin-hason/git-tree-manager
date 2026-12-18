import { contextBridge, ipcRenderer } from 'electron';
import type { RendererApi } from '../src/shared/types';

const invoke = <T>(channel: string, ...args: unknown[]): Promise<T> => ipcRenderer.invoke(channel, ...args) as Promise<T>;

const api: RendererApi = {
  bootstrap: () => invoke('app:bootstrap'),
  checkEnvironment: () => invoke('app:check-env'),
  repositories: {
    addFromDialog: () => invoke('repo:add-dialog'),
    addPath: (repoPath) => invoke('repo:add-path', repoPath),
    remove: (id) => invoke('repo:remove', id),
    relocateFromDialog: (id) => invoke('repo:relocate-dialog', id),
    refresh: (id) => invoke('repo:refresh', id),
    refreshAll: () => invoke('repo:refresh-all'),
    cancelQueries: () => invoke('repo:cancel-queries'),
    setLast: (id) => invoke('repo:set-last', id),
  },
  worktrees: {
    preview: (input) => invoke('worktree:preview', input),
    create: (input) => invoke('worktree:create', input),
    remove: (input) => invoke('worktree:remove', input),
    prune: (repoId) => invoke('worktree:prune', repoId),
    switchBranch: (input) => invoke('worktree:switch-branch', input),
  },
  branches: {
    list: (repoId) => invoke('branches:list', repoId),
    create: (input) => invoke('branches:create', input),
    remove: (input) => invoke('branches:remove', input),
    rename: (input) => invoke('branches:rename', input),
    track: (input) => invoke('branches:track', input),
  },
  tasks: {
    list: (worktreeId) => invoke('tasks:list', worktreeId),
    create: (input) => invoke('tasks:create', input),
    update: (taskId, input) => invoke('tasks:update', taskId, input),
    updateStatus: (taskId, status) => invoke('tasks:status', taskId, status),
    remove: (taskId) => invoke('tasks:remove', taskId),
    markOpened: (taskId) => invoke('tasks:open', taskId),
    listOrphans: () => invoke('tasks:orphans'),
    reassign: (taskId, repoId, worktreeId) => invoke('tasks:reassign', taskId, repoId, worktreeId),
    listTargets: () => invoke('tasks:targets'),
    cleanupQueue: () => invoke('tasks:cleanup-queue'),
    retryCleanup: () => invoke('tasks:cleanup-retry'),
  },
  github: {
    status: () => invoke('github:status'),
    connect: (token) => invoke('github:connect', token),
    disconnect: () => invoke('github:disconnect'),
    accessibleRepos: () => invoke('github:repos'),
    addedRepositories: () => invoke('github:added'),
    addRepository: (fullName) => invoke('github:repo-add', fullName),
    removeRepository: (fullName) => invoke('github:repo-remove', fullName),
    repository: (fullName) => invoke('github:repo-detail', fullName),
    refreshRepository: (fullName) => invoke('github:repo-refresh', fullName),
    graph: (fullName) => invoke('github:graph', fullName),
    loadHistory: (fullName, months) => invoke('github:history', fullName, months),
    commitDetail: (fullName, sha) => invoke('github:commit-detail', fullName, sha),
    localRepositories: () => invoke('github:local-repos'),
    setLocalAssociations: (fullName, repoIds) => invoke('github:associations-set', fullName, repoIds),
    syncAnalysis: (fullName) => invoke('github:sync-analysis', fullName),
    previewSync: (fullName, repositoryId, worktreePath, action, options) =>
      invoke('github:sync-preview', fullName, repositoryId, worktreePath, action, options),
    executeSync: (fullName, confirmationId) => invoke('github:sync-execute', fullName, confirmationId),
    syncPreferences: () => invoke('github:sync-preferences'),
    setSyncPreferences: (enabled) => invoke('github:sync-preferences-set', enabled),
  },
  logs: {
    list: () => invoke('logs:list'),
    clear: () => invoke('logs:clear'),
  },
  settings: {
    update: (patch) => invoke('settings:update', patch),
    reset: () => invoke('settings:reset'),
  },
  dialogs: {
    selectDirectory: (title, defaultPath) => invoke('dialog:directory', title, defaultPath),
    selectFile: (title, defaultPath) => invoke('dialog:file', title, defaultPath),
  },
  system: {
    openFolder: (target) => invoke('system:open-folder', target),
    openInEditor: (target) => invoke('system:open-editor', target),
    openInTerminal: (target) => invoke('system:open-terminal', target),
    copyText: (text) => invoke('system:copy', text),
    joinPath: (parent, child, platform) => invoke('system:join-path', parent, child, platform),
  },
};

contextBridge.exposeInMainWorld('gtm', api);
