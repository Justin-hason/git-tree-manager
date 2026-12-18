import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Info, Loader2, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

interface ModalProps {
  title: string;
  eyebrow?: string;
  icon?: LucideIcon;
  size?: 'sm' | 'md' | 'lg';
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  tone?: 'default' | 'danger' | 'warning';
}

export function Modal({ title, eyebrow, icon: Icon, size = 'md', onClose, busy = false, children, footer, tone = 'default' }: ModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  closeRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const dialog = dialogRef.current;
    if (dialog && !dialog.contains(document.activeElement)) {
      const autofocus = dialog.querySelector<HTMLElement>('[data-autofocus="true"]');
      (autofocus || dialog).focus({ preventScroll: true });
    }
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busyRef.current) closeRef.current();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusable = [
          ...dialogRef.current.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ].filter((element) => element.offsetParent !== null);
        if (focusable.length === 0) {
          event.preventDefault();
          dialogRef.current.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('keydown', handleKey, true);
      previouslyFocused?.focus?.({ preventScroll: true });
    };
  }, []);

  const handleBackdrop = (event: React.MouseEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && !busy) onClose();
  };

  return createPortal(
    <div className="modal-backdrop" onMouseDown={handleBackdrop}>
      <div
        ref={dialogRef}
        className={`modal modal-${size} modal-${tone}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="modal-header">
          {Icon ? (
            <span className={`modal-icon modal-icon-${tone}`}>
              <Icon size={20} strokeWidth={1.9} />
            </span>
          ) : null}
          <div className="modal-heading">
            {eyebrow ? <div className="modal-eyebrow">{eyebrow}</div> : null}
            <h2>{title}</h2>
          </div>
          <button
            type="button"
            className="icon-btn modal-close"
            onClick={() => !busy && onClose()}
            disabled={busy}
            aria-label="关闭对话框"
            title="关闭 (Esc)"
          >
            <X size={18} />
          </button>
        </header>
        <div className="modal-body">{children}</div>
        {footer ? <footer className="modal-footer">{footer}</footer> : null}
      </div>
    </div>,
    document.body,
  );
}

interface ConfirmDialogProps {
  title: string;
  eyebrow?: string;
  icon?: LucideIcon;
  tone?: 'default' | 'danger' | 'warning';
  children: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export function ConfirmDialog({
  title,
  eyebrow,
  icon = AlertTriangle,
  tone = 'default',
  children,
  confirmLabel,
  cancelLabel = '取消',
  danger = false,
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  return (
    <Modal
      title={title}
      eyebrow={eyebrow}
      icon={icon}
      size="sm"
      tone={tone}
      busy={busy}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
            data-autofocus={danger || tone === 'warning' || tone === 'danger' ? undefined : 'true'}
          >
            {busy ? <Loader2 size={15} className="spin" /> : null}
            {confirmLabel}
          </button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

export function AlertBox({
  tone = 'error',
  title,
  children,
  action,
}: {
  tone?: 'error' | 'warning' | 'info' | 'success';
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  const icons = { error: AlertTriangle, warning: AlertTriangle, info: Info, success: Info } as const;
  const Icon = icons[tone];
  return (
    <div className={`alert-box alert-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon size={17} className="alert-box-icon" />
      <div className="alert-box-content">
        {title ? <div className="alert-box-title">{title}</div> : null}
        {children ? <div className="alert-box-body">{children}</div> : null}
      </div>
      {action ? <div className="alert-box-action">{action}</div> : null}
    </div>
  );
}

/** A small radio-card group used by dialogs and settings. */
export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: string; icon?: LucideIcon }[];
  onChange: (value: T) => void;
  ariaLabel: string;
}) {
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const currentIndex = options.findIndex((option) => option.value === value);
    let nextIndex = currentIndex;
    if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = buttons.length - 1;
    else {
      const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
      nextIndex = (currentIndex + delta + options.length) % options.length;
    }
    const next = options[nextIndex];
    if (!next) return;
    onChange(next.value);
    buttons[nextIndex]?.focus();
  };
  return (
    <div className="segmented" role="radiogroup" aria-label={ariaLabel} onKeyDown={handleKeyDown}>
      {options.map((option) => {
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value === option.value}
            tabIndex={value === option.value ? 0 : -1}
            className={`segmented-item ${value === option.value ? 'is-active' : ''}`}
            onClick={() => onChange(option.value)}
          >
            {Icon ? <Icon size={14} /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** Shared switch control with proper semantics. */
export function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={`switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
}
