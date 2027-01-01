import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon';

export type RecBadgeState = 'idle' | 'guest-idle' | 'watching' | 'countdown' | 'recording' | 'saving' | 'stopped';

const LOOK: Record<RecBadgeState, string> = {
  idle: 'border-hairline bg-control text-fg',
  'guest-idle': 'border-hairline bg-control text-fg',
  watching: 'border-hairline bg-control text-fg',
  countdown: 'border-rec-line bg-rec-tint text-fg',
  recording: 'flex-wrap border-transparent bg-rec-fill text-on-fill',
  saving: 'border-hairline bg-control text-fg',
  stopped: 'border-rec-line bg-rec-tint text-fg',
};

/** Whether the call is being recorded, in one capsule. The dot is steady: a pulse would ignore reduced motion. */
export function RecBadge({
  state,
  time,
  take,
  afterTake,
}: {
  state: RecBadgeState;
  time?: ReactNode;
  take?: number | undefined;
  afterTake?: boolean | undefined;
}): ReactNode {
  const ring = (
    <span
      aria-hidden="true"
      className={`size-3 shrink-0 rounded-full border-2 ${state === 'countdown' ? 'border-rec' : 'border-fg-3'}`}
    />
  );
  const clock = time != null && <span className="font-mono font-medium tabular-nums">{time}</span>;
  const takeNo = take ? (
    <>
      <span aria-hidden="true" className="font-normal">
        ·
      </span>
      <span className="font-normal">{`Take ${take}`}</span>
    </>
  ) : null;
  return (
    // The radius is half of one row: a capsule, and a box with round corners where large text needs more rows.
    <span
      className={`inline-flex min-h-8 max-w-full shrink-0 items-center gap-2 rounded-2xl border pr-4 pl-3 text-sm/5 font-semibold ${LOOK[state]}`}
    >
      {state === 'idle' && (
        <>
          {ring}
          <span>Ready to record</span>
        </>
      )}
      {state === 'guest-idle' && (
        <>
          {ring}
          <span>{afterTake ? 'The host records this call' : 'The host may record this call'}</span>
        </>
      )}
      {state === 'watching' && (
        <>
          {ring}
          <span>You’re watching · camera and voice not recorded</span>
        </>
      )}
      {state === 'countdown' && (
        <>
          {ring}
          <span>Recording starts in {time}</span>
          {takeNo}
        </>
      )}
      {state === 'recording' && (
        <>
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-on-fill" />
          <span className="sr-only">Recording</span>
          <span aria-hidden="true">REC</span>
          {clock}
          {takeNo}
        </>
      )}
      {state === 'saving' && (
        <>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true" className="shrink-0">
            <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity=".24" strokeWidth="3" />
            <path d="M12 3a9 9 0 0 1 9 9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
          </svg>
          <span>{take ? `Saving Take ${take}…` : 'Saving…'}</span>
        </>
      )}
      {state === 'stopped' && (
        <>
          <Icon name="stop" size={16} className="shrink-0 text-rec" />
          <span>Stopped</span>
          {clock}
          {takeNo}
        </>
      )}
    </span>
  );
}
