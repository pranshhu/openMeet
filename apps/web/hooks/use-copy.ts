'use client';

import { useEffect, useState } from 'react';
import { announce } from '@/lib/announce';
import { copyText } from '@/lib/copy';

export type CopyState = 'idle' | 'copied' | 'failed';

/** What a copy says to a screen reader, when the button's own words are not enough. */
export type CopyWords = { copied: string; failed: string };

// A refusal stays longer: it says what to do instead.
const COPIED_MS = 1500;
const FAILED_MS = 4000;

/**
 * The state of one copy button: idle, then copied or failed once the browser has answered, then
 * idle again. With `persist` it stays until the next copy. Each answer is also said through the
 * announcer: "Copied" (polite) or "Couldn’t copy" (assertive), or the `say` words. `say: false` is
 * for a button inside a live region, which says its own label change.
 */
export function useCopy(options?: { persist?: boolean | undefined; say?: CopyWords | false | undefined }): {
  state: CopyState;
  copy: (text: string) => Promise<boolean>;
} {
  const persist = options?.persist ?? false;
  const say = options?.say;
  // A new object per copy, so the timer restarts when the answer is the same as the last one.
  const [answer, setAnswer] = useState<{ ok: boolean } | null>(null);

  useEffect(() => {
    if (!answer || persist) return;
    const timer = setTimeout(() => setAnswer(null), answer.ok ? COPIED_MS : FAILED_MS);
    return () => clearTimeout(timer);
  }, [answer, persist]);

  async function copy(text: string): Promise<boolean> {
    const ok = await copyText(text);
    setAnswer({ ok });
    if (say !== false) {
      if (ok) announce(say?.copied ?? 'Copied');
      else announce(say?.failed ?? 'Couldn’t copy', 'assertive');
    }
    return ok;
  }

  return { state: !answer ? 'idle' : answer.ok ? 'copied' : 'failed', copy };
}
