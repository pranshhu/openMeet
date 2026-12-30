import type { ReactNode } from 'react';
import { Logo } from '@/components/Logo';
import { Chip } from '@/components/ui/Chip';

export function LobbyHeader({ slug, badge }: { slug: string; badge?: ReactNode }): ReactNode {
  return (
    <header className="flex min-h-18 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6 md:grid md:grid-cols-[1fr_auto_1fr]">
      <div className="flex min-w-0 items-center gap-3">
        <a href="/" aria-label="openMeet home" className="shrink-0 rounded-lg">
          <Logo />
        </a>
        <Chip kind="room">{slug}</Chip>
      </div>
      {badge}
    </header>
  );
}
