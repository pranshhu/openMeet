'use client';

import type { HelpAsk as Ask } from '@openmeet/protocol';
import { isolate } from './isolate';
import { Notice } from './ui/Notice';

/**
 * The host's request to this person, asked on their own screen. It takes no
 * focus when it appears, so a person who is speaking or typing is not
 * interrupted, and nothing happens until they press a button. The box counts
 * as part of the device menus, so the press that opens one is not read as a
 * click outside it.
 */
export function HelpAsk({
  ask,
  hostName,
  recording,
  onRestart,
  onChoose,
  onDismiss,
}: {
  /** What the host asked for. */
  ask: Ask;
  /** The host's first name, or null. */
  hostName: string | null;
  /** This page's own capture is running. */
  recording: boolean;
  onRestart: () => void;
  /** Open this person's own list for the device the host named. */
  onChoose: () => void;
  onDismiss: () => void;
}) {
  const device = ask === 'microphone' || ask === 'camera' ? ask : null;
  return (
    <Notice
      kind="warn"
      pickerContainer
      title={isolate(`${hostName ?? 'The host'} asks you to ${device ? `switch ${device}` : 'restart your connection'}`, [hostName])}
      text={
        device
          ? 'Pick the one you want to use.'
          : `The call drops for a few seconds.${recording ? ' Your recording goes on.' : ''}`
      }
      actions={[
        { label: device ? `Choose ${device}` : 'Restart', onClick: device ? onChoose : onRestart },
        { label: 'Not now', onClick: onDismiss },
      ]}
    />
  );
}
