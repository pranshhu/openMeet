'use client';

import { useState, type ReactNode } from 'react';
import { recallName, rememberName } from '@/lib/join-name';
import { isRecordingSupported } from '@/lib/recorder';
import { presentOnlyLabel } from '@/lib/remote-screens';
import { isScreenShareSupported } from '@/lib/screen';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { RecBadge } from '@/components/ui/RecBadge';
import { LobbyHeader } from './LobbyHeader';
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
  const shownName = name.trim();
  return (
    <main className="theme-dark min-h-dvh bg-bg text-fg">
      <LobbyHeader
        slug={slug}
        badge={
          !isHost && (
            <span className="hidden sm:inline-flex">
              <RecBadge state="guest-idle" />
            </span>
          )
        }
      />

      <div className="px-4 pt-2 pb-12 sm:px-6 sm:pt-16">
        <div className="mx-auto flex max-w-100 flex-col gap-4">
          <p className="flex">
            <Chip kind="role">Present only</Chip>
          </p>
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            Share a screen <br />
            from this device
          </h1>
          <div className="text-base/6 text-fg-2">
            <p>This device joins without camera or microphone.</p>
            {isRecordingSupported() && <p>Only your shared screen and chat are recorded.</p>}
          </div>
          <RecordingDisclosure isHost={isHost} presenting />
          <form
            className="flex flex-col gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              // Enter in the field is a user gesture, so the screen picker may open.
              if (canShareScreen && shownName) void onPresentOnly(name);
            }}
          >
            <NameField
              label="Name this device"
              hint={
                <span className="wrap-anywhere">
                  {shownName
                    ? `Your screen appears as “${presentOnlyLabel(shownName)}”.`
                    : 'Others see this name on your screen.'}
                </span>
              }
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
              }}
            />
            {canShareScreen ? (
              <Button type="submit" size="lg" block icon="present" disabled={!shownName}>
                Join and share screen
              </Button>
            ) : (
              <p className="text-base/6 text-fg">
                This device can’t share its screen. Open this link on a computer.
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm/5 text-rec">
                {error}
              </p>
            )}
          </form>
          <p className="text-sm/5 text-fg-2">To be on camera, open the invite link on your main device.</p>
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
