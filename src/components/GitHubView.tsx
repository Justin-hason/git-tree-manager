import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  GitFork,
  GitBranch,
  Globe,
  Loader2,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Search,
  Star,
} from 'lucide-react';
import type {
  AppErrorInfo,
  GitHubAccessibleRepos,
  GitHubAccountStatus,
  GitHubAddedRepository,
  GitHubLocalRepository,
  GitHubRepositoryDetail,
  GitHubRepositoryGraph,
  GitHubRepoSummary,
} from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import { relativeTime } from '../lib/format';
import { AlertBox, ConfirmDialog, Modal } from './Modal';
import { GitHubGraphView } from './GitHubGraphView';
import { GitHubSyncModal } from './GitHubSyncModal';
import { YayaAvatar } from './YayaAvatar';

function repoStats(repo: GitHubRepoSummary) {
  return (
    <span className="gh-repo-stats">
      <span>
        <Star size={12} /> {repo.stars}
      </span>
      <span>
        <GitFork size={12} /> {repo.forks}
      </span>
      {repo.language ? <span>{repo.language}</span> : null}
    </span>
  );
}

function RepoListRow({
  repo,
  active,
  busy,
  onOpen,
}: {
  repo: GitHubRepoSummary;
  active: boolean;
  busy: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className={`gh-repo-row ${active ? 'is-active' : ''}`}
      onClick={onOpen}
      disabled={busy}
      title={`${repo.fullName}${repo.description ? `\n${repo.description}` : ''}`}
    >
      <span className="gh-repo-avatar">
        {repo.private ? <Lock size={15} /> : <Globe size={15} />}
      </span>
      <span className="gh-repo-row-text">
        <span className="gh-repo-row-name">
          {repo.owner}/<strong>{repo.name}</strong>
        </span>
        <span className="gh-repo-row-sub">{repo.description || '暂无描述'}</span>
        {repoStats(repo)}
      </span>
    </button>
  );
}

export function GitHubView() {
  const [status, setStatus] = useState<GitHubAccountStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [added, setAdded] = useState<GitHubAddedRepository[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<GitHubRepositoryDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [graph, setGraph] = useState<GitHubRepositoryGraph | null>(null);
  const [graphLoading, setGraphLoading] = useState(false);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [localModalOpen, setLocalModalOpen] = useState(false);
  const [allLocalRepos, setAllLocalRepos] = useState<GitHubLocalRepository[]>([]);
  const [selectedLocalIds, setSelectedLocalIds] = useState<Set<string>>(new Set());
  const [localLoading, setLocalLoading] = useState(false);
  const [localSaving, setLocalSaving] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [repoMenuOpen, setRepoMenuOpen] = useState(false);
  const [browseOpen, setBrowseOpen] = useState(false);
  const [accessible, setAccessible] = useState<GitHubAccessibleRepos | null>(null);
  const [accessibleLoading, setAccessibleLoading] = useState(false);
  const [accessibleSearch, setAccessibleSearch] = useState('');
  const [manualName, setManualName] = useState('');
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  const openRepository = async (fullName: string) => {
    setSelected(fullName);
    setDetailLoading(true);
    setGraphLoading(true);
    setGraph(null);
    setError(null);
    try {
      setDetail(await call(window.gtm.github.repository(fullName)));
      try {
        setGraph(await call(window.gtm.github.graph(fullName)));
      } catch (graphError) {
        setError(toErrorInfo(graphError));
      } finally {
        setGraphLoading(false);
      }
    } catch (openError) {
      setError(toErrorInfo(openError));
      setDetail(null);
      setGraphLoading(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const loadAdded = async (preferred?: string | null) => {
    try {
      const list = await call(window.gtm.github.addedRepositories());
      setAdded(list);
      const next =
        preferred ??
        list.find((item) => item.info.fullName === selected)?.info.fullName ??
        list[0]?.info.fullName ??
        null;
      if (next) await openRepository(next);
      else {
        setSelected(null);
        setDetail(null);
        setGraph(null);
      }
    } catch (loadError) {
      setError(toErrorInfo(loadError));
    }
  };

  const loadInitial = async () => {
    setLoading(true);
    setError(null);
    try {
      const nextStatus = await call(window.gtm.github.status());
      setStatus(nextStatus);
      if (nextStatus.connected) await loadAdded();
    } catch (loadError) {
      setError(toErrorInfo(loadError));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadInitial();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!status?.connected || !selected) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshSelected(selected, true);
    }, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.connected, selected]);

  const connect = async (event: FormEvent) => {
    event.preventDefault();
    if (!token.trim() || connecting) return;
    setConnecting(true);
    setError(null);
    setNotice(null);
    try {
      const nextStatus = await call(window.gtm.github.connect(token.trim()));
      setStatus(nextStatus);
      setToken('');
      setNotice('已经连上 GitHub，访问口令已安全保存在本机。');
      await loadAdded();
    } catch (connectError) {
      setError(toErrorInfo(connectError));
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    setError(null);
    try {
      setStatus(await call(window.gtm.github.disconnect()));
      setDisconnectOpen(false);
      setAdded([]);
      setSelected(null);
      setDetail(null);
      setGraph(null);
      setAccessible(null);
      setNotice('已退出 GitHub 连接；看过的内容仍可在本机查看。');
    } catch (disconnectError) {
      setError(toErrorInfo(disconnectError));
    } finally {
      setDisconnecting(false);
    }
  };

  const refreshSelected = async (fullName: string, silent = false) => {
    if (!silent) {
      setRefreshing(true);
      setError(null);
      setNotice(null);
    }
    try {
      const next = await call(window.gtm.github.refreshRepository(fullName));
      if (selected === fullName) {
        setDetail(next);
        try {
          setGraph(await call(window.gtm.github.graph(fullName)));
        } catch (graphError) {
          if (!silent) setError(toErrorInfo(graphError));
        }
      }
      if (next.warning && !silent) setNotice(next.warning);
      const list = await call(window.gtm.github.addedRepositories());
      setAdded(list);
    } catch (refreshError) {
      if (!silent) setError(toErrorInfo(refreshError));
    } finally {
      if (!silent) setRefreshing(false);
    }
  };

  const loadHistory = async (months: number) => {
    if (!detail || historyBusy) return;
    setHistoryBusy(true);
    setError(null);
    try {
      setGraph(await call(window.gtm.github.loadHistory(detail.info.fullName, months)));
    } catch (historyError) {
      setError(toErrorInfo(historyError));
    } finally {
      setHistoryBusy(false);
    }
  };

  const openLocalModal = async () => {
    setLocalModalOpen(true);
    setLocalLoading(true);
    setError(null);
    try {
      const all = await call(window.gtm.github.localRepositories());
      setAllLocalRepos(all);
      setSelectedLocalIds(new Set((graph?.localRepositories ?? []).map((repo) => repo.id)));
    } catch (localError) {
      setError(toErrorInfo(localError));
    } finally {
      setLocalLoading(false);
    }
  };

  const saveLocalAssociations = async () => {
    if (!detail || localSaving) return;
    setLocalSaving(true);
    setError(null);
    try {
      const next = await call(window.gtm.github.setLocalAssociations(detail.info.fullName, [...selectedLocalIds]));
      setGraph(next);
      setLocalModalOpen(false);
      setNotice('本机项目选择已保存，图里的来源也会跟着更新。');
    } catch (localError) {
      setError(toErrorInfo(localError));
    } finally {
      setLocalSaving(false);
    }
  };

  const refreshGraphOnly = async () => {
    if (!detail) return;
    try {
      setGraph(await call(window.gtm.github.graph(detail.info.fullName)));
    } catch (graphError) {
      setError(toErrorInfo(graphError));
    }
  };

  const openBrowse = async () => {
    setBrowseOpen(true);
    setAccessibleSearch('');
    setAccessibleLoading(true);
    setError(null);
    try {
      setAccessible(await call(window.gtm.github.accessibleRepos()));
    } catch (browseError) {
      setAccessible(null);
      setError(toErrorInfo(browseError));
    } finally {
      setAccessibleLoading(false);
    }
  };

  const addRepository = async (fullName: string) => {
    const clean = fullName.trim();
    if (!clean || actionBusy) return;
    setActionBusy(clean);
    setError(null);
    setNotice(null);
    try {
      const next = await call(window.gtm.github.addRepository(clean));
      setBrowseOpen(false);
      setManualName('');
      setNotice(`已添加 ${next.info.fullName}。`);
      await loadAdded(next.info.fullName);
    } catch (addError) {
      setError(toErrorInfo(addError));
    } finally {
      setActionBusy(null);
    }
  };

  const removeRepository = async (fullName: string) => {
    if (actionBusy) return;
    setActionBusy(fullName);
    setError(null);
    try {
      await call(window.gtm.github.removeRepository(fullName));
      setNotice(`已从我的列表移除 ${fullName}（GitHub 上的项目还在）。`);
      await loadAdded();
    } catch (removeError) {
      setError(toErrorInfo(removeError));
    } finally {
      setActionBusy(null);
    }
  };

  const filteredAdded = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return added;
    return added.filter(
      (item) =>
        item.info.fullName.toLowerCase().includes(needle) ||
        (item.info.description ?? '').toLowerCase().includes(needle) ||
        (item.info.language ?? '').toLowerCase().includes(needle),
    );
  }, [added, search]);

  const filteredAccessible = useMemo(() => {
    const needle = accessibleSearch.trim().toLowerCase();
    const list = accessible?.repositories ?? [];
    if (!needle) return list;
    return list.filter(
      (repo) =>
        repo.fullName.toLowerCase().includes(needle) ||
        (repo.description ?? '').toLowerCase().includes(needle),
    );
  }, [accessible, accessibleSearch]);

  if (loading) {
    return (
      <div className="github-page github-loading">
        <Loader2 size={24} className="spin" />
        <span>正在读取 GitHub 连接…</span>
      </div>
    );
  }

  if (!status?.connected) {
    return (
      <div className="github-page github-connect-page">
        <div className="gh-connect-card">
          <div className="gh-connect-mascot"><YayaAvatar size={92} mood="normal" /></div>
          <span className="eyebrow">云端项目</span>
          <h2>连接 GitHub，看看项目的成长</h2>
          <p>
            用 GitHub 给你的“专用钥匙”连接一次，就能看项目有哪些版本、改了哪些内容。钥匙只保存在你的电脑里，不会写进普通文件或日志，也不会显示在界面上。
          </p>
          {!status?.secureStorageAvailable ? (
            <AlertBox tone="warning" title="系统安全凭据存储不可用">
              <div>当前环境无法使用 Windows 安全凭据加密。修复系统凭据服务后再连接。</div>
            </AlertBox>
          ) : null}
          {error ? <AlertBox tone="error" title="GitHub 连接失败"><div>{error.message}</div>{error.solution ? <div className="alert-solution">{error.solution}</div> : null}</AlertBox> : null}
          <form className="gh-connect-form" onSubmit={connect}>
            <label htmlFor="github-token">GitHub 访问口令</label>
            <input
              id="github-token"
              type="password"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="ghp_… 或 github_pat_…"
              autoComplete="off"
              spellCheck={false}
              disabled={connecting}
            />
            <div className="gh-token-hint">
              在 GitHub 的“设置 → 开发者设置 → 个人访问令牌”中生成一个只读令牌；把它想象成一把只给 GitTree 用的钥匙。
            </div>
            <button type="submit" className="btn btn-primary" disabled={!token.trim() || connecting}>
              {connecting ? <Loader2 size={15} className="spin" /> : <GitBranch size={15} />}
              连接并开始
            </button>
          </form>
          {notice ? <div className="gh-notice">{notice}</div> : null}
        </div>
      </div>
    );
  }

  return (
    <div className="github-page">
      {error ? (
        <AlertBox tone="error" title="GitHub 操作失败">
          <div>{error.message}</div>
          {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
          {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
        </AlertBox>
      ) : null}
      {notice ? <AlertBox tone="info" title={notice} /> : null}

      <div className="gh-account-bar">
        <div className="gh-account">
          {status.account?.avatarUrl ? <img src={status.account.avatarUrl} alt="" className="gh-avatar" /> : <span className="gh-avatar gh-avatar-fallback"><GitBranch size={17} /></span>}
          <div>
            <strong>{status.account?.name || status.account?.login || 'GitHub 账号'}</strong>
            <span>@{status.account?.login ?? 'connected'}</span>
          </div>
        </div>
        <div className="gh-account-actions">
          <div className="gh-repo-switch">
            <button
              type="button"
              className="btn btn-secondary btn-sm gh-switch-btn"
              onClick={() => setRepoMenuOpen((open) => !open)}
              aria-expanded={repoMenuOpen}
              data-testid="github-repo-switch"
            >
              <GitBranch size={14} />
              <span>{detail ? detail.info.fullName : '选择项目'}</span>
              <ChevronDown size={13} />
            </button>
            {repoMenuOpen ? (
              <div className="gh-repo-menu">
                <div className="search-field gh-search">
                  <Search size={14} />
                  <input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="搜索我的项目"
                    aria-label="搜索我的云端项目"
                    spellCheck={false}
                  />
                </div>
                {added.length === 0 ? (
                  <div className="gh-repo-menu-empty">还没有云端项目。</div>
                ) : filteredAdded.length === 0 ? (
                  <div className="gh-repo-menu-empty">没有匹配的项目。</div>
                ) : (
                  <div className="gh-repo-list gh-repo-menu-list">
                    {filteredAdded.map((item) => (
                      <RepoListRow
                        key={item.info.fullName}
                        repo={item.info}
                        active={selected === item.info.fullName}
                        busy={detailLoading && selected === item.info.fullName}
                        onOpen={() => {
                          setRepoMenuOpen(false);
                          void openRepository(item.info.fullName);
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            ) : null}
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void openBrowse()} data-testid="github-browse-repos">
            <Plus size={14} /> 添加项目
          </button>
          <button type="button" className="btn btn-ghost-danger btn-sm" onClick={() => setDisconnectOpen(true)}>
            <LogOut size={14} /> 退出连接
          </button>
        </div>
      </div>

      <div className="gh-workspace">
        <section className="gh-repo-main" aria-label="云端项目详情">
          {detailLoading ? (
            <div className="gh-main-loading">
              <Loader2 size={22} className="spin" /> 正在回忆这个项目…
            </div>
          ) : !detail ? (
            <div className="gh-main-empty">
              <div className="gh-empty-mark"><YayaAvatar size={64} mood="curious" /></div>
              <strong>选择一个云端项目</strong>
              <span>项目的版本和变化会保存在本机；断网时也能继续看。</span>
            </div>
          ) : (
            <>
              <header className="gh-repo-header">
                <div>
                  <span className="eyebrow">{detail.info.private ? '私有项目' : '公开项目'}</span>
                  <h2>{detail.info.owner}/<strong>{detail.info.name}</strong></h2>
                  <p>{detail.info.description || '这个项目还没有写介绍。'}</p>
                  <div className="gh-repo-meta">
                    {repoStats(detail.info)}
                    <span>主开发线 {detail.info.defaultBranch}</span>
                    {detail.info.pushedAt ? <span>最近更新 {relativeTime(detail.info.pushedAt)}</span> : null}
                  </div>
                </div>
                <div className="gh-repo-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void refreshSelected(detail.info.fullName)}
                    disabled={refreshing}
                    data-testid="github-refresh-repo"
                  >
                    <RefreshCw size={14} className={refreshing ? 'spin' : ''} /> {refreshing ? '正在更新…' : '更新'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost-danger btn-sm"
                    onClick={() => void removeRepository(detail.info.fullName)}
                    disabled={actionBusy === detail.info.fullName}
                  >
                    从我的列表移除
                  </button>
                </div>
              </header>

              {detail.warning ? (
                <AlertBox tone="warning" title="部分数据来自本地缓存">
                  <div>{detail.warning}</div>
                </AlertBox>
              ) : null}

              <GitHubGraphView
                detail={detail}
                graph={graph}
                loading={graphLoading}
                historyBusy={historyBusy}
                onLoadHistory={loadHistory}
              />

              <section className="gh-section gh-local-section">
                <div className="gh-section-head">
                  <div>
                    <span className="eyebrow">LOCAL REPOSITORIES</span>
                    <h3>这个项目的本机副本</h3>
                  </div>
                  <div className="gh-local-actions">
                    <span className="section-count">
                      {graph?.localRepositories.length ?? 0} 个本机副本
                      {graph?.associationManual ? ' · 手动关联' : graph && graph.localRepositories.length > 0 ? ' · 自动匹配' : ''}
                    </span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setSyncOpen(true)} data-testid="github-sync-open">
                      获取 / 上传更新
                    </button>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => void openLocalModal()} data-testid="github-local-manage">
                      选择本机项目
                    </button>
                  </div>
                </div>
                {!graph || graph.localRepositories.length === 0 ? (
                  <div className="gh-empty-inline">
                    还没有找到本机上的副本。GitTree 会按项目的来源地址自动寻找；也可以点击“选择本机项目”手动指定。
                  </div>
                ) : (
                  <div className="gh-local-list">
                    {graph.localRepositories.map((repo) => (
                      <div className="gh-local-row" key={repo.id}>
                        <div className="gh-local-text">
                          <strong>{repo.name}</strong>
                          <span title={repo.path}>{repo.path}</span>
                          <div className="gh-local-meta">
                            {repo.githubRepositories.length > 0 ? repo.githubRepositories.join('、') : repo.remotes.join('、') || '未配置 Remote'}
                          </div>
                        </div>
                        <div className="gh-local-worktrees">
                          {repo.worktrees.length === 0 ? (
                            <span className="gh-node-muted">没有找到工作区</span>
                          ) : (
                            repo.worktrees.map((worktree) => (
                              <span className="gh-worktree-chip" key={worktree.path} title={worktree.path}>
                                {worktree.isMain ? '工作区' : worktree.branch || '还没有选开发线'}
                              </span>
                            ))
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <div className="gh-summary-grid">
                <div className="gh-summary-card">
                  <span className="eyebrow">版本</span>
                  <strong>{detail.releases.length}</strong>
                  <span>发布过的版本</span>
                </div>
                <div className="gh-summary-card">
                  <span className="eyebrow">版本标签</span>
                  <strong>{detail.tags.length}</strong>
                  <span>用来标记重要时刻</span>
                </div>
                <div className="gh-summary-card">
                  <span className="eyebrow">开发线</span>
                  <strong>{detail.branches.length}</strong>
                  <span>同时推进的方向</span>
                </div>
                <div className="gh-summary-card">
                  <span className="eyebrow">改动记录</span>
                  <strong>{detail.commits.length}</strong>
                  <span>最近两个月的改动</span>
                </div>
                <div className="gh-summary-card">
                  <span className="eyebrow">协作请求</span>
                  <strong>{detail.pullRequests.length}</strong>
                  <span>大家好一起做的事</span>
                </div>
              </div>

              <section className="gh-section">
                <div className="gh-section-head">
                  <div>
                    <span className="eyebrow">最近的版本</span>
                    <h3>项目发布过什么</h3>
                  </div>
                  <span className="section-count">{detail.releases.length} 个版本</span>
                </div>
                {detail.releases.length === 0 ? (
                  <div className="gh-empty-inline">这个项目还没有发布过版本。</div>
                ) : (
                  <div className="gh-release-list">
                    {detail.releases.slice(0, 6).map((release) => (
                      <article className="gh-release-row" key={release.id}>
                        <div className="gh-release-mark"><Check size={13} /></div>
                        <div className="gh-release-text">
                          <div className="gh-release-title">
                            <strong>{release.name || release.tagName}</strong>
                            <code>{release.tagName}</code>
                            {release.prerelease ? <span className="badge badge-amber">预发布</span> : null}
                          </div>
                          <div className="gh-release-meta">
                            {release.publishedAt ? relativeTime(release.publishedAt) : '尚未发布'}
                            {release.authorLogin ? ` · ${release.authorLogin}` : ''}
                          </div>
                          {release.body ? <p>{release.body.replace(/[#*`>_]/g, '').slice(0, 220)}</p> : null}
                        </div>
                      </article>
                    ))}
                  </div>
                )}
              </section>

              <section className="gh-section gh-cache-note">
                <span className="eyebrow">保存在本机</span>
                <p>
                  {detail.lastSyncAt ? `最近更新 ${relativeTime(detail.lastSyncAt)}` : '还没有完整更新过'}
                  {detail.fromCache ? ' · 现在看到的是本机保存的内容' : ' · 刚刚从 GitHub 更新'}
                </p>
                <p>点开项目里的图，就能沿着时间看它怎么一步步变成现在这样。</p>
              </section>
            </>
          )}
        </section>
      </div>

      {browseOpen ? (
        <Modal
          title="添加云端项目"
          eyebrow="从你有权限的项目里选，或输入 owner/repo"
          icon={GitBranch}
          size="lg"
          onClose={() => setBrowseOpen(false)}
          footer={<button type="button" className="btn btn-secondary" onClick={() => setBrowseOpen(false)}>关闭</button>}
        >
          <div className="gh-browse" data-testid="github-browse">
            <form
              className="gh-manual-add"
              onSubmit={(event) => {
                event.preventDefault();
                void addRepository(manualName);
              }}
            >
              <label htmlFor="github-manual-repo">输入项目地址</label>
              <div className="gh-manual-row">
                <input
                  id="github-manual-repo"
                  value={manualName}
                  onChange={(event) => setManualName(event.target.value)}
                  placeholder="owner/repo"
                  spellCheck={false}
                  disabled={Boolean(actionBusy)}
                />
                <button type="submit" className="btn btn-primary btn-sm" disabled={!manualName.trim() || Boolean(actionBusy)} data-testid="github-manual-add">
                  <Plus size={14} /> 添加
                </button>
              </div>
            </form>
            <div className="search-field gh-browse-search">
              <Search size={14} />
              <input
                value={accessibleSearch}
                onChange={(event) => setAccessibleSearch(event.target.value)}
                placeholder="搜索可以查看的项目"
                aria-label="搜索可以查看的云端项目"
                spellCheck={false}
              />
            </div>
            {accessible?.warning ? <AlertBox tone="warning" title="现在看到的是本机保存的内容"><div>{accessible.warning}</div></AlertBox> : null}
            {accessibleLoading ? (
              <div className="gh-browse-loading"><Loader2 size={18} className="spin" /> 正在看看你能访问哪些项目…</div>
            ) : filteredAccessible.length === 0 ? (
              <div className="gh-empty-inline">{accessible?.repositories.length ? '没有匹配的项目。' : '这把钥匙暂时看不到任何项目。'}</div>
            ) : (
              <div className="gh-browse-list">
                {filteredAccessible.map((repo) => {
                  const already = added.some((item) => item.info.fullName.toLowerCase() === repo.fullName.toLowerCase());
                  return (
                    <div className="gh-browse-row" key={repo.id}>
                      <div className="gh-browse-text">
                        <strong>{repo.fullName}</strong>
                        <span>{repo.description || '这个项目还没有写介绍'}</span>
                        {repoStats(repo)}
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={already || actionBusy === repo.fullName}
                        onClick={() => void addRepository(repo.fullName)}
                      >
                        {actionBusy === repo.fullName ? <Loader2 size={14} className="spin" /> : already ? <Check size={14} /> : <Plus size={14} />}
                        {already ? '已添加' : '添加'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Modal>
      ) : null}

      {syncOpen && detail ? (
        <GitHubSyncModal
          fullName={detail.info.fullName}
          onClose={() => setSyncOpen(false)}
          onSynced={() => refreshGraphOnly()}
        />
      ) : null}

      {localModalOpen ? (
        <Modal
          title="选择本机项目"
          eyebrow="哪些本机文件夹属于这个云端项目"
          icon={GitBranch}
          size="lg"
          onClose={() => {
            if (!localSaving) setLocalModalOpen(false);
          }}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setLocalModalOpen(false)} disabled={localSaving}>
                取消
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void saveLocalAssociations()} disabled={localSaving || localLoading} data-testid="github-local-save">
                {localSaving ? '正在保存…' : '保存选择'}
              </button>
            </>
          }
        >
          <div className="gh-local-modal" data-testid="github-local-modal">
            <p className="gh-token-hint">
              一个云端项目可以对应多个本机文件夹，每个文件夹里的工作区各自独立。全部取消勾选会保存为“不关联”，不会删除任何文件和项目。
            </p>
            {localLoading ? (
              <div className="gh-browse-loading"><Loader2 size={18} className="spin" /> 正在看看你的本机项目…</div>
            ) : allLocalRepos.length === 0 ? (
              <div className="gh-empty-inline">还没有本机项目，请先在“我的项目”里打开一个项目文件夹。</div>
            ) : (
              <div className="gh-local-option-list">
                {allLocalRepos.map((repo) => {
                  const checked = selectedLocalIds.has(repo.id);
                  return (
                    <label className="gh-local-option" key={repo.id}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setSelectedLocalIds((previous) => {
                            const next = new Set(previous);
                            if (next.has(repo.id)) next.delete(repo.id);
                            else next.add(repo.id);
                            return next;
                          })
                        }
                      />
                      <span className="gh-local-option-text">
                        <strong>{repo.name}</strong>
                        <span>{repo.path}</span>
                        <small>
                          {repo.worktrees.length} 个工作区 · {repo.githubRepositories.length > 0 ? repo.githubRepositories.join('、') : repo.remotes.join('、') || '还没有设置来源地址'}
                        </small>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>
        </Modal>
      ) : null}

      {disconnectOpen ? (
        <ConfirmDialog
          title="退出 GitHub 连接"
          eyebrow={status.account?.login}
          icon={AlertTriangle}
          tone="warning"
          confirmLabel={disconnecting ? '正在退出…' : '退出连接'}
          busy={disconnecting}
          onClose={() => {
            if (!disconnecting) setDisconnectOpen(false);
          }}
          onConfirm={() => void disconnect()}
        >
          <p className="confirm-lead">退出后，本机保存的 GitHub 访问口令会被删除，后台检查也会停止。</p>
          <p className="confirm-note">已经看过的项目内容仍留在本机，可以继续离线查看；GitHub 上的项目和本机文件夹都不会受到影响。</p>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
