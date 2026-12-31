'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

// How often a meter is read: quick enough to follow speech, slow enough to cost
// nothing beside the encoder.
const METER_POLL_MS = 100;
// Samples read each time: 171 ms at 48 kHz, longer than the gap between two
// readings, so no sound falls between them.
const METER_WINDOW_SAMPLES = 8192;
// How far a bar falls per reading once the sound drops, so a peak can be seen.
const METER_FALL = 5;

/** A peak sample (0 to 1) as a bar width: empty at -60 dBFS or less, 100 at full scale. */
export function levelPercent(peak: number): number {
  return Math.max(0, Math.min(100, Math.round((20 * Math.log10(peak) + 60) / 0.6))) || 0;
}

function LevelRow({
  ctx,
  name,
  stream,
  percent,
  onPercent,
}: {
  /** The panel's audio context; null before it exists and where there is no Web Audio. */
  ctx: AudioContext | null;
  name: string;
  stream: MediaStream | null;
  percent: number;
  onPercent: (percent: number) => void;
}) {
  const meter = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!ctx || !stream) return;
    let source: MediaStreamAudioSourceNode;
    let analyser: AnalyserNode;
    try {
      // Listening only. The analyser is where this path ends: it is connected
      // to nothing, so what it hears is never played and never recorded.
      source = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = METER_WINDOW_SAMPLES;
      source.connect(analyser);
    } catch {
      // The stream has no audio track: the bar stays empty and the fader works.
      return;
    }
    const samples = new Float32Array(METER_WINDOW_SAMPLES);
    // Written straight to the DOM: a React render per person ten times a
    // second would run beside the encoder.
    const draw = (value: number) => {
      const el = meter.current;
      if (!el) return;
      el.setAttribute('aria-valuenow', String(value));
      (el.firstElementChild as HTMLElement).style.width = `${value}%`;
    };
    let shown = 0;
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const v of samples) {
        const abs = Math.abs(v);
        if (abs > peak) peak = abs;
      }
      shown = Math.max(levelPercent(peak), shown - METER_FALL);
      draw(shown);
    }, METER_POLL_MS);
    return () => {
      clearInterval(timer);
      draw(0);
      try {
        source.disconnect();
      } catch {
        // The context closed first and took its nodes with it.
      }
    };
  }, [ctx, stream]);

  return (
    <li className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span title={name} className="min-w-0 truncate font-semibold text-fg">
          {name}
        </span>
        <span className="shrink-0 font-mono text-xs/4 font-medium">{percent}%</span>
      </div>
      {/* 44px to drag on a phone. */}
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={percent}
        onChange={(e) => onPercent(Number(e.target.value))}
        aria-label={`Volume for ${name}`}
        aria-valuetext={`${percent} percent`}
        className="ds-range max-sm:h-11"
        style={{ '--p': `${percent}%` } as CSSProperties}
      />
      <div
        ref={meter}
        role="meter"
        aria-label={`What ${name} sends`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={0}
        className="h-2 overflow-hidden rounded-full bg-hover"
      >
        <div className="h-full w-0 rounded-full bg-ok transition-[width] duration-100" />
      </div>
    </li>
  );
}

/**
 * A fader for each other person: how loud this tab plays them. The value ends
 * up as the volume of that person's <video> elements and nowhere else, so
 * what the others hear and every recording stay as they were. Under it, a
 * meter of what arrives from that person, whatever the fader says.
 */
export function LevelsPanel({
  peers,
  volumes,
  onVolume,
}: {
  /** The people who have a tile, in tile order. */
  peers: { peerId: string; name: string | null; stream: MediaStream | null }[];
  /** 0 to 1 by peerId. A person who is not in it plays at 1. */
  volumes: ReadonlyMap<string, number>;
  onVolume: (peerId: string, volume: number) => void;
}): ReactNode {
  // One context for all the meters, alive only while the panel is on screen.
  // It is not a context a recorder or the media board runs in, and a node
  // cannot be connected from one context to another.
  const [ctx, setCtx] = useState<AudioContext | null>(null);
  useEffect(() => {
    let made: AudioContext;
    try {
      made = new AudioContext();
    } catch {
      // No Web Audio here: the faders work and the bars stay empty.
      return;
    }
    setCtx(made);
    return () => {
      void made.close().catch(() => {});
    };
  }, []);

  if (peers.length === 0) return <p className="p-4 text-sm/5 text-fg-2">No one else to hear right now.</p>;
  return (
    <div className="flex flex-col gap-2 p-4 text-sm/5 text-fg-2">
      {/* The role: Safari takes it from a list drawn without bullets. */}
      <ul role="list" className="mb-2 flex flex-col gap-4">
        {peers.map((p) => (
          <LevelRow
            key={p.peerId}
            ctx={ctx}
            name={p.name ?? 'Guest'}
            stream={p.stream}
            percent={Math.round((volumes.get(p.peerId) ?? 1) * 100)}
            onPercent={(percent) => onVolume(p.peerId, percent / 100)}
          />
        ))}
      </ul>
      <p>The bar under each slider shows what that person is sending, whatever the slider says.</p>
      <p>Only changes what you hear. Recordings stay as they are.</p>
    </div>
  );
}
