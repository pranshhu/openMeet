'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { cameraControls } from '@/lib/camera-controls';
import { isRecordingSupported } from '@/lib/recorder';
import { guestRecordingGuidance } from '@/lib/browser-guidance';
import { VideoTile } from '@/components/VideoTile';
import { FramingGuide } from '@/components/FramingGuide';
import { CameraSettings } from '@/components/CameraSettings';
import { Icon } from '@/components/Icon';
import { Teleprompter } from '@/components/Teleprompter';
import { focusRing } from './classes';
import type { LobbyCapture } from './types';

// 44px on a phone keeps a 16:9 preview's centred avatar clear of the pair.
const pill =
  'inline-flex h-11 w-11 items-center justify-center rounded-full shadow-md transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white sm:h-12 sm:w-12';
// Dark glass with a light rim: legible over a bright wall or window too.
const pillOn = 'bg-black/45 text-white ring-1 ring-white/60 backdrop-blur-sm hover:bg-black/60';
const pillOff = 'bg-[#ea4335] text-white hover:bg-[#d33426]';

/** The preview and what sits under it. */
export function PreviewTile({
  slug,
  solo,
  isHost,
  name,
  capture,
}: {
  slug: string;
  solo: boolean;
  isHost: boolean;
  name: string;
  capture: LobbyCapture;
}): ReactNode {
  const {
    stream,
    previewError,
    error,
    micOn,
    camOn,
    micOnly,
    rearCamera,
    portrait,
    live,
    toggleMic,
    toggleCam,
    retryPreview,
    chooseMicOnly,
  } = capture;
  // The camera's settings panel under the preview. Only whether it is open is kept: the
  // panel starts over on whatever the track in the preview reports.
  const [cameraSettingsOpen, setCameraSettingsOpen] = useState(false);
  // The record-alone page's script panel: its text is the call's, per room, and opening it
  // asks nothing of the capture.
  const [prompterOpen, setPrompterOpen] = useState(false);
  const previewTrack = stream?.getVideoTracks()[0];
  // Asked of the camera once per track, not on every key typed in the name field.
  const hasCameraControls = useMemo(() => !!previewTrack && cameraControls(previewTrack).length > 0, [previewTrack]);
  const guestGuidance = !isHost ? guestRecordingGuidance() : null;
  const recordingNotice = !isRecordingSupported()
    ? isHost
      ? 'Recording needs a Chromium browser (Chrome, Edge; Brave works as host only after enabling brave://flags/#file-system-access-api). The live call still works — switch browser to record.'
      : 'This browser can’t record you — join from Chrome or Edge to be recorded. The live call still works here.'
    : guestGuidance;

  return (
    <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-1">
      <div className="relative">
        <VideoTile
          stream={stream}
          muted
          label={name.trim() || 'You'}
          camOff={!camOn || micOnly}
          mirror={!rearCamera}
          // Ends left of the centred mic/cam pair, so a long name truncates
          // instead of running under it.
          tagClassName="max-w-[calc(50%-4.5rem)]"
        />
        {/* Only over a picture: with the camera off there is nothing to frame. A tall
            picture sits whole inside the wide box, so thirds of the box are not its thirds. */}
        {stream && camOn && !micOnly && !portrait && <FramingGuide />}
        {stream ? (
          /* Overlaid mic / cam controls */
          <div className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center gap-4 sm:bottom-4">
            <button
              type="button"
              onClick={toggleMic}
              aria-label={micOn ? 'Turn off microphone' : 'Turn on microphone'}
              title={micOn ? 'Turn off microphone' : 'Turn on microphone'}
              className={`pointer-events-auto ${pill} ${micOn ? pillOn : pillOff}`}
            >
              <Icon name={micOn ? 'mic' : 'mic_off'} size={22} />
            </button>
            <button
              type="button"
              hidden={micOnly}
              onClick={toggleCam}
              aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
              title={camOn ? 'Turn off camera' : 'Turn on camera'}
              className={`pointer-events-auto ${pill} ${camOn ? pillOn : pillOff}`}
            >
              <Icon name={camOn ? 'videocam' : 'videocam_off'} size={22} />
            </button>
          </div>
        ) : (
          /* No stream yet: the browser is asking, or it said no. Either way,
             say so and what to do, instead of a blank tile. */
          <div className="absolute inset-0 flex flex-col items-center justify-center-safe gap-2 overflow-y-auto rounded-2xl bg-[#3c4043] px-4 text-center text-white sm:gap-3 sm:px-6">
            {previewError ? (
              // Inserted, not toggled, so a screen reader announces it.
              <div role="alert" className="flex flex-col items-center gap-2 sm:gap-3">
                <p className="text-base font-medium">{previewError.title}</p>
                <p className="max-w-sm text-[13px] leading-snug break-words text-white/80 sm:text-sm sm:leading-normal">
                  {previewError.body}
                </p>
                <button
                  type="button"
                  onClick={retryPreview}
                  className="mt-1 min-h-11 shrink-0 rounded-full bg-white px-5 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#e8f0fe] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  Try again
                </button>
              </div>
            ) : (
              <>
                <p className="text-base font-medium">{micOnly ? 'Allow microphone' : 'Allow camera and mic'}</p>
                <p className="text-sm text-white/80">Choose Allow if your browser asks.</p>
              </>
            )}
          </div>
        )}
      </div>
      {/* Under the preview and outside the form, where a person whose camera
          did not start is looking. One control for no camera, a blocked or
          busy one, and a computer that struggles with video. */}
      <div className="mt-3 flex flex-col items-center gap-1">
        {previewTrack && hasCameraControls && (
          <>
            <button
              type="button"
              aria-expanded={cameraSettingsOpen}
              onClick={() => setCameraSettingsOpen((open) => !open)}
              className={`min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors enabled:hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
            >
              Camera settings
            </button>
            {cameraSettingsOpen && (
              <CameraSettings
                key={previewTrack.id}
                track={previewTrack}
                onClose={() => setCameraSettingsOpen(false)}
              />
            )}
          </>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <button
            type="button"
            aria-pressed={micOnly}
            aria-describedby="mic-only-hint"
            // Off while a preview is being opened and none has failed: a press
            // then would ask for a second capture beside it, and whichever of
            // the two the preview did not keep would stay open.
            disabled={(!stream && !previewError) || live}
            onClick={() => void chooseMicOnly(!micOnly)}
            className={`min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors enabled:hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 ${micOnly ? 'bg-[#0b57d0]/10 ' : ''}${focusRing}`}
          >
            Microphone only
          </button>
          {solo && !isHost && isRecordingSupported() && (
            <>
              <button
                type="button"
                aria-pressed={prompterOpen}
                onClick={() => setPrompterOpen((open) => !open)}
                className={`min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${prompterOpen ? 'bg-[#0b57d0]/10 ' : ''}${focusRing}`}
              >
                Teleprompter
              </button>
              {/* The panel is placed against its containing block, and a drag stores
                  viewport coordinates: the wrapper starts at the viewport's top left,
                  as the call's stage does. */}
              {prompterOpen && (
                <div className="pointer-events-none fixed inset-0 z-40">
                  <Teleprompter slug={slug} onClose={() => setPrompterOpen(false)} />
                </div>
              )}
            </>
          )}
        </div>
        <span id="mic-only-hint" className="text-center text-xs text-[#5f6368]">
          {micOnly
            ? 'You’ll join with sound only: your audio is recorded, with no video. Press again to use your camera.'
            : 'No camera, or a slow computer? Join with sound only.'}
        </span>
      </div>
      {error && (
        <p role="alert" className="mt-4 text-center text-sm text-[#b3261e]">
          {error}
        </p>
      )}
      {!solo && recordingNotice && (
        <p className="mt-4 rounded-2xl bg-[#fef7e0] px-4 py-3 text-left text-sm leading-relaxed text-[#7a4f01]">
          {recordingNotice}
        </p>
      )}
    </div>
  );
}
