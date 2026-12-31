import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import { Chip } from '@/components/ui/Chip';

export function LobbyHeader({ slug, badge }: { slug: string; badge?: ReactNode }): ReactNode {
  return (
    <header className="flex min-h-18 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6 lg:grid lg:grid-cols-[1fr_auto_1fr]">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        <a href="/" aria-label="openMeet home" className="shrink-0 rounded-lg">
          <Logo />
        </a>
        {/* Goes under the logo when less than 6rem are left beside it. */}
        <span className="flex min-w-0 max-w-max grow basis-24">
          <Chip kind="room">{slug}</Chip>
        </span>
      </div>
      {badge}
    </header>
  );
}
