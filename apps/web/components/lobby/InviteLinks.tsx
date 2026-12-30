'use client';

import type { ReactNode } from 'react';
import { useCopy } from '@/hooks/use-copy';
import { Icon } from '@/components/Icon';
import { focusRing } from './classes';

/** The room link with ?check=1: the lobby's checks, with no way into the room. */
export function CheckLinkCopy(): ReactNode {
  const { state, copy } = useCopy({
    say: { copied: 'Copied', failed: 'Couldn’t copy. Add ?check=1 to this page’s address.' },
  });
  return (
    <div className="flex flex-col items-center text-center">
      <button
        type="button"
        onClick={() => void copy(`${location.origin}${location.pathname}?check=1`)}
        aria-describedby="check-link-hint"
        className="inline-flex min-h-11 items-center gap-2 rounded-full px-4 text-sm font-medium text-link transition-colors hover:bg-hover"
      >
        <Icon name={state === 'copied' ? 'check' : 'copy'} size={18} />
        {state === 'copied' ? 'Link copied' : state === 'failed' ? 'Couldn’t copy' : 'Copy check link'}
      </button>
      {state === 'failed' && <p className="text-sm/5 text-fg-2">Add ?check=1 to this page’s address.</p>}
      <span id="check-link-hint" className="text-xs text-fg-2">
        A guest opens it to test their camera and mic before the call, without joining.
      </span>
    </div>
  );
}

export function InviteLinks({ slug, isHost }: { slug: string; isHost: boolean }): ReactNode {
  const inviteCopy = useCopy();

  function copyLink() {
    void inviteCopy.copy(`${location.origin}${location.pathname}`);
  }

  return (
    <>
      <button
        type="button"
        onClick={copyLink}
        className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
      >
        <Icon name={inviteCopy.state === 'copied' ? 'check' : 'copy'} size={18} />
        {inviteCopy.state === 'copied'
          ? 'Link copied'
          : inviteCopy.state === 'failed'
            ? 'Couldn’t copy — use the address bar'
            : 'Copy invite link'}
      </button>
      {isHost && <CheckLinkCopy />}
      <p className="text-xs text-[#5f6368]">Room: {slug}</p>
    </>
  );
}
