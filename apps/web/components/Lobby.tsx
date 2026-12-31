'use client';

import { useEffect, useRef, useState } from 'react';
import { RECORDING_CONSTRAINTS } from '@/lib/media';
import { chooseBitrate } from '@/lib/quality';
import { findBackups, deleteBackup, isDelivered, isFinalized } from '@/lib/backup-recorder';
import {
  findFinishedTakeJournals,
  findTakeJournals,
  deleteTakeJournal,
  type FinishedTakeJournal,
  type TakeJournal,
} from '@/lib/take-journal';
import { pickRecordingDirectory } from '@/lib/fs-writer';
import { saveRecoveredTake, type SaveResult } from '@/lib/take-recovery';
import { getHostToken } from '@/lib/host-token';
import { getScreenStream } from '@/lib/screen';
import { isTakeLockHeld } from '@/lib/take-lock';
import { chooseListening } from '@/lib/listening';
import { chooseTitle } from '@/lib/name-tag';
import { micOnlyKey, useLobbyCapture } from '@/hooks/use-lobby-capture';
import { useConfirm } from '@/components/ui/Dialog';
import type { BackupItem, LobbyBackups, LobbyBodyProps, LobbyFolder, SaveNote } from './lobby/types';
import { ProducerLobby } from './lobby/ProducerLobby';
import { PresentLobby } from './lobby/PresentLobby';
import { HostLobby } from './lobby/HostLobby';
import { GuestLobby } from './lobby/GuestLobby';
import { lastUndelivered } from './lobby/SafetyCopies';
import { CheckLobby } from './lobby/CheckLobby';
import { SoloLobby } from './lobby/SoloLobby';

/** What a producer or present-only companion joins with: no camera, no mic. */
function emptyStream(): MediaStream {
  return typeof MediaStream !== 'undefined'
    ? new MediaStream()
    : ({ getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream);
}

const TAKEOVER_PROMPT = {
  title: 'Another tab in this browser is recording this room.',
  body:
    'Joining here takes over as host, and that recording’s files end at this point. ' +
    'To keep the recording whole, cancel, press End & save in the other tab, then join here.',
  confirmLabel: 'Join here anyway',
  danger: true,
};

export function Lobby({
  slug,
  onJoin,
  onSendBackups,
  producer = false,
  present = false,
  checkOnly = false,
  solo = false,
  audio = false,
  folder,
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
  /** Host: the recordings folder picked before joining. */
  folder?: LobbyFolder | undefined;
}) {
  // A producer link that also carries ?present=1 is still a producer.
  const isPresent = present && !producer;
  const { confirm, dialog } = useConfirm();
  const { capture, latches } = useLobbyCapture({ slug, audio, enabled: !(producer || isPresent) });
  const { mmRef, handedOffRef, reopeningRef, micStoppedRef } = latches;
  const { stream, error, setError, stereo, shownBitrate, shownListening } = capture;
  const [backups, setBackups] = useState<BackupItem[]>([]);
  const backupsRef = useRef<BackupItem[]>([]);
  backupsRef.current = backups;
  // Names, not rows: a backup deleted after being chosen no longer counts.
  const [toSend, setToSend] = useState<string[]>([]);
  const [deleteFailed, setDeleteFailed] = useState(false);
  const [journals, setJournals] = useState<TakeJournal[]>([]);
  const [finishedJournals, setFinishedJournals] = useState<FinishedTakeJournal[]>([]);
  const [isHost, setIsHost] = useState(() => getHostToken(slug, { promote: false }) !== null);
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
    void (async () => {
      const files = await findBackups();
      if (cancelled) return;
      const flags = await Promise.all(
        files.map(async ({ name }) => ({ delivered: await isDelivered(name), finalized: await isFinalized(name) }))
      );
      if (cancelled) return;
      // Only now: an address made before the wait would outlive a lobby that closed during it.
      const items: BackupItem[] = files.map((file, i) => ({
        file,
        url: URL.createObjectURL(file),
        ...flags[i]!,
      }));
      setBackups(items);
      // Only where the guest's page shows what is chosen: Present only sends the choice as well, and shows none.
      if (getHostToken(slug, { promote: false }) === null && !solo && !checkOnly && !present && !producer) {
        setToSend(lastUndelivered(items, slug).map((b) => b.file.name));
      }
    })();
    return () => {
      cancelled = true;
      for (const item of backupsRef.current) {
        URL.revokeObjectURL(item.url);
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const found = await findTakeJournals();
      if (cancelled) return;
      // Run sequentially so the two do not race on removeEntry for the same directory.
      const finishedFound = await findFinishedTakeJournals();
      if (cancelled) return;
      // The anchored directory name is the identity deleteTakeJournal
      // re-checks, and the notes carry the directory's room when they could
      // not be read. A slug that is only the tail of another room's name
      // must not open that room's journal.
      const mine = found.filter(
        (j) => j.notes.room === slug && j.dirName.endsWith(`-${slug}`)
      );
      const finishedMine = finishedFound.filter(
        (j) => j.room === slug && j.dirName.endsWith(`-${slug}`)
      );
      const held = (mine.length > 0 || finishedMine.length > 0) && (await isTakeLockHeld(slug));
      if (cancelled) return;
      setJournals(held ? [] : mine);
      setFinishedJournals(held ? [] : finishedMine);
    })();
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

  /** The row goes only once its copy is gone: it may be the only copy of someone's recording. */
  async function dropBackup(fileName: string) {
    try {
      await deleteBackup(fileName);
    } catch {
      setDeleteFailed(true);
      return;
    }
    const url = backupsRef.current.find((b) => b.file.name === fileName)?.url;
    if (url) URL.revokeObjectURL(url);
    setBackups((prev) => prev.filter((b) => b.file.name !== fileName));
  }

  async function removeBackup(fileName: string) {
    // A copy made here as a host can stand in a guest's list, and no host lacks that one.
    const { delivered, finalized } = backupsRef.current.find((b) => b.file.name === fileName) ?? {};
    const guestCopy =
      !isHost && !solo && !checkOnly && !isPresent && !producer && !finalized && !fileName.startsWith('openmeet-backup-host-');
    const yes = await confirm({
      title: guestCopy ? 'Delete this safety copy?' : 'Delete this backup?',
      body: guestCopy ? (
        <>
          {delivered
            ? 'The host received this one. If their file is lost, this is the only copy left.'
            : 'The host may not have this one.'}
          <br />
          You can’t get it back.
        </>
      ) : (
        'It can’t be recovered.'
      ),
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    setDeleteFailed(false);
    await dropBackup(fileName);
  }

  async function removeDelivered() {
    const targets = backupsRef.current.filter((b) => b.delivered).map((b) => b.file.name);
    if (targets.length === 0) return;
    const yes = await confirm({
      title: 'Delete delivered copies?',
      body: (
        <>
          The host received these. If their file is lost, this is the only copy left.
          <br />
          You can’t get it back.
        </>
      ),
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    setDeleteFailed(false);
    for (const name of targets) await dropBackup(name);
  }

  /**
   * The rows were read when the page opened. A take another tab has started
   * or resumed since then may be writing into the same crash copy, so the
   * room's lock is asked again right before anything touches it.
   */
  async function recordingElsewhere(): Promise<boolean> {
    if (!(await isTakeLockHeld(slug))) return false;
    setJournals([]);
    setFinishedJournals([]);
    setSaveNote({
      text: 'Another tab in this browser is recording this room, so nothing was changed here. End that recording, then reload this page.',
      problem: true,
    });
    return true;
  }

  async function deleteCopy(dirName: string): Promise<boolean> {
    setSaveNote(null);
    if (await recordingElsewhere()) return false;
    try {
      await deleteTakeJournal(dirName);
      return true;
    } catch {
      setSaveNote({
        text: 'This copy could not be deleted. Close other openMeet tabs, then try again.',
        problem: true,
      });
      return false;
    }
  }

  async function removeUnsaved(j: TakeJournal) {
    const yes = await confirm({
      title: 'Delete this unsaved recording?',
      body: 'It can’t be recovered.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!yes) return;
    if (!(await deleteCopy(j.dirName))) return;
    setJournals((prev) => prev.filter((x) => x.dirName !== j.dirName));
  }

  async function removeFinished(j: FinishedTakeJournal) {
    if (!(await deleteCopy(j.dirName))) return;
    setFinishedJournals((prev) => prev.filter((x) => x.dirName !== j.dirName));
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
      // Another tab may have resumed and saved this take since the row was drawn.
      const now = (await findTakeJournals()).find((x) => x.dirName === j.dirName);
      if (!now) {
        setSaveNote({ text: 'This copy could not be read, so nothing was saved. Reload this page to see what is still here.', problem: true });
        return;
      }
      const result: SaveResult = await saveRecoveredTake(now, folder);
      const saved = result.files.filter((f) => f.source !== 'failed').length;
      const unsaved = result.unsaved ?? [];
      const lines = [`Saved ${saved} ${saved === 1 ? 'file' : 'files'} to your folder.`];
      if (unsaved.length > 0) lines.push(`Not saved: ${unsaved.join(', ')}.`);
      if (result.json === null) lines.push('The sync file could not be written.');
      // Only where the list is: a guest's page has another one.
      const listed = now.notes.backups.some(
        (own) => unsaved.includes(own.file) && backupsRef.current.some((b) => b.file.name.replace(/\.[^.]+$/, '') === own.dir)
      );
      if (isHost && listed) lines.push('Your own backup is under “Backups on this device”.');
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
    joiningRef.current = !(await isTakeLockHeld(slug)) || (await confirm(TAKEOVER_PROMPT));
    return joiningRef.current;
  }

  async function presentOnly(name: string) {
    if (!name.trim()) return;
    try {
      const screenStream = await getScreenStream();
      // No question about another tab's take: beside a host the Room seats this page as a guest.
      if (joiningRef.current) {
        screenStream.getTracks().forEach((t) => t.stop());
        return;
      }
      joiningRef.current = true;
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

  async function submitJoin(name: string, title: string) {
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
  }

  if (producer) {
    return (
      <>
        <ProducerLobby slug={slug} isHost={isHost} onJoin={(name) => onJoin(emptyStream(), name)} />
        {dialog}
      </>
    );
  }

  if (isPresent) {
    return (
      <>
        <PresentLobby slug={slug} isHost={isHost} error={error} onPresentOnly={presentOnly} />
        {dialog}
      </>
    );
  }

  const kept: LobbyBackups = {
    backups,
    toSend,
    chosen,
    journals,
    finishedJournals,
    saving,
    saveNote,
    toggleSend,
    removeBackup,
    removeDelivered,
    deleteFailed,
    saveUnsaved,
    removeUnsaved,
    removeFinished,
  };
  const body: LobbyBodyProps = {
    slug,
    isHost,
    capture,
    kept,
    ...(folder ? { folder } : {}),
    onSubmitJoin: submitJoin,
    onPresentOnly: presentOnly,
  };

  // Before checkOnly: the record-alone link sets both.
  if (solo)
    return (
      <>
        <SoloLobby {...body} />
        {dialog}
      </>
    );
  if (checkOnly)
    return (
      <>
        <CheckLobby {...body} />
        {dialog}
      </>
    );
  return (
    <>
      {isHost ? <HostLobby {...body} /> : <GuestLobby {...body} />}
      {dialog}
    </>
  );
}
