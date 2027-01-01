import type { Role, ChunkAck, ChunkResumeOffset, ClockPong } from '@openmeet/protocol';
import {
  FileWriter,
  pickRecordingDirectory,
  type DirectoryPicker,
  type FsDirectoryHandle,
} from '@/lib/fs-writer';
import {
  ChunkRecorder,
  pickRecordingMime,
  UnsupportedCodecError,
  pickCallAudioMime,
  RECORDER_STOP_TIMEOUT_MS,
} from '@/lib/recorder';
import { ChunkSender } from '@/lib/chunk-sender';
import { ChunkReceiver, oncePerTimeslice } from '@/lib/chunk-receiver';
import { afterRunningTime } from '@/lib/running-time';
import { BackupRecorder, deleteBackup, markDelivered, type OpfsRootGetter } from '@/lib/backup-recorder';
import { ClockSync } from '@/lib/clock-sync';
import { NO_NAME_FOR_SCREEN, type OnWarn, type ProblemReason, type ProblemWho } from '@/lib/problem';
import { cameraVideoBps, presetForTrack } from '@/lib/quality';
import {
  DATA_CHANNEL_RECORDING,
  DATA_CHANNEL_RECORDING_AUDIO,
  recordingChannelKind,
} from '@openmeet/protocol';
import { PcmRecorder, isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { resizeWavHeader, WAV_HEAD_MAX_BYTES } from '@/lib/wav';
import { openTakeJournal, type JournalFileNote, type TakeJournal } from '@/lib/take-journal';
import { copyBackupInto } from '@/lib/take-recovery';
import type { PeerConnection } from '@/lib/peer';
import { lateFilesText, sanitizeText } from '@/lib/sync-report';
import type { CallCopyInput, FileCheck, GuestSyncInput, ScreenSegmentInput } from '@/lib/sync-report';
import { roleWithName } from '@/lib/file-names';

/** An error that says itself what went wrong, and whose part it is about. Its name still decides its words. */
const withReason = (e: Error, reason: ProblemReason | undefined, who?: ProblemWho): Error => Object.assign(e, { reason, who });

/** An error on one guest's file, with whose it is. A full disk or a lost folder is nobody's own trouble. */
const ofGuest = (e: unknown, who: string | undefined): unknown =>
  !(e instanceof Error) || 'reason' in e || e.name === 'DiskFullError' || e.name === 'FolderLostError'
    ? e
    : withReason(e, 'guest-failed', who);

/** Where a take's warnings go: a caller that takes only errors gets them as errors, with their reason. */
const warnOf = ({ onWarn, onError }: { onWarn?: OnWarn; onError?: (err: unknown) => void }): OnWarn | undefined =>
  onWarn ?? (onError && ((msg, reason, who) => onError(withReason(new Error(msg), reason, who))));

/** Most files one take opens for call copies; a guest who keeps reconnecting gets no more. */
export const CALL_COPY_MAX_FILES = 50;

/**
 * How often a running call copy is committed to its file. Nothing else holds a
 * copy's bytes (it has no backup and no crash copy), and a stream reaches its
 * file only on close, so a browser that is killed leaves it as it was at the
 * last commit. A minute of audio is under a megabyte, so the reopening is cheap.
 */
export const CALL_COPY_CHECKPOINT_MS = 60_000;

/**
 * Most files one connection may spend of that budget. Not small on purpose: the
 * host's own reconnect ends every running copy and spends one of each guest's
 * share, so four recorded guests still fit inside the take's files.
 */
export const CALL_COPY_MAX_PER_PEER = 12;

/** Guest files one take opens: seven recorded guests plus a reloaded tab each, and a ceiling a guest cannot pass. */
export const MAX_GUEST_SLOTS = 14;

/** New keys one connection may introduce in one take: its own, and one more for a tab that reloaded. */
export const MAX_GUEST_SLOTS_PER_PEER = 2;

/**
 * Screen segments one take journals. Later segments are still recorded, they
 * only have no crash copy: a guest toggling a share must not spend the notes
 * the other guests' recovery needs.
 */
const MAX_GUEST_SCREEN_NOTES = 48;

/**
 * Screen notes one sharer may hold of those. A share's note is what lets its
 * crash copy be found again, so one participant toggling a share must not use
 * up every other sharer's.
 */
const MAX_SCREEN_NOTES_PER_SHARER = 12;

/**
 * Keyed guest screen files one take keeps open with no channel feeding them,
 * for a sharer whose connection may come back. A ninth is closed as a file
 * with no key is, so one participant cannot keep any number of files open.
 */
const MAX_WAITING_SCREENS = 8;

/**
 * A channel-label key: the guest's recording id, or the Room's peer id when the
 * label carries none. Both are letters, digits and hyphens. The key is held for
 * the whole take and written into the notes, so anything else is not a key.
 */
const GUEST_KEY_RE = /^[A-Za-z0-9-]{1,64}$/;

/** Folder lookups a resumed take makes for one free file name. */
const MAX_SCREEN_PROBES = 50;

/** One stretch of one guest's live call audio, recorded by the host as a fallback. */
export interface CallCopy {
  peerId: string;
  /** Display name when the copy started; the peer may be gone by the end of the take. */
  name?: string;
  track: MediaStreamTrack;
  writer: FileWriter;
  /** Settles once the file is open and the recorder running, or that was given up. */
  opened: Promise<void>;
  recorder?: ChunkRecorder;
  /** Recorder start on the host clock, for the sync sidecar. */
  startMs?: number;
  /** Set once the copy has been told to stop; resolves when its file is closed. */
  finished?: Promise<void>;
  /** A write or the close failed, so what the folder holds of it is unknown. */
  failed?: boolean;
  /** The size in the folder of a copy that it refused a piece of; none when the folder has no such file. */
  cutBytes?: number | undefined;
  /** Commits the file every `CALL_COPY_CHECKPOINT_MS` while the copy runs. */
  checkpointer?: ReturnType<typeof setInterval>;
}

/** One guest's open ingest: its receiver, the channel target and the file behind it. */
type GuestIngest = { receiver: ChunkReceiver; ref: { current: RTCDataChannel | null }; writer?: FileWriter };

/** One guest screen file: its number, the receiver and writer behind it, and the channel that feeds it now. */
export type ScreenSegment = {
  segment: number;
  receiver: ChunkReceiver;
  writer: FileWriter;
  ref: { current: RTCDataChannel | null };
  key?: string;
};

/** One guest screen channel whose file is still opening, and what has arrived on it meanwhile. */
interface ScreenOpening {
  channel: RTCDataChannel;
  key: string | undefined;
  /** When the channel arrived, which is the start of the share. */
  atMs: number;
  /**
   * Null once it went past the limit, and its sharer has to send everything again, or once it was given up.
   * Empty when nothing came, or when all of it was handed to the open file.
   */
  kept: (string | ArrayBuffer)[] | null;
  bytes: number;
  /** It went past the limit and its sharer has nothing more to send. */
  missed?: true;
  /** A later channel of the same share arrived: that one gets all of it. */
  replaced?: true;
  /** Settles once the file is open and fed, or the share was turned away. */
  over: Promise<void>;
  onError: ((err: unknown) => void) | undefined;
  /** The sharer's name, once it is known. */
  who?: string;
}

export interface RecordingHandles {
  recordingId: string;
  /** The take has begun to end: a step of its start that was still waiting must start nothing. */
  ending?: true;
  /** Every file of the take has been closed: one that finishes opening after this belongs to nothing. */
  filesClosed?: true;
  /** The host has moved on to another take: nothing of this one may open a channel again. */
  overtaken?: true;
  /** The host's files of this guest begin more than a moment after the guest's Backup: the Backup is the only whole copy. */
  hostMissesStart?: boolean;
  hostWriter?: FileWriter;
  guestWriter?: FileWriter;
  hostRecorder?: ChunkRecorder;
  receiver?: ChunkReceiver;
  guestRecorder?: ChunkRecorder;
  sender?: ChunkSender;
  backup?: BackupRecorder;
  wavBackup?: BackupRecorder;
  clockSync?: ClockSync;
  channel?: RTCDataChannel;
  // Mutable send target for host control frames. Survives channel rebinds, so
  // acks keep reaching the guest after a reconnect instead of a dead channel.
  channelRef?: { current: RTCDataChannel | null };
  // Host's own recorder start, in host wall-clock (for the sync sidecar).
  hostStartMs?: number;
  /** The frame rate the camera track reported when this side's recorder started, as the browser gave it. */
  videoFps?: number | undefined;
  /** This side's recorder had a microphone and no camera: the file in the camera's place holds sound only. */
  audioOnly?: boolean;
  /** Room slug, carried so backups know which room they came from. */
  room?: string;
  /** The host's display name as typed; roleWithName cleans it wherever it reaches a file name. */
  hostName?: string;
  /**
   * The host's take id, learned from the acks arriving on this side's channels.
   * The two sides mint different ids for one take, so a guest that joined
   * mid-take only learns the host's from here. Used to recognise a repeat of
   * the take already in progress, never as a file name or a channel key.
   */
  onHostTakeId?: (id: string) => void;
  /** The take's crash journal, present only when browser storage took one. */
  journal?: TakeJournal;
  /** True when no journal opened: nothing of this take survives a crash. */
  unprotected?: boolean;
  /**
   * This take was picked up from its crash journal. File names already in the
   * folder are never replaced, so a number is probed instead of reused.
   */
  resumed?: boolean;
  /** The host's own files, first part first, each with its offset from hostStartMs. */
  hostParts?: { name: string; offsetMs: number; kind: 'camera' | 'wav' }[];
  /** Pre-crash host files a resume copied into the folder from their backup, with their size and whether a camera file had no picture. */
  hostCopied?: Map<string, { bytes: number; noPicture?: true }>;
  /** Set on resume when a pre-reload host camera backup has not yet been copied into the folder. */
  hostCameraMissing?: boolean;
  /** Background copies of pre-reload host backups started by a resume. */
  hostCopies?: Promise<unknown>;
  /**
   * Guest files a resume left as the folder had them: the folder held more of
   * them than the crash copy, and those bytes could not be carried over.
   * Opening the name again would replace the file, so nothing in this take
   * opens it.
   */
  keptFiles?: Set<string>;
  /** Resumed guest files whose replay stopped short, so the folder file has a hole. */
  shortFiles?: Set<string>;
  /**
   * Clock-sync numbers a resume read back from the notes, by guest slot, for
   * the report to fall back on when the receiver built after the reload holds
   * none.
   */
  slotClock?: Map<number, { startHostMs: number | null; rttMs: number | null }>;
  /** Surfaces a journal or backup warning for the caller to show. */
  onWarn?: OnWarn;

  // --- Uncompressed WAV master, captured in parallel with the MP4 ---
  // Held so the guest's .wav can be opened lazily, only once its audio channel
  // actually arrives. Opening it up front would leave a 0-byte file behind for
  // any guest whose browser can't do raw PCM capture.
  dir?: FsDirectoryHandle;
  /**
   * Guest ingest, one entry per source peer. Opened lazily when that peer's
   * channel arrives — a mesh room may have three guests or none, and opening
   * files up front would leave 0-byte artefacts for peers that never record.
   * A file is named for its slot and its guest: `guest-<name>_<id>.*` for
   * index 0, `guest2-<name>_<id>.*` for index 1, and so on.
   */
  guestSlots?: Map<string, number>;
  /** Key to the peer id that first used it this take, so one connection's key count can be bounded. */
  guestSlotOwners?: Map<string, string>;
  /** Set on the first refusal, so later refusals in the same take stay silent. */
  guestSlotsRefused?: boolean;
  /** Map from slot index to socket remotePeerId, so display names can be mapped. */
  slotPeerIds?: Map<number, string>;
  /**
   * The name the host knew for each slot when its channel was bound. Kept
   * because a guest who leaves is gone from the room before the report is
   * built, and an incomplete file is exactly when the host needs to know whose
   * it is. A name still in the room at finalize wins over this.
   */
  slotNames?: Map<number, string>;
  /**
   * Ingest for guests 2+, keyed `<peerId>:<ext>`. Slot 0 keeps using
   * `receiver`/`wavReceiver` so the two-person path is untouched.
   */
  guestReceivers?: Map<string, GuestIngest>;
  /**
   * Opens still in flight, keyed as `guestReceivers`. Channels of one key can
   * arrive in a burst; sharing the first open keeps a burst from opening a
   * writer per channel over the same file.
   */
  guestOpenings?: Map<string, Promise<GuestIngest | null>>;
  /** Guests' files that were asked for and are not in the folder, as `<key>:<mp4|wav>`. */
  guestFilesUnopened?: Set<string>;
  /** Files opened for guests 2+, so endHostRecording can close them. */
  extraWriters?: FileWriter[];
  hostPcm?: PcmRecorder;
  hostWavWriter?: FileWriter;
  guestWavWriter?: FileWriter;
  wavReceiver?: ChunkReceiver;
  guestPcm?: PcmRecorder;
  wavSender?: ChunkSender;
  wavChannel?: RTCDataChannel;
  /** Guest: this take is not streamed to the host. Its backups hold all of it and are sent after it ends. */
  deferred?: boolean;

  // --- Screen capture, recorded as its own track ---
  // A screen share can start and stop several times in one recording, so each
  // stretch becomes its own numbered file rather than trying to splice gaps
  // into a single timeline.
  take?: number;
  screenSegment?: number;
  screenRecorder?: ChunkRecorder | undefined;
  /** Host: the recorder of each of its own shares of this take, also of those that have stopped. */
  screenRecorders?: ChunkRecorder[];
  screenWriter?: FileWriter | undefined;
  screenSender?: ChunkSender | undefined;
  screenBackup?: BackupRecorder | undefined;
  screenBackups?: BackupRecorder[] | undefined;
  /** Host: the name in the folder of the file each Backup stands for. */
  backupFiles?: Map<BackupRecorder, string>;
  /** Guest: the backup of each stretch that stopped and whose last piece the host has not confirmed. */
  screenUnsent?: Set<BackupRecorder>;
  /** Guest: a share of this take has no recording in this browser either, so no copy can bring it to the host. */
  screenMissed?: boolean;
  /** Channels of this guest's stretches that are sent and wait for the host's word. */
  screenConfirming?: Set<RTCDataChannel>;
  /** The guest pressed Leave: see `closeSentChannels`. */
  leaving?: boolean;
  /** The finished backup of every stretch that stopped, once its recorder has handed over the last piece. */
  screenStops?: Map<BackupRecorder, Promise<Blob | null>>;
  /** Guest: when this take started on this device. */
  guestStartMs?: number;
  /** Guest: called when the host's word on a stretch has come, which can be after the take. */
  onScreenArrived?: () => void;
  screenChannel?: RTCDataChannel | undefined;
  /** The key the running stretch's channel label carries, so a rebuilt connection can continue it. */
  screenKey?: string | undefined;
  screenReceivers?: Map<number, ChunkReceiver>;
  /**
   * Segment numbers handed out to guests' screen channels this take. A number
   * is taken before the file opens, so two channels arriving together cannot
   * share one.
   */
  guestScreenSegments?: number;
  /** Guest screen segments whose channel is still open, with the sharer's peerId. */
  screenLive?: Map<number, string>;
  /** Guest screen channels whose file is still opening. One that was given up is not in here any more. */
  screenOpenings?: Set<ScreenOpening>;
  /** What the host was told about guests' shares that were not saved, and what of the host was not recorded after a resume. */
  shareLost?: Set<string>;
  /** Shares that are sent again from the start because the host could not keep them, each with whom to tell. */
  screenReplays?: Map<ChunkReceiver, ((err: unknown) => void) | undefined>;
  /** Screen notes written for each sharer in this take, by peerId. */
  screenNotesBySharer?: Map<string, number>;
  /** Set at the first screen share refused for want of a free file name, so later refusals stay silent. */
  screenRefused?: boolean;
  /**
   * Guest screen files from before the reload, as the resume left them in the
   * folder: put back from the crash copy, or kept because the folder already
   * held at least as much. `short` marks one that could not be put back whole.
   */
  resumedScreens?: { file: string; bytes: number; startedAtMs?: number; who?: string; short?: boolean }[];
  screenWriters?: FileWriter[];
  screenChannelRef?: { current: RTCDataChannel | null };
  screenEndedEarlyByFile?: Set<string>;
  /**
   * Guest screen segments that carry a key from their sharer, by that key, from
   * the moment the receiver exists until the file is closed. A channel that
   * arrives with a held key continues that file.
   */
  screenByKey?: Map<string, ScreenSegment>;
  /**
   * Segment start times on the local clock, keyed by file name, for the sync
   * sidecar. Keyed, not positional: host and guest segments register at
   * different moments, and an empty guest segment is dropped from screenWriters.
   */
  screenStartsByFile?: Map<string, number>;
  screenSharersByFile?: Map<string, string>;
  screenSharerPeerIdsByFile?: Map<string, string>;

  // --- Call-audio copies ---
  // The host's own recording of each guest's incoming live audio, as a fallback
  // for a guest track that stops arriving or ends short.
  /** Every call copy this take has opened, in order. */
  callCopies?: CallCopy[];
  /** Set as the take starts ending: a stream arriving after that opens nothing. */
  callCopiesClosed?: boolean;
  /** Set at the first refusal: the take's file limit was reached, so later stretches have no copy. */
  callCopiesCapped?: boolean;
  /** The highest call-copy number a resumed take has claimed; a fresh take numbers by the list. */
  callCopyNumber?: number;
}

/**
 * `host_<id>.mp4` for the first take, `host_<id>_take2.mp4` after. Keeping take
 * 1 unsuffixed means the common single-take session has clean filenames.
 */
export function takeName(
  prefix: string,
  recordingId: string,
  take: number,
  ext: string
): string {
  return take <= 1 ? `${prefix}_${recordingId}.${ext}` : `${prefix}_${recordingId}_take${take}.${ext}`;
}

/**
 * `host-<name>_<id>_resumed.mp4` for the host's own track after a reload, and
 * `_resumed_2` and so on after later ones. A running MediaRecorder cannot
 * continue the file the crashed tab left, and opening its name again would
 * replace it, so each part after a crash gets its own file.
 */
export function resumedName(recordingId: string, ext: 'mp4' | 'wav', hostName?: string, part = 1): string {
  return `${roleWithName('host', hostName)}_${recordingId}_resumed${part > 1 ? `_${part}` : ''}.${ext}`;
}

export async function writeTakeSidecars(
  dir: FsDirectoryHandle,
  files: { name: string; content: string }[]
): Promise<boolean> {
  try {
    const encoder = new TextEncoder();
    for (const f of files) {
      if (!f.content) continue;
      const fw = new FileWriter();
      await fw.openIn(dir, f.name);
      await fw.write(0, encoder.encode(f.content));
      await fw.close();
    }
    return true;
  } catch (e) {
    console.warn('openMeet: failed to write take sidecars', e);
    return false;
  }
}

/** Stable per-source slot: first guest unsuffixed, later ones numbered. */
export function guestSlot(h: RecordingHandles, peerId: string): number {
  const slots = (h.guestSlots ??= new Map());
  const existing = slots.get(peerId);
  if (existing !== undefined) return existing;
  // One past the highest slot in use, not the map's size: a map rebuilt from a
  // crash journal can have a hole where a claimed slot left no note, and the
  // size would then hand a new guest the file of one already in it.
  let next = 0;
  for (const slot of slots.values()) next = Math.max(next, slot + 1);
  slots.set(peerId, next);
  return next;
}

/**
 * The slot for a key a guest's channel carries, or null when the take refuses it.
 *
 * The key is the guest's to choose, so without a bound every invented key would
 * become a file in the host's folder. A key that already has a slot always
 * binds: the point of the label key is that a reconnected guest resumes its own
 * file. A new key needs a free slot in the take and an unused key allowance for
 * the connection that introduced it. The first refusal is reported once; the
 * rest are silent so a flood of channels cannot flood the error notice too.
 */
function claimGuestSlot(
  h: RecordingHandles,
  key: string,
  peerId: string,
  onError?: (err: unknown) => void,
  who?: string
): number | null {
  const existing = h.guestSlots?.get(key);
  if (existing !== undefined) return existing;
  const owners = (h.guestSlotOwners ??= new Map());
  let introduced = 0;
  for (const owner of owners.values()) if (owner === peerId) introduced++;
  if ((h.guestSlots?.size ?? 0) >= MAX_GUEST_SLOTS || introduced >= MAX_GUEST_SLOTS_PER_PEER) {
    if (!h.guestSlotsRefused) {
      h.guestSlotsRefused = true;
      const refusal = new Error(
        'A guest opened more recordings than one take allows. The extra ones were not saved; their own backup has them.'
      );
      // Named so the notice can show this as the plain statement it is:
      // nothing on this browser failed.
      refusal.name = 'GuestLimitError';
      onError?.(withReason(refusal, 'guest-part', who));
    }
    return null;
  }
  const slot = guestSlot(h, key);
  owners.set(key, peerId);
  return slot;
}

/**
 * `guest_<id>.mp4` for the first guest, `guest2_<id>.mp4` for the second, and
 * the guest's cleaned name after the role when there is one:
 * `guest-bob_<id>.mp4`, `guest2-ana_<id>.wav`.
 */
export function guestName(slot: number, recordingId: string, take: number, ext: string, name?: string): string {
  return takeName(roleWithName(slot === 0 ? 'guest' : `guest${slot + 1}`, name), recordingId, take, ext);
}

/**
 * Keep the name a slot's channel was bound with, for the report built after
 * the guest may already have left. A name from another participant ends up as
 * text on the host's disk and in the summary, so it is cleaned as a call
 * copy's name is; one with nothing usable left keeps the last usable name
 * rather than erasing it.
 */
function rememberSlotName(h: RecordingHandles, slot: number, name?: string): void {
  const clean = typeof name === 'string' ? sanitizeText(name).trim() : '';
  if (clean) (h.slotNames ??= new Map()).set(slot, clean);
}

/** The name stored for the slot of `peerId`, for a sharer the room no longer lists. */
function slotNameForPeer(h: RecordingHandles, peerId: string): string | undefined {
  for (const [slot, id] of h.slotPeerIds ?? []) {
    if (id === peerId) return h.slotNames?.get(slot);
  }
  return undefined;
}

/**
 * `host_screen_<id>.mp4` for the first segment of the first take, `_2` and so on
 * for later segments, and `_take<n>` last from the second take on, as every
 * other file of a take ends.
 */
function screenFileName(
  role: 'host' | 'guest',
  recordingId: string,
  segment: number,
  take: number,
  name?: unknown
): string {
  const who = roleWithName(role, name);
  const base = segment <= 1 ? `${who}_screen_${recordingId}` : `${who}_screen_${recordingId}_${segment}`;
  return take <= 1 ? `${base}.mp4` : `${base}_take${take}.mp4`;
}

/**
 * The first number, from `from` onward, whose file the folder does not already
 * hold, or null when none was found. A resumed take restarts its counters, and
 * opening a name replaces the file behind it, so the folder itself is asked;
 * the probe is bounded so a folder that answers every name cannot spin here,
 * and a name that was not asked about is never handed out. `nameOf` gives the
 * file name a number stands for, or several that are all to be free, and
 * `next` the number to try after one that is taken.
 */
async function freeNumber(
  dir: FsDirectoryHandle,
  nameOf: (n: number) => string | string[],
  from: number,
  next: (taken: number) => number = (taken) => taken + 1
): Promise<number | null> {
  let n = from;
  for (let probes = 0; probes < MAX_SCREEN_PROBES; probes += 1) {
    try {
      await Promise.any([nameOf(n)].flat().map((name) => dir.getFileHandle(name)));
    } catch {
      return n;
    }
    n = next(n);
  }
  return null;
}

/**
 * Say once per take that a screen share got no file. Named the way a refused
 * guest slot is, so the notice shows it as the plain statement it is. A guest's
 * share is still in the backup its own browser keeps; the host's own is not
 * recorded at all, and each is told so.
 */
function refuseScreenSegment(
  h: RecordingHandles,
  role: 'host' | 'guest',
  onError?: (err: unknown) => void,
  who?: string
): void {
  if (h.screenRefused) return;
  h.screenRefused = true;
  const refusal = new Error(
    role === 'host'
      ? NO_NAME_FOR_SCREEN
      : 'A screen share was not saved here: the folder has no free file name left for it. The sharer has it in their own backup.'
  );
  refusal.name = 'GuestLimitError';
  onError?.(withReason(refusal, role === 'host' ? 'own-screen' : 'guest-screen-name', who));
}

/** A file as the folder holds it now, or null when there is none or the handle cannot hand it over. */
async function folderFile(dir: FsDirectoryHandle, name: string): Promise<{ size: number } | null> {
  try {
    const handle = await dir.getFileHandle(name);
    return typeof handle.getFile === 'function' ? await handle.getFile() : null;
  } catch {
    return null;
  }
}

/**
 * Put one guest screen file from before the reload back in the folder, the way
 * the lobby's Save rebuilds a file: its committed parts in order, each at its
 * own offset. A folder file at least as long as the crash copy is left as it
 * is: a share that ended before the crash was closed whole, and opening its
 * name would replace it. Never rejects; `short` says the file is not whole.
 */
async function restoreScreenFile(
  journal: TakeJournal,
  dir: FsDirectoryHandle,
  note: JournalFileNote,
  onError?: (err: unknown) => void
): Promise<NonNullable<RecordingHandles['resumedScreens']>[number]> {
  const listed = {
    file: note.file,
    ...(note.startedAtMs != null ? { startedAtMs: note.startedAtMs } : {}),
    ...(note.who ? { who: note.who } : {}),
  };
  const held = (await folderFile(dir, note.file))?.size ?? null;
  const failed = withReason(
    new Error(
      'A screen recording from before the reload could not be fully rebuilt from the crash copy. The sharer has it in their own backup.'
    ),
    'guest-part',
    note.who
  );
  try {
    const position = await journal.file(note.file).position();
    if (!position || (held !== null && held >= position.end)) return { ...listed, bytes: held ?? 0 };
    const writer = new FileWriter();
    await writer.openIn(dir, note.file);
    const replayed = await journal.replay(note.file, { write: (at, data) => writer.write(at, data) });
    await writer.close();
    if (replayed >= position.end) return { ...listed, bytes: writer.size };
    onError?.(failed);
    return { ...listed, bytes: writer.size, short: true };
  } catch {
    onError?.(failed);
    return { ...listed, bytes: held ?? 0, short: true };
  }
}

/** Keep a guest's clock-sync numbers in its file's note, for a take that is recovered or resumed. */
function noteClock(
  journal: TakeJournal | undefined,
  file: string,
  meta: { guestStartHostMs: number | null; rttMs: number | null }
): void {
  journal?.note((n) => {
    const note = n.files.find((f) => f.file === file);
    if (!note) return;
    note.guestStartHostMs = meta.guestStartHostMs;
    note.rttMs = meta.rttMs;
    // onMeta runs as a report is accepted, so the first call that carries a
    // start is when that estimate arrived.
    if (meta.guestStartHostMs !== null && note.clockAtMs === undefined) note.clockAtMs = Date.now();
  });
}

export interface StartHostArgs {
  recordingId: string;
  localStream: MediaStream;
  /** The microphone alone, for the WAV master. Passed on every take: the audio
   *  track of `localStream` can carry a media board's pads, and the master stays
   *  mic-only so a sting can be re-timed in post. */
  micStream?: MediaStream;
  /** 1-based. Later takes are suffixed so they don't overwrite earlier ones. */
  take?: number;
  /**
   * Directory chosen on a previous take. showDirectoryPicker needs transient
   * user activation, and reusing the handle is what lets take 2 start without a
   * second folder prompt — the main reason takes aren't free.
   */
  dir?: FsDirectoryHandle;
  /**
   * Guest ingest, one entry per source peer. Opened lazily when that peer's
   * channel arrives — a mesh room may have three guests or none, and opening
   * files up front would leave 0-byte artefacts for peers that never record.
   * A file is named for its slot and its guest: `guest-<name>_<id>.*` for
   * index 0, `guest2-<name>_<id>.*` for index 1, and so on.
   */
  guestSlots?: Map<string, number>;
  // Reports a fatal disk write failure on either the host's own track or the
  // received guest track (e.g. DiskFullError). The caller surfaces it in the UI.
  onError?: (err: unknown) => void;
  /** Called with the reason as a start fails; undoing it, which the rejection waits for, can take seconds. */
  onFail?: (err: unknown) => void;
  /** True once the page has left: the files of a start that fails then are removed. */
  left?: () => boolean;
  // Test seam for the folder prompt.
  directoryPicker?: DirectoryPicker;
  /** Room slug, so the host's backup can say which room it came from. */
  room?: string;
  /** The host's display name, for the names of the host's own files. */
  hostName?: string;
  onWarn?: OnWarn;
  /** `false` starts a take with no crash copy; the default is on. */
  journal?: boolean;
  /** Test seam for the journal's storage root, the same shape as `directoryPicker`. */
  journalRoot?: OpfsRootGetter;
}
export interface StartGuestArgs {
  recordingId: string;
  localStream: MediaStream;
  /** The microphone alone, for the WAV master. Passed on every take: the audio
   *  track of `localStream` can carry a media board's pads, and the master stays
   *  mic-only so a sting can be re-timed in post. */
  micStream?: MediaStream;
  channel: RTCDataChannel;
  /** Separate channel for the uncompressed WAV master. Optional: without it the
   *  MP4 still records, just with no WAV companion. */
  audioChannel?: RTCDataChannel;
  // Surfaces a MediaRecorder failure; without it the guest's UI keeps saying
  // "Recording" while nothing is being captured.
  onError?: (err: unknown) => void;
  onWarn?: OnWarn;
  /** Pre-started in-browser backup recorder (e.g. started before waiting for peer connection). */
  backup?: BackupRecorder;
  /** Room slug, so guest backups know which room they came from. */
  room?: string;
  wavBackup?: BackupRecorder;
  /** Called with the host's take id whenever an ack carries one. */
  onHostTakeId?: (id: string) => void;
}

export async function startHostRecording(args: StartHostArgs): Promise<RecordingHandles> {
  const hasLocalMedia = args.localStream.getTracks().length > 0;
  let mimeType: string | null = null;
  if (hasLocalMedia) {
    // Probe BEFORE prompting for a folder: failing after the user has picked a
    // save location is worse than refusing up front, and MediaRecorder would
    // otherwise throw NotSupportedError only after the files already exist.
    mimeType = pickRecordingMime();
    if (!mimeType) throw new UnsupportedCodecError();
  }

  // ONE prompt for both files. Two showSaveFilePicker() calls would consume the
  // single transient user activation this click carries, so the second would be
  // rejected — and two dialogs per recording is hostile anyway.
  const dir = args.dir ?? (await pickRecordingDirectory(args.directoryPicker));
  const h: RecordingHandles = {
    recordingId: args.recordingId,
    dir,
    take: args.take ?? 1,
    ...(args.room ? { room: args.room } : {}),
    ...(args.hostName ? { hostName: args.hostName } : {}),
    ...(args.onWarn ? { onWarn: args.onWarn } : {}),
  };
  try {
    await startHostTracks(h, args, dir, mimeType);
  } catch (e) {
    args.onFail?.(e);
    await undoHostStart(h, args.left?.());
    throw e;
  }
  return h;
}

/**
 * Name one of the host's backups in the crash notes, with the start of its part
 * when that is not the take's. The backups' storage probe must not hold up the
 * take's start, so the name lands there once the probe settles. One that storage
 * refused has no directory: only this page can save it, and take.json reads back
 * without its note.
 */
function recordBackup(
  h: RecordingHandles,
  b: BackupRecorder | undefined,
  kind: 'camera' | 'wav' | 'screen',
  file: string | undefined,
  offsetMs?: number
): void {
  const { journal } = h;
  if (!b || !file) return;
  (h.backupFiles ??= new Map()).set(b, file);
  if (!journal) return;
  void b.whenOpen().then(() => {
    journal.note((n) =>
      n.backups.push({
        dir: b.dirName ?? '',
        file,
        kind,
        ...(h.audioOnly && kind === 'camera' ? { audioOnly: true } : {}),
        ...(offsetMs !== undefined ? { offsetMs } : {}),
      })
    );
  });
}

/**
 * Open and start everything a new take records of the host. Each part is put
 * on the handles as it is made, so a step that fails leaves nothing that
 * `undoHostStart` cannot find.
 */
async function startHostTracks(
  h: RecordingHandles,
  args: StartHostArgs,
  dir: FsDirectoryHandle,
  mimeType: string | null
): Promise<void> {
  const take = h.take ?? 1;
  const hostRole = roleWithName('host', args.hostName);
  if (mimeType) {
    const writer = new FileWriter();
    await writer.openIn(dir, takeName(hostRole, args.recordingId, take, 'mp4'));
    h.hostWriter = writer;
  }

  // One start time for the take: the recorders' origin, the sync sidecar and
  // the journal's directory name must agree.
  const hostStartMs = Date.now();
  h.hostStartMs = hostStartMs;
  const journal = args.journal === false
    ? null
    : await openTakeJournal(
        { room: args.room ?? '', recordingId: args.recordingId, take, hostStartMs },
        args.journalRoot
      ).catch(() => null);
  if (journal) h.journal = journal;
  else h.unprotected = true;

  if (mimeType && h.hostWriter) {
    const hw = h.hostWriter;
    h.hostRecorder = new ChunkRecorder({
      mimeType,
      stream: args.localStream,
      // From the ACTUAL negotiated resolution: capture constraints are `ideal`, so
      // a camera that quietly degraded would otherwise be encoded at a bitrate
      // sized for a frame it never produced.
      videoBitsPerSecond: cameraVideoBps(args.localStream.getVideoTracks()[0]),
      // Fire-and-forget by design (ordering is preserved by FileWriter's write
      // chain), but a rejection must still reach the UI rather than vanish.
      onChunk: (c) => { hw.write(c.header.offset, c.payload).catch((e) => args.onError?.(e)); },
      ...(args.onError ? { onError: args.onError } : {}),
    });
  }

  // Uncompressed WAV master for the host's own mic, straight to disk — no
  // network hop, same as the host's own video. Optional: if raw PCM capture is
  // unavailable the MP4 recording is unaffected.
  const recordsPcm = isPcmCaptureSupported() && args.localStream.getAudioTracks().length > 0;
  if (recordsPcm) {
    const w = new FileWriter();
    await w.openIn(dir, takeName(hostRole, args.recordingId, take, 'wav'));
    h.hostWavWriter = w;
    h.hostPcm = new PcmRecorder({
      stream: args.micStream ?? args.localStream,
      onChunk: (c) => { w.write(c.header.offset, c.payload).catch((e) => args.onError?.(e)); },
      ...(args.onError ? { onError: args.onError } : {}),
    });
  }

  const onWarn = warnOf(args);
  // Known limit: a second concurrent encode on the host; drop it if CPU telemetry shows encode overload.
  if (mimeType) {
    h.backup = new BackupRecorder({
      mimeType,
      stream: args.localStream,
      fileName: 'openmeet-backup-host',
      ...(args.room ? { room: args.room } : {}),
      ...(onWarn ? { onWarn } : {}),
    });
  }

  if (recordsPcm) {
    h.wavBackup = new BackupRecorder({
      mimeType: 'audio/wav',
      stream: args.micStream ?? args.localStream,
      fileName: 'openmeet-backup-host-audio',
      ...(args.room ? { room: args.room } : {}),
      ...(onWarn ? { onWarn } : {}),
    });
  }

  h.hostRecorder?.start();
  h.hostPcm?.start();
  h.backup?.start();
  h.wavBackup?.start();
  h.videoFps = args.localStream.getVideoTracks()[0]?.getSettings?.().frameRate;
  if (h.hostRecorder && args.localStream.getVideoTracks().length === 0) h.audioOnly = true;

  recordBackup(h, h.backup, 'camera', h.hostWriter?.fileName);
  recordBackup(h, h.wavBackup, 'wav', h.hostWavWriter?.fileName);
}

/**
 * Take back a start that failed: every recorder stops, every file is closed,
 * and the take's crash copy and spare copies are removed, so the lobby offers
 * no take that never ran. It touches only what these handles opened. Never
 * rejects: a step that fails holds up no other one and hides no reason.
 * `removeOwn` is set when nobody was told of this take and the page has left:
 * the host's own files of it then go from the folder too.
 */
export async function undoHostStart(h: RecordingHandles, removeOwn = false): Promise<void> {
  // Read before anything is awaited. `screenWriters` also holds a share that was stopped during the start, and guests' files.
  const own = removeOwn
    ? [h.hostWriter, h.hostWavWriter, ...(h.screenWriters ?? []).filter((w) => w.fileName.startsWith('host'))]
    : [];
  h.ending = true;
  const { screenBackup, journal } = h;
  const remove = async (copy?: BackupRecorder) => {
    if (!copy) return;
    // Record is refused until the undo is over, so a recorder that never answers its stop must not hold it up.
    const givenUp = new Promise<void>((r) => afterRunningTime(RECORDER_STOP_TIMEOUT_MS, r));
    await Promise.race([copy.stop().catch(() => null), givenUp]);
    // The mark lets the next lobby clear a copy that cannot be removed now.
    await copy.markUndone();
    if (copy.dirName) await deleteBackup(copy.dirName);
  };
  const screenStopped = stopScreenRecording(h).catch(() => {});
  const copiesRemoved = Promise.allSettled([
    remove(h.backup),
    remove(h.wavBackup),
    // Fed by the screen's recorder, which has to hand over its last piece first.
    screenStopped.then(() => remove(screenBackup)),
  ]);
  await Promise.allSettled([
    screenStopped,
    h.hostRecorder?.stopAndFlush(),
    h.hostPcm?.stopAndFlush(),
  ]);
  const finishJournal = () => {
    // A directory that was already there keeps its own take's notes, and is not this take's to remove.
    // shortcut: a directory of the same millisecond (a clock set back) whose notes cannot be read is taken for this take's and removed.
    // Have openTakeJournal refuse a directory that is already there when that is ever seen.
    if (journal?.notes.recordingId !== h.recordingId) return null;
    let cancel = () => {};
    const givenUp = new Promise<void>((r) => {
      cancel = afterRunningTime(RECORDER_STOP_TIMEOUT_MS, r);
    });
    return Promise.race([journal.finish().finally(cancel), givenUp]);
  };
  await Promise.allSettled([
    closeAllWriters(h),
    finishJournal(),
  ]);
  await copiesRemoved;
  await Promise.allSettled(own.map((w) => w?.fileName && h.dir?.removeEntry?.(w.fileName)));
}

/**
 * Resolve (opening it on first use) the ingest for ONE guest's ONE file.
 *
 * Every guest's channel used to be bound to the single receiver opened up
 * front. In a two-person room that is correct; with two guests it writes two
 * independent H.264 streams into one file at each sender's own offsets, and the
 * result is unplayable. Now recording is host-driven, one click starts every
 * guest at once, so that had gone from "needs three deliberate clicks" to the
 * default outcome of a three-person room.
 *
 * Returns null when the host has no directory yet — i.e. isn't recording —
 * and when the take's files are closed (`h.filesClosed`): a file that opens
 * after that is let go of.
 */
async function ingestFor(
  h: RecordingHandles,
  peerId: string,
  ext: 'mp4' | 'wav',
  onError?: (err: unknown) => void,
  who?: string
): Promise<{ receiver: ChunkReceiver; ref: { current: RTCDataChannel | null } } | null> {
  const slot = guestSlot(h, peerId);
  // Slot 0's MP4 is held in the handle's own fields, which the sync report,
  // the health panel and the end of the take read; a resume fills them too.
  const isSlot0Camera = slot === 0 && ext === 'mp4';
  if (isSlot0Camera && h.receiver && h.channelRef) return { receiver: h.receiver, ref: h.channelRef };
  const key = `${peerId}:${ext}`;
  const cached = h.guestReceivers?.get(key);
  if (cached) return cached;
  const dir = h.dir;
  if (!dir) return null; // host isn't recording; nothing to write into
  // A resume left this file as the folder had it; opening a name would replace
  // it. The crash copy's note says which file the slot's kind has, whatever the
  // guest is called now.
  const kind = ext === 'mp4' ? 'camera' : 'wav';
  if (h.journal?.notes.files.some((f) => f.slot === slot && f.kind === kind && h.keptFiles?.has(f.file))) return null;

  const openings = (h.guestOpenings ??= new Map());
  const inFlight = openings.get(key);
  if (inFlight) return inFlight;
  (h.guestFilesUnopened ??= new Set()).add(key);
  const open = (async (): Promise<GuestIngest | null> => {
    const writer = new FileWriter();
    await writer.openIn(dir, guestName(slot, h.recordingId, h.take ?? 1, ext, h.slotNames?.get(slot)));
    // The channel stays open: closed, it would hold the guest's page for 30 s over what is still queued.
    if (h.filesClosed) {
      await writer.discard(dir);
      return null;
    }
    const name = writer.fileName;
    const cappedWho = who ? who.slice(0, 200) : undefined;
    h.journal?.note((n) => {
      // Not bounded by the note count: the take's guest slots already bound how
      // many camera and WAV files one guest can open, and one guest's screen
      // shares must not spend the notes another guest's recovery needs.
      n.files.push({
        file: name,
        kind,
        key: peerId.slice(0, 64),
        slot,
        ...(cappedWho ? { who: cappedWho } : {}),
      });
    });
    const ref: { current: RTCDataChannel | null } = { current: null };
    const receiver = new ChunkReceiver({
      recordingId: h.recordingId,
      writer,
      sendControl: (json) => {
        const c = ref.current;
        if (c && c.readyState === 'open') c.send(json);
      },
      ...(h.journal
        ? { journalFile: h.journal.file(name), onMeta: (meta) => noteClock(h.journal, name, meta) }
        : {}),
      ...(h.onWarn ? { onWarn: h.onWarn } : {}),
      ...(onError ? { onError } : {}),
    });
    const entry = { receiver, ref, writer };
    h.guestFilesUnopened?.delete(key);
    if (isSlot0Camera) {
      h.guestWriter = writer;
      h.receiver = receiver;
      h.channelRef = ref;
      return entry;
    }
    h.guestReceivers = new Map(h.guestReceivers ?? []).set(key, entry);
    if (slot === 0) {
      // Keep the fields endHostRecording and the sync report already read.
      h.guestWavWriter = writer;
      h.wavReceiver = receiver;
    } else {
      h.extraWriters = [...(h.extraWriters ?? []), writer];
    }
    return entry;
  })();
  openings.set(key, open);
  try {
    return await open;
  } finally {
    if (openings.get(key) === open) openings.delete(key);
  }
}

/** A recording channel that arrived while no take was running. */
export interface PendingRecordingChannel {
  channel: RTCDataChannel;
  peerId: string;
}

export interface ResumeHostArgs {
  journal: TakeJournal;
  /** The folder chosen before a reload, when the caller still has it. */
  dir?: FsDirectoryHandle;
  directoryPicker?: DirectoryPicker;
  channels: PendingRecordingChannel[];
  /** The host's own capture, as `startHostRecording` receives it. */
  localStream: MediaStream;
  /** The microphone alone, for the WAV master; see `startHostRecording`. */
  micStream?: MediaStream | undefined;
  /** The host's display name on this page, for files of a take whose crash notes hold none. */
  hostName?: string;
  onError?: (err: unknown) => void;
  onWarn?: OnWarn;
}

/**
 * Open the host's own camera and WAV for the part of the take after a resume.
 *
 * Mirrors `startHostRecording`'s host half, with one difference: the files are
 * named `_resumed` and numbered, because `openIn` replaces a name it opens and the crashed
 * tab's file must survive beside it. Each file that is being recorded is
 * appended to `hostParts` with its offset from the take's start. Only a camera
 * that does not start is an error: without the WAV or a backup the recording
 * goes on, and one warning names what is missing.
 */
async function startResumedHostTracks(
  h: RecordingHandles,
  args: ResumeHostArgs,
  dir: FsDirectoryHandle,
  warn: OnWarn | undefined
): Promise<void> {
  const notes = args.journal.notes;
  const hasLocalMedia = args.localStream.getTracks().length > 0;
  if (!hasLocalMedia) return;
  const mimeType = pickRecordingMime();
  if (!mimeType) throw new UnsupportedCodecError();

  // One number for both files, past every part in the notes: the host can have
  // picked another folder, and the copies of those parts go into that one.
  const noted = notes.backups.map((b) => {
    const resumed = /_resumed(?:_(\d+))?\./.exec(b.file);
    return resumed ? Number(resumed[1] ?? 1) : 0;
  });
  const nameOf = (ext: 'mp4' | 'wav', part: number) => resumedName(notes.recordingId, ext, h.hostName, part);
  const part = await freeNumber(dir, (n) => [nameOf('mp4', n), nameOf('wav', n)], Math.max(0, ...noted) + 1);
  if (part === null) throw new Error('no free name in the folder for the host files');

  // Stamped once, before either file opens: it is the start of this run.
  const offsetMs = Math.max(0, Date.now() - notes.hostStartMs);
  const parts = (h.hostParts ??= []);

  const hostWriter = new FileWriter();
  await hostWriter.openIn(dir, nameOf('mp4', part));
  const hostRecorder = new ChunkRecorder({
    mimeType,
    stream: args.localStream,
    videoBitsPerSecond: cameraVideoBps(args.localStream.getVideoTracks()[0]),
    onChunk: (c) => { hostWriter.write(c.header.offset, c.payload).catch((e) => args.onError?.(e)); },
    ...(args.onError ? { onError: args.onError } : {}),
  });
  h.videoFps = args.localStream.getVideoTracks()[0]?.getSettings?.().frameRate;
  if (args.localStream.getVideoTracks().length === 0) h.audioOnly = true;

  const recordsPcm = isPcmCaptureSupported() && args.localStream.getAudioTracks().length > 0;
  const hostWavWriter = new FileWriter();
  // Before the camera starts, so that both files begin at the same moment.
  const wavOpen = recordsPcm && (await hostWavWriter.openIn(dir, nameOf('wav', part)).then(() => true, () => false));

  h.backup = new BackupRecorder({
    mimeType,
    stream: args.localStream,
    fileName: 'openmeet-backup-host',
    ...(notes.room ? { room: notes.room } : {}),
    ...(warn ? { onWarn: warn } : {}),
  });

  if (recordsPcm) {
    h.wavBackup = new BackupRecorder({
      mimeType: 'audio/wav',
      stream: args.micStream ?? args.localStream,
      fileName: 'openmeet-backup-host-audio',
      ...(notes.room ? { room: notes.room } : {}),
      ...(warn ? { onWarn: warn } : {}),
    });
  }

  try {
    hostRecorder.start();
  } catch (e) {
    delete h.backup;
    delete h.wavBackup;
    await Promise.allSettled([hostWriter.discard(dir), hostWavWriter.discard(dir)]);
    throw e;
  }
  h.hostWriter = hostWriter;
  h.hostRecorder = hostRecorder;
  parts.push({ name: hostWriter.fileName, offsetMs, kind: 'camera' });

  let wavLost = false;
  if (recordsPcm) {
    try {
      if (!wavOpen) throw new Error('the WAV file did not open');
      const hostPcm = new PcmRecorder({
        stream: args.micStream ?? args.localStream,
        onChunk: (c) => { hostWavWriter.write(c.header.offset, c.payload).catch((e) => args.onError?.(e)); },
        ...(args.onError ? { onError: args.onError } : {}),
      });
      hostPcm.start();
      h.hostPcm = hostPcm;
      h.hostWavWriter = hostWavWriter;
      parts.push({ name: hostWavWriter.fileName, offsetMs, kind: 'wav' });
    } catch {
      void hostWavWriter.discard(dir).catch(() => {});
      wavLost = true;
      noteLost(h, 'The host’s uncompressed audio could not be recorded after the resume.');
    }
  }
  let backupLost = false;
  for (const key of ['backup', 'wavBackup'] as const) {
    const b = h[key];
    try {
      b?.start();
    } catch {
      delete h[key];
      backupLost = true;
      // Its storage may have opened all the same: the lobby must not offer an empty copy.
      void b?.whenOpen().then(() => b.markUndone());
    }
  }
  const sayLost = (what: string, reason: ProblemReason) =>
    warn?.(`Your recording continues after the resume, but ${what} could not be started.`, reason);
  if (backupLost) sayLost('the backup copy', 'no-crash-copy');
  if (wavLost) sayLost('the uncompressed audio file', 'no-wav');
  recordBackup(h, h.backup, 'camera', hostWriter.fileName, offsetMs);
  // Also for a WAV that did not start: its backup is then the only one there is.
  recordBackup(h, h.wavBackup, 'wav', nameOf('wav', part), offsetMs);
}

/**
 * Pick up the take the journal belongs to: the same ids and names, the guests'
 * files continued.
 *
 * A crash leaves the journal as the only copy of every byte the host had
 * acknowledged, because a folder file only reaches the disk on close. Replaying
 * those parts back into the folder restores the file's bytes; the receiver then
 * starts where the parts end, so the guest's next fragment continues the file
 * instead of writing over its start.
 */
export async function resumeHostRecording(args: ResumeHostArgs): Promise<RecordingHandles> {
  const notes = args.journal.notes;
  // Without a take id there is nothing to name the files after and no slot 0 to
  // continue, so refuse before the host is asked for a folder.
  if (!notes.recordingId) throw new Error('This take has no recording id, so it cannot be continued.');
  const dir = args.dir ?? (await pickRecordingDirectory(args.directoryPicker));
  // As the names of the files from before the reload have it; a cleaned name holds no underscore.
  const hostName = notes.backups.map((b) => /^host-([^_]+)_/.exec(b.file)?.[1]).find(Boolean) ?? args.hostName;
  const h: RecordingHandles = {
    recordingId: notes.recordingId,
    ...(hostName ? { hostName } : {}),
    take: notes.take,
    hostStartMs: notes.hostStartMs,
    dir,
    journal: args.journal,
    resumed: true,
    ...(notes.shareLost ? { shareLost: new Set(notes.shareLost) } : {}),
    guestSlots: new Map(),
    slotPeerIds: new Map(),
    ...(args.onWarn ? { onWarn: args.onWarn } : {}),
  };

  // Keyed by a channel label's key plus its extension, which is how a pending
  // channel finds the file it was already writing.
  const byKey = new Map<string, { receiver: ChunkReceiver; ref: { current: RTCDataChannel | null } }>();
  for (const note of notes.files) {
    if (note.kind !== 'camera' && note.kind !== 'wav') continue;
    const key = note.key ?? note.file;
    const slot = note.slot ?? guestSlot(h, key);
    (h.guestSlots ??= new Map()).set(key, slot);
    // The guest may have left by the time the report is built, and the room
    // then has no name for this slot.
    rememberSlotName(h, slot, note.who);
    if (note.kind === 'camera' && (note.guestStartHostMs != null || note.rttMs != null)) {
      (h.slotClock ??= new Map()).set(slot, {
        startHostMs: note.guestStartHostMs ?? null,
        rttMs: note.rttMs ?? null,
      });
    }

    const position = await args.journal.file(note.file).position();
    // Opening a name replaces the file behind it when the writer closes, and
    // the folder can hold more of this file than the crash copy does: a page
    // that is closing commits every file with all it had written, a few
    // seconds ahead of the copy, and a Save rebuilds files there. Those bytes
    // are carried into the reopened file, so nothing the folder held is lost
    // when the guest never sends again.
    const existing = await folderFile(dir, note.file);
    const ahead = existing !== null && existing.size > (position?.end ?? 0);
    const carry = ahead && existing instanceof Blob ? existing : null;
    const writer = new FileWriter();
    let kept = ahead && !carry;
    if (!kept) {
      await writer.openIn(dir, note.file);
      if (carry) {
        try {
          await writer.write(0, carry);
        } catch {
          // The folder refused the copy. This writer is left unclosed on
          // purpose: closing it would put a shorter file in place of the one
          // that is there.
          kept = true;
        }
      }
    }
    if (kept) {
      (h.keptFiles ??= new Set()).add(note.file);
      args.onError?.(
        withReason(
          new Error(
            `${note.file} in this folder holds more than the crash copy and could not be carried over, so it was left as it is and is not continued. The guest has the rest in their own backup.`
          ),
          'guest-part',
          note.who
        )
      );
      continue;
    }

    // The WAV's own header, in the first part, says where its size fields are and how long a sample frame is.
    let wavHead: ArrayBuffer | undefined;
    const replayed = await args.journal.replay(note.file, {
      write: async (position, data) => {
        if (note.kind === 'wav' && position === 0) {
          wavHead = await data.slice(0, WAV_HEAD_MAX_BYTES).arrayBuffer();
        }
        await writer.write(position, data);
      },
    });
    // A part the folder refused leaves the file shorter than the journal says.
    // Say so, and seed the receiver from what really landed, so the end it
    // announces is the file's own. The missing part is not asked for again:
    // the guest already dropped what the host had acknowledged.
    const short = position !== null && replayed < position.end;
    if (short) {
      (h.shortFiles ??= new Set()).add(note.file);
      args.journal.note(() => {
        note.short = true;
      });
      args.onError?.(
        withReason(new Error('A guest file could not be fully rebuilt from the crash copy.'), 'guest-part', note.who)
      );
    } else if (note.short && position && !position.cut) {
      args.journal.note(() => {
        delete note.short;
      });
    }
    const from = position && (short ? { nextIdx: position.nextIdx, end: replayed } : position);
    // The stored state is the digest of every byte up to the journal's
    // position. A file with a hole does not hold those bytes, so the state is
    // not handed over and no digest is claimed for the whole file.
    const resumeFrom = from
      ? { ...from, ...(note.sha256State && !short ? { sha256State: note.sha256State } : {}) }
      : undefined;
    const ref: { current: RTCDataChannel | null } = { current: null };
    const receiver = new ChunkReceiver({
      recordingId: notes.recordingId,
      writer,
      sendControl: (json) => {
        const c = ref.current;
        if (c && c.readyState === 'open') c.send(json);
      },
      ...(resumeFrom ? { resumeFrom } : {}),
      ...(wavHead ? { wavHead } : {}),
      onError: (e) => args.onError?.(ofGuest(e, note.who)),
      ...(args.onWarn ? { onWarn: args.onWarn } : {}),
      journalFile: args.journal.file(note.file),
      // The estimate the crashed session accepted stays the first one, so the
      // guest's report at the stop is read as the later one.
      clockFrom: { guestStartHostMs: note.guestStartHostMs, rttMs: note.rttMs, atMs: note.clockAtMs },
    });

    const ext = note.kind === 'camera' ? 'mp4' : 'wav';
    if (slot === 0 && ext === 'mp4') {
      h.receiver = receiver;
      h.guestWriter = writer;
      h.channelRef = ref;
    } else {
      // ingestFor keeps an entry for every file it opens, the slot-0 WAV
      // included, which the file checks and the health panel read; only files
      // for guests 2+ are extra writers to close.
      h.guestReceivers = new Map(h.guestReceivers ?? []).set(`${key}:${ext}`, { receiver, ref, writer });
      if (slot === 0) {
        h.wavReceiver = receiver;
        h.guestWavWriter = writer;
      } else {
        h.extraWriters = [...(h.extraWriters ?? []), writer];
      }
    }
    // A note without a key belongs to no channel label: only a key the guest
    // really sent may reach its file.
    if (note.key !== undefined) byKey.set(`${key}:${ext}`, { receiver, ref });
  }

  // No share continues a guest screen file from before the reload: the next
  // share takes a new number, so the crashed segment is never written over. The
  // number has to clear both the notes' count and the highest number any note
  // carries, since a share that stopped while its file was opening left none.
  // Whatever name a file carries after `guest`, it counts.
  const screenNotes = notes.files.filter((note) => note.kind === 'screen' && note.file.startsWith('guest'));
  h.guestScreenSegments = Math.max(screenNotes.length, ...screenNotes.map((note) => note.segment ?? 0));

  // The host's own stretches go on after the noted ones, for the same reason: the
  // host can have picked another folder, and a Save puts those into that one.
  const ownScreens = notes.backups.filter((b) => b.kind === 'screen');
  if (ownScreens.length > 0) {
    h.screenSegment = Math.max(...ownScreens.map((b) => Number(/_(\d+)(?:_take\d+)?\.mp4$/.exec(b.file)?.[1] ?? 1)));
  }

  // The host's own files are not journaled, so these notes hold only the
  // pre-crash backups. Each is a first part of the take's host track once its
  // copy is in the folder; until then the track is the files opened below.
  const hostBackups = notes.backups.filter((b) => b.kind === 'camera' || b.kind === 'wav');
  h.hostParts = [];

  const warn = warnOf(args);
  // Best-effort, and before the channels are bound: a host file that will not
  // open costs the take's post-crash host part, never the guests' resumed files.
  try {
    await startResumedHostTracks(h, args, dir, warn);
  } catch {
    warn?.(
      'The host’s own camera and microphone could not be recorded after the resume; the guests’ files are unaffected.',
      'own-tracks'
    );
    noteLost(h, 'The host’s own camera and microphone could not be recorded after the resume.');
  }

  // The pre-crash host part lives only in its backup, and assembling one can be
  // slow or fail: in the background, so it never holds up the resumed take and a
  // missing copy costs only the part before the crash. A part is listed once its
  // copy is in the folder, so the report never names a file that did not arrive.
  const missing = new Set(hostBackups.filter((b) => b.kind === 'camera' && !b.audioOnly));
  if (missing.size > 0) h.hostCameraMissing = true;
  h.hostCopies = Promise.all(
    hostBackups.map((entry) =>
      copyBackupInto(args.journal, dir, entry)
        .then((copied) => {
          if (copied.source === 'failed') return;
          if (missing.delete(entry)) h.hostCameraMissing = missing.size > 0;
          const done = (h.hostCopied ??= new Map()).set(entry.file, {
            bytes: copied.bytes,
            ...(copied.noPicture ? { noPicture: true } : {}),
          });
          // First parts first, in the notes' order, ahead of the files this run opened.
          h.hostParts = [
            ...hostBackups
              .filter((b) => done.has(b.file))
              .map((b) => ({ name: b.file, offsetMs: b.offsetMs ?? 0, kind: b.kind as 'camera' | 'wav' })),
            ...(h.hostParts ?? []).filter((p) => !done.has(p.name)),
          ];
        })
        .catch(() => {})
    )
  );

  for (const { channel, peerId } of args.channels) {
    const kind = recordingChannelKind(channel.label);
    // Only the camera and audio bases can match a note; a returned-backup
    // channel or any other label is left alone.
    const ext =
      kind.base === DATA_CHANNEL_RECORDING_AUDIO ? 'wav' : kind.base === DATA_CHANNEL_RECORDING ? 'mp4' : null;
    if (!ext) continue;
    const key = kind.key ?? peerId;
    const entry = byKey.get(`${key}:${ext}`);
    if (!entry) continue;
    const slot = (h.guestSlots ??= new Map()).get(key);
    if (slot === undefined) continue;
    (h.slotPeerIds ??= new Map()).set(slot, peerId);
    try {
      bindHostChannel(channel, entry.receiver, entry.ref);
    } catch (err) {
      // One channel that will not take the announcement must not lose the
      // whole take: the other guests still get their files and handles.
      args.onError?.(ofGuest(err, h.slotNames?.get(slot)));
    }
  }

  // The screen files from before the reload are put back and listed, so the
  // report has each with its size. After the channels are bound: the guests'
  // live files are picked up first.
  for (const note of screenNotes) {
    h.resumedScreens = [
      ...(h.resumedScreens ?? []),
      await restoreScreenFile(args.journal, dir, note, args.onError),
    ];
  }

  return h;
}

/**
 * Bind the guest's WAV channel, opening `guest-<name>_<id>.wav` on first arrival.
 *
 * Lazy on purpose: the host has already picked a directory, and opening a file
 * inside it needs no further user activation, so nothing is gained by creating
 * the file before we know the guest is actually sending PCM.
 */
export async function bindHostAudioChannel(
  channel: RTCDataChannel,
  h: RecordingHandles,
  peerId: string,
  onError?: (err: unknown) => void,
  name?: string
): Promise<void> {
  // The label's key (if any) is stable across a reconnect; the socket peerId
  // is not (the DO mints a fresh one per socket). Prefer the key so a
  // rebuilt channel lands on the same slot/file it started on.
  const key = recordingChannelKind(channel.label).key ?? peerId;
  // A real key is the guest's 36-character recordingId. A label can carry any
  // text, and the key is held, compared and written into the notes for the
  // whole take, so one of another shape is not a key.
  if (!GUEST_KEY_RE.test(key)) return;
  if (!h.dir || h.filesClosed) return;
  const slot = claimGuestSlot(h, key, peerId, onError, name);
  if (slot === null) return;
  h.slotPeerIds ??= new Map();
  h.slotPeerIds.set(slot, peerId);
  rememberSlotName(h, slot, name);
  const ingest = await ingestFor(h, key, 'wav', onError, name);
  if (!ingest) return;
  bindHostChannel(channel, ingest.receiver, ingest.ref);
}

/**
 * Bind one guest's camera channel to that guest's own MP4.
 *
 * Also covers reconnect rebinding: the receiver survives, so lastIdx and the
 * running digest continue across a replaced channel.
 */
export async function bindHostGuestChannel(
  channel: RTCDataChannel,
  h: RecordingHandles,
  peerId: string,
  onError?: (err: unknown) => void,
  name?: string
): Promise<void> {
  // Same stable-key preference as bindHostAudioChannel — see there.
  const key = recordingChannelKind(channel.label).key ?? peerId;
  // Same bound as bindHostAudioChannel — see there.
  if (!GUEST_KEY_RE.test(key)) return;
  if (!h.dir || h.filesClosed) return;
  const slot = claimGuestSlot(h, key, peerId, onError, name);
  if (slot === null) return;
  h.slotPeerIds ??= new Map();
  h.slotPeerIds.set(slot, peerId);
  rememberSlotName(h, slot, name);
  const ingest = await ingestFor(h, key, 'mp4', onError, name);
  if (!ingest) return;
  bindHostChannel(channel, ingest.receiver, ingest.ref);
  if (ingest.receiver === h.receiver) h.channel = channel;
}

// Bind (or rebind, after reconnect, or bind for the first time when the guest's
// channel arrives after the host already started) a receive channel to the
// host's receiver. Also repoints the control-send target at the new channel.
export function bindHostChannel(
  channel: RTCDataChannel,
  receiver: ChunkReceiver,
  channelRef?: { current: RTCDataChannel | null }
): void {
  channel.binaryType = 'arraybuffer';
  if (channelRef) channelRef.current = channel;
  let written: Promise<void> = Promise.resolve();
  let taken = 0;
  let confirmedBytes = -1;
  channel.onmessage = (ev: MessageEvent) => {
    const mine = ++taken;
    written = Promise.allSettled([written, receiver.handleMessage(ev.data as string | ArrayBuffer)]).then(() => {
      // Behind the newest message only: one commit for a backlog, not one per piece.
      if (mine !== taken || !receiver.receivedFinalized || receiver.bytesWritten === confirmedBytes) return;
      confirmedBytes = receiver.bytesWritten;
      receiver.confirm();
    });
  };
  // A guest asks on its channel's open, which races this bind when the host is
  // still opening the file. Announcing here lets it replay exactly what is
  // missing instead of racing its own query.
  receiver.answerResume();
}

export function startGuestRecording(args: StartGuestArgs): RecordingHandles {
  const mimeType = pickRecordingMime();
  if (!mimeType) throw new UnsupportedCodecError();

  const sender = new ChunkSender({
    recordingId: args.recordingId,
    channel: args.channel,
    ...(args.onError ? { onError: args.onError } : {}),
  });
  const guestRecorder = new ChunkRecorder({
    mimeType,
    stream: args.localStream,
    videoBitsPerSecond: cameraVideoBps(args.localStream.getVideoTracks()[0]),
    onChunk: (c) => sender.sendChunk(c),
    ...(args.onError ? { onError: args.onError } : {}),
  });
  const onWarn = warnOf(args);
  // Same codec as the streamed recorder on purpose: BackupRecorder derives its
  // file extension from the mime, so letting the two diverge would produce a
  // backup whose extension disagrees with its contents.
  const backup = args.backup ?? new BackupRecorder({
    mimeType,
    stream: args.localStream,
    ...(onWarn ? { onWarn } : {}),
  });

  let wavBackup = args.wavBackup;
  if (!wavBackup && isPcmCaptureSupported() && args.localStream.getAudioTracks().length > 0) {
    wavBackup = new BackupRecorder({
      mimeType: 'audio/wav',
      stream: args.micStream ?? args.localStream,
      fileName: 'openmeet-backup-audio',
      ...(onWarn ? { onWarn } : {}),
    });
  }

  // Anchor the guest's recorder start, then run clock-sync so the host learns
  // this start on its own clock (for editor alignment). Fire-and-forget: it
  // sends a recording_meta once a round of pings is answered, and asks until then.
  const guestStartMs = Date.now();
  const clockSync = new ClockSync({
    recordingId: args.recordingId,
    guestStartMs,
    send: (json) => {
      if (args.channel.readyState === 'open') args.channel.send(json);
    },
  });

  // Uncompressed WAV master over its own channel. One channel per file keeps
  // idx/offset, the retransmit buffer and the sha256 digest per-file, so
  // ChunkSender and ChunkReceiver are reused verbatim with no payload tagging.
  let guestPcm: PcmRecorder | undefined;
  let wavSender: ChunkSender | undefined;
  if (args.audioChannel && isPcmCaptureSupported() && args.localStream.getAudioTracks().length > 0) {
    const ac = args.audioChannel;
    wavSender = new ChunkSender({
      recordingId: args.recordingId,
      channel: ac,
      ...(args.onError ? { onError: args.onError } : {}),
    });
    const s2 = wavSender;
    guestPcm = new PcmRecorder({
      stream: args.micStream ?? args.localStream,
      onChunk: (c) => s2.sendChunk(c),
      ...(args.onError ? { onError: args.onError } : {}),
    });
    bindGuestChannel(ac, s2, undefined, args.onHostTakeId);
  }

  bindGuestChannel(args.channel, sender, clockSync, args.onHostTakeId);
  guestRecorder.start();
  guestPcm?.start();
  if (!args.backup) backup.start();
  if (!args.wavBackup) wavBackup?.start();
  void clockSync.run();
  return {
    recordingId: args.recordingId,
    guestRecorder,
    sender,
    backup,
    ...(wavBackup ? { wavBackup } : {}),
    clockSync,
    channel: args.channel,
    ...(guestPcm ? { guestPcm } : {}),
    ...(wavSender ? { wavSender } : {}),
    ...(args.audioChannel ? { wavChannel: args.audioChannel } : {}),
    ...(args.room ? { room: args.room } : {}),
    ...(onWarn ? { onWarn } : {}),
    ...(args.onHostTakeId ? { onHostTakeId: args.onHostTakeId } : {}),
    videoFps: args.localStream.getVideoTracks()[0]?.getSettings?.().frameRate,
    ...(args.localStream.getAudioTracks().length > 0 && args.localStream.getVideoTracks().length === 0
      ? { audioOnly: true }
      : {}),
  };
}

export function bindGuestChannel(
  channel: RTCDataChannel,
  sender: ChunkSender,
  clockSync?: ClockSync,
  onHostTakeId?: (id: string) => void,
  // Asked first when the host says where its file stands. True means the
  // answer was dealt with and the sender is not to replay from it.
  onResumeOffset?: (lastIdx: number) => boolean
): void {
  channel.onmessage = (ev: MessageEvent) => {
    if (typeof ev.data !== 'string') return;
    try {
      const msg = JSON.parse(ev.data) as ChunkAck | ChunkResumeOffset | ClockPong;
      if (msg.type === 'ack') {
        // The host mints its own id for the take, so this is the only place a
        // guest that joined mid-take can learn it. Observed, not authenticated:
        // anything that is not a short string is left to the sender's own ack
        // handling, which ignores the id for correlation.
        if (typeof msg.recordingId === 'string' && msg.recordingId.length <= 64) {
          onHostTakeId?.(msg.recordingId);
        }
        sender.handleControl(msg);
      } else if (msg.type === 'resume_offset') {
        if (onResumeOffset?.(msg.lastIdx)) return;
        // The host's own number, so it can be nonsense or out of range. `resume`
        // rebuilds the whole queue from it, so a bad value would empty it, and
        // an index this sender never put on the wire cannot have been received.
        if (
          Number.isSafeInteger(msg.lastIdx) &&
          msg.lastIdx >= -1 &&
          msg.lastIdx <= sender.lastSentIdx
        ) {
          sender.resume(msg.lastIdx);
          // A rebind held the sender until the host's receiver was bound; this
          // is that answer arriving. A sender that was never held is untouched.
          sender.release();
        }
      } else if (msg.type === 'clock_pong') clockSync?.handlePong(msg);
    } catch { /* ignore */ }
  };
  channel.bufferedAmountLowThreshold = 8 * 1024 * 1024;
  channel.onbufferedamountlow = () => sender.drainQueue();
  // The pings follow the live channel: a reconnect replaces the one the take
  // began on, and a ping sent into a closed channel is never answered.
  clockSync?.sendOn((json) => {
    if (channel.readyState === 'open') channel.send(json);
  });
}

export function requestResume(h: RecordingHandles): void {
  if (h.channel && h.channel.readyState === 'open') {
    h.channel.send(JSON.stringify({ type: 'resume_query', recordingId: h.recordingId }));
  }
}

/**
 * Rebind an existing guest recording to a newly rebuilt PeerConnection.
 *
 * Mirrors the channel creation and open-listener registration of beginGuestRecording.
 * Existing senders retain their queues and retransmit buffers, while new channels
 * trigger a resume_query on open so the host can report the last-received chunk.
 */
export function rebindGuestRecording(h: RecordingHandles, peer: PeerConnection): void {
  // Keyed by the guest's own recordingId, which survives the reconnect (unlike
  // the DO's per-socket peerId) — see bindHostGuestChannel/bindHostAudioChannel.
  if (h.sender) {
    const ch = peer.createRecordingChannel(h.recordingId);
    h.channel = ch;
    ch.addEventListener('open', () => requestResume(h));
    h.sender.rebind(ch);
    h.sender.hold();
    bindGuestChannel(ch, h.sender, h.clockSync, h.onHostTakeId);
  }

  if (h.wavSender) {
    const wch = peer.createRecordingAudioChannel(h.recordingId);
    h.wavChannel = wch;
    wch.addEventListener('open', () => {
      if (wch.readyState === 'open') {
        wch.send(JSON.stringify({ type: 'resume_query', recordingId: h.recordingId }));
      }
    });
    h.wavSender.rebind(wch);
    h.wavSender.hold();
    bindGuestChannel(wch, h.wavSender, undefined, h.onHostTakeId);
  }
}

/**
 * Same as rebindGuestRecording, but waits for the rebuilt connection's first
 * 'connected' before recreating the channels.
 *
 * Chrome never negotiates a DataChannel created before an implicit rollback,
 * and a rebuilt connection can glare on its own first negotiation just like
 * the initial one — so calling rebindGuestRecording immediately on rebuild
 * left the new channels stuck in 'connecting' forever. Re-checks the ref
 * after the wait: it can span an End & save, which clears it, leaving
 * nothing to rebind.
 */
export async function rebindGuestRecordingWhenConnected(
  peer: PeerConnection,
  recordingRef: { current: RecordingHandles | null },
  screenStream?: MediaStream | null,
  onError?: (err: unknown) => void,
  /** The running share is being recorded and sent again. */
  onScreenTaken?: () => void
): Promise<void> {
  // The stretch running now, if any. Its recorder and backup keep going while
  // the connection is rebuilt, so the file the host holds can be continued.
  const running = recordingRef.current?.screenSender;
  // No timeout: a reconnect can take longer than a fresh join, and giving up
  // here would silently stop the guest's stream for the rest of the take.
  await peer.whenConnected(Infinity);
  const h = recordingRef.current;
  if (!h || h.overtaken) return;
  rebindGuestRecording(h, peer);
  if (screenStream && screenStream.getVideoTracks().some((t) => t.readyState === 'live')) {
    if (running && h.screenSender === running && h.screenRecorder && h.screenKey && !running.isAbandoned) {
      // The same key lets the host find the file this stretch was writing; its
      // answer to the query says where to replay from.
      const channel = peer.createRecordingScreenChannel(h.screenKey);
      h.screenChannel = channel;
      channel.addEventListener('open', () => {
        if (channel.readyState === 'open') {
          channel.send(JSON.stringify({ type: 'resume_query', recordingId: h.recordingId }));
        }
      });
      watchShareChannel(h, channel, peer, onError);
      running.rebind(channel);
      running.hold();
      bindGuestChannel(channel, running, undefined, undefined, (lastIdx) => {
        if (h.screenSender === running && !running.isAbandoned) onScreenTaken?.();
        // A host that holds less than it acknowledged is not holding this file:
        // what is still queued would land at offsets past the start of a new
        // one. This stretch ends and the share goes on in a new file. A stretch
        // that has ended, or has given up, has nothing to continue.
        if (
          h.screenSender !== running ||
          running.isAbandoned ||
          !Number.isSafeInteger(lastIdx) ||
          lastIdx >= running.lastAckedIdx
        ) {
          return false;
        }
        running.giveUp();
        void stopScreenRecording(h)
          .then(() => startScreenRecording(h, screenStream, 'guest', peer, onError))
          .catch((e: unknown) => onError?.(e));
        return true;
      });
    } else {
      await stopScreenRecording(h);
      await startScreenRecording(h, screenStream, 'guest', peer, onError);
      if (h.screenRecorder) onScreenTaken?.();
    }
  }
}

/**
 * How long the host waits for the guest's tail after signalling stop.
 *
 * The stop travels host -> DO -> guest, then the guest has to flush its encoder
 * and drain three channels. Closing the writers before that lands truncates the
 * final seconds of the guest's take. Bounded because a guest that crashed must
 * not stop the host from keeping what already reached disk.
 */
export const GUEST_TAIL_TIMEOUT_MS = 45_000;

/**
 * The most the host waits for one guest file, progress or not.
 *
 * An honest guest stops its recorder on `recording-stop` and drains its sender
 * for at most `DRAIN_HARD_CAP_MS` (30 s) before finalizing, so two minutes is
 * far beyond anything an honest guest needs and still bounded: a guest that
 * keeps sending fragments cannot hold the take's files open.
 */
export const GUEST_TAIL_HARD_CAP_MS = 120_000;

/** The most the host keeps of all shares whose files are opening: it comes from other people's browsers. */
const SCREEN_KEPT_MAX_BYTES = 64 * 1024 * 1024;

/** What each kept message counts for beside its length, so that empty ones are not free. */
const SCREEN_KEPT_MESSAGE_BYTES = 1024;

/**
 * How long End & save waits, in all, for files that are still opening: once for guests' camera and WAV files
 * and call copies, once for guests' screen files, once for the side files.
 */
export const SCREEN_OPENING_TIMEOUT_MS = 10_000;

/**
 * How long a finished stretch waits for the host's next word: longer than the host's wait above and one
 * commit (15 s). The whole wait has the host's own limit, `GUEST_TAIL_HARD_CAP_MS`.
 */
const SCREEN_CONFIRM_TIMEOUT_MS = 30_000;

/** How long a guest who leaves waits for the channels to close behind what they still hold. */
const LEAVE_CLOSE_TIMEOUT_MS = 3000;

/** How long a screen-share channel gets to open before we give up on it. */
export const SCREEN_CHANNEL_OPEN_TIMEOUT_MS = 15_000;

// A call copy is the lesser file: its failures are logged and never reach the
// recording error notice, which would sound the problem alert for a take that is fine.
const warnCallCopy = (e: unknown) => console.warn('openMeet: call audio copy', e);

function finishCallCopy(h: RecordingHandles, c: CallCopy): Promise<void> {
  return (c.finished ??= (async () => {
    clearInterval(c.checkpointer);
    await c.opened;
    // No recorder was ever made, so nothing was written.
    if (!c.recorder) {
      if (h.dir) await c.writer.discard(h.dir);
      return;
    }
    // Separate: a stop that throws must not leave the file uncommitted, and a
    // file only reaches disk on close.
    try {
      await c.recorder.stopAndFlush();
    } finally {
      await c.writer.close();
    }
    // Nothing was recorded: leave no empty file behind.
    if (!c.writer.size) await h.dir?.removeEntry?.(c.writer.fileName);
  })().catch((e: unknown) => {
    c.failed = true;
    warnCallCopy(e);
  }).then(async () => {
    if (c.writer.failed && h.dir) c.cutBytes = (await folderFile(h.dir, c.writer.fileName))?.size;
  }));
}

async function openCallCopy(
  h: RecordingHandles,
  dir: FsDirectoryHandle,
  c: CallCopy,
  n: number,
  mimeType: string
): Promise<void> {
  const ext = mimeType.startsWith('audio/mp4') ? 'm4a' : 'webm';
  const nameOf = (k: number) => takeName(`call${k}`, h.recordingId, h.take ?? 1, ext);
  let number: number | null = n;
  if (h.resumed) {
    // The list starts again after a resume, and opening a name replaces the
    // file behind it, so the folder is asked as it is for a screen file. Each
    // number is claimed before it is asked about, so two copies opening
    // together never hold the same one. A fresh take's id is new: it never asks.
    const claim = () => (h.callCopyNumber = (h.callCopyNumber ?? 0) + 1);
    number = await freeNumber(dir, nameOf, claim(), claim);
  }
  if (number === null) throw new Error('no free call copy file name in the folder; this stretch has no copy');
  await c.writer.openIn(dir, nameOf(number));
  // The take ended, the guest left or the track died while the file was opening.
  if (c.finished || c.track.readyState === 'ended') return;
  const recorder = new ChunkRecorder({
    mimeType,
    stream: new MediaStream([c.track]),
    onChunk: (chunk) => {
      c.writer.write(chunk.header.offset, chunk.payload).catch((e: unknown) => {
        c.failed = true;
        warnCallCopy(e);
        // A writer that failed once fails every later write: free the encoder.
        void finishCallCopy(h, c);
      });
    },
    onError: warnCallCopy,
  });
  recorder.start();
  c.recorder = recorder;
  c.startMs = Date.now();
  c.checkpointer = setInterval(() => void c.writer.checkpoint().catch(warnCallCopy), CALL_COPY_CHECKPOINT_MS);
}

/**
 * Keep one call-audio copy running for each of `peers`, and end the copy of
 * anyone who is not among them.
 *
 * The host's own recording of a guest's incoming live audio: call quality, but
 * on the host's disk whatever happens to the guest's own track. One file per
 * stretch of one guest's stream, because a running MediaRecorder cannot change
 * tracks and a rebuilt connection brings a new one. Safe to call as often as
 * the peer list changes; never throws.
 */
export function syncCallCopies(
  h: RecordingHandles,
  peers: { peerId: string; stream: MediaStream | null; name?: string | null }[]
): void {
  try {
    const dir = h.dir;
    // A guest's handles have no folder, so this is also the host-only guard.
    if (!dir || h.callCopiesClosed) return;
    const copies = (h.callCopies ??= []);
    const live = new Set(peers.map((p) => p.stream?.getAudioTracks()[0]));
    // Its guest left, or its stream is gone or was replaced by a rebuilt connection.
    for (const c of copies) if (!live.has(c.track)) void finishCallCopy(h, c);
    for (const p of peers) {
      const track = p.stream?.getAudioTracks()[0];
      // One copy per track, ever: the second ontrack call for a stream and every
      // later change to the peer list end here.
      if (!track || track.readyState === 'ended' || copies.some((c) => c.track === track)) continue;
      // One connection may not spend the take's whole budget: the others'
      // later stretches need files too.
      if (
        copies.filter((c) => c.peerId === p.peerId).length >= CALL_COPY_MAX_PER_PEER ||
        copies.length >= CALL_COPY_MAX_FILES
      ) {
        if (!h.callCopiesCapped) {
          warnCallCopy(new Error('call copy file limit reached; later stretches have no copy'));
        }
        h.callCopiesCapped = true;
        continue;
      }
      const mimeType = pickCallAudioMime();
      if (!mimeType) return;
      const copy: CallCopy = {
        peerId: p.peerId,
        ...(typeof p.name === 'string' && p.name ? { name: p.name } : {}),
        track,
        writer: new FileWriter(),
        opened: Promise.resolve(),
      };
      // Listed before its file opens, so a second call cannot open a second file.
      const n = copies.push(copy);
      copy.opened = openCallCopy(h, dir, copy, n, mimeType).catch(warnCallCopy);
    }
  } catch (e) {
    warnCallCopy(e);
  }
}

/**
 * Every writer this session has open. The last-resort commit paths need all of
 * them: a live recording can hold both WAV masters, one writer per screen-share
 * segment and one per guest 2+, and a FileSystemWritableFileStream only writes
 * through on close(). A call copy is here while it runs and not once it was told
 * to finish: it closes its own file, and listing it again would let its close
 * failure be thrown by endHostRecording.
 */
export function allWriters(h: RecordingHandles): FileWriter[] {
  return [
    h.hostWriter,
    h.guestWriter,
    h.hostWavWriter,
    h.guestWavWriter,
    ...(h.screenWriters ?? []),
    ...(h.extraWriters ?? []),
    ...(h.callCopies ?? []).filter((c) => !c.finished).map((c) => c.writer),
  ].filter((w): w is FileWriter => !!w);
}

/** Close every file of a take that is over. One that fails holds up no other. */
export function closeAllWriters(h: RecordingHandles): Promise<PromiseSettledResult<void>[]> {
  h.filesClosed = true;
  giveUpScreenOpenings(h);
  return Promise.allSettled(allWriters(h).map((w) => w.close()));
}

/**
 * Every receiver that has a live channel behind it, so finalize waits for the
 * tail of each FILE rather than just the camera.
 *
 * One signal used to cover all of them, which was wrong: each file rides its own
 * DataChannel, and separate SCTP streams have no ordering guarantee between
 * them. The WAV's real data size is emitted as the very last chunk on the audio
 * channel, so a `recording-finalized` racing ahead on the camera channel let the
 * host close a WAV still advertising `data size = 0` — a file every editor opens
 * as empty on top of hundreds of MB of good PCM.
 */
function releaseGoneAndListPending(h: RecordingHandles): ChunkReceiver[] {
  const out: ChunkReceiver[] = [];
  // No channel at all: a resume opened the file and its guest never came back.
  const collect = (receiver: ChunkReceiver, channel: RTCDataChannel | null | undefined) => {
    if (!channel || channel.readyState === 'closed') receiver.resolveEarly();
    else out.push(receiver);
  };
  if (h.receiver) collect(h.receiver, h.channelRef?.current);
  for (const entry of h.guestReceivers?.values() ?? []) collect(entry.receiver, entry.ref.current);
  out.push(...liveScreenReceivers(h));
  return out;
}

/**
 * A screen segment is live from its channel's arrival until that channel's
 * close event, so a receiver listed here has a channel that can still deliver.
 */
const liveScreenReceivers = (h: RecordingHandles): ChunkReceiver[] =>
  [...(h.screenLive?.keys() ?? [])].flatMap((n) => h.screenReceivers?.get(n) ?? []);

/**
 * Slot 0's camera file can exist with no guest behind it: a resume reopens it
 * before the guest reconnects. True when the take ended with no guest having
 * sent into it: no camera channel was ever bound, no WAV arrived, and the file
 * holds nothing. The size is asked of the file itself: after a resume it holds
 * what the crash copy replayed, which the receiver's own count does not
 * include.
 */
function guestSlot0Unused(h: RecordingHandles): boolean {
  return (
    !h.channelRef?.current &&
    !h.wavReceiver &&
    (h.receiver?.bytesWritten ?? 0) === 0 &&
    (h.guestWriter?.size ?? 0) === 0
  );
}

/** Take nothing more of a share. The close of its channel is what tells the sharer's page. */
function turnAway(channel: RTCDataChannel): void {
  channel.onmessage = null;
  channel.close();
}

/** Turn away the shares whose files are still opening. */
function giveUpScreenOpenings(h: RecordingHandles): void {
  for (const o of h.screenOpenings ?? []) {
    turnAway(o.channel);
    o.kept = null;
  }
  h.screenOpenings?.clear();
}

const isGone = (channel: RTCDataChannel) => channel.readyState === 'closing' || channel.readyState === 'closed';

/** For the take's report, and for the crash copy: another reload forgets what this page knows. */
export function noteLost(h: RecordingHandles, text: string): void {
  const all = (h.shareLost ??= new Set()).add(text);
  h.journal?.note((n) => {
    n.shareLost = [...all];
  });
}

const SHARE_LOST_TEXT =
  'A screen share was not saved here: the folder did not open its file in time. The sharer may still have it in their own backup.';

/**
 * Tell the host that a share is lost. Not when a later channel for the same share has arrived, whatever came
 * on it, nor when its channel is gone and nothing had come. One whose channel is still open counts although
 * nothing came yet.
 */
function tellNotInTime(h: RecordingHandles, o: ScreenOpening): void {
  const openOrBegun = !isGone(o.channel) || !o.kept || o.kept.some((data) => typeof data !== 'string');
  if (o.replaced || !openOrBegun) return;
  const lost = new Error(SHARE_LOST_TEXT);
  lost.name = 'GuestLimitError';
  o.onError?.(withReason(lost, 'guest-part', o.who));
  noteLost(h, SHARE_LOST_TEXT);
}

/**
 * Wait for the guests' shares that are not among `known`: their files were
 * still opening when the wait for the others began, or they came later. The
 * openings get `SCREEN_OPENING_TIMEOUT_MS` in all, counted from the moment
 * nothing else is awaited, and the ones still not open then are given up.
 * For a guest who opens new shares again and again this can take about 130 s: 120 s for the late shares and
 * the 10 s for the openings on top.
 */
async function lateScreensArrived(h: RecordingHandles, known: ChunkReceiver[]): Promise<void> {
  const until = Date.now() + GUEST_TAIL_HARD_CAP_MS;
  let timeUp = false;
  let limit: Promise<void> | undefined;
  let cancel = () => {};
  for (;;) {
    const late = liveScreenReceivers(h).filter((r) => !known.includes(r));
    const openings = [...(h.screenOpenings ?? [])];
    if (late.length && Date.now() < until) {
      known.push(...late);
      await Promise.all(late.map((r) => r.whenFinalized(GUEST_TAIL_TIMEOUT_MS, until - Date.now())));
    } else if (openings.length && !timeUp) {
      limit ??= new Promise((resolve) => {
        cancel = afterRunningTime(SCREEN_OPENING_TIMEOUT_MS, () => {
          timeUp = true;
          resolve();
        });
      });
      await Promise.race([limit, ...openings.map((o) => o.over)]);
    } else {
      break;
    }
  }
  cancel();
  h.screenOpenings?.forEach((o) => tellNotInTime(h, o));
  giveUpScreenOpenings(h);
}

/** The name to show for the guest behind a `<key>:<ext>` entry, as `guestReceivers` and `guestOpenings` have them. */
function guestNameForKey(
  h: RecordingHandles,
  key: string,
  getPeerName?: (peerId: string) => string | undefined
): string {
  const slot = h.guestSlots?.get(key.replace(/:(mp4|wav)$/, ''));
  if (slot === undefined) return 'Guest';
  // Slots are keyed by the channel-label key (the guest's recordingId), not a
  // peerId, so the name comes through slotPeerIds.
  const peerId = h.slotPeerIds?.get(slot);
  return (
    (peerId ? getPeerName?.(peerId) : undefined) ||
    h.slotNames?.get(slot) ||
    (slot === 0 ? 'Guest' : `Guest ${slot + 1}`)
  );
}

export async function endHostRecording(
  h: RecordingHandles,
  opts?: {
    onProgress?: (pendingGuests: string[]) => void;
    getPeerName?: (peerId: string) => string | undefined;
    /** Called once when everything that records the host has handed over its last piece; the guests' files can still be on their way. */
    onCaptured?: () => void;
  }
): Promise<{ backup: Blob | null; wavBackup?: Blob | null }> {
  // Copies for streams that arrive from here on would never be closed.
  h.callCopiesClosed = true;
  // Begun before the screen stop, so a failure there cannot leave them running.
  const callCopies = Promise.all((h.callCopies ?? []).map((c) => finishCallCopy(h, c)));
  let resolveScreenFlushed!: () => void;
  const screenFlushed = new Promise<void>((resolve) => (resolveScreenFlushed = resolve));
  // Everything that records the host is told to stop in one turn, before
  // anything waits: neither the close of the screen's file nor the guests'
  // tails (45s without progress per file, two minutes in all) keep it recording.
  const stops = [
    stopScreenRecording(h, resolveScreenFlushed),
    h.hostRecorder?.stopAndFlush(),
    h.hostPcm?.stopAndFlush(),
    h.backup ? h.backup.stop() : null,
    h.wavBackup ? h.wavBackup.stop() : null,
  ] as const;
  // A callback that throws must not fail the save.
  if (opts?.onCaptured) void Promise.allSettled([stops[1], stops[2], screenFlushed, h.backup?.whenFlushed(), h.wavBackup?.whenFlushed()]).then(opts.onCaptured).catch(() => {});
  // Settled first: the caller closes every file on a failure, and that must not cut off the last piece of another one.
  await Promise.allSettled(stops);
  const [, , , backup, wavBackup] = await Promise.all(stops);

  // A guest file still opening gets its writer and receiver only when the open
  // settles; collecting before that would leave it unclosed and unwaited. A
  // folder that does not answer must not hold the save, so the call copies and
  // these files get one limit. Whose file is missing is worked out at the end;
  // a call copy that is late removes itself.
  const timeUp = await Promise.race([
    Promise.allSettled([callCopies, ...(h.guestOpenings?.values() ?? [])]).then(() => false),
    new Promise<true>((r) => afterRunningTime(SCREEN_OPENING_TIMEOUT_MS, () => r(true))),
  ]);
  const lateKeys = timeUp ? [...(h.guestOpenings?.keys() ?? [])] : [];

  const pReceivers = releaseGoneAndListPending(h);
  const liveScreens = liveScreenReceivers(h);

  const peerId0 = h.slotPeerIds?.get(0);
  const name0 = (peerId0 ? opts?.getPeerName?.(peerId0) : undefined) || h.slotNames?.get(0) || 'Guest';

  const receiverGuestMap = new Map<ChunkReceiver, string>();
  if (h.receiver) receiverGuestMap.set(h.receiver, name0);
  if (h.wavReceiver) receiverGuestMap.set(h.wavReceiver, name0);

  for (const [key, entry] of h.guestReceivers?.entries() ?? []) {
    receiverGuestMap.set(entry.receiver, guestNameForKey(h, key, opts?.getPeerName));
  }
  for (const [segment, peerId] of h.screenLive?.entries() ?? []) {
    const r = h.screenReceivers?.get(segment);
    if (!r) continue;
    receiverGuestMap.set(
      r,
      (peerId ? opts?.getPeerName?.(peerId) : undefined) ||
        (peerId ? slotNameForPeer(h, peerId) : undefined) ||
        'Guest'
    );
  }

  const pendingCounts = new Map<string, number>();
  for (const r of pReceivers) {
    const gName = receiverGuestMap.get(r) || 'Guest';
    pendingCounts.set(gName, (pendingCounts.get(gName) ?? 0) + 1);
  }

  const reportProgress = () => {
    opts?.onProgress?.(Array.from(pendingCounts.keys()));
  };

  reportProgress();

  // Wait per file, in parallel, for the finish message of every file whose
  // channel can still deliver, guest screen segments included: a writer closed
  // before its file's finish message arrives reads as incomplete. A segment
  // whose channel already closed is not here, its writer is closed by that
  // event.
  await Promise.all(
    pReceivers.map(async (r) => {
      await r.whenFinalized(GUEST_TAIL_TIMEOUT_MS, GUEST_TAIL_HARD_CAP_MS);
      const gName = receiverGuestMap.get(r) || 'Guest';
      const count = (pendingCounts.get(gName) ?? 1) - 1;
      if (count <= 0) {
        pendingCounts.delete(gName);
      } else {
        pendingCounts.set(gName, count);
      }
      reportProgress();
    })
  );

  h.receiver?.flushAck();
  h.wavReceiver?.flushAck();
  for (const entry of h.guestReceivers?.values() ?? []) entry.receiver.flushAck();

  const patchReceiverWav = async (receiver?: ChunkReceiver, writer?: FileWriter) => {
    if (!receiver || !writer) return;
    if (receiver.receivedFinalHeader) return;
    // A file reopened after a reload holds more than this receiver saw: the
    // folder's own bytes were carried into it. The header declares the file.
    const total = Math.max(receiver.lastOffsetValue ?? 0, receiver.bytesWritten, writer.size ?? 0);
    // A file whose first bytes never reached this host has no header to mend.
    const header = receiver.wavHead && resizeWavHeader(receiver.wavHead, total);
    if (header) {
      try {
        await writer.write(0, header);
      } catch {
        // Writer may be closed or failing
      }
    }
  };

  await lateScreensArrived(h, liveScreens);

  // After that wait: a WAV that opened during it needs its header mended too.
  await patchReceiverWav(h.wavReceiver, h.guestWavWriter);
  for (const [key, entry] of h.guestReceivers?.entries() ?? []) {
    if (key.endsWith(':wav') || entry.writer?.fileName?.endsWith('.wav')) {
      await patchReceiverWav(entry.receiver, entry.writer);
    }
  }
  for (const [r, tell] of h.screenReplays ?? []) {
    if (r.bytesWritten > 0 || r.isAbandoned) continue;
    const lost = new Error('A screen share was not saved here: it did not arrive in time. The sharer may still have it in their own backup.');
    lost.name = 'GuestLimitError';
    tell?.(withReason(lost, 'guest-part', h.screenSharersByFile?.get(r.fileName)));
    noteLost(h, lost.message);
  }
  // After that wait as well: a file can have opened late and come whole, or have begun to open only since.
  const cameWhole = (key: string) => {
    // The camera of slot 0 is not in `guestReceivers`.
    const slot0Camera = key.endsWith(':mp4') && h.guestSlots?.get(key.slice(0, -4)) === 0 ? h.receiver : undefined;
    return (h.guestReceivers?.get(key)?.receiver ?? slot0Camera)?.receivedFinalized;
  };
  const late = [...lateKeys, ...(h.guestOpenings?.keys() ?? [])].filter((key) => !cameWhole(key));
  if (late.length) {
    const names = [...new Set(late.map((key) => guestNameForKey(h, key, opts?.getPeerName)))];
    // The page shows one message at a time, and this one takes the place of the one about the share.
    h.onWarn?.(
      [...(h.shareLost ?? []), lateFilesText(names)].join(' '),
      'guest-part',
      names.length === 1 ? names[0] : names
    );
  }

  // A screen file that never finished within the limits is ended early, as the
  // close of its channel would mark it. An empty file that close already
  // removed is not listed.
  for (const r of liveScreenReceivers(h)) {
    if (r.allArrived) continue;
    if (!h.screenWriters?.some((w) => w.fileName === r.fileName)) continue;
    (h.screenEndedEarlyByFile ??= new Set()).add(r.fileName);
  }

  // Every writer gets its close even when one fails: a writer errored by a full
  // disk rejects close(), and closing in series skipped committing every guest
  // and screen file after it. The first failure still surfaces.
  const closed = await closeAllWriters(h);
  const failed = closed.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;

  // Nobody sent into slot 0: its file is empty, so it is neither kept nor listed.
  if (h.guestWriter && h.dir?.removeEntry && guestSlot0Unused(h)) {
    try {
      await h.dir.removeEntry(h.guestWriter.fileName);
      // Gone from the folder, so gone from everything that walks the take's files.
      delete h.guestWriter;
    } catch {
      // The empty file stays in the folder; it is still left out of the report.
    }
  }
  return { backup, wavBackup };
}

/** Marks the Backup of a file the host has acknowledged to the last fragment. It runs beside the stop and never holds it up. */
async function noteDelivery(
  sender: ChunkSender | undefined,
  backup: BackupRecorder | undefined
): Promise<void> {
  if (!sender || !backup || !(sender.lastSentIdx >= 0)) return;
  const until = Date.now() + GUEST_TAIL_HARD_CAP_MS;
  while (sender.lastAckedIdx < sender.lastSentIdx) {
    if (sender.isAbandoned || Date.now() > until) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  // A short take can end before the browser's storage has opened.
  await backup.whenOpen();
  if (backup.dirName) await markDelivered(backup.dirName);
}

export async function endGuestRecording(
  h: RecordingHandles,
  onCaptured?: () => void
): Promise<{
  drained: boolean;
  backup: Blob | null;
  wavBackup?: Blob | null;
  /** The files that all left this device and whose last piece the host has not confirmed yet; `all` says whether it did. */
  unconfirmed?: { file: 'camera' | 'wav'; all: Promise<boolean> }[];
}> {
  // The recording is over for this guest, so its clock sync stops asking.
  h.clockSync?.stop();
  let resolveScreenFlushed!: () => void;
  const screenFlushed = new Promise<void>((resolve) => (resolveScreenFlushed = resolve));
  // Everything that records this person is told to stop before anything here
  // waits: a shared screen that cannot be sent, or a recorder that never
  // answers, must not keep the others recording after the take has ended.
  const screenStopped = stopScreenRecording(h, resolveScreenFlushed);
  const camFlushed = h.guestRecorder?.stopAndFlush() ?? Promise.resolve();
  const wavFlushed = h.guestPcm?.stopAndFlush() ?? Promise.resolve();
  // Settled, not awaited, so a backup that fails to stop is still reported only
  // after the host was told the file is final.
  const stopped = Promise.allSettled([
    h.backup ? h.backup.stop() : Promise.resolve(null),
    h.wavBackup ? h.wavBackup.stop() : Promise.resolve(null),
    screenStopped,
  ]);
  // A callback that throws must not hide a Backup error or keep the take from ending.
  if (onCaptured) void Promise.allSettled([camFlushed, wavFlushed, screenFlushed, h.backup?.whenFlushed(), h.wavBackup?.whenFlushed()]).then(onCaptured).catch(() => {});
  // Each file goes its own way to its finish message: the host waits per file,
  // and gives up one that says nothing for 45 s, so a slow camera must not hold
  // back the word on a WAV that is whole.
  // Same reason as the host path: drain() must not start until the last chunk
  // has actually been handed to the sender, or the tail is silently dropped.
  // For the WAV that is the final PCM batch AND the rewritten header.
  // A Backup with no sender is a channel that never opened: none of that file reached the host.
  const finishMain = (async () => {
    await camFlushed;
    const drained = h.sender ? await h.sender.drain() : !h.backup;
    // One more clock estimate, taken once the camera channel is empty. Skipped
    // when that channel is closed or still holds data: the round would only run
    // out its three seconds before the host is told the file is final.
    if (drained && h.channel?.readyState === 'open') await h.clockSync?.again();
    const sha256 = (await h.sender?.digestHex()) ?? '';
    if (!h.sender?.isAbandoned) {
      finalizeChannel(h.channel, h.recordingId, h.sender?.lastAckedIdx ?? 0, sha256, h.videoFps, h.audioOnly, h.sender);
      if (drained && !h.hostMissesStart && !h.guestRecorder?.failed && h.channel?.readyState === 'open') void noteDelivery(h.sender, h.backup);
    }
    return drained;
  })();
  const finishWav = (async () => {
    await wavFlushed;
    const wavDrained = h.wavSender ? await h.wavSender.drain() : !h.wavBackup;
    if (!h.wavSender?.isAbandoned) {
      finalizeChannel(
        h.wavChannel,
        h.recordingId,
        h.wavSender?.lastAckedIdx ?? 0,
        (await h.wavSender?.digestHex()) ?? '',
        undefined,
        undefined,
        h.wavSender
      );
      if (wavDrained && !h.hostMissesStart && !h.guestPcm?.failed && h.wavChannel?.readyState === 'open') void noteDelivery(h.wavSender, h.wavBackup);
    }
    return wavDrained;
  })();
  const [drained, wavDrained] = await Promise.all([finishMain, finishWav]);
  const [backup, wavBackup, screen] = await stopped;
  if (backup.status === 'rejected') throw backup.reason;
  if (wavBackup.status === 'rejected') throw wavBackup.reason;
  if (screen.status === 'rejected') throw screen.reason;
  // Asked last, and not awaited: the word on most files has come by now, and a missing one must not keep the take from ending.
  // Also of a sender that was stopped after it had drained: what the host did not confirm by then is not at the host.
  const unconfirmed = ([
    ['camera', drained, h.sender, h.channel],
    ['wav', wavDrained, h.wavSender, h.wavChannel],
  ] as const).flatMap(([file, left, sender, channel]) =>
    left && channel && sender && sender.lastAckedIdx < sender.lastSentIdx
      ? [{ file, all: hostHasAll(sender, channel) }]
      : []
  );
  return {
    // Without its start it is not all there, whatever was sent since.
    drained: drained && wavDrained && !h.hostMissesStart,
    backup: backup.value,
    wavBackup: wavBackup.value,
    ...(unconfirmed.length ? { unconfirmed } : {}),
  };
}

/**
 * Tells the host that nothing comes on this channel, or its save waits 45 s.
 * The sender says it again when the host asks where to continue, because a
 * message sent before the host listens is lost.
 */
export function giveUpGuestChannel(recordingId: string, channel: RTCDataChannel): void {
  const sender = new ChunkSender({ recordingId, channel });
  bindGuestChannel(channel, sender);
  sender.defer();
}

/**
 * Tell the host this channel's file is complete, and hand over its digest. A sender that still keeps pieces
 * back, as after a reconnect until the host answers, says it itself behind the last of them.
 */
function finalizeChannel(
  channel: RTCDataChannel | undefined,
  recordingId: string,
  totalBytes: number,
  sha256: string,
  frameRate?: number,
  audioOnly?: boolean,
  sender?: ChunkSender
): void {
  const lastIdx = sender?.lastIdx;
  const json = JSON.stringify({
    type: 'recording-finalized',
    recordingId,
    totalBytes,
    sha256,
    ...(frameRate ? { frameRate } : {}),
    ...(audioOnly ? { audioOnly: true } : {}),
    ...(Number.isSafeInteger(lastIdx) && lastIdx! >= 0 ? { lastIdx } : {}),
  });
  if (sender) sender.finishMessage = json;
  if (sender?.hasQueuedChunks) {
    sender.finishDue = true;
    return;
  }
  if (channel?.readyState !== 'open') return;
  try {
    channel.send(json);
  } catch {
    // The host bounds its own wait, so a channel that died here costs it the
    // timeout rather than hanging finalize on this side.
  }
}

/**
 * Stop streaming this guest's take to the host: the person chose to send it
 * after the take. The backups go on recording and hold all of it. Refused,
 * and the take goes on being streamed, when the camera backup is not kept
 * on disk: a copy held in memory has no name to be returned under. For the
 * same reason the WAV and the running screen stretch are each kept back
 * only when their own backup is on disk; one that is not goes on being
 * streamed, which is its only way to the host.
 */
export function deferGuestStreams(h: RecordingHandles): boolean {
  if (!h.backup?.dirName) return false;
  h.deferred = true;
  h.sender?.defer();
  if (h.wavBackup?.dirName) h.wavSender?.defer();
  if (h.screenBackup?.dirName) h.screenSender?.defer();
  return true;
}

export function rolePicker(role: Role | null): 'host' | 'guest' {
  return role === 'guest' ? 'guest' : 'host';
}

/** The host closed the channel of a share that still records here. */
export class ShareTurnedAwayError extends Error {
  constructor() {
    super('The host takes nothing more of this share.');
    this.name = 'ShareTurnedAwayError';
  }
}

/** How long after a share's channel closed its connection is asked whether it lives on. */
const CHANNEL_CLOSE_SETTLE_MS = 500;

/**
 * Report a running share whose channel the host closed: its file does not go on. Its recorder and its Backup do.
 * The channels of a connection that ends close first, while it still reads as connected, so it is asked a moment
 * later, and its SCTP transport is, because `connectionState` stays `connected` for some seconds more.
 */
function watchShareChannel(
  h: RecordingHandles,
  channel: RTCDataChannel,
  peer: { rawConnection?: RTCPeerConnection | null },
  onError?: (err: unknown) => void
): void {
  channel.addEventListener('close', () =>
    setTimeout(() => {
      // This page's own closing: the share ended, or it goes on over a newer channel.
      if (!h.screenRecorder || h.screenChannel !== channel || h.screenSender?.isAbandoned) return;
      if (peer.rawConnection?.sctp?.state === 'connected') onError?.(new ShareTurnedAwayError());
    }, CHANNEL_CLOSE_SETTLE_MS)
  );
}

/**
 * Begin recording a screen-share stretch.
 *
 * The screen is captured at its native resolution — text is the payload, so
 * downscaling defeats the purpose — and rides the `recording-screen` channel so
 * its chunks never interleave with the camera's on the guest side.
 *
 * Safe to call when not recording, when the take is ending, or when a screen
 * recording is already running: all are no-ops.
 */
export async function startScreenRecording(
  h: RecordingHandles,
  screen: MediaStream,
  role: 'host' | 'guest',
  peer: {
    createRecordingScreenChannel: (key?: string) => RTCDataChannel;
    rawConnection?: RTCPeerConnection | null;
  } | null,
  onError?: (err: unknown) => void,
  sharerName?: string
): Promise<void> {
  if (h.screenRecorder || h.ending) return;
  const mimeType = pickRecordingMime();
  if (!mimeType) return; // no encoder here; camera recording is unaffected
  if (role === 'host' && !h.dir) return;
  if (role === 'guest' && !peer) return;
  const track = screen.getVideoTracks()[0];
  if (!track || track.readyState === 'ended') return;

  let segment = (h.screenSegment ?? 0) + 1;
  h.screenSegment = segment;

  const rollback = () => {
    // A later share has claimed a higher number: going back would open its file again.
    if (h.screenSegment !== segment) return;
    if (segment > 1) {
      h.screenSegment = segment - 1;
    } else {
      delete h.screenSegment;
    }
  };

  const videoBitsPerSecond = presetForTrack(track).videoBps;
  const screenBackup = new BackupRecorder({
    mimeType,
    fileName: 'openmeet-backup-screen',
    ...(h.room ? { room: h.room } : {}),
    ...(h.onWarn ? { onWarn: h.onWarn } : {}),
  });

  if (role === 'host') {
    if (!h.dir) return;
    if (h.resumed) {
      // The counter starts again after a resume, so the first share would open
      // the number the crashed tab left in the folder. Step past every name
      // already there; a fresh take's id is new, so it never probes. Each number
      // is claimed before it is asked about, so two shares never get the same one.
      const claim = () => (h.screenSegment = (h.screenSegment ?? 0) + 1);
      const free = await freeNumber(
        h.dir,
        (n) => screenFileName('host', h.recordingId, n, h.take ?? 1, h.hostName),
        segment,
        claim
      );
      if (free === null) {
        // No name the folder was asked about is free, and an unasked one could
        // be a file from before the crash.
        rollback();
        refuseScreenSegment(h, 'host', onError);
        return;
      }
      segment = free;
    }
    const writer = new FileWriter();
    await writer.openIn(h.dir, screenFileName('host', h.recordingId, segment, h.take ?? 1, h.hostName));
    if (h.ending || screen.getVideoTracks()[0]?.readyState === 'ended') {
      // A removal that fails must not hide that the start ended.
      await writer.discard(h.dir).catch(() => {});
      rollback();
      return;
    }
    const rec = new ChunkRecorder({
      mimeType,
      stream: screen,
      videoBitsPerSecond,
      onChunk: (c) => {
        screenBackup.writeChunk(c.payload);
        writer.write(c.header.offset, c.payload).catch((e) => onError?.(e));
      },
      ...(onError ? { onError } : {}),
    });
    try {
      rec.start();
      screenBackup.start();
      h.screenBackup = screenBackup;
      h.screenWriters = [...(h.screenWriters ?? []), writer];
      (h.screenStartsByFile ??= new Map()).set(writer.fileName, Date.now());
      if (sharerName) {
        (h.screenSharersByFile ??= new Map()).set(writer.fileName, sharerName);
      }
      h.screenWriter = writer;
      h.screenRecorder = rec;
      (h.screenRecorders ??= []).push(rec);
      recordBackup(h, screenBackup, 'screen', writer.fileName, Math.max(0, Date.now() - (h.hostStartMs ?? Date.now())));
    } catch (e) {
      // Its own failure must not hide the reason.
      await screenBackup.stop().catch(() => {});
      await writer.close().catch(() => {});
      rollback();
      throw e;
    }
  } else {
    if (!peer) return;
    // One channel per segment: each carries exactly one file, so idx/offset and
    // the retransmit buffer reset naturally instead of needing a segment tag.
    // The key names this stretch to the host for as long as it runs, so a
    // channel rebuilt after a reconnect continues the same file.
    const key = crypto.randomUUID();
    const channel = peer.createRecordingScreenChannel(key);
    h.screenKey = key;
    h.screenChannel = channel;
    const letGo = () => {
      try { channel.close(); } catch { /* already gone */ }
      // Another share can have started during a wait here: the fields are its own then.
      if (h.screenChannel !== channel) return;
      h.screenChannel = undefined;
      h.screenKey = undefined;
      rollback();
    };
    // Bounded. Unbounded, a channel whose SCTP negotiation stalled never
    // settled — and this is awaited from beginGuestRecording, so the guest sat
    // in the call with no recording, no phase change and no error: the catch
    // could never run either.
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), SCREEN_CHANNEL_OPEN_TIMEOUT_MS);
      channel.addEventListener(
        'open',
        () => {
          clearTimeout(timer);
          resolve(true);
        },
        { once: true }
      );
      if (channel.readyState === 'open') {
        clearTimeout(timer);
        resolve(true);
      }
    });
    // A newer start took over during the wait, also when that share has ended since.
    if (h.screenKey !== key) {
      letGo();
      return;
    }
    if (!opened && !h.ending) {
      h.screenMissed = true;
      onError?.(
        withReason(new Error('The screen-recording channel did not open; the screen is not being recorded.'), 'own-screen')
      );
    }
    if (!opened || h.ending || screen.getVideoTracks()[0]?.readyState === 'ended') {
      letGo();
      return;
    }
    const sender = new ChunkSender({
      recordingId: h.recordingId,
      channel,
      ...(onError ? { onError } : {}),
    });
    h.screenSender = sender;
    bindGuestChannel(channel, sender);
    const rec = new ChunkRecorder({
      mimeType,
      stream: screen,
      videoBitsPerSecond,
      onChunk: (c) => {
        screenBackup.writeChunk(c.payload);
        sender.sendChunk(c);
      },
      ...(onError ? { onError } : {}),
    });
    try {
      rec.start();
      screenBackup.start();
      h.screenBackup = screenBackup;
      h.screenRecorder = rec;
      watchShareChannel(h, channel, peer, onError);
      // The take is being sent after it ends, and so is this stretch of it,
      // once its own backup is known to be on disk: one held in memory
      // cannot be sent afterwards, so that stretch is streamed. Not awaited:
      // storage that never answers must not hold up the share.
      if (h.deferred) {
        void screenBackup.whenOpen().then(() => {
          // A stretch that has begun to finish is told as finished, not kept back.
          if (screenBackup.dirName && h.screenRecorder === rec) sender.defer();
        });
      }
    } catch (e) {
      h.screenMissed = true;
      letGo();
      h.screenSender = undefined;
      await screenBackup.stop();
      onError?.(e);
    }
  }
}

/**
 * End the current screen-share stretch, flushing its tail. No-op if inactive.
 * On a guest's page the wait for the host's word goes on by itself after that:
 * it keeps the channel open, and the stretch stays in `screenUnsent` until the
 * word has come.
 */
export async function stopScreenRecording(h: RecordingHandles, onFlushed?: () => void): Promise<void> {
  const rec = h.screenRecorder;
  const sb = h.screenBackup;
  if (!rec && !sb) {
    onFlushed?.();
    return;
  }
  // This stretch's own: another share can start, and fill the fields, during any wait below.
  const { screenSender: sender, screenChannel: channel, screenWriter: writer } = h;
  h.screenRecorder = undefined;
  h.screenBackup = undefined;
  // Noted before anything is waited for: the take can end while this stretch is still being sent.
  if (sb) (h.screenUnsent ??= new Set()).add(sb);
  const flushed = (rec?.stopAndFlush() ?? Promise.resolve()).finally(() => onFlushed?.());
  let backupStopped: Promise<Blob | null> | undefined;
  if (sb) {
    // The recorder feeds the Backup, so it stops once the last piece is in, not
    // after the send. A failure is reported at the end.
    const stopBackup = () => sb.stop();
    backupStopped = flushed.then(stopBackup, stopBackup);
    (h.screenStops ??= new Map()).set(sb, backupStopped);
    // Listed at once: the file can be offered while the stretch is still being sent.
    backupStopped.then(() => (h.screenBackups = [...(h.screenBackups ?? []), sb]), () => {});
  }
  await flushed;
  let arrived: Promise<boolean> | undefined;
  if (sender && channel?.readyState === 'open') {
    await sender.drain();
    if (!sender.isAbandoned && !sender.hasQueuedChunks) {
      const sha256 = (await sender.digestHex()) ?? '';
      finalizeChannel(channel, h.recordingId, sender.lastAckedIdx ?? 0, sha256, undefined, undefined, sender);
      arrived = hostHasAll(sender, channel);
    }
  }
  await writer?.close();
  if (h.screenWriter === writer) h.screenWriter = undefined;
  if (h.screenSender === sender) h.screenSender = undefined;
  if (h.screenChannel === channel) {
    h.screenChannel = undefined;
    h.screenKey = undefined;
  }
  const letGo = () => {
    try { channel?.close(); } catch { /* already gone */ }
  };
  if (arrived && channel) {
    const confirming = (h.screenConfirming ??= new Set()).add(channel);
    void arrived.then((all) => {
      confirming.delete(channel);
      letGo();
      if (!all || !sb) return;
      if (!rec?.failed) void noteDelivery(sender, sb);
      h.screenUnsent?.delete(sb);
      h.onScreenArrived?.();
    });
  } else {
    letGo();
  }
  await backupStopped;
}

/**
 * For a guest who leaves: close the channels the take went out on, and wait for that, 3 s at most. A channel
 * closes behind what it still holds, while a connection that closes takes the last pieces and the finish
 * messages with it.
 */
export async function closeSentChannels(h: RecordingHandles): Promise<void> {
  const open = [h.channel, h.wavChannel, ...(h.screenConfirming ?? [])].filter((c) => c?.readyState === 'open');
  let cancel = () => {};
  await Promise.race([
    Promise.all(
      open.map(
        (c) =>
          new Promise<void>((resolve) => {
            c!.addEventListener('close', () => resolve(), { once: true });
            c!.close();
          })
      )
    ),
    new Promise<void>((resolve) => (cancel = afterRunningTime(LEAVE_CLOSE_TIMEOUT_MS, resolve))),
  ]);
  cancel();
}

/** True once the host has confirmed the last piece; false when it can no longer do so, or takes too long. */
async function hostHasAll(sender: ChunkSender, channel: RTCDataChannel): Promise<boolean> {
  const confirmed = () => sender.lastAckedIdx >= sender.lastSentIdx;
  let timeUp = false;
  let lastAcked = sender.lastAckedIdx;
  let cancelIdle = afterRunningTime(SCREEN_CONFIRM_TIMEOUT_MS, () => (timeUp = true));
  const cancelCap = afterRunningTime(GUEST_TAIL_HARD_CAP_MS, () => (timeUp = true));
  while (!confirmed() && !timeUp && !sender.isAbandoned && channel.readyState === 'open') {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (sender.lastAckedIdx > lastAcked) {
      lastAcked = sender.lastAckedIdx;
      cancelIdle();
      cancelIdle = afterRunningTime(SCREEN_CONFIRM_TIMEOUT_MS, () => (timeUp = true));
    }
  }
  cancelIdle();
  cancelCap();
  return confirmed();
}

/**
 * Host side: a guest screen segment arrived. Each segment opens its own file,
 * numbered to match the guest's, so repeated shares don't overwrite each other.
 */
export async function bindHostScreenChannel(
  channel: RTCDataChannel,
  h: RecordingHandles,
  onError?: (err: unknown) => void,
  sharerPeerIdOrName?: string,
  sharerName?: string
): Promise<void> {
  channel.binaryType = 'arraybuffer';
  if (!h.dir || h.filesClosed) {
    turnAway(channel);
    return;
  }
  // The sharer's own page chose the key. One of another shape is no key.
  const label: unknown = channel.label;
  const labelKey = typeof label === 'string' ? recordingChannelKind(label).key : undefined;
  const key = labelKey !== undefined && GUEST_KEY_RE.test(labelKey) ? labelKey : undefined;
  const held = key !== undefined ? h.screenByKey?.get(key) : undefined;
  if (held) {
    // The sharer's connection was rebuilt: its file goes on from where it ends.
    followScreenChannel(h, held, channel, sharerPeerIdOrName, onError);
    held.receiver.answerResume();
    return;
  }
  const openings = (h.screenOpenings ??= new Set());
  if (key !== undefined) for (const o of openings) if (o.key === key) o.replaced = true;
  const opening: ScreenOpening = { channel, key, atMs: Date.now(), kept: [], bytes: 0, over: Promise.resolve(), onError };
  openings.add(opening);
  channel.onmessage = (ev: MessageEvent) => keepUntilOpen(h, openings, opening, ev.data as string | ArrayBuffer);
  const opened = openScreenSegment(h, h.dir, opening, sharerPeerIdOrName, sharerName)
    .catch((e: unknown) => {
      // Given up before its file was refused: that is reported there, or not at all.
      if (!openings.has(opening)) return false;
      throw e;
    })
    .finally(() => openings.delete(opening));
  opening.over = opened.then(
    (taken) => { if (!taken) turnAway(channel); },
    () => turnAway(channel)
  );
  await opened;
}

/** Keep one message of a share whose file is not open yet, within the limit for all of them. */
function keepUntilOpen(
  h: RecordingHandles,
  openings: Set<ScreenOpening>,
  o: ScreenOpening,
  data: string | ArrayBuffer
): void {
  // Answered now, because the sharer's page sends nothing before it knows where to go on.
  // Not kept: a second answer, once the file is open, would bring everything twice.
  if (o.kept && typeof data === 'string' && data.includes('"type":"resume_query"')) {
    const nothingYet: ChunkResumeOffset = { type: 'resume_offset', recordingId: h.recordingId, lastByte: 0, lastIdx: -1 };
    if (o.channel.readyState === 'open') o.channel.send(JSON.stringify(nothingYet));
    return;
  }
  const bytes = SCREEN_KEPT_MESSAGE_BYTES + (typeof data === 'string' ? 2 * data.length : data.byteLength);
  let held = bytes;
  for (const other of openings) held += other.bytes;
  if (o.kept && held <= SCREEN_KEPT_MAX_BYTES) {
    o.kept.push(data);
    o.bytes += bytes;
    return;
  }
  // For good: one that started again would have a hole in the middle. What was kept is of no use either,
  // because the sharer sends everything again once the file is open.
  o.kept = null;
  o.bytes = 0;
  if (typeof data === 'string' && /"type":"(recording-finalized|stream-abandoned)"/.test(data)) o.missed = true;
}

/** Open the file of a guest's share and feed it. False when the share gets none. */
async function openScreenSegment(
  h: RecordingHandles,
  dir: FsDirectoryHandle,
  opening: ScreenOpening,
  sharerPeerIdOrName: string | undefined,
  sharerName: string | undefined
): Promise<boolean> {
  const { channel, onError } = opening;
  // The name is in the file's name, and it is what a recovered report shows.
  // The peer id means nothing to the host once the tab that knew it is gone, so
  // it is never stored.
  const who = (
    (typeof sharerName === 'string' ? sanitizeText(sharerName).trim() : '') ||
    (sharerPeerIdOrName ? slotNameForPeer(h, sharerPeerIdOrName) : undefined) ||
    ''
  ).slice(0, 200);
  opening.who = who;
  // A number is claimed before anything is awaited, so two shares arriving
  // together never hold the same one.
  const claim = () =>
    (h.guestScreenSegments = Math.max(h.guestScreenSegments ?? 0, h.screenReceivers?.size ?? 0) + 1);
  let segment: number | null = claim();
  if (h.resumed) {
    // After a resume the notes can be short of the numbers already handed out.
    // A number the folder already holds is given up for the next unclaimed one,
    // which keeps a segment saved before the crash from being opened over. A
    // fresh take reuses its own number.
    segment = await freeNumber(
      dir,
      (n) => screenFileName('guest', h.recordingId, n, h.take ?? 1, who),
      segment,
      claim
    );
  }
  if (segment === null) {
    if (h.screenOpenings?.has(opening)) refuseScreenSegment(h, 'guest', onError, who);
    return false;
  }
  const writer = new FileWriter();
  await writer.openIn(dir, screenFileName('guest', h.recordingId, segment, h.take ?? 1, who));
  // Not `ending`: a take that is being saved still waits for its guests, and this share is part of it.
  const nothingToSave = (opening.missed || isGone(channel)) && !opening.kept?.length;
  if (nothingToSave) {
    if (!opening.kept && h.screenOpenings?.has(opening)) tellNotInTime(h, opening);
    await writer.discard(dir);
    return false;
  }
  // Its sharer's page rebuilt the connection and sends all of it on a newer
  // channel, whose file is the one to go on with. This one is only kept.
  const key = opening.replaced ? undefined : opening.key;
  h.screenWriters = [...(h.screenWriters ?? []), writer];
  (h.screenStartsByFile ??= new Map()).set(writer.fileName, opening.atMs);
  // Screen shares get their own bounds, one for the take and one for each
  // sharer. A segment past either is recorded to the folder with no crash copy
  // at all, so one sharer cannot spend the notes or the storage the others'
  // recovery needs.
  const sharer = sharerPeerIdOrName ?? '';
  const sharerNotes = h.screenNotesBySharer?.get(sharer) ?? 0;
  // The peer id this file was bound under can leave the room and its slot be
  // rebound to a new one, so the name is kept for the file itself.
  if (who) (h.screenSharersByFile ??= new Map()).set(writer.fileName, who);
  let noted = false;
  h.journal?.note((n) => {
    if (sharerNotes >= MAX_SCREEN_NOTES_PER_SHARER) return;
    if (n.files.filter((f) => f.kind === 'screen').length >= MAX_GUEST_SCREEN_NOTES) return;
    n.files.push({
      file: writer.fileName,
      kind: 'screen',
      segment,
      startedAtMs: opening.atMs,
      ...(who ? { who } : {}),
    });
    noted = true;
  });
  if (noted) (h.screenNotesBySharer ??= new Map()).set(sharer, sharerNotes + 1);
  const ref: { current: RTCDataChannel | null } = { current: channel };
  const receiver = new ChunkReceiver({
    recordingId: h.recordingId,
    writer,
    sendControl: (json) => {
      const c = ref.current;
      if (c && c.readyState === 'open') c.send(json);
    },
    ...(noted && h.journal ? { journalFile: h.journal.file(writer.fileName) } : {}),
    ...(h.onWarn ? { onWarn: h.onWarn } : {}),
    ...(onError ? { onError } : {}),
  });
  h.screenReceivers = new Map(h.screenReceivers ?? []).set(segment, receiver);
  const seg: ScreenSegment = { segment, receiver, writer, ref, ...(key !== undefined ? { key } : {}) };
  if (key !== undefined) (h.screenByKey ??= new Map()).set(key, seg);
  followScreenChannel(h, seg, channel, sharerPeerIdOrName, onError, opening.kept ?? []);
  // Asked for at once: the sharer can have stopped, and then no later piece shows the gap.
  if (!opening.kept) receiver.answerResume();
  if (!opening.kept && !opening.replaced) (h.screenReplays ??= new Map()).set(receiver, onError);
  // The closures above share one scope, which keeps `opening` in memory until the take is over.
  opening.kept = [];
  return true;
}

/**
 * Feed a guest's screen segment from `channel`: the one it arrived on, or the
 * one a rebuilt connection brought for the same keyed file. `kept` is what
 * arrived on it before the file was open.
 */
function followScreenChannel(
  h: RecordingHandles,
  seg: ScreenSegment,
  channel: RTCDataChannel,
  sharerPeerIdOrName: string | undefined,
  onError?: (err: unknown) => void,
  kept: (string | ArrayBuffer)[] = []
): void {
  const { segment, receiver, writer, ref, key } = seg;
  ref.current = channel;
  if (sharerPeerIdOrName) {
    (h.screenSharerPeerIdsByFile ??= new Map()).set(writer.fileName, sharerPeerIdOrName);
  }
  (h.screenLive ??= new Map()).set(segment, sharerPeerIdOrName ?? '');
  h.screenEndedEarlyByFile?.delete(writer.fileName);
  /** Settles once everything taken so far is written. */
  let written: Promise<void> = Promise.resolve();
  /** The sharer's page waits for this word on its last piece, which can also come after the finish message. */
  const confirm = oncePerTimeslice(() => void written.then(() => receiver.flushAck()));
  const take = (data: string | ArrayBuffer) => {
    // The take was saved without the rest of this share, and its sharer's page must not wait for more.
    if (writer.isClosed) {
      // With all of it saved this is the finish message once more, and the word on the last piece still goes out here.
      if (!receiver.allArrived) turnAway(channel);
      return;
    }
    // Without the results: each would hold the one before it until the take is over.
    written = Promise.allSettled([written, receiver.handleMessage(data)]).then(() => {});
    if (receiver.receivedFinalized) confirm();
  };
  kept.forEach(take);
  channel.onmessage = (ev: MessageEvent) => take(ev.data as string | ArrayBuffer);
  const closed = () => {
    // The segment has moved to a newer channel: this one's end is no news.
    if (ref.current !== channel) return;
    h.screenLive?.delete(segment);
    // A keyed share that dropped with bytes on disk may come back on a rebuilt
    // connection. Its file stays open for that until the take ends, which
    // closes every writer. A take already ending has nothing to wait for, and
    // one that already has the most files waiting closes this one.
    if (
      key !== undefined &&
      !receiver.receivedFinalized &&
      receiver.bytesWritten > 0 &&
      !h.callCopiesClosed &&
      [...(h.screenByKey?.values() ?? [])].filter((s) => s !== seg && !h.screenLive?.has(s.segment)).length <
        MAX_WAITING_SCREENS
    ) {
      (h.screenEndedEarlyByFile ??= new Set()).add(writer.fileName);
      return;
    }
    if (key !== undefined) h.screenByKey?.delete(key);
    // A closed channel delivers nothing more, so a take being saved stops
    // waiting for this file's finish message.
    receiver.resolveEarly();
    if (receiver.endedEarly) {
      (h.screenEndedEarlyByFile ??= new Set()).add(writer.fileName);
    }
    void writer.close().then(async () => {
      // A share stopped before its first chunk leaves an empty file: don't keep or list it.
      if (receiver.bytesWritten > 0) return;
      h.screenWriters = (h.screenWriters ?? []).filter((w) => w !== writer);
      h.screenEndedEarlyByFile?.delete(writer.fileName);
      await h.dir?.removeEntry?.(writer.fileName);
      // The note named a file that is gone; a resume must not open it again.
      h.journal?.note((n) => {
        n.files = n.files.filter((f) => f.file !== writer.fileName);
      });
    }).catch((e: unknown) => onError?.(e));
  };
  // The close event of one that closed while its file opened has gone by.
  if (channel.readyState === 'closed') void written.then(closed);
  else channel.addEventListener('close', closed);
}

/**
 * Gather guest report data for all guest slots (slot 0 and extra slots) and
 * match display names.
 */
export async function collectGuestReports(
  h: RecordingHandles,
  getPeerName?: (peerId: string) => string | undefined
): Promise<GuestSyncInput[]> {
  const out: GuestSyncInput[] = [];

  // Slot 0
  if ((h.receiver || h.guestWavWriter) && !guestSlot0Unused(h)) {
    const peerId0 = h.slotPeerIds?.get(0);
    // The name the room still lists wins; a guest who left is named by the
    // name their slot was bound with.
    const name0 = (peerId0 ? getPeerName?.(peerId0) : undefined) || h.slotNames?.get(0);
    const abandoned0 = Boolean(h.receiver?.isAbandoned || h.wavReceiver?.isAbandoned);
    const timedOut0 = Boolean(h.receiver?.isTimedOut || h.wavReceiver?.isTimedOut);
    const endedEarly0 = Boolean(h.receiver?.endedEarly || h.wavReceiver?.endedEarly);
    // This tab hashed only the part that arrived after the crash, so a resumed
    // file has no digest that can stand for the whole file.
    const writtenSha0 = h.receiver && !h.receiver.resumed ? await h.receiver.digestHex() : undefined;
    out.push({
      slot: 0,
      ...(name0 ? { name: name0 } : {}),
      file: h.guestWriter?.fileName || guestName(0, h.recordingId, h.take ?? 1, 'mp4', h.slotNames?.get(0)),
      // Any WAV writer means a file in the folder, empty or not; a guest whose
      // browser never opened one has nothing to report.
      ...(h.guestWavWriter?.fileName ? { wavFile: h.guestWavWriter.fileName } : {}),
      startHostMs: h.receiver?.guestStartHostMs ?? h.slotClock?.get(0)?.startHostMs ?? null,
      rttMs: h.receiver?.syncRttMs ?? h.slotClock?.get(0)?.rttMs ?? null,
      clockAtMs: h.receiver?.clockAtMs ?? null,
      clockEnd: h.receiver?.clockEnd ?? undefined,
      trackFps: h.receiver?.senderFrameRate ?? null,
      sha256Written: writtenSha0,
      noWav: !h.guestWavWriter,
      ...(h.receiver?.resumed ? { resumed: true } : {}),
      ...(abandoned0 ? { abandoned: true } : {}),
      ...(timedOut0 ? { timedOut: true } : {}),
      ...(endedEarly0 ? { endedEarly: true } : {}),
    });
  }

  // Extra slots (1, 2, ...)
  const handledSlots = new Set<number>([0]);
  for (const [key, slot] of h.guestSlots?.entries() ?? []) {
    if (handledSlots.has(slot)) continue;
    handledSlots.add(slot);

    const mp4Entry = h.guestReceivers?.get(`${key}:mp4`);
    const wavEntry = h.guestReceivers?.get(`${key}:wav`);
    if (!mp4Entry && !wavEntry) continue;

    const peerId = h.slotPeerIds?.get(slot) || key;
    const name = getPeerName?.(peerId) || h.slotNames?.get(slot);
    const abandoned = Boolean(mp4Entry?.receiver.isAbandoned || wavEntry?.receiver.isAbandoned);
    const timedOut = Boolean(mp4Entry?.receiver.isTimedOut || wavEntry?.receiver.isTimedOut);
    const endedEarly = Boolean(mp4Entry?.receiver.endedEarly || wavEntry?.receiver.endedEarly);
    const writtenSha = mp4Entry && !mp4Entry.receiver.resumed ? await mp4Entry.receiver.digestHex() : undefined;

    out.push({
      slot,
      ...(name ? { name } : {}),
      file: mp4Entry?.writer?.fileName || guestName(slot, h.recordingId, h.take ?? 1, 'mp4', h.slotNames?.get(slot)),
      ...(wavEntry?.writer?.fileName ? { wavFile: wavEntry.writer.fileName } : {}),
      startHostMs: mp4Entry?.receiver.guestStartHostMs ?? h.slotClock?.get(slot)?.startHostMs ?? null,
      rttMs: mp4Entry?.receiver.syncRttMs ?? h.slotClock?.get(slot)?.rttMs ?? null,
      clockAtMs: mp4Entry?.receiver.clockAtMs ?? null,
      clockEnd: mp4Entry?.receiver.clockEnd ?? undefined,
      trackFps: mp4Entry?.receiver.senderFrameRate ?? null,
      sha256Written: writtenSha,
      noWav: !wavEntry,
      ...(mp4Entry?.receiver.resumed ? { resumed: true } : {}),
      ...(abandoned ? { abandoned: true } : {}),
      ...(timedOut ? { timedOut: true } : {}),
      ...(endedEarly ? { endedEarly: true } : {}),
    });
  }

  out.sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  return out;
}

/** The guests of whom a camera or WAV file was asked for and is not in the folder, each once. */
export function guestsMissingFiles(
  h: RecordingHandles,
  getPeerName?: (peerId: string) => string | undefined
): string[] {
  return [...new Set([...(h.guestFilesUnopened ?? [])].map((key) => guestNameForKey(h, key, getPeerName)))];
}

/**
 * Those of `people` who have no file in this take. A new connection has a new
 * id, so `persons` says which connections are one person; a file whose
 * connection is not in it, as one from before a resume, goes by its guest's name.
 */
export function guestsWithoutFile<P extends { peerId: string; name: string | null }>(
  h: RecordingHandles,
  people: readonly P[],
  persons: ReadonlyMap<string, string> = new Map()
): P[] {
  const slots = new Set([...(h.guestSlots?.values() ?? []), ...(h.slotPeerIds?.keys() ?? [])]);
  // A resume reopened its file and nothing came: the file is not kept.
  if (h.receiver && guestSlot0Unused(h)) slots.delete(0);
  const held = [...slots].map((slot) => ({
    person: persons.get(h.slotPeerIds?.get(slot) ?? ''),
    name: h.slotNames?.get(slot) ?? null,
  }));
  return people.filter(
    (p) => !held.some((s) => (s.person === undefined ? s.name === p.name : s.person === persons.get(p.peerId)))
  );
}

/**
 * Every screen file still on disk, each with its start relative to the host
 * recording start. Looked up by file name, so a dropped or late-registered
 * segment can't shift another segment's offset.
 */
export function collectScreenSegments(
  h: RecordingHandles,
  getPeerName?: (peerId: string) => string | undefined
): ScreenSegmentInput[] {
  // The files a resume put back come first: they are from before the reload.
  // The crash cut the take, so no finish signal for any of them was kept.
  const before: ScreenSegmentInput[] = (h.resumedScreens ?? []).map((s) => ({
    file: s.file,
    offsetMs: s.startedAtMs != null && h.hostStartMs != null ? Math.max(0, s.startedAtMs - h.hostStartMs) : 0,
    endedEarly: true,
    ...(s.who ? { sharer: s.who } : {}),
  }));
  const live: ScreenSegmentInput[] = (h.screenWriters ?? [])
    .filter((w) => w.fileName)
    .map((w) => {
      const startMs = h.screenStartsByFile?.get(w.fileName);
      const endedEarly = Boolean(h.screenEndedEarlyByFile?.has(w.fileName));
      const peerIdOrName = h.screenSharerPeerIdsByFile?.get(w.fileName);
      // A sharer still in the room is named by the room; one who left by the
      // name their slot was bound with.
      const sharer =
        (peerIdOrName ? getPeerName?.(peerIdOrName) : undefined) ??
        (peerIdOrName ? slotNameForPeer(h, peerIdOrName) : undefined) ??
        h.screenSharersByFile?.get(w.fileName) ??
        (peerIdOrName && !getPeerName ? peerIdOrName : undefined);
      return {
        file: w.fileName,
        offsetMs: startMs != null && h.hostStartMs != null ? Math.max(0, startMs - h.hostStartMs) : 0,
        ...(endedEarly ? { endedEarly: true } : {}),
        ...(sharer ? { sharer } : {}),
      };
    });
  return [...before, ...live];
}

/**
 * Copies the folder really holds: the writer committed bytes and no write or
 * close of it failed, or the folder refused a piece and was asked what it has.
 * Any other failed copy may be gone or half-written, so the summary and the
 * sync file must not name it.
 */
const keptCallCopies = (h: RecordingHandles): CallCopy[] =>
  (h.callCopies ?? []).filter(
    (c) => c.cutBytes !== undefined || (!c.failed && c.writer.size > 0 && c.writer.fileName)
  );

/** Call copies that are in the folder, each with its start relative to the host recording start. */
export function collectCallCopies(h: RecordingHandles): CallCopyInput[] {
  return keptCallCopies(h).map((c) => ({
    file: c.writer.fileName,
    offsetMs: c.startMs != null && h.hostStartMs != null ? Math.max(0, c.startMs - h.hostStartMs) : 0,
    ...(c.name ? { name: c.name } : {}),
  }));
}

/**
 * What the host knows about every file this take wrote, keyed by file name:
 * its size and, for a file that arrived from a guest, what the sender
 * reported against what was written.
 */
export async function collectFileChecks(h: RecordingHandles): Promise<Map<string, FileCheck>> {
  const receivers = new Map<string, ChunkReceiver>();
  const all = [
    h.receiver,
    ...[...(h.guestReceivers?.values() ?? [])].map((e) => e.receiver),
    ...(h.screenReceivers?.values() ?? []),
  ];
  for (const r of all) if (r) receivers.set(r.fileName, r);
  const out = new Map<string, FileCheck>();
  for (const w of allWriters(h)) {
    const r = receivers.get(w.fileName);
    // A resumed receiver hashed only the part that arrived after the crash, so
    // its check is the same "recovered" one a rebuilt file gets only once the
    // sender said it had finished: a stopped or unfinished resumed file keeps
    // its received block, with the digest comparison withheld because no
    // digest can stand for the whole file, so it still reads Incomplete.
    // A resumed file the sender finished can still be known to have a hole:
    // its replay stopped short, nothing arrived for it after the reload, the
    // folder refused a piece, or the receiver gave up on a gap. That is not merely unverified: it is never
    // "recovered", and the sender's digest is compared, so it reads as
    // differing from what was sent.
    const finished = Boolean(r?.resumed && r.receivedFinalized && !r.isAbandoned);
    const holed = Boolean(
      r && finished && (h.shortFiles?.has(w.fileName) || r.bytesWritten === 0 || w.failed || r.gaveUpOnGap)
    );
    const recovered = finished && !holed;
    out.set(w.fileName, {
      bytes: w.size,
      ...(w.failed ? { refused: true } : {}),
      ...((w === h.hostWriter && h.audioOnly) || r?.senderAudioOnly ? { audioOnly: true } : {}),
      ...(recovered
        ? { recovered: true }
        : r
          ? {
              received: {
                finalized: r.receivedFinalized,
                abandoned: r.isAbandoned,
                sha256Sent: r.resumed && !holed ? undefined : r.senderSha256 ?? undefined,
                sha256Written: await r.digestHex(),
              },
            }
          : {}),
    });
  }
  // A pre-crash host part was written by its copy, not by a writer of this take.
  for (const [name, entry] of h.hostCopied ?? []) {
    out.set(name, { bytes: entry.bytes, ...(entry.noPicture ? { noPicture: true } : {}) });
  }
  // Nor was a screen file from before the reload. One that could not be put
  // back whole keeps a received block with no finish signal, so it reads
  // incomplete and names the sharer's backup; the rest read as rebuilt.
  for (const s of h.resumedScreens ?? []) {
    out.set(
      s.file,
      s.short
        ? { bytes: s.bytes, received: { finalized: false, abandoned: false, sha256Written: '' } }
        : { bytes: s.bytes, recovered: true }
    );
  }
  // A finished call copy closed its own file and is not in allWriters; one the
  // take removed, or whose write or close failed, has no file to check.
  for (const c of keptCallCopies(h)) {
    out.set(c.writer.fileName, c.cutBytes === undefined ? { bytes: c.writer.size } : { bytes: c.cutBytes, refused: true });
  }
  return out;
}

/**
 * The guests' files that are not whole when a save has failed. The crash copy takes a piece only once the folder has it,
 * and every file is closed by now, so what is missing here is missing there: a refused piece, and a tail that is on its way.
 */
export function cutGuestFiles(h: RecordingHandles): string[] {
  const receivers = [
    h.receiver,
    h.wavReceiver,
    ...[...(h.guestReceivers?.values() ?? [])].map((e) => e.receiver),
    ...(h.screenReceivers?.values() ?? []),
  ];
  return receivers.flatMap((r) => (r && !r.isWhole ? r.fileName : []));
}

/** One recorded file's progress at one instant. The health panel reads these on a timer. */
export interface TrackReading {
  /** Stable for the life of the file, and never built from anything a peer chose.
   *  Which peer a slot belongs to is the last one to bind that key, so a row's
   *  owner is only as private as the key itself. */
  key: string;
  /** Whose file, for a guest's track arriving at the host. Absent for this browser's own. */
  who?: string;
  /** That guest's connection, as this room knows it. Absent for this browser's own. */
  peerId?: string;
  track: 'camera' | 'wav' | 'screen';
  /** Own track: bytes that reached the disk, or the recorder's count when this
   *  browser has no writer. A guest's track on the host: bytes written. */
  bytes: number;
  /** Own track on a guest: bytes of it the host has acknowledged writing. */
  acked?: number;
  /** The sender gave up streaming this file and the rest is only in its backup, or the folder refused a write to it. */
  stopped?: boolean;
  /** Own track on a guest who chose to send this take afterwards: this file is not streamed, and is offered then. */
  deferred?: boolean;
}

/** Someone else in the room, as the health reading needs to know them. */
export interface HealthPeer {
  peerId: string;
  name: string | null;
  /** A guest whose browser can record: the host should be receiving its camera. */
  expected: boolean;
}

/** Rows from one peer's channels: camera, WAV and live screens, with headroom.
 *  One guest opening many channels must not push another guest's rows out. */
const MAX_ROWS_PER_PEER = 4;

export function collectTrackHealth(h: RecordingHandles, peers: HealthPeer[]): TrackReading[] {
  const own: TrackReading[] = [];
  // What the host has confirmed of a track this browser streams to it. The
  // host's own tracks go straight to disk and have no sender.
  const sent = (s: ChunkSender | undefined, backup: BackupRecorder | undefined) =>
    s
      ? {
          acked: s.ackedBytes,
          // Only a Backup on disk has a name to be offered under after the take.
          ...(s.isAbandoned ? { stopped: true, ...(h.deferred && backup?.dirName ? { deferred: true } : {}) } : {}),
        }
      : {};
  const refused = (w: FileWriter | undefined) => (w?.failed ? { stopped: true } : {});
  const camera = h.hostRecorder ?? h.guestRecorder;
  if (camera) {
    own.push({
      key: 'own:camera',
      track: 'camera',
      // The recorder counts what it produced, which a refused write never
      // reaches the disk with; the writer counts what did.
      bytes: h.hostWriter ? h.hostWriter.size : camera.totalBytes,
      ...sent(h.sender, h.backup),
      ...refused(h.hostWriter),
    });
  }
  const pcm = h.hostPcm ?? h.guestPcm;
  if (pcm) {
    own.push({
      key: 'own:wav',
      track: 'wav',
      bytes: h.hostWavWriter ? h.hostWavWriter.size : pcm.totalBytes,
      ...sent(h.wavSender, h.wavBackup),
      ...refused(h.hostWavWriter),
    });
  }
  if (h.screenRecorder) {
    own.push({
      key: `own:screen:${h.screenSegment ?? 0}`,
      track: 'screen',
      bytes: h.screenWriter ? h.screenWriter.size : h.screenRecorder.totalBytes,
      ...sent(h.screenSender, h.screenBackup),
      ...refused(h.screenWriter),
    });
  }

  const guests: TrackReading[] = [];
  const peerRows = new Map<string, number>();
  const cameraPeers = new Set<string>();
  const inRoom = (peerId: string | undefined) => peers.find((p) => p.peerId === peerId);
  // A name can be blank as easily as missing, and a blank row reads as nobody.
  const named = (name: unknown, fallback: string) =>
    (typeof name === 'string' && name.trim() ? name : fallback);
  const received = (key: string, who: string, peerId: string, track: TrackReading['track'], r: ChunkReceiver) =>
    guests.push({ key, who, peerId, track, bytes: r.bytesWritten, ...(r.isAbandoned || r.writeFailed ? { stopped: true } : {}) });
  // The file of a guest who left, or who reloaded into a new slot, never
  // grows again. Listed, it would read as a stalled track until the take
  // ends and hide the next real one.
  const slotRow = (slot: number, wav: boolean, r: ChunkReceiver) => {
    const peer = inRoom(h.slotPeerIds?.get(slot));
    if (!peer) return;
    if (!wav) cameraPeers.add(peer.peerId);
    const count = peerRows.get(peer.peerId) ?? 0;
    if (count >= MAX_ROWS_PER_PEER) return;
    peerRows.set(peer.peerId, count + 1);
    const who = named(peer.name, slot === 0 ? 'Guest' : `Guest ${slot + 1}`);
    received(`g${slot}:${wav ? 'wav' : 'mp4'}`, who, peer.peerId, wav ? 'wav' : 'camera', r);
  };

  // A resumed take builds slot 0's camera receiver before its guest
  // reconnects; it is a track only once a channel has been bound to it.
  if (h.receiver && h.channelRef?.current) slotRow(0, false, h.receiver);
  for (const [key, entry] of h.guestReceivers?.entries() ?? []) {
    const slot = h.guestSlots?.get(key.replace(/:(mp4|wav)$/, ''));
    if (slot !== undefined) slotRow(slot, key.endsWith(':wav'), entry.receiver);
  }
  for (const [segment, peerId] of h.screenLive?.entries() ?? []) {
    const peer = inRoom(peerId);
    const r = h.screenReceivers?.get(segment);
    if (!peer || !r) continue;
    const count = peerRows.get(peer.peerId) ?? 0;
    if (count >= MAX_ROWS_PER_PEER) continue;
    peerRows.set(peer.peerId, count + 1);
    received(`s${segment}`, named(peer.name, 'Guest'), peer.peerId, 'screen', r);
  }
  // Host only. A recorded guest with no file yet is the one failure the host
  // has no other way to see, so it gets a row that stays at zero. At most one
  // per person in the room, so these are not counted against the cap.
  if (h.dir) {
    for (const p of peers) {
      if (p.expected && !cameraPeers.has(p.peerId)) {
        guests.push({ key: `p:${p.peerId}`, who: named(p.name, 'Guest'), peerId: p.peerId, track: 'camera', bytes: 0 });
      }
    }
  }
  guests.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return [...own, ...guests];
}
