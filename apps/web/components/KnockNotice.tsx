'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { Role, WaitingPerson } from '@openmeet/protocol';
import { announce } from '@/lib/announce';
import { useChime } from '@/hooks/use-problem-alert';
import { Row, filledBtn, quietBtn } from './BackupNotice';

// A longer list is the host's to work through one at a time; the rest is a count.
const MAX_ROWS = 3;

/** A waiting person as the People panel writes them. */
export function knockLabel(p: WaitingPerson): string {
  const name = p.displayName || 'Guest';
  return p.role === 'producer' ? `${name} (Producer)` : p.companion ? `${name} (Presenting)` : name;
}

/**
 * The people at the door of a room with a waiting room, for its host: one row
 * each, with Let in and Refuse. Its own component so the rows stay out of the
 * stage's body.
 */
export function KnockNotice({
  role,
  waiting,
  onAdmit,
  heard,
}: {
  role: Role | null;
  waiting: WaitingPerson[];
  onAdmit?: ((peerId: string, admit: boolean) => void) | undefined;
  heard?: Set<string> | undefined;
}): ReactNode {
  const [own] = useState(() => new Set<string>());
  const spoken = heard ?? own;
  const chime = useChime();
  // shortcut: people who knock in the same update are announced back to back, so a screen reader may speak only the last; say them in one sentence if that proves real.
  useEffect(() => {
    if (role !== 'host') return;
    let knocked = false;
    for (const p of waiting) {
      if (spoken.has(p.peerId)) continue;
      spoken.add(p.peerId);
      knocked = true;
      announce(`${knockLabel(p)} wants to join`);
    }
    if (knocked && document.hidden) chime();
  }, [role, waiting, spoken, chime]);

  if (role !== 'host') return null;
  const more = waiting.length - MAX_ROWS;
  return (
    <>
      {waiting.slice(0, MAX_ROWS).map((p) => {
        const label = knockLabel(p);
        return (
          <Row key={p.peerId} tone="status" silent>
            <span className="flex min-w-0 max-w-full items-baseline gap-1">
              <bdi className="inline-block max-w-[14rem] truncate font-medium">{label}</bdi>{' '}
              <span>wants to join</span>
            </span>
            <span className="flex gap-2">
              <button
                type="button"
                aria-label={`Let ${label} in`}
                onClick={() => onAdmit?.(p.peerId, true)}
                className={filledBtn}
              >
                Let in
              </button>
              <button
                type="button"
                aria-label={`Refuse ${label}`}
                onClick={() => onAdmit?.(p.peerId, false)}
                className={quietBtn}
              >
                Refuse
              </button>
            </span>
          </Row>
        );
      })}
      {more > 0 && <Row tone="status" silent>and {more} more waiting</Row>}
    </>
  );
}
