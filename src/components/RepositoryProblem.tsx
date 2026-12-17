import { AlertTriangle, FolderSearch, RefreshCw, Trash2 } from 'lucide-react';
import type { RepositoryInfo } from '../shared/types';

interface RepositoryProblemProps {
  repo: RepositoryInfo;
  onRelocate: () => void;
  onRetry: () => void;
  onRemove: () => void;
}

export function RepositoryProblem({ repo, onRelocate, onRetry, onRemove }: RepositoryProblemProps) {
  return (
    <div className="page-scroll problem-page">
      <div className="problem-card">
        <span className="problem-icon">
          <AlertTriangle size={26} />
        </span>
        <span className="eyebrow">仓库不可用</span>
        <h2>{repo.name}</h2>
        <p className="problem-message">{repo.error || '无法访问这个仓库。'}</p>
        <code className="problem-path">{repo.path}</code>
        {repo.errorSolution ? <p className="problem-solution">{repo.errorSolution}</p> : null}
        <div className="problem-actions">
          <button type="button" className="btn btn-primary" onClick={onRelocate}>
            <FolderSearch size={15} /> 重新选择目录
          </button>
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            <RefreshCw size={15} /> 重试刷新
          </button>
          <button type="button" className="btn btn-ghost-danger" onClick={onRemove}>
            <Trash2 size={15} /> 移除仓库
          </button>
        </div>
        <p className="problem-note">“重新选择目录”只会更新仓库在 GitTree 中记录的位置，不会移动或修改任何 Git 数据。</p>
      </div>
    </div>
  );
}
