'use client';

import { useEffect, useRef, useState } from 'react';
import { DC_BUFFERED_HIGH_WATERMARK } from '@openmeet/protocol';
import type { TrackReading } from '@/hooks/recording-controller';

/** A recorder emits every two seconds and the host acknowledges a slow track every ten, so this
 *  long without either is not jitter. */
export const TRACK_STALL_MS = 15_000;
export const HEALTH_SAMPLE_MS = 1000;
/** Above this a sender is behind by its own definition: it has started queueing. */
export const BACKLOG_WARN_BYTES = DC_BUFFERED_HIGH_WATERMARK;

export type TrackState = 'starting' | 'ok' | 'quiet' | 'behind' | 'stopped' | 'later';
export interface TrackRow extends TrackReading {
  state: TrackState;
  /** Since the count watched for this track last changed, or since it was first seen. */
  idleMs: number;
}
/** Per track key: the last count watched, when it last changed, and whether it ever has. */
export type TrackMemory = Map<string, { bytes: number; at: number; grew: boolean }>;

/** A guest's own camera or WAV: the host's acknowledgements say whether it is arriving. */
export const byAcks = (r: TrackReading): r is TrackReading & { acked: number } =>
  r.acked !== undefined && r.track !== 'screen';

/** Every file of the take has stopped, so nothing of it is being saved any more. */
export const allStopped = (rows: readonly TrackRow[]) => rows.length > 0 && rows.every((r) => r.state === 'stopped');

export function classifyTracks(
  readings: TrackReading[],
  prev: TrackMemory,
  now: number
): { rows: TrackRow[]; seen: TrackMemory } {
  const seen: TrackMemory = new Map();
  const rows = readings.map((r): TrackRow => {
    // A recorder keeps producing into a dead channel, so a track this browser
    // streams is judged on what the host has confirmed. A still screen sends
    // too little to be acknowledged, so a screen is judged on its own bytes.
    const live = byAcks(r) ? r.acked : r.bytes;
    const was = prev.get(r.key);
    const m = !was
      ? { bytes: live, at: now, grew: false }
      : live !== was.bytes
        ? { bytes: live, at: now, grew: true }
        : was;
    seen.set(r.key, m);
    const idleMs = now - m.at;
    // A screen that is not changing may produce no data, so once a screen
    // track has had some, silence is not counted against it.
    const quiet = idleMs >= TRACK_STALL_MS && (r.track !== 'screen' || !m.grew);
    const behind = r.acked !== undefined && r.bytes - r.acked >= BACKLOG_WARN_BYTES;
    // Before `stopped`: a sender that its person switched off reads as given up too.
    const state: TrackState = r.deferred
      ? 'later'
      : r.stopped
        ? 'stopped'
        : quiet
          ? 'quiet'
          : behind
            ? 'behind'
            : m.grew
              ? 'ok'
              : 'starting';
    return { ...r, state, idleMs };
  });
  return { rows, seen };
}

export interface TrackHealth {
  subscribe(changed: () => void): () => void;
  /** The last sample. The same array until the next one. */
  rows(): readonly TrackRow[];
}

const NO_ROWS: readonly TrackRow[] = [];

/**
 * Reads this take's files once a second while `on`. What it returns never changes, so nothing is
 * drawn again for a sample but the small components that subscribe to it.
 * `read` and `onStall` must keep their identity between renders. `onStall`: this person's own camera
 * or microphone gave no data.
 */
export function useTrackHealth(
  read: (() => TrackReading[]) | undefined,
  on: boolean,
  onStall: (() => void) | undefined
): TrackHealth {
  const [store] = useState(() => {
    let rows = NO_ROWS;
    const listeners = new Set<() => void>();
    const health: TrackHealth = {
      subscribe: (changed) => {
        listeners.add(changed);
        return () => void listeners.delete(changed);
      },
      rows: () => rows,
    };
    return {
      health,
      set(next: readonly TrackRow[]) {
        rows = next;
        for (const changed of listeners) changed();
      },
    };
  });
  const memory = useRef<TrackMemory>(new Map());
  const last = useRef<TrackReading[]>([]);

  useEffect(() => {
    if (!on || !read) {
      // The hook outlives a take, and the next one must not be judged by this one.
      memory.current = new Map();
      last.current = [];
      store.set(NO_ROWS);
      return;
    }
    const sample = () => {
      // This sits inside the call screen. A throw that reached React would
      // unmount it and take "End & save" with it, so a failed read keeps the
      // last readings — judged again, so a frozen count ages into "No data".
      let readings = last.current;
      try {
        readings = last.current = read();
      } catch {
        /* judge the last reading again */
      }
      const next = classifyTracks(readings, memory.current, Date.now());
      memory.current = next.seen;
      store.set(next.rows);
      // Not the screen: the recorder that writes its file feeds its backup too.
      if (next.rows.some((r) => r.who === undefined && r.track !== 'screen' && r.state === 'quiet')) onStall?.();
    };
    sample();
    const id = setInterval(sample, HEALTH_SAMPLE_MS);
    return () => clearInterval(id);
  }, [read, on, onStall, store]);

  return store.health;
}
