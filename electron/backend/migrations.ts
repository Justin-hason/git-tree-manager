import {
  WORKTREE_TASK_STATUSES,
  type AppSettings,
  type OperationLog,
  type TaskCleanupItem,
  type WorktreeBinding,
  type WorktreeTask,
  type WorktreeTaskStatus,
} from '../../src/shared/types';

export const CURRENT_SCHEMA_VERSION = 3;
export const MAX_LOGS = 400;

export interface StoredRepository {
  id: string;
  path: string;
  name: string;
  addedAt: string;
}

export interface PersistedState {
  schemaVersion: number;
  repositories: StoredRepository[];
  settings: AppSettings;
  logs: OperationLog[];
  lastRepoId: string | null;
  /** Local task metadata per worktree. Added in schemaVersion 2. */
  tasks: WorktreeTask[];
  /** Last confirmed worktree identity/path/branch bindings. Added in schemaVersion 3. */
  worktreeBindings: WorktreeBinding[];
  /** Deferred task cleanups waiting for a successful state write. Added in schemaVersion 3. */
  taskCleanupQueue: TaskCleanupItem[];
}

/** Raised when state.json was written by a newer GitTree with an unknown schemaVersion. */
export class FutureSchemaError extends Error {
  readonly schemaVersion: number;

  constructor(schemaVersion: number) {
    super(`schemaVersion ${schemaVersion} is newer than supported version ${CURRENT_SCHEMA_VERSION}`);
    this.name = 'FutureSchemaError';
    this.schemaVersion = schemaVersion;
  }
}

/** Raised when a state file cannot be validated or migrated safely. */
export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

export function createDefaultSettings(worktreeRoot: string): AppSettings {
  return {
    worktreeRoot,
    branchPrefix: 'feature/',
    editorCommand: 'code',
    terminalType: 'wt',
    terminalCustomCommand: '',
    theme: 'system',
    refreshOnStartup: true,
    autoRefresh: false,
    autoLoadLastRepo: true,
  };
}

/** Fill missing or wrongly typed settings fields from defaults without overriding valid user values. */
export function sanitizeSettings(input: Partial<AppSettings> | undefined, defaults: AppSettings): AppSettings {
  const source = input ?? {};
  const themes = new Set(['system', 'light', 'dark']);
  const terminalTypes = new Set(['wt', 'powershell', 'cmd', 'git-bash', 'custom']);
  return {
    worktreeRoot: typeof source.worktreeRoot === 'string' ? source.worktreeRoot : defaults.worktreeRoot,
    branchPrefix: typeof source.branchPrefix === 'string' ? source.branchPrefix : defaults.branchPrefix,
    editorCommand: typeof source.editorCommand === 'string' ? source.editorCommand : defaults.editorCommand,
    terminalType: terminalTypes.has(String(source.terminalType))
      ? (source.terminalType as AppSettings['terminalType'])
      : defaults.terminalType,
    terminalCustomCommand:
      typeof source.terminalCustomCommand === 'string' ? source.terminalCustomCommand : defaults.terminalCustomCommand,
    theme: themes.has(String(source.theme)) ? (source.theme as AppSettings['theme']) : defaults.theme,
    refreshOnStartup:
      typeof source.refreshOnStartup === 'boolean' ? source.refreshOnStartup : defaults.refreshOnStartup,
    autoRefresh: typeof source.autoRefresh === 'boolean' ? source.autoRefresh : defaults.autoRefresh,
    autoLoadLastRepo:
      typeof source.autoLoadLastRepo === 'boolean' ? source.autoLoadLastRepo : defaults.autoLoadLastRepo,
  };
}

export function sanitizeRepositories(input: unknown): StoredRepository[] {
  if (!Array.isArray(input)) return [];
  const result: StoredRepository[] = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== 'string' || typeof record.path !== 'string' || typeof record.name !== 'string') continue;
    result.push({
      id: record.id,
      path: record.path,
      name: record.name,
      addedAt: typeof record.addedAt === 'string' ? record.addedAt : new Date().toISOString(),
    });
  }
  return result;
}

export function sanitizeLogs(input: unknown): OperationLog[] {
  if (!Array.isArray(input)) return [];
  return input
    .filter((item): item is OperationLog => {
      return Boolean(item && typeof item === 'object' && typeof (item as OperationLog).id === 'string');
    })
    .slice(0, MAX_LOGS);
}

/**
 * Keep valid task records and drop malformed entries. A missing `tasks` collection is
 * treated as empty by migrateState, so older/minimal state files never break repositories.
 */
export function sanitizeTasks(input: unknown): WorktreeTask[] {
  if (!Array.isArray(input)) return [];
  const allowedStatuses = new Set<string>(WORKTREE_TASK_STATUSES);
  const seenIds = new Set<string>();
  const tasks: WorktreeTask[] = [];
  for (const item of input) {
    if (!isPlainObject(item)) continue;
    const id = item.id;
    const worktreeId = item.worktreeId;
    const title = item.title;
    const description = item.description;
    const status = item.status;
    const createdAt = item.createdAt;
    const updatedAt = item.updatedAt;
    const lastOpenedAt = item.lastOpenedAt;
    if (typeof id !== 'string' || !id || typeof worktreeId !== 'string' || !worktreeId) continue;
    if (typeof title !== 'string' || typeof description !== 'string') continue;
    if (typeof status !== 'string' || !allowedStatuses.has(status)) continue;
    if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') continue;
    if (lastOpenedAt !== null && lastOpenedAt !== undefined && typeof lastOpenedAt !== 'string') continue;
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    tasks.push({
      id,
      worktreeId,
      title,
      description,
      status: status as WorktreeTaskStatus,
      createdAt,
      updatedAt,
      lastOpenedAt: lastOpenedAt ?? null,
    });
  }
  return tasks;
}

export function sanitizeWorktreeBindings(input: unknown): WorktreeBinding[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const result: WorktreeBinding[] = [];
  for (const item of input) {
    if (!isPlainObject(item)) continue;
    const { repoId, worktreeId, path, branch, isMain, active, lastSeenAt } = item;
    if (typeof repoId !== 'string' || !repoId || typeof worktreeId !== 'string' || !worktreeId) continue;
    if (typeof path !== 'string' || !path) continue;
    if (branch !== null && typeof branch !== 'string') continue;
    if (typeof isMain !== 'boolean' || typeof active !== 'boolean' || typeof lastSeenAt !== 'string') continue;
    const key = `${repoId}\u0000${worktreeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ repoId, worktreeId, path, branch, isMain, active, lastSeenAt });
  }
  return result;
}

export function sanitizeTaskCleanupQueue(input: unknown): TaskCleanupItem[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const result: TaskCleanupItem[] = [];
  for (const item of input) {
    if (!isPlainObject(item)) continue;
    const { repoId, worktreeId, createdAt, attempts, lastError } = item;
    if (typeof repoId !== 'string' || !repoId || typeof worktreeId !== 'string' || !worktreeId) continue;
    if (typeof createdAt !== 'string' || !createdAt) continue;
    if (typeof attempts !== 'number' || !Number.isFinite(attempts) || attempts < 0) continue;
    if (lastError !== null && typeof lastError !== 'string') continue;
    const key = `${repoId}\u0000${worktreeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ repoId, worktreeId, createdAt, attempts: Math.floor(attempts), lastError });
  }
  return result;
}

type RawState = Record<string, unknown>;
type MigrationStep = (state: RawState) => RawState;

/**
 * Each key N is the step that upgrades schemaVersion N-1 -> N.
 * Version 1 is the first released schema. The identity step lets unversioned files
 * and the earlier `{ version: 1 }` format flow through the same normalization path.
 * Version 2 adds the per-worktree `tasks` collection (empty for existing v1 data).
 * Version 3 adds worktree bindings and the deferred task cleanup queue.
 */
const MIGRATIONS: Record<number, MigrationStep> = {
  1: (state) => state,
  2: (state) => {
    // Preserve an existing tasks field (validated below) or create the empty collection.
    if (Object.prototype.hasOwnProperty.call(state, 'tasks')) return state;
    return { ...state, tasks: [] };
  },
  3: (state) => {
    let next = state;
    if (!Object.prototype.hasOwnProperty.call(next, 'worktreeBindings')) {
      next = { ...next, worktreeBindings: [] };
    }
    if (!Object.prototype.hasOwnProperty.call(next, 'taskCleanupQueue')) {
      next = { ...next, taskCleanupQueue: [] };
    }
    return next;
  },
};

function isPlainObject(value: unknown): value is RawState {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readSchemaVersion(raw: RawState): { version: number; hasSchemaVersion: boolean; hasLegacyVersion: boolean } {
  const hasSchemaVersion = Object.prototype.hasOwnProperty.call(raw, 'schemaVersion');
  const hasLegacyVersion = Object.prototype.hasOwnProperty.call(raw, 'version');
  if (hasSchemaVersion) {
    const value = raw.schemaVersion;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new MigrationError('schemaVersion 字段无效，应为非负整数。');
    }
    return { version: value, hasSchemaVersion, hasLegacyVersion };
  }
  if (hasLegacyVersion) {
    const value = raw.version;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      throw new MigrationError('旧版 version 字段无效，应为非负整数。');
    }
    return { version: value, hasSchemaVersion, hasLegacyVersion };
  }
  // Very early/unversioned files are treated as schema 0 and upgraded through step 1.
  return { version: 0, hasSchemaVersion, hasLegacyVersion };
}

export interface MigrationOutcome {
  state: PersistedState;
  fromVersion: number;
  /** True when the on-disk representation uses an older layout and should be backed up + rewritten. */
  needsRewrite: boolean;
}

/**
 * Validate, migrate and normalize raw JSON state into the current schema.
 * Missing top-level collections become empty; missing settings fields fall back to defaults,
 * while valid user values (repositories, logs, existing settings) are preserved.
 */
export function migrateState(input: unknown, defaults: AppSettings): MigrationOutcome {
  if (!isPlainObject(input)) throw new MigrationError('数据文件的根结构不是对象。');

  const { version, hasSchemaVersion, hasLegacyVersion } = readSchemaVersion(input);
  if (version > CURRENT_SCHEMA_VERSION) throw new FutureSchemaError(version);

  let working: RawState = { ...input };
  for (let target = version + 1; target <= CURRENT_SCHEMA_VERSION; target += 1) {
    const step = MIGRATIONS[target];
    if (!step) throw new MigrationError(`缺少从 schemaVersion ${target - 1} 到 ${target} 的迁移步骤。`);
    try {
      const next = step(working);
      if (!isPlainObject(next)) throw new Error('migration step did not return an object');
      working = next;
    } catch (error) {
      throw new MigrationError(
        `schemaVersion ${target - 1} → ${target} 迁移失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if ('repositories' in working && working.repositories !== undefined && !Array.isArray(working.repositories)) {
    throw new MigrationError('repositories 字段格式不正确，应为数组。');
  }
  if ('logs' in working && working.logs !== undefined && !Array.isArray(working.logs)) {
    throw new MigrationError('logs 字段格式不正确，应为数组。');
  }
  if ('settings' in working && working.settings !== undefined && !isPlainObject(working.settings)) {
    throw new MigrationError('settings 字段格式不正确，应为对象。');
  }
  if ('tasks' in working && working.tasks !== undefined && !Array.isArray(working.tasks)) {
    throw new MigrationError('tasks 字段格式不正确，应为数组。');
  }
  if ('worktreeBindings' in working && working.worktreeBindings !== undefined && !Array.isArray(working.worktreeBindings)) {
    throw new MigrationError('worktreeBindings 字段格式不正确，应为数组。');
  }
  if ('taskCleanupQueue' in working && working.taskCleanupQueue !== undefined && !Array.isArray(working.taskCleanupQueue)) {
    throw new MigrationError('taskCleanupQueue 字段格式不正确，应为数组。');
  }

  const repositories = sanitizeRepositories(working.repositories);
  const settings = sanitizeSettings(
    isPlainObject(working.settings) ? (working.settings as Partial<AppSettings>) : undefined,
    defaults,
  );
  const logs = sanitizeLogs(working.logs);
  const tasks = sanitizeTasks(working.tasks);
  const worktreeBindings = sanitizeWorktreeBindings(working.worktreeBindings);
  const taskCleanupQueue = sanitizeTaskCleanupQueue(working.taskCleanupQueue);
  const candidateLast = typeof working.lastRepoId === 'string' ? working.lastRepoId : null;
  const lastRepoId = candidateLast && repositories.some((repo) => repo.id === candidateLast) ? candidateLast : null;

  const state: PersistedState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    repositories,
    settings,
    logs,
    lastRepoId,
    tasks,
    worktreeBindings,
    taskCleanupQueue,
  };
  const needsRewrite =
    !hasSchemaVersion || hasLegacyVersion || version !== CURRENT_SCHEMA_VERSION;
  return { state, fromVersion: version, needsRewrite };
}
