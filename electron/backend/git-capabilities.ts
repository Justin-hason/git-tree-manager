import { MIN_GIT_VERSION, type GitEnvStatus } from '../../src/shared/types';

/** Parse the version out of `git --version` output. */
export function parseGitVersion(text: string): string | null {
  const match = text.match(/git version\s+(\d+)\.(\d+)(?:\.(\d+))?/i);
  if (!match) return null;
  return `${match[1]}.${match[2]}.${match[3] ?? '0'}`;
}

export function compareGitVersions(a: string, b: string): number {
  const left = a.split('.').map((item) => Number(item) || 0);
  const right = b.split('.').map((item) => Number(item) || 0);
  for (let i = 0; i < 3; i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isGitVersionSupported(version: string | null | undefined): boolean {
  return Boolean(version) && compareGitVersions(version as string, MIN_GIT_VERSION) >= 0;
}

/**
 * Build the single source of truth for Git environment status and user-facing
 * messages. GitTree relies on `git worktree list --porcelain -z`, which requires
 * Git 2.36.0 or newer, so older versions must be rejected with an explicit
 * current-vs-required version message instead of a generic Git failure.
 */
export function evaluateGitEnvironment(params: {
  available: boolean;
  version: string | null;
  executable: string;
}): GitEnvStatus {
  const { available, version, executable } = params;
  if (!available) {
    return {
      available: false,
      version: null,
      executable,
      meetsMinimum: false,
      minVersion: MIN_GIT_VERSION,
      message: `未检测到本机 Git。GitTree 需要 Git ${MIN_GIT_VERSION} 或更高版本。`,
      solution: `请安装 Git for Windows ${MIN_GIT_VERSION} 或更高版本，并确认 git.exe 已加入 PATH 环境变量，然后点击“重新检测”。`,
    };
  }
  if (!version) {
    return {
      available: true,
      version: null,
      executable,
      meetsMinimum: false,
      minVersion: MIN_GIT_VERSION,
      message: `已找到 Git，但无法读取版本号。GitTree 至少需要 Git ${MIN_GIT_VERSION}。`,
      solution: `请在终端执行 git --version 检查安装是否完整；如版本低于 ${MIN_GIT_VERSION}，请升级 Git 后点击“重新检测”。`,
    };
  }
  const meetsMinimum = compareGitVersions(version, MIN_GIT_VERSION) >= 0;
  if (meetsMinimum) {
    return { available: true, version, executable, meetsMinimum: true, minVersion: MIN_GIT_VERSION };
  }
  return {
    available: true,
    version,
    executable,
    meetsMinimum: false,
    minVersion: MIN_GIT_VERSION,
    message: `检测到 Git ${version}，但 GitTree 至少需要 Git ${MIN_GIT_VERSION}。当前版本不支持必需的 git worktree list --porcelain -z 参数，已阻止仓库扫描与 Worktree 操作。`,
    solution: `请升级 Git for Windows 到 ${MIN_GIT_VERSION} 或更高版本，重新打开终端使 PATH 生效，然后点击“重新检测”。`,
  };
}
