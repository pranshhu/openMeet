'use client';

import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { getTurnCred } from '@/lib/api';
import { buildIceServers } from '@/lib/ice';
import { pickRecordingMime } from '@/lib/recorder';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import {
  codecCheck, connectionCheck, diskCheck, overallLevel, probeIce, wavCheck,
  type Check, type CheckLevel,
} from '@/lib/preflight';
import { atBitrate, presetAt, presetById } from '@/lib/quality';
import { getHostToken } from '@/lib/host-token';
import type { MicStatus } from './lobby/types';
import { CopyCheckResult } from './CopyCheckResult';
import { Callout } from './ui/Callout';

const MIC_RESULT: Record<MicStatus, Omit<Check, 'id'>> = {
  ok: { level: 'ok', message: 'Mic is picking up sound.' },
  silent: { level: 'fail', message: 'No sound detected.' },
  off: { level: 'fail', message: 'Mic is off.' },
  loud: { level: 'warn', message: 'Mic is too loud.' },
  waiting: { level: 'warn', message: 'Mic not heard yet.' },
};

/** The microphone's line in the copied text. On the page the preview says it. */
function micResultCheck(micStatus: MicStatus): Check {
  return { id: 'mic', ...MIC_RESULT[micStatus] };
}

/**
 * Pre-join readiness. Every problem here is one that otherwise shows up in the
 * recording, when it is too late to fix. Only what needs a look is drawn; the copied result
 * lists every check.
 */
export function PreflightPanel({
  slug,
  stream,
  qualityId,
  bitrateId,
  frameRate,
  isHost,
  onLevel,
  recording = true,
  micStatus,
  copyResult = true,
  onChecks,
}: {
  slug: string;
  stream: MediaStream | null;
  qualityId: string;
  /** Bitrate level id; the storage figure is for the preset at this level. */
  bitrateId: string;
  /** What the camera delivers; 50 and 60 fps cost more per hour. */
  frameRate?: number | null | undefined;
  isHost?: boolean;
  /** The worst level across the checks, whenever it changes. */
  onLevel?: (level: CheckLevel) => void;
  /** Off where this browser cannot save a recording and the page says so: only the connection is checked on screen; a missing MP4 recorder is still named in the copied result. */
  recording?: boolean | undefined;
  micStatus: MicStatus;
  copyResult?: boolean | undefined;
  onChecks?: ((checks: readonly Check[]) => void) | undefined;
}) {
  const host = isHost ?? (typeof window !== 'undefined' ? !!getHostToken(slug) : false);
  const [disk, setDisk] = useState<Check | null>(null);
  const [conn, setConn] = useState<Check | null>(null);

  useEffect(() => {
    if (!recording) return;
    const preset = presetAt(atBitrate(presetById(qualityId), bitrateId), frameRate);
    void navigator.storage
      ?.estimate?.()
      .then((e) => setDisk(diskCheck(e.quota, e.usage, preset, host)))
      .catch(() => setDisk(diskCheck(undefined, undefined, preset, host)));
  }, [qualityId, bitrateId, frameRate, host, recording]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const cred = await getTurnCred(slug);
        const types = await probeIce(buildIceServers(cred));
        if (!cancelled) setConn(connectionCheck(types));
      } catch {
        if (!cancelled) setConn(connectionCheck(new Set()));
      }
    })();
    return () => { cancelled = true; };
  }, [slug]);

  // Memoized so an inline onChecks that stores the list never loops.
  const checks = useMemo<Check[]>(
    () => [
      ...(recording ? [codecCheck(pickRecordingMime()), wavCheck(isPcmCaptureSupported())] : []),
      ...(disk ? [disk] : []),
      ...(conn ? [conn] : []),
    ],
    [recording, disk, conn]
  );
  const reportChecks = useEffectEvent((next: readonly Check[]) => onChecks?.(next));
  useEffect(() => {
    reportChecks(checks);
  }, [checks]);
  const codec = recording ? null : codecCheck(pickRecordingMime());
  const resultChecks: Check[] = [
    micResultCheck(micStatus),
    ...(codec?.level === 'fail' ? [codec] : []),
    ...checks,
  ];
  const worst = overallLevel(checks);
  useEffect(() => {
    onLevel?.(worst);
  }, [worst, onLevel]);

  return (
    <div id="preflight" className="flex w-full scroll-mt-4 flex-col gap-3 text-left text-sm/5 text-fg-2">
      {/* Mounted while it is empty, and not display: none, so a screen reader hears a callout that comes later. */}
      <div role="status" className="flex flex-col gap-2 empty:sr-only">
        {checks.map(
          (c) =>
            c.level !== 'ok' && (
              <Callout
                key={c.id}
                kind={c.level === 'fail' ? 'danger' : 'warn'}
                title={c.level === 'fail' ? 'Fix before recording' : 'Ready, with a warning'}
              >
                {c.message}
              </Callout>
            )
        )}
      </div>
      {copyResult && <CopyCheckResult checks={resultChecks} stream={stream} />}
    </div>
  );
}
