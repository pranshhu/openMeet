'use client';

import { useRef, type ReactNode } from 'react';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';

/** No `z-index`: it would hold every Notice on one layer, and an open bar menu goes over some and under others. */
export function NoticeTray({
  covered,
  chatSheet,
  last,
  children,
}: {
  /** On a phone chat or the summary hides the bar. Chat that is no sheet has its close button at the top, so the notices start under it. */
  covered: boolean;
  /** On a phone only chat's sheet is open: the top is free, so the notices start there. */
  chatSheet?: boolean | undefined;
  last?: ReactNode;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useKeyboardInset(ref);
  return (
    <div
      ref={ref}
      // The top edge of Sheet: its max-height plus the keyboard.
      className={`pointer-events-none absolute inset-x-0 top-0 flex flex-col pb-2 ${chatSheet ? 'bottom-[min((100dvh+var(--kb,0px))/2,100%)] [@media(max-height:20rem)]:bottom-[100dvh]' : 'bottom-0'}`}
    >
      <div
        data-testid="notice-tray"
        className={`pointer-events-none flex min-h-0 flex-col items-center overflow-y-auto overscroll-contain px-4 pt-4 *:data-[kind=alert]:order-1 *:data-[kind=knock]:order-2 *:data-[kind=offer]:order-2 *:data-[kind=toast]:order-5 *:data-[kind=warn]:order-3 ${covered ? 'sm:flex-1' : 'flex-1'} ${covered && !chatSheet ? 'max-sm:pt-18' : ''}`}
      >
        <div className={`order-4 flex-1 ${covered ? 'hidden sm:block' : ''}`} />
        {children}
      </div>
      {/* Outside the box that scrolls, so nothing clips it and it covers no other notice's button. */}
      {last && <div className="flex shrink-0 flex-col items-center px-4">{last}</div>}
    </div>
  );
}
