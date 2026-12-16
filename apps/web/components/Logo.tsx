'use client';

/**
 * With no `tone` the name and its red dot take the tokens of the scope they sit in (`.theme-dark` or
 * `.theme-light`). A given `tone` keeps its fixed colours until the screen that draws it moves to a scope.
 */
export function Logo({
  tone,
  className = '',
}: {
  tone?: 'light' | 'dark' | undefined;
  className?: string | undefined;
}) {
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

/** The light pages' header: the logo top-left, exactly where the landing page puts it, linking home. */
export function SiteHeader() {
  return (
    <header className="px-4 pt-[18px] min-[861px]:px-14 min-[861px]:pt-7">
      <a
        href="/"
        aria-label="openMeet home"
        className="inline-block rounded-md focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0b57d0]"
      >
        <Logo tone="light" />
      </a>
    </header>
  );
}
