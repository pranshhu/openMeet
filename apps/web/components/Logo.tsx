'use client';

/** The name and its red dot take the tokens of the scope they sit in (`.theme-dark` or `.theme-light`). */
export function Logo({ className = '' }: { className?: string | undefined }) {
  return (
    <span
      className={`inline-flex items-center gap-2 whitespace-nowrap text-xl/6 font-semibold tracking-[-0.02em] text-fg ${className}`}
    >
      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-rec" />
      openMeet
    </span>
  );
}
