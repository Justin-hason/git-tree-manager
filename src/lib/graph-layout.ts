import type {
  GitHubGraphNode,
  GitHubRepositoryDetail,
  GitHubRepositoryGraph,
} from '../shared/types';

export const GRAPH_TOP = 72;
export const GRAPH_ROW_HEIGHT = 78;
export const GRAPH_LANE_GAP = 132;

export interface GraphLayoutPosition {
  x: number;
  y: number;
  lane: number;
}

export interface GraphLayout {
  commitNodes: GitHubGraphNode[];
  positions: Map<string, GraphLayoutPosition>;
  width: number;
  height: number;
}

/**
 * Pure vertical layout calculation shared by the renderer and the performance
 * benchmark. Keeping it DOM-free makes it straightforward to profile large
 * histories without mounting thousands of nodes.
 */
export function computeGraphLayout(graph: GitHubRepositoryGraph, detail: GitHubRepositoryDetail): GraphLayout {
  const commitNodes = graph.nodes
    .filter((node) => node.type === 'commit' || node.type === 'merge')
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  const commitBySha = new Map(detail.commits.map((commit) => [commit.sha, commit]));
  const includedShas = new Set(commitNodes.map((node) => node.sha).filter((sha): sha is string => Boolean(sha)));
  const laneBySha = new Map<string, number>();
  const branchLanes = new Map<string, number>();
  let nextLane = 0;
  const orderedBranches = [...detail.branches].sort((a, b) => {
    const aDefault = a.name === detail.info.defaultBranch;
    const bDefault = b.name === detail.info.defaultBranch;
    if (aDefault !== bDefault) return aDefault ? -1 : 1;
    return (commitBySha.get(b.commitSha)?.committedAt ?? '').localeCompare(commitBySha.get(a.commitSha)?.committedAt ?? '');
  });
  for (const branch of orderedBranches) {
    const included = includedShas.has(branch.commitSha);
    const existingLane = included ? laneBySha.get(branch.commitSha) : undefined;
    const lane = existingLane ?? nextLane++;
    branchLanes.set(branch.name, lane);
    if (!included) continue;
    let sha = branch.commitSha;
    let guard = 0;
    while (sha && includedShas.has(sha) && !laneBySha.has(sha) && guard < 20_000) {
      laneBySha.set(sha, lane);
      sha = commitBySha.get(sha)?.parents[0] ?? '';
      guard += 1;
    }
  }
  for (const node of commitNodes) {
    if (node.sha && !laneBySha.has(node.sha)) {
      const lane = nextLane++;
      let sha = node.sha;
      let guard = 0;
      while (sha && includedShas.has(sha) && !laneBySha.has(sha) && guard < 20_000) {
        laneBySha.set(sha, lane);
        sha = commitBySha.get(sha)?.parents[0] ?? '';
        guard += 1;
      }
    }
  }

  const laneX = (lane: number): number => {
    if (lane === 0) return 0;
    const side = lane % 2 === 1 ? 1 : -1;
    return side * Math.ceil(lane / 2) * GRAPH_LANE_GAP;
  };
  const yBySha = new Map<string, number>();
  commitNodes.forEach((node, index) => {
    if (node.sha) yBySha.set(node.sha, GRAPH_TOP + index * GRAPH_ROW_HEIGHT);
  });
  const dated = commitNodes
    .map((node) => ({ node, time: Date.parse(node.date ?? '') }))
    .filter((item) => Number.isFinite(item.time));
  const minTime = dated.length > 0 ? Math.min(...dated.map((item) => item.time)) : Number.NaN;
  const maxTime = dated.length > 0 ? Math.max(...dated.map((item) => item.time)) : Number.NaN;
  const maxY = GRAPH_TOP + Math.max(0, commitNodes.length - 1) * GRAPH_ROW_HEIGHT;
  const yForDate = (date: string | null): number => {
    if (!date || !Number.isFinite(minTime) || !Number.isFinite(maxTime)) return GRAPH_TOP;
    const time = Date.parse(date);
    if (!Number.isFinite(time)) return GRAPH_TOP;
    if (minTime === maxTime) return maxY;
    return GRAPH_TOP + ((time - minTime) / (maxTime - minTime)) * (maxY - GRAPH_TOP);
  };
  const laneForNode = (node: GitHubGraphNode): number => {
    if (node.type === 'commit' || node.type === 'merge') return (node.sha ? laneBySha.get(node.sha) : undefined) ?? 0;
    if (node.type === 'branch') return branchLanes.get(String(node.ref)) ?? 0;
    if (node.sha) return laneBySha.get(node.sha) ?? 0;
    return 0;
  };
  const positions = new Map<string, GraphLayoutPosition>();
  const satelliteSlots = new Map<string, number>();
  for (const node of graph.nodes) {
    const lane = laneForNode(node);
    const baseX = laneX(lane);
    const y = node.sha && yBySha.has(node.sha) ? yBySha.get(node.sha)! : yForDate(node.date);
    let x = baseX;
    if (node.type === 'release' || node.type === 'tag') {
      const key = `above:${lane}:${Math.round(y / 24)}`;
      const slot = satelliteSlots.get(key) ?? 0;
      satelliteSlots.set(key, slot + 1);
      x = baseX + 92 + slot * 120;
    } else if (node.type === 'branch' || node.type === 'pr') {
      const key = `side:${lane}:${Math.round(y / 24)}`;
      const slot = satelliteSlots.get(key) ?? 0;
      satelliteSlots.set(key, slot + 1);
      x = baseX - 92 - slot * 120;
    }
    positions.set(node.id, { x, y, lane });
  }
  const xValues = [...positions.values()].map((position) => position.x);
  const minX = Math.min(0, ...xValues);
  const maxX = Math.max(0, ...xValues);
  const shift = 92 - minX;
  for (const position of positions.values()) position.x += shift;
  const width = Math.max(760, maxX - minX + 184);
  const height = GRAPH_TOP + Math.max(1, commitNodes.length) * GRAPH_ROW_HEIGHT + 64;
  return { commitNodes, positions, width, height };
}
