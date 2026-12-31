'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { Role, WaitingPerson } from '@openmeet/protocol';
import { announce } from '@/lib/announce';
import { presentOnlyLabel } from '@/lib/remote-screens';
import { useChime } from '@/hooks/use-problem-alert';
import { Notice } from './ui/Notice';

// A longer list is the host's to work through one at a time; the rest is a count.
const MAX_ROWS = 3;

/** A waiting person as the People panel writes them. */
export function knockLabel(p: WaitingPerson): string {
  const name = p.displayName || 'Guest';
  return p.role === 'producer' ? `${name} (Producer)` : p.companion ? presentOnlyLabel(name) : name;
}

/** The waiting screen and the call each draw this, so the names are said here, once, and not by each Notice. */
export function KnockNotice({
  role,
  waiting,
  onAdmit,
  heard,
  listed,
}: {
  role: Role | null;
  waiting: WaitingPerson[];
  onAdmit?: ((peerId: string, admit: boolean) => void) | undefined;
  heard?: Set<string> | undefined;
  /** The People panel lists them, so nothing is drawn here. They are still said, and the chime still sounds. */
  listed?: boolean | undefined;
}): ReactNode {
  const [own] = useState(() => new Set<string>());
  const spoken = heard ?? own;
  const chime = useChime();
  useEffect(() => {
    if (role !== 'host') return;
    const fresh = waiting.filter((p) => !spoken.has(p.peerId));
    if (fresh.length === 0) return;
    for (const p of fresh) spoken.add(p.peerId);
    announce(`${fresh.map(knockLabel).join(', ')} ${fresh.length > 1 ? 'want' : 'wants'} to join`);
    if (document.hidden) chime();
  }, [role, waiting, spoken, chime]);

  if (role !== 'host' || listed) return null;
  const more = waiting.length - MAX_ROWS;
  return (
    <>
      {waiting.slice(0, MAX_ROWS).map((p) => {
        const label = knockLabel(p);
        return (
          <Notice
            key={p.peerId}
            kind="knock"
            speak={false}
            avatar={p.displayName || 'Guest'}
            title={
              <>
                <bdi>{label}</bdi> wants to join
              </>
            }
            actions={[
              { label: 'Let in', name: `Let ${label} in`, onClick: () => onAdmit?.(p.peerId, true) },
              { label: 'Refuse', name: `Refuse ${label}`, onClick: () => onAdmit?.(p.peerId, false) },
            ]}
          />
        );
      })}
      {more > 0 && <Notice kind="toast" speak={false} title={`and ${more} more waiting`} />}
    </>
  );
}
