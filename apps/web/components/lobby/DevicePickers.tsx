'use client';

import type { ReactNode } from 'react';
import { setSpeaker } from '@/lib/speaker';
import { useSpeakerId } from '@/hooks/use-speaker';
import type { LobbyCapture } from './types';

const device = 'flex min-w-0 flex-1 flex-col gap-2 text-left text-sm/5 font-semibold text-fg';
// 16 px on a touch screen, so iOS does not zoom into the field.
const deviceSelect = 'ds-select w-full min-w-0 truncate font-normal pointer-coarse:text-base/6';

export function DevicePickers({
  capture,
  micTest,
}: {
  capture: LobbyCapture;
  micTest?: ReactNode;
}): ReactNode {
  const {
    devices,
    micOnly,
    camId,
    micId,
    stream,
    live,
    speakers,
    changeDevice,
  } = capture;
  const speaker = useSpeakerId();
  if (!(devices.videoInputs.length > 0 || devices.audioInputs.length > 0)) return micTest ?? null;
  return (
    <div className="mt-4 grid gap-2 sm:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-2 sm:col-span-2 sm:flex-row">
        {!micOnly && devices.videoInputs.length > 0 && (
          <label className={device}>
            Camera
            <select
              aria-label="Camera"
              title={devices.videoInputs.find((d) => d.deviceId === camId)?.label}
              value={camId}
              disabled={!stream || live}
              onChange={(e) => void changeDevice('cam', e.target.value)}
              className={deviceSelect}
            >
              {devices.videoInputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Camera'}
                </option>
              ))}
            </select>
          </label>
        )}
        {devices.audioInputs.length > 0 && (
          <label className={device}>
            Microphone
            <select
              aria-label="Microphone"
              title={devices.audioInputs.find((d) => d.deviceId === micId)?.label}
              value={micId}
              disabled={!stream || live}
              onChange={(e) => void changeDevice('mic', e.target.value)}
              className={deviceSelect}
            >
              {devices.audioInputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || 'Microphone'}
                </option>
              ))}
            </select>
          </label>
        )}
        {speakers.length > 0 && (
          <label className={device}>
            Speaker
            <select
              aria-label="Speaker"
              value={speaker}
              onChange={(e) => setSpeaker(e.target.value)}
              className={deviceSelect}
            >
              <option value="">System default</option>
              {speakers.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `Output ${i + 1}`}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {micTest && <div className="min-w-0 sm:col-span-2">{micTest}</div>}
    </div>
  );
}
