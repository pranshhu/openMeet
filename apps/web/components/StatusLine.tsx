import type { ReactNode } from 'react';
import { Icon } from './Icon';

const DOT = {
  ok: ['bg-ok', '✓'],
  warn: ['bg-warn', '!'],
  rec: ['bg-rec', ''],
  wait: ['bg-fg-3', '…'],
} as const;

/** The dot carries a mark too, so the state is not told by colour alone. */
export function StatusDot({ dot }: { dot: keyof typeof DOT }): ReactNode {
  const [tone, mark] = DOT[dot];
  return (
    <span
      aria-hidden
      className={`inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] leading-none font-bold text-bg ${tone}`}
    >
      {mark}
    </span>
  );
}

/** The box of what a press on the line opens, on the bar's own edge. */
export const LINE_PANEL =
  'absolute top-full right-4 z-40 max-h-[60dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-hairline bg-float p-3 text-sm text-fg shadow-elev min-[861px]:right-14';

/** The one line at the right of the status bar. With `details` a press opens them under it. */
export function StatusLine({
  dot,
  text,
  details,
  testId,
}: {
  dot: keyof typeof DOT | null;
  text: ReactNode;
  details?: ReactNode;
  testId?: string | undefined;
}): ReactNode {
  const line = (
    <>
      {dot && <StatusDot dot={dot} />}
      {/* The words do not fit beside the clock on a phone; they stay for screen readers. */}
      <span className="sr-only sm:not-sr-only">{text}</span>
    </>
  );
  if (!details) return <span className="inline-flex min-w-0 items-center gap-2 text-sm font-semibold text-fg">{line}</span>;
  return (
    <details
      data-testid={testId}
      className="group/line min-w-0"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !e.currentTarget.open) return;
        e.currentTarget.open = false;
        e.currentTarget.querySelector('summary')?.focus();
      }}
    >
      {/* 44px to tap on a phone; the negative margin keeps the status bar from growing. From sm up the words can take two lines. */}
      <summary className="-my-2 sm:my-0 inline-flex min-h-11 min-w-11 cursor-pointer list-none items-center justify-center gap-2 rounded-lg px-2 text-sm font-semibold text-fg hover:bg-hover sm:min-h-8 sm:px-3 [&::-webkit-details-marker]:hidden">
        {line}
        <Icon
          name="expand_more"
          size={16}
          className="hidden shrink-0 transition-transform group-open/line:rotate-180 motion-reduce:transition-none sm:block"
        />
      </summary>
      {details}
    </details>
  );
}
