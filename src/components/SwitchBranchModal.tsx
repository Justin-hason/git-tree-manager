import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, Check, GitBranch, Loader2, RefreshCw, Search } from 'lucide-react';
import type { AppErrorInfo, BranchList, RepositoryInfo, SwitchBranchInput, WorktreeInfo } from '../shared/types';
import { call, toErrorInfo } from '../lib/api';
import { handleRadioGroupKeyDown } from '../lib/a11y';
import { relativeTime } from '../lib/format';
import { AlertBox, Modal } from './Modal';

interface SwitchBranchModalProps {
  repo: RepositoryInfo;
  worktree: WorktreeInfo;
  onClose: () => void;
  onConfirm: (input: SwitchBranchInput) => Promise<void>;
}

export function SwitchBranchModal({ repo, worktree, onClose, onConfirm }: SwitchBranchModalProps) {
  const [branches, setBranches] = useState<BranchList | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<AppErrorInfo | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<AppErrorInfo | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const data = await call(window.gtm.branches.list(repo.id));
      setBranches(data);
      setSelected((current) => {
        if (current && data.local.some((item) => item.name === current && !item.usedBy)) return current;
        return '';
      });
    } catch (error) {
      setLoadError(toErrorInfo(error));
    } finally {
      setLoading(false);
    }
  }, [repo.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const options = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (branches?.local ?? []).filter((item) => {
      if (item.usedBy) return false;
      if (!needle) return true;
      return item.name.toLowerCase().includes(needle) || (item.commit?.subject ?? '').toLowerCase().includes(needle);
    });
  }, [branches, query]);

  const handleSubmit = async () => {
    if (!selected || submitting) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onConfirm({ repoId: repo.id, worktreePath: worktree.path, branch: selected });
      onClose();
    } catch (error) {
      setSubmitError(toErrorInfo(error));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="切换工作区分支"
      eyebrow={`${worktree.name} · 当前 ${worktree.branch || '分离 HEAD'}`}
      icon={ArrowLeftRight}
      size="md"
      busy={submitting}
      onClose={onClose}
      footer={
        <>
          <div className="modal-footer-note">只能选择未被其他 Worktree 使用的本地分支</div>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void handleSubmit()}
            disabled={!selected || submitting || loading}
            data-testid="switch-confirm"
          >
            {submitting ? <Loader2 size={15} className="spin" /> : <ArrowLeftRight size={15} />}
            {submitting ? '正在切换…' : '切换分支'}
          </button>
        </>
      }
    >
      <div className="switch-dialog">
        <AlertBox tone="info">
          切换后，这个工作区会检出所选分支；原分支会保留在仓库中，可供其他工作区使用。当前工作区是干净的，可以安全切换。
        </AlertBox>
        <div className="search-field">
          <Search size={15} />
          <input
            className="search-input"
            placeholder="搜索本地分支或提交摘要…"
            aria-label="搜索本地分支"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
            autoFocus
          />
        </div>
        {loading ? (
          <div className="list-loading">
            <Loader2 size={16} className="spin" /> 正在读取分支…
          </div>
        ) : loadError ? (
          <AlertBox
            tone="error"
            title="无法读取分支列表"
            action={
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}>
                <RefreshCw size={13} /> 重试
              </button>
            }
          >
            {loadError.message}
          </AlertBox>
        ) : options.length === 0 ? (
          <div className="list-empty">
            <GitBranch size={22} />
            <div className="list-empty-title">{query ? '没有匹配的分支' : '没有可切换的分支'}</div>
            <div className="list-empty-text">
              {query ? '换一个关键词试试。' : '所有其他本地分支都已被 Worktree 使用。可以前往“分支管理”先创建一个新分支。'}
            </div>
          </div>
        ) : (
          <div
            className="branch-pick-list"
            role="radiogroup"
            aria-label="可切换的本地分支"
            onKeyDown={(event) =>
              handleRadioGroupKeyDown(event, options.map((item) => item.name), selected, (name) => {
                setSelected(name);
                setSubmitError(null);
              })
            }
          >
            {options.map((item, index) => {
              const active = selected === item.name;
              return (
                <button
                  key={item.name}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  tabIndex={active || (index === 0 && !options.some((entry) => entry.name === selected)) ? 0 : -1}
                  className={`branch-pick ${active ? 'is-active' : ''}`}
                  onClick={() => {
                    setSelected(item.name);
                    setSubmitError(null);
                  }}
                >
                  <span className="branch-pick-icon">
                    <GitBranch size={15} />
                  </span>
                  <span className="branch-pick-text">
                    <span className="branch-pick-name">{item.name}</span>
                    <span className="branch-pick-sub">
                      {item.commit?.subject || '暂无提交'} · {relativeTime(item.commit?.date)}
                    </span>
                  </span>
                  <span className="branch-pick-tail">
                    {item.merged === null ? (
                      <span className="badge badge-neutral">合并状态未知</span>
                    ) : item.merged ? (
                      <span className="badge badge-green">已合并</span>
                    ) : (
                      <span className="badge badge-amber">未合并</span>
                    )}
                    <span className={`pick-radio ${active ? 'is-active' : ''}`}>{active ? <Check size={12} /> : null}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
        {submitError ? (
          <AlertBox tone="error" title="切换分支失败">
            <div>{submitError.message}</div>
            {submitError.detail ? <div className="alert-detail">{submitError.detail}</div> : null}
            {submitError.solution ? <div className="alert-solution">{submitError.solution}</div> : null}
          </AlertBox>
        ) : null}
      </div>
    </Modal>
  );
}
