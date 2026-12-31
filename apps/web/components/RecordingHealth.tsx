'use client';

import { useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import type { TrackReading } from '@/hooks/recording-controller';
import { formatHiddenDuration } from '@/hooks/use-take-guard';
import { allStopped, byAcks, type TrackHealth, type TrackRow, type TrackState } from '@/hooks/use-track-health';
import { formatBytes, formatTimecode } from '@/lib/sync-report';
import { Icon } from './Icon';
import { Elapsed } from './StatusBar';
import { LINE_PANEL, StatusDot, StatusLine } from './StatusLine';

const KIND = {
  camera: ['videocam', 'Camera'],
  wav: ['graphic_eq', 'Studio audio'],
  screen: ['screen_share', 'Screen'],
} as const satisfies Record<TrackReading['track'], unknown>;

/**
 * How one file does. A person's chip takes its words from here too. `host` is the host's name on a
 * guest's own list; without it the reader is the host, whose own files are written here and not received.
 */
function word(row: TrackRow, host?: ReactNode): ReactNode {
  const idle = formatHiddenDuration(row.idleMs);
  switch (row.state) {
    case 'later':
      return 'Offered after the take';
    case 'stopped':
      return host ? 'Stopped. Your backup has the rest.' : 'Stopped';
    case 'behind':
      return `${formatBytes(row.bytes - (row.acked ?? 0))} still to send`;
    case 'quiet':
      if (row.who !== undefined) return row.bytes > 0 ? `Behind ${idle}` : 'Not arriving';
      return host && byAcks(row) ? <>Not reaching {host} for {idle}</> : `No data ${idle}`;
    case 'ok':
      if (row.who !== undefined) return 'Receiving';
      if (!host) return 'Saving';
      return byAcks(row) ? <>Reaching {host}</> : 'OK';
    case 'starting':
      return 'Starting…';
  }
}

/** From the best to the worst. */
const STATES: TrackState[] = ['ok', 'starting', 'later', 'behind', 'quiet', 'stopped'];
const bad = (r: TrackRow) => r.state === 'behind' || r.state === 'quiet' || r.state === 'stopped';
const dotOf = (r: TrackRow) => (bad(r) ? 'warn' : r.state === 'ok' ? 'ok' : 'wait');

/**
 * What these files come to, at least one of them. The line (`to` is who reads it) and a tile's chip
 * (`to` is 'chip') get their words here, so that the two never disagree about a file.
 */
function verdict(
  rows: readonly TrackRow[],
  to:
    | 'chip'
    | { isHost: boolean; hostName: string | null; silent: boolean; alone?: boolean | undefined; dropped?: string | undefined }
): { dot: 'ok' | 'warn' | 'wait' | 'rec'; text: ReactNode } {
  const worst = rows.reduce((w, r) => (STATES.indexOf(r.state) > STATES.indexOf(w.state) ? r : w));
  const { state } = worst;
  const dot = dotOf(worst);
  if (to === 'chip') {
    if (bad(worst) || state === 'starting') return { dot, text: word(worst) };
    return { dot, text: formatBytes((rows.find((r) => r.track === 'camera') ?? worst).bytes) };
  }
  if (to.isHost) {
    if (allStopped(rows)) return { dot: 'rec', text: 'Tracks stopped' };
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
  const screens = rows.every((r) => r.track === 'screen' && r.who === undefined);
  return { dot, text: `Your ${screens ? 'screen' : 'recording'} is reaching ${host}` };
}

/** One row per file. `you` is the name on this browser's own; `host` as in `word`. */
function TrackRows({ rows, you, host }: { rows: readonly TrackRow[]; you: string; host?: ReactNode }): ReactNode {
  return (
    // aria-live off: byte counts read out every second would drown out what matters. The line says the trouble.
    <ul aria-live="off" className="space-y-2">
      {rows.map((row) => {
        const [icon, kind] = KIND[row.track];
        return (
          <li key={row.key} className="flex flex-wrap items-center gap-x-[12px] gap-y-1 rounded-xl border border-hairline bg-control p-[12px]">
            <span className="flex size-[40px] shrink-0 items-center justify-center rounded-lg bg-hover text-fg-2">
              <Icon name={icon} size={20} />
            </span>
            <span className="min-w-0 flex-1 basis-20">
              <bdi className="block truncate font-semibold">{row.who ?? you}</bdi>
              <span className="block text-xs text-fg-2">{kind}</span>
            </span>
            <span className="ml-auto flex max-w-full flex-col items-end">
              <span className="font-mono font-medium tabular-nums">{formatBytes(row.bytes)}</span>
              <span className={`flex items-center gap-[8px] tabular-nums ${bad(row) ? 'text-warn' : 'text-fg-2'}`}>
                <StatusDot dot={dotOf(row)} />
                <span className="min-w-0 wrap-anywhere">{word(row, host)}</span>
              </span>
            </span>
            {row.state === 'stopped' && !host && (
              <span className="basis-full text-right text-xs text-fg-2">
                {row.who === undefined ? 'Your backup has the rest.' : 'Their browser may have the rest.'}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** SlideControls listens on the window: in a list these two scroll, and do not turn the slides that everyone sees. */
const keepPageKeys = (e: KeyboardEvent) => {
  if (e.key === 'PageUp' || e.key === 'PageDown') e.stopPropagation();
};

/** The host's tab while a take runs: every file, and the folder they go to. */
export function TracksTab({
  health,
  take,
  startedAt,
  stoppedMs,
  you,
  folderName,
}: {
  health: TrackHealth;
  take: number | undefined;
  startedAt: number | undefined;
  /** How long the take had run when its last file stopped. */
  stoppedMs?: number | null | undefined;
  you: string;
  folderName: string | null | undefined;
}): ReactNode {
  const rows = useSyncExternalStore(health.subscribe, health.rows, health.rows);
  return (
    // tabIndex: nothing in it takes the focus, and a keyboard could not scroll it.
    <div tabIndex={0} onKeyDown={keepPageKeys} className="flex min-h-full flex-col text-sm focus-visible:-outline-offset-2">
      <div className="flex-1 p-4">
        <div className="mb-3 flex items-baseline justify-between gap-3">
          <span className="font-semibold">{take ? `Take ${take}` : 'This take'}</span>
          <span className="font-mono tabular-nums text-fg-2">
            {typeof stoppedMs === 'number' ? formatTimecode(stoppedMs) : <Elapsed from={startedAt} format={formatTimecode} />}
          </span>
        </div>
        <TrackRows rows={rows} you={you} />
      </div>
      {folderName && (
        <div className="border-t border-hairline p-4">
          <span className="text-fg-2">Saving to</span>
          <bdi className="mt-2 block rounded-lg border border-hairline bg-bg px-3 py-2 font-mono wrap-anywhere">{folderName}</bdi>
        </div>
      )}
    </div>
  );
}

/** The line while a take runs. Behind it are the files: the host's in a tab, a guest's in a list of its own. */
export function RecordingHealth({
  health,
  isHost,
  hostName,
  silent,
  alone,
  dropped,
  tab,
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
  tab?: { open: boolean; onToggle: () => void } | undefined;
}): ReactNode {
  const rows = useSyncExternalStore(health.subscribe, health.rows, health.rows);
  if (rows.length === 0) return null;
  const line = verdict(rows, { isHost, hostName, silent, alone, dropped });
  if (tab) return <StatusLine testId="track-health" {...line} press={{ open: tab.open, onPress: tab.onToggle }} />;

  return (
    <StatusLine
      testId="track-health"
      {...line}
      details={
        <div
          data-testid="track-health-panel"
          // As in TracksTab.
          tabIndex={0}
          onKeyDown={keepPageKeys}
          aria-live="off"
          className={LINE_PANEL}
        >
          <TrackRows rows={rows} you="You" host={isHost ? undefined : hostName ? <bdi>{hostName}</bdi> : 'the host'} />
        </div>
      }
    />
  );
}

interface LaneChipProps {
  health: TrackHealth;
  peerId?: string | undefined;
  /** On that person's shared screen instead: that it is recorded, and nothing while any file of it does not grow. */
  screen?: boolean | undefined;
}

const CHIP =
  'flex h-6 max-w-full items-center gap-1 rounded-lg bg-scrim px-1 text-xs/4 font-semibold tabular-nums @[320px]:h-7 @[320px]:gap-2 @[320px]:px-3 @[320px]:text-sm/5';

/** How one person's recording does, on their tile of the host's page. Without `peerId` it is this browser's own. */
export function LaneChip({ health, peerId, screen }: LaneChipProps): ReactNode {
  const rows = useSyncExternalStore(health.subscribe, health.rows, health.rows).filter(
    (r) => r.peerId === peerId && (!screen || r.track === 'screen')
  );
  if (rows.length === 0) return null;
  if (screen) {
    if (rows.some((r) => r.state !== 'ok')) return null;
    return (
      <span className={CHIP}>
        <Icon name="screen_share" size={16} className="shrink-0" />
        {/* A narrow picture has no room for the words beside who shares it. */}
        <span className="sr-only @[24rem]:not-sr-only">Screen recorded</span>
      </span>
    );
  }
  return chip(verdict(rows, 'chip'));
}

/** The chip of somebody who dropped out of the take: their files are not read any more. */
export const StoppedChip = (): ReactNode => chip({ dot: 'warn', text: 'Stopped' });

function chip({ dot, text }: ReturnType<typeof verdict>): ReactNode {
  return (
    <span className={CHIP}>
      <StatusDot dot={dot} />
      <span className="sr-only">Recording: </span>
      {/* A narrow tile has no room for the words beside its name and marks. */}
      <span className="sr-only @[9rem]:not-sr-only @[9rem]:truncate">{text}</span>
    </span>
  );
}
