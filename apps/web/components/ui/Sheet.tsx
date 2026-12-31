'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { isComposing } from '@/lib/ime';
import { Button } from './Button';

/** Not modal: the call behind it stays live. It takes the focus itself, as a field in it would bring the keyboard up. */
export function Sheet({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useKeyboardInset(ref);
  // Once: in development this runs twice, and by then the page may have given the focus back to a field.
  const opened = useRef(false);
  useEffect(() => {
    if (!opened.current) ref.current?.focus();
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
      // The second limit is the ancestor's own height, so a tall status bar is never covered.
      className="absolute inset-x-0 bottom-[var(--kb,0px)] z-20 flex max-h-[min((100dvh-var(--kb,0px))/2,100%-var(--kb,0px))] [@media(max-height:20rem)]:max-h-[calc(100dvh-var(--kb,0px))] flex-col rounded-t-2xl border border-b-0 border-hairline bg-float pb-[max(0.75rem,env(safe-area-inset-bottom))] text-fg shadow-elev focus-visible:-outline-offset-2"
    >
      <div aria-hidden="true" className="mx-auto mt-2 mb-3 h-1 w-9 shrink-0 rounded-full bg-edge" />
      <div className="flex shrink-0 items-center justify-between pl-4">
        <h2 className="min-w-0 text-base/6 font-semibold wrap-anywhere">{title}</h2>
        <Button kind="ghost" size="lg" icon="close" onClick={onClose}>
          <span className="sr-only">Close</span>
        </Button>
      </div>
      {children}
    </div>
  );
}
