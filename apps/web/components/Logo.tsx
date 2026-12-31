'use client';

/**
 * With no `tone` the name and its red dot take the tokens of the scope they sit in (`.theme-dark` or
 * `.theme-light`). A given `tone` keeps its fixed colours until the screen that draws it moves to a scope.
 */
export function Logo({
  mark,
  tone,
  className = '',
}: {
  /** The red dot in a circle alone, for a bar with no room for the name. */
  mark?: boolean | undefined;
  tone?: 'light' | 'dark' | undefined;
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
  if (tone === undefined) {
    return (
      <span
        className={`inline-flex items-center gap-2 whitespace-nowrap text-xl/6 font-semibold tracking-[-0.02em] text-fg ${className}`}
      >
        <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-rec" />
        openMeet
      </span>
    );
  }
  const isDark = tone === 'dark';
  return (
    <span
      className={`text-[22px] font-medium tracking-tight ${isDark ? 'text-white' : 'text-[#202124]'} ${className}`}
    >
      open<span className={isDark ? 'text-[#8ab4f8]' : 'text-[#0b57d0]'}>Meet</span>
    </span>
  );
}
