'use client';

import { useEffect, useRef, useState } from 'react';
import { MAX_TITLE_LENGTH, WAV_SAMPLE_RATE } from '@openmeet/protocol';
import { NO_CAMERA, RECORDING_CONSTRAINTS } from '@/lib/media';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { chooseBitrate, isHighFrameRate } from '@/lib/quality';
import { PreflightPanel } from './PreflightPanel';
import { SiteHeader } from './Logo';
import { SoloTake } from './SoloTake';
import { CalendarInvite } from './CalendarInvite';
import { ShowLook } from './ShowLook';
import { findBackups, deleteBackup } from '@/lib/backup-recorder';
import { findTakeJournals, deleteTakeJournal, type TakeJournal } from '@/lib/take-journal';
import { pickRecordingDirectory } from '@/lib/fs-writer';
import { saveRecoveredTake, type SaveResult } from '@/lib/take-recovery';
import { getHostToken } from '@/lib/host-token';
import { getScreenStream, isScreenShareSupported } from '@/lib/screen';
import type { CheckLevel } from '@/lib/preflight';
import { isTakeLockHeld } from '@/lib/take-lock';
import { chooseListening } from '@/lib/listening';
import { chooseTitle } from '@/lib/name-tag';
import { recallName, rememberName } from '@/lib/join-name';
import { TelemetryNotice } from '@/components/TelemetryNotice';
import { micOnlyKey, useLobbyCapture } from '@/hooks/use-lobby-capture';
import { primaryBtn, focusRing, textInput } from './lobby/classes';
import type { BackupItem, LobbyBackups, SaveNote } from './lobby/types';
import { RecordingDisclosure } from './lobby/RecordingDisclosure';
import { NameField } from './lobby/NameField';
import { InviteLinks } from './lobby/InviteLinks';
import { SingleKeysSwitch } from './lobby/SingleKeysSwitch';
import { ListeningField } from './lobby/ListeningField';
import { PreviewTile } from './lobby/PreviewTile';
import { DevicePickers } from './lobby/DevicePickers';
import { BackupsPanel } from './lobby/BackupsPanel';
import { UnsavedRecordings } from './lobby/UnsavedRecordings';
import { ProducerLobby } from './lobby/ProducerLobby';
import { PresentLobby } from './lobby/PresentLobby';

/** What a producer or present-only companion joins with: no camera, no mic. */
function emptyStream(): MediaStream {
  return typeof MediaStream !== 'undefined'
    ? new MediaStream()
    : ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream);
}

const TAKEOVER_PROMPT =
  'Another tab in this browser is recording this room.\n\n' +
  'Joining here takes over as host, and that recording’s files end at this point. ' +
  'To keep the recording whole, cancel, press End & save in the other tab, then join here.\n\n' +
  'Join here anyway?';

export function Lobby({
  slug,
  onJoin,
  onSendBackups,
  producer = false,
  present = false,
  checkOnly = false,
  solo = false,
  audio = false,
}: {
  slug: string;
  onJoin: (
    stream: MediaStream,
    displayName: string,
    companion?: boolean,
    screenStream?: MediaStream,
    stereo?: boolean
  ) => void;
  /** Guest: queue leftover backups for the host, in the call or before it. */
  onSendBackups?: (files: File[]) => void;
  /** Unrecorded observer: publishes nothing, so no camera or mic is opened. */
  producer?: boolean;
  /** Join as a screen-sharing companion only: no camera/mic acquisition. */
  present?: boolean;
  /** The check link: the lobby's preview and checks, with no way into the room. */
  checkOnly?: boolean;
  /** The record-alone link, with `checkOnly`: the preview is recorded into this browser, and nothing joins. */
  solo?: boolean;
  /** The microphone-only link: the first preview opens the microphone alone. */
  audio?: boolean;
}) {
  // A producer link that also carries ?present=1 is still a producer.
  const isPresent = present && !producer;
  const canShareScreen = isScreenShareSupported();
  const { capture, latches } = useLobbyCapture({ slug, audio, enabled: !(producer || isPresent) });
  const { mmRef, handedOffRef, reopeningRef, micStoppedRef } = latches;
  const {
    stream,
    error,
    setError,
    stereo,
    reopening,
    pendingCam,
    camId,
    actual,
    shownQuality,
    shownBitrate,
    shownFrameRate,
    deliveredFps,
    otherFps,
    wideForPortrait,
    channels,
    echoOn,
    shownListening,
  } = capture;
  // Kept for this tab, so a reload from a status screen does not ask again.
  const [name, setName] = useState(recallName);
  // Typed per visit: nothing keeps it for the next one.
  const [title, setTitle] = useState('');
  const [checkLevel, setCheckLevel] = useState<CheckLevel>('ok');
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const backupsRef = useRef<BackupItem[]>([]);
  backupsRef.current = backups;
  // Names, not rows: a backup deleted after being chosen no longer counts.
  const [toSend, setToSend] = useState<string[]>([]);
  const [journals, setJournals] = useState<TakeJournal[]>([]);
  const [isHost, setIsHost] = useState(false);
  // A press that is being answered, or that already handed the stream over.
  // The check below is awaited, so a second press could otherwise join twice.
  const joiningRef = useRef(false);
  // Same shape as joiningRef: opening the folder prompt is awaited, so a second
  // press could otherwise start a second save over the same journal.
  const savingRef = useRef(false);
  // From the chosen folder to the end of the rebuild, which can take minutes:
  // Save and Delete wait, so neither runs under it.
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState<SaveNote | null>(null);

  useEffect(() => {
    let cancelled = false;
    void findBackups().then((files) => {
      if (cancelled) return;
      const items = files.map((file) => ({
        file,
        url: URL.createObjectURL(file),
      }));
      setBackups(items);
    });
    return () => {
      cancelled = true;
      for (const item of backupsRef.current) {
        URL.revokeObjectURL(item.url);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void findTakeJournals().then(async (found) => {
      // The anchored directory name is the identity deleteTakeJournal
      // re-checks, and the notes carry the directory's room when they could
      // not be read. A slug that is only the tail of another room's name
      // must not open that room's journal.
      const mine = found.filter(
        (j) => j.notes.room === slug && j.dirName.endsWith(`-${slug}`)
      );
      const held = mine.length > 0 && (await isTakeLockHeld(slug));
      if (!cancelled) setJournals(held ? [] : mine);
    });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    setIsHost(!!getHostToken(slug));
  }, [slug]);

  const chosen = backups.filter((b) => toSend.includes(b.file.name));

  function toggleSend(fileName: string) {
    setToSend((prev) => (prev.includes(fileName) ? prev.filter((n) => n !== fileName) : [...prev, fileName]));
  }

  async function removeBackup(fileName: string) {
    // It may be the only copy of someone's recording.
    if (!window.confirm('Delete this backup? It can’t be recovered.')) return;
    try {
      await deleteBackup(fileName);
    } catch {
      /* ignore */
    }
    setBackups((prev) => {
      const match = prev.find((b) => b.file.name === fileName);
      if (match) {
        URL.revokeObjectURL(match.url);
      }
      return prev.filter((b) => b.file.name !== fileName);
    });
  }

  /**
   * The rows were read when the page opened. A take another tab has started
   * or resumed since then may be writing into the same crash copy, so the
   * room's lock is asked again right before anything touches it.
   */
  async function recordingElsewhere(): Promise<boolean> {
    if (!(await isTakeLockHeld(slug))) return false;
    setJournals([]);
    setSaveNote({
      text: 'Another tab in this browser is recording this room, so nothing was changed here. End that recording, then reload this page.',
      problem: true,
    });
    return true;
  }

  async function removeUnsaved(j: TakeJournal) {
    if (!window.confirm('Delete this unsaved recording? It can’t be recovered.')) return;
    if (await recordingElsewhere()) return;
    await deleteTakeJournal(j.dirName);
    setJournals((prev) => prev.filter((x) => x.dirName !== j.dirName));
  }

  async function saveUnsaved(j: TakeJournal) {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      // A cancelled prompt is a no-op, not a failure: the journal stays.
      const folder = await pickRecordingDirectory().catch(() => null);
      if (!folder) return;
      // After the prompt, which stays open for as long as the host likes.
      if (await recordingElsewhere()) return;
      setSaveNote(null);
      setSaving(true);
      const result: SaveResult = await saveRecoveredTake(j, folder);
      const saved = result.files.filter((f) => f.source !== 'failed').length;
      const unsaved = result.unsaved ?? [];
      const lines = [`Saved ${saved} ${saved === 1 ? 'file' : 'files'} to your folder.`];
      if (unsaved.length > 0) lines.push(`Not saved: ${unsaved.join(', ')}.`);
      if (result.json === null) lines.push('The sync file could not be written.');
      if (result.kept) {
        // Something is still only in this browser: the row stays so the host
        // can save again.
        lines.push('The unsaved recording is still here: try again, or choose another folder.');
      } else {
        setJournals((prev) => prev.filter((x) => x.dirName !== j.dirName));
      }
      setSaveNote({ text: lines.join(' '), problem: result.kept === true || unsaved.length > 0 });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  /**
   * Joining from this tab takes the host seat, and a take that another tab of
   * this browser is recording ends where it is. Asked right before the stream
   * is handed over, so the answer is about this moment and not about page load.
   */
  async function okToTakeSeat(): Promise<boolean> {
    if (joiningRef.current) return false;
    joiningRef.current = true;
    // A no clears it and leaves the lobby as it was. A yes is the hand-over.
    joiningRef.current = !(await isTakeLockHeld(slug)) || window.confirm(TAKEOVER_PROMPT);
    return joiningRef.current;
  }

  async function presentOnly(name: string) {
    if (!name.trim()) return;
    try {
      const screenStream = await getScreenStream();
      // After the picker, not before it: the picker needs the click's user
      // activation, and a dialog left open outlasts that.
      if (!(await okToTakeSeat())) {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }
      handedOffRef.current = true;
      mmRef.current?.stop();
      stream?.getTracks().forEach((t) => t.stop());
      if (chosen.length > 0) onSendBackups?.(chosen.map((b) => b.file));
      onJoin(emptyStream(), name.trim(), true, screenStream);
    } catch (e) {
      if (e instanceof Error && e.name !== 'AbortError' && e.name !== 'NotAllowedError') {
        setError(e.message);
      }
    }
  }

  if (producer) {
    return <ProducerLobby slug={slug} isHost={isHost} onJoin={(name) => onJoin(emptyStream(), name)} />;
  }

  if (isPresent) {
    return <PresentLobby slug={slug} isHost={isHost} error={error} onPresentOnly={presentOnly} />;
  }

  const kept: LobbyBackups = {
    backups,
    toSend,
    chosen,
    journals,
    saving,
    saveNote,
    toggleSend,
    removeBackup,
    saveUnsaved,
    removeUnsaved,
  };

  return (
    <main className="min-h-screen bg-white text-[#202124]">
      <SiteHeader />

      <div className="mx-auto flex max-w-6xl flex-col items-center gap-10 px-4 pb-16 pt-6 sm:px-6 lg:grid lg:grid-cols-[minmax(0,42rem)_minmax(0,24rem)] lg:justify-center lg:gap-x-16 lg:gap-y-0 lg:pb-8 lg:pt-10">
        {/* Preview */}
        <PreviewTile slug={slug} solo={solo} isHost={isHost} name={name} capture={capture} />

        {/* Join panel. Top-aligned with the preview, so it stays put while the
            column under the preview fills in. */}
        <div className="flex w-full max-w-sm flex-col items-center gap-6 text-center lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start">
          <h1 className="text-[28px] font-normal leading-tight tracking-tight">
            {solo ? 'Record on your own' : checkOnly ? 'Check your setup' : 'Ready to join?'}
          </h1>
          {checkOnly && (
            <div className="flex w-full flex-col items-center gap-2">
              <p className="text-[15px] leading-relaxed text-[#5f6368]">
                {solo
                  ? 'You’re not in the room, and nobody sees or hears you. Record yourself here and send the files to the host later.'
                  : 'You’re not in the room. This page tests your camera, microphone and connection on this device.'}
              </p>
              {stream && (
                <a
                  href="#preflight"
                  className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
                >
                  See your checks ↓
                </a>
              )}
              <a
                href={`/r/${encodeURIComponent(slug)}/`}
                className={`inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors hover:bg-[#0b57d0]/10 ${focusRing}`}
              >
                Go to the room
              </a>
            </div>
          )}
          {solo && (
            <SoloTake
              slug={slug}
              stream={stream}
              bitrateId={shownBitrate}
              isHost={isHost}
              onLive={capture.setLive}
            />
          )}
          {/* The check link has no way in: the name field, Join and Present only are
              hidden with the form. */}
          <form
            className="flex w-full flex-col gap-6"
            hidden={checkOnly}
            onSubmit={async (e) => {
              e.preventDefault();
              if (!stream || !name.trim() || reopeningRef.current) return;
              if (!(await okToTakeSeat())) return;
              // A capture change that began while the seat was being asked
              // about may have stopped the microphone: Join again once it is back.
              if (micStoppedRef.current) {
                joiningRef.current = false;
                return;
              }
              chooseBitrate(shownBitrate);
              chooseListening(shownListening);
              chooseTitle(title);
              handedOffRef.current = true;
              if (chosen.length > 0) onSendBackups?.(chosen.map((b) => b.file));
              // The capture that is open at this moment: one that arrived while
              // the seat was being asked about has replaced the preview read above.
              const joined = mmRef.current?.getStream() ?? stream;
              // Kept so a reload of this room opens the way this person joined it.
              try {
                if (joined.getVideoTracks().length === 0) localStorage.setItem(micOnlyKey(slug), '1');
                else localStorage.removeItem(micOnlyKey(slug));
              } catch {
                /* private mode — the choice just doesn't persist */
              }
              onJoin(joined, name.trim(), false, undefined, stereo);
            }}
          >
            <NameField
              name={name}
              onName={(value) => {
                setName(value);
                rememberName(value);
              }}
            />
            <label htmlFor="lobby-title" className="sr-only">
              Your title, optional
            </label>
            <input
              id="lobby-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title or company (optional)"
              maxLength={MAX_TITLE_LENGTH}
              autoComplete="organization-title"
              enterKeyHint="go"
              className={textInput}
            />
            <ListeningField isHost={isHost} capture={capture} />
            <div className="flex w-full flex-col gap-3">
              <button
                type="submit"
                disabled={!stream || !name.trim() || reopening}
                className={`w-full ${primaryBtn}`}
              >
                Join now
              </button>
              {(!stream || reopening) && (
                <p className="text-sm text-[#5f6368]">
                  Join opens once your {(pendingCam ?? camId) === NO_CAMERA ? 'microphone is' : 'camera and mic are'} on.
                </p>
              )}
              {/* A quiet alternative, not a twin of Join: picked by mistake, it
                  joins a guest unrecorded. What it does is said on screen, not
                  only in a tooltip a phone never shows. */}
              {canShareScreen && (
                <div className="flex flex-col items-center">
                  <button
                    type="button"
                    disabled={!name.trim()}
                    onClick={() => void presentOnly(name)}
                    aria-describedby="present-only-hint"
                    className={`min-h-11 rounded-full px-4 text-sm font-medium text-[#0b57d0] transition-colors enabled:hover:bg-[#0b57d0]/10 disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
                  >
                    Present only
                  </button>
                  <span id="present-only-hint" className="text-xs text-[#5f6368]">
                    Joins from this device only to share a screen, with no camera or mic.
                  </span>
                </div>
              )}
              {/* On a phone the checklist sits below the fold, after Join. */}
              {checkLevel === 'fail' && (
                <a
                  href="#preflight"
                  className={`inline-flex min-h-11 items-center self-center rounded-full px-3 text-sm font-medium text-[#b3261e] underline underline-offset-4 lg:hidden ${focusRing}`}
                >
                  Fix before recording — see checks below ↓
                </a>
              )}
            </div>
          </form>
          {/* Disclosure BEFORE joining, not after. The host starts recording for
              the whole room, so by the time the in-call notice appears the
              guest is already being captured — consent has to be offered while
              declining still costs nothing. */}
          {!solo && <RecordingDisclosure isHost={isHost} />}
          <TelemetryNotice />
          <InviteLinks slug={slug} isHost={isHost} />
          {(!checkOnly || solo) && <BackupsPanel slug={slug} isHost={isHost} solo={solo} kept={kept} />}
          {!checkOnly && <UnsavedRecordings kept={kept} />}
          {!checkOnly && <SingleKeysSwitch />}
          {isHost && !checkOnly && <ShowLook slug={slug} />}
          {/* Last in the panel: nothing a guest or a host needs after a crash
              moves down for it. The check page joins no call and leaves it out. */}
          {isHost && !checkOnly && <CalendarInvite slug={slug} />}
        </div>

        {/* Devices + preflight. After the Join panel in the DOM, so a phone's
            single column reaches Join without scrolling past the checklist; on
            desktop the grid puts it back under the preview. */}
        <div className="w-full max-w-2xl lg:col-start-1 lg:row-start-2">
          <DevicePickers solo={solo} capture={capture} />
          {actual && (
            <p className="mt-2 text-center text-xs text-[#5f6368]">
              Capturing {actual} · audio{' '}
              {/* Only the WAV master is uncompressed; without it audio is the MP4's. */}
              {isPcmCaptureSupported()
                ? `${WAV_SAMPLE_RATE / 1000}kHz/24-bit ${channels === 2 ? 'stereo' : 'mono'} uncompressed`
                : '(compressed)'}
              {echoOn && ' · echo cancellation on'}
            </p>
          )}
          {wideForPortrait && (
            <p role="status" className="mt-1 text-center text-xs text-[#7a4f01]">
              This camera gave a wide picture, not a portrait one.
            </p>
          )}
          {otherFps !== null && (
            <p role="status" className="mt-1 text-center text-xs text-[#7a4f01]">
              This camera gives {otherFps} fps at this quality, not {shownFrameRate}.
            </p>
          )}
          {isHighFrameRate(deliveredFps) && (
            <p
              role="status"
              className="mt-2 rounded-2xl bg-[#fef7e0] px-4 py-3 text-left text-sm leading-relaxed text-[#7a4f01]"
            >
              50 and 60 fps need a faster computer and make the video files larger. If the picture
              stutters, pick a lower frame rate.
            </p>
          )}
          {stream && (
            <div className="mt-3">
              <PreflightPanel
                slug={slug}
                stream={stream}
                qualityId={shownQuality}
                bitrateId={shownBitrate}
                frameRate={deliveredFps}
                isHost={isHost}
                onLevel={setCheckLevel}
              />
            </div>
          )}
        </div>
      </div>
    </main>
  );
}
