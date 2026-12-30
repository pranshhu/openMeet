'use client';

import type { ReactNode } from 'react';
import { isPhone } from '@/lib/switchable-media';
import { atBitrate, formatPerHour, presetAt } from '@/lib/quality';
import { setSpeaker } from '@/lib/speaker';
import { useSpeakerId } from '@/hooks/use-speaker';
import { Icon } from '@/components/Icon';
import { picker, select } from './classes';
import type { LobbyCapture } from './types';

const device = 'flex min-w-0 flex-1 flex-col gap-2 text-left text-sm/5 font-semibold text-fg';
// 16 px on a touch screen, so iOS does not zoom into the field.
const deviceSelect = 'ds-select w-full min-w-0 truncate font-normal pointer-coarse:text-base/6';

export function DevicePickers({
  solo,
  capture,
  micTest,
  recordingSelects = true,
}: {
  solo: boolean;
  capture: LobbyCapture;
  micTest?: ReactNode;
  recordingSelects?: boolean | undefined;
}): ReactNode {
  const {
    devices,
    micOnly,
    camId,
    micId,
    stream,
    live,
    speakers,
    canStereo,
    stereo,
    shownQuality,
    presets,
    bitrateId,
    deliveredFps,
    channels,
    portrait,
    shownBitrate,
    levels,
    shownPreset,
    shownFrameRate,
    rates,
    changeDevice,
    changeStereo,
    changeQuality,
    changePortrait,
    changeBitrate,
    changeFrameRate,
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
      {recordingSelects && (
        <>
          {canStereo && !solo && (
            <label className={`${picker} sm:col-span-2`}>
              <Icon name="mic" size={18} className="shrink-0" />
              <select
                aria-label="Audio channels"
                value={stereo ? 'stereo' : 'mono'}
                onChange={(e) => changeStereo(e.target.value === 'stereo')}
                className={select}
              >
                <option value="mono">Audio: Mono · for speech</option>
                <option value="stereo">Audio: Stereo · for music</option>
              </select>
            </label>
          )}
          <label hidden={micOnly} className={`${picker} sm:col-span-2`}>
            <Icon name="settings" size={18} className="shrink-0" />
            <select
              aria-label="Recording quality"
              value={shownQuality}
              disabled={!stream || live}
              onChange={(e) => void changeQuality(e.target.value)}
              className={select}
            >
              {presets.map((q) => (
                <option key={q.id} value={q.id}>
                  {`Quality: ${q.label} · ${formatPerHour(presetAt(atBitrate(q, bitrateId), deliveredFps), channels)} per person`}
                </option>
              ))}
            </select>
          </label>
          {!isPhone() && (
            <label hidden={micOnly} className={`${picker} sm:col-span-2`}>
              <Icon name="settings" size={18} className="shrink-0" />
              <select
                aria-label="Picture shape"
                value={portrait ? 'portrait' : 'landscape'}
                disabled={!stream || live}
                onChange={(e) => void changePortrait(e.target.value === 'portrait')}
                className={select}
              >
                <option value="landscape">Shape: Landscape · 16:9</option>
                <option value="portrait">Shape: Portrait · 9:16 vertical</option>
              </select>
            </label>
          )}
          <label hidden={micOnly} className={`${picker} sm:col-span-2`}>
            <Icon name="settings" size={18} className="shrink-0" />
            <select
              aria-label="Recording bitrate"
              value={shownBitrate}
              disabled={live}
              onChange={(e) => changeBitrate(e.target.value)}
              className={select}
            >
              {levels.map((l) => (
                <option key={l.id} value={l.id}>
                  {`Bitrate: ${l.label} · up to ${presetAt(atBitrate(shownPreset, l.id), deliveredFps).videoBps / 1e6} Mbps`}
                </option>
              ))}
            </select>
          </label>
          <label hidden={micOnly} className={`${picker} sm:col-span-2`}>
            <Icon name="settings" size={18} className="shrink-0" />
            <select
              aria-label="Frame rate"
              value={shownFrameRate}
              disabled={!stream || live}
              onChange={(e) => void changeFrameRate(Number(e.target.value))}
              className={select}
            >
              {rates.map((r) => (
                <option key={r} value={r}>
                  {`Frame rate: ${r} fps`}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
    </div>
  );
}
