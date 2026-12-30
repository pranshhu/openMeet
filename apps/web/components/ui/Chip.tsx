import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon';

const LOOK = {
  room: 'h-8 gap-1.5 border border-hairline bg-control px-3 font-mono text-sm/5 font-medium',
  role: 'h-6 max-w-full shrink-0 bg-hover px-2 text-xs/4 font-semibold',
};

/** A small label: the room's name, which is cut short where there is no space for it, or a person's role. */
export function Chip({ kind, children }: { kind: 'room' | 'role'; children: ReactNode }): ReactNode {
  return (
    <span className={`inline-flex min-w-0 items-center rounded-lg whitespace-nowrap text-fg ${LOOK[kind]}`}>
      {kind === 'room' && <Icon name="meeting_room" size={16} className="shrink-0 text-fg-2" />}
      <span className="truncate">{children}</span>
    </span>
  );
}
