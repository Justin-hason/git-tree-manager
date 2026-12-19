import { useState } from 'react';
import { ArrowRight, Clock3, FolderOpen, GitBranch, Layers, Lock, ShieldCheck, Sparkles } from 'lucide-react';
import type { RepositoryInfo } from '../shared/types';
import { YayaAvatar, type YayaMood } from './YayaAvatar';

const DEFAULT_GUIDE = { mood: 'celebrate' as YayaMood, text: '今天想先看哪个项目？' };

export function StartView({
  repos,
  activeRepoId,
  gitReady,
  onAddRepository,
  onOpenRepository,
  onOpenGithub,
}: {
  repos: RepositoryInfo[];
  activeRepoId: string | null;
  gitReady: boolean;
  onAddRepository: () => void;
  onOpenRepository: (id: string) => void;
  onOpenGithub: () => void;
}) {
  const activeRepo = repos.find((repo) => repo.id === activeRepoId) ?? repos[0] ?? null;
  const [guide, setGuide] = useState(DEFAULT_GUIDE);
  const guideOn = (mood: YayaMood, text: string) => ({
    onMouseEnter: () => setGuide({ mood, text }),
    onFocus: () => setGuide({ mood, text }),
    onMouseLeave: () => setGuide(DEFAULT_GUIDE),
    onBlur: () => setGuide(DEFAULT_GUIDE),
  });
  return (
    <div className="start-page" data-testid="start-view">
      <section className="start-hero">
        <div className="start-hero-copy">
          <span className="eyebrow">嗨，欢迎回来</span>
          <h1>先看懂，<span>再动手。</span></h1>
          <p>
            不用背命令，也不用先成为 Git 高手。打开一个项目，GitTree 会把它的版本故事画给你看：从哪里开始、现在走到哪里、下一步可以做什么。
          </p>
          <div className="start-hero-tip">
            <Lock size={14} /> 所有内容只留在你的电脑上；只有你主动连接 GitHub 时，才会访问网络。
          </div>
        </div>
        <div className="start-hero-art">
          <YayaAvatar size={190} mood={guide.mood} variant="illustration" />
          <span className="start-hero-name">芽芽 · 你的版本向导</span>
          <span className="start-bubble" aria-live="polite" key={guide.text}>{guide.text}</span>
          <span className="start-hero-spark start-spark-one">✦</span>
          <span className="start-hero-spark start-spark-two">✧</span>
        </div>
      </section>

      <section className="start-steps" aria-label="使用步骤">
        <div className="start-step">
          <span className="start-step-icon"><FolderOpen size={21} /></span>
          <span className="start-step-no">01</span>
          <strong>打开项目</strong>
          <span>选一个电脑上的文件夹。</span>
        </div>
        <ArrowRight size={18} className="start-step-arrow" />
        <div className="start-step">
          <span className="start-step-icon"><GitBranch size={21} /></span>
          <span className="start-step-no">02</span>
          <strong>看懂变化</strong>
          <span>沿着图看版本和改动。</span>
        </div>
        <ArrowRight size={18} className="start-step-arrow" />
        <div className="start-step">
          <span className="start-step-icon"><ShieldCheck size={21} /></span>
          <span className="start-step-no">03</span>
          <strong>安全行动</strong>
          <span>确认无误，再获取或上传。</span>
        </div>
      </section>

      <section className="start-actions">
        <button type="button" className="start-action-card is-pink" onClick={onAddRepository} disabled={!gitReady} data-testid="start-add-repo" {...guideOn('curious', '选一个项目文件夹，我来帮你打开。')}>
          <span className="start-action-icon"><FolderOpen size={24} /></span>
          <strong>打开本机项目</strong>
          <span>选择一个项目文件夹；如果电脑里已经有项目，就从这里开始。</span>
          <span className="start-action-cta">{gitReady ? '选择文件夹' : '正在检查本机环境…'} <ArrowRight size={15} /></span>
        </button>
        <button type="button" className="start-action-card is-mint" onClick={onOpenGithub} data-testid="start-open-github" {...guideOn('celebrate', '去云端看看这个项目的成长故事吧！')}>
          <span className="start-action-icon"><GitBranch size={24} /></span>
          <strong>查看云端项目</strong>
          <span>连接 GitHub，看一个项目从第一个版本走到现在。</span>
          <span className="start-action-cta">打开云端项目 <ArrowRight size={15} /></span>
        </button>
        <button
          type="button"
          className="start-action-card"
          onClick={() => activeRepo && onOpenRepository(activeRepo.id)}
          disabled={!activeRepo}
          data-testid="start-continue"
          {...guideOn('normal', activeRepo ? `继续看看「${activeRepo.name}」吧！` : '先打开一个项目，我们就能继续啦。')}
        >
          <span className="start-action-icon"><Clock3 size={24} /></span>
          <strong>继续上次的工作</strong>
          <span>{activeRepo ? `回到「${activeRepo.name}」，看看它现在的情况。` : '打开过项目后，这里会出现最近的工作。'}</span>
          <span className="start-action-cta">{activeRepo ? '继续' : '还没有项目'} <ArrowRight size={15} /></span>
        </button>
      </section>

      <section className="start-recent">
        <div className="start-section-head">
          <div>
            <span className="eyebrow">我的项目</span>
            <h2>最近的本地项目</h2>
          </div>
          <span className="section-count">{repos.length} 个项目</span>
        </div>
        {repos.length === 0 ? (
          <div className="start-empty">
            <div className="start-empty-icon"><Layers size={24} /></div>
            <strong>这里还没有项目</strong>
            <span>点击上面的“打开本机项目”，或者从 GitHub 查看一个云端项目。</span>
          </div>
        ) : (
          <div className="start-repo-grid">
            {repos.slice(0, 6).map((repo) => (
              <button type="button" className="start-repo-card" key={repo.id} onClick={() => onOpenRepository(repo.id)} data-testid={`start-repo-${repo.name}`} {...guideOn('normal', `去「${repo.name}」看看？`)}>
                <span className="start-repo-icon"><FolderOpen size={19} /></span>
                <span className="start-repo-text">
                  <strong>{repo.name}</strong>
                  <small>{repo.currentBranch ? `正在：${repo.currentBranch}` : '还没有打开'} · {repo.worktrees.length} 个工作区</small>
                </span>
                <ArrowRight size={15} />
              </button>
            ))}
          </div>
        )}
      </section>

      <section className="start-help">
        <Sparkles size={20} />
        <div>
          <strong>你不用记住所有词</strong>
          <span>“开发线”就是不同方向的工作；“合并”就是把两条路上的改动放到一起。点击界面里的说明，会慢慢告诉你它们的关系。</span>
        </div>
      </section>
    </div>
  );
}
