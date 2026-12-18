import { useEffect, useState } from 'react';
import { AlertTriangle, GitBranch, Loader2, RefreshCw } from 'lucide-react';
import type {
  AppErrorInfo,
  GitHubSyncAction,
  GitHubSyncPreview,
  GitHubSyncPreferences,
  GitHubSyncRepositoryAnalysis,
  GitHubSyncResult,
  GitHubSyncWorktreeAnalysis,
} from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import { AlertBox, Modal } from './Modal';

function suggestion(analysis: GitHubSyncWorktreeAnalysis): string {
  if (analysis.error) return '无法读取状态，请检查本地仓库路径。';
  if (analysis.mergeInProgress) return '当前有未完成的合并，请解决冲突后提交，或中止合并。';
  if (analysis.dirtyCount > 0) return '存在未提交修改；Pull / Merge 前需要先提交、暂存或清理。';
  if (!analysis.upstream) return '尚未设置上游分支；Push 时可建立上游跟踪。';
  if (analysis.ahead > 0 && analysis.behind > 0) return '本地与上游已分叉：建议先 Merge 上游，再 Push。';
  if (analysis.behind > 0) return '上游有新提交：建议先 Pull。';
  if (analysis.ahead > 0) return '存在本地新提交：建议 Push。';
  return '本地与上游一致。';
}

function riskLabel(risk: GitHubSyncPreview['risk']): string {
  return risk === 'high' ? '高风险' : risk === 'medium' ? '中等风险' : '低风险';
}

export function GitHubSyncModal({
  fullName,
  onClose,
  onSynced,
}: {
  fullName: string;
  onClose: () => void;
  onSynced?: () => Promise<void> | void;
}) {
  const [analyses, setAnalyses] = useState<GitHubSyncRepositoryAnalysis[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [preview, setPreview] = useState<GitHubSyncPreview | null>(null);
  const [previewForce, setPreviewForce] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [executing, setExecuting] = useState(false);
  const [result, setResult] = useState<GitHubSyncResult | null>(null);
  const [highRiskAck, setHighRiskAck] = useState(false);
  const [preferences, setPreferences] = useState<GitHubSyncPreferences | null>(null);
  const [preferenceSaving, setPreferenceSaving] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [analysis, prefs] = await Promise.all([
        call(window.gtm.github.syncAnalysis(fullName)),
        call(window.gtm.github.syncPreferences()),
      ]);
      setAnalyses(analysis);
      setPreferences(prefs);
    } catch (loadError) {
      setError(toErrorInfo(loadError));
    } finally {
      setLoading(false);
    }
  };

  const updateAutoFetch = async (enabled: boolean) => {
    if (!preferences || preferenceSaving) return;
    setPreferenceSaving(true);
    setError(null);
    try {
      setPreferences(await call(window.gtm.github.setSyncPreferences(enabled)));
    } catch (preferenceError) {
      setError(toErrorInfo(preferenceError));
    } finally {
      setPreferenceSaving(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fullName]);

  const openPreview = async (
    repositoryId: string,
    worktreePath: string,
    action: GitHubSyncAction,
    forceWithLease = false,
  ) => {
    const key = `${repositoryId}:${worktreePath}:${action}:${forceWithLease ? 'force' : 'normal'}`;
    setBusyKey(key);
    setError(null);
    setResult(null);
    try {
      const next = await call(window.gtm.github.previewSync(fullName, repositoryId, worktreePath, action, { forceWithLease }));
      setPreview(next);
      setPreviewForce(forceWithLease);
      setHighRiskAck(false);
    } catch (previewError) {
      setError(toErrorInfo(previewError));
    } finally {
      setBusyKey(null);
    }
  };

  const execute = async () => {
    if (!preview || executing || !preview.canExecute) return;
    if (preview.risk === 'high' && !highRiskAck) return;
    setExecuting(true);
    setError(null);
    try {
      const next = await call(window.gtm.github.executeSync(fullName, preview.confirmationId));
      setResult(next);
      setPreview(null);
      await load();
      await onSynced?.();
    } catch (executeError) {
      setError(toErrorInfo(executeError));
      setPreview(null);
      await load();
    } finally {
      setExecuting(false);
    }
  };

  return (
    <Modal
      title="同步管理"
      eyebrow={`${fullName} · 所有操作均需先预览并明确确认`}
      icon={GitBranch}
      size="lg"
      onClose={() => {
        if (!executing) onClose();
      }}
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={executing}>
          关闭
        </button>
      }
    >
      <div className="gh-sync-modal" data-testid="github-sync-modal">
        <div className="gh-sync-top">
          <p className="gh-token-hint">
            同步操作只在用户明确确认后执行，不会自动 Pull / Push / Merge。当前页面读取的是本机 Git 状态；执行前会再次校验状态，状态变化后确认会失效。
          </p>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()} disabled={loading || executing}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} /> 重新检查
          </button>
        </div>
        <label className="gh-sync-auto">
          <input
            type="checkbox"
            checked={preferences?.autoFetchEnabled ?? false}
            disabled={!preferences || preferenceSaving || executing}
            onChange={(event) => void updateAutoFetch(event.target.checked)}
          />
          <span>
            <strong>后台自动 Fetch</strong>
            <small>每 5 分钟只执行 git fetch --prune，更新远程跟踪引用；不会自动 Pull、Push 或 Merge。默认关闭。</small>
          </span>
        </label>
        {error ? (
          <AlertBox tone="error" title="同步操作失败">
            <div>{error.message}</div>
            {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
            {error.solution ? <div className="alert-solution">{error.solution}</div> : null}
          </AlertBox>
        ) : null}
        {result ? (
          <AlertBox tone={result.ok ? 'info' : 'warning'} title={result.message}>
            {result.conflictFiles.length > 0 ? (
              <div>冲突文件：{result.conflictFiles.join('、')}</div>
            ) : null}
            {result.output ? <pre className="gh-sync-output">{result.output}</pre> : null}
          </AlertBox>
        ) : null}

        {preview ? (
          <div className="gh-sync-preview" data-testid="github-sync-preview">
            <div className="gh-sync-preview-head">
              <div>
                <span className="eyebrow">PREVIEW · {preview.repositoryName}</span>
                <h3>{preview.title}</h3>
              </div>
              <span className={`gh-risk-badge gh-risk-${preview.risk}`}>{riskLabel(preview.risk)}</span>
            </div>
            <p className="gh-sync-summary">{preview.summary}</p>
            <dl className="gh-node-info">
              <div className="gh-info-row"><dt>分支</dt><dd><code>{preview.branch ?? '游离 HEAD'}</code></dd></div>
              <div className="gh-info-row"><dt>Worktree</dt><dd>{preview.worktreePath}</dd></div>
              <div className="gh-info-row"><dt>位置</dt><dd>领先 {preview.ahead} · 落后 {preview.behind} · 未提交 {preview.dirtyCount}</dd></div>
              <div className="gh-info-row"><dt>命令</dt><dd><code>{preview.command}</code></dd></div>
              <div className="gh-info-row"><dt>影响</dt><dd>{preview.impact.join(' ')}</dd></div>
              <div className="gh-info-row"><dt>可恢复性</dt><dd>{preview.recoverable ? '在谨慎操作下可恢复；仍建议确认本地与远程备份' : '高风险：可能改写远程历史，恢复需要手动处理'}</dd></div>
            </dl>
            {preview.warnings.length > 0 ? (
              <div className="gh-sync-warnings">
                {preview.warnings.map((warning) => <div key={warning}>• {warning}</div>)}
              </div>
            ) : null}
            {preview.blockingReasons.length > 0 ? (
              <AlertBox tone="warning" title="当前不能执行">
                <div>{preview.blockingReasons.join('；')}</div>
              </AlertBox>
            ) : null}
            {preview.risk === 'high' ? (
              <label className="gh-sync-force-ack">
                <input type="checkbox" checked={highRiskAck} onChange={(event) => setHighRiskAck(event.target.checked)} />
                <span>我确认已理解该操作可能覆盖远程提交，并愿意承担恢复成本。</span>
              </label>
            ) : null}
            <div className="gh-sync-preview-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setPreview(null)} disabled={executing}>取消预览</button>
              {preview.action === 'push' && !previewForce ? (
                <button
                  type="button"
                  className="btn btn-ghost-danger"
                  onClick={() => void openPreview(preview.repositoryId, preview.worktreePath, 'push', true)}
                  disabled={executing || Boolean(busyKey)}
                >
                  改用 force-with-lease 评估
                </button>
              ) : null}
              <button
                type="button"
                className={`btn ${preview.risk === 'high' ? 'btn-danger' : 'btn-primary'}`}
                onClick={() => void execute()}
                disabled={executing || !preview.canExecute || (preview.risk === 'high' && !highRiskAck)}
                data-testid="github-sync-execute"
              >
                {executing ? <Loader2 size={14} className="spin" /> : <AlertTriangle size={14} />}
                {executing ? '正在执行…' : '确认执行'}
              </button>
            </div>
          </div>
        ) : null}

        {loading ? (
          <div className="gh-browse-loading"><Loader2 size={18} className="spin" /> 正在分析本地 Worktree…</div>
        ) : analyses.length === 0 ? (
          <div className="gh-empty-inline">尚未关联本地仓库；请先在“关联的本地仓库”中管理关联。</div>
        ) : (
          <div className="gh-sync-list">
            {analyses.map((repository) => (
              <section className="gh-sync-repo" key={repository.repositoryId}>
                <div className="gh-sync-repo-head">
                  <strong>{repository.repositoryName}</strong>
                  <span>{repository.repositoryPath}</span>
                </div>
                {repository.worktrees.map((worktree) => {
                  const keyBase = `${repository.repositoryId}:${worktree.worktreePath}`;
                  return (
                    <div className="gh-sync-worktree" key={worktree.worktreePath}>
                      <div className="gh-sync-worktree-text">
                        <div className="gh-sync-branch">
                          <code>{worktree.branch ?? '游离 HEAD'}</code>
                          {worktree.mergeInProgress ? <span className="badge badge-amber">合并进行中</span> : null}
                          {worktree.dirtyCount > 0 ? <span className="badge badge-amber">未提交 {worktree.dirtyCount}</span> : null}
                        </div>
                        <div className="gh-sync-meta">
                          {worktree.upstream ? `上游 ${worktree.upstream} · 领先 ${worktree.ahead} · 落后 ${worktree.behind}` : '未设置上游'}
                          {worktree.conflictFiles.length > 0 ? ` · 冲突 ${worktree.conflictFiles.length}` : ''}
                        </div>
                        <div className="gh-sync-meta gh-sync-path" title={worktree.worktreePath}>{worktree.worktreePath}</div>
                        <div className="gh-sync-suggestion">{worktree.error || suggestion(worktree)}</div>
                        {worktree.conflictFiles.length > 0 ? (
                          <div className="gh-sync-conflicts">
                            冲突文件：{worktree.conflictFiles.join('、')}
                          </div>
                        ) : null}
                      </div>
                      <div className="gh-sync-actions">
                        {(['pull', 'push', 'merge', 'fetch'] as GitHubSyncAction[]).map((action) => (
                          <button
                            key={action}
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={Boolean(busyKey) || executing || Boolean(worktree.error)}
                            onClick={() => void openPreview(repository.repositoryId, worktree.worktreePath, action)}
                          >
                            {busyKey === `${keyBase}:${action}:normal` ? <Loader2 size={13} className="spin" /> : null}
                            {action === 'pull' ? 'Pull' : action === 'push' ? 'Push' : action === 'merge' ? 'Merge' : 'Fetch'}
                          </button>
                        ))}
                        {worktree.mergeInProgress ? (
                          <button
                            type="button"
                            className="btn btn-ghost-danger btn-sm"
                            disabled={Boolean(busyKey) || executing}
                            onClick={() => void openPreview(repository.repositoryId, worktree.worktreePath, 'abort-merge')}
                          >
                            中止合并
                          </button>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </section>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
