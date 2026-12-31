'use client';

import { useEffect, useEffectEvent, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cameraControls } from '@/lib/camera-controls';
import { isRecordingSupported } from '@/lib/recorder';
import { guestRecordingGuidance } from '@/lib/browser-guidance';
import { MIC_SILENT_PEAK } from '@/lib/preflight';
import { MIC_CLIP_PEAK, MIC_DEAD_PEAK, MIC_SILENT_AFTER_MS } from '@/lib/mic-watch';
import { VideoTile } from '@/components/VideoTile';
import { FramingGuide } from '@/components/FramingGuide';
import { CameraSettings } from '@/components/CameraSettings';
import { Icon } from '@/components/Icon';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Teleprompter } from '@/components/Teleprompter';
import type { LobbyCapture, MicStatus } from './types';

// The tile is dark on a light page too, so what is drawn over it reads the palette and not the page's tokens.
const round =
  'pointer-events-auto inline-flex size-11 items-center justify-center rounded-full transition-colors focus-visible:outline-white';
const roundOn = 'bg-scrim text-white hover:bg-scrim-strong';
const roundOff = 'bg-(--stage-3) text-white hover:bg-(--stage-2)';

const quiet =
  'min-h-11 rounded-lg px-4 text-sm/5 font-semibold text-link transition-colors enabled:hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50';

const SILENT_AFTER_MS = 8000;
const LOUD_FOR_MS = 3000;
const LINE: Record<MicStatus, string> = {
  waiting: 'Say something to check your mic',
  ok: 'Mic OK',
  loud: 'Too loud. Turn your microphone down.',
  silent: 'No sound from your mic yet',
  off: 'No sound from your mic yet',
};

type Heard = 'ok' | 'loud' | 'silent';

/** Listens to the preview's microphone: what to say about it, and its level, written straight to the `meter` element. */
function useMicStatus(stream: MediaStream | null, micOn: boolean, meter: RefObject<HTMLDivElement | null>): MicStatus {
  // Kept with the stream it was heard on, so a new stream starts from "waiting" with nothing to reset.
  const [heard, setHeard] = useState<{ stream: MediaStream; as: Heard } | null>(null);
  const [, readAgain] = useReducer((n: number) => n + 1, 0);
  const track = stream?.getAudioTracks()[0];

  useEffect(() => {
    if (!stream || !track) return;
    const events = ['mute', 'unmute', 'ended'];
    for (const event of events) track.addEventListener?.(event, readAgain);
    let ctx: AudioContext | null = null;
    let raf = 0;
    try {
      const audio = new AudioContext();
      ctx = audio;
      const analyser = audio.createAnalyser();
      analyser.fftSize = 1024;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let level = 0;
      let quietMs = 0;
      let deadMs = 0;
      let last = Date.now();
      let lastLoudAt = 0;
      let said: Heard | null = null;
      const say = (as: Heard) => {
        if (said === as) return;
        said = as;
        setHeard({ stream, as });
      };
      const tick = () => {
        analyser.getFloatTimeDomainData(samples);
        let peak = 0;
        for (const v of samples) peak = Math.max(peak, Math.abs(v));
        level = Math.max(peak, level * 0.92);
        if (meter.current) meter.current.style.width = `${Math.min(100, level * 140)}%`;
        const now = Date.now();
        // A context that is stopped hands out its last samples again and again, so they say nothing.
        if (audio.state === 'running' && track.enabled && !track.muted) {
          // A hidden tab draws no frames, and the gap it leaves was not listened to.
          const listened = Math.min(now - last, 250);
          quietMs += listened;
          deadMs = peak < MIC_DEAD_PEAK ? deadMs + listened : 0;
          if (peak > MIC_CLIP_PEAK) {
            lastLoudAt = now;
            say('loud');
          } else if (said === 'loud') {
            // Held through the pauses between loud words, or the line would flicker.
            if (now - lastLoudAt >= LOUD_FOR_MS) say('ok');
          } else if (peak >= MIC_SILENT_PEAK) say('ok');
          // A pause after a sound is not a silent microphone; one that gives nothing at all any more is.
          else if (said === 'ok' ? deadMs >= MIC_SILENT_AFTER_MS : quietMs >= SILENT_AFTER_MS) say('silent');
        } else deadMs = 0;
        last = now;
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    } catch {
      /* no Web Audio: the line follows the mic switch alone */
    }
    return () => {
      cancelAnimationFrame(raf);
      void ctx?.close();
      for (const event of events) track.removeEventListener?.(event, readAgain);
      if (meter.current) meter.current.style.width = '0';
    };
  }, [stream, track, meter]);

  if (!stream) return 'waiting';
  if (!micOn || !track || track.muted || track.readyState === 'ended') return 'off';
  return heard?.stream === stream ? heard.as : 'waiting';
}

/** The preview and what sits under it. */
export function PreviewTile({
  slug,
  solo,
  isHost,
  name,
  capture,
  hostLobby,
  onMicStatus,
}: {
  slug: string;
  solo: boolean;
  isHost: boolean;
  name: string;
  capture: LobbyCapture;
  /** The host's own lobby: the camera's settings open from a gear on the tile, and the microphone-only mode is shown on it. */
  hostLobby?: { canSave: boolean } | undefined;
  onMicStatus?: ((status: MicStatus) => void) | undefined;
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
    reopening,
    live,
    toggleMic,
    toggleCam,
    retryPreview,
    chooseMicOnly,
  } = capture;
  // The panel reads its values from the track each time it opens, so none are kept here.
  const [cameraSettingsOpen, setCameraSettingsOpen] = useState(false);
  const [guideOn, setGuideOn] = useState(false);
  const gear = useRef<HTMLButtonElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const micButtonRef = useRef<HTMLButtonElement>(null);
  const useCamRef = useRef<HTMLSpanElement>(null);
  const useMicOnlyRef = useRef<HTMLSpanElement>(null);
  const micStatus = useMicStatus(stream, micOn, meter);
  const report = useEffectEvent((status: MicStatus) => onMicStatus?.(status));
  useEffect(() => {
    report(micStatus);
  }, [micStatus]);
  // A pressed button that goes away leaves the focus on the page: it moves to what took the button's place.
  const before = useRef<{ micOnly: boolean; previewError: LobbyCapture['previewError'] } | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { micOnly, previewError };
    if (!was || document.activeElement !== document.body) return;
    // First, because Use microphone only in the callout changes both at once.
    if (hostLobby && was.micOnly !== micOnly)
      (micOnly ? useCamRef : useMicOnlyRef).current?.querySelector('button')?.focus();
    else if (was.previewError && !previewError) micButtonRef.current?.focus();
  }, [micOnly, previewError]);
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
    <div className={`w-full lg:col-start-1 lg:row-start-1 ${hostLobby ? 'max-w-180' : 'max-w-2xl'}`}>
      {/* The tile and a failed preview's callout share one grid cell, so the box is as high as the callout needs. */}
      <div className="relative grid">
        <VideoTile
          className="col-start-1 row-start-1 aspect-video w-full self-stretch"
          stream={stream}
          muted
          label={name.trim() || 'You'}
          camOff={!camOn || micOnly}
          mirror={!rearCamera}
          // Its corner holds the microphone's line, and a person knows their own name.
          tagClassName="hidden"
        />
        {/* Only over a picture: with the camera off there is nothing to frame. A tall
            picture sits whole inside the wide box, so thirds of the box are not its thirds. */}
        {stream && camOn && !micOnly && !portrait && <FramingGuide on={hostLobby ? guideOn : undefined} />}
        {stream ? (
          /* Overlaid mic / cam controls */
          <div className="pointer-events-none absolute inset-x-3 bottom-17 flex gap-3 sm:bottom-15 sm:justify-center">
            <button
              ref={micButtonRef}
              type="button"
              onClick={toggleMic}
              aria-label={micOn ? 'Turn off microphone' : 'Turn on microphone'}
              title={micOn ? 'Turn off microphone' : 'Turn on microphone'}
              className={`${round} ${micOn ? roundOn : roundOff}`}
            >
              <Icon name={micOn ? 'mic' : 'mic_off'} size={22} />
            </button>
            <button
              type="button"
              hidden={micOnly}
              onClick={toggleCam}
              aria-label={camOn ? 'Turn off camera' : 'Turn on camera'}
              title={camOn ? 'Turn off camera' : 'Turn on camera'}
              className={`${round} ${camOn ? roundOn : roundOff}`}
            >
              <Icon name={camOn ? 'videocam' : 'videocam_off'} size={22} />
            </button>
          </div>
        ) : (
          /* No stream yet: the browser is asking, or it said no. Either way,
             say so and what to do, instead of a blank tile. */
          <div
            className={`flex flex-col items-center justify-center-safe gap-2 overflow-y-auto rounded-2xl bg-(--stage-1) px-4 text-center text-white sm:gap-3 sm:px-6 ${previewError ? 'relative col-start-1 row-start-1 py-3' : 'absolute inset-0 pb-14 sm:pb-12'}`}
          >
            {previewError ? (
              // Inserted, not toggled, so a screen reader announces it.
              <div role="alert" className="theme-dark w-full max-w-120">
                <Callout
                  kind="warn"
                  title={previewError.title}
                  actions={
                    <>
                      <Button kind="secondary" disabled={reopening} onClick={retryPreview}>
                        Try again
                      </Button>
                      {hostLobby && (
                        <Button kind="ghost" disabled={reopening} onClick={() => void chooseMicOnly(!micOnly)}>
                          {micOnly ? 'Use camera' : 'Use microphone only'}
                        </Button>
                      )}
                    </>
                  }
                >
                  {previewError.body}
                </Callout>
              </div>
            ) : !isHost && !solo ? (
              <>
                <Icon name={micOnly ? 'mic' : 'videocam'} size={24} className="shrink-0 text-(--text-2)" />
                <p className="text-xl/7 font-semibold">{micOnly ? 'Allow microphone' : 'Allow camera and microphone'}</p>
                <p className="max-w-md text-sm/5 text-white/80">
                  {micOnly
                    ? 'Your browser will ask. openMeet needs it so you can test your sound before you join. Nothing is sent to the host before you join.'
                    : 'Your browser will ask. openMeet needs them so you can see yourself and test your sound before you join. Nothing is sent to the host before you join.'}
                </p>
              </>
            ) : (
              <>
                <p className="text-base font-medium">{micOnly ? 'Allow microphone' : 'Allow camera and mic'}</p>
                <p className="text-sm text-white/80">Choose Allow if your browser asks.</p>
              </>
            )}
          </div>
        )}
        {/* Mounted before its words change, so a screen reader hears them; a failed preview has its own alert.
            Large text makes it cover the buttons: its words stay on top, and a press goes through to the button. */}
        {!previewError && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-1 flex min-h-14 items-center gap-3 rounded-b-2xl bg-scrim-strong px-4 py-2 text-white sm:min-h-12">
            <Icon name="mic" size={20} className="shrink-0" />
            <div aria-hidden="true" className="h-2 min-w-0 grow basis-12 overflow-hidden rounded-full bg-(--stage-3) sm:max-w-50">
              <div ref={meter} className="h-full rounded-full bg-(--ok)" style={{ width: 0 }} />
            </div>
            <p
              role="status"
              className={`text-left text-sm/5 font-semibold ${micStatus === 'loud' || micStatus === 'silent' || micStatus === 'off' ? 'text-(--warn)' : ''}`}
            >
              {stream ? LINE[micStatus] : 'Waiting for permission'}
            </p>
          </div>
        )}
        {hostLobby && micOnly && stream && (
          <div className="theme-dark absolute top-3 left-3 flex flex-wrap items-center gap-3">
            <span className="inline-flex h-6 items-center gap-1.5 rounded-lg bg-scrim px-2 text-xs/4 font-semibold whitespace-nowrap text-(--text-1)">
              <Icon name="mic" size={16} />
              Microphone only
            </span>
            <span ref={useCamRef}>
              <Button kind="link" disabled={reopening || live} onClick={() => void chooseMicOnly(false)}>
                Use camera
              </Button>
            </span>
          </div>
        )}
        {hostLobby && previewTrack && (
          <>
            <button
              ref={gear}
              type="button"
              aria-label="Camera settings"
              title="Camera settings"
              aria-expanded={cameraSettingsOpen}
              onClick={() => setCameraSettingsOpen((open) => !open)}
              className={`absolute top-3 right-3 ${round} ${cameraSettingsOpen ? 'bg-(--text-2) text-(--stage-0)' : roundOn}`}
            >
              <Icon name="tune" size={22} />
            </button>
            {cameraSettingsOpen && (
              <div className="absolute top-16 right-3 z-10 w-[calc(100%-1.5rem)] max-w-90">
                <CameraSettings
                  key={previewTrack.id}
                  track={previewTrack}
                  framingGuide={{ on: guideOn, onChange: setGuideOn }}
                  onClose={() => {
                    setCameraSettingsOpen(false);
                    gear.current?.focus();
                  }}
                />
              </div>
            )}
          </>
        )}
      </div>
      <div className="mt-3 flex flex-col items-center gap-1">
        {!hostLobby && previewTrack && hasCameraControls && (
          <>
            <button
              type="button"
              aria-expanded={cameraSettingsOpen}
              onClick={() => setCameraSettingsOpen((open) => !open)}
              className={quiet}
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
        {hostLobby && !micOnly && !previewError && (
          <>
            <span ref={useMicOnlyRef}>
              <Button
                kind="ghost"
                aria-describedby="mic-only-hint"
                disabled={reopening || live || !stream}
                onClick={() => void chooseMicOnly(true)}
              >
                Use microphone only
              </Button>
            </span>
            <span id="mic-only-hint" className="text-center text-xs text-fg-2">
              No camera, or a slow computer? Join with microphone only.
            </span>
          </>
        )}
        {hostLobby && micOnly && stream && (
          <p className="flex items-center gap-2 text-sm/5 text-fg-2">
            <Icon name="mic" size={16} className="shrink-0" />
            {hostLobby.canSave
              ? 'You’ll join with sound only: your audio (and any screen you share) can be recorded, with no camera picture.'
              : 'You’ll join with your microphone only.'}
          </p>
        )}
        {!hostLobby && (
          <>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                aria-pressed={micOnly}
                aria-describedby="mic-only-hint"
                // Off while a preview is being opened and none has failed: a press
                // then would ask for a second capture beside it, and whichever of
                // the two the preview did not keep would stay open.
                disabled={(!stream && !previewError) || live}
                // Not disabled: this button's own press opens a capture, and it keeps the focus meanwhile.
                aria-disabled={reopening || undefined}
                onClick={() => void chooseMicOnly(!micOnly)}
                className={`${quiet} ${micOnly ? 'bg-hover' : ''}`}
              >
                Microphone only
              </button>
              {solo && !isHost && isRecordingSupported() && (
                <>
                  <button
                    type="button"
                    aria-pressed={prompterOpen}
                    onClick={() => setPrompterOpen((open) => !open)}
                    className={`${quiet} ${prompterOpen ? 'bg-hover' : ''}`}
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
            <span id="mic-only-hint" className="text-center text-xs text-fg-2">
              {micOnly
                ? 'You’ll join with sound only: your audio (and any screen you share) can be recorded, with no camera picture. Press again to use your camera.'
                : 'No camera, or a slow computer? Join with sound only.'}
            </span>
          </>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-4 text-center text-sm text-rec">
          {error}
        </p>
      )}
      {!solo && !hostLobby && recordingNotice && (
        <p className="mt-4 rounded-2xl bg-warn-tint px-4 py-3 text-left text-sm leading-relaxed text-warn">
          {recordingNotice}
        </p>
      )}
    </div>
  );
}
