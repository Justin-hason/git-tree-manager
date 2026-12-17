import type { AppSettings, OperationLog } from '../../src/shared/types';

export const CURRENT_SCHEMA_VERSION = 1;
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

type RawState = Record<string, unknown>;
type MigrationStep = (state: RawState) => RawState;

/**
 * Each key N is the step that upgrades schemaVersion N-1 -> N.
 * Version 1 is the first released schema. The identity step lets unversioned files
 * and the earlier `{ version: 1 }` format flow through the same normalization path.
 */
const MIGRATIONS: Record<number, MigrationStep> = {
  1: (state) => state,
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

  const repositories = sanitizeRepositories(working.repositories);
  const settings = sanitizeSettings(
    isPlainObject(working.settings) ? (working.settings as Partial<AppSettings>) : undefined,
    defaults,
  );
  const logs = sanitizeLogs(working.logs);
  const candidateLast = typeof working.lastRepoId === 'string' ? working.lastRepoId : null;
  const lastRepoId = candidateLast && repositories.some((repo) => repo.id === candidateLast) ? candidateLast : null;

  const state: PersistedState = {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    repositories,
    settings,
    logs,
    lastRepoId,
  };
  const needsRewrite =
    !hasSchemaVersion || hasLegacyVersion || version !== CURRENT_SCHEMA_VERSION;
  return { state, fromVersion: version, needsRewrite };
}
