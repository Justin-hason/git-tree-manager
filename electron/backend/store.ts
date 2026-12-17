import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings, OperationLog } from '../../src/shared/types';

export interface StoredRepository {
  id: string;
  path: string;
  name: string;
  addedAt: string;
}

interface PersistedState {
  version: 1;
  repositories: StoredRepository[];
  settings: AppSettings;
  logs: OperationLog[];
  lastRepoId: string | null;
}

const MAX_LOGS = 400;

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

function sanitizeSettings(input: Partial<AppSettings> | undefined, defaults: AppSettings): AppSettings {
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

function sanitizeRepositories(input: unknown): StoredRepository[] {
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

function sanitizeLogs(input: unknown): OperationLog[] {
  if (!Array.isArray(input)) return [];
  return input.filter((item): item is OperationLog => {
    return Boolean(item && typeof item === 'object' && typeof (item as OperationLog).id === 'string');
  }).slice(0, MAX_LOGS);
}

/** JSON-file persistence with serialized, atomic writes. */
export class Store {
  readonly dataDir: string;
  readonly statePath: string;
  readonly defaultSettings: AppSettings;

  repositories: StoredRepository[] = [];
  settings: AppSettings;
  logs: OperationLog[] = [];
  lastRepoId: string | null = null;

  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, 'state.json');
    this.defaultSettings = createDefaultSettings(path.join(dataDir, 'worktrees'));
    this.settings = { ...this.defaultSettings };
  }

  async load(): Promise<void> {
    await fs.promises.mkdir(this.dataDir, { recursive: true });
    let raw: string;
    try {
      raw = await fs.promises.readFile(this.statePath, 'utf8');
    } catch {
      return;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      this.repositories = sanitizeRepositories(parsed.repositories);
      this.settings = sanitizeSettings(parsed.settings, this.defaultSettings);
      this.logs = sanitizeLogs(parsed.logs);
      this.lastRepoId = typeof parsed.lastRepoId === 'string' ? parsed.lastRepoId : null;
      if (this.lastRepoId && !this.repositories.some((repo) => repo.id === this.lastRepoId)) {
        this.lastRepoId = null;
      }
    } catch {
      // Preserve a corrupt state file for manual recovery rather than silently overwriting it.
      const backup = path.join(this.dataDir, `state.corrupt-${Date.now()}.json`);
      await fs.promises.rename(this.statePath, backup).catch(() => undefined);
      this.repositories = [];
      this.settings = { ...this.defaultSettings };
      this.logs = [];
      this.lastRepoId = null;
    }
  }

  persist(): Promise<void> {
    const snapshot = JSON.stringify(
      {
        version: 1,
        repositories: this.repositories,
        settings: this.settings,
        logs: this.logs,
        lastRepoId: this.lastRepoId,
      } satisfies PersistedState,
      null,
      2,
    );
    this.writeChain = this.writeChain
      .catch(() => undefined)
      .then(async () => {
        await fs.promises.mkdir(this.dataDir, { recursive: true });
        const tmp = `${this.statePath}.${process.pid}.tmp`;
        await fs.promises.writeFile(tmp, snapshot, 'utf8');
        await fs.promises.rename(tmp, this.statePath);
      });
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
