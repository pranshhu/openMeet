'use client';

import type { ReactNode } from 'react';
import { guestGuidance } from '@/lib/browser-guidance';
import { isFsAccessSupported } from '@/lib/fs-writer';
import { isRecordingSupported } from '@/lib/recorder';
import { useCopy } from '@/hooks/use-copy';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';

function CopyPageLink(): ReactNode {
  const { state, copy } = useCopy({
    say: { copied: 'Link copied', failed: 'Couldn’t copy. Use the address bar.' },
  });
  return (
    <>
      <Button kind="secondary" size="sm" onClick={() => void copy(location.href)}>
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Couldn’t copy' : 'Copy link to open in Chrome'}
      </Button>
      {/* Outside the button (which never wraps) and not a live region: `say` reads it out. */}
      {state === 'failed' && <p className="basis-full text-sm/5 text-fg-2">Use the address bar.</p>}
    </>
  );
}

/** Browser recording limitation callout for guest lobbies and the check page. */
export function BrowserNote({ isHost }: { isHost: boolean }): ReactNode {
  const canRecord = isRecordingSupported();
  if (isHost) {
    if (canRecord && isFsAccessSupported()) return null;
    return (
      <Callout kind="warn" title="This browser can’t save recordings">
        Recording needs a Chromium browser (Chrome, Edge; Brave works as host only after enabling
        brave://flags/#file-system-access-api). The live call still works — switch browser to record.
      </Callout>
    );
  }
  const g = guestGuidance(canRecord);
  if (!g) return null;
  return (
    <Callout kind="warn" title={g.title} actions={g.copyLink ? <CopyPageLink /> : undefined}>
      {g.text}
    </Callout>
  );
}
