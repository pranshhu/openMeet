'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { Role, WaitingPerson } from '@openmeet/protocol';
import { announce } from '@/lib/announce';
import { Row, filledBtn, quietBtn } from './BackupNotice';

// A longer list is the host's to work through one at a time; the rest is a count.
const MAX_ROWS = 3;

/** A waiting person as the People panel writes them. */
function labelOf(p: WaitingPerson): string {
  const name = p.displayName || 'Guest';
  return p.role === 'producer' ? `${name} (Producer)` : p.companion ? `${name} (Presenting)` : name;
}

/**
 * The people at the door of a room with a waiting room, for its host: one row
 * each, with Let in and Refuse. Its own component so the rows stay out of the
 * stage's body. A knock is spoken once through `announce()`, so the rows are
 * not live regions.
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
  /**
   * The peer ids already spoken. The waiting screen and the call each mount a
   * notice, so whoever outlives both passes the same set to both and a person
   * still at the door is not spoken again when the call replaces the screen.
   */
  heard?: Set<string> | undefined;
}): ReactNode {
  const [own] = useState(() => new Set<string>());
  const spoken = heard ?? own;
  // The call mounts this for every role, and only the host is told about the door.
  // shortcut: people who knock in the same update are announced back to back, so a screen reader may speak only the last; say them in one sentence if that proves real.
  useEffect(() => {
    if (role !== 'host') return;
    for (const p of waiting) {
      if (spoken.has(p.peerId)) continue;
      spoken.add(p.peerId);
      announce(`${labelOf(p)} wants to join`);
    }
  }, [role, waiting, spoken]);

  if (role !== 'host') return null;
  const more = waiting.length - MAX_ROWS;
  return (
    <>
      {waiting.slice(0, MAX_ROWS).map((p) => {
        const label = labelOf(p);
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
