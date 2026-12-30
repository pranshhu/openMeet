'use client';

import type { ReactNode } from 'react';
import { WAV_SAMPLE_RATE } from '@openmeet/protocol';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { atBitrate, isHighFrameRate, presetAt, sizePerHour } from '@/lib/quality';
import { isPhone } from '@/lib/switchable-media';
import { Callout } from '@/components/ui/Callout';
import { Disclosure } from '@/components/ui/Disclosure';
import { Segmented } from '@/components/ui/Segmented';
import type { LobbyCapture } from './types';

function recordingSize({ micOnly, shownPreset, shownBitrate, deliveredFps, channels }: LobbyCapture): string {
  return micOnly
    ? sizePerHour({ ...shownPreset, videoBps: 0 }, channels)
    : sizePerHour(presetAt(atBitrate(shownPreset, shownBitrate), deliveredFps), channels);
}

export function RecordingControls({
  capture,
  solo = false,
  isHost = false,
}: {
  capture: LobbyCapture;
  solo?: boolean | undefined;
  isHost?: boolean | undefined;
}): ReactNode {
  const {
    stream,
    live,
    micOnly,
    presets,
    shownQuality,
    shownPreset,
    levels,
    shownBitrate,
    rates,
    shownFrameRate,
    portrait,
    canStereo,
    stereo,
    actual,
    deliveredFps,
    otherFps,
    wideForPortrait,
    channels,
    echoOn,
    changeQuality,
    changeFrameRate,
    changePortrait,
    changeStereo,
    changeBitrate,
  } = capture;
  const size = recordingSize(capture);
  const off = !stream || live;

  return (
    <div className="flex flex-col gap-4">
      {!micOnly && (
        <>
          <Segmented
            label="Quality"
            options={presets.map((q) => ({ value: q.id, label: q.label }))}
            value={shownQuality}
            disabled={off}
            onChange={(id) => void changeQuality(id)}
          />
          <Segmented
            label="Frame rate"
            options={rates.map((r) => ({ value: String(r), label: `${r} fps` }))}
            value={String(shownFrameRate)}
            disabled={off}
            onChange={(v) => void changeFrameRate(Number(v))}
          />
          {!isPhone() && (
            <Segmented
              label="Shape"
              options={[
                { value: 'landscape', label: 'Landscape' },
                { value: 'portrait', label: 'Portrait' },
              ]}
              value={portrait ? 'portrait' : 'landscape'}
              disabled={off}
              onChange={(v) => void changePortrait(v === 'portrait')}
            />
          )}
        </>
      )}
      {canStereo && !solo && (
        <Segmented
          label="Audio"
          options={[
            { value: 'mono', label: 'Mono, for speech' },
            { value: 'stereo', label: 'Stereo' },
          ]}
          value={stereo ? 'stereo' : 'mono'}
          onChange={(v) => changeStereo(v === 'stereo')}
        />
      )}
      {!micOnly && (
        <Disclosure title="Advanced" flat>
          <label className="flex flex-col gap-2 text-left text-sm/5 font-semibold text-fg">
            Recording bitrate
            <select
              value={shownBitrate}
              disabled={live}
              onChange={(e) => changeBitrate(e.target.value)}
              className="ds-select w-full min-w-0 font-normal pointer-coarse:text-base/6"
            >
              {levels.map((l) => (
                <option key={l.id} value={l.id}>
                  {`${l.label} · up to ${presetAt(atBitrate(shownPreset, l.id), deliveredFps).videoBps / 1e6} Mbps`}
                </option>
              ))}
            </select>
          </label>
        </Disclosure>
      )}
      <p className="text-sm/5 text-fg-2">
        {isHost
          ? `Your recording takes about ${size} an hour. Each guest sets their own quality.`
          : `About ${size} an hour.`}
      </p>
      {actual && (
        <p className="text-xs text-fg-2">
          Capturing {actual} · audio{' '}
          {/* Only the WAV master is uncompressed; without it audio is the MP4's. */}
          {isPcmCaptureSupported()
            ? `${WAV_SAMPLE_RATE / 1000}kHz/24-bit ${channels === 2 ? 'stereo' : 'mono'} uncompressed`
            : '(compressed)'}
          {echoOn && ' · echo cancellation on'}
        </p>
      )}
      {/* sr-only while empty, not hidden: a live region that appears together with its text is not reliably spoken. */}
      <div role="status" className="flex flex-col gap-2 empty:sr-only">
        {wideForPortrait && (
          <p className="text-xs text-warn">This camera gave a wide picture, not a portrait one.</p>
        )}
        {otherFps !== null && (
          <p className="text-xs text-warn">
            This camera gives {otherFps} fps at this quality, not {shownFrameRate}.
          </p>
        )}
        {isHighFrameRate(deliveredFps) && (
          <Callout kind="warn" title="50 and 60 fps need a faster computer">
            The video files are larger too. If the picture stutters, pick a lower frame rate.
          </Callout>
        )}
      </div>
    </div>
  );
}

export function RecordingSettings({ capture }: { capture: LobbyCapture }): ReactNode {
  const size = recordingSize(capture);
  const summary = capture.micOnly
    ? `Microphone only · about ${size} an hour`
    : `${capture.shownPreset.label} · ${capture.otherFps ?? capture.shownFrameRate} fps · about ${size} an hour`;
  return (
    <Disclosure title="Recording settings" summary={summary}>
      <RecordingControls capture={capture} isHost />
    </Disclosure>
  );
}
