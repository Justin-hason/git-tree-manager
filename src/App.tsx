import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Copy,
  FolderOpen,
  FolderPlus,
  GitBranch,
  ListTodo,
  Loader2,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AppErrorInfo,
  AppSettings,
  BootstrapData,
  BranchList,
  CreateWorktreeInput,
  DeleteWorktreeInput,
  GitEnvStatus,
  OperationLog,
  PruneResult,
  RepositoryInfo,
  SwitchBranchInput,
  WorktreePreview,
} from './shared/types';
import { call, toErrorInfo, type ToastItem, type ToastTone } from './lib/api';
import { basenameOf } from './lib/format';
import { BranchesView } from './components/BranchesView';
import { ContextMenu, type ContextMenuItem } from './components/ContextMenu';
import { CreateWorktreeModal, type CreateDialogInitial } from './components/CreateWorktreeModal';
import { GitHubView } from './components/GitHubView';
import { LogsView } from './components/LogsView';
import { AlertBox, ConfirmDialog } from './components/Modal';
import { RepositoryProblem } from './components/RepositoryProblem';
import { SettingsView } from './components/SettingsView';
import { TaskMaintenanceModal } from './components/TaskMaintenanceModal';
import { ToastViewport } from './components/Toast';
import { WorktreesView } from './components/WorktreesView';
import { StartView } from './components/StartView';
import { NavGlyph, type NavGlyphName } from './components/NavGlyph';

type Page = 'start' | 'github' | 'worktrees' | 'branches' | 'logs' | 'settings';

const PAGE_ORDER: Page[] = ['start', 'github', 'worktrees', 'branches', 'logs', 'settings'];
const PAGE_TITLES: Record<Page, string> = {
  start: '开始',
  github: '云端项目',
  worktrees: '我的项目',
  branches: '并行工作',
  logs: '操作记录',
  settings: '设置',
};
const PAGE_SUBTITLES: Record<Page, string> = {
  start: '先看懂项目的变化，再决定下一步；不需要记住所有 Git 术语。',
  github: '连接 GitHub，看看项目从第一个版本走到现在。',
  worktrees: '每个功能一个工作区，互不打扰；随时知道哪里改了什么。',
  branches: '查看不同开发线如何并行、在哪里汇合。',
  logs: '查看你做过哪些操作，以及每一次的结果。',
  settings: '让 GitTree 适应你的工作方式，所有更改都会自动保存在本地。',
};

function BrandMark({ size = 36 }: { size?: number }) {
  return (
    <span className="brand-mark" style={{ width: size, height: size }}>
      <svg viewBox="0 0 40 40" width={size * 0.72} height={size * 0.72} fill="none" aria-hidden="true">
        <path d="M12 9v22" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M12 20c0-5.4 4.1-9.2 16-9.2" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M12 24c0 5.4 4.1 7.6 16 7.6" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <circle cx="12" cy="9" r="3.2" fill="currentColor" />
        <circle cx="12" cy="31" r="3.2" fill="currentColor" />
        <circle cx="28" cy="10.8" r="3.2" fill="currentColor" opacity="0.72" />
        <circle cx="28" cy="31.6" r="3.2" fill="currentColor" />
      </svg>
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Sidebar                                                                    */
/* -------------------------------------------------------------------------- */

interface SidebarProps {
  repos: RepositoryInfo[];
  activeRepoId: string | null;
  page: Page;
  logCount: number;
  addingRepo: boolean;
  gitReady: boolean;
  onSelectRepo: (id: string) => void;
  onAddRepo: () => void;
  onRepoContextMenu: (event: React.MouseEvent, repo: RepositoryInfo) => void;
  onNavigate: (page: Page) => void;
}

const NAV_ITEMS: { page: Page; label: string; icon: NavGlyphName; shortcut: string }[] = [
  { page: 'start', label: '开始', icon: 'start', shortcut: 'Ctrl 1' },
  { page: 'github', label: '云端项目', icon: 'cloud', shortcut: 'Ctrl 2' },
  { page: 'worktrees', label: '我的项目', icon: 'project', shortcut: 'Ctrl 3' },
  { page: 'branches', label: '并行工作', icon: 'parallel', shortcut: 'Ctrl 4' },
  { page: 'logs', label: '操作记录', icon: 'records', shortcut: 'Ctrl 5' },
  { page: 'settings', label: '设置', icon: 'settings', shortcut: 'Ctrl 6' },
];

function Sidebar({
  repos,
  activeRepoId,
  page,
  logCount,
  addingRepo,
  gitReady,
  onSelectRepo,
  onAddRepo,
  onRepoContextMenu,
  onNavigate,
}: SidebarProps) {
  const [repoQuery, setRepoQuery] = useState('');

  const filtered = useMemo(() => {
    const needle = repoQuery.trim().toLowerCase();
    if (!needle) return repos;
    return repos.filter((repo) => repo.name.toLowerCase().includes(needle) || repo.path.toLowerCase().includes(needle));
  }, [repos, repoQuery]);

  return (
    <aside className="sidebar" aria-label="侧边栏">
      <div className="brand">
        <BrandMark size={38} />
        <div className="brand-text">
          <div className="brand-name">GitTree</div>
          <div className="brand-sub">看得懂的版本管理</div>
        </div>
        <span className="brand-pill">LOCAL</span>
      </div>

      <div className="sidebar-section-head">
        <span className="sidebar-label">项目</span>
        <span className="sidebar-count">{repos.length}</span>
        <button
          type="button"
          className="icon-btn icon-btn-sm sidebar-add-btn"
          onClick={onAddRepo}
          disabled={addingRepo || !gitReady}
          title="打开本机项目文件夹"
          aria-label="打开本机项目"
        >
          {addingRepo ? <Loader2 size={15} className="spin" /> : <Plus size={16} />}
        </button>
      </div>

      {repos.length > 0 ? (
        <div className="sidebar-search">
          <Search size={14} />
          <input
            value={repoQuery}
            onChange={(event) => setRepoQuery(event.target.value)}
            placeholder="搜索项目"
            aria-label="搜索项目"
            spellCheck={false}
          />
          {repoQuery ? (
            <button type="button" className="search-clear" onClick={() => setRepoQuery('')} aria-label="清空项目搜索">
              <X size={13} />
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="repo-list" role="group" aria-label="我的项目">
        {repos.length === 0 ? (
          <div className="repo-empty">
            <span className="repo-empty-icon">
              <FolderPlus size={18} />
            </span>
            <span>还没有项目</span>
            <small>点击右上角的 + 选择项目文件夹</small>
          </div>
        ) : filtered.length === 0 ? (
          <div className="repo-empty">
            <span>没有匹配“{repoQuery.trim()}”的项目</span>
            <button type="button" className="link-btn" onClick={() => setRepoQuery('')}>
              清除筛选
            </button>
          </div>
        ) : (
          filtered.map((repo, index) => {
            const active = repo.id === activeRepoId;
            const dirty = repo.worktrees.filter((item) => item.dirty).length;
            const stateLabel = repo.missing
              ? '文件夹找不到了'
              : !repo.loaded
                ? '还没打开'
                : repo.error
                  ? '读取时遇到问题'
                  : `${repo.currentBranch || '还没选开发线'} · ${repo.worktrees.length} 个工作区`;
            return (
              <button
                key={repo.id}
                type="button"
                className={`repo-item ${active ? 'is-active' : ''} ${repo.missing || repo.error ? 'is-problem' : ''}`}
                onClick={() => onSelectRepo(repo.id)}
                onContextMenu={(event) => onRepoContextMenu(event, repo)}
                title={`${repo.path}\n右键可打开操作菜单`}
                data-testid={`repo-item-${index}`}
              >
                <span className={`repo-avatar repo-avatar-${(repo.name.charCodeAt(0) + index) % 5}`}>
                  {(repo.name.trim()[0] || 'R').toUpperCase()}
                </span>
                <span className="repo-text">
                  <span className="repo-name-row">
                    <span className="repo-name">{repo.name}</span>
                    {dirty > 0 ? (
                      <span className="repo-dirty-dot" title={`${dirty} 个工作区有没保存的改动`}>
                        {dirty}
                      </span>
                    ) : null}
                  </span>
                  <span className="repo-sub">{stateLabel}</span>
                  <span className="repo-path" title={repo.path}>
                    {repo.path}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>

      <nav className="sidebar-nav" aria-label="主导航">
        <div className="sidebar-label sidebar-nav-label">工作台</div>
        {NAV_ITEMS.map((item) => {
          const active = page === item.page;
          return (
            <button
              key={item.page}
              type="button"
              className={`nav-item ${active ? 'is-active' : ''}`}
              onClick={() => onNavigate(item.page)}
              aria-current={active ? 'page' : undefined}
              title={`${item.label}（${item.shortcut}）`}
              data-testid={`nav-${item.page}`}
            >
              <NavGlyph name={item.icon} size={23} />
              <span className="nav-label">{item.label}</span>
              {item.page === 'logs' && logCount > 0 ? <span className="nav-count">{logCount > 99 ? '99+' : logCount}</span> : null}
              <kbd className="nav-kbd">{item.shortcut}</kbd>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-foot">
        <ShieldCheck size={14} />
        <span>所有数据仅保存在这台设备</span>
      </div>
    </aside>
  );
}

function BootScreen() {
  return (
    <div className="boot-screen">
      <div className="boot-aurora aurora-a" />
      <div className="boot-aurora aurora-b" />
      <div className="boot-card">
        <BrandMark size={58} />
        <h1>GitTree</h1>
        <p>正在整理你的工作区…</p>
        <div className="boot-progress">
          <span />
        </div>
        <span className="boot-note">读取本地配置与仓库状态</span>
      </div>
    </div>
  );
}

function NoRepoPage({ onAddRepository, gitReady }: { onAddRepository: () => void; gitReady: boolean }) {
  return (
    <div className="page-scroll">
      <div className="empty-big">
        <span className="empty-big-icon">
          <GitBranch size={26} />
        </span>
        <strong>先添加一个本地仓库</strong>
        <span>分支列表来自你添加的 Git 仓库。选择一个本地仓库目录后，就可以在这里查看和管理分支。</span>
        <button type="button" className="btn btn-primary" onClick={onAddRepository} disabled={!gitReady}>
          <FolderPlus size={15} /> 添加本地仓库
        </button>
      </div>
    </div>
  );
}

function LoadingPage({ label = '正在读取仓库信息…' }: { label?: string }) {
  return (
    <div className="page-scroll">
      <div className="list-loading page-loading-center">
        <Loader2 size={18} className="spin" /> {label}
      </div>
    </div>
  );
}

function NoGitPage({ onRecheck, busy, message }: { onRecheck: () => void; busy: boolean; message?: string }) {
  return (
    <div className="page-scroll">
      <div className="empty-big">
        <span className="empty-big-icon no-git-icon">
          <AlertTriangle size={26} />
        </span>
        <strong>Git 环境尚未就绪</strong>
        <span>{message || '需要本机 Git 才能读取分支和仓库状态。请完成安装或修复 PATH 后重新检测。'}</span>
        <button type="button" className="btn btn-primary" onClick={onRecheck} disabled={busy}>
          {busy ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />} 重新检测 Git
        </button>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Main App                                                                   */
/* -------------------------------------------------------------------------- */

export default function App() {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState<AppErrorInfo | null>(null);
  const [repos, setRepos] = useState<RepositoryInfo[]>([]);
  const [activeRepoId, setActiveRepoId] = useState<string | null>(null);
  const [page, setPage] = useState<Page>('start');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [logsBusy, setLogsBusy] = useState(false);
  const [gitEnv, setGitEnv] = useState<GitEnvStatus | null>(null);
  const [platform, setPlatform] = useState('win32');
  const [dataDir, setDataDir] = useState('');
  const [dataWarning, setDataWarning] = useState<string | null>(null);

  const [refreshing, setRefreshing] = useState<Set<string>>(new Set());
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [addingRepo, setAddingRepo] = useState(false);
  const [recheckingEnv, setRecheckingEnv] = useState(false);
  const [removeRepoConfirm, setRemoveRepoConfirm] = useState<RepositoryInfo | null>(null);
  const [removingRepo, setRemovingRepo] = useState(false);
  const [clearLogsOpen, setClearLogsOpen] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; repo: RepositoryInfo } | null>(null);

  const [createDialog, setCreateDialog] = useState<{ repoId: string; initial: CreateDialogInitial } | null>(null);
  const [branchCreateSignal, setBranchCreateSignal] = useState(0);
  const [searchSignal, setSearchSignal] = useState(0);
  const [branchState, setBranchState] = useState<{
    repoId: string | null;
    data: BranchList | null;
    loading: boolean;
    error: AppErrorInfo | null;
  }>({ repoId: null, data: null, loading: false, error: null });
  const branchRequestRef = useRef(0);
  const attemptedLoadsRef = useRef<Set<string>>(new Set());
  const [startupRefreshIds, setStartupRefreshIds] = useState<string[]>([]);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);
  const quickThemeBusyRef = useRef(false);

  const [systemDark, setSystemDark] = useState<boolean>(() => {
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch {
      return false;
    }
  });

  const effectiveTheme: 'light' | 'dark' =
    settings?.theme === 'dark' || ((!settings || settings.theme === 'system') && systemDark) ? 'dark' : 'light';

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
    document.documentElement.style.colorScheme = effectiveTheme;
  }, [effectiveTheme]);

  useEffect(() => {
    let media: MediaQueryList;
    try {
      media = window.matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return;
    }
    const handler = (event: MediaQueryListEvent) => setSystemDark(event.matches);
    media.addEventListener('change', handler);
    return () => media.removeEventListener('change', handler);
  }, []);

  const notify = useCallback((tone: ToastTone, title: string, message?: string) => {
    const id = ++toastSeq.current;
    setToasts((previous) => [...previous.slice(-3), { id, tone, title, message }]);
    const duration = tone === 'error' ? 8500 : tone === 'warning' ? 6500 : 4500;
    window.setTimeout(() => {
      setToasts((previous) => previous.filter((toast) => toast.id !== id));
    }, duration);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const gitReady = Boolean(gitEnv?.available && gitEnv.meetsMinimum);
  const activeRepo = useMemo(() => repos.find((repo) => repo.id === activeRepoId) ?? null, [repos, activeRepoId]);
  const repoProblem = Boolean(activeRepo && (activeRepo.missing || activeRepo.error));

  const applyRepository = useCallback((repo: RepositoryInfo) => {
    setRepos((previous) => {
      if (!previous.some((item) => item.id === repo.id)) return previous;
      return previous.map((item) => (item.id === repo.id ? repo : item));
    });
  }, []);

  const loadLogs = useCallback(async () => {
    try {
      const list = await call(window.gtm.logs.list());
      setLogs(list);
    } catch {
      // Reading logs is best-effort; individual mutations already report their own errors.
    }
  }, []);

  const loadBootstrap = useCallback(async () => {
    setBooting(true);
    setBootError(null);
    attemptedLoadsRef.current = new Set();
    try {
      const data: BootstrapData = await call(window.gtm.bootstrap());
      setSettings(data.settings);
      setLogs(data.logs);
      setGitEnv(data.gitEnv);
      setRepos(data.repositories);
      setPlatform(data.platform);
      setDataDir(data.dataDir);
      setDataWarning(data.dataWarning ?? null);
      const startupIds =
        data.gitEnv.available && data.gitEnv.meetsMinimum && data.settings.refreshOnStartup
          ? data.repositories.map((repo) => repo.id)
          : [];
      // Mark these repositories as already requested so the active-repository effect does not
      // launch a duplicate scan in parallel with the bounded refreshAll batch below.
      if (startupIds.length > 0) attemptedLoadsRef.current = new Set(startupIds);
      setStartupRefreshIds(startupIds);
      setActiveRepoId((current) => {
        if (current && data.repositories.some((repo) => repo.id === current)) return current;
        const preferred =
          data.settings.autoLoadLastRepo && data.lastRepoId && data.repositories.some((repo) => repo.id === data.lastRepoId)
            ? data.lastRepoId
            : data.repositories[0]?.id ?? null;
        return preferred;
      });
      setPage('start');
      setBooting(false);
    } catch (error) {
      setBootError(toErrorInfo(error));
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  // Persist the active repository so "restore last repository" can bring it back.
  useEffect(() => {
    if (booting || bootError) return;
    void window.gtm.repositories.setLast(activeRepoId).catch(() => undefined);
  }, [activeRepoId, booting, bootError]);

  // Keep the active selection valid when repositories are removed.
  useEffect(() => {
    if (activeRepoId && !repos.some((repo) => repo.id === activeRepoId)) {
      setActiveRepoId(repos[0]?.id ?? null);
    }
  }, [repos, activeRepoId]);

  const refreshRepo = useCallback(
    async (id: string, options?: { silent?: boolean }): Promise<RepositoryInfo | null> => {
      setRefreshing((previous) => {
        if (previous.has(id)) return previous;
        const next = new Set(previous);
        next.add(id);
        return next;
      });
      try {
        const repo = await call(window.gtm.repositories.refresh(id));
        applyRepository(repo);
        return repo;
      } catch (error) {
        const info = toErrorInfo(error);
        if (info.code !== 'CANCELLED' && !options?.silent) {
          notify('error', info.message, info.solution || info.detail);
        }
        return null;
      } finally {
        setRefreshing((previous) => {
          if (!previous.has(id)) return previous;
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
      }
    },
    [applyRepository, notify],
  );

  // Load repositories that were restored from disk but not scanned by bootstrap.
  useEffect(() => {
    if (!activeRepo || !gitReady || activeRepo.loaded) return;
    if (attemptedLoadsRef.current.has(activeRepo.id)) return;
    attemptedLoadsRef.current.add(activeRepo.id);
    void refreshRepo(activeRepo.id);
  }, [activeRepo, gitReady, refreshRepo]);

  // "刷新仓库状态 on startup" now runs in the background after the window is already visible,
  // so large repositories never block the first paint and the scan can be cancelled.
  useEffect(() => {
    if (startupRefreshIds.length === 0) return;
    const ids = startupRefreshIds;
    setStartupRefreshIds([]);
    setRefreshing((previous) => {
      const next = new Set(previous);
      for (const id of ids) next.add(id);
      return next;
    });
    void (async () => {
      try {
        const repositories = await call(window.gtm.repositories.refreshAll());
        for (const repository of repositories) applyRepository(repository);
      } catch (error) {
        const info = toErrorInfo(error);
        if (info.code !== 'CANCELLED') notify('error', info.message, info.solution || info.detail);
      } finally {
        setRefreshing((previous) => {
          if (ids.every((id) => !previous.has(id))) return previous;
          const next = new Set(previous);
          for (const id of ids) next.delete(id);
          return next;
        });
      }
    })();
  }, [startupRefreshIds, applyRepository, notify]);

  // Optional periodic background refresh of the active repository.
  useEffect(() => {
    if (!settings?.autoRefresh || !activeRepoId || !gitReady) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshRepo(activeRepoId, { silent: true });
    }, 20_000);
    return () => window.clearInterval(timer);
  }, [settings?.autoRefresh, activeRepoId, gitReady, refreshRepo]);

  const loadBranches = useCallback(
    async (repoId: string, options?: { silent?: boolean }): Promise<BranchList | null> => {
      const request = ++branchRequestRef.current;
      setBranchState((previous) => ({
        repoId,
        data: previous.repoId === repoId ? previous.data : null,
        loading: true,
        error: null,
      }));
      try {
        const data = await call(window.gtm.branches.list(repoId));
        if (request === branchRequestRef.current) {
          setBranchState({ repoId, data, loading: false, error: null });
        }
        return data;
      } catch (error) {
        const info = toErrorInfo(error);
        if (request === branchRequestRef.current) {
          if (info.code === 'CANCELLED') {
            setBranchState((previous) => ({ ...previous, loading: false }));
          } else {
            setBranchState((previous) => ({
              repoId,
              data: previous.repoId === repoId ? previous.data : null,
              loading: false,
              error: info,
            }));
            if (!options?.silent) notify('error', info.message, info.solution || info.detail);
          }
        }
        return null;
      }
    },
    [notify],
  );

  // Load / refresh branches whenever the branch page is opened for a different or newly loaded repository.
  useEffect(() => {
    if (page !== 'branches' || !activeRepo || !activeRepo.loaded || !gitReady || activeRepo.missing || activeRepo.error) return;
    void loadBranches(activeRepo.id);
    // activeRepo is intentionally narrowed to the properties that require a reload.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, activeRepo?.id, activeRepo?.loaded, activeRepo?.error, gitReady, loadBranches]);

  const selectRepo = useCallback((id: string) => {
    setActiveRepoId(id);
    setContextMenu(null);
  }, []);

  const navigate = useCallback((next: Page) => {
    setPage(next);
    setContextMenu(null);
  }, []);

  const handleAddRepository = useCallback(async () => {
    if (addingRepo) return;
    if (!gitReady) {
      notify('warning', 'Git 环境尚未就绪', gitEnv?.message || '请先完成 Git 安装并重新检测。');
      return;
    }
    setAddingRepo(true);
    setBusyLabel('正在检查所选 Git 仓库…');
    try {
      const repo = await call(window.gtm.repositories.addFromDialog());
      if (repo) {
        setRepos((previous) => (previous.some((item) => item.id === repo.id) ? previous : [...previous, repo]));
        setActiveRepoId(repo.id);
        setPage('worktrees');
        await loadLogs();
        notify(
          'success',
          `已添加仓库「${repo.name}」`,
          repo.error || `已发现 ${repo.worktrees.length} 个工作区。`,
        );
      }
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
      await loadLogs();
    } finally {
      setAddingRepo(false);
      setBusyLabel(null);
    }
  }, [addingRepo, gitReady, gitEnv, loadLogs, notify]);

  const handleRelocate = useCallback(
    async (repoId: string) => {
      if (!gitReady) {
        notify('warning', 'Git 环境尚未就绪', gitEnv?.message || '请先完成 Git 安装并重新检测。');
        return;
      }
      setBusyLabel('正在重新定位仓库…');
      try {
        const repo = await call(window.gtm.repositories.relocateFromDialog(repoId));
        if (repo) {
          applyRepository(repo);
          await loadLogs();
          notify('success', `已重新定位仓库「${repo.name}」`, repo.path);
        }
      } catch (error) {
        const info = toErrorInfo(error);
        notify('error', info.message, info.solution || info.detail);
        await loadLogs();
      } finally {
        setBusyLabel(null);
      }
    },
    [gitReady, gitEnv, applyRepository, loadLogs, notify],
  );

  const handleRemoveRepo = useCallback(async () => {
    const target = removeRepoConfirm;
    if (!target || removingRepo) return;
    setRemovingRepo(true);
    try {
      await call(window.gtm.repositories.remove(target.id));
      setRepos((previous) => previous.filter((repo) => repo.id !== target.id));
      setRemoveRepoConfirm(null);
      await loadLogs();
      notify('success', `已从列表移除「${target.name}」`, '只移除了应用中的记录，磁盘上的仓库与 Worktree 文件保持不变。');
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    } finally {
      setRemovingRepo(false);
    }
  }, [removeRepoConfirm, removingRepo, loadLogs, notify]);

  const handleRecheckEnv = useCallback(async () => {
    if (recheckingEnv) return;
    setRecheckingEnv(true);
    try {
      const env = await call(window.gtm.checkEnvironment());
      setGitEnv(env);
      if (env.available && env.meetsMinimum) {
        for (const id of attemptedLoadsRef.current) attemptedLoadsRef.current.delete(id);
        notify('success', 'Git 环境已就绪', `Git ${env.version} · ${env.executable}`);
        if (activeRepoId && !refreshing.has(activeRepoId)) void refreshRepo(activeRepoId);
      } else {
        notify('warning', 'Git 环境仍需检查', env.message || '请检查 Git 安装与 PATH 环境变量。');
      }
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    } finally {
      setRecheckingEnv(false);
    }
  }, [recheckingEnv, notify, activeRepoId, refreshing, refreshRepo]);

  const handleOpenFolder = useCallback(
    async (target: string): Promise<boolean> => {
      try {
        await call(window.gtm.system.openFolder(target));
        return true;
      } catch (error) {
        const info = toErrorInfo(error);
        notify('error', info.message, info.solution || info.detail);
        return false;
      }
    },
    [notify],
  );

  const handleOpenTerminal = useCallback(
    async (target: string): Promise<boolean> => {
      try {
        await call(window.gtm.system.openInTerminal(target));
        return true;
      } catch (error) {
        const info = toErrorInfo(error);
        notify('error', info.message, info.solution || info.detail);
        return false;
      }
    },
    [notify],
  );

  const handleOpenEditor = useCallback(
    async (target: string): Promise<boolean> => {
      try {
        await call(window.gtm.system.openInEditor(target));
        return true;
      } catch (error) {
        const info = toErrorInfo(error);
        notify('error', info.message, info.solution || info.detail);
        return false;
      }
    },
    [notify],
  );

  const handleCopy = useCallback(
    async (text: string, label: string) => {
      try {
        await call(window.gtm.system.copyText(text));
        const preview = text.length > 72 ? `${text.slice(0, 68)}…` : text;
        notify('success', `已复制${label}`, preview);
      } catch (error) {
        const info = toErrorInfo(error);
        notify('error', info.message, info.solution || info.detail);
      }
    },
    [notify],
  );

  /* ----------------------------- worktree actions ---------------------------- */

  const handleOpenCreate = useCallback(
    (initial?: CreateDialogInitial) => {
      if (!activeRepo || !activeRepo.loaded || repoProblem) return;
      if (!gitReady) {
        notify('warning', 'Git 环境尚未就绪', gitEnv?.message || '请先完成 Git 安装并重新检测。');
        return;
      }
      setCreateDialog({
        repoId: activeRepo.id,
        initial: initial ?? { mode: 'new', newBranch: settings?.branchPrefix ?? '' },
      });
    },
    [activeRepo, repoProblem, gitReady, gitEnv, settings, notify],
  );

  const handleWorktreePreview = useCallback(async (input: CreateWorktreeInput): Promise<WorktreePreview> => {
    return call(window.gtm.worktrees.preview(input));
  }, []);

  const handleCreateWorktree = useCallback(
    async (input: CreateWorktreeInput): Promise<void> => {
      try {
        const repo = await call(window.gtm.worktrees.create(input));
        applyRepository(repo);
        await loadLogs();
        const branchLabel =
          input.mode === 'existing'
            ? input.branch
            : input.mode === 'remote'
              ? input.localBranch
              : input.newBranch;
        notify(
          'success',
          `工作区「${input.folderName.trim()}」已创建`,
          input.mode === 'new'
            ? `已新建分支 ${branchLabel} 并检出到独立目录。`
            : `已检出分支 ${branchLabel} 到独立目录。`,
        );
        if (page === 'branches') void loadBranches(repo.id, { silent: true });
      } catch (error) {
        await loadLogs();
        throw error;
      }
    },
    [applyRepository, loadLogs, notify, page, loadBranches],
  );

  const handleRemoveWorktree = useCallback(
    async (input: DeleteWorktreeInput): Promise<void> => {
      try {
        const repo = await call(window.gtm.worktrees.remove(input));
        applyRepository(repo);
        await loadLogs();
        notify(
          'success',
          input.force ? '工作区已被强制删除' : '工作区已删除',
          '工作区目录已从磁盘移除；关联分支被保留，可以在“分支管理”中单独处理。',
        );
        if (repo.taskWarnings?.length) {
          notify('warning', '关联任务清理待处理', repo.taskWarnings.join('\n'));
        }
        if (page === 'branches') void loadBranches(repo.id, { silent: true });
      } catch (error) {
        await loadLogs();
        throw error;
      }
    },
    [applyRepository, loadLogs, notify, page, loadBranches],
  );

  const handlePruneWorktrees = useCallback(
    async (repoId: string): Promise<void> => {
      try {
        const result: PruneResult = await call(window.gtm.worktrees.prune(repoId));
        applyRepository(result.repository);
        await loadLogs();
        notify(
          'success',
          '失效记录已清理',
          result.removed > 0
            ? `已移除 ${result.removed} 条失效的 Worktree 元数据；实际文件和分支保持不变。`
            : '没有发现需要清理的失效记录。',
        );
        if (result.taskWarnings?.length) {
          notify('warning', '关联任务清理待处理', result.taskWarnings.join('\n'));
        }
      } catch (error) {
        await loadLogs();
        throw error;
      }
    },
    [applyRepository, loadLogs, notify],
  );

  const handleSwitchBranch = useCallback(
    async (input: SwitchBranchInput): Promise<void> => {
      try {
        const repo = await call(window.gtm.worktrees.switchBranch(input));
        applyRepository(repo);
        await loadLogs();
        notify('success', '已切换分支', `${basenameOf(input.worktreePath)} 现在检出分支 ${input.branch}。`);
        if (page === 'branches') void loadBranches(repo.id, { silent: true });
      } catch (error) {
        await loadLogs();
        throw error;
      }
    },
    [applyRepository, loadLogs, notify, page, loadBranches],
  );

  /* ------------------------------ branch actions ----------------------------- */

  const handleBranchesChanged = useCallback(
    (list: BranchList) => {
      const repoId = activeRepoId;
      if (!repoId) return;
      branchRequestRef.current += 1;
      setBranchState({ repoId, data: list, loading: false, error: null });
      void loadLogs();
      void refreshRepo(repoId, { silent: true });
    },
    [activeRepoId, loadLogs, refreshRepo],
  );

  /* ------------------------------ settings ---------------------------------- */

  const handleSaveSettings = useCallback(async (patch: Partial<AppSettings>): Promise<AppSettings> => {
    const saved = await call(window.gtm.settings.update(patch));
    setSettings(saved);
    return saved;
  }, []);

  const handleResetSettings = useCallback(async (): Promise<AppSettings> => {
    const saved = await call(window.gtm.settings.reset());
    setSettings(saved);
    return saved;
  }, []);

  const handleQuickTheme = useCallback(async () => {
    if (!settings || quickThemeBusyRef.current) return;
    quickThemeBusyRef.current = true;
    const nextTheme = effectiveTheme === 'dark' ? 'light' : 'dark';
    try {
      const saved = await call(window.gtm.settings.update({ theme: nextTheme }));
      setSettings(saved);
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    } finally {
      quickThemeBusyRef.current = false;
    }
  }, [settings, effectiveTheme, notify]);

  /* ------------------------------ refresh / logs ----------------------------- */

  const refreshCurrent = useCallback(async () => {
    if (page === 'logs') {
      setLogsBusy(true);
      try {
        await loadLogs();
      } finally {
        setLogsBusy(false);
      }
      return;
    }
    if (page === 'settings' || page === 'github' || page === 'start') return;
    if (!activeRepo) return;
    if (!gitReady) {
      notify('warning', 'Git 环境尚未就绪', gitEnv?.message || '请先完成 Git 安装并重新检测。');
      return;
    }
    if (page === 'worktrees') {
      await refreshRepo(activeRepo.id);
    } else if (page === 'branches') {
      const canReadBranches = activeRepo.loaded && !activeRepo.missing && !activeRepo.error;
      await Promise.all([
        refreshRepo(activeRepo.id),
        canReadBranches ? loadBranches(activeRepo.id) : Promise.resolve(null),
      ]);
    }
  }, [page, activeRepo, gitReady, gitEnv, refreshRepo, loadBranches, loadLogs, notify]);

  const handleCancelQueries = useCallback(async () => {
    try {
      const count = await call(window.gtm.repositories.cancelQueries());
      if (count > 0) notify('info', '已请求取消后台扫描', '正在结束当前 Git 查询，请稍候…');
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    }
  }, [notify]);

  const handleClearLogs = useCallback(async () => {
    if (clearingLogs) return;
    setClearingLogs(true);
    try {
      const list = await call(window.gtm.logs.clear());
      setLogs(list);
      setClearLogsOpen(false);
      notify('success', '操作日志已清空', '所有历史操作记录已从本地日志中移除。');
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    } finally {
      setClearingLogs(false);
    }
  }, [clearingLogs, notify]);

  const handleFailureLogs = useCallback(async () => {
    await loadLogs();
  }, [loadLogs]);

  /* --------------------------- keyboard shortcuts --------------------------- */

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (document.querySelector('.modal-backdrop') || document.querySelector('.ctx-menu')) return;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (modifier && key === 'k') {
        event.preventDefault();
        if (page === 'worktrees' || page === 'branches' || page === 'logs') {
          setSearchSignal((value) => value + 1);
        }
        return;
      }
      if (event.key === 'F5') {
        event.preventDefault();
        void refreshCurrent();
        return;
      }
      if (modifier && key === 'n') {
        if (page === 'worktrees') {
          event.preventDefault();
          handleOpenCreate();
        } else if (page === 'branches') {
          event.preventDefault();
          setBranchCreateSignal((value) => value + 1);
        }
        return;
      }
      if (modifier && !event.shiftKey && !event.altKey && ['1', '2', '3', '4', '5', '6'].includes(key)) {
        event.preventDefault();
        setPage(PAGE_ORDER[Number(key) - 1]);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [page, refreshCurrent, handleOpenCreate]);

  /* -------------------------------- derived -------------------------------- */

  const refreshingActive = Boolean(activeRepo && refreshing.has(activeRepo.id));
  const branchForActive = activeRepo && branchState.repoId === activeRepo.id ? branchState : null;
  const branchData = branchForActive?.data ?? null;
  const branchLoading = branchForActive ? branchForActive.loading : true;
  const branchError = branchForActive?.error ?? null;
  const topbarBusy = refreshingActive || (page === 'branches' && branchLoading && Boolean(activeRepo?.loaded));
  const branchReadInProgress = page === 'branches' && Boolean(activeRepo?.loaded) && !repoProblem && branchLoading;

  const repoMenuItems: ContextMenuItem[] = useMemo(() => {
    const repo = contextMenu?.repo;
    if (!repo) return [];
    return [
      { id: 'refresh', label: '刷新仓库', icon: RefreshCw, onSelect: () => void refreshRepo(repo.id) },
      {
        id: 'open',
        label: '打开仓库目录',
        icon: FolderOpen,
        disabled: repo.missing,
        hint: repo.missing ? '目录不可用' : undefined,
        onSelect: () => void handleOpenFolder(repo.path),
      },
      { id: 'copy', label: '复制路径', icon: Copy, onSelect: () => void handleCopy(repo.path, '仓库路径') },
      {
        id: 'remove',
        label: '移除仓库…',
        icon: Trash2,
        danger: true,
        separatorBefore: true,
        onSelect: () => setRemoveRepoConfirm(repo),
      },
    ];
  }, [contextMenu, refreshRepo, handleOpenFolder, handleCopy]);

  if (booting) return <BootScreen />;

  if (bootError) {
    return (
      <div className="boot-screen">
        <div className="boot-card boot-error-card">
          <span className="boot-error-icon">
            <AlertTriangle size={26} />
          </span>
          <h1>启动时遇到问题</h1>
          <p>{bootError.message}</p>
          {bootError.solution ? <span className="boot-note">{bootError.solution}</span> : null}
          <button type="button" className="btn btn-primary" onClick={() => void loadBootstrap()}>
            <RefreshCw size={15} /> 重试
          </button>
        </div>
      </div>
    );
  }

  if (!settings) return <BootScreen />;

  const eyebrow =
    page === 'start'
      ? '开始'
      : page === 'github'
        ? '云端项目'
        : page === 'worktrees'
      ? activeRepo
        ? `我的项目 / ${activeRepo.name}`
        : '开始使用'
      : page === 'branches'
        ? activeRepo
          ? `并行工作 / ${activeRepo.name}`
          : '并行工作'
        : page === 'logs'
          ? '操作记录'
          : '偏好设置';

  const canCreateWorktree = Boolean(activeRepo && activeRepo.loaded && !repoProblem && gitReady);
  const canCreateBranch = Boolean(activeRepo && activeRepo.loaded && !repoProblem && gitReady);
  return (
    <div className="app-shell">
      <div className="app-frame">
        <Sidebar
          repos={repos}
          activeRepoId={activeRepoId}
          page={page}
          logCount={logs.length}
          addingRepo={addingRepo}
          gitReady={gitReady}
          onSelectRepo={selectRepo}
          onAddRepo={() => void handleAddRepository()}
          onRepoContextMenu={(event, repo) => {
            event.preventDefault();
            setContextMenu({ x: event.clientX, y: event.clientY, repo });
          }}
          onNavigate={navigate}
        />

        <div className="main-column">
          <header className="topbar">
            <div className="topbar-heading">
              <div className="topbar-eyebrow">{eyebrow}</div>
              <div className="topbar-title-row">
                <h1>{PAGE_TITLES[page]}</h1>
                {page === 'worktrees' && activeRepo?.loaded && !repoProblem ? (
                  <span className="topbar-pill">{activeRepo.worktrees.length} 个工作区</span>
                ) : null}
              </div>
              <p className="topbar-subtitle">
                {page === 'worktrees' && activeRepo && !activeRepo.loaded ? '正在读取本地仓库…' : PAGE_SUBTITLES[page]}
              </p>
            </div>

            <div className="topbar-actions">
              {(page === 'worktrees' || page === 'branches' || page === 'logs') && repos.length > 0 ? (
                <label
                  className="topbar-project-switch"
                  title="切换本机项目"
                  onContextMenu={(event) => {
                    if (!activeRepo) return;
                    event.preventDefault();
                    setContextMenu({ x: event.clientX, y: event.clientY, repo: activeRepo });
                  }}
                >
                  <FolderOpen size={14} />
                  <select
                    value={activeRepoId ?? ''}
                    onChange={(event) => {
                      if (event.target.value) selectRepo(event.target.value);
                    }}
                    aria-label="切换本机项目"
                    data-testid="topbar-project-switch"
                  >
                    {repos.map((repo) => (
                      <option key={repo.id} value={repo.id}>{repo.name}</option>
                    ))}
                  </select>
                </label>
              ) : null}
              {page === 'worktrees' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary topbar-add-btn"
                    onClick={() => void handleAddRepository()}
                    disabled={addingRepo || !gitReady}
                    title={!gitReady ? 'Git 环境尚未就绪' : '打开本机项目文件夹'}
                    data-testid="topbar-add-repo"
                  >
                    {addingRepo ? <Loader2 size={15} className="spin" /> : <FolderPlus size={15} />}
                    <span className="btn-label-wide">打开项目</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-icon-label"
                    onClick={() => void refreshCurrent()}
                    disabled={!activeRepo || refreshingActive || branchLoading}
                    title="更新当前项目（F5）"
                    data-testid="topbar-refresh"
                  >
                    <RefreshCw size={15} className={refreshingActive ? 'spin' : ''} />
                    <span className="btn-label-wide">更新</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => handleOpenCreate()}
                    disabled={!canCreateWorktree || addingRepo}
                    title={!activeRepo ? '请先打开一个项目' : !gitReady ? 'Git 环境尚未就绪' : '新建工作区（Ctrl N）'}
                    data-testid="topbar-create-worktree"
                  >
                    <Plus size={16} /> 新建工作区
                  </button>
                </>
              ) : null}

              {page === 'branches' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-icon-label"
                    onClick={() => void refreshCurrent()}
                    disabled={!activeRepo || topbarBusy}
                    title="更新开发线和项目状态（F5）"
                    data-testid="topbar-refresh-branches"
                  >
                    <RefreshCw size={15} className={topbarBusy ? 'spin' : ''} />
                    <span className="btn-label-wide">更新</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setBranchCreateSignal((value) => value + 1)}
                    disabled={!canCreateBranch}
                    title={!activeRepo ? '请先打开一个项目' : '新建一条开发线（Ctrl N）'}
                    data-testid="topbar-create-branch"
                  >
                    <Plus size={16} /> 新建开发线
                  </button>
                </>
              ) : null}

              {page === 'logs' ? (
                <>
                  <button
                    type="button"
                    className="btn btn-secondary btn-icon-label"
                    onClick={() => void refreshCurrent()}
                    title="重新读取操作记录（F5）"
                    data-testid="topbar-refresh-logs"
                  >
                    <RefreshCw size={15} className={logsBusy ? 'spin' : ''} />
                    <span className="btn-label-wide">刷新</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost-danger"
                    onClick={() => setClearLogsOpen(true)}
                    disabled={logs.length === 0}
                    data-testid="topbar-clear-logs"
                  >
                    <Trash2 size={15} /> 清空记录
                  </button>
                </>
              ) : null}

              {page !== 'start' ? (
                <button
                  type="button"
                  className="icon-btn topbar-theme-btn"
                  onClick={() => setMaintenanceOpen(true)}
                  title="任务维护：未关联任务与待清理队列"
                  aria-label="打开任务维护"
                  data-testid="topbar-task-maintenance"
                >
                  <ListTodo size={17} />
                </button>
              ) : null}

              {page !== 'settings' ? (
                <button
                  type="button"
                  className="icon-btn topbar-theme-btn"
                  onClick={() => void handleQuickTheme()}
                  title={effectiveTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
                  aria-label={effectiveTheme === 'dark' ? '切换到浅色主题' : '切换到深色主题'}
                  data-testid="topbar-toggle-theme"
                >
                  {effectiveTheme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
                </button>
              ) : null}
            </div>
          </header>

          {!gitReady ? (
            <div className="git-banner" role="alert">
              <span className="git-banner-icon">
                <AlertTriangle size={18} />
              </span>
              <div className="git-banner-text">
                <strong>{gitEnv?.message || '未检测到可用的 Git 环境'}</strong>
                <span>{gitEnv?.solution || '请安装 Git 并检查 PATH 环境变量，然后重新检测。'}</span>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void handleRecheckEnv()}
                disabled={recheckingEnv}
                data-testid="recheck-env"
              >
                {recheckingEnv ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
                重新检测
              </button>
            </div>
          ) : null}

          {dataWarning ? (
            <div className="data-warning-banner" role="alert" data-testid="data-warning">
              <span className="data-warning-icon">
                <AlertTriangle size={18} />
              </span>
              <div className="data-warning-text">
                <strong>本地数据文件需要注意</strong>
                <span>{dataWarning}</span>
              </div>
              <button type="button" className="icon-btn" onClick={() => setDataWarning(null)} aria-label="关闭数据警告" title="关闭提示">
                <X size={16} />
              </button>
            </div>
          ) : null}

          <div className="content-area">
            {page === 'start' ? (
              <StartView
                repos={repos}
                activeRepoId={activeRepoId}
                gitReady={gitReady}
                onAddRepository={() => void handleAddRepository()}
                onOpenRepository={(id) => {
                  selectRepo(id);
                  navigate('worktrees');
                }}
                onOpenGithub={() => navigate('github')}
              />
            ) : null}
            {page === 'github' ? <GitHubView /> : null}
            {page === 'worktrees' ? (
              repoProblem && activeRepo ? (
                <RepositoryProblem
                  repo={activeRepo}
                  onRelocate={() => void handleRelocate(activeRepo.id)}
                  onRetry={() => void refreshRepo(activeRepo.id)}
                  onRemove={() => setRemoveRepoConfirm(activeRepo)}
                />
              ) : (
                <WorktreesView
                  repo={activeRepo}
                  gitReady={gitReady}
                  loading={refreshingActive}
                  onCreate={() => handleOpenCreate()}
                  onAddRepository={() => void handleAddRepository()}
                  onRefresh={() => {
                    if (activeRepo) void refreshRepo(activeRepo.id);
                  }}
                  onOpenFolder={handleOpenFolder}
                  onOpenTerminal={handleOpenTerminal}
                  onOpenEditor={handleOpenEditor}
                  onCopy={handleCopy}
                  onApplyRepository={applyRepository}
                  onRemoveWorktree={handleRemoveWorktree}
                  onPrune={handlePruneWorktrees}
                  onSwitchBranch={handleSwitchBranch}
                  searchSignal={searchSignal}
                />
              )
            ) : null}

            {page === 'branches' ? (
              !activeRepo ? (
                <NoRepoPage onAddRepository={() => void handleAddRepository()} gitReady={gitReady} />
              ) : repoProblem ? (
                <RepositoryProblem
                  repo={activeRepo}
                  onRelocate={() => void handleRelocate(activeRepo.id)}
                  onRetry={() => void refreshRepo(activeRepo.id)}
                  onRemove={() => setRemoveRepoConfirm(activeRepo)}
                />
              ) : !activeRepo.loaded ? (
                gitReady ? (
                  <LoadingPage label="正在读取仓库与分支信息…" />
                ) : (
                  <NoGitPage onRecheck={() => void handleRecheckEnv()} busy={recheckingEnv} message={gitEnv?.message} />
                )
              ) : (
                <BranchesView
                  repo={activeRepo}
                  data={branchData}
                  loading={branchLoading}
                  error={branchError}
                  settings={settings}
                  searchSignal={searchSignal}
                  createSignal={branchCreateSignal}
                  onReload={() => void loadBranches(activeRepo.id)}
                  onBranchesChanged={handleBranchesChanged}
                  onFailureLogs={handleFailureLogs}
                  onOpenCreate={(initial) => handleOpenCreate(initial)}
                  notify={notify}
                  onCopy={handleCopy}
                />
              )
            ) : null}

            {page === 'logs' ? <LogsView logs={logs} searchSignal={searchSignal} onCopy={handleCopy} /> : null}

            {page === 'settings' ? (
              <SettingsView
                settings={settings}
                dataDir={dataDir}
                onSave={handleSaveSettings}
                onReset={handleResetSettings}
                notify={notify}
              />
            ) : null}
          </div>
        </div>
      </div>

      <footer className="statusbar" aria-label="状态栏">
        <div className="statusbar-left">
          <span className={`status-git ${gitReady ? 'is-ok' : 'is-bad'}`} title={gitEnv?.executable}>
            <span className="status-dot" />
            {gitReady ? `Git ${gitEnv?.version ?? ''} 已就绪` : gitEnv?.available ? `Git ${gitEnv?.version ?? ''} 版本过低` : '未检测到 Git'}
          </span>
          <span className="status-sep" />
          {activeRepo ? (
            <span className="status-repo" title={activeRepo.path}>
              <FolderOpen size={13} />
              <span className="status-repo-name">{activeRepo.name}</span>
              <span className="status-repo-path">{activeRepo.path}</span>
            </span>
          ) : (
            <span className="status-repo">
              <FolderOpen size={13} />
              <span>尚未选择仓库</span>
            </span>
          )}
        </div>
        <div className="statusbar-right">
          {refreshing.size > 0 || branchReadInProgress ? (
            <span className="status-busy" data-testid="status-refreshing">
              <Loader2 size={13} className="spin" />
              {refreshing.size > 0
                ? `正在刷新当前仓库${refreshing.size > 1 ? `（${refreshing.size} 个后台任务）` : ''}…`
                : '正在读取分支列表…'}
              <button type="button" className="status-cancel" onClick={() => void handleCancelQueries()} data-testid="status-cancel">
                取消
              </button>
            </span>
          ) : busyLabel ? (
            <span className="status-busy">
              <Loader2 size={13} className="spin" /> {busyLabel}
            </span>
          ) : (
            <span className="status-idle">就绪</span>
          )}
          <span className="status-sep" />
          <span className="status-local">
            <Lock size={12} /> 本地模式 · 数据仅保存在此设备
          </span>
        </div>
      </footer>

      {contextMenu ? (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={repoMenuItems}
          onClose={() => setContextMenu(null)}
          ariaLabel={`${contextMenu.repo.name} 的仓库操作菜单`}
        />
      ) : null}

      {removeRepoConfirm ? (
        <ConfirmDialog
          title="移除仓库？"
          eyebrow={removeRepoConfirm.name}
          icon={Trash2}
          tone="warning"
          confirmLabel={removingRepo ? '正在移除…' : '移除仓库'}
          busy={removingRepo}
          onClose={() => {
            if (!removingRepo) setRemoveRepoConfirm(null);
          }}
          onConfirm={() => void handleRemoveRepo()}
        >
          <p className="confirm-lead">
            只会把 <strong>{removeRepoConfirm.name}</strong> 从 GitTree 的仓库列表中移除。不会删除磁盘上的任何文件、提交或 Worktree。
          </p>
          <code className="confirm-path-block">{removeRepoConfirm.path}</code>
          <AlertBox tone="info">
            <div>之后可以随时通过“添加仓库”重新导入同一个目录，Worktree 和分支都会保持原样。</div>
          </AlertBox>
        </ConfirmDialog>
      ) : null}

      {clearLogsOpen ? (
        <ConfirmDialog
          title="清空操作日志？"
          eyebrow="操作日志"
          icon={Trash2}
          tone="warning"
          confirmLabel={clearingLogs ? '正在清空…' : '清空全部日志'}
          busy={clearingLogs}
          onClose={() => {
            if (!clearingLogs) setClearLogsOpen(false);
          }}
          onConfirm={() => void handleClearLogs()}
        >
          <p className="confirm-lead">
            将删除本地保存的 <strong>{logs.length}</strong> 条操作日志，包括 Git 命令与输出。此操作无法撤销。
          </p>
          <p className="confirm-note">不会影响任何仓库、Worktree、分支或实际文件，之后的 Git 操作仍会继续记录。</p>
        </ConfirmDialog>
      ) : null}

      {createDialog && activeRepo && activeRepo.id === createDialog.repoId ? (
        <CreateWorktreeModal
          repo={activeRepo}
          settings={settings}
          initial={createDialog.initial}
          platform={platform}
          onClose={() => setCreateDialog(null)}
          onSubmit={handleCreateWorktree}
          onPreview={handleWorktreePreview}
          onFailure={handleFailureLogs}
        />
      ) : null}

      {maintenanceOpen ? <TaskMaintenanceModal onClose={() => setMaintenanceOpen(false)} /> : null}

      <ToastViewport toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
