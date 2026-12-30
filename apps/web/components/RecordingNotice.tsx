'use client';

import { useEffect, useReducer, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import { Notice } from './ui/Notice';
import { Button } from './ui/Button';

/** After it the REC pill alone says that a take runs. */
export const NOTICE_MS = 8000;

/** The announcement only: a notice someone looked away from is not consent, so the REC pill stays up for the take. */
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
  companion?: boolean | undefined;
  /** The host set this viewer as not recorded. */
  notRecorded?: boolean | undefined;
  cannotRecord?: boolean | undefined;
  sendLater?: boolean | undefined;
  hostName: string | null;
  folderName?: string | null | undefined;
}): ReactNode {
  const [faded, setFaded] = useState(false);
  // Reset at the end of a take, so the next one shows the line in the very commit that says it records.
  if (!recording && faded) setFaded(false);
  if (!recording || faded) return null;

  const computer = <>{hostName ? <bdi>{hostName}</bdi> : 'the host'}’s computer</>;
  const line = notRecorded
    ? 'Your camera, microphone, screen and chat are left out.'
    : cannotRecord
      ? <>Your browser can’t record, so your camera, microphone and screen are not saved. Your chat is saved on {computer}, not on a server.</>
      : companion
        ? <>Your shared screen and chat are saved on {computer}, not on a server.</>
        : role === 'producer'
          ? <>Your chat is saved on {computer}, not on a server.</>
          : role === 'host'
            ? `Your camera, microphone, screen and chat are saved to ${folderName ?? 'your folder'} on this computer.`
            : sendLater
              ? <>Your voice and chat are saved on {computer}, not on a server. Your full-quality recording (camera, microphone and screen) stays in this browser and goes there after the take.</>
              : <>Your camera, microphone, screen and chat are saved on {computer}, not on a server.</>;
  return (
    <Notice
      kind="toast"
      speak="assertive"
      fadeMs={NOTICE_MS}
      onDismiss={() => setFaded(true)}
      title={<span className="text-base">Recording started. {line}</span>}
    />
  );
}

function useSecondsLeft(endsAt: number | null): number {
  const [, redraw] = useReducer((n: number) => n + 1, 0);

  // Four times a second, so the figure changes within a quarter of a second
  // of its moment, and not at all once the count is over.
  useEffect(() => {
    if (endsAt === null || Date.now() >= endsAt) return;
    const id = setInterval(() => {
      redraw();
      if (Date.now() >= endsAt) clearInterval(id);
    }, 250);
    return () => clearInterval(id);
  }, [endsAt]);

  return endsAt === null ? 0 : Math.ceil((endsAt - Date.now()) / 1000);
}

/** The whole seconds left before a take, with its own redraw so the bar stays still. */
export function CountdownLeft({ endsAt }: { endsAt: number | null }): ReactNode {
  const left = useSecondsLeft(endsAt);
  return left > 0 ? left : null;
}

/** Scrim over the stage before a take; the status bar speaks the count for screen readers. */
export function CountdownOverlay({
  endsAt,
  host,
  hostName,
  onCancel,
}: {
  endsAt: number | null;
  host: boolean;
  hostName: string | null;
  onCancel?: (() => void) | undefined;
}): ReactNode {
  const left = useSecondsLeft(endsAt);
  if (left <= 0) return null;
  return (
    <div
      role={host ? 'status' : 'alert'}
      className="absolute inset-0 z-20 flex items-center justify-center bg-scrim p-4"
    >
      <div className="flex flex-col items-center gap-4 text-center">
        <div
          aria-hidden="true"
          className="flex size-30 items-center justify-center rounded-full border-2 border-rec text-[3.5rem]/[3.75rem] font-semibold tabular-nums text-fg"
        >
          {left}
        </div>
        <div className="text-xl/7 font-semibold tracking-[-0.006em] text-fg">
          {host ? (
            'Recording starts'
          ) : hostName ? (
            <>
              <bdi>{hostName}</bdi> is starting the recording
            </>
          ) : (
            'The host is starting the recording'
          )}
        </div>
        {host && onCancel && (
          <Button kind="secondary" onClick={onCancel}>
            Cancel
          </Button>
        )}
      </div>
    </div>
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
  const left = useSecondsLeft(endsAt);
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
