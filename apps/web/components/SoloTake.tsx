'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { RECORD_COUNTDOWN_S } from '@openmeet/protocol';
import { announce } from '@/lib/announce';
import { BackupRecorder } from '@/lib/backup-recorder';
import { FileWriter, isFsAccessSupported, pickRecordingDirectory, type FsDirectoryHandle } from '@/lib/fs-writer';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { isRecordingSupported, pickRecordingMime } from '@/lib/recorder';
import { chooseBitrate } from '@/lib/quality';
import { useLeaveGuard } from '@/hooks/use-leave-guard';
import { useTakeGuard } from '@/hooks/use-take-guard';
import { Icon } from './Icon';
import { CountdownLeft } from './RecordingNotice';
import { Button } from './ui/Button';
import { Callout } from './ui/Callout';

export type SoloPhase = 'idle' | 'counting' | 'recording' | 'saving';

interface Take {
  n: number;
  startedAt: number;
  ms: number;
  files: { blob: Blob; url: string; name: string; label: string }[];
  /** The stream had a picture and no file holds it. */
  videoMissing: boolean;
  /** Kept whole in this browser's storage. */
  saved: boolean;
  /** The folder that holds all of its files. */
  folder: string | null;
  /** A download was pressed. Where it went, and whether it finished, is not known. */
  downloaded: boolean;
}

const START_FAILED = 'Recording could not start. Check your camera and microphone, then try again.';
const DEVICE_STOPPED = 'Your microphone or camera stopped. Press Stop to keep what was recorded.';

/** Minutes and seconds, "04:12". */
function length(ms: number): string {
  const s = Math.floor(ms / 1000);
  return [Math.floor(s / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

function Problem({ children }: { children: ReactNode }): ReactNode {
  return (
    <p role="alert" className="flex items-start gap-2 text-sm/5 text-rec">
      <Icon name="error" size={16} className="mt-0.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/**
 * Recording yourself from the room link, with nobody else present. Both files
 * are written into this browser's storage as they are recorded and nothing is
 * sent anywhere: the guest saves a take to a folder or downloads it, and sends
 * it to the host later, from the room's ordinary lobby, where it is listed as a
 * backup.
 */
export function SoloTake({
  slug,
  stream,
  bitrateId,
  isHost,
  onPhase,
}: {
  slug: string;
  /** The lobby's preview: what is recorded. */
  stream: MediaStream | null;
  /** The bitrate level the lobby shows. */
  bitrateId: string;
  /** This browser holds the room's host token. */
  isHost: boolean;
  /** Called before the count begins, and with 'idle' only once both recorders have stopped. */
  onPhase: (phase: SoloPhase, take: number, endsAt: number | null) => void;
}): ReactNode {
  const [phase, setPhase] = useState<SoloPhase>('idle');
  const [endsAt, setEndsAt] = useState<number | null>(null);
  const [takes, setTakes] = useState<Take[]>([]);
  const [warned, setWarned] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState<number | null>(null);
  const countRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recordersRef = useRef<{ camera: BackupRecorder; wav: BackupRecorder | null; startedAt: number } | null>(null);
  const warnedRef = useRef(false);
  const urlsRef = useRef<string[]>([]);
  const leftRef = useRef(false);
  const hasVideoRef = useRef(true);

  useTakeGuard(phase === 'recording' || phase === 'saving');

  const busy = phase !== 'idle';
  const next = takes.length + 1;
  // Only this tab holds the files of some take, not always the last one.
  const lost = takes.some((t) => t.files.length > 0 && !t.saved && !t.folder);
  useLeaveGuard(busy || lost);

  useEffect(() => {
    leftRef.current = false;
    return () => {
      leftRef.current = true;
      if (countRef.current) clearTimeout(countRef.current);
      recordersRef.current?.camera.stop().catch(() => {});
      recordersRef.current?.wav?.stop().catch(() => {});
      for (const url of urlsRef.current) URL.revokeObjectURL(url);
    };
  }, []);

  function enter(to: SoloPhase, until: number | null = null) {
    onPhase(to, next, until);
    setEndsAt(until);
    setPhase(to);
  }

  async function begin(source: MediaStream) {
    countRef.current = null;
    const mimeType = pickRecordingMime();
    if (!mimeType) {
      enter('idle');
      return;
    }
    chooseBitrate(bitrateId);
    warnedRef.current = false;
    setWarned(false);
    hasVideoRef.current = source.getVideoTracks().length > 0;
    const onWarn = () => {
      warnedRef.current = true;
      setWarned(true);
    };
    const onError = () => setProblem(DEVICE_STOPPED);
    const camera = new BackupRecorder({ mimeType, stream: source, fileName: 'openmeet-backup-solo', room: slug, onWarn, onError });
    const wav =
      isPcmCaptureSupported() && source.getAudioTracks().length > 0
        ? new BackupRecorder({ mimeType: 'audio/wav', stream: source, fileName: 'openmeet-backup-solo-audio', room: slug, onWarn, onError })
        : null;
    recordersRef.current = { camera, wav, startedAt: Date.now() };
    try {
      camera.start();
      wav?.start();
    } catch {
      await Promise.all([camera.stop().catch(() => null), wav?.stop().catch(() => null)]);
      recordersRef.current = null;
      setProblem(START_FAILED);
      enter('idle');
      return;
    }
    enter('recording');
  }

  function record() {
    if (!stream) return;
    // Before the timer: from here on the page must not replace the stream.
    enter('counting', Date.now() + RECORD_COUNTDOWN_S * 1000);
    setProblem(null);
    countRef.current = setTimeout(() => void begin(stream), RECORD_COUNTDOWN_S * 1000);
  }

  function cancel() {
    if (countRef.current) clearTimeout(countRef.current);
    countRef.current = null;
    enter('idle');
  }

  async function stop() {
    const recorders = recordersRef.current;
    if (!recorders) return;
    const { startedAt } = recorders;
    const ms = Date.now() - startedAt;
    enter('saving');
    const [video, audio] = await Promise.all([
      recorders.camera.stop().catch(() => null),
      recorders.wav ? recorders.wav.stop().catch(() => null) : Promise.resolve(null),
    ]);
    // A link made now would keep its recording in memory with nobody left to revoke it.
    if (leftRef.current) return;
    // Take numbers begin at 1 on every visit: without the start time, a later Take 1 saved into the same folder
    // would replace this one.
    const name = `openmeet-solo-${slug}-take${next}_${new Date(startedAt).toISOString().replace(/[-:.]/g, '')}`;
    const files: Take['files'] = [];
    const add = (blob: Blob | null, ext: 'mp4' | 'wav', label: string) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      urlsRef.current.push(url);
      files.push({ blob, url, name: `${name}.${ext}`, label });
    };
    add(video, 'mp4', hasVideoRef.current ? 'Download video' : 'Download audio (MP4)');
    add(audio, 'wav', 'Download audio (WAV)');
    const saved = !!video && !warnedRef.current && recorders.camera.wroteToDisk;
    const videoMissing = hasVideoRef.current && !video;
    setTakes((prev) => [...prev, { n: next, startedAt, ms, files, videoMissing, saved, folder: null, downloaded: false }]);
    enter('idle');
  }

  const change = (n: number, to: Partial<Take>) =>
    setTakes((prev) => prev.map((t) => (t.n === n ? { ...t, ...to } : t)));

  async function save(take: Take) {
    setSaving(true);
    let dir: FsDirectoryHandle | undefined;
    let writer: FileWriter | undefined;
    try {
      dir = await pickRecordingDirectory();
      setSaveFailed(null);
      for (const file of take.files) {
        writer = new FileWriter();
        await writer.openIn(dir, file.name);
        await writer.write(0, file.blob);
        await writer.close();
      }
      const folder = dir.name || 'your folder';
      change(take.n, { folder });
      announce(`Take ${take.n} in ${folder}`);
    } catch (e) {
      // Only the picker's own AbortError is a cancel: a browser that blocks a file at its close gives the same name.
      if (!dir && (e as { name?: string }).name === 'AbortError') return;
      if (dir) await writer?.discard(dir).catch(() => {});
      setSaveFailed(take.n);
    } finally {
      setSaving(false);
    }
  }

  if (isHost || !isRecordingSupported()) {
    return (
      <p className="text-base/6 text-fg-2">
        {isHost
          ? 'This link is for guests. To record on your own, go to the room and press Continue alone.'
          : 'This browser can’t record. Open this link in Chrome or Edge on a computer.'}
      </p>
    );
  }

  const last = takes.at(-1);
  const canSave = isFsAccessSupported();
  const running = phase === 'recording' || phase === 'saving';
  const unsaved = last && last.files.length > 0 && !last.folder ? last : null;
  // One filled button at a time: the take that still has to be saved or downloaded comes first.
  const toSave = phase === 'idle' && (canSave || !unsaved?.downloaded) ? unsaved : null;

  return (
    <div className="flex w-full flex-col gap-4">
      {!running && !last && (
        <p className="text-base/6 text-fg-2">
          You record yourself in this browser and send the files to the host later. Nothing is uploaded.
        </p>
      )}
      {/* Always mounted, so a screen reader hears each change. The badge shows the recording to everyone else. */}
      <div role="status" className={busy ? 'sr-only' : 'empty:sr-only'}>
        {phase === 'counting' && `Recording starts in ${RECORD_COUNTDOWN_S}`}
        {phase === 'recording' && 'Recording. Press Stop when you’re done.'}
        {phase === 'idle' && last?.saved && !lost && (
          <Callout kind="warn" title="Recording saved in this browser">
            {last.folder
              ? 'Send it to the host when you next join.'
              : canSave
                ? 'Save it to a folder now, then send it to the host when you next join.'
                : 'Download it now, then send it to the host when you next join.'}
          </Callout>
        )}
        {phase === 'idle' && lost && (
          <Callout kind="danger" title="Not saved in this browser">
            Download the files now: they are lost when this tab closes.
          </Callout>
        )}
      </div>
      {/* Outside the status: a status is read again as a whole when its digit changes, and the take would hear it. */}
      {phase === 'counting' && (
        <p aria-hidden="true" className="text-center text-base/6 font-semibold tabular-nums">
          Recording starts in <CountdownLeft endsAt={endsAt} />
        </p>
      )}
      {running && !warned && (
        <Callout kind="warn" title="This browser holds the only copy until you save it">
          Keep this tab open.
        </Callout>
      )}
      {/* After Stop it is about the last take, while that one has files in no folder. */}
      {warned && (running || unsaved) && (
        <Problem>
          This browser isn’t keeping this recording. When you stop, download the files before you close this tab.
        </Problem>
      )}
      {problem && <Problem>{problem}</Problem>}
      {/* One element in every phase, so the focus stays on it. */}
      <Button
        size="lg"
        block
        kind={toSave ? 'secondary' : 'primary'}
        icon={phase === 'idle' ? 'record' : phase === 'recording' ? 'stop' : undefined}
        disabled={phase === 'saving' || (phase === 'idle' && !stream)}
        onClick={phase === 'idle' ? record : phase === 'counting' ? cancel : () => void stop()}
      >
        {phase === 'idle'
          ? last
            ? 'Record another take'
            : 'Start recording'
          : phase === 'counting'
            ? 'Cancel'
            : phase === 'recording'
              ? 'Stop'
              : 'Saving…'}
      </Button>
      {last && (
        <ul className="flex flex-col gap-4">
          {takes.map((t) => (
            <li key={t.n} className="flex flex-col gap-2">
              <p id={`solo-take-${t.n}`} className="text-sm/5 wrap-anywhere text-fg-2">
                {(t.files.length === 0 || t.videoMissing || (!t.folder && !t.downloaded)) && (
                  <Icon name="warning" size={16} className="mr-2 inline align-[-3px] text-warn" />
                )}
                <span className="font-semibold text-fg">{`Take ${t.n}`}</span> ·{' '}
                <span className="font-mono tabular-nums">{length(t.ms)}</span>
                {t.files.length === 0 ? ' · no file could be saved' : t.videoMissing && ' · the video is missing'}
                {t.folder ? (
                  <>
                    {' '}
                    · in <bdi>{t.folder}</bdi>
                  </>
                ) : (
                  t.files.length > 0 && !t.downloaded && ' · not in a folder yet'
                )}
              </p>
              {t.files.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {canSave && (
                    <Button
                      size="lg"
                      kind={t === toSave ? 'primary' : 'secondary'}
                      disabled={saving}
                      aria-describedby={`solo-take-${t.n}`}
                      onClick={() => void save(t)}
                    >
                      Save to folder
                    </Button>
                  )}
                  {t.files.map((f, i) => (
                    <Button
                      key={f.name}
                      size="lg"
                      kind={t === toSave && !canSave && i === 0 ? 'primary' : 'secondary'}
                      href={f.url}
                      download={f.name}
                      aria-describedby={`solo-take-${t.n}`}
                      onClick={() => change(t.n, { downloaded: true })}
                    >
                      {f.label}
                    </Button>
                  ))}
                </div>
              )}
              {saveFailed === t.n && <Problem>Couldn’t save to that folder. Download the files instead.</Problem>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
