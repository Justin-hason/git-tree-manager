import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, OperationLog, WorktreeTask } from '../../src/shared/types';
import {
  CURRENT_SCHEMA_VERSION,
  createDefaultSettings,
  FutureSchemaError,
  MAX_LOGS,
  migrateState,
  type PersistedState,
  type StoredRepository,
} from './migrations';
import { AppError } from './errors';

export type { StoredRepository } from './migrations';
export { createDefaultSettings } from './migrations';

/** Fields that may be changed after a task has been created. Identity and creation time are immutable. */
export type WorktreeTaskPatch = Partial<
  Pick<WorktreeTask, 'title' | 'description' | 'status' | 'updatedAt' | 'lastOpenedAt'>
>;

const TASK_PATCH_KEYS = new Set(['title', 'description', 'status', 'updatedAt', 'lastOpenedAt']);

function cloneTask(task: WorktreeTask): WorktreeTask {
  return {
    id: task.id,
    worktreeId: task.worktreeId,
    title: task.title,
    description: task.description,
    status: task.status,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    lastOpenedAt: task.lastOpenedAt,
  };
}

/**
 * JSON-file persistence with serialized, atomic writes and schema-aware loading.
 *
 * Safety rules:
 * - Legacy files are backed up (state.backup-v<old>-*.json) before they are rewritten.
 * - Files from a newer schemaVersion, or files that fail migration/validation, are never
 *   overwritten: the store enters a read-only protection mode for the session and keeps
 *   the original state.json untouched.
 * - Unparseable JSON is renamed to state.corrupt-*.json (never deleted) before starting fresh.
 */
export class Store {
  readonly dataDir: string;
  readonly statePath: string;
  readonly defaultSettings: AppSettings;

  repositories: StoredRepository[] = [];
  settings: AppSettings;
  logs: OperationLog[] = [];
  lastRepoId: string | null = null;

  /** True when the original state.json must not be touched (future schema or failed migration). */
  readOnly = false;
  /** User-facing explanation shown by the renderer as a startup warning. */
  loadWarning: string | null = null;

  private writeChain: Promise<void> = Promise.resolve();
  /** Per-worktree task metadata. Kept private; callers only receive copies. */
  private taskRecords: WorktreeTask[] = [];

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.defaultSettings = createDefaultSettings(path.join(dataDir, 'worktrees'));
    this.settings = { ...this.defaultSettings };
  }

  private resetInMemoryState(): void {
    this.repositories = [];
    this.settings = { ...this.defaultSettings };
    this.logs = [];
    this.lastRepoId = null;
    this.taskRecords = [];
  }

  private serializeState(): string {
    const snapshot: PersistedState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      repositories: this.repositories,
      settings: this.settings,
      logs: this.logs,
      lastRepoId: this.lastRepoId,
      tasks: this.taskRecords,
    };
    return JSON.stringify(snapshot, null, 2);
  }

  private async writeSnapshot(snapshot = this.serializeState()): Promise<void> {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, snapshot, 'utf8');
    await fs.promises.rename(tmp, this.statePath);
  }

  private async uniqueBackupPath(prefix: string): Promise<string> {
    const stamp = Date.now();
    let candidate = path.join(this.dataDir, `${prefix}-${stamp}.json`);
    let counter = 1;
    while (fs.existsSync(candidate)) {
      candidate = path.join(this.dataDir, `${prefix}-${stamp}-${counter}.json`);
      counter += 1;
    }
    return candidate;
  }

  async load(): Promise<void> {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    this.readOnly = false;
    this.loadWarning = null;

    let raw: string;
    try {
      raw = await fs.promises.readFile(this.statePath, 'utf8');
    } catch {
      return; // First launch: keep default in-memory state.
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // Preserve corrupt data for manual recovery instead of deleting or overwriting it.
      try {
        const corruptPath = await this.uniqueBackupPath('state.corrupt');
        await fs.promises.rename(this.statePath, corruptPath);
        this.resetInMemoryState();
        this.loadWarning = `本地数据文件无法解析为 JSON，已原样保留为 ${path.basename(corruptPath)}，本次以默认状态启动。`;
      } catch (error) {
        // Renaming failed: keep the original file untouched and refuse to persist over it.
        this.resetInMemoryState();
        this.readOnly = true;
        this.loadWarning = `本地数据文件损坏，且无法创建备份（${error instanceof Error ? error.message : String(error)}）。为保护原始文件，本次会话以只读保护模式运行。`;
      }
      return;
    }

    try {
      const outcome = migrateState(parsed, this.defaultSettings);

      if (outcome.needsRewrite) {
        // Copy the original bytes before any migration rewrite. If this fails, nothing is written.
        const backupPath = await this.uniqueBackupPath(`state.backup-v${outcome.fromVersion}`);
        await fs.promises.copyFile(this.statePath, backupPath, fs.constants.COPYFILE_EXCL);
      }

      this.repositories = outcome.state.repositories;
      this.settings = outcome.state.settings;
      this.logs = outcome.state.logs;
      this.lastRepoId = outcome.state.lastRepoId;
      this.taskRecords = outcome.state.tasks.map(cloneTask);

      if (outcome.needsRewrite) {
        try {
          await this.writeSnapshot();
        } catch (error) {
          // The backup and original are still intact; continue with migrated in-memory data but stop writing.
          this.readOnly = true;
          this.loadWarning = `本地数据文件已读取并迁移，但写回新格式失败（${error instanceof Error ? error.message : String(error)}）。原始文件和备份保持不变，本次会话不再写入状态文件。`;
        }
      }
    } catch (error) {
      // Migration/validation failed. Do not modify or overwrite state.json.
      this.resetInMemoryState();
      this.readOnly = true;
      if (error instanceof FutureSchemaError) {
        this.loadWarning = `本地数据文件由更新版本的 GitTree 创建（schemaVersion ${error.schemaVersion}，当前最高支持 ${CURRENT_SCHEMA_VERSION}）。为避免覆盖原始数据，本次会话以只读保护模式运行，原文件保持不变：${this.statePath}`;
      } else {
        this.loadWarning = `本地数据文件无法迁移或结构不正确，原始文件保持不变：${this.statePath}。原因：${error instanceof Error ? error.message : String(error)}。本次会话以只读保护模式运行。`;
      }
    }
  }

  persist(): Promise<void> {
    // Protected mode: never overwrite an original file that could not be migrated safely.
    if (this.readOnly) return Promise.resolve();
    const snapshot = this.serializeState();
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(() => this.writeSnapshot(snapshot));
    return this.writeChain;
  }

  async flush(): Promise<void> {
    await this.writeChain.catch(() => undefined);
  }

  async addLog(log: OperationLog): Promise<void> {
    this.logs.unshift(log);
    if (this.logs.length > MAX_LOGS) this.logs.length = MAX_LOGS;
    await this.persist().catch(() => undefined);
  }

  async clearLogs(): Promise<void> {
    this.logs = [];
    await this.persist();
  }

  getRepository(id: string): StoredRepository | undefined {
    return this.repositories.find((repo) => repo.id === id);
  }

  /* ------------------------------ tasks ---------------------------------- */

  /** Copies of all tasks (kept for read-only inspection; mutations go through the methods below). */
  get tasks(): WorktreeTask[] {
    return this.taskRecords.map(cloneTask);
  }

  private assertTaskWritable(): void {
    if (!this.readOnly) return;
    throw new AppError(
      'STATE_READ_ONLY',
      '本地数据文件处于只读保护模式，无法修改任务。',
      this.loadWarning ?? '数据文件需要迁移或来自更新版本，原始文件保持不变。',
      '请先备份并处理 data/state.json（升级 GitTree 或修复数据文件），然后重新启动应用。',
    );
  }

  private async persistTaskChange(): Promise<void> {
    try {
      await this.persist();
    } catch (error) {
      throw new AppError(
        'STATE_WRITE_FAILED',
        '任务变更未能写入本地数据文件。',
        error instanceof Error ? error.message : String(error),
        '请检查 data 目录的写入权限和磁盘空间，然后重试。',
      );
    }
  }

  /** Return copies of all tasks attached to one worktree (insertion order). */
  getTasksByWorktree(worktreeId: string): WorktreeTask[] {
    return this.taskRecords.filter((task) => task.worktreeId === worktreeId).map(cloneTask);
  }

  /** Return a copy of one task, or undefined when it does not exist. */
  getTaskById(taskId: string): WorktreeTask | undefined {
    const task = this.taskRecords.find((item) => item.id === taskId);
    return task ? cloneTask(task) : undefined;
  }

  /** Add a new task. IDs are unique across all worktrees and repositories. */
  async addTask(task: WorktreeTask): Promise<WorktreeTask> {
    this.assertTaskWritable();
    if (!task || typeof task !== 'object' || typeof task.id !== 'string' || !task.id || typeof task.worktreeId !== 'string' || !task.worktreeId) {
      throw new AppError('INVALID_TASK', '任务数据格式不正确：必须包含非空的 id 与 worktreeId。');
    }
    if (this.taskRecords.some((item) => item.id === task.id)) {
      throw new AppError('TASK_ALREADY_EXISTS', `任务“${task.id}”已经存在，不能重复创建。`, task.id);
    }
    const stored = cloneTask(task);
    this.taskRecords.push(stored);
    await this.persistTaskChange();
    return cloneTask(stored);
  }

  /**
   * Apply an allow-listed patch to a task. AppService owns business validation and timestamps;
   * the Store only guarantees immutable identity fields, unique IDs and copy isolation.
   */
  async updateTask(taskId: string, patch: WorktreeTaskPatch): Promise<WorktreeTask> {
    this.assertTaskWritable();
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new AppError('INVALID_TASK_PATCH', '任务更新内容格式不正确。');
    }
    const keys = Object.keys(patch);
    for (const key of keys) {
      if (!TASK_PATCH_KEYS.has(key)) {
        throw new AppError(
          'TASK_FIELD_NOT_EDITABLE',
          '禁止修改任务 ID、Worktree ID、创建时间或其它系统字段。',
          `不允许更新的字段：${key}`,
        );
      }
    }
    if (keys.length === 0) {
      throw new AppError('INVALID_TASK_PATCH', '没有提供可更新的任务字段。');
    }
    const index = this.taskRecords.findIndex((item) => item.id === taskId);
    if (index === -1) {
      throw new AppError('TASK_NOT_FOUND', '找不到指定的任务，它可能已经被删除。', taskId, '请刷新任务列表后重试。');
    }
    const current = this.taskRecords[index];
    const updated: WorktreeTask = { ...current };
    if ('title' in patch && patch.title !== undefined) updated.title = patch.title;
    if ('description' in patch && patch.description !== undefined) updated.description = patch.description;
    if ('status' in patch && patch.status !== undefined) updated.status = patch.status;
    if ('updatedAt' in patch && patch.updatedAt !== undefined) updated.updatedAt = patch.updatedAt;
    if ('lastOpenedAt' in patch && patch.lastOpenedAt !== undefined) updated.lastOpenedAt = patch.lastOpenedAt;
    this.taskRecords[index] = cloneTask(updated);
    await this.persistTaskChange();
    return cloneTask(updated);
  }

  /** Delete one task; throws TASK_NOT_FOUND when it does not exist. */
  async deleteTask(taskId: string): Promise<boolean> {
    this.assertTaskWritable();
    const index = this.taskRecords.findIndex((item) => item.id === taskId);
    if (index === -1) {
      throw new AppError('TASK_NOT_FOUND', '找不到指定的任务，它可能已经被删除。', taskId, '请刷新任务列表后重试。');
    }
    this.taskRecords.splice(index, 1);
    await this.persistTaskChange();
    return true;
  }

  /** Delete every task attached to the given worktree IDs in one persisted mutation. */
  async deleteTasksByWorktrees(worktreeIds: readonly string[]): Promise<number> {
    this.assertTaskWritable();
    const ids = new Set(worktreeIds);
    if (ids.size === 0) return 0;
    const before = this.taskRecords.length;
    this.taskRecords = this.taskRecords.filter((task) => !ids.has(task.worktreeId));
    const removed = before - this.taskRecords.length;
    if (removed > 0) await this.persistTaskChange();
    return removed;
  }

  /** Delete all tasks attached to one worktree and return how many were removed. */
  async deleteTasksByWorktree(worktreeId: string): Promise<number> {
    return this.deleteTasksByWorktrees([worktreeId]);
  }

  /**
   * Remove a repository record and all tasks of its worktrees in a single atomic write.
   * Used by AppService.removeRepository so repository removal and task cleanup stay consistent.
   */
  async removeRepositoryAndTasks(
    repositoryId: string,
    worktreeIds: readonly string[],
  ): Promise<{ repositoryRemoved: boolean; removedTasks: number }> {
    this.assertTaskWritable();
    const ids = new Set(worktreeIds);
    const repositoryIndex = this.repositories.findIndex((repo) => repo.id === repositoryId);
    const tasksBefore = this.taskRecords.length;
    if (repositoryIndex !== -1) this.repositories.splice(repositoryIndex, 1);
    if (this.lastRepoId === repositoryId) this.lastRepoId = null;
    this.taskRecords = this.taskRecords.filter((task) => !ids.has(task.worktreeId));
    const removedTasks = tasksBefore - this.taskRecords.length;
    try {
      await this.persist();
    } catch (error) {
      throw new AppError(
        'STATE_WRITE_FAILED',
        '移除仓库时未能写入本地数据文件。',
        error instanceof Error ? error.message : String(error),
        '请检查 data 目录的写入权限和磁盘空间后重试。',
      );
    }
    return { repositoryRemoved: repositoryIndex !== -1, removedTasks };
  }
}
