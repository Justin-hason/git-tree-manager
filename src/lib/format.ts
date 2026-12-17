export function relativeTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return '—';
  const diff = Math.max(0, Date.now() - timestamp);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  if (days < 30) return `${Math.floor(days / 7)} 周前`;
  if (days < 365) return `${Math.floor(days / 30)} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

export function formatDateTime(iso: string | null | undefined, seconds = false): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const base = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return seconds ? `${base}:${pad(date.getSeconds())}` : base;
}

export function formatClock(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function isSameDay(iso: string, reference = new Date()): boolean {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return (
    date.getFullYear() === reference.getFullYear() &&
    date.getMonth() === reference.getMonth() &&
    date.getDate() === reference.getDate()
  );
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function formatFullDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Turn a branch name into a safe single folder name for use as a worktree directory. */
export function makeFolderName(branch: string): string {
  let value = (branch || '').trim().replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
  const parts = value.split('/');
  if (parts.length > 1 && value.startsWith('origin/')) value = parts.slice(1).join('/');
  value = value
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/-+/g, '-')
    .replace(/[. ]+$/, '')
    .replace(/^[. ]+/, '');
  if (!value) return 'worktree';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) return `${value}-wt`;
  return value;
}

/** Strip the remote name from a remote-tracking branch: origin/feature/x -> feature/x. */
export function deriveLocalBranch(remoteBranch: string): string {
  const value = (remoteBranch || '').trim().replace(/^refs\/remotes\//, '');
  const index = value.indexOf('/');
  if (index === -1) return value;
  return value.slice(index + 1) || value;
}

export function joinPathPreview(parent: string, child: string, platform: string): string {
  if (!parent) return child;
  if (!child) return parent;
  const separator = platform === 'win32' ? '\\' : '/';
  const trimmedParent = parent.replace(/[\\/]+$/, '');
  return `${trimmedParent}${separator}${child}`;
}

export function basenameOf(input: string): string {
  const normalized = input.replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] || normalized;
}

export function shortHash(hash: string | null | undefined): string {
  return hash ? hash.slice(0, 7) : '—';
}

export function countFilesLabel(count: number): string {
  return `${count} 个文件`;
}

export const LOG_ACTION_LABELS: Record<string, string> = {
  'worktree.create': '创建工作区',
  'worktree.remove': '删除工作区',
  'worktree.prune': '清理失效记录',
  'worktree.switch': '切换分支',
  'branch.create': '创建分支',
  'branch.delete': '删除分支',
  'branch.rename': '重命名分支',
  'branch.track': '跟踪远程分支',
  'repo.add': '添加仓库',
  'repo.remove': '移除仓库',
  'repo.relocate': '重新定位仓库',
};
