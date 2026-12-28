'use client';

import { useEffect, useReducer, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import { Notice } from './ui/Notice';

/** How long the consent line stays up before it collapses to the REC pill. */
export const NOTICE_MS = 8000;

/**
 * Tell everyone in the room that a take started, and what of theirs is saved and where.
 *
 * Two parts on purpose. This line is the announcement: it has to be unmissable at the moment recording starts, so it
 * interrupts a screen reader. The persistent pill in the top bar is the actual disclosure: a notice someone looked
 * away from is not consent, so the state has to stay visible for the whole recording.
 */
export function RecordingNotice({
  recording,
  role,
  companion,
  notRecorded,
  cannotRecord,
  sendLater,
  hostName,
  folderName,
}: {
  recording: boolean;
  role: Role | null;
  /** A Present-only device. */
  companion?: boolean | undefined;
  /** The host set this viewer as not recorded. */
  notRecorded?: boolean | undefined;
  /** A guest's browser that has no way to record. */
  cannotRecord?: boolean | undefined;
  /** A guest's recording stays here during the take and goes to the host after it. */
  sendLater?: boolean | undefined;
  hostName: string | null;
  folderName?: string | null | undefined;
}): ReactNode {
  const [faded, setFaded] = useState(false);
  // Reset at the end of a take, so the next one shows the line in the very commit that says it records.
  if (!recording && faded) setFaded(false);
  if (!recording || faded) return null;

  const computer = `${hostName ?? 'the host'}’s computer`;
  // Consent text: the first that is true of this viewer.
  const line = notRecorded
    ? 'Your camera, microphone, screen and chat are left out.'
    : cannotRecord
      ? `Your browser can’t record, so your camera, microphone and screen are not saved. Your chat is saved on ${computer}, not on a server.`
      : companion
        ? `Your shared screen and chat are saved on ${computer}, not on a server.`
        : role === 'producer'
          ? `Your chat is saved on ${computer}, not on a server.`
          : role === 'host'
            ? `Your camera, microphone, screen and chat are saved to ${folderName ?? 'your folder'} on this computer.`
            : sendLater
              ? `Your camera, microphone and screen stay in this browser and go to ${computer} after the take. Your chat is saved there too, not on a server.`
              : `Your camera, microphone, screen and chat are saved on ${computer}, not on a server.`;
  return (
    <Notice
      kind="toast"
      speak="assertive"
      fadeMs={NOTICE_MS}
      onDismiss={() => setFaded(true)}
      title={<span className="text-base">{`Recording started. ${line}`}</span>}
    />
  );
}

/**
 * The seconds before a take, counted down on screen. Display only: the take
 * starts on the host's own timer whether or not this was ever shown, and the
 * figure is read from this tab's clock.
 */
export function RecordingCountdown({
  endsAt,
  className = 'top-3',
}: {
  /** When the take is due, in this tab's own time; null while nothing is counted. */
  endsAt: number | null;
  /** Where it sits in its positioned parent. */
  className?: string;
}) {
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  // Four times a second, so the figure changes within a quarter of a second
  // of its moment, and not at all once the count is over.
  useEffect(() => {
    if (endsAt === null) return;
    const id = setInterval(() => {
      redraw();
      if (Date.now() >= endsAt) clearInterval(id);
    }, 250);
    return () => clearInterval(id);
  }, [endsAt]);

  const left = endsAt === null ? 0 : Math.ceil((endsAt - Date.now()) / 1000);
  if (left <= 0) return null;
  return (
    <div className={`pointer-events-none absolute inset-x-0 z-30 flex justify-center px-4 ${className}`}>
      <div
        role="status"
        className="rounded-3xl bg-[#3c4043] px-5 py-2.5 text-sm font-medium tabular-nums text-white shadow-2xl"
      >
        {`Recording starts in ${left}`}
      </div>
    </div>
  );
}
