'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { copyText } from '@/lib/copy';
import { isScreenShareSupported } from '@/lib/screen';
import { roomLink } from '@/components/CopyButton';
import { CheckLinkCopy } from '@/components/lobby/InviteLinks';
import { Button } from '@/components/ui/Button';
import { Disclosure } from '@/components/ui/Disclosure';

// `query` is the flag RoomView reads from the address. Each line says what happens to whoever opens the
// link: sent to a guest by mistake, some of them join that guest unrecorded.
const LINKS = [
  {
    query: 'producer=1',
    title: 'Invite someone to watch',
    line: 'They watch and chat. Only their name and chat are saved.',
    copied: 'Producer link copied.',
  },
  {
    query: 'present=1',
    title: 'Copy Present-only link',
    line: 'Shares a screen only. No camera or mic.',
    copied: 'Present-only link copied.',
  },
  {
    query: 'audio=1',
    title: 'Copy microphone-only link',
    line: 'No camera. Sound and any shared screen can be recorded. For rooms of 5 to 8.',
    copied: 'Microphone-only link copied.',
  },
  {
    query: 'view=host',
    title: 'Copy host view link',
    line: 'Your camera and sound alone, no controls. For OBS.',
    copied: 'Host view link copied.',
  },
  {
    query: 'view=stage',
    title: 'Use in OBS',
    line: 'Copy a link with no controls',
    copied: 'Stage view link copied.',
  },
  {
    query: 'solo=1',
    title: 'Copy record-alone link',
    line: 'Records on their own. Sends it to you later.',
    copied: 'Record-alone link copied.',
  },
] as const;

function LinkRows(): ReactNode {
  const [result, setResult] = useState<{ link: (typeof LINKS)[number]; ok: boolean } | null>(null);
  const line = useRef<HTMLParagraphElement>(null);
  // Under six rows, in a popover that scrolls, it can be out of sight.
  useEffect(() => {
    if (result) line.current?.scrollIntoView?.({ block: 'nearest' });
  }, [result]);
  return (
    <>
      <div className="-mx-2 flex flex-col">
        {LINKS.map((link) => (
          <button
            key={link.query}
            type="button"
            onClick={() => void copyText(`${roomLink()}?${link.query}`).then((ok) => setResult({ link, ok }))}
            className="block min-h-11 w-full rounded-lg px-2 py-2 text-left wrap-anywhere hover:bg-hover"
          >
            <span className="block text-sm/5 font-semibold text-fg">{link.title}</span>
            <span className="block text-sm/5 text-fg-2">{link.line}</span>
          </button>
        ))}
      </div>
      {/* Mounted with the rows, and only its text changes, so a screen reader hears what a copy did. */}
      <p ref={line} role="status" className={`text-sm/5 ${!result ? 'text-fg-2' : result.ok ? 'text-ok' : 'text-warn'}`}>
        {!result
          ? 'To record someone, send the invite link.'
          : result.ok
            ? result.link.copied
            : `Couldn’t copy. Add ?${result.link.query} to this page’s address.`}
      </p>
    </>
  );
}

export function MoreWaysToJoin({
  checkLink,
  links,
  presentOnly,
}: {
  checkLink?: boolean | undefined;
  /** The six links that are the room's link with one flag. */
  links?: boolean | undefined;
  presentOnly?: { disabled: boolean; onPress: () => void } | undefined;
}): ReactNode {
  const present = isScreenShareSupported() ? presentOnly : undefined;
  if (!checkLink && !links && !present) return null;
  return (
    <Disclosure title="More ways to join">
      {present && (
        /* A quiet alternative, not a twin of Join: picked by mistake, it joins unrecorded. What it does
           is said on screen, not only in a tooltip a phone never shows. */
        <div className="flex flex-col items-center text-center">
          <Button
            kind="ghost"
            disabled={present.disabled}
            onClick={present.onPress}
            aria-describedby="present-only-hint"
          >
            Present only
          </Button>
          <span id="present-only-hint" className="text-xs text-fg-2">
            Joins from this device only to share a screen, with no camera or mic.
          </span>
        </div>
      )}
      {links && <LinkRows />}
      {checkLink && <CheckLinkCopy />}
    </Disclosure>
  );
}
