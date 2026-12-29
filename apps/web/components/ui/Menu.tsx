'use client';

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

const ITEM = '[role^="menuitem"]';

// A label cannot take focus, so a <label role="menuitem"> (a file picker) is focused through its input.
const focusable = (item: Element) => (item.tagName === 'LABEL' ? item.querySelector('input') : item) as HTMLElement | null;
const enabled = (item: Element) => {
  const el = focusable(item);
  return !!el && !(el as HTMLButtonElement).disabled && item.getAttribute('aria-disabled') !== 'true';
};

function focusFirst(panel: Element | null) {
  const first = Array.from(panel?.querySelectorAll(ITEM) ?? []).find(enabled);
  if (first) focusable(first)?.focus();
}

// The menu's trigger is the [aria-haspopup] button of its container, else the container's first button.
function triggerOf(container: Element | null | undefined) {
  return container?.querySelector<HTMLElement>('[aria-haspopup]') ?? container?.querySelector<HTMLElement>('button');
}

/**
 * A menu panel of the control bar. The caller keeps the trigger, the open state and the
 * `[data-picker-container]` around both. While open it closes on a click outside every
 * picker container, and on Escape or on Tab from an item, handing focus back to the trigger
 * first, because the item that had it is about to unmount. Choosing an item that closes it hands
 * focus back too, unless the item put focus somewhere itself.
 */
export function Menu({
  open,
  onClose,
  label,
  className,
  children,
}: {
  open: boolean;
  onClose: () => void;
  label?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}): ReactNode {
  const panel = useRef<HTMLDivElement>(null);
  const chosen = useRef(false);

  // A keyboard open enters the menu: a clicked trigger has focus too, but not :focus-visible, and
  // a pointer open keeps focus on it. Opened with nothing in its container focused (HelpAsk's
  // Choose microphone), focus stays where its caller puts it.
  useEffect(() => {
    if (!open || !panel.current) return;
    if (!triggerOf(panel.current.closest('[data-picker-container]'))?.matches(':focus-visible')) return;
    focusFirst(panel.current);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    chosen.current = false;
    const container = panel.current?.closest('[data-picker-container]');
    return () => {
      // The chosen item is unmounted by now, which drops focus on the page.
      if (chosen.current && document.activeElement === document.body) triggerOf(container)?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      // The press that opens a menu (HelpAsk's too) is inside a picker container.
      if ((e.target as Element | null)?.closest?.('[data-picker-container]')) return;
      chosen.current = false;
      onClose();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      const active = document.activeElement;
      const container = panel.current?.closest('[data-picker-container]');
      if (e.key === 'ArrowDown' && active && active === triggerOf(container)) {
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        e.preventDefault();
        focusFirst(panel.current);
        return;
      }
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      if (e.key === 'Tab' && !(active && panel.current?.contains(active) && active.closest(ITEM))) return;
      // Here, not after the close: by then the panel is gone and focus is on <body>. Tab is not
      // prevented, so it goes on from the trigger.
      if (active && container?.contains(active)) triggerOf(container)?.focus();
      onClose();
    };
    window.addEventListener('click', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      ref={panel}
      role="menu"
      aria-label={label}
      className={className}
      onClick={(e) => {
        if ((e.target as Element).closest(ITEM)) chosen.current = true;
      }}
      onKeyDown={menuKeyDown}
    >
      {children}
    </div>
  );
}

// Per menu, so letters typed in two menus never join; an unmounted menu takes its letters with it.
const typedIn = new WeakMap<Element, { typed: string; at: number }>();

/**
 * Up, Down, Home, End and typeahead over a menu's enabled items. Every printable key stops
 * here, so the call's single-key shortcuts stay quiet while a menu has the keyboard.
 */
export function menuKeyDown(e: KeyboardEvent<HTMLElement>): void {
  // Alt+ArrowLeft is the browser's Back; Alt+R and Alt+S are shortcuts.
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const menu = e.currentTarget;
  const current = (e.target as Element).closest(ITEM);
  // Only its own items: the Speaker <select> keeps its keys.
  if (!current || current.closest('[role="menu"]') !== menu) return;
  const items = Array.from(menu.querySelectorAll(ITEM)).filter(
    (item) => item.closest('[role="menu"]') === menu && enabled(item)
  );
  const at = items.indexOf(current);
  let next: Element | undefined;
  if (e.key === 'ArrowDown') next = items[(at + 1) % items.length];
  else if (e.key === 'ArrowUp') {
    // The Speaker <select> above the first microphone is not an item, but stays reachable.
    const select = at === 0 ? menu.querySelector('select') : null;
    next = select ?? items[(at - 1 + items.length) % items.length];
  } else if (e.key === 'Home') next = items[0];
  else if (e.key === 'End') next = items[items.length - 1];
  else if (e.key.length === 1) {
    e.stopPropagation();
    if (e.key === ' ') return;
    // Firefox opens Quick Find on / and ', which would take the keyboard out of the menu.
    e.preventDefault();
    const now = Date.now();
    const last = typedIn.get(menu);
    const typed = last && now - last.at <= 500 ? last.typed + e.key : e.key;
    typedIn.set(menu, { typed, at: now });
    const word = typed.toLowerCase();
    // After the current item, wrapping round to it last.
    const order = [...items.slice(at + 1), ...items.slice(0, at + 1)];
    next = order.find((item) =>
      (item.getAttribute('aria-label') ?? item.textContent ?? '').trim().toLowerCase().startsWith(word)
    );
  } else return;
  if (!next) return;
  e.preventDefault();
  focusable(next)?.focus();
}

/**
 * Left, Right, Home and End over the toolbar's own buttons in DOM order, wrapping. Every
 * button stays tabbable (no roving tabindex), and every other key passes, so A, V, C, T, M
 * and N still work on a focused bar button.
 */
export function toolbarKeyDown(e: KeyboardEvent<HTMLElement>): void {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
  const target = e.target as Element;
  const buttons = Array.from(e.currentTarget.querySelectorAll('button')).filter(
    (b) => !b.disabled && !b.closest('[role="menu"]') && b.checkVisibility?.() !== false
  );
  const at = buttons.indexOf(target as HTMLButtonElement);
  if (at < 0) return;
  const next =
    e.key === 'Home'
      ? buttons[0]
      : e.key === 'End'
        ? buttons[buttons.length - 1]
        : buttons[(at + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
  e.preventDefault();
  next?.focus();
}
