'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cameraControls } from '@/lib/camera-controls';
import { CameraSettings } from '@/components/CameraSettings';
import { MicTest } from '@/components/MicTest';
import { Button } from '@/components/ui/Button';
import { Disclosure } from '@/components/ui/Disclosure';
import { DevicePickers } from './DevicePickers';
import { RecordingControls } from './RecordingSettings';
import type { LobbyCapture } from './types';

/** Closed trouble row holding device pickers, mic test, camera settings, mic-only switch, and recording controls. */
export function TroubleRow({
  capture,
  solo = false,
  rowRef,
}: {
  capture: LobbyCapture;
  solo?: boolean | undefined;
  rowRef?: RefObject<HTMLDivElement | null> | undefined;
}): ReactNode {
  const { stream, micOnly, previewError, live, reopening, chooseMicOnly } = capture;
  const [cameraSettingsOpen, setCameraSettingsOpen] = useState(false);
  const settingsRef = useRef<HTMLSpanElement>(null);
  const micOnlyHintId = useId();
  const hasAudioTrack = Boolean(stream?.getAudioTracks()[0]);
  const previewTrack = stream?.getVideoTracks()[0];
  const hasCameraControls = useMemo(
    () => !!previewTrack && cameraControls(previewTrack).length > 0,
    [previewTrack]
  );

  // Drop panel state when the camera leaves so a later camera never opens it by itself.
  useEffect(() => {
    if (!hasCameraControls) setCameraSettingsOpen(false);
  }, [hasCameraControls]);

  return (
    <div ref={rowRef}>
      <Disclosure title="Trouble with camera or mic?">
        <DevicePickers
          capture={capture}
          micTest={
            hasAudioTrack ? (
              <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                <div className="min-w-0">
                  <MicTest stream={stream} />
                </div>
                <p className="min-w-0 text-sm/5 text-fg-2">
                  Records 5 seconds, then plays it back.
                  <br />
                  It never leaves this browser.
                </p>
              </div>
            ) : undefined
          }
        />
        {previewTrack && hasCameraControls && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
              <span ref={settingsRef}>
                <Button
                  kind="secondary"
                  icon="tune"
                  aria-expanded={cameraSettingsOpen}
                  onClick={() => setCameraSettingsOpen((open) => !open)}
                >
                  Camera settings
                </Button>
              </span>
              <p className="min-w-0 text-sm/5 text-fg-2">
                Brightness, zoom and focus.
                <br />
                Changes your picture in the call and in your recording.
              </p>
            </div>
            {cameraSettingsOpen && (
              <CameraSettings
                key={previewTrack.id}
                track={previewTrack}
                onClose={() => {
                  setCameraSettingsOpen(false);
                  settingsRef.current?.querySelector('button')?.focus();
                }}
              />
            )}
          </div>
        )}
        {!micOnly && (
          // With large text on a phone the row is hardly wider than "microphone": the icon stands above the words.
          <div className="flex flex-wrap items-start gap-x-3 gap-y-2 max-[20rem]:[&>button]:flex-wrap max-[20rem]:[&>button]:px-0.5">
            <Button
              kind="secondary"
              icon="videocam_off"
              disabled={(!stream && !previewError) || live || reopening}
              onClick={() => void chooseMicOnly(true)}
              aria-describedby={micOnlyHintId}
            >
              Use microphone only
            </Button>
            <p id={micOnlyHintId} className="min-w-0 text-sm/5 text-fg-2">
              No camera, or a slow computer?
              <br />
              {solo ? 'Record with microphone only.' : 'Join with microphone only.'}
            </p>
          </div>
        )}
        <RecordingControls capture={capture} solo={solo} />
      </Disclosure>
    </div>
  );
}
