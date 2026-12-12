'use client';

import type { ReactNode } from 'react';
import { setSingleKeys, useSingleKeys } from '@/hooks/use-single-keys';
import { focusRing } from './classes';

// The call's list of shortcuts has this box too, but its button is hidden under 640px.
export function SingleKeysSwitch(): ReactNode {
  const singleKeys = useSingleKeys();
  return (
    <div className="flex flex-col items-center">
      <label className="inline-flex min-h-11 cursor-pointer items-center gap-2.5 text-sm">
        <input
          type="checkbox"
          checked={singleKeys}
          onChange={(e) => setSingleKeys(e.target.checked)}
          aria-describedby="single-keys-hint"
          className={`h-4 w-4 shrink-0 ${focusRing}`}
        />
        Single-key shortcuts
      </label>
      <span id="single-keys-hint" className="text-xs text-[#5f6368]">
        A, V, C, T, M, N and ? in the call. Turn off if you use voice control or dictation.
      </span>
    </div>
  );
}
