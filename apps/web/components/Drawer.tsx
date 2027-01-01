'use client';

import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { isComposing } from '@/lib/ime';
import { Button } from './ui/Button';

export type PanelId = 'chat' | 'people' | 'show' | 'take';

/**
 * The column at the right of the stage: tabs, a close button and the selected panel. Its width is in px, as
 * `useNarrow` asks in px; on a phone each panel has a place of its own and this is not drawn.
 */
export function Drawer({
  tabs,
  value,
  onChange,
  onClose,
  takeFocus,
  children,
}: {
  tabs: readonly { id: PanelId; label: string }[];
  value: PanelId;
  onChange: (id: PanelId) => void;
  onClose: () => void;
  /** A press opened the panel. False for one that opened by itself: the focus stays where the person has it. */
  takeFocus: boolean;
  children: ReactNode;
}): ReactNode {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const tabOf = (tab: PanelId) => document.getElementById(`${id}-${tab}`);

  useEffect(() => {
    if (!takeFocus) return;
    // From a tab the focus goes to a tab: a letter typed after an arrow press must not land in the message field.
    const field = list.current?.contains(document.activeElement)
      ? null
      : panel.current?.querySelector<HTMLElement>('[data-autofocus]');
    (field ?? tabOf(value))?.focus();
  }, [takeFocus, value]);

  const choose = (tab: PanelId) => {
    // Safari does not focus a button on a press.
    tabOf(tab)?.focus();
    onChange(tab);
  };
  const tabKeys = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const at = tabs.findIndex((tab) => tab.id === value);
    const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    // SlideControls listens on the window, and an arrow would turn the slides that everyone sees.
    e.stopPropagation();
    choose(tabs[(to + tabs.length) % tabs.length]!.id);
  };

  return (
    <aside
      aria-label="Call panel"
      onKeyDown={(e) => {
        // An open menu closes on the same press, and only it.
        if (e.key === 'Escape' && !isComposing(e) && !e.currentTarget.querySelector('[role="menu"]')) onClose();
      }}
      className="flex w-[360px] shrink-0 flex-col border-l border-hairline bg-surface text-fg"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-hairline px-2">
        <div ref={list} role="tablist" aria-label="Call panels" onKeyDown={tabKeys} className="-mb-px flex min-w-0 flex-wrap">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              id={`${id}-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={tab.id === value}
              aria-controls={tab.id === value ? `${id}-panel` : undefined}
              tabIndex={tab.id === value ? 0 : -1}
              onClick={() => choose(tab.id)}
              className={`min-h-[56px] border-b-2 px-[12px] text-sm/5 font-semibold focus-visible:-outline-offset-2 ${tab.id === value ? 'border-fg text-fg' : 'border-transparent text-fg-2 hover:text-fg'}`}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <Button kind="ghost" size="lg" icon="close" onClick={onClose}>
          <span className="sr-only">Close panel</span>
        </Button>
      </div>
      {/* The key: another panel starts at its top. */}
      <div
        key={value}
        ref={panel}
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-${value}`}
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-color:var(--edge)_transparent] [scrollbar-width:thin]"
      >
        {children}
      </div>
    </aside>
  );
}
