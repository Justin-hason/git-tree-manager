import type { CommitInfo, WorktreeChanges } from '../../src/shared/types';
import { canonicalPath } from './path-utils';

/** A single record from `git worktree list --porcelain -z` (requires Git >= 2.36.0). */
export interface RawWorktree {
  path: string;
  head: string | null;
  branch: string | null;
  detached: boolean;
  bare: boolean;
  isMain: boolean;
  locked: boolean;
  lockReason?: string;
  prunable: boolean;
  prunableReason?: string;
}

export interface ParsedStatus {
  oid: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  changes: WorktreeChanges;
}

const EMPTY_CHANGES: WorktreeChanges = {
  modified: 0,
  added: 0,
  deleted: 0,
  staged: 0,
  unstaged: 0,
  untracked: 0,
  conflicted: 0,
  total: 0,
  modifiedFiles: [],
  addedFiles: [],
  deletedFiles: [],
  stagedFiles: [],
  unstagedFiles: [],
  untrackedFiles: [],
  conflictedFiles: [],
};

export function emptyChanges(): WorktreeChanges {
  return {
    ...EMPTY_CHANGES,
    modifiedFiles: [],
    addedFiles: [],
    deletedFiles: [],
    stagedFiles: [],
    unstagedFiles: [],
    untrackedFiles: [],
    conflictedFiles: [],
  };
}

/** Parse NUL-delimited porcelain worktree records. The first record is always the main worktree. */
export function parseWorktreePorcelain(stdout: string): RawWorktree[] {
  const result: RawWorktree[] = [];
  let current: RawWorktree | null = null;
  for (const token of stdout.split('\0')) {
    if (!token) {
      if (current) {
        result.push(current);
        current = null;
      }
      continue;
    }
    if (token.startsWith('worktree ')) {
      if (current) result.push(current);
      const rawPath = token.slice('worktree '.length);
      current = {
        path: canonicalPath(rawPath),
        head: null,
        branch: null,
        detached: false,
        bare: false,
        isMain: false,
        locked: false,
        prunable: false,
      };
    } else if (current) {
      if (token.startsWith('HEAD ')) current.head = token.slice(5);
      else if (token.startsWith('branch ')) current.branch = token.slice(7).replace(/^refs\/heads\//, '');
      else if (token === 'detached') current.detached = true;
      else if (token === 'bare') current.bare = true;
      else if (token === 'locked' || token.startsWith('locked ')) {
        current.locked = true;
        current.lockReason = token.slice(7).trim() || undefined;
      } else if (token === 'prunable' || token.startsWith('prunable ')) {
        current.prunable = true;
        current.prunableReason = token.slice(9).trim() || undefined;
      }
    }
  }
  if (current) result.push(current);
  result.forEach((item, index) => {
    item.isMain = index === 0;
  });
  return result;
}

function splitUnmergedPath(token: string): { xy: string; filePath: string } {
  const parts = token.split(' ');
  return { xy: parts[1] ?? 'UU', filePath: parts.slice(10).join(' ') };
}

/** Parse `git status --porcelain=v2 --branch -z` into structured change lists and counts. */
export function parseStatusPorcelainV2(stdout: string): ParsedStatus {
  let oid: string | null = null;
  let head: string | null = null;
  let upstream: string | null = null;
  let ahead = 0;
  let behind = 0;
  const modified = new Set<string>();
  const added = new Set<string>();
  const deleted = new Set<string>();
  const staged = new Set<string>();
  const unstaged = new Set<string>();
  const untracked = new Set<string>();
  const conflicted = new Set<string>();

  const classify = (filePath: string, x: string, y: string, renamed = false) => {
    if (x !== '.' && x !== '?') staged.add(filePath);
    if (y !== '.' && y !== '?') unstaged.add(filePath);
    if (x === 'A' || y === 'A') added.add(filePath);
    if (x === 'D' || y === 'D') deleted.add(filePath);
    if (['M', 'R', 'T', 'C', 'U'].includes(x) || ['M', 'R', 'T', 'C', 'U'].includes(y) || renamed) {
      modified.add(filePath);
    }
  };

  const tokens = stdout.split('\0');
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (token.startsWith('# ')) {
      const body = token.slice(2);
      if (body.startsWith('branch.oid ')) {
        const value = body.slice('branch.oid '.length).trim();
        oid = value && value !== '(initial)' ? value : null;
      } else if (body.startsWith('branch.head ')) {
        const value = body.slice('branch.head '.length).trim();
        head = value === '(detached)' ? null : value;
      } else if (body.startsWith('branch.upstream ')) {
        upstream = body.slice('branch.upstream '.length).trim() || null;
      } else if (body.startsWith('branch.ab ')) {
        const match = body.match(/\+(\d+)\s+-(\d+)/);
        if (match) {
          ahead = Number(match[1]);
          behind = Number(match[2]);
        }
      }
      continue;
    }
    const kind = token[0];
    if (kind === '?') {
      const filePath = token.slice(2);
      untracked.add(filePath);
      added.add(filePath);
      continue;
    }
    if (kind === '!') continue;
    if (kind === '1' || kind === '2') {
      const parts = token.split(' ');
      const xy = parts[1] ?? '..';
      const filePath = (kind === '1' ? parts.slice(8) : parts.slice(9)).join(' ');
      // In -z output, type 2 records are followed by the original path as its own token.
      if (kind === '2') index += 1;
      if (filePath) classify(filePath, xy[0] ?? '.', xy[1] ?? '.', kind === '2');
      continue;
    }
    if (kind === 'u') {
      const { xy, filePath } = splitUnmergedPath(token);
      if (filePath) {
        classify(filePath, xy[0] ?? 'U', xy[1] ?? 'U');
        conflicted.add(filePath);
      }
    }
  }

  const totalSet = new Set<string>();
  for (const set of [modified, added, deleted, staged, unstaged, untracked, conflicted]) {
    for (const file of set) totalSet.add(file);
  }

  return {
    oid,
    head,
    upstream,
    ahead,
    behind,
    changes: {
      modified: modified.size,
      added: added.size,
      deleted: deleted.size,
      staged: staged.size,
      unstaged: unstaged.size,
      untracked: untracked.size,
      conflicted: conflicted.size,
      total: totalSet.size,
      modifiedFiles: [...modified],
      addedFiles: [...added],
      deletedFiles: [...deleted],
      stagedFiles: [...staged],
      unstagedFiles: [...unstaged],
      untrackedFiles: [...untracked],
      conflictedFiles: [...conflicted],
    },
  };
}

/** Parse the output of `git log -1 --format=%H%x1f%h%x1f%cI%x1f%an%x1f%s`. */
export function parseCommitLine(line: string): CommitInfo | null {
  const fields = line.trim().split('\x1f');
  if (fields.length < 5) return null;
  const [hash, shortHash, date, author, subject] = fields;
  if (!hash) return null;
  return { hash, shortHash: shortHash || hash.slice(0, 7), date, author, subject };
}
