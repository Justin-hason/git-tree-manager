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
import { YayaAvatar } from './YayaAvatar';
import { AlertBox } from './Modal';

const TOP = 72;
const ROW_HEIGHT = 78;
const LANE_GAP = 132;
const BRANCH_COLORS = ['#e45b88', '#2fae8f', '#7c6ce0', '#d7903c', '#3f86d6', '#bf5fa6', '#4fa1a1', '#a579d6'];

function shortHash(sha: string): string {
  return sha.length > 7 ? sha.slice(0, 7) : sha;
}

function edgePath(from: { x: number; y: number }, to: { x: number; y: number }): string {
  const delta = Math.max(18, Math.abs(to.y - from.y) * 0.38);
  const direction = to.y >= from.y ? 1 : -1;
  return `M ${from.x} ${from.y} C ${from.x} ${from.y + delta * direction}, ${to.x} ${to.y - delta * direction}, ${to.x} ${to.y}`;
}

function typeLabel(type: GitHubGraphNode['type']): string {
  switch (type) {
    case 'release':
      return '版本';
    case 'tag':
      return '版本标签';
    case 'branch':
      return '开发线';
    case 'pr':
      return '协作请求';
    case 'merge':
      return '合并点';
    default:
      return '一次改动';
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
  const [viewport, setViewport] = useState({ left: 0, top: 0, right: 1400, bottom: 1200 });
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
      return side * Math.ceil(lane / 2) * LANE_GAP;
    };
    const yBySha = new Map<string, number>();
    commitNodes.forEach((node, index) => {
      if (node.sha) yBySha.set(node.sha, TOP + index * ROW_HEIGHT);
    });
    const dated = commitNodes
      .map((node) => ({ node, time: Date.parse(node.date ?? '') }))
      .filter((item) => Number.isFinite(item.time));
    const minTime = dated.length > 0 ? Math.min(...dated.map((item) => item.time)) : Number.NaN;
    const maxTime = dated.length > 0 ? Math.max(...dated.map((item) => item.time)) : Number.NaN;
    const maxY = TOP + Math.max(0, commitNodes.length - 1) * ROW_HEIGHT;
    const yForDate = (date: string | null): number => {
      if (!date || !Number.isFinite(minTime) || !Number.isFinite(maxTime)) return TOP;
      const time = Date.parse(date);
      if (!Number.isFinite(time)) return TOP;
      if (minTime === maxTime) return maxY;
      return TOP + ((time - minTime) / (maxTime - minTime)) * (maxY - TOP);
    };
    const laneForNode = (node: GitHubGraphNode): number => {
      if (node.type === 'commit' || node.type === 'merge') return (node.sha ? laneBySha.get(node.sha) : undefined) ?? 0;
      if (node.type === 'branch') return branchLanes.get(String(node.ref)) ?? 0;
      if (node.sha) return laneBySha.get(node.sha) ?? 0;
      return 0;
    };
    const positions = new Map<string, { x: number; y: number; lane: number }>();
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
    const height = TOP + Math.max(1, commitNodes.length) * ROW_HEIGHT + 64;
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

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller || !layout) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const z = zoom;
      setViewport({
        left: scroller.scrollLeft / z - 140,
        top: scroller.scrollTop / z - 140,
        right: (scroller.scrollLeft + scroller.clientWidth) / z + 140,
        bottom: (scroller.scrollTop + scroller.clientHeight) / z + 140,
      });
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    scroller.addEventListener('scroll', schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(scroller);
    window.addEventListener('resize', schedule);
    return () => {
      scroller.removeEventListener('scroll', schedule);
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [layout, zoom, graph]);

  if (loading && !graph) {
    return <div className="gh-graph-empty">正在画出项目的变化…</div>;
  }
  if (!graph || !layout) {
    return <AlertBox tone="info" title="还没有项目变化图"><div>点击上方的“更新”，就能看到项目走过的路。</div></AlertBox>;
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
  const pointInViewport = (point: { x: number; y: number }): boolean =>
    point.x >= viewport.left && point.x <= viewport.right && point.y >= viewport.top && point.y <= viewport.bottom;
  const edgeInViewport = (from: { x: number; y: number }, to: { x: number; y: number }): boolean => {
    const pad = 160;
    return (
      Math.max(from.x, to.x) >= viewport.left - pad &&
      Math.min(from.x, to.x) <= viewport.right + pad &&
      Math.max(from.y, to.y) >= viewport.top - pad &&
      Math.min(from.y, to.y) <= viewport.bottom + pad
    );
  };
  const localRepositoryNames = (ids: string[] | undefined): string[] =>
    (ids ?? [])
      .map((id) => graph.localRepositories.find((repo) => repo.id === id)?.name ?? id)
      .filter(Boolean);
  const nextHistory = graph.historyMonths < 6 ? 6 : graph.historyMonths < 12 ? 12 : graph.historyMonths < 24 ? 24 : 60;

  const scrollToLatest = () => {
    const scroller = scrollerRef.current;
    if (scroller) {
      scroller.scrollLeft = 0;
      scroller.scrollTop = scroller.scrollHeight;
    }
  };

  const zoomBy = (factor: number) => setZoom((current) => Math.min(2.4, Math.max(0.55, Math.round(current * factor * 100) / 100)));

  return (
    <section className="gh-graph-section" aria-label="项目变化图" data-testid="github-graph">
      <div className="gh-section-head">
        <div>
          <span className="eyebrow">项目的变化</span>
          <h3>项目变化图</h3>
        </div>
        <div className="gh-graph-tools">
          <span className="gh-graph-range">从上往下 · 旧 → 新 · 最近 {graph.historyMonths} 个月</span>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void onLoadHistory(nextHistory)}
            disabled={historyBusy || graph.historyMonths >= 60}
          >
            {historyBusy ? '正在翻看…' : `看更早的变化（${nextHistory} 个月）`}
          </button>
          <button type="button" className="icon-btn" onClick={scrollToLatest} title="回到现在" aria-label="回到现在">
            <RotateCcw size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={() => zoomBy(0.85)} title="缩小" aria-label="缩小"><Minus size={14} /></button>
          <span className="gh-zoom-label">{Math.round(zoom * 100)}%</span>
          <button type="button" className="icon-btn" onClick={() => zoomBy(1.15)} title="放大" aria-label="放大"><Plus size={14} /></button>
        </div>
      </div>

      <div className="gh-branch-filters" aria-label="开发线筛选">
        <span>开发线</span>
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
              {name}{name === graph.defaultBranch ? ' · 主线' : ''}
            </button>
          );
        })}
        <span className="gh-source-legend"><i className="gh-source-dot" /> 颜色和筛选用来看懂：哪些改动在云端，哪些只在本机</span>
      </div>

      <div className="gh-source-filters" aria-label="改动来源筛选">
        <span>改动在哪里</span>
        {([
          ['all', '全部'],
          ['remote', '只在云端'],
          ['local', '只在本机'],
          ['both', '两边都有'],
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
          本机项目 {graph.localRepositories.length} 个{graph.associationManual ? ' · 手动选择' : graph.localRepositories.length > 0 ? ' · 自动找到' : ''}
        </span>
      </div>

      {graph.localWarnings.length > 0 ? (
        <AlertBox tone="warning" title="有一部分本机记录没能读到">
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
            aria-label={`${graph.repoFullName} 的项目变化图`}
          >
            <g pointerEvents="none">
              {graph.edges.map((edge) => {
                const fromNode = nodeById.get(edge.from);
                const toNode = nodeById.get(edge.to);
                if (!fromNode || !toNode || !nodeVisible(fromNode) || !nodeVisible(toNode)) return null;
                const from = layout.positions.get(edge.from);
                const to = layout.positions.get(edge.to);
                if (!from || !to) return null;
                if (!edgeInViewport(from, to)) return null;
                const lane = layout.positions.get(edge.to)?.lane ?? 0;
                const color = BRANCH_COLORS[lane % BRANCH_COLORS.length];
                return (
                  <path
                    key={edge.id}
                    className={edge.type === 'parent' ? 'gh-edge gh-edge-parent' : 'gh-edge gh-edge-side'}
                    pathLength={edge.type === 'parent' ? 1 : undefined}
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
              if (!pointInViewport(position)) return null;
              const selected = selectedNode?.id === node.id;
              const color = BRANCH_COLORS[position.lane % BRANCH_COLORS.length];
              const isQ = node.type === 'release' || node.type === 'tag' || node.type === 'merge' || selected;
              const qSize = node.type === 'release' || node.type === 'tag' ? 52 : node.type === 'merge' ? 48 : 44;
              const showLabel = node.type !== 'commit' || selected || zoom >= 0.9;
              const maxLabel = node.type === 'release' || node.type === 'tag' ? 16 : 20;
              const labelBelow = isQ || node.type === 'branch' || node.type === 'pr';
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
                  <circle r={isQ ? qSize / 2 + 6 : 17} fill="transparent" pointerEvents="all" />
                  {isQ ? (
                    <>
                      {selected ? <circle r={qSize / 2 + 5} fill="none" stroke="var(--gh-pink)" strokeWidth={2.4} /> : null}
                      <g transform={`translate(${-qSize / 2} ${-qSize / 2})`} pointerEvents="none">
                        <YayaAvatar
                          size={qSize}
                          mood={
                            node.type === 'release' || node.type === 'tag'
                              ? 'celebrate'
                              : node.type === 'merge'
                                ? 'merge'
                                : 'normal'
                          }
                        />
                      </g>
                    </>
                  ) : null}
                  {!isQ && node.type === 'commit' && (
                    <>
                      <circle r={11} fill="var(--surface)" stroke={color} strokeWidth={2.4} />
                      <circle r={3.4} fill={color} />
                    </>
                  )}
                  {!isQ && node.type === 'branch' && <rect x={-12} y={-12} width={24} height={24} rx={7} fill="var(--surface)" stroke={color} strokeWidth={2.4} />}
                  {!isQ && node.type === 'pr' && <circle r={12} fill="var(--surface)" stroke={color} strokeWidth={2.2} />}
                  {!isQ && node.type === 'branch' && <circle r={3.4} fill={color} />}
                  {!isQ && node.type === 'pr' && <circle r={3.4} fill={color} />}
                  {(node.type === 'commit' || node.type === 'merge') && node.source !== 'remote' ? (
                    <circle
                      cx={isQ ? qSize / 2 - 3 : 13}
                      cy={isQ ? -qSize / 2 + 3 : -13}
                      r={3.4}
                      fill={node.source === 'both' ? 'var(--gh-mint)' : 'var(--gh-pink)'}
                      stroke="#fff"
                      strokeWidth={1.2}
                    />
                  ) : null}
                  {selected && isQ && (node.type === 'release' || node.type === 'tag' || node.type === 'merge') ? (
                    <g className="gh-node-particles" pointerEvents="none">
                      {Array.from({ length: 6 }, (_, index) => {
                        const angle = (Math.PI * 2 * index) / 6;
                        const distance = qSize / 2 + 10;
                        return (
                          <circle
                            key={index}
                            cx={Math.cos(angle) * distance}
                            cy={Math.sin(angle) * distance}
                            r={index % 2 === 0 ? 2.6 : 1.8}
                            fill={index % 2 === 0 ? 'var(--gh-mint)' : 'var(--gh-pink)'}
                          />
                        );
                      })}
                    </g>
                  ) : null}
                  {showLabel && (
                    <text
                      x={labelBelow ? 0 : 18}
                      y={labelBelow ? (isQ ? qSize / 2 + 17 : 28) : 4}
                      textAnchor={labelBelow ? 'middle' : 'start'}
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
              <h4>这是什么</h4>
              <dl className="gh-node-info">
                {selectedCommit ? (
                  <>
                    <InfoRow label="编号"><code>{selectedCommit.sha.slice(0, 12)}</code></InfoRow>
                    <InfoRow label="谁改的">{selectedCommit.authorLogin || selectedCommit.authorName || '未知'}</InfoRow>
                    <InfoRow label="什么时候">{selectedCommit.committedAt ? new Date(selectedCommit.committedAt).toLocaleString() : '未知'}</InfoRow>
                    <InfoRow label="上一版是">{selectedCommit.parents.length > 0 ? selectedCommit.parents.map((sha) => shortHash(sha)).join('、') : '第一次改动'}</InfoRow>
                    <InfoRow label="在哪里">
                      <span className="badge badge-neutral">
                        {selectedNode.source === 'both' ? '两边都有' : selectedNode.source === 'local' ? '只在本机' : '在云端'}
                      </span>
                      {localRepositoryNames(selectedNode.localRepositoryIds).length > 0
                        ? ` · ${localRepositoryNames(selectedNode.localRepositoryIds).join('、')}`
                        : ''}
                    </InfoRow>
                  </>
                ) : null}
                {selectedRelease ? (
                  <>
                    <InfoRow label="版本"><code>{selectedRelease.tagName}</code></InfoRow>
                    <InfoRow label="什么时候发布">{selectedRelease.publishedAt ? new Date(selectedRelease.publishedAt).toLocaleString() : '还没有发布'}</InfoRow>
                    {selectedRelease.authorLogin ? <InfoRow label="谁发布的">{selectedRelease.authorLogin}</InfoRow> : null}
                  </>
                ) : null}
                {selectedTag ? (
                  <>
                    <InfoRow label="标签"><code>{selectedTag.name}</code></InfoRow>
                    <InfoRow label="标记的改动"><code>{shortHash(selectedTag.commitSha)}</code></InfoRow>
                  </>
                ) : null}
                {selectedBranch ? (
                  <>
                    <InfoRow label="开发线"><code>{selectedBranch.name}</code></InfoRow>
                    <InfoRow label="最新的改动"><code>{shortHash(selectedBranch.commitSha)}</code></InfoRow>
                    <InfoRow label="这条路">{selectedBranch.name === detail.info.defaultBranch ? '主线' : '并行的方向'}</InfoRow>
                  </>
                ) : null}
                {selectedPr ? (
                  <>
                    <InfoRow label="合作编号">#{selectedPr.number}</InfoRow>
                    <InfoRow label="现在怎样">{selectedPr.merged ? '已经合并' : selectedPr.state}</InfoRow>
                    <InfoRow label="谁发起的">{selectedPr.authorLogin || '未知'}</InfoRow>
                    <InfoRow label="从哪到哪">{selectedPr.headRef || '?'} → {selectedPr.baseRef || '?'}</InfoRow>
                  </>
                ) : null}
              </dl>
            </section>
            <section className="gh-node-section">
              <h4>改了什么</h4>
              {selectedRelease?.body ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">这次更新说了什么 <span>GitHub Release Notes</span></div>
                  <CollapsibleText key={`release:${selectedNode.id}`} text={selectedRelease.body} />
                </div>
              ) : null}
              {selectedCommit ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">这次改动说明了什么 <span>Commit Message</span></div>
                  <CollapsibleText key={`commit:${selectedCommit.sha}`} text={selectedCommit.message} />
                </div>
              ) : null}
              {selectedPr ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">协作请求 <span>标题与状态</span></div>
                  <p className="gh-node-body">{selectedPr.title}</p>
                </div>
              ) : null}
              {selectedCommit ? (
                <div className="gh-detail-block">
                  <div className="gh-detail-label">改了哪些文件 <span>GitHub Patch · 点击文件展开</span></div>
                  <div className="gh-commit-detail" data-testid="gh-commit-detail">
                    {commitDetailLoading ? <div className="gh-node-muted">正在按需读取文件变化…</div> : null}
                    {commitDetailError ? <div className="gh-node-muted">文件变化读取失败：{commitDetailError}</div> : null}
                    {commitDetail?.warning ? <div className="gh-node-muted">现在看到的是本机保存的内容：{commitDetail.warning}</div> : null}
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
              <h4>它和谁有关</h4>
              {relatedNodes.length === 0 ? <p className="gh-node-muted">这段历史里没有直接相连的其他节点。</p> : (
                <div className="gh-node-related">
                  {relatedNodes.map((node) => (
                    <button type="button" key={node.id} className="gh-related-node" onClick={() => setSelectedId(node.id)}>
                      <span className="gh-related-type">{typeLabel(node.type)}</span>
                      <span>{node.label}</span>
                    </button>
                  ))}
                </div>
              )}
              <p className="gh-node-muted">正在看：最近 {graph.historyMonths} 个月 · 云端数据</p>
            </section>
          </aside>
        ) : null}
      </div>
    </section>
  );
}
