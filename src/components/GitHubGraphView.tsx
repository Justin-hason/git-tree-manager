import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw, X } from 'lucide-react';
import type {
  GitHubCommitDetail,
  GitHubGraphNode,
  GitHubRepositoryDetail,
  GitHubRepositoryGraph,
} from '../shared/types';
import { relativeTime } from '../lib/format';
import { call, toErrorInfo } from '../lib/api';
import { AlertBox } from './Modal';

const LEFT = 48;
const TOP = 120;
const LANE_HEIGHT = 48;
const WIDTH_STEP = 48;
const BRANCH_COLORS = ['#e45b88', '#2fae8f', '#7c6ce0', '#d7903c', '#3f86d6', '#bf5fa6', '#4fa1a1', '#a579d6'];

function shortHash(sha: string): string {
  return sha.length > 7 ? sha.slice(0, 7) : sha;
}

function edgePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const delta = Math.max(18, Math.abs(to.x - from.x) * 0.38);
  const direction = to.x >= from.x ? 1 : -1;
  return `M ${from.x} ${from.y} C ${from.x + delta * direction} ${from.y}, ${to.x - delta * direction} ${to.y}, ${to.x} ${to.y}`;
}

function typeLabel(type: GitHubGraphNode['type']): string {
  switch (type) {
    case 'release':
      return 'Release';
    case 'tag':
      return 'Tag';
    case 'branch':
      return 'Branch';
    case 'pr':
      return 'Pull Request';
    case 'merge':
      return 'Merge';
    default:
      return 'Commit';
  }
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="gh-info-row">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function CollapsibleText({ text, limit = 260, maxLines = 4 }: { text: string; limit?: number; maxLines?: number }) {
  const [expanded, setExpanded] = useState(false);
  const source = text.trim();
  const sourceLines = source.split(/\r?\n/);
  const clipped = source.length > limit || sourceLines.length > maxLines;
  let preview = sourceLines.slice(0, maxLines).join('\n');
  if (preview.length > limit) preview = preview.slice(0, limit);
  if (clipped && !expanded) preview = `${preview.replace(/\s+$/, '')}…`;
  return (
    <div className="gh-collapsible">
      <p className="gh-node-body">{expanded ? source : preview}</p>
      {clipped ? (
        <button type="button" className="gh-expand-button" onClick={() => setExpanded((value) => !value)}>
          {expanded ? '收起全文' : '展开全文'}
        </button>
      ) : null}
    </div>
  );
}

export function GitHubGraphView({
  detail,
  graph,
  loading,
  historyBusy,
  onLoadHistory,
}: {
  detail: GitHubRepositoryDetail;
  graph: GitHubRepositoryGraph | null;
  loading: boolean;
  historyBusy: boolean;
  onLoadHistory: (months: number) => Promise<void>;
}) {
  const [zoom, setZoom] = useState(1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visibleBranches, setVisibleBranches] = useState<Set<string>>(new Set());
  const [sourceFilter, setSourceFilter] = useState<'all' | 'remote' | 'local' | 'both'>('all');
  const [commitDetail, setCommitDetail] = useState<GitHubCommitDetail | null>(null);
  const [commitDetailLoading, setCommitDetailLoading] = useState(false);
  const [commitDetailError, setCommitDetailError] = useState<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number } | null>(null);

  const branches = useMemo(
    () => (graph?.nodes ?? []).filter((node) => node.type === 'branch').map((node) => String(node.ref)),
    [graph],
  );
  useEffect(() => {
    setVisibleBranches(new Set(branches));
  }, [graph, branches]);

  const layout = useMemo(() => {
    if (!graph) return null;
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
    let highestLane = Math.max(0, nextLane - 1, ...laneBySha.values());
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
        highestLane = Math.max(highestLane, lane);
      }
    }

    const commitXs = new Map<string, number>();
    commitNodes.forEach((node, index) => {
      if (node.sha) commitXs.set(node.sha, LEFT + index * WIDTH_STEP);
    });
    const dated = commitNodes
      .map((node) => ({ node, time: Date.parse(node.date ?? '') }))
      .filter((item) => Number.isFinite(item.time));
    const minTime = dated.length > 0 ? Math.min(...dated.map((item) => item.time)) : Number.NaN;
    const maxTime = dated.length > 0 ? Math.max(...dated.map((item) => item.time)) : Number.NaN;
    const xForDate = (date: string | null): number => {
      if (!date || !Number.isFinite(minTime) || !Number.isFinite(maxTime)) return LEFT;
      const time = Date.parse(date);
      if (!Number.isFinite(time)) return LEFT;
      if (minTime === maxTime) return LEFT + Math.max(0, commitNodes.length - 1) * WIDTH_STEP;
      const maxX = LEFT + Math.max(0, commitNodes.length - 1) * WIDTH_STEP;
      return LEFT + ((time - minTime) / (maxTime - minTime)) * (maxX - LEFT);
    };
    const laneForNode = (node: GitHubGraphNode): number => {
      if (node.type === 'commit' || node.type === 'merge') return (node.sha ? laneBySha.get(node.sha) : undefined) ?? 0;
      if (node.type === 'branch') return branchLanes.get(String(node.ref)) ?? 0;
      if (node.sha) return laneBySha.get(node.sha) ?? 0;
      return 0;
    };
    const positions = new Map<string, { x: number; y: number; lane: number }>();
    const xById = new Map<string, number>();
    for (const node of graph.nodes) {
      xById.set(node.id, node.sha && commitXs.has(node.sha) ? commitXs.get(node.sha)! : xForDate(node.date));
    }
    const satelliteRows = new Map<string, number>();
    const rowsAbove = new Map<number, Array<{ end: number }>>();
    const rowsBelow = new Map<number, Array<{ end: number }>>();
    const satellites = graph.nodes
      .filter((node) => node.type === 'release' || node.type === 'tag' || node.type === 'branch' || node.type === 'pr')
      .sort((a, b) => (xById.get(a.id) ?? 0) - (xById.get(b.id) ?? 0));
    for (const node of satellites) {
      const lane = laneForNode(node);
      const x = xById.get(node.id) ?? LEFT;
      const isAbove = node.type === 'release' || node.type === 'tag';
      const rowsByLane = isAbove ? rowsAbove : rowsBelow;
      const rows = rowsByLane.get(lane) ?? [];
      rowsByLane.set(lane, rows);
      const labelWidth = Math.min(180, node.label.length * 6 + 24);
      let row = rows.findIndex((item) => x - 12 > item.end);
      if (row < 0) {
        row = rows.length;
        rows.push({ end: 0 });
      }
      rows[row] = { end: x + labelWidth };
      satelliteRows.set(node.id, row);
    }
    for (const node of graph.nodes) {
      const lane = laneForNode(node);
      const baseY = TOP + lane * LANE_HEIGHT + 22;
      const x = xById.get(node.id) ?? LEFT;
      let y = baseY;
      if (node.type === 'release' || node.type === 'tag') {
        y = baseY - 30 - (satelliteRows.get(node.id) ?? 0) * 20;
      } else if (node.type === 'branch' || node.type === 'pr') {
        y = baseY + 24 + (satelliteRows.get(node.id) ?? 0) * 20;
      }
      positions.set(node.id, { x, y, lane });
    }
    const width = Math.max(820, LEFT + Math.max(0, commitNodes.length - 1) * WIDTH_STEP + 280);
    const height = TOP + (highestLane + 1) * LANE_HEIGHT + 100;
    return { commitNodes, positions, width, height };
  }, [graph, detail]);

  const selectedCommitSha = useMemo(() => {
    if (!graph || !selectedId) return null;
    const node = graph.nodes.find((item) => item.id === selectedId);
    return node && (node.type === 'commit' || node.type === 'merge') ? node.sha : null;
  }, [graph, selectedId]);

  useEffect(() => {
    let cancelled = false;
    setCommitDetail(null);
    setCommitDetailError(null);
    if (!selectedCommitSha) {
      setCommitDetailLoading(false);
      return;
    }
    setCommitDetailLoading(true);
    void call(window.gtm.github.commitDetail(detail.info.fullName, selectedCommitSha))
      .then((next) => {
        if (!cancelled) setCommitDetail(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) setCommitDetailError(toErrorInfo(error).message);
      })
      .finally(() => {
        if (!cancelled) setCommitDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCommitSha, detail.info.fullName]);

  if (loading && !graph) {
    return <div className="gh-graph-empty">正在构建版本演进图…</div>;
  }
  if (!graph || !layout) {
    return <AlertBox tone="info" title="版本演进图尚未生成"><div>刷新该仓库后即可查看缓存的版本与分支拓扑。</div></AlertBox>;
  }

  const nodeById = new Map(graph.nodes.map((node) => [node.id, node]));
  const selectedNode = selectedId ? nodeById.get(selectedId) ?? null : null;
  const selectedCommit = selectedNode?.sha ? detail.commits.find((commit) => commit.sha === selectedNode.sha) : undefined;
  const selectedRelease = selectedNode?.type === 'release' ? detail.releases.find((release) => release.id === selectedNode.ref) : undefined;
  const selectedTag = selectedNode?.type === 'tag' ? detail.tags.find((tag) => tag.name === selectedNode.ref) : undefined;
  const selectedBranch = selectedNode?.type === 'branch' ? detail.branches.find((branch) => branch.name === selectedNode.ref) : undefined;
  const selectedPr = selectedNode?.type === 'pr' ? detail.pullRequests.find((pull) => pull.number === selectedNode.ref) : undefined;
  const relatedNodes = selectedNode
    ? graph.edges
        .filter((edge) => edge.from === selectedNode.id || edge.to === selectedNode.id)
        .map((edge) => nodeById.get(edge.from === selectedNode.id ? edge.to : edge.from))
        .filter((node): node is GitHubGraphNode => Boolean(node))
    : [];
  const branchFiltered = (nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (node?.type === 'branch') return visibleBranches.has(String(node.ref));
    return true;
  };
  const nodeVisible = (node: GitHubGraphNode) => {
    if (!branchFiltered(node.id)) return false;
    if (sourceFilter === 'all') return true;
    if (node.type !== 'commit' && node.type !== 'merge') return true;
    return node.source === sourceFilter;
  };
  const localRepositoryNames = (ids: string[] | undefined): string[] =>
    (ids ?? [])
      .map((id) => graph.localRepositories.find((repo) => repo.id === id)?.name ?? id)
      .filter(Boolean);
  const nextHistory = graph.historyMonths < 6 ? 6 : graph.historyMonths < 12 ? 12 : graph.historyMonths < 24 ? 24 : 60;

  const scrollToLatest = () => {
    const scroller = scrollerRef.current;
    if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  };

  const zoomBy = (factor: number) => setZoom((current) => Math.min(2.4, Math.max(0.55, Math.round(current * factor * 100) / 100)));

  return (
    <section className="gh-graph-section" aria-label="版本演进图" data-testid="github-graph">
      <div className="gh-section-head">
        <div>
          <span className="eyebrow">VERSION EVOLUTION</span>
          <h3>版本演进图</h3>
        </div>
        <div className="gh-graph-tools">
          <span className="gh-graph-range">最近 {graph.historyMonths} 个月</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void onLoadHistory(nextHistory)}
            disabled={historyBusy || graph.historyMonths >= 60}
          >
            {historyBusy ? '加载中…' : `加载更早历史（${nextHistory} 个月）`}
          </button>
          <button type="button" className="icon-btn" onClick={scrollToLatest} title="回到最新版本" aria-label="回到最新版本">
            <RotateCcw size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={() => zoomBy(0.85)} title="缩小" aria-label="缩小"><Minus size={14} /></button>
          <span className="gh-zoom-label">{Math.round(zoom * 100)}%</span>
          <button type="button" className="icon-btn" onClick={() => zoomBy(1.15)} title="放大" aria-label="放大"><Plus size={14} /></button>
        </div>
      </div>

      <div className="gh-branch-filters" aria-label="分支筛选">
        <span>分支</span>
        {branches.map((name, index) => {
          const active = visibleBranches.has(name);
          return (
            <button
              key={name}
              type="button"
              className={`gh-branch-chip ${active ? 'is-active' : ''}`}
              onClick={() =>
                setVisibleBranches((previous) => {
                  const next = new Set(previous);
                  if (next.has(name)) next.delete(name);
                  else next.add(name);
                  return next;
                })
              }
              aria-pressed={active}
            >
              <span className="gh-branch-dot" style={{ background: BRANCH_COLORS[index % BRANCH_COLORS.length] }} />
              {name}{name === graph.defaultBranch ? ' · 默认' : ''}
            </button>
          );
        })}
        <span className="gh-source-legend"><i className="gh-source-dot" /> 来源筛选作用于 Commit / Merge 节点</span>
      </div>

      <div className="gh-source-filters" aria-label="提交来源筛选">
        <span>来源</span>
        {([
          ['all', '全部'],
          ['remote', '远程独有'],
          ['local', '本地独有'],
          ['both', '共有'],
        ] as const).map(([value, label]) => (
          <button
            key={value}
            type="button"
            className={`gh-branch-chip ${sourceFilter === value ? 'is-active' : ''}`}
            onClick={() => setSourceFilter(value)}
            aria-pressed={sourceFilter === value}
          >
            {label}
          </button>
        ))}
        <span className="gh-source-legend">
          本地仓库 {graph.localRepositories.length} 个{graph.associationManual ? ' · 手动关联' : graph.localRepositories.length > 0 ? ' · 自动关联' : ''}
        </span>
      </div>

      {graph.localWarnings.length > 0 ? (
        <AlertBox tone="warning" title="部分本地仓库历史未能读取">
          <div>{graph.localWarnings.join('；')}</div>
        </AlertBox>
      ) : null}

      <div className="gh-graph-shell">
        <div
          ref={scrollerRef}
          className="gh-graph-scroller"
          onPointerDown={(event) => {
            const target = event.target as Element;
            if (target.closest('[data-graph-node]')) return;
            if (!scrollerRef.current) return;
            dragRef.current = { x: event.clientX, y: event.clientY, left: scrollerRef.current.scrollLeft, top: scrollerRef.current.scrollTop };
            (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || !scrollerRef.current) return;
            scrollerRef.current.scrollLeft = drag.left - (event.clientX - drag.x);
            scrollerRef.current.scrollTop = drag.top - (event.clientY - drag.y);
          }}
          onPointerUp={() => {
            dragRef.current = null;
          }}
          onWheel={(event) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            zoomBy(event.deltaY < 0 ? 1.1 : 0.9);
          }}
        >
          <svg
            className="gh-graph-svg"
            width={layout.width * zoom}
            height={layout.height * zoom}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            role="img"
            aria-label={`${graph.repoFullName} 的版本演进图`}
          >
            <g>
              {graph.edges.map((edge) => {
                const fromNode = nodeById.get(edge.from);
                const toNode = nodeById.get(edge.to);
                if (!fromNode || !toNode || !nodeVisible(fromNode) || !nodeVisible(toNode)) return null;
                const from = layout.positions.get(edge.from);
                const to = layout.positions.get(edge.to);
                if (!from || !to) return null;
                const lane = layout.positions.get(edge.to)?.lane ?? 0;
                const color = BRANCH_COLORS[lane % BRANCH_COLORS.length];
                return (
                  <path
                    key={edge.id}
                    d={edgePath(from, to)}
                    fill="none"
                    stroke={color}
                    strokeWidth={edge.type === 'parent' ? 1.3 : 1}
                    strokeOpacity={edge.type === 'parent' ? 0.55 : 0.38}
                    strokeDasharray={edge.type === 'parent' ? undefined : '3 3'}
                  />
                );
              })}
            </g>
            {graph.nodes.map((node) => {
              if (!nodeVisible(node)) return null;
              const position = layout.positions.get(node.id);
              if (!position) return null;
              const selected = selectedNode?.id === node.id;
              const color = BRANCH_COLORS[position.lane % BRANCH_COLORS.length];
              const showLabel =
                selected ||
                node.type === 'release' ||
                node.type === 'tag' ||
                node.type === 'branch' ||
                node.type === 'pr' ||
                (node.type === 'merge' ? zoom >= 0.95 : zoom >= 1.25);
              const maxLabel = node.type === 'release' || node.type === 'tag' ? 16 : 20;
              return (
                <g
                  key={node.id}
                  data-graph-node={node.id}
                  className={`gh-node gh-node-${node.type} gh-node-source-${node.source} ${selected ? 'is-selected' : ''}`}
                  transform={`translate(${position.x} ${position.y})`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setSelectedId(selected ? null : node.id);
                  }}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedId(selected ? null : node.id);
                    }
                  }}
                >
                  <title>{`${typeLabel(node.type)} · ${node.label}${node.date ? ` · ${relativeTime(node.date)}` : ''}`}</title>
                  {node.type === 'commit' && <circle r={4.5} fill={color} stroke="#fff" strokeWidth={1.2} />}
                  {node.type === 'merge' && <rect x={-5.2} y={-5.2} width={10.4} height={10.4} transform="rotate(45)" fill={color} stroke="#fff" strokeWidth={1.2} />}
                  {node.type === 'branch' && <rect x={-5} y={-5} width={10} height={10} rx={3} fill={color} stroke="#fff" strokeWidth={1.2} />}
                  {node.type === 'tag' && <circle r={5.5} fill="var(--surface)" stroke={color} strokeWidth={2} />}
                  {node.type === 'release' && (
                    <>
                      <circle r={7.5} fill="var(--surface)" stroke={color} strokeWidth={2.2} />
                      <circle r={2.8} fill={color} />
                    </>
                  )}
                  {node.type === 'pr' && <circle r={5.5} fill={color} fillOpacity={0.18} stroke={color} strokeWidth={1.8} />}
                  {showLabel && (
                    <text
                      x={9}
                      y={node.type === 'release' || node.type === 'tag' ? -9 : 3}
                      className={`gh-node-label gh-node-label-${node.type}`}
                    >
                      {node.label.length > maxLabel ? `${node.label.slice(0, maxLabel - 1)}…` : node.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>

        {selectedNode ? (
          <aside className="gh-node-drawer" aria-label="节点详情" data-testid="gh-node-drawer">
            <div className="gh-node-drawer-head">
              <div>
                <span className="eyebrow">{typeLabel(selectedNode.type)}</span>
                <h3>{selectedNode.label}</h3>
              </div>
              <button type="button" className="icon-btn" onClick={() => setSelectedId(null)} aria-label="关闭节点详情"><X size={15} /></button>
            </div>
            <section className="gh-node-section">
              <h4>基础信息</h4>
              <dl className="gh-node-info">
                {selectedCommit ? (
                  <>
                    <InfoRow label="SHA"><code>{selectedCommit.sha.slice(0, 12)}</code></InfoRow>
                    <InfoRow label="作者">{selectedCommit.authorLogin || selectedCommit.authorName || '未知'}</InfoRow>
                    <InfoRow label="提交时间">{selectedCommit.committedAt ? new Date(selectedCommit.committedAt).toLocaleString() : '未知'}</InfoRow>
                    <InfoRow label="父提交">{selectedCommit.parents.length > 0 ? selectedCommit.parents.map((sha) => shortHash(sha)).join('、') : '无'}</InfoRow>
                    <InfoRow label="来源">
                      <span className="badge badge-neutral">
                        {selectedNode.source === 'both' ? '远程 + 本地' : selectedNode.source === 'local' ? '本地独有' : '远程'}
                      </span>
                      {localRepositoryNames(selectedNode.localRepositoryIds).length > 0
                        ? ` · ${localRepositoryNames(selectedNode.localRepositoryIds).join('、')}`
                        : ''}
                    </InfoRow>
                  </>
                ) : null}
                {selectedRelease ? (
                  <>
                    <InfoRow label="版本号"><code>{selectedRelease.tagName}</code></InfoRow>
                    <InfoRow label="发布时间">{selectedRelease.publishedAt ? new Date(selectedRelease.publishedAt).toLocaleString() : '尚未发布'}</InfoRow>
                    {selectedRelease.authorLogin ? <InfoRow label="发布者">{selectedRelease.authorLogin}</InfoRow> : null}
                  </>
                ) : null}
                {selectedTag ? (
                  <>
                    <InfoRow label="标签"><code>{selectedTag.name}</code></InfoRow>
                    <InfoRow label="目标 Commit"><code>{shortHash(selectedTag.commitSha)}</code></InfoRow>
                  </>
                ) : null}
                {selectedBranch ? (
                  <>
                    <InfoRow label="分支"><code>{selectedBranch.name}</code></InfoRow>
                    <InfoRow label="头提交"><code>{shortHash(selectedBranch.commitSha)}</code></InfoRow>
                    <InfoRow label="角色">{selectedBranch.name === detail.info.defaultBranch ? '默认分支' : '活跃分支'}</InfoRow>
                  </>
                ) : null}
                {selectedPr ? (
                  <>
                    <InfoRow label="编号">#{selectedPr.number}</InfoRow>
                    <InfoRow label="状态">{selectedPr.merged ? '已合并' : selectedPr.state}</InfoRow>
                    <InfoRow label="作者">{selectedPr.authorLogin || '未知'}</InfoRow>
                    <InfoRow label="分支">{selectedPr.headRef || '?'} → {selectedPr.baseRef || '?'}</InfoRow>
                  </>
                ) : null}
              </dl>
            </section>
            <section className="gh-node-section">
              <h4>变更详情</h4>
              {selectedRelease?.body ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">Release 说明 <span>GitHub Release Notes</span></div>
                  <CollapsibleText key={`release:${selectedNode.id}`} text={selectedRelease.body} />
                </div>
              ) : null}
              {selectedCommit ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">提交说明 <span>Commit Message</span></div>
                  <CollapsibleText key={`commit:${selectedCommit.sha}`} text={selectedCommit.message} />
                </div>
              ) : null}
              {selectedPr ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">Pull Request <span>标题与状态</span></div>
                  <p className="gh-node-body">{selectedPr.title}</p>
                </div>
              ) : null}
              {selectedCommit ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">代码改动 <span>GitHub Patch · 点击文件展开</span></div>
                  <div className="gh-commit-detail" data-testid="gh-commit-detail">
                    {commitDetailLoading ? <div className="gh-node-muted">正在按需读取文件变化…</div> : null}
                    {commitDetailError ? <div className="gh-node-muted">文件变化读取失败：{commitDetailError}</div> : null}
                    {commitDetail?.warning ? <div className="gh-node-muted">当前展示本地缓存：{commitDetail.warning}</div> : null}
                    {commitDetail ? (
                      <>
                        <div className="gh-commit-stats">
                          {commitDetail.files.length} 个文件 · +{commitDetail.stats.additions} / -{commitDetail.stats.deletions}
                        </div>
                        {commitDetail.files.length === 0 ? (
                          <div className="gh-node-muted">GitHub 返回的文件变化为空。</div>
                        ) : (
                          <div className="gh-file-list">
                            {commitDetail.files.map((file) => (
                              <details className="gh-file-diff" key={`${file.filename}:${file.status}`}>
                                <summary>
                                  <span className={`gh-file-status gh-file-${file.status}`}>{file.status}</span>
                                  <span className="gh-file-name" title={file.filename}>{file.filename}</span>
                                  <span className="gh-file-count">+{file.additions} -{file.deletions}</span>
                                </summary>
                                {file.patch ? <pre>{file.patch}</pre> : <div className="gh-node-muted">二进制文件或差异内容过大，GitHub 未提供 patch。</div>}
                              </details>
                            ))}
                          </div>
                        )}
                      </>
                    ) : null}
                  </div>
                </div>
              ) : null}
              {!selectedRelease?.body && !selectedCommit && !selectedPr ? (
                <p className="gh-node-muted">该节点没有额外的文本变更说明。</p>
              ) : null}
            </section>
            <section className="gh-node-section">
              <h4>开发溯源</h4>
              {relatedNodes.length === 0 ? <p className="gh-node-muted">当前范围内没有相邻节点。</p> : (
                <div className="gh-node-related">
                  {relatedNodes.map((node) => (
                    <button type="button" key={node.id} className="gh-related-node" onClick={() => setSelectedId(node.id)}>
                      <span className="gh-related-type">{typeLabel(node.type)}</span>
                      <span>{node.label}</span>
                    </button>
                  ))}
                </div>
              )}
              <p className="gh-node-muted">当前范围：最近 {graph.historyMonths} 个月 · 远程数据</p>
            </section>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
