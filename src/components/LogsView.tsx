import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  FolderGit2,
  ScrollText,
  Search,
  Terminal,
  X,
  XCircle,
} from 'lucide-react';
import type { OperationLog } from '../shared/types';
import { formatClock, formatDateTime, formatDuration, isSameDay, LOG_ACTION_LABELS } from '../lib/format';

interface LogsViewProps {
  logs: OperationLog[];
  searchSignal: number;
  onCopy: (text: string, label: string) => Promise<void>;
}

type ResultFilter = 'all' | 'success' | 'failed';

export function buildLogText(log: OperationLog): string {
  const lines: string[] = [];
  lines.push(`[${formatDateTime(log.timestamp, true)}] ${log.title} · ${log.success ? '成功' : '失败'}`);
  lines.push(`操作对象：${log.target}`);
  if (log.repoName) lines.push(`仓库：${log.repoName}`);
  lines.push(`耗时：${formatDuration(log.durationMs)}`);
  if (log.cwd) lines.push(`工作目录：${log.cwd}`);
  if (log.command) lines.push(`命令：${log.command}`);
  if (log.output) {
    lines.push('', '执行输出：', log.output);
  }
  if (log.error) {
    lines.push('', '错误信息：', log.error);
  }
  return lines.join('\n');
}

function DayLabel({ iso }: { iso: string }) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return <span>未知日期</span>;
  const now = new Date();
  if (isSameDay(iso, now)) return <span>今天 · {date.getMonth() + 1} 月 {date.getDate()} 日</span>;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameDay(iso, yesterday)) return <span>昨天 · {date.getMonth() + 1} 月 {date.getDate()} 日</span>;
  return (
    <span>
      {date.getFullYear()} 年 {date.getMonth() + 1} 月 {date.getDate()} 日
    </span>
  );
}

export function LogsView({ logs, searchSignal, onCopy }: LogsViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ResultFilter>('all');
  const [selectedId, setSelectedId] = useState<string>(() => logs[0]?.id ?? '');
  const searchRef = useRef<HTMLInputElement>(null);
  const lastSearchSignalRef = useRef(searchSignal);

  useEffect(() => {
    if (searchSignal === lastSearchSignalRef.current) return;
    lastSearchSignalRef.current = searchSignal;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [searchSignal]);

  useEffect(() => {
    if (logs.length === 0) {
      if (selectedId) setSelectedId('');
      return;
    }
    if (!selectedId || !logs.some((log) => log.id === selectedId)) {
      setSelectedId(logs[0].id);
    }
  }, [logs, selectedId]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return logs.filter((log) => {
      if (filter === 'success' && !log.success) return false;
      if (filter === 'failed' && log.success) return false;
      if (!needle) return true;
      return `${log.title}\n${log.target}\n${log.command}\n${log.repoName ?? ''}\n${log.action}\n${LOG_ACTION_LABELS[log.action] ?? ''}`
        .toLowerCase()
        .includes(needle);
    });
  }, [logs, query, filter]);

  const groups = useMemo(() => {
    const result: { key: string; iso: string; items: OperationLog[] }[] = [];
    for (const log of filtered) {
      const date = new Date(log.timestamp);
      const key = Number.isNaN(date.getTime())
        ? 'unknown'
        : `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
      const last = result[result.length - 1];
      if (last && last.key === key) last.items.push(log);
      else result.push({ key, iso: log.timestamp, items: [log] });
    }
    return result;
  }, [filtered]);

  useEffect(() => {
    if (filtered.length === 0) {
      if (selectedId) setSelectedId('');
      return;
    }
    if (!filtered.some((log) => log.id === selectedId)) setSelectedId(filtered[0].id);
  }, [filtered, selectedId]);

  const selected = filtered.find((log) => log.id === selectedId) ?? filtered[0] ?? null;
  const showEmpty = logs.length === 0;

  if (showEmpty) {
    return (
      <div className="page-scroll">
        <div className="empty-big logs-empty">
          <span className="empty-big-icon">
            <ScrollText size={26} />
          </span>
          <strong>还没有操作记录</strong>
          <span>
            创建、删除或切换工作区与分支后，GitTree 会把执行的 Git 命令、输出和结果记录在这里。失败的尝试同样会被保留，方便排查原因。
          </span>
          <span className="empty-tip">日志只保存在这台设备的本地数据目录中，最多保留最近 400 条。</span>
        </div>
      </div>
    );
  }

  return (
    <div className="logs-view">
      <section className="logs-list-pane" aria-label="操作记录列表">
        <div className="logs-toolbar">
          <div className="search-field logs-search">
            <Search size={15} />
            <input
              ref={searchRef}
              className="search-input"
              placeholder="搜索操作、对象、仓库或命令…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              spellCheck={false}
              aria-label="搜索操作日志"
              data-testid="logs-search"
            />
            {query ? (
              <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
                <X size={14} />
              </button>
            ) : (
              <kbd className="search-kbd">Ctrl K</kbd>
            )}
          </div>
          <select
            className={`select-control select-sm ${filter !== 'all' ? 'is-active' : ''}`}
            value={filter}
            onChange={(event) => setFilter(event.target.value as ResultFilter)}
            aria-label="按执行结果筛选"
            data-testid="logs-filter"
          >
            <option value="all">全部结果</option>
            <option value="success">仅成功</option>
            <option value="failed">仅失败</option>
          </select>
        </div>
        <div className="logs-count-row">
          <span>
            共 <strong>{logs.length}</strong> 条记录
            {query.trim() || filter !== 'all' ? ` · 当前显示 ${filtered.length} 条` : ' · 按时间倒序'}
          </span>
          <span className="logs-count-hint">点击记录查看命令与输出</span>
        </div>
        <div className="logs-scroll">
          {filtered.length === 0 ? (
            <div className="no-matches logs-no-match">
              <span className="no-matches-icon">
                <Search size={22} />
              </span>
              <strong>没有匹配的操作记录</strong>
              <span>试试更换关键词，或把结果筛选改为“全部结果”。</span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setQuery('');
                  setFilter('all');
                }}
              >
                清除筛选条件
              </button>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className="log-day-group">
                <div className="log-day-label">
                  <DayLabel iso={group.iso} />
                </div>
                {group.items.map((log) => {
                  const active = selected?.id === log.id;
                  const time = isSameDay(log.timestamp) ? formatClock(log.timestamp) : formatDateTime(log.timestamp);
                  return (
                    <button
                      key={log.id}
                      type="button"
                      className={`log-row ${active ? 'is-selected' : ''} ${log.success ? '' : 'is-failed'}`}
                      onClick={() => setSelectedId(log.id)}
                      data-testid="log-row"
                    >
                      <span className={`log-result-icon ${log.success ? 'is-success' : 'is-failed'}`}>
                        {log.success ? <CheckCircle2 size={17} /> : <XCircle size={17} />}
                      </span>
                      <span className="log-row-text">
                        <span className="log-row-title-line">
                          <span className="log-row-title">{log.title}</span>
                          {log.repoName ? <span className="log-repo-tag">{log.repoName}</span> : null}
                          <span className={`log-result-tag ${log.success ? 'is-success' : 'is-failed'}`}>
                            {log.success ? '成功' : '失败'}
                          </span>
                        </span>
                        <span className="log-row-target mono" title={log.target}>
                          {log.target}
                        </span>
                      </span>
                      <span className="log-row-tail">
                        <span className="log-row-time" title={formatDateTime(log.timestamp, true)}>{time}</span>
                        <span className="log-row-duration">{formatDuration(log.durationMs)}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </section>

      {selected ? (
        <aside className="log-detail-pane" aria-label="操作详情" data-testid="log-detail">
          <div className="log-detail-head">
            <div className="log-detail-title-row">
              <span className={`log-detail-icon ${selected.success ? 'is-success' : 'is-failed'}`}>
                {selected.success ? <CheckCircle2 size={20} /> : <XCircle size={20} />}
              </span>
              <div>
                <div className="eyebrow">操作详情</div>
                <h2>{selected.title}</h2>
              </div>
            </div>
            <div className="log-detail-actions">
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onCopy(buildLogText(selected), '完整操作日志')}>
                <Copy size={13} /> 复制日志
              </button>
              {selected.error ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => void onCopy(selected.error || '', '错误日志')}>
                  <Copy size={13} /> 复制错误
                </button>
              ) : null}
            </div>
          </div>

          <div className="log-detail-body">
            <div className={`log-result-banner ${selected.success ? 'is-success' : 'is-failed'}`}>
              {selected.success ? (
                <>
                  <CheckCircle2 size={16} /> 操作已成功完成
                </>
              ) : (
                <>
                  <XCircle size={16} /> 操作没有完成
                </>
              )}
            </div>

            <dl className="log-meta-grid">
              <div>
                <dt>操作对象</dt>
                <dd className="mono">{selected.target}</dd>
              </div>
              <div>
                <dt>执行时间</dt>
                <dd>{formatDateTime(selected.timestamp, true)}</dd>
              </div>
              <div>
                <dt>耗时</dt>
                <dd className="inline-icon-text">
                  <Clock size={13} /> {formatDuration(selected.durationMs)}
                </dd>
              </div>
              <div>
                <dt>所属仓库</dt>
                <dd className="inline-icon-text">
                  <FolderGit2 size={13} /> {selected.repoName || '—'}
                </dd>
              </div>
              <div>
                <dt>操作类型</dt>
                <dd>
                  {LOG_ACTION_LABELS[selected.action] || selected.title}{' '}
                  <code className="inline-code subtle-code">{selected.action}</code>
                </dd>
              </div>
              {selected.cwd ? (
                <div className="log-meta-wide">
                  <dt>工作目录</dt>
                  <dd className="mono">{selected.cwd}</dd>
                </div>
              ) : null}
            </dl>

            <section className="log-section">
              <div className="section-heading">
                <span>
                  <Terminal size={14} /> Git 命令
                </span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => void onCopy(selected.command, 'Git 命令')}
                  disabled={!selected.command}
                >
                  <Copy size={13} /> 复制命令
                </button>
              </div>
              <pre className="log-code">{selected.command || '（此操作没有执行 Git 命令）'}</pre>
            </section>

            {selected.error ? (
              <section className="log-section">
                <div className="section-heading">
                  <span className="log-section-danger">
                    <XCircle size={14} /> 错误信息
                  </span>
                  <button type="button" className="link-btn" onClick={() => void onCopy(selected.error || '', '错误日志')}>
                    <Copy size={13} /> 复制错误
                  </button>
                </div>
                <pre className="log-code log-code-error">{selected.error}</pre>
              </section>
            ) : null}

            <section className="log-section">
              <div className="section-heading">
                <span>
                  <ScrollText size={14} /> 执行输出
                </span>
                {selected.output ? (
                  <button type="button" className="link-btn" onClick={() => void onCopy(selected.output, '执行输出')}>
                    <Copy size={13} /> 复制输出
                  </button>
                ) : null}
              </div>
              {selected.output ? (
                <pre className="log-code log-code-output">{selected.output}</pre>
              ) : (
                <div className="log-no-output">
                  {selected.success ? 'Git 没有返回额外输出，操作已成功完成。' : '这次操作没有产生命令输出，具体原因请查看上方的错误信息。'}
                </div>
              )}
            </section>

            <div className="log-footnote">
              日志记录了 GitTree 组织并执行的命令。命令直接调用本机 Git，不经过 shell 拼接，仓库路径与分支名称都作为独立参数传入。
            </div>
          </div>
        </aside>
      ) : null}
    </div>
  );
}
