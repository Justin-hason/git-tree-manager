import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { BranchInfo } from '../../src/shared/types';
import type { RawWorktree } from './worktree-parser';

export function parseTrack(track: string): { ahead: number; behind: number } {
  const aheadMatch = track.match(/ahead\s+(\d+)/);
  const behindMatch = track.match(/behind\s+(\d+)/);
  return { ahead: aheadMatch ? Number(aheadMatch[1]) : 0, behind: behindMatch ? Number(behindMatch[1]) : 0 };
}

export interface BranchRefParseOptions {
  repoId: string;
  /** Branch name -> worktree record, used to attach occupancy information. */
  usage: Map<string, RawWorktree>;
  mergedKnown: boolean;
  mergedSet: Set<string>;
}

/**
 * Parse `git for-each-ref` records (NUL-separated fields, ten per ref) into local
 * and remote branch lists. Merge state is only attached to local branches.
 */
export function parseBranchRefs(
  stdout: string,
  options: BranchRefParseOptions,
): { local: BranchInfo[]; remote: BranchInfo[] } {
  const { repoId, usage, mergedKnown, mergedSet } = options;
  const local: BranchInfo[] = [];
  const remote: BranchInfo[] = [];
  const seen = new Set<string>();

  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.split('\0');
    if (fields.length < 10) continue;
    const [fullName, hash, shortHash, date, author, subject, upstreamRaw, trackRaw, headMark, symref] = fields;

    if (fullName.startsWith('refs/remotes/')) {
      const name = fullName.slice('refs/remotes/'.length);
      if (!name || symref || seen.has(fullName)) continue;
      seen.add(fullName);
      const { ahead, behind } = parseTrack(trackRaw);
      remote.push({
        name,
        fullName,
        type: 'remote',
        commit: { hash, shortHash, date, author, subject },
        upstream: upstreamRaw || null,
        ahead,
        behind,
        merged: null,
        usedBy: null,
        isHead: false,
        isRemoteDefault: false,
      });
      continue;
    }

    if (!fullName.startsWith('refs/heads/')) continue;
    const name = fullName.slice('refs/heads/'.length);
    if (!name || seen.has(fullName)) continue;
    seen.add(fullName);
    const rawUsage = usage.get(name);
    const { ahead, behind } = parseTrack(trackRaw);
    local.push({
      name,
      fullName,
      type: 'local',
      commit: { hash, shortHash, date, author, subject },
      upstream: upstreamRaw || null,
      ahead,
      behind,
      merged: mergedKnown ? mergedSet.has(fullName) : null,
      usedBy: rawUsage
        ? {
            worktreeId: createHash('sha1')
              .update(`${repoId}|${process.platform === 'win32' ? rawUsage.path.toLowerCase() : rawUsage.path}`)
              .digest('hex')
              .slice(0, 16),
            worktreeName: path.basename(rawUsage.path) || rawUsage.path,
            path: rawUsage.path,
            isMain: rawUsage.isMain,
            missing: !fs.existsSync(rawUsage.path),
          }
        : null,
      isHead: headMark === '*',
      isRemoteDefault: false,
    });
  }

  local.sort((a, b) => a.name.localeCompare(b.name));
  remote.sort((a, b) => a.name.localeCompare(b.name));
  return { local, remote };
}
