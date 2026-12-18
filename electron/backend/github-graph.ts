import type {
  GitHubCommit,
  GitHubGraphEdge,
  GitHubGraphNode,
  GitHubPullRequest,
  GitHubRelease,
  GitHubRepositoryDetail,
  GitHubRepositoryGraph,
} from '../../src/shared/types';
import type { GitHubLocalCommit } from './github-local';

const DAY_MS = 24 * 60 * 60 * 1000;

function dateValue(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

function firstLine(message: string, max = 72): string {
  const line = message.split(/\r?\n/).find((entry) => entry.trim()) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function makeNode(node: Omit<GitHubGraphNode, 'source'> & { source?: GitHubGraphNode['source'] }): GitHubGraphNode {
  return { ...node, source: node.source ?? 'remote' };
}

export function buildGitHubGraph(
  detail: GitHubRepositoryDetail,
  historyMonths: number,
  generatedAt: string,
  local?: { commits?: GitHubLocalCommit[] },
): GitHubRepositoryGraph {
  const months = Math.min(60, Math.max(1, Math.round(historyMonths)));
  const nodes: GitHubGraphNode[] = [];
  const edges: GitHubGraphEdge[] = [];
  const commitBySha = new Map<string, GitHubCommit>(detail.commits.map((commit) => [commit.sha, commit]));
  const releaseByTag = new Map<string, GitHubRelease>();
  for (const release of detail.releases) releaseByTag.set(release.tagName, release);
  const latestCandidates = [
    dateValue(detail.info.pushedAt),
    ...detail.commits.map((commit) => dateValue(commit.committedAt ?? commit.authoredAt)),
    ...(local?.commits ?? []).map((commit) => dateValue(commit.committedAt ?? commit.authoredAt)),
  ].filter((value) => Number.isFinite(value));
  const latest =
    latestCandidates.length > 0
      ? Math.max(...latestCandidates)
      : (Number.isFinite(dateValue(generatedAt)) ? dateValue(generatedAt) : Date.now());
  const cutoff = latest - months * 30 * DAY_MS;
  const inWindow = (value: number) => Number.isFinite(value) && value >= cutoff;
  const commitDate = (commit: GitHubCommit) => dateValue(commit.committedAt ?? commit.authoredAt);

  const includedCommits = new Map<string, GitHubCommit>();
  for (const commit of detail.commits) {
    if (inWindow(commitDate(commit))) includedCommits.set(commit.sha, commit);
  }

  const localPresence = new Map<string, Set<string>>();
  const localOnly = new Map<string, { commit: GitHubLocalCommit; repositoryIds: Set<string> }>();
  for (const commit of local?.commits ?? []) {
    if (!inWindow(dateValue(commit.committedAt ?? commit.authoredAt))) continue;
    if (includedCommits.has(commit.sha)) {
      const set = localPresence.get(commit.sha) ?? new Set<string>();
      set.add(commit.repositoryId);
      localPresence.set(commit.sha, set);
    } else {
      const existing = localOnly.get(commit.sha);
      if (existing) existing.repositoryIds.add(commit.repositoryId);
      else localOnly.set(commit.sha, { commit, repositoryIds: new Set([commit.repositoryId]) });
    }
  }

  for (const commit of includedCommits.values()) {
    const isMerge = commit.parents.length > 1;
    const localIds = [...(localPresence.get(commit.sha) ?? [])];
    nodes.push(
      makeNode({
        id: `commit:${commit.sha}`,
        type: isMerge ? 'merge' : 'commit',
        level: isMerge ? 2 : 3,
        label: firstLine(commit.message) || commit.sha.slice(0, 7),
        sublabel: commit.authorLogin || commit.authorName || null,
        date: commit.committedAt ?? commit.authoredAt,
        sha: commit.sha,
        ref: commit.sha,
        source: localIds.length > 0 ? 'both' : 'remote',
        ...(localIds.length > 0 ? { localRepositoryIds: localIds } : {}),
      }),
    );
  }
  for (const { commit, repositoryIds } of localOnly.values()) {
    const isMerge = commit.parents.length > 1;
    nodes.push(
      makeNode({
        id: `commit:${commit.sha}`,
        type: isMerge ? 'merge' : 'commit',
        level: isMerge ? 2 : 3,
        label: firstLine(commit.message) || commit.sha.slice(0, 7),
        sublabel: commit.authorName || null,
        date: commit.committedAt ?? commit.authoredAt,
        sha: commit.sha,
        ref: commit.sha,
        source: 'local',
        localRepositoryIds: [...repositoryIds],
      }),
    );
  }

  let missingParents = 0;
  const allCommitShas = new Set([...includedCommits.keys(), ...localOnly.keys()]);
  const allIncludedCommits = [...includedCommits.values(), ...[...localOnly.values()].map((entry) => entry.commit)];
  for (const commit of allIncludedCommits) {
    for (const parent of commit.parents) {
      if (allCommitShas.has(parent)) {
        edges.push({
          id: `parent:${parent}->${commit.sha}`,
          from: `commit:${parent}`,
          to: `commit:${commit.sha}`,
          type: 'parent',
        });
      } else {
        missingParents += 1;
      }
    }
  }

  const tagNodes = new Map<string, GitHubGraphNode>();
  for (const tag of detail.tags) {
    const commit = commitBySha.get(tag.commitSha);
    const commitTime = commit ? commitDate(commit) : Number.NaN;
    const release = releaseByTag.get(tag.name);
    const releaseTime = release ? dateValue(release.publishedAt ?? release.createdAt) : Number.NaN;
    const date = Number.isFinite(commitTime) ? commitTime : releaseTime;
    if (!includedCommits.has(tag.commitSha) && !inWindow(date)) continue;
    const node = makeNode({
      id: `tag:${tag.name}`,
      type: 'tag',
      level: 1,
      label: tag.name,
      sublabel: release?.name ?? 'Tag',
      date: Number.isFinite(date) ? new Date(date).toISOString() : null,
      sha: tag.commitSha || null,
      ref: tag.name,
    });
    nodes.push(node);
    tagNodes.set(tag.name, node);
    if (includedCommits.has(tag.commitSha)) {
      edges.push({ id: `tag:${tag.name}->commit:${tag.commitSha}`, from: node.id, to: `commit:${tag.commitSha}`, type: 'tag-commit' });
    }
  }

  for (const release of detail.releases) {
    const tagNode = tagNodes.get(release.tagName);
    const releaseTime = dateValue(release.publishedAt ?? release.createdAt);
    if (!tagNode && !inWindow(releaseTime)) continue;
    const node = makeNode({
      id: `release:${release.id}`,
      type: 'release',
      level: 1,
      label: release.name || release.tagName,
      sublabel: release.tagName || null,
      date: release.publishedAt ?? release.createdAt,
      sha: tagNode?.sha ?? null,
      ref: release.id,
    });
    nodes.push(node);
    if (tagNode) {
      edges.push({ id: `release:${release.id}->tag:${release.tagName}`, from: node.id, to: tagNode.id, type: 'release-tag' });
    }
  }

  const nodeIds = new Set(nodes.map((node) => node.id));
  const branchNodes = new Map<string, GitHubGraphNode>();
  for (const branch of detail.branches) {
    const head = commitBySha.get(branch.commitSha);
    const headIncluded = includedCommits.has(branch.commitSha);
    const isDefault = branch.name === detail.info.defaultBranch;
    if (!isDefault && !headIncluded) continue;
    const node = makeNode({
      id: `branch:${branch.name}`,
      type: 'branch',
      level: 2,
      label: branch.name,
      sublabel: isDefault ? '默认分支' : '活跃分支',
      date: head?.committedAt ?? head?.authoredAt ?? null,
      sha: branch.commitSha || null,
      ref: branch.name,
    });
    nodes.push(node);
    branchNodes.set(branch.name, node);
    if (headIncluded) {
      edges.push({ id: `branch:${branch.name}->commit:${branch.commitSha}`, from: node.id, to: `commit:${branch.commitSha}`, type: 'branch-head' });
    }
  }

  for (const pull of detail.pullRequests as GitHubPullRequest[]) {
    const prTime = dateValue(pull.mergedAt ?? pull.updatedAt ?? pull.createdAt);
    const mergeCommit = pull.mergeCommitSha ? includedCommits.has(pull.mergeCommitSha) : false;
    if (!inWindow(prTime) && !mergeCommit) continue;
    const node = makeNode({
      id: `pr:${pull.number}`,
      type: 'pr',
      level: 2,
      label: `#${pull.number} ${pull.title}`,
      sublabel: `${pull.headRef || '?'} → ${pull.baseRef || '?'}`,
      date: pull.mergedAt ?? pull.updatedAt ?? pull.createdAt ?? null,
      sha: pull.mergeCommitSha,
      ref: pull.number,
    });
    nodes.push(node);
    if (pull.mergeCommitSha && includedCommits.has(pull.mergeCommitSha)) {
      edges.push({ id: `pr:${pull.number}->commit:${pull.mergeCommitSha}`, from: node.id, to: `commit:${pull.mergeCommitSha}`, type: 'pr-merge' });
    }
  }

  for (const node of nodes) nodeIds.add(node.id);
  return {
    repoFullName: detail.info.fullName,
    defaultBranch: detail.info.defaultBranch,
    historyMonths: months,
    generatedAt,
    nodes,
    edges: edges.filter((edge) => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
    missingParents,
    localRepositories: [],
    associationManual: false,
    localWarnings: [],
  };
}
