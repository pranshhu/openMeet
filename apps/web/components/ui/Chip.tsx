import type { ReactNode } from 'react';
import { Icon } from '@/components/Icon';

const LOOK = {
  room: 'h-8 gap-1.5 border border-hairline bg-control px-3 font-mono text-sm/5 font-medium text-fg',
  role: 'min-h-6 max-w-full shrink-0 bg-hover px-2 py-1 text-xs/4 font-semibold text-fg',
  delivered: 'h-7 gap-2 border border-ok-line bg-ok-tint px-3 text-sm/5 font-semibold text-ok',
  unconfirmed: 'h-7 gap-2 border border-warn-line bg-warn-tint px-3 text-sm/5 font-semibold text-warn',
  cut: 'min-h-7 shrink-0 gap-2 border border-rec-line bg-rec-tint px-3 text-sm/5 font-semibold text-fg',
};

/** A small label: the room's name, which is cut short where there is no space for it, a person's role, which takes more lines instead, whether the host has a safety copy, or a file that is not whole. */
export function Chip({
  kind,
  children,
}: {
  kind: 'room' | 'role' | 'delivered' | 'unconfirmed' | 'cut';
  children: ReactNode;
}): ReactNode {
  return (
    <span className={`inline-flex min-w-0 items-center rounded-lg ${LOOK[kind]}`}>
      {kind === 'room' && <Icon name="meeting_room" size={16} className="shrink-0 text-fg-2" />}
      {kind === 'delivered' && <Icon name="check" size={16} className="shrink-0" />}
      {kind === 'unconfirmed' && <Icon name="error" size={16} className="shrink-0" />}
      {kind === 'cut' && <Icon name="error" size={16} className="shrink-0 text-rec" />}
      <span className={kind === 'role' ? 'wrap-anywhere' : 'truncate'}>{children}</span>
    </span>
  );
}
