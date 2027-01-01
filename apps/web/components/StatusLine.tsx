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

/** The box of what a press on the line opens, on the edge of the bar or, on a phone, of the line's own row. Over a red notice: there both are at the top. */
export const LINE_PANEL =
  'absolute top-full right-4 max-[640px]:left-4 max-[640px]:mx-auto z-60 max-h-[60dvh] max-[640px]:max-h-[45dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-hairline bg-float p-3 text-sm text-fg shadow-elev min-[53.8125rem]:right-14';

/** The id of the line that can be pressed: the panel it opened gives the focus back to it, and it keeps the focus where it moves. */
export const STATUS_LINE = 'status-line';

/** The dot and the words, which wrap beside it. The padding makes one line of them 44px to tap on a phone; the
    focus ring is inside it there, or it would cross the sentence under the line. */
const LINE = 'inline-flex min-w-0 items-start gap-2 text-left text-sm font-semibold text-fg max-[640px]:py-3';
const KEY = `${LINE} min-h-11 min-w-11 cursor-pointer justify-center rounded-lg px-3 py-3 hover:bg-hover min-[640px]:min-h-8 min-[640px]:py-1.5 max-[640px]:focus-visible:-outline-offset-[0.7rem]`;

/** The one line at the right of the status bar, or on a phone above the pictures. With `details` a press opens them under it; with `press` it opens a panel elsewhere. */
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
      {dot && (
        <span className="mt-0.5 flex shrink-0">
          <StatusDot dot={dot} />
        </span>
      )}
      <span className="min-w-0 wrap-anywhere">{text}</span>
    </>
  );
  const chevron = (
    <Icon
      name="expand_more"
      size={16}
      className="mt-0.5 shrink-0 transition-transform group-open/line:rotate-180 group-aria-expanded/line:rotate-180 motion-reduce:transition-none"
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
  if (!details) return <span className={LINE}>{line}</span>;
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
      <summary id={STATUS_LINE} className={`${KEY} list-none [&::-webkit-details-marker]:hidden`}>
        {line}
        {chevron}
      </summary>
      {details}
    </details>
  );
}
