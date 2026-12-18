import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Unlink } from 'lucide-react';
import type {
  AppErrorInfo,
  OrphanTaskInfo,
  TaskCleanupItem,
  TaskTargetOption,
} from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import { relativeTime } from '../lib/format';
import { AlertBox, ConfirmDialog, Modal } from './Modal';

const STATUS_LABELS: Record<string, string> = {
  todo: '待办',
  'in-progress': '进行中',
  review: '待审查',
  completed: '已完成',
};

export function TaskMaintenanceModal({ onClose }: { onClose: () => void }) {
  const [orphans, setOrphans] = useState<OrphanTaskInfo[]>([]);
  const [targets, setTargets] = useState<TaskTargetOption[]>([]);
  const [queue, setQueue] = useState<TaskCleanupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selection, setSelection] = useState<Record<string, string>>({});
  const [deleteTarget, setDeleteTarget] = useState<OrphanTaskInfo | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [orphanList, targetList, cleanupList] = await Promise.all([
        call(window.gtm.tasks.listOrphans()),
        call(window.gtm.tasks.listTargets()),
        call(window.gtm.tasks.cleanupQueue()),
      ]);
      setOrphans(orphanList);
      setTargets(targetList);
      setQueue(cleanupList);
    } catch (loadError) {
      setError(toErrorInfo(loadError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reassign = async (taskId: string) => {
    const raw = selection[taskId];
    if (!raw) return;
    const [repoId, worktreeId] = JSON.parse(raw) as [string, string];
    setBusyId(taskId);
    setError(null);
    setNotice(null);
    try {
      const updated = await call(window.gtm.tasks.reassign(taskId, repoId, worktreeId));
      setNotice(`任务“${updated.title}”已重新关联。`);
      setSelection((previous) => {
        const next = { ...previous };
        delete next[taskId];
        return next;
      });
      await load();
    } catch (reassignError) {
      setError(toErrorInfo(reassignError));
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    setNotice(null);
    try {
      await call(window.gtm.tasks.remove(deleteTarget.task.id));
      setDeleteTarget(null);
      setNotice(`已删除未关联任务“${deleteTarget.task.title}”。`);
      await load();
    } catch (deleteError) {
      setError(toErrorInfo(deleteError));
    } finally {
      setDeleting(false);
    }
  };

  const retryCleanup = async () => {
    setRetrying(true);
    setError(null);
    setNotice(null);
    try {
      const result = await call(window.gtm.tasks.retryCleanup());
      setNotice(result.processed > 0 ? `已完成 ${result.processed} 项待清理任务。` : '当前没有待清理任务。');
      await load();
    } catch (retryError) {
      setError(toErrorInfo(retryError));
    } finally {
      setRetrying(false);
    }
  };

  return (
    <Modal
      title="任务维护"
      eyebrow="未关联任务与待清理队列"
      icon={Unlink}
      size="lg"
      busy={deleting || retrying}
      onClose={onClose}
      footer={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          关闭
        </button>
      }
    >
      <div className="task-maintenance" data-testid="task-maintenance">
        {error ? (
          <AlertBox tone="error" title="任务维护失败">
            <div>{error.message}</div>
            {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
          </AlertBox>
        ) : null}
        {notice ? <AlertBox tone="success" title={notice} /> : null}

        <div className="maintenance-section">
          <div className="section-heading">
            <span>待清理的任务</span>
            <span className="section-count">{queue.length} 项</span>
          </div>
          {loading ? (
            <div className="muted-block task-loading">
              <Loader2 size={14} className="spin" /> 正在读取维护信息…
            </div>
          ) : queue.length === 0 ? (
            <div className="muted-block">没有待清理的任务。</div>
          ) : (
            <>
              <div className="maintenance-list">
                {queue.map((item) => (
                  <div className="maintenance-item" key={`${item.repoId}:${item.worktreeId}`}>
                    <div>
                      <strong>{item.worktreeId}</strong>
                      <span className="maintenance-meta">
                        仓库 {item.repoId} · 已尝试 {item.attempts} 次 · {relativeTime(item.createdAt)}
                      </span>
                      {item.lastError ? <span className="maintenance-error">{item.lastError}</span> : null}
                    </div>
                  </div>
                ))}
              </div>
              <div className="maintenance-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void retryCleanup()}
                  disabled={retrying}
                  data-testid="task-cleanup-retry"
                >
                  {retrying ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                  立即重试
                </button>
              </div>
            </>
          )}
        </div>

        <div className="maintenance-section">
          <div className="section-heading">
            <span>未关联任务</span>
            <span className="section-count">{orphans.length} 项</span>
          </div>
          {!loading && targets.length === 0 ? (
            <div className="muted-block">当前没有可用的目标 Worktree；请先刷新仓库，再重新关联孤立任务。</div>
          ) : null}
          {loading ? null : orphans.length === 0 ? (
            <div className="muted-block">没有未关联任务。</div>
          ) : (
            <div className="maintenance-list">
              {orphans.map(({ task, binding }) => {
                const selected = selection[task.id] ?? '';
                return (
                  <div className="maintenance-item maintenance-orphan" key={task.id} data-testid="orphan-task">
                    <div className="maintenance-orphan-head">
                      <div>
                        <strong>{task.title}</strong>
                        <span className="maintenance-meta">
                          {STATUS_LABELS[task.status]} · 更新于 {relativeTime(task.updatedAt)}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost-danger btn-sm"
                        onClick={() => setDeleteTarget({ task, binding })}
                      >
                        删除任务
                      </button>
                    </div>
                    {task.description ? <p className="maintenance-description">{task.description}</p> : null}
                    <div className="maintenance-meta">
                      {binding
                        ? `原归属：${binding.branch || '分离 HEAD'} · ${binding.path}`
                        : '没有可用的 Worktree 原归属信息，请手动选择目标。'}
                    </div>
                    <div className="maintenance-reassign">
                      <select
                        aria-label={`重新关联任务：${task.title}`}
                        value={selected}
                        onChange={(event) =>
                          setSelection((previous) => ({ ...previous, [task.id]: event.target.value }))
                        }
                        disabled={busyId === task.id || targets.length === 0}
                      >
                        <option value="">选择目标 Worktree…</option>
                        {targets.map((target) => (
                          <option
                            key={`${target.repoId}:${target.worktreeId}`}
                            value={JSON.stringify([target.repoId, target.worktreeId])}
                          >
                            {target.repoName} / {target.worktreeName} ({target.branch || '分离 HEAD'})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => void reassign(task.id)}
                        disabled={!selected || busyId === task.id}
                      >
                        {busyId === task.id ? <Loader2 size={14} className="spin" /> : null}
                        重新关联
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {deleteTarget ? (
          <ConfirmDialog
            title="删除未关联任务"
            eyebrow={deleteTarget.task.title}
            tone="danger"
            danger
            confirmLabel={deleting ? '正在删除…' : '删除任务'}
            busy={deleting}
            onClose={() => {
              if (!deleting) setDeleteTarget(null);
            }}
            onConfirm={() => void confirmDelete()}
          >
            <p className="confirm-lead">删除后无法恢复；该任务只保存在 GitTree 本地数据文件中。</p>
          </ConfirmDialog>
        ) : null}
      </div>
    </Modal>
  );
}
