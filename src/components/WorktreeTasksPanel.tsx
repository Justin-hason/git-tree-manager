import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Clock3, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import {
  WORKTREE_TASK_STATUSES,
  type AppErrorInfo,
  type WorktreeTask,
  type WorktreeTaskStatus,
} from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import { relativeTime } from '../lib/format';
import { AlertBox, ConfirmDialog } from './Modal';

const STATUS_LABELS: Record<WorktreeTaskStatus, string> = {
  todo: '待办',
  'in-progress': '进行中',
  review: '待审查',
  completed: '已完成',
};

interface WorktreeTasksPanelProps {
  repoId: string;
  worktreeId: string;
  disabled?: boolean;
}

export function WorktreeTasksPanel({ repoId, worktreeId, disabled = false }: WorktreeTasksPanelProps) {
  const [tasks, setTasks] = useState<WorktreeTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<AppErrorInfo | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<WorktreeTaskStatus>('todo');
  const [creating, setCreating] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorktreeTask | null>(null);
  const [deleting, setDeleting] = useState(false);
  const loadSeq = useRef(0);

  const loadTasks = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const list = await call(window.gtm.tasks.list(worktreeId));
      if (seq === loadSeq.current) setTasks(list);
    } catch (loadError) {
      if (seq === loadSeq.current) setError(toErrorInfo(loadError));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [worktreeId]);

  useEffect(() => {
    setTasks([]);
    setExpandedId(null);
    setEditingId(null);
    setDeleteTarget(null);
    setTitle('');
    setDescription('');
    setStatus('todo');
    void loadTasks();
  }, [loadTasks]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError({ code: 'INVALID_TASK_TITLE', message: '请输入任务标题。' });
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const task = await call(
        window.gtm.tasks.create({ repoId, worktreeId, title: cleanTitle, description, status }),
      );
      setTasks((previous) => [...previous, task]);
      setTitle('');
      setDescription('');
      setStatus('todo');
    } catch (createError) {
      setError(toErrorInfo(createError));
    } finally {
      setCreating(false);
    }
  };

  const updateTaskInList = (updated: WorktreeTask) => {
    setTasks((previous) => previous.map((task) => (task.id === updated.id ? updated : task)));
  };

  const handleStatusChange = async (task: WorktreeTask, nextStatus: WorktreeTaskStatus) => {
    setBusyId(task.id);
    setError(null);
    try {
      updateTaskInList(await call(window.gtm.tasks.updateStatus(task.id, nextStatus)));
    } catch (statusError) {
      setError(toErrorInfo(statusError));
    } finally {
      setBusyId(null);
    }
  };

  const openTask = async (task: WorktreeTask) => {
    if (expandedId === task.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(task.id);
    setEditingId(null);
    setError(null);
    try {
      updateTaskInList(await call(window.gtm.tasks.markOpened(task.id)));
    } catch (openError) {
      setError(toErrorInfo(openError));
    }
  };

  const startEdit = (task: WorktreeTask) => {
    setEditingId(task.id);
    setExpandedId(task.id);
    setEditTitle(task.title);
    setEditDescription(task.description);
    setError(null);
  };

  const saveEdit = async (event: FormEvent, task: WorktreeTask) => {
    event.preventDefault();
    const cleanTitle = editTitle.trim();
    if (!cleanTitle) {
      setError({ code: 'INVALID_TASK_TITLE', message: '请输入任务标题。' });
      return;
    }
    setBusyId(task.id);
    setError(null);
    try {
      const updated = await call(
        window.gtm.tasks.update(task.id, { title: cleanTitle, description: editDescription }),
      );
      updateTaskInList(updated);
      setEditingId(null);
    } catch (editError) {
      setError(toErrorInfo(editError));
    } finally {
      setBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await call(window.gtm.tasks.remove(deleteTarget.id));
      setTasks((previous) => previous.filter((task) => task.id !== deleteTarget.id));
      if (expandedId === deleteTarget.id) setExpandedId(null);
      if (editingId === deleteTarget.id) setEditingId(null);
      setDeleteTarget(null);
    } catch (deleteError) {
      setError(toErrorInfo(deleteError));
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="detail-section task-section" data-testid="worktree-tasks" aria-label="Worktree 任务">
      <div className="section-heading">
        <span>任务</span>
        <span className="section-count">{loading ? '加载中…' : `${tasks.length} 项`}</span>
      </div>

      {error ? (
        <AlertBox tone="error" title="任务操作失败">
          <div>{error.message}</div>
          {error.detail ? <div className="alert-detail">{error.detail}</div> : null}
        </AlertBox>
      ) : null}

      {disabled ? (
        <div className="muted-block">当前 Worktree 不可用，暂时不能新增任务。</div>
      ) : (
        <form className="task-form" onSubmit={handleCreate}>
          <label className="sr-only" htmlFor={`task-title-${worktreeId}`}>
            新任务标题
          </label>
          <input
            id={`task-title-${worktreeId}`}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="添加任务标题（1～100 字符）"
            maxLength={200}
            disabled={creating}
            spellCheck={false}
          />
          <label className="sr-only" htmlFor={`task-description-${worktreeId}`}>
            新任务描述
          </label>
          <textarea
            id={`task-description-${worktreeId}`}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="任务描述（可选，最多 2000 字符）"
            rows={2}
            maxLength={2000}
            disabled={creating}
          />
          <div className="task-form-actions">
            <select
              aria-label="新任务状态"
              value={status}
              onChange={(event) => setStatus(event.target.value as WorktreeTaskStatus)}
              disabled={creating}
            >
              {WORKTREE_TASK_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {STATUS_LABELS[item]}
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={creating || !title.trim()}
              data-testid="task-add-submit"
            >
              {creating ? <Loader2 size={14} className="spin" /> : <Plus size={14} />}
              添加任务
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="muted-block task-loading">
          <Loader2 size={14} className="spin" /> 正在加载任务…
        </div>
      ) : tasks.length === 0 ? (
        <div className="muted-block">这个 Worktree 还没有任务。添加一项开始跟踪工作。</div>
      ) : (
        <div className="task-list" role="list" aria-label="任务列表">
          {tasks.map((task) => {
            const expanded = expandedId === task.id;
            const editing = editingId === task.id;
            return (
              <div className={`task-item ${expanded ? 'is-expanded' : ''}`} key={task.id} role="listitem">
                <div className="task-item-main">
                  <button
                    type="button"
                    className="task-title-btn"
                    onClick={() => void openTask(task)}
                    aria-expanded={expanded}
                    data-testid="task-title"
                  >
                    <span className={`task-status-dot status-${task.status}`} aria-hidden="true" />
                    <span className="task-title-text">{task.title}</span>
                  </button>
                  <span className={`badge task-status-badge status-${task.status}`}>{STATUS_LABELS[task.status]}</span>
                  <span className="task-updated">
                    <Clock3 size={12} /> {relativeTime(task.updatedAt)}
                  </span>
                  <div className="task-item-actions">
                    <select
                      aria-label={`任务状态：${task.title}`}
                      value={task.status}
                      onChange={(event) => void handleStatusChange(task, event.target.value as WorktreeTaskStatus)}
                      disabled={busyId === task.id}
                    >
                      {WORKTREE_TASK_STATUSES.map((item) => (
                        <option key={item} value={item}>
                          {STATUS_LABELS[item]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="inline-icon-btn"
                      onClick={() => startEdit(task)}
                      title="编辑任务"
                      aria-label={`编辑任务：${task.title}`}
                      disabled={busyId === task.id}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="inline-icon-btn danger-icon-btn"
                      onClick={() => setDeleteTarget(task)}
                      title="删除任务"
                      aria-label={`删除任务：${task.title}`}
                      disabled={busyId === task.id}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                {expanded ? (
                  editing ? (
                    <form className="task-edit-form" onSubmit={(event) => void saveEdit(event, task)}>
                      <label className="sr-only" htmlFor={`task-edit-title-${task.id}`}>
                        编辑任务标题
                      </label>
                      <input
                        id={`task-edit-title-${task.id}`}
                        value={editTitle}
                        onChange={(event) => setEditTitle(event.target.value)}
                        maxLength={200}
                        disabled={busyId === task.id}
                        spellCheck={false}
                      />
                      <label className="sr-only" htmlFor={`task-edit-description-${task.id}`}>
                        编辑任务描述
                      </label>
                      <textarea
                        id={`task-edit-description-${task.id}`}
                        value={editDescription}
                        onChange={(event) => setEditDescription(event.target.value)}
                        rows={3}
                        maxLength={2000}
                        disabled={busyId === task.id}
                      />
                      <div className="task-form-actions">
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setEditingId(null)}
                          disabled={busyId === task.id}
                        >
                          <X size={13} /> 取消
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm" disabled={busyId === task.id}>
                          <Check size={13} /> 保存
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="task-detail">
                      <p>{task.description || '暂无描述。'}</p>
                      <div className="task-timestamps">
                        <span>创建于 {relativeTime(task.createdAt)}</span>
                        <span>更新于 {relativeTime(task.updatedAt)}</span>
                        <span>
                          {task.lastOpenedAt ? `最近打开 ${relativeTime(task.lastOpenedAt)}` : '尚未打开'}
                        </span>
                      </div>
                    </div>
                  )
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {deleteTarget ? (
        <ConfirmDialog
          title="删除任务"
          eyebrow={deleteTarget.title}
          tone="danger"
          danger
          confirmLabel={deleting ? '正在删除…' : '删除任务'}
          busy={deleting}
          onClose={() => {
            if (!deleting) setDeleteTarget(null);
          }}
          onConfirm={() => void confirmDelete()}
        >
          <p className="confirm-lead">删除后无法恢复。该任务只保存在 GitTree 本地数据文件中，不会删除任何 Git 与 Worktree 内容。</p>
        </ConfirmDialog>
      ) : null}
    </section>
  );
}
