'use client';

import type { ReactNode } from 'react';
import { setSingleKeys, useSingleKeys } from '@/hooks/use-single-keys';
import { Switch } from '@/components/ui/Switch';

export function SingleKeysSwitch(): ReactNode {
  const singleKeys = useSingleKeys();
  return (
    <div className="w-full text-left [&_label]:min-h-11">
      <Switch
        label="Single-key shortcuts"
        hint="A, V, C, T, M, N and ? work on their own. Turn this off if you use voice control or dictation."
        checked={singleKeys}
        onChange={setSingleKeys}
      />
    </div>
  );
}
