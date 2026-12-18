import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { LucideIcon } from 'lucide-react';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  hint?: string;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
  ariaLabel?: string;
}

export function ContextMenu({ x, y, items, onClose, ariaLabel = '操作菜单' }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    if (document.activeElement instanceof HTMLElement) returnFocusRef.current = document.activeElement;
    const rect = menu.getBoundingClientRect();
    const padding = 10;
    const left = Math.max(padding, Math.min(x, window.innerWidth - rect.width - padding));
    const top = Math.max(padding, Math.min(y, window.innerHeight - rect.height - padding));
    setPosition({ left, top });
    menu.focus({ preventScroll: true });
  }, [x, y, items.length]);

  useEffect(() => {
    return () => {
      const target = returnFocusRef.current;
      if (target?.isConnected && !document.querySelector('.modal-backdrop')) {
        target.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const handlePointer = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) onClose();
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const menu = menuRef.current;
        if (!menu) return;
        const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
        if (buttons.length === 0) return;
        const currentIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = currentIndex === -1 ? 0 : (currentIndex + delta + buttons.length) % buttons.length;
        buttons[nextIndex].focus();
      }
    };
    const handleDismiss = () => onClose();
    window.addEventListener('mousedown', handlePointer, true);
    window.addEventListener('keydown', handleKey, true);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);
    return () => {
      window.removeEventListener('mousedown', handlePointer, true);
      window.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={menuRef}
      className="ctx-menu"
      style={{ left: position.left, top: position.top }}
      role="menu"
      aria-label={ariaLabel}
      tabIndex={-1}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => {
        const Icon = item.icon;
        return (
          <div key={item.id} className={item.separatorBefore ? 'ctx-separator-wrap' : undefined}>
            {item.separatorBefore ? <div className="ctx-separator" role="separator" /> : null}
            <button
              type="button"
              role="menuitem"
              className={`ctx-item ${item.danger ? 'is-danger' : ''}`}
              disabled={item.disabled}
              title={item.hint}
              onClick={() => {
                onClose();
                item.onSelect();
              }}
            >
              <span className="ctx-icon">{Icon ? <Icon size={15} /> : null}</span>
              <span className="ctx-label">{item.label}</span>
              {item.hint && item.disabled ? <span className="ctx-hint">{item.hint}</span> : null}
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}
