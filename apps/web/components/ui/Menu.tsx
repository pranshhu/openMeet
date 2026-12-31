'use client';

import { useCallback, useEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { isComposing } from '@/lib/ime';

const ITEM = '[role^="menuitem"]';

// Native `disabled` and hidden rows cannot take focus; `aria-disabled` stays reachable so screen readers hear why it is off.
const reachable = (item: HTMLElement) =>
  !(item as HTMLButtonElement).disabled &&
  item.checkVisibility?.() !== false;

const enabled = (item: HTMLElement) =>
  reachable(item) && item.getAttribute('aria-disabled') !== 'true';

export function focusFirst(panel: Element | null) {
  const items = Array.from(panel?.querySelectorAll<HTMLElement>(ITEM) ?? []);
  (items.find(enabled) ?? items.find(reachable))?.focus();
}

// The trigger can unmount before its menu's focus comes back; no other button may stand in for it.
export function triggerOf(container: Element | null | undefined) {
  return container?.querySelector<HTMLElement>('[aria-haspopup]');
}

/**
 * A menu panel of the control bar. The caller keeps the open state, the trigger (the
 * `[aria-haspopup]` button) and the `[data-picker-container]` around both. While open it closes
 * on a click outside every picker container, and on Escape or on Tab from an item. Those two keys
 * hand focus back to the trigger, and so does an item that closes it without moving focus itself.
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
  // Runs as the panel goes, while it is still in the page: a shortcut that presses a button outside moves no focus.
  const panelRef = useCallback((el: HTMLDivElement) => {
    panel.current = el;
    const container = el.closest('[data-picker-container]');
    return () => {
      panel.current = null;
      if (el.contains(document.activeElement)) triggerOf(container)?.focus();
    };
  }, []);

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
      // Unmounting the focused item drops focus on <body>.
      if (chosen.current && document.activeElement === document.body) triggerOf(container)?.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      // The press that opens a menu (HelpAsk's too) is inside a picker container.
      // The whole way of the click, not its target: a row that closed its own menu has left the page by now.
      if (e.composedPath().some((el) => el instanceof Element && el.matches('[data-picker-container]'))) return;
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
      if ((e.key !== 'Escape' && e.key !== 'Tab') || isComposing(e)) return;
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
      ref={panelRef}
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
 * Up, Down, Home, End and typeahead over a menu's reachable items. Every printable key stops
 * here, so the call's single-key shortcuts stay quiet while a menu has the keyboard.
 */
export function menuKeyDown(e: KeyboardEvent<HTMLElement>): void {
  // Alt+ArrowLeft is the browser's Back; Alt+R and Alt+S are shortcuts.
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const menu = e.currentTarget;
  const current = (e.target as Element).closest<HTMLElement>(ITEM);
  if (!current || current.closest('[role="menu"]') !== menu) return;
  const items = Array.from(menu.querySelectorAll<HTMLElement>(ITEM)).filter(
    (item) => item.closest('[role="menu"]') === menu && reachable(item)
  );
  const at = items.indexOf(current);
  let next: HTMLElement | undefined;
  if (e.key === 'ArrowDown') next = items[(at + 1) % items.length];
  else if (e.key === 'ArrowUp') next = items[(at - 1 + items.length) % items.length];
  else if (e.key === 'Home') next = items[0];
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
  next.focus();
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
    (b) => !b.disabled && !b.closest('[role="menu"], [role="dialog"]') && b.checkVisibility?.() !== false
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
