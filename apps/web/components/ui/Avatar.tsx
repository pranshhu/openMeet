import type { ReactNode } from 'react';

/** The first letter of the first and of the last word, skipping what is in brackets: "Lee Park (Producer)" is LP. */
export function initials(name: string): string {
  const letters = name
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .flatMap((word) => word.match(/\p{L}/u) ?? []);
  return `${letters[0] ?? ''}${letters.slice(1).pop() ?? ''}`.toUpperCase();
}

/** A person's initials on a 40 px disc. Hidden from a screen reader: the text beside it carries the name. */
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
