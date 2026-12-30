'use client';

import { useState, type ReactNode } from 'react';
import { MAX_TITLE_LENGTH, WAV_SAMPLE_RATE } from '@openmeet/protocol';
import { NO_CAMERA } from '@/lib/media';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { isHighFrameRate } from '@/lib/quality';
import { isScreenShareSupported } from '@/lib/screen';
import type { CheckLevel } from '@/lib/preflight';
import { recallName, rememberName } from '@/lib/join-name';
import { PreflightPanel } from '@/components/PreflightPanel';
import { SiteHeader } from '@/components/Logo';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { primaryBtn, focusRing, textInput } from './classes';
import type { LobbyBodyProps } from './types';
import { RecordingDisclosure } from './RecordingDisclosure';
import { NameField } from './NameField';
import { InviteLinks } from './InviteLinks';
import { ListeningField } from './ListeningField';
import { PreviewTile } from './PreviewTile';
import { DevicePickers } from './DevicePickers';

export function CheckLobby({ slug, isHost, capture, onSubmitJoin, onPresentOnly }: LobbyBodyProps): ReactNode {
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

  return (
    <main className="theme-light min-h-screen bg-white text-[#202124]">
      <SiteHeader />

      <div className="mx-auto flex max-w-6xl flex-col items-center gap-10 px-4 pb-16 pt-6 sm:px-6 lg:grid lg:grid-cols-[minmax(0,42rem)_minmax(0,24rem)] lg:justify-center lg:gap-x-16 lg:gap-y-0 lg:pb-8 lg:pt-10">
        {/* Preview */}
        <PreviewTile slug={slug} solo={false} isHost={isHost} name={name} capture={capture} />

        {/* Join panel. Top-aligned with the preview, so it stays put while the
            column under the preview fills in. */}
        <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
          <h1 className="text-[28px] font-normal leading-tight tracking-tight">Check your setup</h1>
          <div className="flex w-full flex-col items-center gap-2">
            <p className="text-[15px] leading-relaxed text-[#5f6368]">
              You’re not in the room. This page tests your camera, microphone and connection on this device.
            </p>
            {stream && (
              <a
                href="#preflight"
                className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
              >
                See your checks ↓
              </a>
            )}
            <a
              href={`/r/${encodeURIComponent(slug)}/`}
              className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
            >
              Go to the room
            </a>
          </div>
          {/* The check link has no way in: the name field, Join and Present only are
              hidden with the form. */}
          <form
            className="flex w-full flex-col gap-6"
            hidden
            onSubmit={(e) => {
              e.preventDefault();
              void onSubmitJoin(name, title);
            }}
          >
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
              }}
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
              className={textInput}
            />
            <ListeningField isHost={isHost} capture={capture} />
            <div className="flex w-full flex-col gap-3">
              <button
                type="submit"
                disabled={!stream || !name.trim() || reopening}
                className={`w-full ${primaryBtn}`}
              >
                Join now
              </button>
              {(!stream || reopening) && (
                <p className="text-sm text-[#5f6368]">
                  Join opens once your {(pendingCam ?? camId) === NO_CAMERA ? 'microphone is' : 'camera and mic are'} on.
                </p>
              )}
              {/* A quiet alternative, not a twin of Join: picked by mistake, it
                  joins a guest unrecorded. What it does is said on screen, not
                  only in a tooltip a phone never shows. */}
              {canShareScreen && (
                <div className="flex flex-col items-center">
                  <button
                    type="button"
                    disabled={!name.trim()}
                    onClick={() => void onPresentOnly(name)}
                    aria-describedby="present-only-hint"
                    className={`min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors enabled:hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
                  >
                    Present only
                  </button>
                  <span id="present-only-hint" className="text-xs text-[#5f6368]">
                    Joins from this device only to share a screen, with no camera or mic.
                  </span>
                </div>
              )}
              {/* On a phone the checklist sits below the fold, after Join. */}
              {checkLevel === 'fail' && (
                <a
                  href="#preflight"
                  className={`inline-flex min-h-11 items-center self-center rounded-full px-3 text-sm font-medium text-[#b3261e] underline underline-offset-4 lg:hidden ${focusRing}`}
                >
                  Fix before recording — see checks below ↓
                </a>
              )}
            </div>
          </form>
          {/* Disclosure BEFORE joining, not after. The host starts recording for
              the whole room, so by the time the in-call notice appears the
              guest is already being captured — consent has to be offered while
              declining still costs nothing. */}
          <RecordingDisclosure isHost={isHost} />
          <TelemetryNotice />
          <InviteLinks slug={slug} isHost={isHost} />
        </div>

        {/* Devices + preflight. After the Join panel in the DOM, so a phone's
            single column reaches Join without scrolling past the checklist; on
            desktop the grid puts it back under the preview. */}
        <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-2">
          <DevicePickers solo={false} capture={capture} />
          {actual && (
            <p className="mt-2 text-center text-xs text-[#5f6368]">
              Capturing {actual} · audio{' '}
              {/* Only the WAV master is uncompressed; without it audio is the MP4's. */}
              {isPcmCaptureSupported()
                ? `${WAV_SAMPLE_RATE / 1000}kHz/24-bit ${channels === 2 ? 'stereo' : 'mono'} uncompressed`
                : '(compressed)'}
              {echoOn && ' · echo cancellation on'}
            </p>
          )}
          {wideForPortrait && (
            <p role="status" className="mt-1 text-center text-xs text-[#7a4f01]">
              This camera gave a wide picture, not a portrait one.
            </p>
          )}
          {otherFps !== null && (
            <p role="status" className="mt-1 text-center text-xs text-[#7a4f01]">
              This camera gives {otherFps} fps at this quality, not {shownFrameRate}.
            </p>
          )}
          {isHighFrameRate(deliveredFps) && (
            <p
              role="status"
              className="mt-2 rounded-2xl bg-[#fef7e0] px-4 py-3 text-left text-sm leading-relaxed text-[#7a4f01]"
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
              />
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
