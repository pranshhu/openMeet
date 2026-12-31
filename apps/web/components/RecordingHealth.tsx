'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import type { TrackReading } from '@/hooks/recording-controller';
import { formatHiddenDuration } from '@/hooks/use-take-guard';
import { byAcks, type TrackHealth, type TrackRow, type TrackState } from '@/hooks/use-track-health';
import { formatBytes } from '@/lib/sync-report';
import { StatusDot, StatusLine } from './StatusLine';

const TRACK_LABEL: Record<TrackReading['track'], string> = {
  camera: 'Camera',
  wav: 'WAV master',
  screen: 'Screen',
};

function size(bytes: number): string {
  if (bytes < 1e9) {
    return `${(bytes / 1e6).toFixed(1)} MB`;
  }
  return `${(bytes / 1e9).toFixed(2)} GB`;
}

function status(row: TrackRow): string {
  if (row.state === 'later') {
    return 'Offered after the take';
  }
  if (row.state === 'stopped') {
    return row.who !== undefined
      ? 'Stopped. Their backup has the rest.'
      : 'Stopped. Your backup has the rest.';
  }
  if (row.state === 'quiet') {
    if (byAcks(row)) {
      return `Not reaching the host for ${formatHiddenDuration(row.idleMs)}`;
    }
    // A guest's row needs its own words: a guest named "You" otherwise reads
    // exactly like the host's own row.
    return row.who !== undefined
      ? `Not receiving for ${formatHiddenDuration(row.idleMs)}`
      : `No data for ${formatHiddenDuration(row.idleMs)}`;
  }
  if (row.state === 'behind') {
    return `${size(row.bytes - (row.acked ?? 0))} still to send`;
  }
  if (row.state === 'ok') {
    if (row.who !== undefined) {
      return 'Receiving';
    }
    return byAcks(row) ? 'Reaching the host' : 'OK';
  }
  return 'Starting…';
}

/** From the best to the worst. */
const STATES: TrackState[] = ['ok', 'starting', 'later', 'behind', 'quiet', 'stopped'];
const bad = (r: TrackRow) => r.state === 'behind' || r.state === 'quiet' || r.state === 'stopped';

/**
 * What these files come to, at least one of them. The line (`to` is who reads it) and a tile's chip
 * (`to` is 'chip') get their words here, so that the two never disagree about a file.
 */
function verdict(
  rows: readonly TrackRow[],
  to:
    | 'chip'
    | { isHost: boolean; hostName: string | null; silent: boolean; alone?: boolean | undefined; dropped?: string | undefined }
): { dot: 'ok' | 'warn' | 'wait' | 'rec'; text: string } {
  const worst = rows.reduce((w, r) => (STATES.indexOf(r.state) > STATES.indexOf(w.state) ? r : w));
  const { state } = worst;
  const dot = bad(worst) ? 'warn' : state === 'ok' ? 'ok' : 'wait';
  if (to === 'chip') {
    if (state === 'stopped') return { dot, text: 'Stopped' };
    if (state === 'starting') return { dot, text: 'Starting…' };
    if (state === 'quiet') {
      const idle = formatHiddenDuration(worst.idleMs);
      if (worst.who === undefined) return { dot, text: `No data ${idle}` };
      return { dot, text: worst.bytes > 0 ? `Behind ${idle}` : 'Not arriving' };
    }
    return { dot, text: formatBytes((rows.find((r) => r.track === 'camera') ?? worst).bytes) };
  }
  if (to.isHost) {
    if (to.dropped) {
      return rows.some((r) => bad(r) && r.who === undefined)
        ? { dot: 'warn', text: 'Check your track' }
        : { dot: 'rec', text: `${to.dropped} disconnected` };
    }
    if (bad(worst)) {
      const people = new Set(rows.filter(bad).map((r) => r.peerId));
      if (people.size > 1) return { dot, text: 'Check tracks' };
      return { dot, text: worst.who === undefined ? 'Check your track' : `Check ${worst.who}’s track` };
    }
    if (to.alone) return { dot: 'warn', text: 'Recording alone' };
    return { dot, text: state === 'starting' ? 'Tracks starting' : 'All tracks receiving' };
  }
  const host = to.hostName ?? 'the host';
  if (state === 'stopped' || state === 'quiet') return { dot, text: `Your recording isn’t reaching ${host}` };
  if (to.silent) return { dot: 'warn', text: 'Your recording is silent' };
  if (state === 'behind') return { dot, text: `Your recording is reaching ${host} slowly` };
  if (state === 'later') return { dot, text: `Your recording is offered to ${host} after the take` };
  if (state === 'starting') return { dot, text: 'Your recording is starting' };
  return { dot, text: `Your recording is reaching ${host}` };
}

/** The status bar's line while a take runs, with the list of its files behind it. */
export function RecordingHealth({
  health,
  isHost,
  hostName,
  silent,
  alone,
  dropped,
}: {
  health: TrackHealth;
  isHost: boolean;
  hostName: string | null;
  /** The host switched this guest's microphone off. */
  silent: boolean;
  /** Everyone else left the host during this take. */
  alone?: boolean | undefined;
  /** Host: who dropped out of this take, as their first names. */
  dropped?: string | undefined;
}): ReactNode {
  const rows = useSyncExternalStore(health.subscribe, health.rows, health.rows);
  if (rows.length === 0) return null;

  return (
    <StatusLine
      {...verdict(rows, { isHost, hostName, silent, alone, dropped })}
      details={
        // aria-live off: the status bar is a live region, and byte counts read
        // out every second would drown out the announcements that matter.
        <div
          data-testid="track-health-panel"
          aria-live="off"
          className="absolute top-full right-4 z-40 max-h-[60dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-hairline bg-float p-3 text-sm text-fg shadow-elev min-[861px]:right-14"
        >
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.key}>
                <div className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">{row.who ?? 'You'}</span>
                  <span className="shrink-0 text-fg-2">{TRACK_LABEL[row.track]}</span>
                  <span className="shrink-0 tabular-nums">{size(row.bytes)}</span>
                </div>
                <div className={`truncate text-xs ${bad(row) ? 'text-warn' : 'text-fg-2'}`}>{status(row)}</div>
              </li>
            ))}
          </ul>
        </div>
      }
    />
  );
}

/** How one person's recording does, on their tile of the host's page. Without `peerId` it is this browser's own. */
export function LaneChip({ health, peerId }: { health: TrackHealth; peerId?: string | undefined }): ReactNode {
  const rows = useSyncExternalStore(health.subscribe, health.rows, health.rows).filter((r) => r.peerId === peerId);
  if (rows.length === 0) return null;
  return chip(verdict(rows, 'chip'));
}

/** The chip of somebody who dropped out of the take: their files are not read any more. */
export const StoppedChip = (): ReactNode => chip({ dot: 'warn', text: 'Stopped' });

function chip({ dot, text }: ReturnType<typeof verdict>): ReactNode {
  return (
    <span className="flex h-6 max-w-full items-center gap-1 rounded-lg bg-scrim px-1 text-xs/4 font-semibold tabular-nums @[320px]:h-7 @[320px]:gap-2 @[320px]:px-3 @[320px]:text-sm/5">
      <StatusDot dot={dot} />
      <span className="sr-only">Recording: </span>
      {/* A narrow tile has no room for the words beside its name and marks. */}
      <span className="sr-only @[9rem]:not-sr-only @[9rem]:truncate">{text}</span>
    </span>
  );
}
