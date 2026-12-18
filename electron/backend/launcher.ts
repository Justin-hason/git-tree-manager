import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { AppSettings } from '../../src/shared/types';
import { AppError } from './errors';

export interface LaunchResult {
  command: string;
  args: string[];
  fallbackUsed?: boolean;
}

interface LaunchOptions {
  cwd?: string;
  windowsVerbatimArguments?: boolean;
}

function launchDetached(command: string, args: string[], options: LaunchOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: false,
        windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
      });
    } catch (error) {
      reject(error);
      return;
    }
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
    child.once('spawn', () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

/** Split a command line into arguments, honouring single and double quotes. Backslashes stay literal. */
export function parseCommandLine(input: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let hasToken = false;
  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      hasToken = true;
      continue;
    }
    if (/\s/.test(char)) {
      if (hasToken) {
        args.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += char;
    hasToken = true;
  }
  if (hasToken) args.push(current);
  return args;
}

function quoteCmdArg(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function launchWindowsBatch(file: string, args: string[]): Promise<void> {
  let target = file;
  if (!path.isAbsolute(file) && !file.includes('/') && !file.includes('\\')) {
    const found =
      findExecutableInPath(file) ??
      (/\.(cmd|bat)$/i.test(file) ? null : findExecutableInPath(`${file}.cmd`) ?? findExecutableInPath(`${file}.bat`));
    if (!found) {
      const error = new Error(`Batch target not found in PATH: ${file}`) as NodeJS.ErrnoException;
      error.code = 'ENOENT';
      throw error;
    }
    target = found;
  }
  try {
    if (!fs.statSync(target).isFile()) throw new Error('not a file');
  } catch {
    const error = new Error(`Batch target not found: ${file}`) as NodeJS.ErrnoException;
    error.code = 'ENOENT';
    throw error;
  }
  const comspec = process.env.ComSpec || 'cmd.exe';
  const line = [target, ...args].map(quoteCmdArg).join(' ');
  return launchDetached(comspec, ['/d', '/s', '/c', `"${line}"`], { windowsVerbatimArguments: true });
}

function pathDirs(): string[] {
  const pathValue = process.env.PATH || process.env.Path || '';
  return pathValue.split(path.delimiter).map((item) => item.trim().replace(/^"|"$/g, '')).filter(Boolean);
}

function findExecutableInPath(fileName: string): string | null {
  for (const dir of pathDirs()) {
    const candidate = path.join(dir, fileName);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      // Keep looking.
    }
  }
  return null;
}

function locateVscodeExecutable(file: string): string | null {
  const base = path.basename(file).toLowerCase();
  if (!['code', 'code.cmd', 'code.exe'].includes(base)) return null;
  const candidates = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
    process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Microsoft VS Code', 'Code.exe') : '',
    process.env['ProgramFiles(x86)'] ? path.join(process.env['ProgramFiles(x86)'], 'Microsoft VS Code', 'Code.exe') : '',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function resolveEditorSpec(editorCommand: string): { file: string; args: string[] } {
  const tokens = parseCommandLine(editorCommand);
  if (tokens.length === 0) {
    throw new AppError('EDITOR_NOT_CONFIGURED', '还没有配置外部编辑器。', undefined, '请前往“设置 → 编辑器命令”，填写 code 或编辑器的完整可执行文件路径。');
  }
  let [file, ...args] = tokens;
  if (process.platform === 'win32') {
    const vscode = locateVscodeExecutable(file);
    if (vscode) {
      file = vscode;
    } else if (path.basename(file).toLowerCase() === 'code') {
      const codeCmd = findExecutableInPath('code.cmd');
      if (codeCmd) file = codeCmd;
    }
  }
  return { file, args };
}

export async function openInEditor(directory: string, editorCommand: string): Promise<LaunchResult> {
  const spec = resolveEditorSpec(editorCommand);
  const args = [...spec.args, directory];
  try {
    if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(spec.file)) {
      await launchWindowsBatch(spec.file, args);
    } else {
      await launchDetached(spec.file, args);
    }
  } catch (error) {
    const errno = (error as NodeJS.ErrnoException).code;
    throw new AppError(
      'EDITOR_LAUNCH_FAILED',
      errno === 'ENOENT' ? `找不到编辑器程序“${spec.file}”。` : `无法启动编辑器“${spec.file}”。`,
      error instanceof Error ? error.message : String(error),
      '请前往“设置”检查编辑器命令；如使用 VS Code，可填写 Code.exe 的完整路径（通常在 %LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe）。',
    );
  }
  return { command: spec.file, args };
}

function findGitExecutable(configuredGit: string): string | null {
  if (path.isAbsolute(configuredGit) && fs.existsSync(configuredGit)) return configuredGit;
  return findExecutableInPath('git.exe');
}

function findBashExecutable(configuredGit: string): string | null {
  const gitExe = findGitExecutable(configuredGit);
  if (!gitExe) return null;
  const gitDir = path.dirname(gitExe);
  const candidates = [
    path.join(gitDir, '..', 'bin', 'bash.exe'),
    path.join(gitDir, '..', '..', 'bin', 'bash.exe'),
    path.join(gitDir, 'bash.exe'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return path.resolve(candidate);
  }
  return null;
}

function powershellQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

async function launchPowerShell(directory: string): Promise<void> {
  await launchDetached('powershell.exe', ['-NoExit', '-Command', `Set-Location -LiteralPath ${powershellQuote(directory)}`], {
    cwd: directory,
  });
}

async function launchCmd(directory: string): Promise<void> {
  const comspec = process.env.ComSpec || 'cmd.exe';
  const line = `cd /d ${quoteCmdArg(directory)}`;
  await launchDetached(comspec, ['/d', '/s', '/k', `"${line}"`], { windowsVerbatimArguments: true, cwd: directory });
}

export async function openInTerminal(directory: string, settings: Pick<AppSettings, 'terminalType' | 'terminalCustomCommand'>, configuredGit: string): Promise<LaunchResult> {
  if (process.platform !== 'win32') {
    if (settings.terminalType === 'custom') {
      const tokens = parseCommandLine(settings.terminalCustomCommand);
      if (tokens.length === 0) throw new AppError('TERMINAL_NOT_CONFIGURED', '自定义终端程序为空。', undefined, '请在设置中填写终端程序路径。');
      const [file, ...rest] = tokens;
      const args = rest.map((item) => (item === '{path}' ? directory : item));
      if (!rest.includes('{path}')) args.push(directory);
      await launchDetached(file, args, { cwd: directory });
      return { command: file, args };
    }
    const file = process.platform === 'darwin' ? 'open' : 'x-terminal-emulator';
    const args = process.platform === 'darwin' ? ['-a', 'Terminal', directory] : [];
    await launchDetached(file, args, { cwd: directory });
    return { command: file, args };
  }

  try {
    switch (settings.terminalType) {
      case 'wt': {
        try {
          await launchDetached('wt.exe', ['-d', directory], { cwd: directory });
          return { command: 'wt.exe', args: ['-d', directory] };
        } catch {
          await launchPowerShell(directory);
          return { command: 'powershell.exe', args: ['-NoExit', '-Command', 'Set-Location', directory], fallbackUsed: true };
        }
      }
      case 'powershell':
        await launchPowerShell(directory);
        return { command: 'powershell.exe', args: ['-NoExit', '-Command', 'Set-Location', directory] };
      case 'cmd':
        await launchCmd(directory);
        return { command: process.env.ComSpec || 'cmd.exe', args: ['/k', 'cd', directory] };
      case 'git-bash': {
        const bash = findBashExecutable(configuredGit);
        if (!bash) {
          throw new AppError('TERMINAL_LAUNCH_FAILED', '找不到 Git Bash（bash.exe）。', undefined, '请确认 Git for Windows 安装完整，或在“设置”中改用 Windows Terminal / PowerShell。');
        }
        await launchDetached(bash, ['--cd', directory], { cwd: directory });
        return { command: bash, args: ['--cd', directory] };
      }
      case 'custom': {
        const tokens = parseCommandLine(settings.terminalCustomCommand);
        if (tokens.length === 0) {
          throw new AppError('TERMINAL_NOT_CONFIGURED', '还没有配置自定义终端程序。', undefined, '请前往“设置 → 终端程序”，填写终端可执行文件路径。');
        }
        const [file, ...rest] = tokens;
        const args = rest.map((item) => (item === '{path}' ? directory : item));
        if (!rest.includes('{path}')) args.push(directory);
        if (/\.(cmd|bat)$/i.test(file)) await launchWindowsBatch(file, args);
        else await launchDetached(file, args, { cwd: directory });
        return { command: file, args };
      }
      default:
        throw new AppError('TERMINAL_NOT_CONFIGURED', '未知的终端类型，请前往设置重新选择。');
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    const errno = (error as NodeJS.ErrnoException).code;
    throw new AppError(
      'TERMINAL_LAUNCH_FAILED',
      errno === 'ENOENT' ? '找不到所配置的终端程序。' : '终端启动失败。',
      error instanceof Error ? error.message : String(error),
      '请前往“设置”更换终端类型，或检查自定义终端程序的路径是否正确。',
    );
  }
}
