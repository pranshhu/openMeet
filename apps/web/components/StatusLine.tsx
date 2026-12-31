import type { ReactNode } from 'react';
import { Icon } from './Icon';

const DOT = {
  ok: ['bg-ok', '✓'],
  warn: ['bg-warn', '!'],
  rec: ['bg-rec', '!'],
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

/** The box of what a press on the line opens, on the bar's own edge. Over a red notice: on a phone both are at the top. */
export const LINE_PANEL =
  'absolute top-full right-4 z-60 max-h-[60dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-hairline bg-float p-3 text-sm text-fg shadow-elev min-[861px]:right-14';

/** The id of the line that is a button: the panel it opened gives the focus back to it. */
export const STATUS_LINE = 'status-line';

/** 44px to tap on a phone; the negative margin keeps the status bar from growing. From sm up the words can take two lines. */
const KEY =
  '-my-2 sm:my-0 inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 rounded-lg px-2 text-left text-sm font-semibold text-fg hover:bg-hover sm:min-h-8 sm:px-3';

/** The one line at the right of the status bar. With `details` a press opens them under it; with `press` it opens a panel elsewhere. */
export function StatusLine({
  dot,
  text,
  details,
  press,
  testId,
}: {
  dot: keyof typeof DOT | null;
  text: ReactNode;
  details?: ReactNode;
  press?: { open: boolean; onPress: () => void } | undefined;
  testId?: string | undefined;
}): ReactNode {
  const line = (
    <>
      {dot && <StatusDot dot={dot} />}
      {/* The words do not fit beside the clock on a phone; they stay for screen readers. */}
      <span className="max-sm:in-data-clock:sr-only">{text}</span>
    </>
  );
  const chevron = (
    <Icon
      name="expand_more"
      size={16}
      // On a phone the clock of a take needs the room.
      className="shrink-0 transition-transform group-open/line:rotate-180 group-aria-expanded/line:rotate-180 motion-reduce:transition-none max-sm:in-data-clock:hidden"
    />
  );
  if (press) {
    return (
      <button
        type="button"
        id={STATUS_LINE}
        data-testid={testId}
        aria-expanded={press.open}
        onClick={press.onPress}
        className={`group/line ${KEY} ${press.open ? 'bg-control' : ''}`}
      >
        {line}
        {chevron}
      </button>
    );
  }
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
      <summary className={`${KEY} list-none [&::-webkit-details-marker]:hidden`}>
        {line}
        {chevron}
      </summary>
      {details}
    </details>
  );
}
