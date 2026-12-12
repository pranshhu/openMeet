'use client';

import { useEffect, useState } from 'react';
import { copyText } from '@/lib/copy';

export type CopyState = 'idle' | 'copied' | 'failed';

// A refusal stays longer: it says what to do instead.
const COPIED_MS = 1500;
const FAILED_MS = 4000;

/**
 * The state of one copy button: idle, then copied or failed once the browser has answered, then
 * idle again. With `persist` it stays until the next copy.
 */
export function useCopy(options?: { persist?: boolean | undefined }): {
  state: CopyState;
  copy: (text: string) => Promise<boolean>;
} {
  const persist = options?.persist ?? false;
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
    return ok;
  }

  return { state: !answer ? 'idle' : answer.ok ? 'copied' : 'failed', copy };
}
