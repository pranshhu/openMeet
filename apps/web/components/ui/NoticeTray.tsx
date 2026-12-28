import type { ReactNode } from 'react';

/**
 * Where the call's notices float: over the stage, in its positioned parent, so none of them moves it. It only lays
 * out, by each Notice's `data-kind`: alerts, knocks and offers, and warnings under the status bar, toasts above the
 * control bar. Over the host's logo, and over the side panels too while it holds an alert.
 */
export function NoticeTray({
  covered,
  children,
}: {
  /** On a phone, chat or the summary covers the control bar: the toasts go to the top, off the message field. */
  covered: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      data-testid="notice-tray"
      className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center px-4 pt-4 pb-2 has-[>[data-kind=alert]]:z-50 *:data-[kind=alert]:order-1 *:data-[kind=knock]:order-2 *:data-[kind=offer]:order-2 *:data-[kind=toast]:order-5 *:data-[kind=warn]:order-3"
    >
      <div className={`order-4 flex-1 ${covered ? 'hidden sm:block' : ''}`} />
      {children}
    </div>
  );
}
