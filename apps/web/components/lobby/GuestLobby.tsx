'use client';

import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { MAX_TITLE_LENGTH, WAV_SAMPLE_RATE } from '@openmeet/protocol';
import { NO_CAMERA } from '@/lib/media';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { isHighFrameRate } from '@/lib/quality';
import { isScreenShareSupported } from '@/lib/screen';
import type { CheckLevel } from '@/lib/preflight';
import { recallName, rememberName } from '@/lib/join-name';
import { PreflightPanel } from '@/components/PreflightPanel';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { RecBadge } from '@/components/ui/RecBadge';
import type { LobbyBodyProps, MicStatus } from './types';
import { LobbyHeader } from './LobbyHeader';
import { RecordingDisclosure } from './RecordingDisclosure';
import { NameField } from './NameField';
import { InviteLinks } from './InviteLinks';
import { SingleKeysSwitch } from './SingleKeysSwitch';
import { ListeningField } from './ListeningField';
import { PreviewTile } from './PreviewTile';
import { DevicePickers } from './DevicePickers';
import { BackupsPanel } from './BackupsPanel';
import { UnsavedRecordings } from './UnsavedRecordings';

const NAME_MISSING = 'Add your name to join.';

export function GuestLobby({ slug, isHost, capture, kept, onSubmitJoin, onPresentOnly }: LobbyBodyProps): ReactNode {
  const {
    stream,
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
  const [micStatus, setMicStatus] = useState<MicStatus>('waiting');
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
      <LobbyHeader
        slug={slug}
        badge={
          <span className="hidden sm:inline-flex">
            <RecBadge state="guest-idle" />
          </span>
        }
      />

      <div className="mx-auto flex max-w-302 flex-col items-center gap-10 px-4 pt-2 pb-12 sm:px-6 lg:grid lg:grid-cols-[minmax(0,42rem)_25rem] lg:grid-rows-[auto_1fr] lg:items-start lg:justify-center lg:gap-y-0 lg:pt-4">
        {/* Preview */}
        <PreviewTile
          slug={slug}
          solo={false}
          isHost={isHost}
          name={name}
          capture={capture}
          onMicStatus={setMicStatus}
        />

        {/* Join column. Top-aligned with the preview, so it stays put while the
            column under the preview fills in. */}
        <div className="flex w-full max-w-100 min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <p className="flex items-center gap-2 text-sm/5 text-fg-2">
            <Chip kind="role">You’re joining {slug}</Chip>
          </p>
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            Ready to join?
          </h1>
          <p className="text-base/6 text-fg-2">
            Open this link early to test. You join the call only when you press Join now.
          </p>
          {/* Disclosure BEFORE joining and before the name field, not gated on stream:
              consent has to be read while declining still costs nothing. */}
          <RecordingDisclosure isHost={isHost} />
          <UnsavedRecordings kept={kept} />
          <BackupsPanel slug={slug} isHost={isHost} solo={false} kept={kept} />
          <form id="join" className="flex flex-col gap-4" onSubmit={join}>
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
                if (value.trim()) setJoinPressedWithoutName(false);
              }}
              error={joinPressedWithoutName && NAME_MISSING}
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
              className="h-12 w-full rounded-lg border border-edge bg-control px-4 text-sm/5 text-fg outline-hidden placeholder:text-fg-2 focus:border-ring focus:ring-1 focus:ring-ring pointer-coarse:text-base/6"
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
          {/* A quiet alternative, not a twin of Join: picked by mistake, it
              joins a guest unrecorded. What it does is said on screen, not
              only in a tooltip a phone never shows. */}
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
          <div className="flex flex-col gap-1 text-left text-sm/5 text-fg-2">
            <h2 className="text-sm/5 font-semibold text-fg">Before you join</h2>
            <p>Use Chrome or Edge on a computer.</p>
            <p>Wear headphones.</p>
            <p>Sit in a quiet room.</p>
          </div>
          <p className="text-left text-sm/5 text-fg-2">
            Did you create this room? You can host it only in the browser where you made it.
          </p>
          <div className="flex flex-col items-center gap-3">
            <InviteLinks slug={slug} isHost={isHost} />
            <SingleKeysSwitch />
          </div>
        </div>

        {/* Devices + preflight. After the Join panel in the DOM, so a phone's
            single column reaches Join without scrolling past the checklist; on
            desktop the grid puts it back under the preview. */}
        <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-2">
          <DevicePickers solo={false} capture={capture} />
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
                micStatus={micStatus}
              />
            </div>
          )}
        </div>
      </div>
      <TelemetryNotice short className="mx-auto max-w-188 px-4 pb-10 text-center text-sm/5 text-fg-2" />
    </main>
  );
}
