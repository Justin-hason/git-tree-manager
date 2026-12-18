import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  FolderGit2,
  HardDrive,
  Loader2,
  Monitor,
  Moon,
  RefreshCw,
  RotateCcw,
  Sun,
} from 'lucide-react';
import type { AppSettings, ThemeMode, TerminalType } from '../shared/types';
import { call, toErrorInfo, type ToastTone } from '../lib/api';
import { handleRadioGroupKeyDown } from '../lib/a11y';
import { AlertBox, ConfirmDialog, ToggleSwitch } from './Modal';

interface SettingsViewProps {
  settings: AppSettings;
  dataDir: string;
  onSave: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  onReset: () => Promise<AppSettings>;
  notify: (tone: ToastTone, title: string, message?: string) => void;
}

type SaveState = 'saved' | 'saving' | 'error';

const THEME_OPTIONS: { value: ThemeMode; label: string; description: string; icon: typeof Sun }[] = [
  { value: 'system', label: '跟随系统', description: '自动匹配 Windows 的外观设置', icon: Monitor },
  { value: 'light', label: '浅色', description: '明亮、清爽，适合白天使用', icon: Sun },
  { value: 'dark', label: '深色', description: '降低夜间使用时的视觉疲劳', icon: Moon },
];

const TERMINAL_OPTIONS: { value: TerminalType; label: string }[] = [
  { value: 'wt', label: 'Windows Terminal（wt）' },
  { value: 'powershell', label: 'Windows PowerShell' },
  { value: 'cmd', label: '命令提示符（cmd）' },
  { value: 'git-bash', label: 'Git Bash' },
  { value: 'custom', label: '自定义程序' },
];

function settingsEqual(a: AppSettings, b: AppSettings): boolean {
  return (
    a.worktreeRoot === b.worktreeRoot &&
    a.branchPrefix === b.branchPrefix &&
    a.editorCommand === b.editorCommand &&
    a.terminalType === b.terminalType &&
    a.terminalCustomCommand === b.terminalCustomCommand &&
    a.theme === b.theme &&
    a.refreshOnStartup === b.refreshOnStartup &&
    a.autoRefresh === b.autoRefresh &&
    a.autoLoadLastRepo === b.autoLoadLastRepo
  );
}

export function SettingsView({ settings, dataDir, onSave, onReset, notify }: SettingsViewProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetting, setResetting] = useState(false);

  const draftRef = useRef(draft);
  draftRef.current = draft;
  const lastPropRef = useRef(settings);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;
  const saveSeq = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const resetInProgressRef = useRef(false);

  // Sync with changes that originate outside this form (for example "restore defaults").
  // If the user has typed something newer, keep their draft instead of overwriting it.
  useEffect(() => {
    if (settings === lastPropRef.current) return;
    const previous = lastPropRef.current;
    const hasUnsavedLocalChanges = !settingsEqual(draftRef.current, previous);
    lastPropRef.current = settings;
    if (!hasUnsavedLocalChanges) setDraft(settings);
  }, [settings]);

  const persist = useCallback(async (next: AppSettings) => {
    const seq = ++saveSeq.current;
    setSaveState('saving');
    try {
      await onSaveRef.current(next);
      if (seq === saveSeq.current) {
        setSaveState('saved');
        setSavedAt(new Date());
      }
    } catch (error) {
      if (seq === saveSeq.current) {
        setSaveState('error');
        const info = toErrorInfo(error);
        notifyRef.current('error', info.message, info.solution || info.detail);
      }
    }
  }, []);

  useEffect(() => {
    if (resetInProgressRef.current) return;
    if (settingsEqual(draft, lastPropRef.current)) return;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      if (!resetInProgressRef.current) void persist(draftRef.current);
    }, 550);
  }, [draft, persist]);

  // Leaving the settings page or closing the window must not silently discard the debounce window.
  useEffect(() => {
    return () => {
      if (saveTimerRef.current === null || resetInProgressRef.current) return;
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      void persist(draftRef.current);
    };
  }, [persist]);

  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    setDraft((previous) => ({ ...previous, [key]: value }));
  };

  const browseDirectory = async () => {
    try {
      const selected = await call(window.gtm.dialogs.selectDirectory('选择默认的 Worktree 存储目录', draft.worktreeRoot));
      if (selected) update('worktreeRoot', selected);
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    }
  };

  const browseProgram = async (key: 'editorCommand' | 'terminalCustomCommand', title: string) => {
    try {
      const selected = await call(window.gtm.dialogs.selectFile(title, draft[key]));
      if (selected) update(key, selected);
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    }
  };

  const handleReset = async () => {
    if (resetting) return;
    setResetting(true);
    resetInProgressRef.current = true;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    let succeeded = false;
    try {
      saveSeq.current += 1;
      const defaults = await onReset();
      setResetOpen(false);
      lastPropRef.current = defaults;
      setDraft(defaults);
      setSaveState('saved');
      setSavedAt(new Date());
      notify('success', '已恢复默认设置', '仓库列表和操作日志保持不变。');
      succeeded = true;
    } catch (error) {
      const info = toErrorInfo(error);
      notify('error', info.message, info.solution || info.detail);
    } finally {
      resetInProgressRef.current = false;
      if (!succeeded && !settingsEqual(draftRef.current, lastPropRef.current)) {
        void persist(draftRef.current);
      }
      setResetting(false);
    }
  };

  return (
    <div className="page-scroll settings-page">
      <div className="settings-inner">
        <div className="settings-topline">
          <div>
            <span className="eyebrow">PREFERENCES</span>
            <h2>偏好设置</h2>
          </div>
          <div className={`save-indicator save-${saveState}`} data-testid="settings-save-state">
            {saveState === 'saving' ? (
              <>
                <Loader2 size={14} className="spin" /> 正在保存…
              </>
            ) : saveState === 'error' ? (
              <>
                <AlertTriangle size={14} /> 保存失败
                <button type="button" className="link-btn" onClick={() => void persist(draftRef.current)}>
                  重试
                </button>
              </>
            ) : savedAt ? (
              <>
                <CheckCircle2 size={14} /> 已保存到本地 · {savedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </>
            ) : (
              <>
                <CheckCircle2 size={14} /> 所有更改会自动保存到本地
              </>
            )}
          </div>
        </div>

        <div className="settings-grid">
          <section className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon tone-bg-green">
                <FolderGit2 size={19} />
              </span>
              <div>
                <h3>工作区</h3>
                <p>新 Worktree 的默认位置与分支命名习惯。</p>
              </div>
            </div>
            <div className="settings-card-body">
              <div className="setting-field">
                <label className="field-label" htmlFor="setting-worktree-root">默认 Worktree 存储目录</label>
                <div className="input-with-button">
                  <input
                    id="setting-worktree-root"
                    className="text-input mono"
                    value={draft.worktreeRoot}
                    onChange={(event) => update('worktreeRoot', event.target.value)}
                    spellCheck={false}
                    data-testid="settings-worktree-root"
                  />
                  <button type="button" className="btn btn-secondary" onClick={() => void browseDirectory()}>
                    <FolderGit2 size={15} /> 浏览…
                  </button>
                </div>
                <div className="field-hint">创建 Worktree 时默认把存放目录设为这里；每个工作区会使用你填写的目录名作为子文件夹。</div>
              </div>
              <div className="setting-field">
                <label className="field-label" htmlFor="setting-branch-prefix">默认分支命名规则</label>
                <input
                  id="setting-branch-prefix"
                  className="text-input mono"
                  value={draft.branchPrefix}
                  onChange={(event) => update('branchPrefix', event.target.value)}
                  placeholder="feature/"
                  spellCheck={false}
                  data-testid="settings-branch-prefix"
                />
                <div className="field-hint">创建新分支时自动填入的前缀。例如 <code>feature/</code> 会得到 <code>feature/login</code>。允许留空。</div>
              </div>
            </div>
          </section>

          <section className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon tone-bg-purple">
                <Code2 size={19} />
              </span>
              <div>
                <h3>编辑器与终端</h3>
                <p>“使用 VS Code 打开”和“打开终端”会调用这里的程序。</p>
              </div>
            </div>
            <div className="settings-card-body">
              <div className="setting-field">
                <label className="field-label" htmlFor="setting-editor">外部编辑器命令</label>
                <div className="input-with-button">
                  <input
                    id="setting-editor"
                    className="text-input mono"
                    value={draft.editorCommand}
                    onChange={(event) => update('editorCommand', event.target.value)}
                    placeholder="code"
                    spellCheck={false}
                    data-testid="settings-editor"
                  />
                  <button type="button" className="btn btn-secondary" onClick={() => void browseProgram('editorCommand', '选择编辑器程序')}>
                    选择程序…
                  </button>
                </div>
                <div className="field-hint">
                  默认使用 <code>code</code>（VS Code 命令行）。启动时会把工作区路径作为最后一个参数传入；如果无法启动，请填写 <code>Code.exe</code> 的完整路径。
                </div>
              </div>
              <div className="setting-field">
                <label className="field-label" htmlFor="setting-terminal">默认终端</label>
                <select
                  id="setting-terminal"
                  className="select-control"
                  value={draft.terminalType}
                  onChange={(event) => update('terminalType', event.target.value as TerminalType)}
                  data-testid="settings-terminal"
                >
                  {TERMINAL_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                {draft.terminalType === 'wt' ? (
                  <div className="field-hint">优先启动 Windows Terminal 并定位到工作区目录；如果系统没有安装，会自动回退到 Windows PowerShell。</div>
                ) : null}
              </div>
              {draft.terminalType === 'custom' ? (
                <div className="setting-field">
                  <label className="field-label" htmlFor="setting-terminal-custom">自定义终端程序</label>
                  <div className="input-with-button">
                    <input
                      id="setting-terminal-custom"
                      className="text-input mono"
                      value={draft.terminalCustomCommand}
                      onChange={(event) => update('terminalCustomCommand', event.target.value)}
                      placeholder="终端程序路径，或 程序 --参数 {path}"
                      spellCheck={false}
                      data-testid="settings-terminal-custom"
                    />
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => void browseProgram('terminalCustomCommand', '选择终端程序')}
                    >
                      选择程序…
                    </button>
                  </div>
                  <div className="field-hint">
                    程序会从工作区目录启动。可以用 <code>{'{path}'}</code> 指定工作区路径出现的位置；不写时会自动追加到参数末尾。
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <section className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon tone-bg-blue">
                <Monitor size={19} />
              </span>
              <div>
                <h3>外观主题</h3>
                <p>选择界面配色；切换后立即生效并自动保存。</p>
              </div>
            </div>
            <div className="settings-card-body">
              <div
                className="theme-options"
                role="radiogroup"
                aria-label="界面主题"
                onKeyDown={(event) =>
                  handleRadioGroupKeyDown(event, THEME_OPTIONS.map((option) => option.value), draft.theme, (theme) =>
                    update('theme', theme),
                  )
                }
              >
                {THEME_OPTIONS.map((option) => {
                  const Icon = option.icon;
                  const active = draft.theme === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={active ? 0 : -1}
                      className={`theme-option ${active ? 'is-active' : ''}`}
                      onClick={() => update('theme', option.value)}
                      data-testid={`settings-theme-${option.value}`}
                    >
                      <span className={`theme-preview preview-${option.value}`} aria-hidden="true">
                        <span className="tp-sidebar" />
                        <span className="tp-main">
                          <span className="tp-line tp-title" />
                          <span className="tp-line tp-row" />
                          <span className="tp-line tp-row short" />
                        </span>
                      </span>
                      <span className="theme-option-label">
                        <span className="theme-option-name">
                          <Icon size={15} /> {option.label}
                        </span>
                        <span className="theme-option-desc">{option.description}</span>
                      </span>
                      <span className={`pick-radio ${active ? 'is-active' : ''}`}>{active ? <CheckCircle2 size={13} /> : null}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          <section className="settings-card">
            <div className="settings-card-head">
              <span className="settings-card-icon tone-bg-amber">
                <RefreshCw size={19} />
              </span>
              <div>
                <h3>启动与刷新</h3>
                <p>控制应用何时扫描工作区状态，以及如何记住工作现场。</p>
              </div>
            </div>
            <div className="settings-card-body settings-toggle-list">
              <div className="toggle-row">
                <div className="toggle-row-text">
                  <strong>启动时刷新仓库状态</strong>
                  <span>打开应用时扫描所有已添加仓库的工作区，而不只等待你手动刷新。</span>
                </div>
                <ToggleSwitch
                  checked={draft.refreshOnStartup}
                  onChange={(value) => update('refreshOnStartup', value)}
                  label="启动时刷新仓库状态"
                />
              </div>
              <div className="toggle-row">
                <div className="toggle-row-text">
                  <strong>自动刷新工作区状态</strong>
                  <span>窗口在前台时，每 20 秒在后台刷新一次当前仓库。适合在终端里频繁操作时保持列表最新。</span>
                </div>
                <ToggleSwitch
                  checked={draft.autoRefresh}
                  onChange={(value) => update('autoRefresh', value)}
                  label="自动刷新工作区状态"
                />
              </div>
              <div className="toggle-row">
                <div className="toggle-row-text">
                  <strong>启动时恢复上次使用的仓库</strong>
                  <span>下次打开应用时自动选中上次关闭时的当前仓库；关闭后总是选中列表中的第一个仓库。</span>
                </div>
                <ToggleSwitch
                  checked={draft.autoLoadLastRepo}
                  onChange={(value) => update('autoLoadLastRepo', value)}
                  label="启动时恢复上次使用的仓库"
                />
              </div>
            </div>
          </section>
        </div>

        <section className="settings-danger-card">
          <div className="settings-danger-text">
            <span className="settings-card-icon tone-bg-red">
              <RotateCcw size={19} />
            </span>
            <div>
              <h3>恢复默认设置</h3>
              <p>把存储目录、分支前缀、编辑器、终端、主题与启动选项恢复为初始值。不会移除仓库或清空操作日志。</p>
            </div>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => setResetOpen(true)} data-testid="settings-reset-open">
            <RotateCcw size={15} /> 恢复默认设置
          </button>
        </section>

        <div className="settings-local-note">
          <HardDrive size={14} />
          <span>
            本地数据目录：<code>{dataDir}</code>。设置、仓库列表和操作日志都保存在这里，不会上传到任何服务器。
          </span>
        </div>
      </div>

      {resetOpen ? (
        <ConfirmDialog
          title="恢复默认设置？"
          eyebrow="设置"
          icon={RotateCcw}
          tone="warning"
          confirmLabel={resetting ? '正在恢复…' : '恢复默认设置'}
          busy={resetting}
          onClose={() => {
            if (!resetting) setResetOpen(false);
          }}
          onConfirm={() => void handleReset()}
        >
          <p className="confirm-lead">以下设置会恢复为初始值，之后仍可重新修改：</p>
          <ul className="reset-list">
            <li>默认 Worktree 存储目录与分支前缀</li>
            <li>编辑器命令、终端程序与自定义终端</li>
            <li>界面主题（恢复为跟随系统）</li>
            <li>启动刷新、自动刷新与恢复上次仓库</li>
          </ul>
          <AlertBox tone="info">仓库列表、Worktree、分支、操作日志以及磁盘上的任何文件都不会受影响。</AlertBox>
        </ConfirmDialog>
      ) : null}
    </div>
  );
}
