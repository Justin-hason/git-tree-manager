import type { AppErrorInfo } from '../../src/shared/types';

export class AppError extends Error {
  readonly code: string;
  readonly detail?: string;
  readonly solution?: string;

  constructor(code: string, message: string, detail?: string, solution?: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.detail = detail;
    this.solution = solution;
  }

  toInfo(): AppErrorInfo {
    return { code: this.code, message: this.message, detail: this.detail, solution: this.solution };
  }
}

export function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new AppError('UNEXPECTED', '操作没有完成，发生了未预期的问题。', message, '请重试；若问题持续出现，请查看操作日志中的详细信息。');
}

export function serializeError(error: unknown): AppErrorInfo {
  return toAppError(error).toInfo();
}

/** Return the first non-empty line of a Git error, useful in concise messages. */
export function firstLine(text: string | undefined, fallback = ''): string {
  if (!text) return fallback;
  const line = text.split(/\r?\n/).map((item) => item.trim()).find(Boolean);
  return line || fallback;
}
