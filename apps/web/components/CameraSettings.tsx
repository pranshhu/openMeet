'use client';

import { useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { applyCameraSetting, cameraControls, type CameraControl } from '@/lib/camera-controls';
import { isPhone } from '@/lib/switchable-media';
import { Button } from './ui/Button';
import { Switch } from './ui/Switch';

// The slider that only means something while its automatic switch is off.
const AUTO_OF: Record<string, string> = { exposureTime: 'exposureMode', colorTemperature: 'whiteBalanceMode' };

/** A slider's value as the screen shows it: Brightness signed, Zoom as a factor, the rest the number. */
function shown(key: string, value: number): string {
  const n = Math.round(value * 100) / 100;
  if (key === 'exposureCompensation') return n > 0 ? `+${n}` : String(n);
  return key === 'zoom' ? `${n}×` : String(n);
}

/** The switch of a framing guide the caller draws over its own preview. */
export type FramingGuideSwitch = { on: boolean; onChange(on: boolean): void };

/**
 * Sliders for the settings this camera offers the browser. A change goes to the
 * camera behind the call's video track, so it shows in the call and in a
 * recording that is running. Nothing is stored or sent to anyone.
 */
export function CameraSettings({
  track,
  onClose,
  framingGuide,
}: {
  track: MediaStreamTrack;
  onClose: () => void;
  framingGuide?: FramingGuideSwitch | undefined;
}): ReactNode {
  const [opened] = useState(() => cameraControls(track));
  const [controls, setControls] = useState(opened);
  const [refused, setRefused] = useState(false);
  // Settings waiting for the request in flight, by key, oldest first. A slider
  // that is dragged leaves only its newest value here.
  const waiting = useRef(new Map<string, number | boolean>());
  const sending = useRef(false);

  async function send() {
    if (sending.current) return;
    sending.current = true;
    while (waiting.current.size > 0) {
      const [key, value] = waiting.current.entries().next().value!;
      waiting.current.delete(key);
      try {
        await applyCameraSetting(track, key, value);
        setRefused(false);
      } catch {
        waiting.current.clear();
        setRefused(true);
        setControls(cameraControls(track));
      }
    }
    sending.current = false;
  }

  function change(key: string, patch: { on: boolean } | { value: number }) {
    setControls((all) => all.map((c) => (c.key === key ? ({ ...c, ...patch } as CameraControl) : c)));
    ask(key, 'on' in patch ? patch.on : patch.value);
  }

  function ask(key: string, value: number | boolean) {
    waiting.current.set(key, value);
    void send();
  }

  function reset() {
    setControls(opened);
    for (const c of opened) if (c.kind === 'switch') ask(c.key, c.on);
    for (const c of opened) if (c.kind === 'range') ask(c.key, c.value);
  }

  const id = useId();
  const on = (key: string) => controls.some((c) => c.key === key && c.kind === 'switch' && c.on);

  return (
    <div
      role="dialog"
      aria-labelledby={`${id}-title`}
      className="theme-dark mb-2 flex max-h-[40dvh] w-full max-w-90 flex-col gap-4 overflow-y-auto overflow-x-hidden rounded-2xl border border-hairline bg-float p-4 text-fg shadow-elev"
    >
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between gap-2">
          <h2 id={`${id}-title`} className="text-sm/5 font-semibold">
            Camera settings
          </h2>
          <Button kind="link" size="sm" onClick={reset}>
            Reset
          </Button>
        </div>
        <p className="text-sm/5 text-fg-2">Changes your picture in the call and in your recording.</p>
      </div>
      {controls.map((c) =>
        c.kind === 'range' ? (
          <div key={c.key} className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-2 text-sm/5 font-semibold">
              <label htmlFor={`${id}-${c.key}`}>{c.label}</label>
              <span className="font-mono text-xs/4 font-medium text-fg-2">{shown(c.key, c.value)}</span>
            </div>
            <input
              id={`${id}-${c.key}`}
              type="range"
              min={c.min}
              max={c.max}
              step={c.step}
              value={c.value}
              aria-valuetext={shown(c.key, c.value)}
              disabled={on(AUTO_OF[c.key] ?? '')}
              onChange={(e) => change(c.key, { value: Number(e.target.value) })}
              className="ds-range"
              style={{ '--p': `${((c.value - c.min) / (c.max - c.min)) * 100}%` } as CSSProperties}
            />
          </div>
        ) : (
          <Switch key={c.key} label={c.label} checked={c.on} onChange={(on) => change(c.key, { on })} />
        )
      )}
      {framingGuide && !isPhone() && (
        <Switch
          label="Framing guide (only you see it)"
          checked={framingGuide.on}
          onChange={(on) => framingGuide.onChange(on)}
        />
      )}
      {refused && (
        <p role="alert" className="text-sm/5 text-rec">
          Your camera did not take that setting.
        </p>
      )}
      <div className="flex justify-end">
        <Button kind="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  );
}
