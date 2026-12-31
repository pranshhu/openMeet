'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import { VideoTile } from './VideoTile';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { RoleLinks } from './RoleLinks';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';
import { RecBadge } from './ui/RecBadge';
import { useCopy, type CopyState } from '@/hooks/use-copy';
import { announce } from '@/lib/announce';
import { hostMessage } from '@/lib/host-message';

const STILL_WAITING_MS = 45_000;

const copyWords = (state: CopyState) =>
  state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : 'Copy a message for the host';

export function WaitingRoom({
  role,
  localStream,
  localName,
  onLeave,
  onToggleMic,
  onToggleCam,
  title,
  note,
  busy = false,
  onContinueAlone,
  extra,
  waitingRoom,
  waitingFor,
  afterTake,
  recording = false,
  camAfterShare,
}: {
  role: Role | null;
  localStream: MediaStream | null;
  localName: string;
  onLeave: () => void;
  onToggleMic?: (on: boolean) => void;
  onToggleCam?: (on: boolean) => void;
  /** Override the heading and copy, e.g. after everyone else left. */
  title?: string;
  note?: string;
  /** Show a spinner above the heading while the call connects. */
  busy?: boolean;
  /** A host who can record: go on to the call screen without waiting for anyone. */
  onContinueAlone?: () => void;
  /** Drawn under the buttons, in the same column. */
  extra?: ReactNode;
  /** Host: the room's waiting room is on, so guests wait at the door. */
  waitingRoom?: boolean | undefined;
  /** A guest waits for the host to let them in (after 45 s, a message for the host), or for the host to arrive. */
  waitingFor?: 'let-in' | 'host' | undefined;
  /** A take has run in this room: the guest's badge says the host records this call. */
  afterTake?: boolean | undefined;
  /** A take runs in this room: a guest's browser can record before the call screen is up, so the badge says REC. */
  recording?: boolean;
  /** What Camera returns to when a phone's rear camera share ends; null or absent when there is none. */
  camAfterShare?: boolean | null | undefined;
}) {
  const inviteCopy = useCopy();
  const hostCopy = useCopy();
  const [stillWaiting, setStillWaiting] = useState(false);
  // Seeded from the tracks, so what is set in the lobby or here carries on. During a phone's
  // rear camera share the front track is off, so the camera starts from the kept choice.
  const [micOn, setMicOn] = useState(() => localStream?.getAudioTracks().some((t) => t.enabled) ?? false);
  const [camOn, setCamOn] = useState(
    () => camAfterShare ?? localStream?.getVideoTracks().some((t) => t.enabled) ?? false
  );
  const hasMic = !!onToggleMic && (localStream?.getAudioTracks().length ?? 0) > 0;
  const hasCam = !!onToggleCam && (localStream?.getVideoTracks().length ?? 0) > 0;
  const isHost = role === 'host';
  const letIn = !isHost && waitingFor === 'let-in';

  useEffect(() => {
    if (!letIn) return;
    const timer = setTimeout(() => {
      setStillWaiting(true);
      announce('Still waiting? The host may not have seen your request.');
    }, STILL_WAITING_MS);
    // RoomView draws every waiting screen with this one instance: a guest back at the door waits 45 s again.
    return () => {
      clearTimeout(timer);
      setStillWaiting(false);
    };
  }, [letIn]);

  // The room's link: no query, so a producer link is never handed on.
  const roomLink = () => `${location.origin}${location.pathname}`;

  function copyLink() {
    void inviteCopy.copy(roomLink());
  }

  const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]';
  // The lobby's toggles: dark glass with a light rim reads over a bright room too.
  const pill = `inline-flex h-11 w-11 items-center justify-center rounded-full shadow-md transition-colors sm:h-12 sm:w-12 ${focus}`;
  const pillOn = 'bg-black/45 text-white ring-1 ring-white/60 backdrop-blur-sm hover:bg-black/60';
  // A self-view reads naturally mirrored; a rear camera shows the world, not you.
  const rearCamera = localStream?.getVideoTracks()[0]?.getSettings?.().facingMode === 'environment';
  const leave = (
    <Button kind="link" quiet size="lg" onClick={onLeave}>
      Leave
    </Button>
  );

  return (
    // min-h, not h: on a short screen the page scrolls instead of pushing the
    // heading out of reach above the top.
    <div className="theme-dark relative flex min-h-dvh flex-col bg-bg text-fg">
      {/* Wraps on a phone, where the logo and the badge do not fit on one line. */}
      <header className="flex min-h-14 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 sm:min-h-18 sm:px-6 min-[861px]:grid min-[861px]:grid-cols-[1fr_auto_1fr]">
        <a href="/" aria-label="openMeet home" className="inline-flex justify-self-start rounded-lg">
          <Logo />
        </a>
        {/* Always mounted and live, as the call's status bar: a screen reader hears that a take runs. */}
        <div aria-live="polite" className="flex">
          {role === 'guest' && <RecBadge state={recording ? 'recording' : 'guest-idle'} afterTake={afterTake} />}
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center gap-6 px-4 pb-10 lg:flex-row lg:gap-12">
        <div className="relative w-full max-w-2xl">
          <VideoTile
            stream={localStream}
            muted
            label={localName ? `${localName} (You)` : 'You'}
            // During a phone's rear camera share the front camera is stopped, whatever the button says.
            camOff={!camOn || camAfterShare != null}
            mirror={!rearCamera}
            // Ends left of the centred toggles, so a long name truncates
            // instead of running under them.
            tagClassName="max-w-[calc(50%-4.5rem)]"
          />
          {(hasMic || hasCam) && (
            <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center gap-4 sm:bottom-4">
              {hasMic && (
                <button
                  type="button"
                  onClick={() => {
                    const n = !micOn;
                    setMicOn(n);
                    onToggleMic?.(n);
                  }}
                  aria-label={micOn ? 'Turn off microphone' : 'Turn on microphone'}
                  title={micOn ? 'Turn off microphone' : 'Turn on microphone'}
                  className={`pointer-events-auto ${pill} ${micOn ? pillOn : 'bg-[#ea4335] text-white hover:bg-[#d33426]'}`}
                >
                  <Icon name={micOn ? 'mic' : 'mic_off'} size={22} />
                </button>
              )}
              {hasCam && (
                <button
                  type="button"
                  onClick={() => {
                    const n = !camOn;
                    setCamOn(n);
                    onToggleCam?.(n);
                  }}
                  aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
                  title={camOn ? 'Turn off camera' : 'Turn on camera'}
                  className={`pointer-events-auto ${pill} ${camOn ? pillOn : 'bg-[#ea4335] text-white hover:bg-[#d33426]'}`}
                >
                  <Icon name={camOn ? 'videocam' : 'videocam_off'} size={22} />
                </button>
              )}
            </div>
          )}
        </div>

        <div className="flex max-w-sm flex-col items-center gap-4 text-center lg:items-start lg:text-left">
          {busy && (
            <span
              role="img"
              aria-label="Loading"
              className="h-6 w-6 animate-spin rounded-full border-2 border-white/25 border-t-white motion-reduce:animate-none"
            />
          )}
          <div role="status" className="flex flex-col items-center gap-3 lg:items-start">
            <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em] text-balance wrap-anywhere">
              {title ??
                (isHost ? (
                  'Waiting for others to join'
                ) : letIn ? (
                  // A phone breaks the lines where the design does; the space keeps the heading's name whole.
                  <>
                    Waiting for the host <br className="sm:hidden" />
                    to let you in
                  </>
                ) : (
                  'The host hasn’t started the call yet'
                ))}
            </h1>
            <p className="text-base/6 text-balance text-fg-2">
              {note ??
                (isHost ? (
                  waitingRoom ? (
                    'Share the invite link. Guests wait here until you let them in.'
                  ) : (
                    'Share the invite link. You’ll connect automatically as people arrive.'
                  )
                ) : letIn ? (
                  <>
                    The host has been told you’re here. <br className="sm:hidden" />
                    Keep this tab open.
                  </>
                ) : (
                  'You’ll join as soon as they arrive. Keep this tab open.'
                ))}
            </p>
          </div>

          {letIn && stillWaiting && (
            <Callout
              kind="info"
              title="Still waiting?"
              actions={
                <Button kind="secondary" onClick={() => void hostCopy.copy(hostMessage('door', localName, roomLink()))}>
                  {copyWords(hostCopy.state)}
                </Button>
              }
            >
              The host may not have seen your request.
            </Callout>
          )}
          {!isHost && (waitingFor === 'host' || (letIn && stillWaiting)) && (
            <p className="max-w-90 text-sm/5 text-fg-2">
              Did you create this room? You can host it only in the browser where you made it.
            </p>
          )}

          {(isHost || onContinueAlone) && (
            <div className="relative mt-2 flex flex-wrap items-center justify-center gap-3 lg:justify-start">
              {isHost && (
                <button
                  type="button"
                  onClick={copyLink}
                  className={`inline-flex min-h-11 items-center gap-2 rounded-full bg-[#0b57d0] px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#0842a0] ${focus}`}
                >
                  <Icon name={inviteCopy.state === 'copied' ? 'check' : 'copy'} size={18} />
                  {inviteCopy.state === 'copied'
                    ? 'Link copied'
                    : inviteCopy.state === 'failed'
                      ? 'Couldn’t copy — use the address bar'
                      : 'Copy invite link'}
                </button>
              )}
              {isHost && <RoleLinks className="-ml-2" menuClassName="bottom-full left-1/2 mb-2 -translate-x-1/2" opensUp />}
              {onContinueAlone && (
                <button
                  type="button"
                  onClick={onContinueAlone}
                  className={`inline-flex min-h-11 items-center rounded-full px-5 py-2.5 text-sm font-medium text-white/80 ring-1 ring-inset ring-white/20 transition-colors hover:bg-white/10 hover:text-white ${focus}`}
                >
                  Continue alone
                </button>
              )}
              {isHost && leave}
            </div>
          )}
          {extra && (
            // Rows centre themselves; from lg up the column is left-aligned, so they follow it.
            <div className="flex w-full min-w-0 max-w-full flex-col items-center lg:items-start lg:*:self-start!">
              {extra}
            </div>
          )}
          {!isHost && leave}
        </div>
      </main>
    </div>
  );
}
