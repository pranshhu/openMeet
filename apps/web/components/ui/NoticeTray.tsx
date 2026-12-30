import type { ReactNode } from 'react';

/** No `z-index`: it would hold every Notice on one layer, and an open bar menu goes over some and under others. */
export function NoticeTray({
  covered,
  chatSheet,
  children,
}: {
  /** On a phone chat or the summary hides the bar. The summary's close button is at the top, so the notices start under it. */
  covered: boolean;
  /** On a phone only chat's sheet is open: the top is free, so the notices start there. */
  chatSheet?: boolean | undefined;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid="notice-tray"
      className={`pointer-events-none absolute inset-0 flex flex-col items-center px-4 pt-4 pb-2 *:data-[kind=alert]:order-1 *:data-[kind=knock]:order-2 *:data-[kind=offer]:order-2 *:data-[kind=toast]:order-5 *:data-[kind=warn]:order-3 ${covered && !chatSheet ? 'max-sm:pt-18' : ''}`}
    >
      <div className={`order-4 flex-1 ${covered ? 'hidden sm:block' : ''}`} />
      {children}
    </div>
  );
}
