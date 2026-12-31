'use client';

/** The name and its red dot take the tokens of the scope they sit in (`.theme-dark` or `.theme-light`). */
export function Logo({
  mark,
  className = '',
}: {
  /** The red dot in a circle alone, for a bar with no room for the name. */
  mark?: boolean | undefined;
  className?: string | undefined;
}) {
  if (mark) {
    return (
      <span className={`inline-flex size-[32px] items-center justify-center rounded-full border border-hairline bg-control ${className}`}>
        <span aria-hidden="true" className="size-[12px] rounded-full bg-rec" />
        <span className="sr-only">openMeet</span>
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center gap-2 whitespace-nowrap text-xl/6 font-semibold tracking-[-0.02em] text-fg ${className}`}
    >
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-rec" />
      openMeet
    </span>
  );
}
