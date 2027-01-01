'use client';

import { useState, type ReactNode } from 'react';
import { recallName, rememberName } from '@/lib/join-name';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { RecBadge } from '@/components/ui/RecBadge';
import { LobbyHeader } from './LobbyHeader';
import { NameField } from './NameField';
import { InviteLinks } from './InviteLinks';
import { SingleKeysSwitch } from './SingleKeysSwitch';

export function ProducerLobby({
  slug,
  isHost,
  onJoin,
}: {
  slug: string;
  isHost: boolean;
  onJoin(name: string): void;
}): ReactNode {
  // Kept for this tab, so a reload from a status screen does not ask again.
  const [name, setName] = useState(recallName);
  return (
    <main className="theme-dark min-h-dvh bg-bg text-fg">
      <LobbyHeader
        slug={slug}
        badge={
          <span className="hidden sm:inline-flex">
            <RecBadge state="watching" />
          </span>
        }
      />

      <div className="px-4 pt-2 pb-12 sm:px-6 sm:pt-16">
        <div className="mx-auto flex max-w-100 flex-col gap-4">
          <p className="flex">
            <Chip kind="role">Producer · camera and voice not recorded</Chip>
          </p>
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            Join to watch
          </h1>
          <div className="text-base/6 text-fg-2">
            <p>You’ll see and hear the call and can chat.</p>
            <p>Your camera and microphone stay off.</p>
            <p>Only your name and chat are saved, with the take.</p>
          </div>
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!name.trim()) return;
              onJoin(name.trim());
            }}
          >
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
              }}
            />
            <Button type="submit" size="lg" block disabled={!name.trim()}>
              Join to watch
            </Button>
          </form>
          <div className="flex flex-col items-center gap-3">
            <InviteLinks slug={slug} isHost={isHost} />
            <SingleKeysSwitch />
          </div>
        </div>
      </div>
      <TelemetryNotice short className="mx-auto max-w-188 px-4 pb-10 text-center text-sm/5 text-fg-2" />
    </main>
  );
}
