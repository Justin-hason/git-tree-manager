import type { ApiResult, AppErrorInfo } from '../shared/types';

export class ClientError extends Error {
  readonly code: string;
  readonly detail?: string;
  readonly solution?: string;

  constructor(info: AppErrorInfo) {
    super(info.message);
    this.name = 'ClientError';
    this.code = info.code;
    this.detail = info.detail;
    this.solution = info.solution;
  }
}

/** Unwrap the envelope returned by every IPC handler, throwing a structured ClientError. */
export async function call<T>(promise: Promise<ApiResult<T>>): Promise<T> {
  let result: ApiResult<T>;
  try {
    result = await promise;
  } catch (error) {
    throw new ClientError({
      code: 'BRIDGE_ERROR',
      message: '与本地后台的通信失败。',
      detail: error instanceof Error ? error.message : String(error),
      solution: '请关闭并重新打开应用后再试。',
    });
  }
  if (!result || typeof result !== 'object') {
    throw new ClientError({ code: 'BRIDGE_ERROR', message: '后台返回了无法识别的响应。', solution: '请重新启动应用。' });
  }
  if (!result.ok) throw new ClientError(result.error);
  return result.data;
}

export function toErrorInfo(error: unknown): AppErrorInfo {
  if (error instanceof ClientError) {
    return { code: error.code, message: error.message, detail: error.detail, solution: error.solution };
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return {
      code: 'UNEXPECTED',
      message: String((error as { message: unknown }).message || '发生了未预期的问题。'),
      solution: '请重试；若问题持续出现，请查看操作日志。',
    };
  }
  return { code: 'UNEXPECTED', message: '发生了未预期的问题。', solution: '请重试。' };
}

export type ToastTone = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
  id: number;
  tone: ToastTone;
  title: string;
  message?: string;
}
