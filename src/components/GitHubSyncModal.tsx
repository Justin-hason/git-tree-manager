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
  if (analysis.error) return '读不到这个工作区的状态，请检查文件夹还在不在。';
  if (analysis.mergeInProgress) return '这里有一次合并还没完成：先解决冲突，或者取消这次合并。';
  if (analysis.dirtyCount > 0) return '还有改动没有保存到版本；先保存或暂存，再获取或合并更新。';
  if (!analysis.upstream) return '还没有和云端对应；上传时会自动建立对应关系。';
  if (analysis.ahead > 0 && analysis.behind > 0) return '本机和云端都有新内容：建议先合并云端改动，再上传。';
  if (analysis.behind > 0) return '云端有新内容：建议先获取更新。';
  if (analysis.ahead > 0) return '本机有新改动：可以上传。';
  return '本机和云端一致。';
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
      title="获取与上传更新"
      eyebrow={`${fullName} · 先看会发生什么，再确认`}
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
            这些操作只在你明确点击后执行，不会自动获取、上传或合并。下面看到的是本机现在的状态；执行前会再检查一次，情况变了就需要重新确认。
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
            <strong>后台自动检查云端更新</strong>
            <small>每 5 分钟只看一眼云端有没有新内容，不会自动获取更新、上传改动或合并。默认关闭。</small>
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
                <span className="eyebrow">执行前预览 · {preview.repositoryName}</span>
                <h3>{preview.title}</h3>
              </div>
              <span className={`gh-risk-badge gh-risk-${preview.risk}`}>{riskLabel(preview.risk)}</span>
            </div>
            <p className="gh-sync-summary">{preview.summary}</p>
            <dl className="gh-node-info">
              <div className="gh-info-row"><dt>开发线</dt><dd><code>{preview.branch ?? '还没有选开发线'}</code></dd></div>
              <div className="gh-info-row"><dt>工作区</dt><dd>{preview.worktreePath}</dd></div>
              <div className="gh-info-row"><dt>现在的位置</dt><dd>本机有 {preview.ahead} 个改动没上传 · 云端有 {preview.behind} 个改动没拿到 · 还有 {preview.dirtyCount} 项没保存到版本</dd></div>
              <div className="gh-info-row"><dt>具体操作</dt><dd><code>{preview.command}</code></dd></div>
              <div className="gh-info-row"><dt>会发生什么</dt><dd>{preview.impact.join(' ')}</dd></div>
              <div className="gh-info-row"><dt>还能恢复吗</dt><dd>{preview.recoverable ? '在谨慎操作下可以恢复；仍建议确认本机和云端都有备份' : '高风险：可能覆盖云端内容，恢复需要手动处理'}</dd></div>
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
                <span>我明白这会用本机内容覆盖云端已有的内容，并愿意自己处理恢复。</span>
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
                  用本机内容覆盖云端（危险）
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
                {executing ? '正在执行…' : '确认，就这样做'}
              </button>
            </div>
          </div>
        ) : null}

        {loading ? (
          <div className="gh-browse-loading"><Loader2 size={18} className="spin" /> 正在看看本机项目现在的情况…</div>
        ) : analyses.length === 0 ? (
          <div className="gh-empty-inline">还没有找到本机副本；请先在上面“这个项目的本机副本”里选择。</div>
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
                          <code>{worktree.branch ?? '还没选开发线'}</code>
                          {worktree.mergeInProgress ? <span className="badge badge-amber">合并还没完成</span> : null}
                          {worktree.dirtyCount > 0 ? <span className="badge badge-amber">没保存 {worktree.dirtyCount} 项</span> : null}
                        </div>
                        <div className="gh-sync-meta">
                          {worktree.upstream ? `对应云端 ${worktree.upstream} · 本机多 ${worktree.ahead} · 云端多 ${worktree.behind}` : '还没有对应云端'}
                          {worktree.conflictFiles.length > 0 ? ` · 有 ${worktree.conflictFiles.length} 个冲突` : ''}
                        </div>
                        <div className="gh-sync-meta gh-sync-path" title={worktree.worktreePath}>{worktree.worktreePath}</div>
                        <div className="gh-sync-suggestion">{worktree.error || suggestion(worktree)}</div>
                        {worktree.conflictFiles.length > 0 ? (
                          <div className="gh-sync-conflicts">
                            有冲突的文件：{worktree.conflictFiles.join('、')}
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
                            {action === 'pull' ? '获取更新' : action === 'push' ? '上传改动' : action === 'merge' ? '合并云端' : '检查云端'}
                          </button>
                        ))}
                        {worktree.mergeInProgress ? (
                          <button
                            type="button"
                            className="btn btn-ghost-danger btn-sm"
                            disabled={Boolean(busyKey) || executing}
                            onClick={() => void openPreview(repository.repositoryId, worktree.worktreePath, 'abort-merge')}
                          >
                            取消合并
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
