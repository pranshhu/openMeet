import type { ReactNode } from 'react';

/** Round brackets hold the page's own mark, "(Producer)" or "(You)", which is no part of the name. */
export function initials(name: string): string {
  const letters = name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .flatMap((word) => word.match(/\p{L}/u) ?? []);
  return `${letters[0] ?? ''}${letters.slice(1).pop() ?? ''}`.toUpperCase();
}

export function Avatar({ name }: { name: string }): ReactNode {
  return (
    <span
      aria-hidden="true"
      className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-hover text-sm/5 font-semibold tracking-[0.02em] text-fg"
    >
      {initials(name)}
    </span>
  );
}
