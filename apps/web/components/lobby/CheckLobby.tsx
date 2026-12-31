'use client';

import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import { isFsAccessSupported } from '@/lib/fs-writer';
import { recallName } from '@/lib/join-name';
import type { Check } from '@/lib/preflight';
import { isRecordingSupported } from '@/lib/recorder';
import { useCopy } from '@/hooks/use-copy';
import { Icon } from '@/components/Icon';
import { PreflightPanel } from '@/components/PreflightPanel';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { Button } from '@/components/ui/Button';
import { Callout } from '@/components/ui/Callout';
import { Chip } from '@/components/ui/Chip';
import { BrowserNote } from './BrowserNote';
import { InviteLinks } from './InviteLinks';
import { LobbyHeader } from './LobbyHeader';
import { PreviewTile } from './PreviewTile';
import { TroubleRow } from './TroubleRow';
import type { LobbyBodyProps, LobbyCapture, MicStatus } from './types';

type Verdict = {
  state: 'checking' | 'ok' | 'problem';
  title: string;
  detail: string;
  summary: string;
};

const VERDICT_ICON = {
  checking: { name: 'hourglass_empty', tint: 'text-fg-2' },
  ok: { name: 'check_circle', tint: 'text-ok' },
  problem: { name: 'warning', tint: 'text-warn' },
} as const;

const SUMMARY_COPIED = 'Summary copied. Paste it into a message to the host.';
const SUMMARY_FAILED = 'Couldn’t copy. Press the button to try again.';
const MIC_SILENT_SUMMARY = 'my microphone isn’t picking up sound';

function micProblemText(mic: MicStatus, micOn: boolean): string | null {
  if (mic === 'silent') return MIC_SILENT_SUMMARY;
  // Button still on while off means OS-muted or unplugged, so "turn it on" would be false.
  if (mic === 'off') return micOn ? MIC_SILENT_SUMMARY : 'my microphone is off';
  if (mic === 'loud') return 'my microphone is too loud';
  return null;
}

function verdict(p: {
  checks: readonly Check[];
  mic: MicStatus;
  capture: LobbyCapture;
  cannotSave: boolean;
}): Verdict {
  const { checks, mic, capture, cannotSave } = p;
  if (capture.previewError) {
    return {
      state: 'problem',
      title: 'One thing to check',
      detail: '',
      summary: capture.previewError.refused
        ? 'openMeet setup check: my camera or microphone is blocked.'
        : `openMeet setup check: something needs a look: ${capture.previewError.title}.`,
    };
  }
  if (!capture.stream) {
    return {
      state: 'checking',
      title: 'Checking your setup',
      detail: 'Choose Allow if your browser asks.',
      summary: '',
    };
  }
  // connectionCheck has no fail level; warn means no answer reached us.
  const problemChecks = checks.filter(
    (c) => c.level === 'fail' || (c.id === 'connection' && c.level === 'warn')
  );
  const micProblem = micProblemText(mic, capture.micOn);
  const problems = [
    ...(micProblem ? [micProblem] : []),
    ...problemChecks.map((c) => c.message.replace(/\u00a0/g, ' ').replace(/\.$/, '')),
    ...(cannotSave ? ['this browser can’t save recordings'] : []),
  ];
  const camTrack = capture.stream.getVideoTracks()[0];
  const cameraOk = !capture.micOnly && capture.camOn && !!camTrack && camTrack.readyState !== 'ended';
  const conn = checks.find((c) => c.id === 'connection');
  if (problems.length > 0) {
    const fine = [cameraOk && 'camera', mic === 'ok' && 'microphone', conn?.level === 'ok' && 'connection'].filter(
      (part): part is string => Boolean(part)
    );
    const detail =
      fine.length === 0
        ? ''
        : fine.length === 1
          ? `The rest works: your ${fine[0]} is fine.`
          : `The rest works: your ${fine.slice(0, -1).join(', ')} and ${fine.at(-1)} are fine.`;
    return {
      state: 'problem',
      title: problems.length === 1 ? 'One thing to check' : `${problems.length} things to check`,
      detail,
      summary: `openMeet setup check: something needs a look: ${problems.join('; ')}.`,
    };
  }
  if (!conn) {
    return {
      state: 'checking',
      title: 'Checking your setup',
      detail: 'Testing your connection…',
      summary: '',
    };
  }
  if (mic === 'waiting') {
    return {
      state: 'checking',
      title: 'Checking your setup',
      detail: 'Say a word so we can hear your microphone.',
      summary: '',
    };
  }
  return cameraOk
    ? {
        state: 'ok',
        title: 'You’re all set',
        detail: 'Your camera, microphone and connection all work.',
        summary: 'openMeet setup check: my camera, microphone and connection all work.',
      }
    : {
        state: 'ok',
        title: 'You’re all set',
        detail: 'Your microphone and connection work. Your camera is off.',
        summary: 'openMeet setup check: my microphone and connection work, my camera is off.',
      };
}

function SummaryCopy({ summary, disabled }: { summary: string; disabled: boolean }): ReactNode {
  const { state, copy } = useCopy({
    persist: true,
    say: { copied: SUMMARY_COPIED, failed: SUMMARY_FAILED },
  });
  return (
    <div className="flex flex-col gap-2 text-left">
      <Button kind="primary" size="lg" block icon="content_copy" disabled={disabled} onClick={() => void copy(summary)}>
        Copy a summary for the host
      </Button>
      <p className="text-sm/5 text-fg-2">Copies one sentence you can paste into a message.</p>
      {state !== 'idle' && (
        <p className={`text-sm/5 ${state === 'failed' ? 'text-rec' : 'text-fg-2'}`}>
          {state === 'failed' ? SUMMARY_FAILED : SUMMARY_COPIED}
        </p>
      )}
    </div>
  );
}

export function CheckLobby({ slug, isHost, capture }: LobbyBodyProps): ReactNode {
  const { stream, previewError, micOn, shownQuality, shownBitrate, deliveredFps, devices } = capture;
  const [name] = useState(recallName);
  const [mic, setMic] = useState<MicStatus>('waiting');
  const [checks, setChecks] = useState<readonly Check[]>([]);
  const [, readCamAgain] = useReducer((n: number) => n + 1, 0);
  const rowRef = useRef<HTMLDivElement>(null);

  const camTrack = stream?.getVideoTracks()[0];
  useEffect(() => {
    if (!camTrack) return;
    camTrack.addEventListener?.('ended', readCamAgain);
    return () => camTrack.removeEventListener?.('ended', readCamAgain);
  }, [camTrack]);

  // Missing MP4 already fails codecCheck, so cannotSave only fires when MP4 works without folder access.
  const cannotSave = isHost && isRecordingSupported() && !isFsAccessSupported();
  const v = verdict({ checks, mic, capture, cannotSave });
  const icon = VERDICT_ICON[v.state];
  const hasPanelCallouts = checks.some((c) => c.level === 'warn' || c.level === 'fail');

  function chooseAnotherMic() {
    const details = rowRef.current?.querySelector('details');
    if (details) details.open = true;
    rowRef.current?.querySelector<HTMLSelectElement>('select[aria-label="Microphone"]')?.focus();
  }

  const micButtonOff = mic === 'off' && !micOn;
  const micCallout =
    stream && !previewError && (mic === 'silent' || mic === 'off' || mic === 'loud')
      ? micButtonOff
        ? {
            title: 'Your microphone is off',
            text: 'Turn it on with the button on the preview.',
            offerSelect: false,
          }
        : mic === 'loud'
          ? {
              title: 'Your microphone is too loud',
              text: 'Turn it down, or move back from it.',
              offerSelect: true,
            }
          : {
              title: 'Your microphone isn’t picking up sound',
              text: 'Say something. If the bar doesn’t move, unmute your mic or pick another one.',
              offerSelect: true,
            }
      : null;

  return (
    <main className="theme-dark flex min-h-dvh flex-col bg-bg text-fg">
      <LobbyHeader slug={slug} />

      <div className="mx-auto flex w-full max-w-302 flex-col items-center gap-10 px-4 pt-2 pb-12 sm:px-6 lg:grid lg:grid-cols-[minmax(0,42rem)_25rem] lg:grid-rows-[auto_1fr] lg:items-start lg:justify-center lg:gap-y-0 lg:pt-4">
        <PreviewTile
          slug={slug}
          solo={false}
          isHost={isHost}
          name={name}
          capture={capture}
          onMicStatus={setMic}
        />

        <div className="flex w-full max-w-100 min-w-0 flex-col gap-4 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <p className="flex flex-wrap items-center gap-2 text-sm/5 text-fg-2">
            <Chip kind="role">Check your setup</Chip>
            <span>Nothing is recorded on this page</span>
          </p>
          <div role="status" className="flex flex-col items-start gap-4 text-left">
            <Icon name={icon.name} size={64} className={`-ml-1 shrink-0 ${icon.tint}`} />
            <div className="flex flex-col gap-2">
              <h1 className="text-[length:var(--fs-28)] leading-[var(--lh-28)] font-semibold tracking-[-0.012em]">
                {v.title}
              </h1>
              {v.detail && <p className="text-base/6 text-fg-2">{v.detail}</p>}
            </div>
          </div>
          {micCallout && (
            <Callout
              kind="warn"
              title={micCallout.title}
              actions={
                micCallout.offerSelect && devices.audioInputs.length > 0 ? (
                  <Button kind="secondary" onClick={chooseAnotherMic}>
                    Choose another microphone
                  </Button>
                ) : undefined
              }
            >
              {micCallout.text}
            </Callout>
          )}
          {stream && (
            <div className={hasPanelCallouts ? 'w-full' : '-mt-4'}>
              <PreflightPanel
                slug={slug}
                stream={stream}
                qualityId={shownQuality}
                bitrateId={shownBitrate}
                frameRate={deliveredFps}
                isHost={isHost}
                micStatus={mic}
                copyResult={false}
                onChecks={setChecks}
              />
            </div>
          )}
          <BrowserNote isHost={isHost} />
          <SummaryCopy summary={v.summary} disabled={v.state === 'checking'} />
          <div className="flex">
            <Button kind="link" href={`/r/${encodeURIComponent(slug)}/`}>
              Go to the room
            </Button>
          </div>
          <div className="flex flex-col items-center gap-3 pt-2">
            <InviteLinks slug={slug} isHost={isHost} />
          </div>
        </div>

        <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-2">
          <TroubleRow capture={capture} rowRef={rowRef} />
          {stream && (
            <p className="mt-3 text-sm/5 text-fg-2">
              <strong className="font-semibold text-fg">Wear headphones.</strong> Speakers leak into your mic and your recording.
            </p>
          )}
        </div>
      </div>

      <TelemetryNotice short className="mx-auto mt-auto max-w-188 px-4 pb-10 text-center text-sm/5 text-fg-2" />
    </main>
  );
}
