'use client';

import type { ReactNode } from 'react';
import { isScreenShareSupported } from '@/lib/screen';
import { CheckLinkCopy } from '@/components/lobby/InviteLinks';
import { Button } from '@/components/ui/Button';
import { Disclosure } from '@/components/ui/Disclosure';

export function MoreWaysToJoin({
  checkLink,
  presentOnly,
}: {
  checkLink?: boolean | undefined;
  presentOnly?: { disabled: boolean; onPress: () => void } | undefined;
}): ReactNode {
  const showPresent = Boolean(presentOnly && isScreenShareSupported());
  if (!checkLink && !showPresent) return null;
  return (
    <Disclosure title="More ways to join">
      {showPresent && presentOnly && (
        /* A quiet alternative, not a twin of Join: picked by mistake, it joins unrecorded. What it does
           is said on screen, not only in a tooltip a phone never shows. */
        <div className="flex flex-col items-center text-center">
          <Button
            kind="ghost"
            disabled={presentOnly.disabled}
            onClick={presentOnly.onPress}
            aria-describedby="present-only-hint"
          >
            Present only
          </Button>
          <span id="present-only-hint" className="text-xs text-fg-2">
            Joins from this device only to share a screen, with no camera or mic.
          </span>
        </div>
      )}
      {checkLink && <CheckLinkCopy />}
    </Disclosure>
  );
}
