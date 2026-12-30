'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_TITLE_LENGTH, WAV_SAMPLE_RATE } from '@openmeet/protocol';
import { NO_CAMERA } from '@/lib/media';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { isHighFrameRate } from '@/lib/quality';
import { isScreenShareSupported } from '@/lib/screen';
import { isRecordingSupported } from '@/lib/recorder';
import { isFsAccessSupported } from '@/lib/fs-writer';
import { inviteMessage } from '@/lib/calendar-invite';
import type { CheckLevel } from '@/lib/preflight';
import { recallName, rememberName } from '@/lib/join-name';
import { useCopy } from '@/hooks/use-copy';
import { PreflightPanel } from '@/components/PreflightPanel';
import { Logo } from '@/components/Logo';
import { MicTest } from '@/components/MicTest';
import { CalendarInvite } from '@/components/CalendarInvite';
import { ShowLook } from '@/components/ShowLook';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Button, type ButtonKind, type ButtonSize } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { RecBadge } from '@/components/ui/RecBadge';
import type { LobbyBodyProps } from './types';
import { NameField } from './NameField';
import { CheckLinkCopy } from './InviteLinks';
import { SingleKeysSwitch } from './SingleKeysSwitch';
import { ListeningField } from './ListeningField';
import { PreviewTile } from './PreviewTile';
import { DevicePickers } from './DevicePickers';
import { BackupsPanel } from './BackupsPanel';
import { UnsavedRecordings } from './UnsavedRecordings';

const NAME_MISSING = 'Add your name to join.';

// The plain room link: never the query this page has.
const roomLink = () => `${location.origin}${location.pathname}`;

function CopyButton({
  kind,
  size,
  text,
  done,
  children,
}: {
  kind: ButtonKind;
  size?: ButtonSize;
  text(): string;
  done: string;
  children: ReactNode;
}) {
  const { state, copy } = useCopy({ say: { copied: done, failed: 'Couldn’t copy. Use the address bar.' } });
  return (
    <>
      <Button
        kind={kind}
        size={size}
        icon={kind === 'link' ? undefined : state === 'copied' ? 'check' : 'copy'}
        onClick={() => void copy(text())}
      >
        {state === 'copied' ? done : state === 'failed' ? 'Couldn’t copy' : children}
      </Button>
      {/* Not in the button, whose words never wrap, and not a live region: `say` reads it out. */}
      {state === 'failed' && <p className="basis-full text-sm/5 text-fg-2">Use the address bar.</p>}
    </>
  );
}

export function HostLobby({ slug, isHost, capture, kept, onSubmitJoin, onPresentOnly }: LobbyBodyProps): ReactNode {
  const {
    stream,
    previewError,
    reopening,
    pendingCam,
    camId,
    actual,
    shownQuality,
    shownBitrate,
    shownFrameRate,
    deliveredFps,
    otherFps,
    wideForPortrait,
    channels,
    echoOn,
  } = capture;
  const canShareScreen = isScreenShareSupported();
  // Kept for this tab, so a reload from a status screen does not ask again.
  const [name, setName] = useState(recallName);
  // Typed per visit: nothing keeps it for the next one.
  const [title, setTitle] = useState('');
  const [checkLevel, setCheckLevel] = useState<CheckLevel>('ok');
  const [joinPressedWithoutName, setJoinPressedWithoutName] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const noName = !name.trim();
  const joinOff = !stream || reopening;

  function join(e: FormEvent) {
    e.preventDefault();
    if (joinOff) return;
    if (noName) {
      setJoinPressedWithoutName(true);
      nameInput.current?.focus();
      return;
    }
    void onSubmitJoin(name, title);
  }

  return (
    <main className="theme-dark min-h-dvh bg-bg text-fg">
      <header className="flex min-h-18 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6 md:grid md:grid-cols-[1fr_auto_1fr]">
        <div className="flex min-w-0 items-center gap-3">
          <a href="/" aria-label="openMeet home" className="shrink-0 rounded-lg">
            <Logo />
          </a>
          <Chip kind="room">{slug}</Chip>
        </div>
        {/* It says "Ready to record", so it is not shown where a recording could not start. */}
        {isRecordingSupported() && isFsAccessSupported() && !previewError && <RecBadge state="idle" />}
      </header>

      <div className="mx-auto flex max-w-302 flex-col items-center gap-10 px-4 pt-2 pb-12 sm:px-6 lg:grid lg:grid-cols-[minmax(0,45rem)_25rem] lg:grid-rows-[auto_1fr] lg:items-start lg:justify-center lg:gap-y-0 lg:pt-4">
        <PreviewTile slug={slug} solo={false} isHost={isHost} name={name} capture={capture} cameraGear />

        {/* Top-aligned with the preview, so it stays put while the column under the preview fills in. */}
        <div className="flex w-full max-w-100 min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <p className="flex items-center gap-2 text-sm/5 text-fg-2">
            <Chip kind="role">You’re hosting</Chip> in this browser only
          </p>
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            Get ready to record
          </h1>
          <div className="flex min-h-12 flex-wrap items-center gap-2 rounded-lg border border-hairline bg-control py-1.5 pr-2 pl-4">
            <span className="min-w-0 flex-1 truncate font-mono text-sm/5">{`${location.host}${location.pathname}`}</span>
            <CopyButton kind="secondary" size="sm" text={roomLink} done="Link copied">
              Copy<span className="sr-only"> room link</span>
            </CopyButton>
          </div>
          <form className="flex flex-col gap-4" onSubmit={join}>
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
                if (value.trim()) setJoinPressedWithoutName(false);
              }}
              error={joinPressedWithoutName && NAME_MISSING}
              autoFocus
              inputRef={nameInput}
            />
            <label htmlFor="lobby-title" className="sr-only">
              Your title, optional
            </label>
            <input
              id="lobby-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title or company (optional)"
              maxLength={MAX_TITLE_LENGTH}
              autoComplete="organization-title"
              enterKeyHint="go"
              className="h-12 w-full rounded-lg border border-edge bg-control px-4 text-sm/5 outline-hidden focus:border-ring focus:ring-1 focus:ring-ring pointer-coarse:text-base/6"
            />
            <ListeningField isHost={isHost} capture={capture} />
            <div className="flex flex-col gap-2">
              <Button type="submit" size="lg" block disabled={joinOff}>
                Join now
              </Button>
              {joinOff ? (
                <p className="text-center text-sm/5 text-fg-2">
                  Join opens once your {(pendingCam ?? camId) === NO_CAMERA ? 'microphone is' : 'camera and mic are'} on.
                </p>
              ) : (
                noName &&
                !joinPressedWithoutName && <p className="text-center text-sm/5 text-fg-2">{NAME_MISSING}</p>
              )}
              {/* On a phone the checklist sits below the fold, after Join. */}
              {checkLevel === 'fail' && (
                <a
                  href="#preflight"
                  className="inline-flex min-h-11 items-center self-center rounded-lg px-3 text-sm/5 font-semibold text-rec underline underline-offset-4 lg:hidden"
                >
                  Fix before recording — see checks below ↓
                </a>
              )}
            </div>
          </form>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
            <CopyButton kind="secondary" text={() => inviteMessage(roomLink())} done="Message copied">
              Copy invite message
            </CopyButton>
            <CopyButton kind="link" text={roomLink} done="Link copied">
              Copy link only
            </CopyButton>
          </div>
          {/* Read BEFORE joining: this browser is where everyone's recording ends up. */}
          <p className="text-base/6 text-fg-2">
            Recordings save to this computer. Everyone sees a notice when recording starts.
          </p>
          {/* A quiet alternative, not a twin of Join: picked by mistake, it joins unrecorded. What it does
              is said on screen, not only in a tooltip a phone never shows. */}
          {canShareScreen && (
            <div className="flex flex-col items-center text-center">
              <Button
                kind="ghost"
                disabled={noName}
                onClick={() => void onPresentOnly(name)}
                aria-describedby="present-only-hint"
              >
                Present only
              </Button>
              <span id="present-only-hint" className="text-xs text-fg-2">
                Joins from this device only to share a screen, with no camera or mic.
              </span>
            </div>
          )}
          <CheckLinkCopy />
          <BackupsPanel slug={slug} isHost={isHost} solo={false} kept={kept} />
          <UnsavedRecordings kept={kept} />
          <SingleKeysSwitch />
          <ShowLook slug={slug} />
          {/* Last in the panel: nothing a host needs after a crash moves down for it. */}
          <CalendarInvite slug={slug} />
        </div>

        {/* Devices + preflight. After the join column in the DOM, so a phone's
            single column reaches Join without scrolling past the checklist; on
            desktop the grid puts it back under the preview. */}
        <div className="w-full max-w-180 lg:col-start-1 lg:row-start-2">
          <DevicePickers
            solo={false}
            capture={capture}
            micTest={
              // The test's colours are made for white.
              <div className="theme-light rounded-2xl bg-surface px-4 pt-2 text-sm/5 empty:hidden">
                <MicTest stream={stream} />
              </div>
            }
          />
          {actual && (
            <p className="mt-2 text-center text-xs text-fg-2">
              Capturing {actual} · audio{' '}
              {/* Only the WAV master is uncompressed; without it audio is the MP4's. */}
              {isPcmCaptureSupported()
                ? `${WAV_SAMPLE_RATE / 1000}kHz/24-bit ${channels === 2 ? 'stereo' : 'mono'} uncompressed`
                : '(compressed)'}
              {echoOn && ' · echo cancellation on'}
            </p>
          )}
          {wideForPortrait && (
            <p role="status" className="mt-1 text-center text-xs text-warn">
              This camera gave a wide picture, not a portrait one.
            </p>
          )}
          {otherFps !== null && (
            <p role="status" className="mt-1 text-center text-xs text-warn">
              This camera gives {otherFps} fps at this quality, not {shownFrameRate}.
            </p>
          )}
          {isHighFrameRate(deliveredFps) && (
            <p
              role="status"
              className="mt-2 rounded-2xl bg-warn-tint px-4 py-3 text-left text-sm leading-relaxed text-warn"
            >
              50 and 60 fps need a faster computer and make the video files larger. If the picture
              stutters, pick a lower frame rate.
            </p>
          )}
          {stream && (
            <div className="mt-3">
              <PreflightPanel
                slug={slug}
                stream={stream}
                qualityId={shownQuality}
                bitrateId={shownBitrate}
                frameRate={deliveredFps}
                isHost={isHost}
                onLevel={setCheckLevel}
                micTest={false}
              />
            </div>
          )}
        </div>
      </div>
      <TelemetryNotice short className="mx-auto max-w-188 px-4 pb-10 text-center text-sm/5 text-fg-2" />
    </main>
  );
}
