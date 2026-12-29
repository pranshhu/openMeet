'use client';

import { useState, type ReactNode } from 'react';
import { recallName, rememberName } from '@/lib/join-name';
import { SiteHeader } from '@/components/Logo';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { primaryBtn } from './classes';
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
    <main className="theme-light min-h-screen bg-white text-[#202124]">
      <SiteHeader />

      <div className="mx-auto flex max-w-sm flex-col items-center gap-6 px-4 pb-16 pt-6 text-center lg:pt-10">
        <div className="flex flex-col gap-3">
          <h1 className="text-[28px] font-normal leading-tight tracking-tight">Join as a producer</h1>
          <p className="text-[15px] leading-relaxed text-[#5f6368]">
            You’ll watch the call without being recorded. Your camera and mic stay off; you can chat
            and share your screen from the call.
          </p>
        </div>
        <form
          className="flex w-full flex-col gap-4"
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
          <button type="submit" disabled={!name.trim()} className={`w-full ${primaryBtn}`}>
            Join now
          </button>
        </form>
        <TelemetryNotice />
        <InviteLinks slug={slug} isHost={isHost} />
        <SingleKeysSwitch />
      </div>
    </main>
  );
}
