'use client';

import { useEffect } from 'react';
import type { HelpAsk as Ask } from '@openmeet/protocol';
import { announce } from '@/lib/announce';

const button =
  'min-h-11 rounded-full px-3 text-xs font-medium text-white ring-1 ring-white/30 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8] sm:min-h-8';

/**
 * The host's request to this person, asked on their own screen. It takes no
 * focus when it appears, so a person who is speaking or typing is not
 * interrupted, and nothing happens until they press a button. The box counts
 * as part of the device menus, so the press that opens one is not read as a
 * click outside it.
 */
export function HelpAsk({
  ask,
  recording,
  onRestart,
  onChoose,
  onDismiss,
}: {
  /** What the host asked for. */
  ask: Ask;
  /** This page's own capture is running. */
  recording: boolean;
  onRestart: () => void;
  /** Open this person's own list for the device the host named. */
  onChoose: () => void;
  onDismiss: () => void;
}) {
  const device = ask === 'microphone' || ask === 'camera' ? ask : null;
  const sentence = device
    ? `The host asks you to switch ${device}.`
    : `The host asks you to restart your connection. The call drops for a few seconds.${recording ? ' Your recording goes on.' : ''}`;
  // Said politely, not as a question that takes focus: it must not interrupt a person who is speaking or typing.
  useEffect(() => {
    announce(sentence);
  }, [sentence]);
  return (
    <div
      data-picker-container
      className="mb-1 flex max-w-[92vw] flex-wrap items-center justify-center gap-2 self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]"
    >
      <span>{sentence}</span>
      <button type="button" onClick={device ? onChoose : onRestart} className={button}>
        {device ? `Choose ${device}` : 'Restart'}
      </button>
      <button type="button" onClick={onDismiss} className={button}>
        Not now
      </button>
    </div>
  );
}
