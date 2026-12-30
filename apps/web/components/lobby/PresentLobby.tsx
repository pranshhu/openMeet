'use client';

import { useState, type ReactNode } from 'react';
import { recallName, rememberName } from '@/lib/join-name';
import { isScreenShareSupported } from '@/lib/screen';
import { SiteHeader } from '@/components/Logo';
import { Icon } from '@/components/Icon';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { primaryBtn } from './classes';
import { NameField } from './NameField';
import { InviteLinks } from './InviteLinks';
import { SingleKeysSwitch } from './SingleKeysSwitch';
import { RecordingDisclosure } from './RecordingDisclosure';

export function PresentLobby({
  slug,
  isHost,
  error,
  onPresentOnly,
}: {
  slug: string;
  isHost: boolean;
  error: string | null;
  onPresentOnly(name: string): Promise<void>;
}): ReactNode {
  const canShareScreen = isScreenShareSupported();
  // Kept for this tab, so a reload from a status screen does not ask again.
  const [name, setName] = useState(recallName);
  return (
    <main className="theme-light min-h-screen bg-white text-[#202124]">
      <SiteHeader />

      <div className="mx-auto flex max-w-sm flex-col items-center gap-6 px-4 pb-16 pt-6 text-center lg:pt-10">
        <div className="flex flex-col gap-3">
          <h1 className="text-[28px] font-normal leading-tight tracking-tight">Ready to present?</h1>
          <p className="text-[15px] leading-relaxed text-[#5f6368]">
            This device joins only to share its screen — no camera or mic. To be on camera, join from
            your main device with the normal link.
          </p>
        </div>
        <form
          className="flex w-full flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            // Enter in the field is a user gesture, so the screen picker may open.
            if (canShareScreen) void onPresentOnly(name);
          }}
        >
          <NameField
            name={name}
            onName={(value) => {
              setName(value);
              rememberName(value);
            }}
          />
          {canShareScreen ? (
            <button
              type="submit"
              disabled={!name.trim()}
              className={`inline-flex w-full items-center justify-center gap-2 ${primaryBtn}`}
            >
              <Icon name="present" size={20} />
              Share screen &amp; join
            </button>
          ) : (
            <p className="text-sm text-[#5f6368]">
              This device can&#39;t share its screen — open this link on a computer.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-[#b3261e]">
              {error}
            </p>
          )}
        </form>
        <RecordingDisclosure isHost={isHost} presenting />
        <TelemetryNotice />
        <InviteLinks slug={slug} isHost={isHost} />
        <SingleKeysSwitch />
      </div>
    </main>
  );
}
