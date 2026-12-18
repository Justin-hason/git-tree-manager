import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface GitRunOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Read-only queries disable optional locks so background status scans do not interfere with Git. */
  readOnly?: boolean;
}

export interface GitResult {
  ok: boolean;
  code: number | string | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  command: string;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: string;
}

export function quoteArgForDisplay(arg: string): string {
  if (arg === '') return '""';
  if (!/[\s"'&|<>^()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

export function formatCommand(args: string[], prefix = 'git'): string {
  return [prefix, ...args].map(quoteArgForDisplay).join(' ');
}

export function combineOutput(result: Pick<GitResult, 'stdout' | 'stderr'>): string {
  const stdout = result.stdout.trim();
  const stderr = result.stderr.trim();
  if (stdout && stderr) return `${stdout}\n${stderr}`;
  return stdout || stderr;
}

/** Thin, shell-free wrapper around the local Git executable. */
export class GitRunner {
  executable: string;
  private readonly explicitExecutable: boolean;

  constructor(executable = 'git', explicit = false) {
    this.executable = executable;
    this.explicitExecutable = explicit;
  }

  private runWith(command: string, args: string[], options: GitRunOptions = {}): Promise<GitResult> {
    return new Promise((resolve) => {
      const started = Date.now();
      const timeoutMs = options.timeoutMs ?? 30_000;
      const commandLine = formatCommand(args, path.basename(command));
      const child = execFile(
        command,
        args,
        {
          cwd: options.cwd,
          windowsHide: true,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 32 * 1024 * 1024,
          encoding: 'utf8',
          signal: options.signal,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: '0',
            GIT_PAGER: 'cat',
            // Error classification relies on Git's English diagnostics regardless of the UI locale.
            LC_ALL: 'C',
            LANG: 'C',
            LANGUAGE: 'C',
            ...(options.readOnly ? { GIT_OPTIONAL_LOCKS: '0' } : {}),
          },
        },
        (error, stdout, stderr) => {
          const durationMs = Date.now() - started;
          if (!error) {
            resolve({
              ok: true,
              code: 0,
              stdout: String(stdout ?? ''),
              stderr: String(stderr ?? ''),
              durationMs,
              command: commandLine,
              timedOut: false,
              aborted: false,
            });
            return;
          }

          const nodeError = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
          const aborted = Boolean(options.signal?.aborted) || error.name === 'AbortError';
          const timedOut = !aborted && (Boolean(nodeError.killed) || /ETIMEDOUT/i.test(String(nodeError.code ?? '')));
          const spawnError = ['ENOENT', 'EACCES', 'EPERM', 'ENOTFOUND'].includes(String(nodeError.code))
            ? String(nodeError.code)
            : undefined;
          resolve({
            ok: false,
            code: typeof nodeError.code === 'number' || typeof nodeError.code === 'string' ? nodeError.code : null,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? '') || (spawnError ? nodeError.message : ''),
            durationMs,
            command: commandLine,
            timedOut,
            aborted,
            spawnError,
          });
        },
      );
      // Avoid unhandled error events if the process fails to spawn.
      child.on('error', () => undefined);
    });
  }

  run(args: string[], options: GitRunOptions = {}): Promise<GitResult> {
    return this.runWith(this.executable, args, options);
  }

  async resolveExecutable(configured?: string): Promise<{ executable: string; available: boolean }> {
    const candidates: string[] = [];
    if (configured) candidates.push(configured);
    if (this.executable) candidates.push(this.executable);
    candidates.push('git');
    if (process.platform === 'win32') {
      const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
      const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
      const localAppData = process.env.LOCALAPPDATA || '';
      candidates.push(
        path.join(programFiles, 'Git', 'cmd', 'git.exe'),
        path.join(programFilesX86, 'Git', 'cmd', 'git.exe'),
        localAppData ? path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe') : '',
      );
    }
    const seen = new Set<string>();
    for (const candidate of candidates) {
      if (!candidate) continue;
      const key = candidate.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (path.isAbsolute(candidate) && !fs.existsSync(candidate)) continue;
      const probe = await this.runWith(candidate, ['--version'], { timeoutMs: 8_000 });
      if (probe.ok || /git version/i.test(probe.stdout)) {
        this.executable = candidate;
        return { executable: candidate, available: true };
      }
    }
    return { executable: configured || this.executable || 'git', available: false };
  }

  get wasExplicitlyConfigured(): boolean {
    return this.explicitExecutable;
  }
}
