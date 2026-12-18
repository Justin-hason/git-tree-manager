import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

/** Arrow/Home/End keyboard behaviour for an ARIA radiogroup rendered with buttons. */
export function handleRadioGroupKeyDown<T extends string>(
  event: ReactKeyboardEvent<HTMLElement>,
  values: readonly T[],
  current: T,
  onChange: (value: T) => void,
): void {
  const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
  if (!keys.includes(event.key) || values.length === 0) return;
  event.preventDefault();
  const buttons = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')];
  const currentIndex = values.indexOf(current);
  let nextIndex = currentIndex;
  if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = values.length - 1;
  else {
    const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    nextIndex = (Math.max(0, currentIndex) + delta + values.length) % values.length;
  }
  const next = values[nextIndex];
  if (next === undefined) return;
  onChange(next);
  buttons[nextIndex]?.focus();
}
