'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { heard } from './Notice';

/** The top edge of Sheet, for what ends above it: its max-height plus the keyboard, `--kb`. */
export const ABOVE_SHEET = 'bottom-[min((100dvh+var(--kb,0px))/2,100%)] [@media(max-height:20rem)]:bottom-[100dvh]';

/** No `z-index`: it would hold every Notice on one layer, and an open bar menu goes over some and under others. */
export function NoticeTray({
  covered,
  chatSheet,
  last,
  children,
}: {
  /** On a phone an open panel hides the bar, all but the Show tab. */
  covered: boolean;
  /** On a phone the open panel is a sheet: the notices end above it, and start at the top. */
  chatSheet?: boolean | undefined;
  last?: ReactNode;
  children: ReactNode;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useKeyboardInset(ref);
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(new WeakMap<Element, string | null>());
  // No dependency list: a child decides for itself whether it draws an alert.
  useEffect(() => {
    const el = box.current!;
    // Read once: a change of size can be heard after the tray has gone and before this effect is cleaned up.
    const stage = ref.current!.parentElement!;
    const alerts = [...el.querySelectorAll<HTMLElement>('[data-kind=alert]')];
    const measure = () => {
      const lowest = alerts.at(-1);
      // The difference is a sideways scrollbar, which a wide toast brings.
      const room = lowest ? lowest.offsetTop + lowest.offsetHeight + el.offsetHeight - el.clientHeight : 0;
      // On the element the tray sits in, where what lies on the stage starts under the alerts too.
      stage.style.setProperty('--alerts', `${room}px`);
    };
    measure();
    // As it is heard: seconds that count on do not make another alert.
    const came = alerts.find((a) => shown.current.get(a) !== heard(a).textContent);
    for (const a of alerts) shown.current.set(a, heard(a).textContent);
    came?.scrollIntoView?.({ block: 'nearest' });
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    for (const a of alerts) watch.observe(a);
    return () => watch.disconnect();
  });
  return (
    <div
      ref={ref}
      role="region"
      aria-label="Notices"
      // The note field (MarkerNote) is at the top on a phone and at the bottom from sm, and keeps its place free,
      // unless something on the stage is above it there: `--note-room`. `--dock` is the height of the teleprompter's text at the bottom.
      className={`pointer-events-none absolute inset-x-0 top-0 flex flex-col pb-2 ${covered ? '' : 'max-sm:peer-data-note:top-[var(--note-room,4rem)]'} sm:peer-data-note:bottom-[calc(var(--dock,0px)+4.5rem)] ${chatSheet ? ABOVE_SHEET : 'bottom-[var(--dock,0px)]'}`}
    >
      <div
        ref={box}
        data-testid="notice-tray"
        // A warning lies over your own tile on a phone, not over the other person's. By px, as the sheets are.
        // As high as the alerts, so that a low stage does not clip them: they lie over the bar. The limit keeps many of them scrolling.
        className={`pointer-events-none relative flex flex-col items-center overflow-y-auto overscroll-contain px-4 pt-4 *:data-[kind=alert]:order-1 *:data-[kind=knock]:order-2 *:data-[kind=offer]:order-2 *:data-[kind=toast]:order-5 *:data-[kind=warn]:order-3 ${covered || chatSheet ? '' : 'max-[640px]:*:data-[kind=warn]:order-5'} ${covered ? 'min-h-0 sm:min-h-[min(var(--alerts),15rem)] sm:flex-1' : 'min-h-[min(var(--alerts),15rem)] flex-1'} ${covered && !chatSheet ? 'max-sm:pt-18' : ''}`}
      >
        <div className={`order-4 flex-1 ${covered ? 'hidden sm:block' : ''}`} />
        {children}
      </div>
      {/* Outside the box that scrolls, so nothing clips it and it covers no other notice's button. */}
      {last && <div className="flex shrink-0 flex-col items-center px-4">{last}</div>}
    </div>
  );
}
