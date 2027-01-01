'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { Role } from '@openmeet/protocol';
import { useNarrow } from '@/hooks/use-narrow';
import type { CallPhase } from '@/hooks/useRoom';
import { Icon } from './Icon';
import { Logo } from './Logo';
import { CountdownLeft } from './RecordingNotice';
import { RecBadge, type RecBadgeState } from './ui/RecBadge';

function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

/** How long this take has run: since `from`, or else since this was drawn, which is as the take starts. */
export function Elapsed({
  from,
  format = clock,
}: {
  from?: number | undefined;
  format?: ((ms: number) => string) | undefined;
}): ReactNode {
  const [drawn] = useState(() => Date.now());
  const [now, setNow] = useState(drawn);
  const since = from ?? drawn;
  // On the take's own whole seconds, so that two clocks of one take change together.
  useEffect(() => {
    let id: ReturnType<typeof setTimeout>;
    const wait = () => {
      id = setTimeout(() => {
        setNow(Date.now());
        wait();
      }, 1000 - ((Date.now() - since) % 1000));
    };
    wait();
    return () => clearTimeout(id);
  }, [since]);
  // aria-live off: the bar is a live region, and a clock read out every second would drown out what matters.
  return (
    <span role="timer" aria-live="off">
      {format(now - since)}
    </span>
  );
}

/** The call's top bar: where the room is, whether it is recorded, and how the take is going. */
export function StatusBar({
  role,
  slug,
  phase,
  roomRecording,
  countdownEndsAt = null,
  stopped,
  canRecord,
  companion,
  hint,
  take,
  takeStartedAt,
  afterTake,
  peopleCount,
  markerCount,
  unprotectedRecording,
  line,
  spoken,
  invite,
  shortcuts,
}: {
  role: Role | null;
  slug: string;
  phase: CallPhase;
  roomRecording: boolean;
  countdownEndsAt?: number | null | undefined;
  /** Host: nothing of `take` is being saved. `atMs`: how long it had run by then, null when nobody knows. */
  stopped?: { atMs: number | null } | undefined;
  canRecord: boolean;
  companion?: boolean | undefined;
  hint: string | null;
  take?: number | undefined;
  takeStartedAt?: number | undefined;
  afterTake?: boolean | undefined;
  peopleCount: number;
  markerCount: number;
  unprotectedRecording?: boolean | undefined;
  /** How the take is going, in a few words. On a phone it stands on the stage instead. */
  line?: ReactNode;
  spoken: readonly string[];
  invite?: ReactNode;
  shortcuts?: ReactNode;
}): ReactNode {
  const narrow = useNarrow();
  // One row for a guest on a phone: the mark, the badge and the number of people. What needs words takes a row under it.
  const oneRow = narrow && role === 'guest' && !companion;
  const badge: RecBadgeState | null = stopped
    ? 'stopped'
    : phase === 'recording' || roomRecording
      ? 'recording'
      : countdownEndsAt !== null
        ? 'countdown'
        : role === 'producer'
          ? 'watching'
          : phase === 'finalizing'
            ? 'saving'
            : companion || role === 'guest'
              ? phase === 'in-call' || phase === 'done'
                ? 'guest-idle'
                : null
              : role === 'host' && canRecord && (phase === 'in-call' || phase === 'done')
                ? 'idle'
                : null;
  return (
    // Always mounted and live: "am I being recorded" is the one status that must not be silent.
    // Three columns from 861px at the usual text size, in rem: with larger text they would leave the line no width.
    // The first is never narrower than the room name: a long badge wraps instead of lying over it.
    <div
      data-testid="status-bar"
      aria-live="polite"
      className={`relative flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-hairline bg-surface ${oneRow ? 'px-3 py-[7px]' : 'px-4 py-2'} text-sm min-[53.8125rem]:grid min-[53.8125rem]:min-h-14 min-[53.8125rem]:grid-cols-[minmax(min-content,1fr)_auto_1fr] min-[53.8125rem]:px-14`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        {/* Not a link: going home would drop the call. */}
        <Logo mark={narrow} className="shrink-0" />
        {!oneRow && (
          <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-hairline bg-control px-3 font-mono text-sm font-medium whitespace-nowrap text-fg">
            <Icon name="meeting_room" size={16} className="shrink-0 text-fg-2" />
            {slug}
          </span>
        )}
        {invite}
        {hint && <span className={oneRow ? 'sr-only' : 'min-w-0 text-xs leading-snug text-fg-2 sm:text-sm'}>{hint}</span>}
        {spoken.map((said) => (
          <span key={said} className="sr-only">
            {said}
          </span>
        ))}
      </div>
      {/* It takes what the row leaves, and its words wrap before it does. */}
      <div className={`flex justify-center ${oneRow ? 'flex-1' : ''}`}>
        {badge && (
          <RecBadge
            state={badge}
            time={
              stopped ? (
                stopped.atMs !== null && clock(stopped.atMs)
              ) : phase === 'recording' ? (
                <Elapsed from={takeStartedAt} />
              ) : badge === 'countdown' && countdownEndsAt !== null ? (
                <span aria-live="off">
                  <CountdownLeft endsAt={countdownEndsAt} />
                </span>
              ) : undefined
            }
            take={badge === 'countdown' ? (role === 'host' ? (take ?? 0) + 1 : undefined) : take}
            afterTake={afterTake}
          />
        )}
      </div>
      <div className={oneRow ? 'contents' : 'flex min-w-0 flex-wrap items-center justify-end gap-x-4 gap-y-1'}>        {phase === 'recording' && markerCount > 0 && (
          <span className={oneRow ? 'sr-only' : 'text-fg-2'}>
            {markerCount} marker{markerCount === 1 ? '' : 's'}
          </span>
        )}
        {phase === 'recording' && unprotectedRecording && (
          // Not live: the notice says it.
          <span aria-live="off" className={`text-warn ${oneRow ? 'order-last basis-full' : ''}`}>
            This take isn’t protected if the browser crashes.
          </span>
        )}
        {line}
        <span className={`inline-flex shrink-0 items-center gap-1 font-semibold text-fg-2 ${oneRow ? 'ml-auto' : ''}`}>
          <Icon name="people" size={20} />
          {peopleCount}
          <span className="sr-only">{peopleCount === 1 ? ' person in the call' : ' people in the call'}</span>
        </span>
        {shortcuts}
      </div>
    </div>
  );
}
