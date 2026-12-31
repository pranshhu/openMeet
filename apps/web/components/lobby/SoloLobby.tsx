'use client';

import { useState, type ReactNode } from 'react';
import { isRecordingSupported } from '@/lib/recorder';
import { recallName } from '@/lib/join-name';
import { PreflightPanel } from '@/components/PreflightPanel';
import { CountdownLeft } from '@/components/RecordingNotice';
import { SoloTake, type SoloPhase } from '@/components/SoloTake';
import { Elapsed } from '@/components/StatusBar';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { RecBadge } from '@/components/ui/RecBadge';
import type { LobbyBodyProps, MicStatus } from './types';
import { LobbyHeader } from './LobbyHeader';
import { InviteLinks } from './InviteLinks';
import { PreviewTile } from './PreviewTile';
import { TroubleRow } from './TroubleRow';
import { BackupsPanel } from './BackupsPanel';

export function SoloLobby({ slug, isHost, capture, kept }: LobbyBodyProps): ReactNode {
  const { stream, previewError, shownQuality, shownBitrate, deliveredFps } = capture;
  const [name] = useState(recallName);
  const [micStatus, setMicStatus] = useState<MicStatus>('waiting');
  const [{ phase, take, endsAt }, setTake] = useState<{ phase: SoloPhase; take: number; endsAt: number | null }>({
    phase: 'idle',
    take: 1,
    endsAt: null,
  });

  function onPhase(phase: SoloPhase, take: number, endsAt: number | null) {
    capture.markLive(phase !== 'idle');
    setTake({ phase, take, endsAt });
  }

  // On a phone too: it holds the clock.
  const badge =
    phase === 'counting' ? (
      <RecBadge state="countdown" time={<CountdownLeft endsAt={endsAt} />} />
    ) : phase === 'recording' ? (
      // Wraps here only: with the text at double size its one line is wider than a phone.
      <span className="contents *:flex-wrap">
        <RecBadge state="recording" time={<Elapsed />} take={take} />
      </span>
    ) : phase === 'saving' ? (
      <RecBadge state="saving" take={take} />
    ) : (
      <RecBadge state="idle" />
    );

  return (
    <main className="theme-dark min-h-dvh bg-bg text-fg">
      <LobbyHeader slug={slug} badge={!isHost && isRecordingSupported() && !previewError ? badge : undefined} />

      <div className="mx-auto flex max-w-302 flex-col items-center gap-10 px-4 pt-2 pb-12 sm:px-6 lg:grid lg:grid-cols-[minmax(0,42rem)_25rem] lg:grid-rows-[auto_1fr] lg:items-start lg:justify-center lg:gap-y-0 lg:pt-4">
        <PreviewTile
          slug={slug}
          solo
          isHost={isHost}
          name={name}
          capture={capture}
          recording={phase === 'recording'}
          onMicStatus={setMicStatus}
        />

        {/* Top-aligned with the preview, so it stays put while the column under the preview fills in. */}
        <div className="flex w-full max-w-100 min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <p className="flex items-center">
            <Chip kind="role">You’re not in the call</Chip>
          </p>
          <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
            Record on your own
          </h1>
          <SoloTake slug={slug} stream={stream} bitrateId={shownBitrate} isHost={isHost} onPhase={onPhase} />
          {phase === 'idle' && (
            <p className="text-center">
              <Button kind="link" quiet size="lg" href={`/r/${encodeURIComponent(slug)}/`}>
                Join the call instead
              </Button>
            </p>
          )}
          <div className="flex flex-col items-center gap-3">
            <InviteLinks slug={slug} isHost={isHost} />
          </div>
          <BackupsPanel solo kept={kept} />
        </div>

        {/* After the column in the DOM, so a phone reaches Start recording before the checklist. */}
        <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-2">
          <TroubleRow capture={capture} solo />
          {stream && (
            <div className="mt-3">
              <PreflightPanel
                slug={slug}
                stream={stream}
                qualityId={shownQuality}
                bitrateId={shownBitrate}
                frameRate={deliveredFps}
                isHost={isHost}
                micStatus={micStatus}
              />
              <p className="mt-3 text-sm/5 text-fg-2">
                <strong className="font-semibold text-fg">Wear headphones.</strong> Speakers leak into your mic and your recording.
              </p>
            </div>
          )}
        </div>
      </div>
      <TelemetryNotice short className="mx-auto max-w-188 px-4 pb-10 text-center text-sm/5 text-fg-2" />
    </main>
  );
}
