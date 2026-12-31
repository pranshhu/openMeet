'use client';

import { useSyncExternalStore } from 'react';

const query = () => window.matchMedia?.('(max-width: 639px)');

function onChange(listener: () => void): () => void {
  const narrow = query();
  narrow?.addEventListener?.('change', listener);
  return () => narrow?.removeEventListener?.('change', listener);
}

/** Without change events the answer could go stale, so it is false there. */
function isNarrow(): boolean {
  const narrow = query();
  return !!narrow?.addEventListener && narrow.matches;
}

/**
 * Whether the window is a phone's width, in pixels. Tailwind's `sm` is 40rem, so with a browser font size other
 * than 16 px the two part: what goes with a phone's sheet asks this, never `sm:`.
 */
export function useNarrow(): boolean {
  return useSyncExternalStore(onChange, isNarrow, () => false);
}
