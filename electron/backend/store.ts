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

export type { StoredRepository } from './migrations';
export { createDefaultSettings } from './migrations';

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
  /** Per-worktree task metadata. Stored only in state.json, never in Git repositories. */
  tasks: WorktreeTask[] = [];

  /** True when the original state.json must not be touched (future schema or failed migration). */
  readOnly = false;
  /** User-facing explanation shown by the renderer as a startup warning. */
  loadWarning: string | null = null;

  private writeChain: Promise<void> = Promise.resolve();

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
    this.tasks = [];
  }

  private serializeState(): string {
    const snapshot: PersistedState = {
      schemaVersion: CURRENT_SCHEMA_VERSION,
      repositories: this.repositories,
      settings: this.settings,
      logs: this.logs,
      lastRepoId: this.lastRepoId,
      tasks: this.tasks,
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
      this.tasks = outcome.state.tasks;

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
}
