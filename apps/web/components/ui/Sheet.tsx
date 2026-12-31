'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { isComposing } from '@/lib/ime';
import { Button } from './Button';
import { Menu, triggerOf } from './Menu';

/**
 * Not modal: the call behind it stays live. It takes the focus itself, as a field in it would bring the keyboard up.
 * With `above` it stands on the bar that it is drawn in, and what is in it decides about the focus.
 */
export function Sheet({
  title,
  onClose,
  above,
  children,
}: {
  title: string;
  onClose: () => void;
  above?: boolean | undefined;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useKeyboardInset(ref);
  // Once: in development this runs twice, and by then the page may have given the focus back to a field.
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current && !above) ref.current?.focus();
    opened.current = true;
  }, []);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label={title}
      tabIndex={-1}
      onKeyDown={(e) => {
        // An open menu closes on the same press, and only it.
        if (e.key === 'Escape' && !isComposing(e) && !e.currentTarget.querySelector('[role="menu"]')) onClose();
      }}
      // The second limit is the ancestor's own height: over the stage a tall status bar is never covered, and over the bar, whose
      // height it is there, the sheet ends inside the window.
      className={`absolute inset-x-0 z-20 flex flex-col rounded-t-2xl border border-hairline bg-float text-fg shadow-elev focus-visible:-outline-offset-2 ${
        above
          ? 'bottom-full max-h-[min(50dvh,100dvh-100%)] pt-[4px] [@media(max-height:20rem)]:max-h-[calc(100dvh-100%)]'
          : 'bottom-[var(--kb,0px)] max-h-[min((100dvh-var(--kb,0px))/2,100%-var(--kb,0px))] border-b-0 pb-[max(0.75rem,env(safe-area-inset-bottom))] [@media(max-height:20rem)]:max-h-[calc(100dvh-var(--kb,0px))]'
      }`}
    >
      {!above && <div aria-hidden="true" className="mx-auto mt-2 mb-3 h-1 w-9 shrink-0 rounded-full bg-edge" />}
      {/* On the bar the key keeps its 48 px with large text too: a low window needs the room for a row. */}
      <div className={`flex shrink-0 items-center justify-between pl-4 ${above ? '[&>button]:min-h-[48px]' : ''}`}>
        <h2 className="min-w-0 text-base/6 font-semibold wrap-anywhere">{title}</h2>
        <Button kind="ghost" size="lg" icon="close" onClick={onClose}>
          <span className="sr-only">Close</span>
        </Button>
      </div>
      {children}
    </div>
  );
}

/** A Menu of the bar as a sheet on the bar, with the keys and the focus rules of Menu. `title` names the sheet, `label` the menu. */
export function MenuSheet({
  open,
  onClose,
  title,
  label = title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  label?: string | undefined;
  children: ReactNode;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  if (!open) return null;
  return (
    <div ref={box} className="contents">
      <Sheet
        above
        title={title}
        onClose={() => {
          // Close goes with the sheet, and Menu gives back only the focus of its own rows.
          triggerOf(box.current?.closest('[data-picker-container]'))?.focus();
          onClose();
        }}
      >
        <Menu open onClose={onClose} label={label} className="min-h-0 overflow-y-auto overscroll-contain px-[8px] pb-[8px] [scrollbar-width:thin]">
          {children}
        </Menu>
      </Sheet>
    </div>
  );
}
