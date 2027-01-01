'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DATA_CHANNEL_BACKUP,
  DATA_CHANNEL_RECORDING_AUDIO,
  DATA_CHANNEL_RECORDING_SCREEN,
  MAX_SCRIPT_LENGTH,
  RECORD_COUNTDOWN_S,
  WS_CLOSE_CAPACITY_FULL,
  WS_CLOSE_NOT_ADMITTED,
  WS_CLOSE_REMOVED,
  WS_CLOSE_REPLACED,
  recordingChannelKind,
  isHelpAsk,
  isListening,
  titleFrom,
  type BrowserNote,
  type HelpAsk,
  type Listening,
  type Role,
  type ServerMessage,
} from '@openmeet/protocol';
import { getRoom, getTurnCred, patchRecording, type TurnCred } from '@/lib/api';
import { WS_BASE } from '@/lib/env';
import { SignalClient } from '@/lib/signal';
import { PeerConnection, ConnectionTimeoutError } from '@/lib/peer';
import { MediaManager } from '@/lib/media';
import { SwitchableMedia, isPhone } from '@/lib/switchable-media';
import { buildIceServers } from '@/lib/ice';
import { lookFrom, readLook, type Look } from '@/lib/look';
import { getScreenStream, presentFile, presentRearCamera } from '@/lib/screen';
import { presentSlides, type PresentedSlides } from '@/lib/slides';
import { pickRecordingMime } from '@/lib/recorder';
import { BackupRecorder, parseBackupName } from '@/lib/backup-recorder';
import { isPcmCaptureSupported } from '@/lib/pcm-recorder';
import { isFsAccessSupported, LOST_FOLDER, pickRecordingDirectory, type FsDirectoryHandle } from '@/lib/fs-writer';
import { MediaBoard } from '@/lib/media-board';
import { getHostToken } from '@/lib/host-token';
import {
  asksToKeepTake,
  asksToShareAgain,
  CANNOT_CONNECT,
  EARLIER_SCREEN_NOT_SAVED,
  HOST_GONE,
  HOST_GONE_STILL_RECORDING,
  NO_PROBLEM,
  problem,
  SCREEN_NOT_REACHING,
  SCREEN_NOT_SAVED,
  type OnWarn,
  type ProblemReason,
  type ProblemWho,
  type QuietProblems,
  isQuiet,
} from '@/lib/problem';
import { journalSpaceCheck } from '@/lib/preflight';
import { afterRunningTime } from '@/lib/running-time';
import { presetForTrack } from '@/lib/quality';
import { getOrCreateClientId } from '@/lib/client-id';
import { readRoomAccess, type RoomAccess } from '@/lib/room-access';
import { hostTagNote } from '@/lib/browser-guidance';
import { listeningField } from '@/lib/listening';
import { joinedTitle, titleField } from '@/lib/name-tag';
import { isStagePeer } from '@/lib/stage-peers';
import type { MicWarning } from '@/lib/mic-watch';
import {
  buildSyncReport,
  buildChatLog,
  MAX_CHAT_MESSAGE_LENGTH,
  MAX_MARKER_LABEL_LENGTH,
  sanitizeText,
  type ChapterMarker,
  type SyncReport,
  type SyncReportData,
  type ChatMessage,
  unrecordedShareText,
} from '@/lib/sync-report';
import {
  startHostRecording,
  startGuestRecording,
  endHostRecording,
  endGuestRecording,
  deferGuestStreams,
  giveUpGuestChannel,
  requestResume,
  allWriters,
  bindHostGuestChannel,
  bindHostAudioChannel,
  bindHostScreenChannel,
  rolePicker,
  startScreenRecording,
  undoHostStart,
  closeAllWriters,
  closeSentChannels,
  stopScreenRecording,
  rebindGuestRecordingWhenConnected,
  collectGuestReports,
  guestsMissingFiles,
  guestsWithoutFile,
  collectScreenSegments,
  collectCallCopies,
  collectFileChecks,
  cutGuestFiles,
  collectTrackHealth,
  takeName,
  resumedName,
  writeTakeSidecars,
  SCREEN_OPENING_TIMEOUT_MS,
  syncCallCopies,
  resumeHostRecording,
  noteLost,
  type PendingRecordingChannel,
  type RecordingHandles,
  type TrackReading,
} from './recording-controller';
import { findTakeJournals, type TakeJournal } from '@/lib/take-journal';
import { isTakeLockHeld } from '@/lib/take-lock';
import { takeCheck, type TakeCheck, type TakeEntry } from '@/lib/take-words';
import { saveRecoveredTake } from '@/lib/take-recovery';
import { OWN_REACTION, takeReaction, type Reaction, type ShownReactions } from '@/lib/reactions';
import { NoticeLog, peopleFromNotes } from '@/lib/notice-log';
import { withScreen, withoutScreen, type RemoteScreen } from '@/lib/remote-screens';
import {
  attachBackupSends,
  BackupIntake,
  BackupSend,
  latestBackupStatuses,
  refuseBackup,
  takeBackupFiles,
  type BackupTransfer,
  type PutBack,
} from './backup-return';

export type RoomPhase =
  | 'checking'
  | 'not-found'
  | 'lobby'
  | 'waiting'
  | 'connecting'
  | 'in-call'
  | 'recording'
  | 'finalizing'
  | 'done'
  | 'peer-left'
  // YOU left, deliberately. Distinct from 'peer-left' (the other person went)
  // so the screen can say the right thing. Without it, leave() tore down the
  // connection but never changed phase, leaving the user staring at a frozen
  // call stage with dead video and no indication anything had happened.
  | 'left'
  // The room refused this socket (4001), or another tab or device took this
  // host seat over (4006). Each gets its own screen and next step.
  | 'full'
  | 'replaced'
  // The host removed this participant (4007). The Room refuses this tab until
  // the session ends, so the screen offers the lobby and a way home.
  | 'removed'
  // The room is locked and this tab was not in it (4008). The Room refuses
  // the same tab until the host unlocks, so the screen offers the lobby again.
  | 'refused'
  | 'error';

export type CallPhase = Extract<RoomPhase, 'in-call' | 'recording' | 'finalizing' | 'done'>;

export type { ChatMessage };

export interface PeerPresence {
  micOn: boolean;
  camOn: boolean;
  screenSharing: boolean;
  /** A hand is raised: this person is waiting to speak. Absent while it is down. */
  handRaised?: boolean;
}

export interface RemotePeer {
  peerId: string;
  name: string | null;
  /** The person's own title, from their latest presence; absent when they gave none. */
  title?: string | undefined;
  stream: MediaStream | null;
  presence?: PeerPresence | undefined;
  role?: Role | undefined;
  companion?: boolean | undefined;
  /** The host set this guest as not recorded. */
  notRecorded?: boolean | undefined;
  /** The Room admitted this seat as microphone only: its tile is an initial and no camera picture is received. */
  audioOnly?: boolean | undefined;
}

/** The live connection to one person. */
export interface PeerLink {
  up: boolean;
  /** When it was first lost, kept while it is rebuilt. Null while it is up, and until it has been up once. */
  lostAt: number | null;
  /** It failed twice in a row, or could not be negotiated. */
  blocked?: 'relay' | 'no-relay' | 'negotiation' | undefined;
}

const LINK_UP: PeerLink = { up: true, lostAt: null };
const linkDown = (was: PeerLink | undefined, blocked = was?.blocked): PeerLink => ({
  up: false,
  lostAt: was?.up ? Date.now() : (was?.lostAt ?? null),
  ...(blocked ? { blocked } : {}),
});

/** The links with this person's changed. Somebody who has none is not in the room and gets none. */
function withLink(links: RoomState['links'], peerId: string | undefined, change: (was: PeerLink) => PeerLink): RoomState['links'] {
  const was = peerId === undefined ? undefined : links[peerId];
  return was ? { ...links, [peerId!]: change(was) } : links;
}
const notNegotiated = (was: PeerLink): PeerLink => ({ ...was, blocked: 'negotiation' });

export function applyRemotePeerPresence(
  remotePeers: RemotePeer[],
  m: { fromPeerId?: string; fromName?: string; micOn: boolean; camOn: boolean; screenSharing: boolean; handRaised?: boolean; title?: unknown }
): RemotePeer[] {
  const presence: PeerPresence = {
    micOn: m.micOn,
    camOn: m.camOn,
    screenSharing: m.screenSharing,
    // Another participant's field, so only a real `true` is a raised hand.
    ...(m.handRaised === true ? { handRaised: true } : {}),
  };
  // Another participant's text too, so it is checked here as the Room checks it.
  const title = titleFrom(m.title) || undefined;
  const targetPeerId = m.fromPeerId ?? remotePeers[0]?.peerId;
  if (!targetPeerId) return remotePeers;
  const exists = remotePeers.some((r) => r.peerId === targetPeerId);
  if (exists) {
    return remotePeers.map((r) =>
      r.peerId === targetPeerId
        ? {
            ...r,
            presence,
            title,
            ...(m.fromName && !r.name ? { name: m.fromName } : {}),
          }
        : r
    );
  }
  return [
    ...remotePeers,
    {
      peerId: targetPeerId,
      name: m.fromName ?? null,
      stream: null,
      presence,
      title,
    },
  ];
}

export function removeRemotePeer(remotePeers: RemotePeer[], peerId: string): RemotePeer[] {
  return remotePeers.filter((r) => r.peerId !== peerId);
}

/** The state holding this list of screens. `remoteScreenStream` is written here and nowhere else; an unchanged list is an unchanged state. */
function withRemoteScreens(remoteScreens: RemoteScreen[], s: RoomState): RoomState {
  if (remoteScreens === s.remoteScreens) return s;
  return { ...s, remoteScreens, remoteScreenStream: remoteScreens[0]?.stream ?? null };
}

/** The host set this remote peer as not recorded: nothing it sends is saved. */
export function isNotRecordedPeer(remotePeers: RemotePeer[], peerId: string | undefined): boolean {
  return remotePeers.some((r) => r.peerId === peerId && r.notRecorded === true);
}

export interface RoomState {
  phase: RoomPhase;
  role: Role | null;
  companion?: boolean | undefined;
  localStream: MediaStream | null;
  isFallbackMedia?: boolean;
  activeMicId?: string | undefined;
  activeCamId?: string | undefined;
  /** The camera stream of the first person `isStagePeer` finds, and of nobody else; null until it arrives. */
  remoteStream: MediaStream | null;
  /** Everyone else in the room. Length > 1 means a mesh call. */
  remotePeers: RemotePeer[];
  /** The connection to each of them, by peer id. Not on `RemotePeer`: other code depends on that list keeping its identity. */
  links: Record<string, PeerLink>;
  /** Host only: who left while this take ran and is not back, in the order they left. `lost`: their connection closed without a goodbye. */
  leftInTake: { peerId: string; name: string; recorded: boolean; lost: boolean }[];
  /** One screen per presenter, oldest first. */
  remoteScreens: RemoteScreen[];
  /** The stream of the first entry of `remoteScreens`, or null. */
  remoteScreenStream: MediaStream | null;
  localScreenStream: MediaStream | null; // self-preview of the screen we're sharing
  localName: string;
  screenSharing: boolean; // local user is sharing their screen
  presentingRearCamera?: boolean;
  /** What Camera returns to when a phone's rear camera share ends. Null while there is none. */
  camAfterShare: boolean | null;
  /** The deck this page presents; null when it presents none. */
  slides: PresentedSlides | null;
  error: string | null;
  /** A guest's first connection never came up and this page gave up. True only with phase 'error'; `error` then holds the raw reason. */
  connectFailed: boolean;
  // Recording-specific failure, surfaced as a notice INSIDE the call rather than
  // as phase:'error'. Switching phase unmounts CallStage, which takes the
  // "End & save" button with it and strands the file unclosed — so a recording
  // problem must never be allowed to end the call. The four fields are written
  // together, by `problem` and `NO_PROBLEM` alone.
  recordingError: string | null;
  /** Why, for code to ask: the sentence is only for people. */
  recordingReason: ProblemReason | null;
  /** The person whose part it is about, when it is about one. */
  recordingWho: ProblemWho | null;
  /** The folder of the take whose save failed, when it is about one: `folderName` is the one chosen now. */
  recordingFolder: string | null;
  /** What is said beside the problem above, which it never replaces. */
  quietProblems: QuietProblems;
  /** The sharers whose screen a resumed take does not record, until they share again or leave. */
  unrecordedScreens: string[];
  // Peer-connection health, surfaced non-fatally. Without this an ICE failure is
  // an eternal "Connecting to <room>…" with no explanation anywhere.
  connectionWarning: string | null;
  // This participant's own mic, judged where it enters the recording; a note in the call.
  micWarning: MicWarning | null;
  /** The host turned this participant's microphone off, and it has not been turned back on. */
  hostMuted: boolean;
  /** The host asked this participant to do something about their connection; they have not answered. */
  helpAsk: HelpAsk | null;
  messages: ChatMessage[];
  backupBlobUrl: string | null;
  wavBackupBlobUrl: string | null;
  /** The size of the file each of the two links gives; null without one. */
  backupBytes: number | null;
  wavBackupBytes: number | null;
  drained: boolean;
  /** Guest: the last take did not all reach the host, and this page offered its backups to the host. */
  backupQueued: boolean;
  /**
   * A file lives only in this tab, so closing it loses the file. For a host, of
   * the last take: sync.json or the chapters not written to the folder, or a
   * Backup that is the only complete copy. For a guest, of any take of this
   * visit: a camera, WAV or screen Backup that did not all reach the host and is
   * not whole in OPFS (some of it stayed in memory, because storage was
   * unavailable or filled part way), until the host saved it or the guest
   * pressed its download. A guest's is also true from the start of its local
   * Backup until End & save decides. In memory only: never sent. False at join,
   * and after a clean save unless a guest's earlier take is still only here.
   */
  heldInTab: boolean;
  /** The last take's backups on offer in this tab. Guest: camera and WAV, and each shared screen it could lose. Host: its shared screens, and after a failed save that made no offer the camera and WAV that only this tab holds whole. */
  lastTakeBackups: GuestBackupFile[];
  /** What closing the tab would lose of the takes before the last one. */
  earlierTakeBackups: GuestBackupFile[];
  /**
   * Guest: the last take recorded something on this device. False for a Present-only device that recorded no
   * screen in it, and from the start of a take this guest is left out of until one it is recorded in ends.
   */
  lastTakeRecorded: boolean;
  /** Guest: a take of this visit recorded something on this device. */
  recordedHere: boolean;
  // Host-only: editor alignment + seekability companion for the finished pair.
  syncReportUrl: string | null;
  /** Host: the names of the sync file and the chapters as the folder took them; null when it did not. */
  sidecarFiles: { sync: string; chapters: string | null } | null;
  markers: ChapterMarker[];
  chaptersUrl: string | null;
  /** Host: the take these two belong to, which a later one that failed leaves as they are. */
  reportTake?: number | undefined;
  summary: SyncReportData | null;
  /** Host: the takes of this session that ended, newest last, also one whose save failed. */
  takes: TakeEntry[];
  /**
   * The host has a recording running. Drives the "this call is being recorded"
   * notice — everyone in the room is entitled to know, whether or not their own
   * capture started.
   */
  peerRecording: boolean;
  /** Counts new takes while the mark stays on: a new number is what shows and says "Recording started." again. */
  peerRecordingSeq: number;
  /** Host: the number of the take that runs or ran last, 0 until one starts. A guest is not told it and keeps 0. */
  take: number;
  /** When the running take began on this page's clock, as its markers count it. Read only while a take runs. */
  takeStartedAt?: number;
  /**
   * The host set THIS peer as not recorded, so its own capture never starts.
   * It stays in the call as before, and `peerRecording` still drives the pill.
   */
  notRecorded: boolean;
  /** Why the Room turned this tab away; null for a reason this page does not know. */
  refusal: 'locked' | 'refused' | 'busy' | 'passcode' | null;
  /** Host: the lock, the waiting room and who waits, as the Room last said; null until it has. */
  access: RoomAccess | null;
  /**
   * The Room is holding this tab: until the host lets it in, or until it is
   * given the passcode (`wrong-passcode` after one that was not right). Null
   * once it is seated or closed.
   */
  door: 'waiting' | 'passcode' | 'wrong-passcode' | null;
  /**
   * This device sends everyone a smaller live picture, to leave more of its
   * processor for the recording. The files are not affected.
   */
  lowPower: boolean;
  /**
   * This device has stopped taking everyone else's video, to spare a weak
   * connection. It still hears the call and still sends its own picture, and
   * no recording is affected.
   */
  incomingVideoOff: boolean;
  /**
   * Guest: takes are not streamed to the host while they record. The backup in
   * this browser holds all of a take and is what the host is sent when it ends.
   */
  sendLater: boolean;
  /** This person has a hand raised. Everyone in the call sees it on their tile. */
  handRaised: boolean;
  /** The reaction each tile is showing, by peer id; this person's own under OWN_REACTION. */
  reactions: ShownReactions;
  /**
   * What each remote peer's browser can actually capture, keyed by peerId.
   * Lets the host see BEFORE pressing Record who won't be captured, and why,
   * instead of finding out at playback. Populated from `recording-capability`
   * relays; an entry is dropped when that peer leaves.
   */
  capabilities: Record<string, { mp4: boolean; wav: boolean; note?: BrowserNote; listening?: Listening }>;
  /** List of guests the host is still receiving tail data from during finalize. */
  finalizingGuests: string[];
  /** Backups on their way from a guest to the host: incoming on the host, outgoing on a guest. */
  backupTransfers: BackupTransfer[];
  /** A take of this visit did not all arrive, or the host has not confirmed all of it, and its backup, or a shared screen's, was not offered to the host. False again when the host's word came later and nothing else is left. */
  backupUnsent: boolean;
  /** The running take has no crash copy in this browser (storage unavailable or too small). */
  unprotectedRecording: boolean;
  /**
   * A take in this room ended without its files, and its crash copy is here. `failed`: its save on this page
   * did not finish, for this reason; such an offer changes only when the host chooses. `lengthMs`: how long it ran.
   * `tabOnly`: browser storage does not hold all of the host's own files, and this tab does.
   */
  resumeOffer: {
    take: number;
    canResume: boolean;
    failed?: string | undefined;
    lengthMs?: number | undefined;
    tabOnly?: true | undefined;
  } | null;
  /** Host: the takes of this visit that met a full disk. */
  diskFullTakes: number[];
  /** Every Backup of the running take, or of the last one, is whole on this browser's disk. False until its first piece is. */
  safeCopy: boolean;
  /** What a save of an interrupted take from inside the call came to: `missing` are the names of the files that are not in the folder. */
  takeNotice: { take: number; saved: number; total: number; missing: string[]; syncSaved: boolean } | null;
  /** A Resume or a Save of the interrupted take is running: its buttons wait, and this tab holds the take lock. */
  recoveryBusy: boolean;
  /**
   * The teleprompter script the host last sent, held until this person takes
   * it or turns it down; null when none is waiting.
   */
  incomingScript: string | null;
  /** The host's look for the room, drawn on the call screen; plain until the host sends one. */
  look: Look;
  /** When the countdown before a take ends, on this tab's own clock; null while none runs. */
  countdownEndsAt: number | null;
  /** Host: the name of the folder the takes are saved in; null while none is chosen. */
  folderName: string | null;
  /** The last folder picked was refused or could not be used, until a good pick or the next join. */
  folderRefused: boolean;
}

/** A backup of a take that ended, held by this tab as a link: a guest's, or a host's shared screen. */
export interface GuestBackupFile {
  url: string;
  kind: 'camera' | 'wav' | 'screen';
  /** The `BackupTransfer` id it travels to the host under; null for one with no name, which cannot travel. */
  transferId: string | null;
  /** It is not whole in browser storage, so no lobby can offer all of it. */
  tabOnly: boolean;
  /** Not all of it reached the host while the take ran. For a host's own: no save put it into the folder, and none can. */
  notArrived: boolean;
  /** When its take started on this device. */
  startedAtMs: number;
}

type BackupStatuses = ReturnType<typeof latestBackupStatuses>;

/** The host saved this file and verified it. */
export function isBackupSaved(f: GuestBackupFile, latest: BackupStatuses): boolean {
  return f.transferId !== null && latest.get(f.transferId) === 'saved';
}

/** Everything recorded here in this visit is confirmed by the host. */
export function reachedHost(s: { backupUnsent: boolean; backupTransfers: readonly BackupTransfer[] }): boolean {
  return !s.backupUnsent && [...latestBackupStatuses(s.backupTransfers).values()].every((status) => status === 'saved');
}

/** This tab holds the only whole copy of this file. */
function isUnsafe(f: GuestBackupFile, latest: BackupStatuses): boolean {
  return f.tabOnly && f.notArrived && !isBackupSaved(f, latest);
}

function transferIdOf(blob: Blob): string | null {
  return blob instanceof File && parseBackupName(blob.name) !== null ? blob.name : null;
}

/** One reading of how this device is coping with the take it is recording. */
export interface LoadSample {
  /** Audio the WAV master had to pad with silence so far in this take, in ms. */
  audioDroppedMs: number;
  /** The browser reports a live video encoder as limited by the processor. */
  cpuLimited: boolean;
}

export type PresentSource = File | File[] | 'rear-camera';

/**
 * What THIS browser can actually record. Sent as `recording-capability` right
 * after `role-assigned` and again on every `peer-joined`, so every peer —
 * including a late joiner — learns it. Pure and exported so it's testable
 * without a full hook harness, the same seam as `shouldFollowHostRecording`.
 */
export function computeRecordingCapability(ua?: string): { mp4: boolean; wav: boolean; note?: BrowserNote } {
  const mp4 = pickRecordingMime() !== null;
  const wav = isPcmCaptureSupported();
  const note = hostTagNote(ua);
  return { mp4, wav, ...(note ? { note } : {}) };
}

/**
 * Where to go when the peer's socket closes.
 *
 * An in-progress recording MUST hold its phase. Moving to 'peer-left' unmounts
 * CallStage, removing the "End & save" button — the only thing that closes the
 * file handle — so a two-second wifi blip used to leave two zero-byte MP4s.
 * Extracted as a pure function so this specific decision is testable without a
 * full hook harness; it is the highest-consequence branch in the file.
 */
/** Phases a live media event must never drag the room out of. */
const TERMINAL_PHASES = new Set<RoomPhase>(['recording', 'finalizing', 'done', 'left', 'full', 'replaced', 'removed', 'refused', 'error']);

export function phaseOnPeerLeft(phase: RoomPhase): RoomPhase {
  return phase === 'recording' || phase === 'finalizing' || phase === 'done' ? phase : 'peer-left';
}

/** The reason the Room gave for a refused join, when this page has words for it. */
function refusalOf(reason: string): 'locked' | 'refused' | 'busy' | 'passcode' | null {
  return reason === 'locked' || reason === 'refused' || reason === 'busy' || reason === 'passcode' ? reason : null;
}

/**
 * What a TERMINAL server close does to the room.
 *
 * Same rule as phaseOnPeerLeft, and for the same reason: switching phase
 * unmounts CallStage, which takes "End & save" with it, and that button is the
 * only thing that closes the file handles. This path used to switch
 * unconditionally, so a 4001/4002/4003 arriving mid-recording left every file
 * at zero bytes. Returning null means "hold the phase, show a notice instead".
 */
export function phaseOnFatalClose(phase: RoomPhase, code: number): { phase: RoomPhase } | null {
  if (phase === 'recording' || phase === 'finalizing') return null;
  if (code === WS_CLOSE_REPLACED) return { phase: 'replaced' };
  if (code === WS_CLOSE_REMOVED) return { phase: 'removed' };
  if (code === WS_CLOSE_NOT_ADMITTED) return { phase: 'refused' };
  return code === WS_CLOSE_CAPACITY_FULL
    ? { phase: 'full' }
    : { phase: 'not-found' }; // invalid (4002) or expired (4003) slug
}

/**
 * Whether a terminal server close ends this tab's capture before the terminal
 * screen shows.
 *
 * Only a guest's capture that is still starting. It runs into this browser's
 * backup from the host's Record, but reaches 'recording' only once its channel
 * to the host has opened; until then there is no call screen to hold and no
 * button that ends it, and with the room gone the host's stop cannot arrive.
 * One that has reached 'recording' or 'finalizing' is held by
 * phaseOnFatalClose, and a host's take is never ended from here: End & save
 * is what closes its files.
 */
export function endsCaptureOnFatalClose(role: Role | null, capturing: boolean, phase: RoomPhase): boolean {
  return role === 'guest' && capturing && phase !== 'recording' && phase !== 'finalizing';
}

/**
 * Should this peer start its own capture when a `recording-started` arrives?
 *
 * Pure and exported because every branch here is a silent failure if it is
 * wrong: follow when we shouldn't and a producer ends up in the recording;
 * don't follow when we should and the host records itself talking to an
 * unrecorded guest, which nobody notices until playback.
 *
 * An older tab may still send it; nothing here reacts to a message that is not
 * from the host.
 */
export function shouldFollowHostRecording(opts: {
  from: Role;
  role: Role | null;
  producer: boolean;
  alreadyRecording: boolean;
}): boolean {
  if (opts.from !== 'host') return false;
  if (opts.producer) return false; // present to run the session, never recorded
  if (opts.role !== 'guest') return false;
  return !opts.alreadyRecording;
}

/**
 * Where to go when a peer (re)joins. 'peer-left' must be recoverable — the peer
 * may simply have reconnected — or a blip strands the session permanently.
 */
export function phaseOnPeerJoined(phase: RoomPhase): RoomPhase {
  return phase === 'waiting' || phase === 'peer-left' ? 'connecting' : phase;
}

/**
 * Where to go when role is assigned. Move to 'waiting' only if alone in the
 * room; stay 'connecting' if peers are already present. Never downgrade
 * established calls or terminal states.
 */
export function phaseOnRoleAssigned(currentPhase: RoomPhase, anyoneHere: boolean): RoomPhase {
  if (currentPhase === 'connecting' || currentPhase === 'waiting') {
    return anyoneHere ? 'connecting' : 'waiting';
  }
  return currentPhase;
}

/** How long a guest's first connection may take. */
export const CONNECT_GIVE_UP_MS = 25_000;
/** How long after that to ask again while a take is about to begin, and how long after a count its take may still come. */
const TAKE_BEGINS_MS = 5_000;

/**
 * Whether this page waits for a first connection that it may give up. Only a
 * guest's: a host stays in their room, and a producer or a view link (an OBS
 * source) goes on trying. With no host here there is no call to miss yet.
 */
export function waitsForFirstConnection(s: Pick<RoomState, 'phase' | 'role' | 'remotePeers'>): boolean {
  return s.phase === 'connecting' && s.role === 'guest' && s.remotePeers.some((r) => r.role === 'host');
}

/**
 * Compute recordingError when a peer joins.
 * Clear stale error if recovering from peer-left or if a host re-joins.
 */
export function recordingErrorOnPeerJoined(
  phase: RoomPhase,
  remoteRole: Role | null,
  currentError: string | null
): string | null {
  if (phase === 'peer-left' || remoteRole === 'host') return null;
  return currentError;
}

/**
 * Forget the recording channels that arrived while no take was running.
 *
 * Stale channels are deliberately NOT closed: closing them while the guest's
 * old take is ending forces ChunkSender.drain() to poll until its 30 s hard
 * cap. Leaving them open lets the guest drain queued bytes immediately into
 * the unbound channel.
 */
export function forgetPreTakeGuestChannels(pending: { current: PendingRecordingChannel[] }): void {
  pending.current = [];
}

/** Whether any pending channel names a file this journal holds. */
export function canResumeFrom(journal: TakeJournal, pending: PendingRecordingChannel[]): boolean {
  const keys = new Set(journal.notes.files.map((f) => f.key ?? f.file));
  return pending.some((p) => {
    const kind = recordingChannelKind(p.channel.label);
    if (kind.base.startsWith(DATA_CHANNEL_RECORDING_SCREEN)) return false;
    return keys.has(kind.key ?? p.peerId);
  });
}

/**
 * Handle host recording-started signal for a guest peer.
 * If already recording, ends the current take cleanly (flushing and keeping backup)
 * before starting the new take with a fresh recordingId.
 */
export async function handleGuestRecordingStarted(opts: {
  recordingRef: { current: RecordingHandles | null };
  endRecording: () => Promise<void>;
  beginGuestRecording: () => Promise<void>;
}): Promise<void> {
  if (opts.recordingRef.current) {
    // The host has started another take, so no report waits for this one's
    // closing clock estimate. Nothing would answer it, and the new capture
    // would start three seconds late.
    opts.recordingRef.current.clockSync?.stop();
    delete opts.recordingRef.current.clockSync;
    await opts.endRecording();
  }
  await opts.beginGuestRecording();
}

/**
 * What a host reads when the folder of their own press of Record, or their
 * choice of one, fails. Everywhere else these names are not about a folder, or
 * pressing Record is not the way on.
 */
function folderErrorMessage(e: unknown, next?: string): string {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return `Permission to write to that folder was denied. ${next ?? 'Press Record again and choose a folder you own.'}`;
  }
  if (name === 'NotFoundError' || name === 'InvalidStateError') {
    return `That folder is not there any more. ${next ?? 'Press Record and choose a folder.'}`;
  }
  return recordingErrorMessage(e);
}

const takeHadStarted = (dir: FsDirectoryHandle | null) =>
  `This take had already started, so it is saved in ${dir?.name || 'your folder'}. Choose the new folder again after the take.`;

/** The screens a tab does not come back from. */
const FINAL_PHASES: RoomPhase[] = ['full', 'replaced', 'removed', 'refused', 'not-found', 'error'];

/** What went wrong, as the error itself says or as its name does. The names of a lost folder say it only for a failed start. */
export function problemOf(e: unknown): ProblemReason {
  const { reason, name } = (e ?? {}) as { reason?: ProblemReason; name?: string };
  if (reason) return reason;
  switch (name) {
    case 'DiskFullError':
      return 'disk-full';
    case 'FolderLostError':
      return 'folder-lost';
    case 'UnsupportedCodecError':
      return 'cannot-record';
    case 'ConnectionTimeoutError':
    case 'ChannelNeverOpenedError':
    case 'StreamAbandonedError':
      return 'not-reaching-host';
    case 'ShareTurnedAwayError':
      return 'screen-not-reaching';
    default:
      return 'failed';
  }
}

/** An error as the four fields of the state. */
const problemFrom = (e: unknown) =>
  problem(problemOf(e), recordingErrorMessage(e), (e as { who?: ProblemWho } | null)?.who);

/** The same for an error on a guest's channel: one that says no more than that it failed is about that guest. */
const guestProblem = (e: unknown, guest: string | undefined) => {
  const p = problemFrom(e);
  return p.recordingReason === 'failed' ? problem('guest-failed', p.recordingError, guest) : p;
};

/** A share is being recorded: what was said of one that was not, or that did not reach the host, is over. */
const shareRecorded = (s: RoomState): RoomState =>
  asksToShareAgain(s.recordingReason) && s.recordingError !== EARLIER_SCREEN_NOT_SAVED ? { ...s, ...NO_PROBLEM } : s;

/** This take met a full disk: kept for the rest of the visit. */
const noteDiskFull = (s: RoomState, take: number): Pick<RoomState, 'diskFullTakes'> => ({
  diskFullTakes: s.diskFullTakes.includes(take) ? s.diskFullTakes : [...s.diskFullTakes, take],
});

/** What a take starts without. */
const NOTHING_SAID = { ...NO_PROBLEM, quietProblems: {}, unprotectedRecording: false };

/** What went wrong in a take, put on the page. A guest's take has no number, and writes to no folder. */
const withProblem = (s: RoomState, p: ReturnType<typeof problem>): RoomState => ({
  ...s,
  // A quiet one takes no other problem off the page.
  ...(isQuiet(p.recordingReason) && s.recordingReason && s.recordingReason !== p.recordingReason ? {} : p),
  ...(p.recordingReason === 'no-wav' || p.recordingReason === 'send-later-refused'
    ? { quietProblems: { ...s.quietProblems, [p.recordingReason]: p.recordingError } }
    : {}),
  ...(p.recordingReason === 'disk-full' && s.take > 0 && (s.phase === 'recording' || s.phase === 'finalizing')
    ? noteDiskFull(s, s.take)
    : {}),
});

/** A folder's alert as the screen shows it, and the problem it took the place of. */
type FolderAlert = {
  text: string;
  replaced: Pick<RoomState, keyof typeof NO_PROBLEM>;
};


/** How far a screen's file may be behind its recorder: more than two pieces at the highest bitrate. */
const MAX_BYTES_BEHIND = 16 * 1024 * 1024;

/** What the state says while this page presents nothing. */
const NOT_PRESENTING = { screenSharing: false, presentingRearCamera: false, localScreenStream: null, slides: null };

/** Why a take could not be deferred: only a backup on disk can be sent after it. */
const SEND_LATER_REFUSED = 'This browser can’t send later. It sends your recording while it records.';

// Turn a recording failure into something the user can act on. Anything not
// recognised still surfaces its message rather than being swallowed.
export function recordingErrorMessage(e: unknown): string {
  const name = (e as { name?: string })?.name;
  if (name === 'ConnectionTimeoutError') {
    return "Couldn't connect to the host, so your camera isn't reaching their recording. Your in-browser backup is still recording.";
  }
  if (name === 'StreamAbandonedError') {
    return 'Upload backlog exceeded — upload stopped to protect the recording. Your full copy is saved locally (backup).';
  }
  if (name === 'UnsupportedCodecError') {
    return 'This browser cannot record MP4. Use a Chromium browser such as Google Chrome.';
  }
  if (name === 'ChannelNeverOpenedError' || name === 'GuestLimitError') {
    return (e as Error).message;
  }
  if (name === 'ShareTurnedAwayError') return SCREEN_NOT_REACHING;
  if (name === 'DiskFullError') {
    return 'Disk full — recording stopped. Free up space, then press End & save to keep what was recorded.';
  }
  const msg = e instanceof Error ? e.message : String(e);
  return `Recording failed: ${msg}`;
}

// Resolve once the channel is open. Attach the listener BEFORE checking
// readyState so a channel that opens between the two can't be missed.
/**
 * Wait for a DataChannel to open, or fail loudly.
 *
 * The unbounded version was survivable while recording was a button the user
 * pressed: nothing happened, and they could see that and press it again. Now
 * the guest starts automatically, so a channel that never opens — host pressed
 * Record mid-ICE-restart, connection still coming up — left the guest showing
 * "being recorded" while recording nothing at all, with no error anywhere.
 */
/** Minimum gap between automatic reconnects triggered by a repeated ICE failure. */
export const ICE_RECONNECT_COOLDOWN_MS = 120_000;

/** How long a guest's page reads "Sending your last few seconds" for the host's word on files that have all left it. */
const HOST_WORD_WAIT_MS = 1000;

export function waitForOpen(channel: RTCDataChannel, timeoutMs = 15_000): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (channel.readyState === 'open') return resolve();
    if (channel.readyState === 'closed') return reject(new ChannelNeverOpenedError());
    const timer =
      Number.isFinite(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => reject(new ChannelNeverOpenedError()), timeoutMs)
        : null;
    // A channel that closes before opening never will (its connection was rebuilt).
    channel.addEventListener(
      'close',
      () => {
        if (timer) clearTimeout(timer);
        reject(new ChannelNeverOpenedError());
      },
      { once: true }
    );
    channel.addEventListener(
      'open',
      () => {
        if (timer) clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

export class ChannelNeverOpenedError extends Error {
  constructor() {
    super('The recording connection never opened. Check the connection and try again.');
    this.name = 'ChannelNeverOpenedError';
  }
}

export function phaseOnConnectionStateChange(
  currentPhase: RoomPhase,
  connectionState: RTCPeerConnectionState
): RoomPhase {
  if (connectionState === 'connected') {
    return TERMINAL_PHASES.has(currentPhase) ? currentPhase : 'in-call';
  }
  return currentPhase;
}

export function phaseOnRemoteStream(currentPhase: RoomPhase): RoomPhase {
  return currentPhase;
}

/**
 * The stream this browser sends and records to MP4: the camera plus, once the
 * media board exists, its mic+pads mix in place of the raw mic, so the MP4 holds
 * what everyone heard. The WAV master is fed the raw mic separately.
 */
function withBoardAudio(localStream: MediaStream, board: MediaBoard | null): MediaStream {
  const mix = board?.outputTrack;
  return mix ? new MediaStream([...localStream.getVideoTracks(), mix]) : localStream;
}

export function setupJoinerNegotiation(
  peers: Iterable<PeerConnection>,
  asProducer: boolean,
  localStream: MediaStream,
  screenStream?: MediaStream | null
): void {
  if (asProducer) {
    for (const p of peers) {
      p.createControlChannel();
      p.addTransceiver('audio', { direction: 'recvonly' });
      p.addTransceiver('video', { direction: 'recvonly' });
    }
  } else {
    for (const p of peers) {
      p.createControlChannel();
      p.setLocalStream(localStream);
      if (screenStream) {
        for (const track of screenStream.getTracks()) {
          if (track.readyState !== 'ended') {
            p.addTrack(track, screenStream);
          }
        }
      }
    }
  }
}

export function startConnectWatchdog(
  peer: {
    rawConnection?: RTCPeerConnection | null;
    connectionState: RTCPeerConnectionState | null;
    restartIce: () => void;
  },
  opts: {
    iceRestarted: () => boolean;
    setIceRestarted: (val: boolean) => void;
    onWarn?: (msg: string) => void;
    timeoutMs?: number;
  }
): ReturnType<typeof setTimeout> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  return setTimeout(() => {
    // A closed connection (replaced or dropped) reads null: a warning now would outlive every live one.
    if (
      peer.connectionState !== null &&
      peer.connectionState !== 'connected' &&
      peer.connectionState !== 'closed' &&
      !opts.iceRestarted()
    ) {
      opts.setIceRestarted(true);
      opts.onWarn?.('Connection lost — retrying…');
      peer.restartIce();
    }
  }, timeoutMs);
}

export const MAX_RELAYED_MARKERS = 1000;
/** How many peers' "echo cancellation on" and titles a tab remembers. A peer id is new on every reconnect. */
const MAX_ECHO_PEERS = 64;

/**
 * Whether a take's warning says its crash copy is gone. The reason is asked as
 * well as the journal's flag because one file's crash copy can stop, on a
 * commit that never answers, without the whole journal dying, and because the
 * host's own files are in no journal: their Backup is the crash copy.
 */
function lostCrashCopy(reason: ProblemReason, journal?: { dead: boolean } | null): boolean {
  return reason === 'no-crash-copy' || journal?.dead === true;
}

/** The last saved take's sync.json or chapters are in no folder. */
const sidecarsOnlyHere = (s: RoomState) => !s.sidecarFiles && Boolean(s.syncReportUrl || s.chaptersUrl);

/** Without the entry of this take: one that goes on from its crash copy after a failed save ends twice, and is one take. */
const otherTakes = (takes: TakeEntry[], h: { take?: number | undefined; hostStartMs?: number | undefined }) =>
  takes.filter((t) => t.take !== (h.take ?? 1) || t.startedAt !== h.hostStartMs);

export function useRoom(slug: string) {
  const [state, setState] = useState<RoomState>({
    phase: 'checking',
    role: null,
    localStream: null,
    remoteStream: null,
    remotePeers: [],
    links: {},
    leftInTake: [],
    remoteScreens: [],
    remoteScreenStream: null,
    localScreenStream: null,
    slides: null,
    localName: '',
    screenSharing: false,
    camAfterShare: null,
    error: null,
    connectFailed: false,
    ...NO_PROBLEM,
    quietProblems: {},
    unrecordedScreens: [],
    connectionWarning: null,
    micWarning: null,
    hostMuted: false,
    helpAsk: null,
    messages: [],
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    backupBytes: null,
    wavBackupBytes: null,
    drained: true,
    backupQueued: false,
    heldInTab: false,
    lastTakeBackups: [],
    earlierTakeBackups: [],
    lastTakeRecorded: true,
    recordedHere: false,
    syncReportUrl: null,
    sidecarFiles: null,
    markers: [],
    chaptersUrl: null,
    summary: null,
    takes: [],
    peerRecording: false,
    peerRecordingSeq: 0,
    take: 0,
    notRecorded: false,
    refusal: null,
    access: null,
    door: null,
    lowPower: false,
    incomingVideoOff: false,
    sendLater: false,
    handRaised: false,
    reactions: new Map(),
    capabilities: {},
    finalizingGuests: [],
    backupTransfers: [],
    backupUnsent: false,
    unprotectedRecording: false,
    resumeOffer: null,
    diskFullTakes: [],
    safeCopy: false,
    takeNotice: null,
    recoveryBusy: false,
    incomingScript: null,
    look: {},
    countdownEndsAt: null,
    folderName: null,
    folderRefused: false,
  });
  // Peer ids whose camera recording channel has arrived for the take in
  // progress, or whose channels the resume that continued it bound.
  const [toldPeers, setToldPeers] = useState<string[]>([]);

  const signalRef = useRef<SignalClient | null>(null);
  // One PeerConnection per REMOTE peer (full mesh). peerRef stays as "the
  // primary peer" so the recording paths and screen share, which are inherently
  // host<->one-guest today, keep working unchanged.
  const peersRef = useRef<Map<string, PeerConnection>>(new Map());
  const peerRef = useRef<PeerConnection | null>(null);
  const myPeerIdRef = useRef<string | null>(null);
  const myOrdinalRef = useRef<number>(0);
  const localNameRef = useRef<string>('');
  const mediaRef = useRef<MediaManager | null>(null);
  const switchableMediaRef = useRef<SwitchableMedia | null>(null);
  const roleRef = useRef<Role | null>(null);
  /** Recording channels that arrived while no take was running; a resume binds them. */
  const pendingChannelsRef = useRef<PendingRecordingChannel[]>([]);
  // The interrupted take this browser can still continue, found after a reload.
  const resumeJournalRef = useRef<TakeJournal | null>(null);
  // The crash copy of the last save that failed. While `resumeJournalRef` holds it too, its offer stands.
  const failedSaveRef = useRef<TakeJournal | null>(null);
  // The host's own files of that save that only this tab holds whole, by their names in the folder.
  const tabOnlyFilesRef = useRef(new Map<string, Blob>());
  /** What `lastTakeBackups` becomes when the offer of a failed save is left for later. */
  const leftOnlyHereRef = useRef<GuestBackupFile[]>([]);
  // The files that save left to be closed.
  const failedFilesRef = useRef<Promise<unknown>>(Promise.resolve());
  // The crash copies the host left for later, by name: not offered again in this visit.
  const leftForLaterRef = useRef(new Set<string>());
  // One flag for Resume and Save: both work on the same crash copy, so neither
  // may start while either runs.
  const recoveryBusyRef = useRef(false);
  // This browser holds no crash copy of the room that could be continued:
  // storage was read and has none, or a save from the call removed it. Only a
  // host tab ever sets it.
  const nothingToResumeRef = useRef(false);
  // The connections a stop sent for a leftover take has reached.
  const stoppedPeersRef = useRef<Set<string>>(new Set());
  // The screen recording channel a connection sent while no take was running.
  // Nothing binds such a channel, so after a resume that share is recorded
  // only once it is started again, and the host is told whose it is. Kept by
  // connection, so a mark goes when its connection does; and a take that
  // starts closes the offer, which only a new join brings back, and a join
  // rebuilds every connection.
  const idleScreensRef = useRef(new WeakMap<PeerConnection, RTCDataChannel>());
  /** Who sent one, by peer id, with their name then: the stretch until the resume is missing also when they stopped or left before it. */
  const idleSharersRef = useRef(new Map<string, string>());
  // The sharers a resume named as not recorded, by peer id: `unrecordedScreens`
  // holds their names.
  const unrecordedScreensRef = useRef(new Map<string, string>());
  const recordingRef = useRef<RecordingHandles | null>(null);
  /** One object for each ended take of this visit that is `backupUnsent`. */
  const unsentTakesRef = useRef(new Set<object>());
  /** A share that this browser did not record (`screenMissed`): of the last take, or only of an earlier one, which is said again after leaving. */
  const missedShareRef = useRef<'last' | 'earlier' | null>(null);
  // The host take this guest is following, learned from `recording-started` or
  // from the host's acks. A host that resumes re-announces the same take.
  const hostTakeIdRef = useRef<string | null>(null);
  // The takes this page has ended. The room is told again when a stop was dropped with the connection.
  const endedTakesRef = useRef(new Set<string>());
  // The Room said that the host dropped out of the take this page is still recording.
  const hostLeftTakeRef = useRef(false);
  // A take the host has started and this guest has not, because it is still closing an earlier one.
  // Emptied by its start, the host's stop, a Room with no take running, being left out, leaving and a terminal close.
  const nextTakeRef = useRef<object | null>(null);
  const endingRef = useRef<Promise<void>>(Promise.resolve());
  /** Something waits for the take that ends now: a next take, a Leave. Its guest does not wait for the host's word then. */
  const hurryRef = useRef(() => {});
  const phaseRef = useRef<RoomPhase>('checking');
  /** Somebody was connected to this page since it joined. */
  const everConnectedRef = useRef(false);
  /** When the wait for a first connection began; null outside `connecting` and at the door. */
  const connectSinceRef = useRef<number | null>(null);
  /** Why two networks cannot meet: a firewall, although there is a relay, or a server with no relay. */
  const cannotConnectRef = useRef<'relay' | 'no-relay'>('no-relay');
  // endRecording is memoised per room, so it reads peer names through this
  // rather than a stale `state` closure.
  const remotePeersRef = useRef<RemotePeer[]>([]);
  const capabilitiesRef = useRef<RoomState['capabilities']>({});
  // Peers that said their microphone has echo cancellation on. Written where
  // the message arrives, and kept after a peer leaves: a take's notes are
  // written at its end, when a guest may be gone.
  const echoPeersRef = useRef(new Set<string>());
  // Each peer's title from their latest presence, by peer id. Written where the
  // message arrives and kept after a peer leaves, for the same reason.
  const titlesRef = useRef(new Map<string, string>());
  const localStreamRef = useRef<MediaStream | null>(null);
  const micOnRef = useRef(true);
  const camOnRef = useRef(true);
  // Mirrors `state.camAfterShare` for setCam and the end of the share, which read refs.
  const camAfterShareRef = useRef<boolean | null>(null);
  const screenSharingRef = useRef(false);
  // A present that is still waiting for its source: a picker, a file, a deck.
  const presentPendingRef = useRef(false);
  // This page has stopped its camera, microphone and shared screen: a source
  // that is ready later is stopped, not added to the call. The room may still
  // be open, while a Leave is still sending the recording.
  const releasedRef = useRef(false);
  const lowPowerRef = useRef(false);
  const incomingVideoOffRef = useRef(false);
  // Written by setSendLater itself: a take that starts before the next render reads it.
  const sendLaterRef = useRef(false);
  // Written by setHandRaised itself: sendPresence reads it, and a join or a
  // reconnect may send presence before the next render.
  const handRaisedRef = useRef(false);
  // What the tiles show, written where a reaction is taken: a burst of them
  // is judged one by one against this, without waiting for a render.
  const reactionsRef = useRef<ShownReactions>(new Map());
  const companionRef = useRef(false);
  // Mirrors `state.notRecorded` for the socket handlers and beginGuestRecording,
  // which read refs.
  const notRecordedRef = useRef(false);
  const screenTrackRef = useRef<MediaStreamTrack | null>(null);
  // The local screen share gets its OWN MediaStream (distinct id) so the remote
  // peer's ontrack receives it as a separate stream, not appended to the camera.
  const screenStreamRef = useRef<MediaStream | null>(null);
  const customStopRef = useRef<(() => void) | null>(null);
  const backupUrlRef = useRef<string | null>(null);
  const wavBackupUrlRef = useRef<string | null>(null);
  // Mirror the state of the same names: a send, the host's word on a screen and
  // a download can each come between two renders.
  const lastTakeBackupsRef = useRef<GuestBackupFile[]>([]);
  const earlierTakeBackupsRef = useRef<GuestBackupFile[]>([]);
  const downloadedBackupUrlsRef = useRef(new Set<string>());
  const syncReportUrlRef = useRef<string | null>(null);
  const chaptersUrlRef = useRef<string | null>(null);
  const markersRef = useRef<ChapterMarker[]>([]);
  const relayedMarkersCountRef = useRef(0);
  const messagesRef = useRef<ChatMessage[]>([]);
  // Host's recording start, mirrored here so a marker can be positioned the
  // instant it arrives rather than at finalize.
  const hostStartRef = useRef<number | null>(null);
  const fatalCloseRef = useRef(false);
  // The Room closed this tab with 4007. Written by the close handler itself:
  // Stop and save reads it the moment it is pressed. Never cleared, because
  // every way on from a removed tab reloads the page or leaves it.
  const removedRef = useRef(false);
  const lastIceReconnectRef = useRef(0);
  const boardRef = useRef<MediaBoard | null>(null);
  // Kept for the takes that follow: showDirectoryPicker needs transient user
  // activation, so a take could not prompt again from a non-click path.
  const dirRef = useRef<FsDirectoryHandle | null>(null);
  const backupIntakeRef = useRef<BackupIntake | null>(null);
  // The offers the host was last shown, as handed back by the intake: accept
  // takes those and only those, so an offer that arrives after the click does
  // not get a file the host never saw.
  const backupShownRef = useRef<BackupTransfer[]>([]);
  const backupSendsRef = useRef<BackupSend[]>([]);
  const takeRef = useRef(0);
  // Anything that went wrong during a take — a recording error, a connection
  // warning or what `markTakeTrouble` reports, even one that later cleared —
  // means its backup may hold the only complete copy, so it must not be marked
  // finalized. Reset as a take starts.
  const takeTroubleRef = useRef(false);
  // A Record click, from its count until its take has started or been
  // dropped: a press while the countdown is up is the same press again.
  const startingRef = useRef(false);
  // A folder window is open: a second press must not open another.
  const choosingRef = useRef(false);
  // The countdown's resolver, so cancelling or leaving frees startingRef.
  const countdownSettleRef = useRef<((go: boolean) => void) | null>(null);
  // Ends a guest's countdown when no take follows it: the host's tab may close in the middle of one.
  const countdownExpiryRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** When a guest's last count ends or ended; null once it is cancelled. Its take starts only when the host has opened the files. */
  const countEndsAtRef = useRef<number | null>(null);
  // The host's record of who was told that the take in progress was being
  // recorded. Made when a take is announced, so no other tab ever has one.
  const noticeLogRef = useRef<NoticeLog | null>(null);
  // The folder alert last shown in recordingError and the alert it replaced,
  // so a good pick puts the replaced one back and clears only its own message.
  const folderAlertRef = useRef<FolderAlert | null>(null);

  /** The one writer of the folder and of its name on screen, so the two never disagree. */
  const setFolder = useCallback((dir: FsDirectoryHandle | null) => {
    dirRef.current = dir;
    const folderName = dir && (dir.name || 'your folder');
    setState((s) => {
      const folderRefused = !dir && s.folderRefused;
      return s.folderName === folderName && s.folderRefused === folderRefused ? s : { ...s, folderName, folderRefused };
    });
  }, []);

  const sayFolder = useCallback((msg: string) => {
    const prev = folderAlertRef.current;
    const next: FolderAlert = { text: msg, replaced: NO_PROBLEM };
    folderAlertRef.current = next;
    setState((s) => {
      // Keep the first replaced alert across consecutive folder alerts; if
      // anything else changed recordingError in between, remember that instead.
      const { recordingError, recordingReason, recordingWho, recordingFolder } = s;
      next.replaced =
        prev && recordingError === prev.text
          ? prev.replaced
          : { recordingError, recordingReason, recordingWho, recordingFolder };
      return { ...s, ...problem('folder', msg) };
    });
  }, []);

  const clearFolderAlert = useCallback(() => {
    const alert = folderAlertRef.current;
    if (!alert) return;
    folderAlertRef.current = null;
    setState((s) => (s.recordingError === alert.text ? { ...s, ...alert.replaced } : s));
  }, []);

  /** This sharer's next share is recorded, or they left: the host's line stops naming them. */
  const forgetUnrecordedScreen = useCallback((peerId: string) => {
    // The end of the take empties the list; a shorter one while it is saved would sound the alarm.
    if (phaseRef.current === 'finalizing') return;
    if (!unrecordedScreensRef.current.delete(peerId)) return;
    const unrecordedScreens = [...unrecordedScreensRef.current.values()];
    setState((s) => ({ ...s, unrecordedScreens }));
  }, []);

  /** A guest's `heldInTab` as it is now. A running take's own Backup counts, whatever became of an older file. */
  const guestHeldInTab = useCallback(() => {
    const latest = latestBackupStatuses(backupSendsRef.current.map((b) => b.item));
    return (
      Boolean(recordingRef.current?.backup) ||
      [...lastTakeBackupsRef.current, ...earlierTakeBackupsRef.current].some(
        (f) => isUnsafe(f, latest) && !downloadedBackupUrlsRef.current.has(f.url)
      )
    );
  }, []);

  /** Offer `made` as the last take's backups. Of the takes before it only what the host lacks stays, or what this tab must not lose, and every other link is let go of. */
  const offerBackups = useCallback((made: GuestBackupFile[]) => {
    const latest = latestBackupStatuses(backupSendsRef.current.map((b) => b.item));
    const before = [...earlierTakeBackupsRef.current, ...lastTakeBackupsRef.current];
    const earlierTakeBackups = before.filter(
      (f) =>
        (f.notArrived && !isBackupSaved(f, latest)) ||
        // The notice about an offer that was turned down tells the guest to download the file here.
        (f.tabOnly && f.transferId !== null && latest.has(f.transferId) && !isBackupSaved(f, latest))
    );
    for (const f of before) if (!earlierTakeBackups.includes(f)) URL.revokeObjectURL(f.url);
    lastTakeBackupsRef.current = made;
    earlierTakeBackupsRef.current = earlierTakeBackups;
    return { lastTakeBackups: made, earlierTakeBackups };
  }, []);

  /** The person pressed a download link. The file stays on offer: a press does not say that it was saved. */
  const markBackupDownloaded = useCallback(
    (url: string) => {
      downloadedBackupUrlsRef.current.add(url);
      if (roleRef.current !== 'guest') return;
      const heldInTab = guestHeldInTab();
      setState((s) => ({ ...s, heldInTab }));
    },
    [guestHeldInTab]
  );

  const takeRuns = useCallback(() => phaseRef.current === 'recording' || phaseRef.current === 'finalizing', []);

  /** This page records a take itself, or is about to. A Present-only device does so only while its screen is being recorded. */
  const capturing = useCallback(() => {
    if (nextTakeRef.current) return true;
    const h = recordingRef.current;
    return h !== null && !h.ending && (!companionRef.current || Boolean(h.screenRecorder));
  }, []);

  /** Ask for the recordings folder. Must run inside a click. Never throws: a failure is said in `recordingError` and keeps any prior folder. */
  const chooseFolder = useCallback(async () => {
    if (choosingRef.current || startingRef.current || recoveryBusyRef.current || takeRuns()) return;
    choosingRef.current = true;
    try {
      const picked = await pickRecordingDirectory();
      // A take keeps the folder it began in. A count has not taken one yet.
      const h = recordingRef.current;
      if (h) {
        sayFolder(takeHadStarted(h.dir ?? dirRef.current));
        return;
      }
      setFolder(picked);
      clearFolderAlert();
    } catch (e) {
      // Dismissing the folder prompt is a normal outcome, not a failure.
      if ((e as { name?: string })?.name === 'AbortError') return;
      const old = dirRef.current;
      setState((s) => ({ ...s, folderRefused: true }));
      sayFolder(folderErrorMessage(e, old ? `Still using ${old.name || 'your folder'}.` : undefined));
    } finally {
      choosingRef.current = false;
    }
  }, [clearFolderAlert, sayFolder, setFolder, takeRuns]);

  const sendPresence = useCallback(() => {
    signalRef.current?.send({
      type: 'presence',
      micOn: micOnRef.current,
      camOn: camOnRef.current,
      screenSharing: screenSharingRef.current,
      // Absent while the hand is down, like every optional field on the wire.
      ...(handRaisedRef.current ? { handRaised: true } : {}),
      ...titleField(),
    });
  }, []);

  const stopScreenShare = useCallback(() => {
    const stream = screenStreamRef.current;
    if (stream) {
      for (const p of peersRef.current.values()) {
        for (const tk of stream.getTracks()) {
          p.removeTrack(tk);
        }
      }
      stream.getTracks().forEach((tk) => tk.stop());
    }
    // A presented file's canvas/video, or the front camera coming back after the rear one.
    const customStop = customStopRef.current;
    customStopRef.current = null;
    try {
      customStop?.();
    } catch {
      /* best effort */
    }
    screenTrackRef.current = null;
    screenStreamRef.current = null;
    const recNow = recordingRef.current;
    if (recNow) {
      void stopScreenRecording(recNow).catch((e: unknown) =>
        setState((s) => withProblem(s, problemFrom(e)))
      );
    }
    if (!screenSharingRef.current) return; // already stopped (avoid double presence)
    screenSharingRef.current = false;
    // "This browser still records it" is over with the share.
    setState((s) => ({ ...s, ...NOT_PRESENTING, ...(s.recordingReason === 'screen-not-reaching' ? NO_PROBLEM : {}) }));
    sendPresence();
  }, [sendPresence]);

  useEffect(() => {
    phaseRef.current = state.phase;
    if (state.phase !== 'connecting' || state.door) connectSinceRef.current = null;
  }, [state.phase, state.door]);

  // phase is a dep so a warning already showing when a take starts counts too.
  // A share that is not recorded counts after its sharer shared again as well:
  // that part of it is in no file, so the host's Backups are kept.
  useEffect(() => {
    const error = state.recordingError;
    if (
      (error && error !== folderAlertRef.current?.text) ||
      state.connectionWarning ||
      state.unrecordedScreens.length > 0 ||
      // A take without a crash copy from its start raises no error, and its Backups are then the only other copy.
      state.unprotectedRecording
    ) {
      takeTroubleRef.current = true;
    }
  }, [state.recordingError, state.connectionWarning, state.unrecordedScreens, state.unprotectedRecording, state.phase]);

  // Read on a timer: a Backup says nothing when a piece reaches the disk.
  useEffect(() => {
    if (state.phase !== 'recording') return;
    const read = () => {
      const h = recordingRef.current;
      const copies = [h?.backup, h?.wavBackup, h?.screenBackup, ...(h?.screenBackups ?? [])].filter((b) => !!b);
      const safeCopy = copies.length > 0 && copies.every((b) => b.wholeOnDisk);
      setState((s) => (s.safeCopy === safeCopy ? s : { ...s, safeCopy }));
    };
    read();
    const timer = setInterval(read, 1000);
    return () => clearInterval(timer);
  }, [state.phase]);

  /** The call screen saw this device fall behind, or no data on this person's own camera or microphone. Counts only while a take runs. */
  const markTakeTrouble = useCallback(() => {
    if (phaseRef.current === 'recording') takeTroubleRef.current = true;
  }, []);

  useEffect(() => {
    remotePeersRef.current = state.remotePeers;
  }, [state.remotePeers]);

  // Host only (a guest's handles have no folder): keep a call-audio copy of every
  // guest who is being recorded, for as long as the take runs. A producer or a
  // companion is never recorded, so neither is copied. A guest's copy starts
  // only once its camera recording channel arrives: a guest opens that channel
  // from the handler that shows it the recording notice, so its arrival is the
  // proof the guest was told. A guest whose browser cannot record never opens
  // the channel, so it is never copied.
  useEffect(() => {
    const rec = recordingRef.current;
    if (state.phase !== 'recording' || !rec) return;
    syncCallCopies(
      rec,
      state.remotePeers.filter(
        (p) => p.role !== 'producer' && !p.companion && !p.notRecorded && toldPeers.includes(p.peerId)
      )
    );
  }, [state.phase, state.remotePeers, toldPeers]);

  useEffect(() => {
    capabilitiesRef.current = state.capabilities;
  }, [state.capabilities]);

  // While a take runs, everyone the room holds gets a line in that record,
  // from the render that first lists them. A line is written once, so a pass
  // over people it already has changes nothing. What their browsers can record
  // is known only while they are here; phase, for those who said it before the take.
  useEffect(() => {
    noticeLogRef.current?.room(
      state.remotePeers.map((p) => ({ ...p, cannotRecord: state.capabilities[p.peerId]?.mp4 === false })),
      Date.now()
    );
  }, [state.remotePeers, state.capabilities, state.phase]);

  useEffect(() => {
    let cancelled = false;
    getRoom(slug)
      .then((meta) => {
        if (cancelled) return;
        setState((s) => (s.phase === 'checking' ? { ...s, phase: meta ? 'lobby' : 'not-found' } : s));
      })
      .catch(() => {
        if (!cancelled) {
          setState((s) =>
            s.phase === 'checking'
              ? {
                  ...s,
                  phase: 'error',
                  error: 'We couldn’t reach the openMeet server. Check your internet connection, then try again.',
                }
              : s
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  /**
   * Record a chapter marker. Position is stamped HERE, on the host clock,
   * relative to the host's recording start — including for markers relayed from
   * the guest. Markers are second-granularity, so the ~10-50ms of relay latency
   * is irrelevant, and stamping locally avoids depending on a peer clock that
   * may be arbitrarily wrong. `at` is when the moment was on this page's own
   * clock (the host began a note that took seconds to type); it is never taken
   * from another participant.
   */
  const recordMarker = useCallback((label: string, from: Role, name?: string, at?: number): ChapterMarker | null => {
    const start = hostStartRef.current;
    if (start === null) return null; // not recording; nothing to anchor to
    const marker: ChapterMarker = {
      atMs: Math.max(0, (at ?? Date.now()) - start),
      label,
      from,
      ...(name ? { name } : {}),
    };
    markersRef.current = [...markersRef.current, marker];
    setState((s) => ({ ...s, markers: markersRef.current }));
    // The recovered take reads its markers from the notes, and the notes are
    // this browser's own storage, so the copy stops at the same cap the relayed
    // markers obey: a long take must not grow take.json without bound, and the
    // take's own list keeps every marker regardless.
    recordingRef.current?.journal?.note((n) => {
      if (n.markers.length < MAX_RELAYED_MARKERS) n.markers = [...n.markers, marker];
    });
    return marker;
  }, []);

  // endRecording is defined below and closes over nothing but refs, but the
  // signal handlers are registered inside join(), which runs first. The ref is
  // the seam.
  const endRecordingRef = useRef<
    (opts?: { from?: 'recording-stop' | 'leave'; internal?: boolean } | boolean) => Promise<void>
  >(async () => {});

  /**
   * Start the guest's capture and open its three egress channels.
   *
   * Driven by the host's relayed `recording-started`, not by a button of its
   * own: the host owns the disk, so the host owns the start. A guest recording
   * on its own schedule streams into a host with no file open, and those bytes
   * are silently discarded.
   */
  const beginGuestRecording = useCallback(async () => {
    // The host set this guest as not recorded. Every way a guest's capture can
    // start comes through here, so this is the one place that decides.
    if (notRecordedRef.current) return;
    let mine: RecordingHandles | undefined;
    const onWarn: OnWarn = (msg, reason = 'failed', who) => {
      // Storage of the last take can answer late, and this take must not be marked by it.
      if (mine && recordingRef.current && recordingRef.current !== mine) return;
      setState((s) => ({
        ...withProblem(s, problem(reason, msg, who)),
        ...(reason === 'no-crash-copy' ? { unprotectedRecording: true } : {}),
      }));
    };
    if (companionRef.current) {
      if (!peerRef.current || recordingRef.current) return;
      const recordingId = crypto.randomUUID();
      takeTroubleRef.current = false;
      fatalCloseRef.current = false;
      setState((s) => ({ ...s, ...NOTHING_SAID, markers: [] }));
      const handles: RecordingHandles = (mine = { recordingId, room: slug, onWarn, guestStartMs: Date.now() });
      recordingRef.current = handles;
      const activeScreen = screenStreamRef.current;
      if (activeScreen && peerRef.current) {
        await startScreenRecording(
          handles,
          activeScreen,
          'guest',
          peerRef.current,
          (e) => setState((s) => withProblem(s, problemFrom(e))),
          localNameRef.current
        );
      }
      if (handles.ending) return;
      setState((s) => ({
        ...s,
        phase: 'recording',
        safeCopy: false,
        takeStartedAt: handles.guestStartMs ?? Date.now(),
        ...(hostLeftTakeRef.current && (handles.screenRecorder || !s.recordingError)
          ? problem('host-gone', handles.screenRecorder ? HOST_GONE_STILL_RECORDING : HOST_GONE)
          : {}),
      }));
      return;
    }
    const mic = localStreamRef.current;
    if (!peerRef.current || !mic || recordingRef.current) return;
    const localStream = withBoardAudio(mic, boardRef.current);
    // The uncompressed master reads the microphone's own track, which nothing
    // else is mixed into.
    const micOnly = switchableMediaRef.current?.micStream ?? mic;
    const recordingId = crypto.randomUUID();
    takeTroubleRef.current = false;
    fatalCloseRef.current = false;
    setState((s) => ({ ...s, ...NOTHING_SAID, markers: [] }));

    const mimeType = pickRecordingMime();
    // RoomView's own alert already says that this browser can't record MP4.
    if (!mimeType) return;
    const backup = new BackupRecorder({ mimeType, stream: localStream, room: slug, onWarn });
    const backupFrom = performance.now();
    backup.start();

    let wavBackup: BackupRecorder | undefined;
    if (isPcmCaptureSupported() && localStream.getAudioTracks().length > 0) {
      wavBackup = new BackupRecorder({
        mimeType: 'audio/wav',
        stream: micOnly,
        room: slug,
        onWarn,
      });
      wavBackup.start();
    }
    // One object from here to the end of the take: what startGuestRecording
    // makes is added to it, so whoever holds it sees `ending`.
    const handles: RecordingHandles = (mine = {
      recordingId,
      guestStartMs: Date.now(),
      backup,
      ...(wavBackup ? { wavBackup } : {}),
    });
    recordingRef.current = handles;
    // The local Backup may be the take's only copy until End & save.
    setState((s) => ({
      ...s,
      heldInTab: true,
      // The host left while this take waited for the one before it.
      ...(hostLeftTakeRef.current ? problem('host-gone', HOST_GONE_STILL_RECORDING) : {}),
    }));

    try {
      // Chrome never negotiates a DataChannel created before this
      // connection's first negotiation finishes — this fires right after
      // 'peer-joined'/'role-assigned', which is exactly when a first offer can
      // still glare, and a guest joining mid-recording can even be pre-ICE.
      // Wait for 'connected' before creating any recording channel.
      // No 15s give-up: if connection or channel is not ready when Record
      // is pressed, keep local backup and start streaming to host when ready.
      // Always wait on the CURRENT connection to the host: a reconnect can
      // replace it while we wait, and the old one never connects or opens.
      const thisTake = () => recordingRef.current === handles && !handles.ending;
      const canCapturePcm = isPcmCaptureSupported() && localStream.getAudioTracks().length > 0;
      let peer: PeerConnection;
      let channel: RTCDataChannel;
      let audioChannel: RTCDataChannel | undefined;
      for (;;) {
        const p: PeerConnection | null = peerRef.current;
        if (p && p.connectionState !== 'connected') {
          let poll: ReturnType<typeof setInterval> | undefined;
          const replaced = new Promise<void>((resolve) => {
            poll = setInterval(() => {
              if (peerRef.current !== p || !thisTake()) resolve();
            }, 500);
          });
          await Promise.race([p.whenConnected(Infinity), replaced]);
          clearInterval(poll);
        }
        if (!thisTake()) return;
        if (!p || peerRef.current !== p || p.connectionState !== 'connected') {
          if (!p) await new Promise((r) => setTimeout(r, 500));
          continue;
        }
        // Three channels, three files: camera MP4, uncompressed WAV, and — while
        // presenting — the screen on its own channel per stretch.
        // recordingId is threaded into the label as a stable key: it survives a
        // full WS reconnect (unlike the DO's fresh-per-socket peerId), so the
        // host's onDataChannel below can route the rebuilt channel back to the
        // same slot/receiver/file it started on.
        const ch = p.createRecordingChannel(recordingId);
        const ach = canCapturePcm ? p.createRecordingAudioChannel(recordingId) : undefined;
        // BEFORE waitForOpen. `open` fires once; waiting first consumed it, so
        // this listener could never fire and the entire resume path
        // (requestResume/resume/answerResume) was unreachable dead code.
        ch.addEventListener('open', () => {
          const h = recordingRef.current;
          if (h) requestResume(h);
        });
        const opened = await waitForOpen(ch, Infinity).then(() => true, () => false);
        if (opened) {
          peer = p;
          channel = ch;
          audioChannel = ach;
          break;
        }
      }
      // The WAV channel is OPTIONAL — StartGuestArgs says so. Awaiting it as a
      // hard prerequisite meant its 15s timeout aborted ALL capture: no camera
      // MP4, no backup recorder, no clock sync, for want of a companion file.
      const audioReady = audioChannel && thisTake()
        ? await waitForOpen(audioChannel).then(
            () => true,
            () => false
          )
        : false;
      if (!thisTake()) {
        for (const c of [channel, audioChannel]) if (c) giveUpGuestChannel(recordingId, c);
        return;
      }
      // shortcut: up to 2 s of a take's start may be only in the Backup of a copy marked delivered, compare lengths if a host ever misses them
      if (performance.now() - backupFrom > 2_000) handles.hostMissesStart = true;
      Object.assign(handles, startGuestRecording({
        recordingId,
        localStream,
        micStream: micOnly,
        channel,
        ...(audioReady && audioChannel ? { audioChannel } : {}),
        backup,
        ...(wavBackup ? { wavBackup } : {}),
        onError: (e) => setState((s) => withProblem(s, problemFrom(e))),
        room: slug,
        onWarn,
        onHostTakeId: (id) => {
          if (thisTake()) hostTakeIdRef.current = id;
        },
      }));
      // Chosen before this take, so none of it is streamed. Only a backup
      // kept on disk can be sent afterwards, so the camera's and the WAV's
      // storage are asked first; without the camera's the take is streamed
      // and the choice is taken back.
      if (sendLaterRef.current) {
        await Promise.all([backup.whenOpen(), wavBackup?.whenOpen()]);
        // A take that ended while storage answered must start nothing more.
        if (!thisTake()) return;
        if (sendLaterRef.current && !deferGuestStreams(handles)) {
          sendLaterRef.current = false;
          setState((s) => ({ ...withProblem(s, problem('send-later-refused', SEND_LATER_REFUSED)), sendLater: false }));
        }
      }
      if (canCapturePcm && !audioReady) {
        setState((s) =>
          withProblem(s, problem('no-wav', 'The uncompressed audio channel did not open — recording video only.'))
        );
      }
      // Already presenting when the host hit Record: capture the screen too, or
      // everything shared before the next toggle is lost.
      const activeScreen = screenStreamRef.current;
      if (activeScreen) {
        await startScreenRecording(
          handles,
          activeScreen,
          'guest',
          peer,
          (e) => setState((s) => withProblem(s, problemFrom(e))),
          localNameRef.current
        );
        if (!thisTake()) return;
      }
      setState((s) => ({ ...s, phase: 'recording', safeCopy: false, takeStartedAt: handles.guestStartMs ?? Date.now() }));
    } catch (e) {
      setState((s) => withProblem(s, problemFrom(e)));
    }
  }, [slug]);

  /**
   * Tell guests that are still recording a take this room does not have.
   *
   * After a host crash the guests keep recording so the host can resume. When
   * the take was saved or deleted from the lobby instead, no socket was open to
   * tell them, and their recording channels arriving here, with no take running
   * and no crash copy that could be continued, are the only sign. The Room
   * relays a stop to everyone in it, so every connection there is counted as
   * told by it: one stop per connection at most, however many channels it opens.
   */
  const stopLeftoverTake = useCallback(() => {
    if (!nothingToResumeRef.current || recordingRef.current) return;
    if (!pendingChannelsRef.current.some((p) => !stoppedPeersRef.current.has(p.peerId))) return;
    stoppedPeersRef.current = new Set(peersRef.current.keys());
    // No id: the take's id went with its crash copy, and a guest ends the take
    // it is in whichever id a stop carries.
    signalRef.current?.send({ type: 'recording-stop', recordingId: '' });
  }, []);

  /**
   * Offer to continue or save this room's interrupted take.
   *
   * Only a crash copy whose notes parsed, whose commits have not stopped and whose
   * take has not ended can be continued: a resume would promise crash safety it
   * cannot keep. A take another tab is still running is not ours to offer either.
   * This runs at every reconnect, so it leaves alone a save that is failing or
   * has failed, whose offer stands until the host chooses.
   */
  const offerResume = useCallback(async () => {
    if (recordingRef.current || roleRef.current !== 'host' || phaseRef.current === 'finalizing') return;
    if (resumeJournalRef.current && resumeJournalRef.current === failedSaveRef.current) return;
    const take = takeRef.current;
    const found = await findTakeJournals();
    const usable = found.filter((j) => j.notesOk && j.notes.room === slug && !j.dead && !j.ended);
    // With no crash copy that could be continued, a guest whose channels are
    // already waiting has nothing to wait for. One that another tab holds is
    // still one: its guests are left alone.
    nothingToResumeRef.current = usable.length === 0;
    stopLeftoverTake();
    const journal = usable.find((j) => !leftForLaterRef.current.has(j.dirName));
    if (!journal || (await isTakeLockHeld(slug))) return;
    // A take that began while storage was being read (Record pressed, or the
    // take resumed from an earlier offer) owns the room from its click: an
    // offer over it would put a second take on top of it.
    if (recordingRef.current || takeRef.current !== take) return;
    resumeJournalRef.current = journal;
    setState((s) => ({
      ...s,
      resumeOffer: {
        take: journal.notes.take,
        canResume: canResumeFrom(journal, pendingChannelsRef.current),
      },
    }));
  }, [slug, stopLeftoverTake]);

  const join = useCallback(
    async (
      lobbyStream: MediaStream,
      displayName: string,
      asProducer = false,
      asCompanion = false,
      initialScreenStream?: MediaStream,
      stereo = false
    ) => {
      // Read once, here: this stream never gets a video track during the call.
      const audioOnly = !asProducer && !asCompanion && lobbyStream.getVideoTracks().length === 0;
      companionRef.current = asCompanion;
      releasedRef.current = false;
      everConnectedRef.current = false;
      // A present-only companion or a producer has no camera or mic: wrapping its empty
      // stream would conjure a silent audio track, which a companion would then send.
      const switchableMedia = asCompanion || asProducer
        ? null
        : new SwitchableMedia(lobbyStream, {
            isRecording: () => phaseRef.current === 'recording',
            onMicWarning: (micWarning) => setState((s) => ({ ...s, micWarning })),
            stereo,
            onTrackReplaced: (kind, newTrack, oldTrack) => {
              for (const p of peersRef.current.values()) {
                if (kind === 'video') {
                  p.replaceCameraTrack(newTrack, oldTrack);
                } else {
                  p.replaceAudioTrack(newTrack);
                }
              }
              const sm = switchableMediaRef.current;
              if (!sm) return;
              setState((s) => ({
                ...s,
                localStream: sm.stream,
                activeMicId: sm.activeMicId,
                activeCamId: sm.activeCamId,
              }));
            },
          });
      switchableMediaRef.current = switchableMedia;
      const localStream = switchableMedia?.stream ?? lobbyStream;

      const media = new MediaManager();
      media.adopt(localStream);
      mediaRef.current = media;
      micOnRef.current = localStream?.getAudioTracks?.()?.some((t) => t.enabled) ?? false;
      camOnRef.current = localStream?.getVideoTracks?.()?.some((t) => t.enabled) ?? false;
      localNameRef.current = displayName;
      fatalCloseRef.current = false;
      if (initialScreenStream) {
        const track = initialScreenStream.getVideoTracks()[0];
        if (track) {
          screenTrackRef.current = track;
          screenStreamRef.current = initialScreenStream;
          screenSharingRef.current = true;
          track.addEventListener('ended', () => stopScreenShare());
        }
      }
      // Stay in 'connecting' until role-assigned reports whether anyone is in
      // the room. Moving to 'waiting' prematurely would flash solo copy when
      // joining an already occupied call.
      setState((s) => ({
        ...s,
        phase: 'connecting',
        ...NO_PROBLEM,
        folderRefused: false,
        localStream,
        localName: displayName,
        companion: asCompanion,
        screenSharing: Boolean(initialScreenStream),
        ...(switchableMedia
          ? {
              isFallbackMedia: switchableMedia.isFallback,
              activeMicId: switchableMedia.activeMicId,
              activeCamId: switchableMedia.activeCamId,
            }
          : {}),
      }));

      let cred: TurnCred;
      try {
        cred = await getTurnCred(slug);
      } catch (e) {
        console.error('turn:cred_failed', e);
        cred = {
          urls: ['stun:stun.cloudflare.com:3478'],
          username: 'stub',
          credential: 'stub',
          ttl: 0,
        };
      }
      if (releasedRef.current) return;
      const iceServers = buildIceServers(cred);
      // Only a turn:/turns: URL can relay; STUN alone can't get through a strict NAT.
      // The response is unvalidated JSON, and this must never break a join.
      const hasRelay = Array.isArray(cred.urls) && cred.urls.some((u) => /^turns?:/i.test(u));
      cannotConnectRef.current = hasRelay ? 'relay' : 'no-relay';

      const hostToken = getHostToken(slug);
      const signal = new SignalClient({
        slug,
        ...(asProducer ? { producer: true } : {}),
        ...(asCompanion ? { companion: true } : {}),
        ...(audioOnly ? { audioOnly: true } : {}),
        wsBase: WS_BASE,
        displayName,
        userAgent: navigator.userAgent,
        clientId: getOrCreateClientId(),
        // Host presents its token in the join message; null for guests.
        ...(hostToken ? { hostToken } : {}),
        // Terminal server close: render the reason instead of reconnecting.
        // Terminal close must NEVER unmount a live recording. Switching phase
        // takes CallStage with it, and "End & save" is the only thing that
        // closes the file handles — the same trap peer-left and room-closed
        // both guard against with phaseOnPeerLeft. This path had no guard, so a
        // 4001/4002/4003 mid-recording left every file at 0 bytes.
        onFatalClose: (code, reason) => {
          nextTakeRef.current = null;
          if (code === WS_CLOSE_REMOVED) {
            removedRef.current = true;
            // Every other page closes its side of the connection to a removed
            // tab, and this one has no socket to make a new one: nothing
            // queued for the host can leave. It is not kept, and Stop and save
            // does not wait for it. The backup has all of it.
            const h = recordingRef.current;
            for (const s of [h?.sender, h?.wavSender, h?.screenSender]) s?.giveUp();
            hurryRef.current();
            // This side closes too, so that nobody goes on receiving this person if their page does not.
            for (const p of peersRef.current.values()) p.close();
            peersRef.current.clear();
            peerRef.current?.close();
            peerRef.current = null;
          }
          const settle = () => {
            // Written here as well: React can run the update below after a start that is still
            // going has asked whether the page may record.
            if (roleRef.current !== 'guest') {
              const n = phaseOnFatalClose(phaseRef.current, code);
              if (n) phaseRef.current = n.phase;
            }
            setState((held) => {
              // Whatever the Room closed, it no longer holds this tab, nor hears it answer who may join.
              const s = { ...held, door: null, access: null };
              const next = phaseOnFatalClose(s.phase, code);
              if (!next) {
                fatalCloseRef.current = true;
                const cleared = {
                  ...s,
                  // The host's stop cannot reach a tab the room has closed, so
                  // what the room last said about its take is dropped here.
                  // This tab's own capture is told by its phase.
                  peerRecording: false,
                  countdownEndsAt: null,
                  // Nobody who comes back reaches this page any more.
                  leftInTake: [],
                  // No connection is rebuilt without the room, so none is on its way back.
                  links: {},
                  ...(code === WS_CLOSE_REMOVED
                    ? problem(
                        'removed',
                        'The host removed you from this call. Press Stop and save my recording to keep this recording.'
                      )
                    : problem(
                        'disconnected',
                        roleRef.current === 'guest'
                          ? 'The connection to the room ended. Press Stop and save my recording to keep this recording.'
                          : 'The connection to the room ended. Press End & save to keep this recording.'
                      )),
                };
                return code === WS_CLOSE_REMOVED
                  ? withRemoteScreens([], { ...cleared, remotePeers: [], remoteStream: null })
                  : cleared;
              }
              return {
                ...s,
                ...next,
                ...(code === WS_CLOSE_NOT_ADMITTED ? { refusal: refusalOf(reason) } : {}),
              };
            });
          };
          // Ended here, backup kept, before the terminal screen shows: that
          // screen must never sit over a camera that is still being recorded.
          if (endsCaptureOnFatalClose(roleRef.current, recordingRef.current !== null, phaseRef.current))
            void endRecordingRef.current({ internal: true }).then(settle, settle);
          else settle();
        },
      });
      signalRef.current = signal;

      localStreamRef.current = localStream;

      // Local tracks are added only once a peer connection EXISTS for someone
      // actually in the room. Offering into an empty room would be dropped by
      // the relay, and the offer that eventually arrived would then be ignored
      // as a glare collision — deadlocking the handshake permanently.

      /**
       * Open a connection to ONE remote peer.
       *
       * Politeness is pairwise: the lower join ordinal is impolite. Ordinals are
       * a total order, so every pair in the mesh gets exactly one impolite side.
       */
      /**
       * Tell every connection how big the room is, so each divides its outbound
       * budget the same way. In a mesh the send cost is per REMOTE, so this has
       * to be re-applied on every join and leave — not just set once.
       */
      const syncSendQuality = () => {
        const count = peersRef.current.size + 1; // remotes + me
        for (const p of peersRef.current.values()) {
          p.setPeerCount(count);
          // Off is a connection's default, so only a mode that is on needs telling.
          if (lowPowerRef.current) p.setLowPower(true);
          if (incomingVideoOffRef.current) p.setIncomingVideoOff(true);
        }
      };

      const startPeer = (
        remotePeerId: string,
        remoteOrdinal: number,
        remoteRole?: Role,
        remoteCompanion?: boolean,
        remoteAudioOnly?: boolean
      ) => {
        // One ICE restart per CONNECTION. This used to be declared once per
        // join(), shared by every peer in the mesh, so one peer's restart
        // consumed the only recovery attempt for all the others — they went
        // straight to the terminal error without a single restart attempted.
        let iceRestarted = false;
        let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
        // A WS reconnect re-delivers role-assigned, so this can run again
        // mid-call. Without closing the old one it stays alive holding the
        // camera senders, still gathering ICE and still reporting state.
        peersRef.current.get(remotePeerId)?.close();
        const peer = new PeerConnection({
          polite: myOrdinalRef.current > remoteOrdinal,
          remotePeerId,
          iceServers,
          screenOnly: remoteRole === 'producer' || Boolean(remoteCompanion),
          audioOnly: remoteAudioOnly === true,
          sendSignal: (m) => signal.send(m),
          onConnectionStateChange: (cs) => {
            if (cs === 'connected') {
              everConnectedRef.current = true;
              iceRestarted = false;
              if (watchdogTimer) clearTimeout(watchdogTimer);
              setState((s) => ({
                ...s,
                connectionWarning: null,
                links: withLink(s.links, remotePeerId, () => LINK_UP),
                phase: phaseOnConnectionStateChange(s.phase, 'connected'),
              }));
              return;
            }
            if (cs === 'disconnected') {
              // Often transient — say so without alarming, and let ICE recover.
              setState((s) => ({
                ...s,
                connectionWarning: 'Connection unstable — reconnecting…',
                links: withLink(s.links, remotePeerId, linkDown),
              }));
              return;
            }
            if (cs === 'failed') {
              if (!iceRestarted) {
                iceRestarted = true;
                setState((s) => ({
                  ...s,
                  connectionWarning: 'Connection lost — retrying…',
                  links: withLink(s.links, remotePeerId, linkDown),
                }));
                // The peer that FAILED, not peerRef. Restarting peerRef
                // recovered a different connection and left this one dead.
                peer.restartIce();
                return;
              }
              // Second failure: recover through the existing signalling reconnect
              // path, which rebuilds every connection and rebinds recording channels,
              // instead of leaving the link dead.
              const blocked = cannotConnectRef.current;
              setState((s) => ({
                ...s,
                connectionWarning: CANNOT_CONNECT[blocked],
                links: withLink(s.links, remotePeerId, (was) => linkDown(was, blocked)),
              }));
              // One automatic rebuild per cooldown: a pair that can never connect
              // (no TURN) must not keep tearing down every healthy connection too.
              if (Date.now() - lastIceReconnectRef.current > ICE_RECONNECT_COOLDOWN_MS) {
                lastIceReconnectRef.current = Date.now();
                signal.reconnect();
              }
            }
          },
          onRemoteStream: (remoteStream) =>
            setState((s) => {
              const remotePeers = s.remotePeers.some((r) => r.peerId === remotePeerId)
                ? s.remotePeers.map((r) => (r.peerId === remotePeerId ? { ...r, stream: remoteStream } : r))
                : [...s.remotePeers, { peerId: remotePeerId, name: null, stream: remoteStream, role: remoteRole, companion: remoteCompanion, audioOnly: remoteAudioOnly }];
              return {
                ...s,
                phase: phaseOnRemoteStream(s.phase),
                remotePeers,
                remoteStream: remotePeers.find(isStagePeer)?.stream ?? null,
              };
            }),
          onRemoteScreen: (stream) =>
            setState((s) => withRemoteScreens(withScreen(s.remoteScreens, remotePeerId, stream), s)),
          onRemoteScreenEnded: (stream) =>
            setState((s) => withRemoteScreens(withoutScreen(s.remoteScreens, remotePeerId, stream), s)),
          // The sender is this connection's far end, never anything the frame says.
          onChat: ({ text, private: isPrivate }) => {
            const fromName = remotePeersRef.current.find((r) => r.peerId === remotePeerId)?.name;
            const msg: ChatMessage = {
              from: remoteRole === 'host' || remoteRole === 'producer' ? remoteRole : 'guest',
              text,
              // This tab's clock, as for a line the Room relays.
              ts: Date.now(),
              fromPeerId: remotePeerId,
              ...(typeof fromName === 'string' && fromName ? { fromName } : {}),
              ...(isPrivate ? { private: true } : {}),
              ...(!isPrivate && isNotRecordedPeer(remotePeersRef.current, remotePeerId) ? { notRecorded: true } : {}),
            };
            messagesRef.current = [...messagesRef.current, msg];
            setState((s) => ({ ...s, messages: messagesRef.current }));
          },
          onNegotiationError: (e) => {
            console.error('openMeet: negotiation failed', e);
            setState((s) => ({
              ...s,
              connectionWarning: CANNOT_CONNECT.negotiation,
              links: withLink(s.links, remotePeerId, notNegotiated),
            }));
          },
          onDataChannel: (channel) => {
            const peerName = remotePeersRef.current.find((p) => p.peerId === remotePeerId)?.name ?? undefined;
            // A recording channel that arrives during a take is this connection's
            // proof, in the record of who was told, that its page was told.
            const confirmTold = () =>
              noticeLogRef.current?.confirmed(
                { peerId: remotePeerId, name: peerName, role: remoteRole, companion: remoteCompanion },
                Date.now()
              );
            if (recordingChannelKind(channel.label).base === DATA_CHANNEL_BACKUP) {
              // Only a host that can write to a folder has anywhere to put it. Anyone
              // else says so, or the sender would wait for an answer that never comes.
              if (roleRef.current !== 'host' || !isFsAccessSupported()) {
                refuseBackup(channel);
                return;
              }
              const intake = (backupIntakeRef.current ??= new BackupIntake({
                room: slug,
                onChange: (items) => {
                  backupShownRef.current = items;
                  setState((s) => ({ ...s, backupTransfers: items }));
                },
              }));
              intake.offer(channel, {
                peerId: remotePeerId,
                name: remotePeersRef.current.find((r) => r.peerId === remotePeerId)?.name ?? null,
              });
              // The return matters: a backup is an earlier recording the host
              // takes by hand, not a guest's camera for the take in progress.
              return;
            }
            // The host's own check. A guest set as not recorded opens no recording
            // channel; one that does anyway is closed here, before any file is opened.
            if (isNotRecordedPeer(remotePeersRef.current, remotePeerId)) {
              try {
                channel.close();
              } catch {
                /* already gone */
              }
              return;
            }
            // Two recording channels now arrive: video on `recording`, the
            // uncompressed WAV master on `recording-audio`. Route by label.
            const recNow = recordingRef.current;
            // No take running: keep the channel so a resume can bind it. One
            // camera and one WAV entry per connection, whatever key the label
            // carries: the key is the sender's to choose, so as an identity it
            // would let one participant fill the list. A rebind replaces its
            // own entry, and a channel that has closed is dropped on the way.
            // Always a new array: a resume in flight holds the one it was given.
            const keepPending = () => {
              const base = recordingChannelKind(channel.label).base;
              pendingChannelsRef.current = [
                ...pendingChannelsRef.current.filter(
                  (p) =>
                    p.channel.readyState !== 'closed' &&
                    !(p.peerId === remotePeerId && recordingChannelKind(p.channel.label).base === base)
                ),
                { channel, peerId: remotePeerId },
              ];
              stopLeftoverTake();
              const journal = resumeJournalRef.current;
              if (!journal || journal === failedSaveRef.current) return;
              const canResume = canResumeFrom(journal, pendingChannelsRef.current);
              // Nothing changed: leave the state object alone so the notice does not re-render.
              setState((s) =>
                s.resumeOffer && s.resumeOffer.canResume !== canResume
                  ? { ...s, resumeOffer: { ...s.resumeOffer, canResume } }
                  : s
              );
            };
            // What a file of this take still reports once the take is over must not replace
            // the reason why a start failed, or put a notice over the next take.
            const fail = (e: unknown) => {
              if (recordingRef.current !== recNow) return;
              const who = remotePeersRef.current.find((r) => r.peerId === remotePeerId)?.name ?? peerName;
              setState((s) => withProblem(s, guestProblem(e, who)));
            };
            if (channel.label.startsWith(DATA_CHANNEL_RECORDING_SCREEN)) {
              // .catch matters: openIn() rejects on a full or read-only disk,
              // and without it the screen file silently never opens while the
              // guest keeps streaming into nothing.
              if (recNow && roleRef.current === 'host') {
                // This sharer was named as not recorded after a resume. A new
                // share is recorded, so the line stops naming them.
                forgetUnrecordedScreen(remotePeerId);
                confirmTold();
                void bindHostScreenChannel(
                  channel,
                  recNow,
                  fail,
                  remotePeerId,
                  // The crash copy's note names the sharer; a socket id means
                  // nothing to the host who reads it back after a crash.
                  remotePeersRef.current.find((r) => r.peerId === remotePeerId)?.name ?? undefined
                ).catch(fail);
              } else if (roleRef.current === 'host' && remoteRole !== 'producer') {
                // Not kept for a resume, only remembered, one per connection.
                // A producer is never recorded, so its channel says nothing.
                idleScreensRef.current.set(peer, channel);
                idleSharersRef.current.set(remotePeerId, remotePeersRef.current.find((r) => r.peerId === remotePeerId)?.name ?? '');
              }
              return;
            }
            // Only the host opens guest files, and only for the peers it
            // records. A producer or a present-only companion publishes no
            // camera or mic, so it has no file to bind and must not spend a
            // guest slot a recorded guest needs.
            if (roleRef.current !== 'host' || remoteRole === 'producer' || remoteCompanion) return;
            if (recordingChannelKind(channel.label).base === DATA_CHANNEL_RECORDING_AUDIO) {
              if (recNow) void bindHostAudioChannel(channel, recNow, remotePeerId, fail, peerName).catch(fail);
              else keepPending();
              return;
            }
            // Routed by SOURCE peer, not to one shared receiver: two guests
            // writing into one file interleaves two H.264 streams into an
            // unplayable MP4. Also covers reconnect rebinding (the receiver
            // survives, so lastIdx and the digest continue) and first-time
            // binding when the host started recording before the guest opened
            // this channel at all.
            if (recNow) {
              setToldPeers((p) =>
                p.includes(remotePeerId)
                  ? p
                  : // An id whose connection is gone can never be handed over
                    // again; if the room hands it back, the guest must not look
                    // told without a camera channel of its own.
                    [...p.filter((id) => peersRef.current.has(id)), remotePeerId]
              );
              confirmTold();
              void bindHostGuestChannel(channel, recNow, remotePeerId, fail, peerName).catch(fail);
            } else keepPending();
          },
        });
        peer.start();
        watchdogTimer = startConnectWatchdog(peer, {
          iceRestarted: () => iceRestarted,
          setIceRestarted: (val) => { iceRestarted = val; },
          onWarn: (msg) => setState((s) => ({ ...s, connectionWarning: msg })),
        });
        // A rebuilt PeerConnection to the host replaces the guest's recording
        // channels; without this the guest silently stops streaming into the
        // host's files and only the BackupRecorder has the rest of the take.
        // Waits for THIS connection's first 'connected' first: a DataChannel
        // created before that (this rebuild can glare on its own first
        // negotiation, same as the initial join) is never negotiated by
        // Chrome and sits in 'connecting' forever.
        if (roleRef.current === 'guest' && recordingRef.current && remoteRole === 'host') {
          void rebindGuestRecordingWhenConnected(
            peer,
            recordingRef,
            screenStreamRef.current,
            (e) => setState((s) => withProblem(s, problemFrom(e))),
            () => setState(shareRecorded)
          );
        }
        // The host's connection is new (first join, or rebuilt after a reconnect):
        // every backup still on its way gets a fresh channel on it.
        if (roleRef.current !== 'host' && remoteRole === 'host' && backupSendsRef.current.length > 0) {
          void attachBackupSends(peer, backupSendsRef.current).catch(() => {});
        }
        peersRef.current.set(remotePeerId, peer);
        syncSendQuality();
        // The first remote peer is "the" peer for recording and screen share,
        // both of which are still host<->one-guest.
        // peerRef is the connection the recording paths use, so it must be the
        // HOST — the only peer that opens files. It used to be "whichever peer
        // connected first", with no role check at all: if two guests joined
        // before the host, each guest opened its recording channels to ANOTHER
        // GUEST, which has no receiver and no directory. The guest streamed its
        // whole take into a channel nobody was reading, got no acks, and showed
        // "Recording" throughout while nothing reached disk.
        if (remoteRole === 'host' || !peerRef.current) peerRef.current = peer;
        return peer;
      };

      const deferSenders = (h: RecordingHandles) => {
        for (const s of [h.sender, h.wavSender, h.screenSender]) s?.defer();
      };
      const endByHost = (missed: boolean) => {
        const h = recordingRef.current;
        if (!h) return;
        if (missed) deferSenders(h);
        void endRecordingRef.current({ from: 'recording-stop' }).catch((e: unknown) =>
          setState((s) => ({ ...withProblem(s, problemFrom(e)), phase: 'done' }))
        );
      };
      const followTake = (id: string | null, missedStop = false) => {
        const following = nextTakeRef.current || (recordingRef.current && !recordingRef.current.ending);
        if (id && hostTakeIdRef.current === id && following) return;
        if (id) hostTakeIdRef.current = id;
        // A guest who is left out has no next take; the earlier one still ends.
        const next = (nextTakeRef.current = notRecordedRef.current ? null : {});
        void handleGuestRecordingStarted({
          recordingRef,
          // Internal: a guest may not end a take on its own, but a new host's
          // take must end the old one before the guest starts again. When the
          // old take's stop was missed, it ends as that stop would end it, so
          // its Backup is offered.
          endRecording: () => endRecordingRef.current(missedStop ? { from: 'recording-stop' } : { internal: true }),
          beginGuestRecording: async () => {
            if (!next || nextTakeRef.current !== next) return;
            nextTakeRef.current = null;
            await beginGuestRecording();
          },
        }).catch((e: unknown) => {
          console.error('openMeet: handleGuestRecordingStarted failed', e);
        });
      };
      /** The host is in another take, and this guest missed the stop of `rec`. */
      const overtake = (rec: RecordingHandles, id: string) => {
        rec.overtaken = true;
        deferSenders(rec);
        followTake(id, true);
      };

      signal.on('role-assigned', (m) => {
        // A take started as host is ended as the host's, so its ending starts before this tab is a guest.
        if (roleRef.current === 'host' && m.role !== 'host') {
          if (recordingRef.current) void endRecordingRef.current({ internal: true });
          countdownSettleRef.current?.(false);
        }
        roleRef.current = m.role;
        hostLeftTakeRef.current = false;
        // Missed while away: the take that waits to start here ended, or this guest was left out of it.
        if (!m.recording || m.notRecorded === true) nextTakeRef.current = null;
        myPeerIdRef.current = m.peerId;
        myOrdinalRef.current = m.ordinal;
        notRecordedRef.current = m.notRecorded === true;
        // A host owns the take and takes no returned backup, so whatever this
        // tab queued before the room named its role is dropped instead of being
        // listed back to it as an incoming offer.
        if (m.role === 'host' && backupSendsRef.current.length > 0) {
          for (const send of backupSendsRef.current) send.cancel();
          backupSendsRef.current = [];
          setState((s) => ({ ...s, backupTransfers: [] }));
        }
        // role-assigned describes the whole room as it stands, and the DO mints
        // a peer id per socket: an id it does not list is someone who is gone
        // and will not come back under that id. A Room that restarted never
        // sent peer-left for those sockets, so their connections are dropped
        // the same way that handler drops one — otherwise they sit in the map
        // holding senders for a take that ended with their socket.
        // The Room's message is not trusted here: a payload that is not a list
        // of ids leaves this tab waiting on its own rather than throwing out of
        // the socket handler, which would strand it mid-reconnect.
        const peers = (Array.isArray(m.peers) ? m.peers : []).filter(
          (other) => other && typeof other.peerId === 'string'
        );
        const here = new Set(peers.map((other) => other.peerId));
        for (const [peerId, peer] of peersRef.current) {
          if (here.has(peerId)) continue;
          peer.close();
          peersRef.current.delete(peerId);
          forgetUnrecordedScreen(peerId);
        }
        // The room got smaller, so everyone left can spend more again.
        syncSendQuality();
        // Politeness is pairwise and comes from join ordinals, NOT from role.
        // Deriving it from role made every peer polite whenever the host token
        // didn't reach the tab (invite link opened directly, new tab, private
        // mode) — routine — and no all-polite set can complete a handshake.
        // This message only ever answers a join, and a join makes the far end
        // close the connection it held for this tab and wait for a fresh
        // offer, so EVERY listed connection is rebuilt — the id it still
        // holds was closed at the far end the moment this tab's socket
        // dropped. Tracks are added once because every connection in
        // `started` is new: handing a live one over again is the
        // InvalidAccessError that leaves both sides waiting for an offer.
        const started = peers.map((other) => startPeer(other.peerId, other.ordinal, other.role, other.companion, other.audioOnly === true));
        // Everyone already here → negotiate now and leave the waiting room.
        // Otherwise wait for 'peer-joined'.
        const anyoneHere = peers.length > 0;
        const outgoing = withBoardAudio(localStream, boardRef.current);
        if (anyoneHere) {
          setupJoinerNegotiation(started, asProducer, outgoing, screenStreamRef.current);
        }
        setState((s) => withRemoteScreens([], {
          ...s,
          role: m.role,
          remotePeers: peers.map((pp) => ({
            peerId: pp.peerId,
            name: pp.displayName,
            stream: null,
            role: pp.role,
            companion: pp.companion,
            notRecorded: pp.notRecorded === true,
            audioOnly: pp.audioOnly === true,
          })),
          // Every connection was closed for a new one, so whoever was connected is lost until the new one is up.
          links: Object.fromEntries(peers.map((pp) => [pp.peerId, linkDown(s.links[pp.peerId])])),
          leftInTake: s.leftInTake.filter((p) => !peers.some((pp) => !pp.companion && (pp.displayName ?? '') === p.name)),
          // Every connection listed here is new and no camera has arrived on it:
          // a stream still held belongs to a connection that is closed.
          remoteStream: null,
          phase: phaseOnRoleAssigned(s.phase, anyoneHere),
          peerRecording: m.recording ?? false,
          notRecorded: m.notRecorded === true,
          // A warning about the connection to someone who is gone; with others here, the next to connect clears it.
          ...(anyoneHere ? {} : { connectionWarning: null }),
          // The host came back while this tab was away, so no `peer-joined` says so.
          ...(s.recordingReason === 'host-gone' && peers.some((pp) => pp.role === 'host') ? NO_PROBLEM : {}),
          door: null,
          // The socket was opened again, which is what a restart ask wanted.
          // A device ask is about a device, which a new socket does not change.
          helpAsk: s.helpAsk === 'reconnect' ? null : s.helpAsk,
        }));
        sendPresence();
        if (m.role === 'host') {
          const look = readLook(slug);
          setState((s) => ({ ...s, look }));
          signal.send({ type: 'look', ...look });
        }
        // The Room drops its recording flag with the host's socket, and tells a
        // host that comes back `recording: false` while the files are still
        // open. A guest who joined from then on would never be started.
        // Announced again under its own id the take is the Room's again: a
        // guest already in it ignores the repeat, and the Room keeps the row
        // it has. Not while the take is being saved: the stop has gone out.
        const roomTake =
          m.take && typeof m.take === 'object' && typeof m.take.id === 'string' && m.take.id.length <= 64 && typeof m.take.ended === 'boolean'
            ? m.take
            : null;
        const mine = recordingRef.current;
        // The Room can also still hold the take before this one, when both messages were lost with the connection.
        const roomHoldsOlder = Boolean(mine && roomTake && !roomTake.ended && roomTake.id && roomTake.id !== mine.recordingId);
        if (m.role === 'host' && mine && (!m.recording || roomHoldsOlder) && phaseRef.current === 'recording') {
          signal.send({ type: 'recording-started', recordingId: mine.recordingId, kind: 'camera', filename: `host_${mine.recordingId}.mp4` });
        }
        if (m.role === 'host' && (!mine || mine.ending) && roomTake && !roomTake.ended && endedTakesRef.current.has(roomTake.id)) {
          signal.send({ type: 'recording-stop', recordingId: roomTake.id });
          // The Room does not send a host its own stop back.
          setState((s) => ({ ...s, peerRecording: false }));
        }
        if (m.role === 'guest' && !asProducer) {
          const rec = recordingRef.current;
          // A take this tab has not heard of began while it was away, and left it out.
          if (m.notRecorded === true && roomTake?.id && roomTake.id !== hostTakeIdRef.current) {
            setState((s) => ({ ...s, lastTakeRecorded: false }));
          }
          // An empty id (pre-upgrade row or overlong id) or an unknown local id never proves another take runs.
          const anotherTake = Boolean(rec && roomTake && !roomTake.ended && roomTake.id !== '' && hostTakeIdRef.current !== null && roomTake.id !== hostTakeIdRef.current);
          if (rec && !rec.ending && (m.notRecorded === true || roomTake?.ended === true)) {
            endByHost(true);
          } else if (m.recording && !m.notRecorded && !roomTake?.ended) {
            if (anotherTake && rec) {
              setState((s) => ({ ...s, peerRecordingSeq: s.peerRecordingSeq + 1 }));
              overtake(rec, roomTake!.id);
            } else if (rec?.ending) {
              if (roomTake || !nextTakeRef.current) followTake(roomTake?.id || null);
            } else if (!rec) {
              hostTakeIdRef.current = roomTake?.id || null;
              void beginGuestRecording();
            }
          }
          // The Room's flag went with the last host, and this browser records on. Asked after the
          // checks above, which may have ended the take.
          if (capturing()) hostLeftTakeRef.current = !m.recording;
          if (capturing() && !peers.some((pp) => pp.role === 'host')) {
            setState((s) => ({ ...withProblem(s, problem('host-gone', HOST_GONE_STILL_RECORDING)), peerRecording: true }));
          }
        }
        // Tell every peer already in the room what THIS browser can capture.
        // A producer or companion publishes no camera/mic media, so it has nothing to report.
        if (!asProducer && !asCompanion) {
          signal.send({ type: 'recording-capability', ...computeRecordingCapability(), ...listeningField() });
        }
        // Back in a room whose take died with the last document: the guests may
        // still be here with the take's channels open, so offer to continue it.
        void offerResume();
      });

      signal.on('peer-joined', (m) => {
        // Only the side that was already here opens the connection; the joiner
        // opened its own from the `peers` list in role-assigned. Both opening
        // one would produce two connections per pair.
        const peer = startPeer(m.peerId, m.ordinal, m.role, m.companion, m.audioOnly === true);
        if (!asProducer && !asCompanion) {
          peer.setLocalStreamAfterFirstOffer(
            withBoardAudio(localStream, boardRef.current),
            screenStreamRef.current
          );
          // Re-announce on every join, not just once: the DO relay only reaches
          // peers connected at send time, so a late joiner never saw the
          // capability we sent right after our own role-assigned.
          signal.send({ type: 'recording-capability', ...computeRecordingCapability(), ...listeningField() });
        } else if (asCompanion) {
          peer.setLocalStreamAfterFirstOffer(
            localStream,
            screenStreamRef.current
          );
        }
        sendPresence();
        // Sent also when plain, so a look the host took away is taken away for everyone.
        if (roleRef.current === 'host') signal.send({ type: 'look', ...readLook(slug) });
        setState((s) => ({
          ...s,
          remotePeers: s.remotePeers.some((r) => r.peerId === m.peerId)
            ? s.remotePeers.map((r) =>
                r.peerId === m.peerId
                  ? {
                      ...r,
                      name: m.displayName || r.name,
                      role: m.role,
                      companion: m.companion,
                      notRecorded: m.notRecorded === true,
                      audioOnly: m.audioOnly === true,
                    }
                  : r
              )
            : [
                ...s.remotePeers,
                {
                  peerId: m.peerId,
                  name: m.displayName,
                  stream: null,
                  role: m.role,
                  companion: m.companion,
                  notRecorded: m.notRecorded === true,
                  audioOnly: m.audioOnly === true,
                },
              ],
          links: { ...s.links, [m.peerId]: linkDown(s.links[m.peerId]) },
          // Back, by name: a new connection has a new id. A Present-only device is not its owner.
          leftInTake: m.companion ? s.leftInTake : s.leftInTake.filter((p) => p.name !== (m.displayName ?? '')),
          // 'peer-left' is recoverable: the peer may have simply reconnected.
          // Without this it was a permanent dead end even after they came back.
          phase: phaseOnPeerJoined(s.phase),
          ...(recordingErrorOnPeerJoined(s.phase, m.role, s.recordingError) === null ? NO_PROBLEM : {}),
        }));
      });

      const relay = (m: ServerMessage) => {
        if (m.type === 'webrtc-offer' || m.type === 'webrtc-answer' || m.type === 'ice-candidate') {
          // Route by sender. Handing every message to one connection would make
          // C answer a negotiation between A and B.
          const target = m.fromPeerId ? peersRef.current.get(m.fromPeerId) : peerRef.current;
          if (!target) return;
          // NOT `void`. A throw in here (e.g. setRemoteDescription in the wrong
          // state) leaves the handshake half-finished and no media flowing; as
          // a discarded rejection it was invisible in the UI and only showed up
          // as an uncaught error in the console.
          target.handleSignal(m).catch((e: unknown) => {
            console.error('openMeet: signal handling failed', m.type, e);
            setState((s) => ({
              ...s,
              connectionWarning: CANNOT_CONNECT.negotiation,
              links: withLink(s.links, m.fromPeerId, notNegotiated),
            }));
          });
        }
      };
      signal.on('webrtc-offer', relay);
      signal.on('webrtc-answer', relay);
      signal.on('ice-candidate', relay);

      // Recording is room-wide and host-driven. An older tab may still send it;
      // nothing here reacts to a message that is not from the host.
      signal.on('recording-started', (m) => {
        if (m.from !== 'host') return;
        hostLeftTakeRef.current = false;
        clearTimeout(countdownExpiryRef.current);
        if (roleRef.current !== 'guest' || asProducer) {
          setState((s) => ({ ...s, peerRecording: true, countdownEndsAt: null }));
          return;
        }
        const id =
          typeof m.recordingId === 'string' && m.recordingId.length <= 64 ? m.recordingId : null;
        // A resumed host announces the same take again. Ending the file here and
        // starting another would split one guest into two files with a gap. One
        // that is ending is no reason to ignore it: the guest starts behind it.
        const sameId = Boolean(id && hostTakeIdRef.current === id);
        setState((s) => ({
          ...s,
          peerRecording: true,
          countdownEndsAt: null,
          ...(!sameId && s.peerRecording ? { peerRecordingSeq: s.peerRecordingSeq + 1 } : {}),
          ...(!sameId && notRecordedRef.current ? { lastTakeRecorded: false } : {}),
        }));
        const rec = recordingRef.current;
        if (rec && !rec.ending && id && !sameId && hostTakeIdRef.current !== null) overtake(rec, id);
        else followTake(id);
      });
      signal.on('recording-stop', (m) => {
        if (m.from !== 'host') return;
        nextTakeRef.current = null;
        setState((s) => ({ ...s, peerRecording: false }));
        if (roleRef.current !== 'guest' || !recordingRef.current) return;
        endByHost(false);
      });
      // A cue for the screen and nothing else: the take starts with
      // recording-started, with or without it. Counted from its arrival, on
      // this tab's own clock. The host counts only while no take runs, so the
      // cue proves that the old one is over.
      signal.on('recording-countdown', (m) => {
        if (roleRef.current === 'host') return;
        const seconds = Number.isFinite(m.seconds) ? Math.min(m.seconds, RECORD_COUNTDOWN_S) : 0;
        const endsAt = seconds > 0 ? Date.now() + seconds * 1000 : null;
        countEndsAtRef.current = endsAt;
        clearTimeout(countdownExpiryRef.current);
        if (endsAt !== null) {
          countdownExpiryRef.current = setTimeout(
            () => setState((s) => (s.countdownEndsAt === endsAt ? { ...s, countdownEndsAt: null } : s)),
            seconds * 1000
          );
        }
        const recording = capturing();
        setState((s) => ({
          ...s,
          countdownEndsAt: endsAt,
          peerRecording: recording ? s.peerRecording : false,
        }));
      });

      // The host's teleprompter script, offered to this person. Only the
      // newest is held, so a host that sends many costs this tab one string.
      // The Room passes on only the host's; what this page keeps is checked
      // here again, and a blank one is no offer.
      signal.on('script', (m) => {
        if (typeof m.text !== 'string' || m.text.length > MAX_SCRIPT_LENGTH || !m.text.trim()) return;
        setState((s) => ({ ...s, incomingScript: m.text }));
      });

      // The host's look for the room. Only the host's is passed on by the
      // Room; what this page keeps is checked here again. The host's own page
      // keeps the look it chose.
      signal.on('look', (m) => {
        if (roleRef.current === 'host') return;
        setState((s) => ({ ...s, look: lookFrom(m) }));
      });

      signal.on('marker', (m) => {
        // A host let in as a guest is still saving its old take, and this room's marks are not part of it.
        if (roleRef.current !== 'host') return;
        // The same setting that closes this peer's recording channels keeps its
        // markers out of the take.
        if (isNotRecordedPeer(remotePeersRef.current, m.fromPeerId)) return;
        if (relayedMarkersCountRef.current >= MAX_RELAYED_MARKERS) return;
        const label = typeof m.label === 'string' && m.label.length <= MAX_MARKER_LABEL_LENGTH ? m.label : '';
        if (recordMarker(label, m.from, m.fromName)) {
          relayedMarkersCountRef.current += 1;
        }
      });
      signal.on('recording-capability', (m) =>
        setState((s) => ({
          ...s,
          capabilities: {
            ...s.capabilities,
            [m.fromPeerId]: {
              mp4: m.mp4,
              wav: m.wav,
              ...(m.note ? { note: m.note } : {}),
              // The Room checked it; a page does not take the Room's word either.
              ...(isListening(m.listening) ? { listening: m.listening } : {}),
            },
          },
        }))
      );
      signal.on('recording-capability', (m) => {
        if (typeof m.fromPeerId !== 'string') return;
        const peers = echoPeersRef.current;
        if (m.listening === 'speakers-ec') peers.add(m.fromPeerId);
        else peers.delete(m.fromPeerId);
        // The oldest goes first: a Set keeps the order things were added in.
        if (peers.size > MAX_ECHO_PEERS) peers.delete(peers.values().next().value as string);
      });
      signal.on('peer-recorded', (m) => {
        if (typeof m.peerId !== 'string' || typeof m.recorded !== 'boolean') return;
        const notRecorded = !m.recorded;
        if (m.peerId === myPeerIdRef.current) {
          notRecordedRef.current = notRecorded;
          if (notRecorded) nextTakeRef.current = null;
          const clear = notRecorded && hostLeftTakeRef.current;
          if (clear) hostLeftTakeRef.current = false;
          setState((s) => ({ ...s, notRecorded, ...(clear ? { peerRecording: false } : {}) }));
          // The Room lets the setting through after a host reload, while this
          // browser may still be capturing the interrupted take. This screen
          // says "not recorded" from here on, so that capture ends here too,
          // the way the host's stop ends it. What it holds so far is kept.
          if (notRecorded && roleRef.current === 'guest' && recordingRef.current) {
            void endRecordingRef.current({ from: 'recording-stop' }).catch((e: unknown) =>
              setState((s) => ({ ...withProblem(s, problemFrom(e)), phase: 'done' }))
            );
          }
          return;
        }
        // The host's check reads this ref when a channel arrives; the effect that
        // mirrors state into it runs a render later, and a channel may not wait.
        remotePeersRef.current = remotePeersRef.current.map((r) =>
          r.peerId === m.peerId ? { ...r, notRecorded } : r
        );
        setState((s) => ({
          ...s,
          remotePeers: s.remotePeers.map((r) => (r.peerId === m.peerId ? { ...r, notRecorded } : r)),
        }));
      });
      // Only a host is told, and what it is told is read, not trusted.
      signal.on('room-access', (m) => {
        if (roleRef.current !== 'host') return;
        setState((s) => ({ ...s, access: readRoomAccess(m) }));
      });
      // The Room is holding this tab: for the host's answer, or for a passcode.
      // Only the states it knows are kept.
      signal.on('door', (m) => {
        if (m.state === 'waiting') setState((s) => ({ ...s, door: 'waiting' }));
        else if (m.state === 'passcode') {
          const door = m.wrong === true ? 'wrong-passcode' : 'passcode';
          setState((s) => ({ ...s, door }));
        }
      });
      // The host asked for this microphone to be off. This page does it, with
      // the steps of its own mic switch, so the person sees it and can turn it
      // back on. A host is never muted this way, and a microphone that is off
      // already (or absent: a producer, a present-only device) is left as it
      // is, so no note appears for a mute that changed nothing.
      signal.on('peer-mute', () => {
        if (roleRef.current === 'host' || !micOnRef.current) return;
        switchableMediaRef.current?.setAudioEnabled(false);
        mediaRef.current?.setAudioEnabled(false);
        micOnRef.current = false;
        sendPresence();
        setState((s) => ({ ...s, hostMuted: true }));
      });
      // The host asked this person to restart their connection or to switch
      // a device. Only the question is kept, one at a time; nothing starts
      // until their own press. A page with no device menus (a producer, a
      // present-only device) has nothing to switch, so it is not asked.
      signal.on('peer-help', (m) => {
        if (roleRef.current === 'host' || !isHelpAsk(m.ask)) return;
        if (m.ask !== 'reconnect' && !switchableMediaRef.current) return;
        setState((s) => ({ ...s, helpAsk: m.ask }));
      });
      signal.on('chat', (m) => {
        if (typeof m.text !== 'string' || m.text.length > MAX_CHAT_MESSAGE_LENGTH) return;
        const msg: ChatMessage = {
          from: m.from,
          text: m.text,
          // Stamped on the local clock so a skewed or malicious peer clock cannot
          // misorder chat lines or push them outside the take window.
          ts: Date.now(),
          ...(m.fromPeerId ? { fromPeerId: m.fromPeerId } : {}),
          ...(m.fromName ? { fromName: m.fromName } : {}),
          // Tagged on arrival: a peerId can change on a reconnect and the sender
          // may be gone by the time the take ends.
          ...(isNotRecordedPeer(remotePeersRef.current, m.fromPeerId) ? { notRecorded: true } : {}),
        };
        messagesRef.current = [...messagesRef.current, msg];
        setState((s) => ({
          ...s,
          messages: messagesRef.current,
        }));
      });
      // A message the Room delivered to this tab alone. Its text is checked as
      // a `chat` line's is. The sender's role and name are read with care
      // because both are drawn straight into the chat list.
      signal.on('private-message', (m) => {
        if (typeof m.text !== 'string' || m.text.length > MAX_CHAT_MESSAGE_LENGTH) return;
        const msg: ChatMessage = {
          from: m.from === 'host' || m.from === 'producer' ? m.from : 'guest',
          text: m.text,
          // This tab's clock, as for `chat`.
          ts: Date.now(),
          private: true,
          ...(typeof m.fromPeerId === 'string' ? { fromPeerId: m.fromPeerId } : {}),
          ...(typeof m.fromName === 'string' && m.fromName ? { fromName: m.fromName } : {}),
        };
        messagesRef.current = [...messagesRef.current, msg];
        setState((s) => ({ ...s, messages: messagesRef.current }));
      });
      signal.on('presence', (m) => {
        if (typeof m.fromPeerId === 'string') {
          const titles = titlesRef.current;
          const title = titleFrom(m.title);
          if (title) titles.set(m.fromPeerId, title);
          else titles.delete(m.fromPeerId);
          // The oldest goes first: a Map keeps the order things were added in.
          if (titles.size > MAX_ECHO_PEERS) titles.delete(titles.keys().next().value as string);
        }
        setState((s) => {
          const remotePeers = applyRemotePeerPresence(s.remotePeers, m);
          // Belt-and-suspenders: drop the sender's screen when it reports it
          // stopped, in case the track 'ended' signal didn't fire. Without a
          // sender id there is no one to drop.
          const screens =
            m.screenSharing !== true && typeof m.fromPeerId === 'string'
              ? withoutScreen(s.remoteScreens, m.fromPeerId)
              : s.remoteScreens;
          return withRemoteScreens(screens, { ...s, remotePeers });
        });
      });

      // Another participant's reaction. The sender's id must be a string, and
      // takeReaction takes only a code this build knows, one a second from one
      // sender. Anything else is dropped here, before any state changes.
      signal.on('reaction', (m) => {
        if (typeof m.fromPeerId !== 'string') return;
        if (!takeReaction(reactionsRef, m.fromPeerId, m.reaction, Date.now())) return;
        setState((s) => ({ ...s, reactions: reactionsRef.current }));
      });

      // A peer socket closing must NEVER end an in-progress recording. The DO
      // broadcasts peer-left on any close — a wifi blip, a laptop sleeping, a
      // tab refresh — and moving to 'peer-left' unmounts CallStage, which
      // removes the "End & save" button, which is the only thing that closes
      // the file handle. That turned a two-second network drop at minute 80
      // into two zero-byte files with no way to recover them. It also handed
      // any peer a one-frame remote wipe of the host's recording.
      signal.on('peer-left', (m) => {
        if (m.peerId) {
          peersRef.current.get(m.peerId)?.close();
          const known = peersRef.current.delete(m.peerId);
          // The last one left the host's take, so its own backup is kept. By peersRef: remotePeersRef is a render behind,
          // and of two who leave together neither would look like the last.
          if (
            known &&
            peersRef.current.size === 0 &&
            roleRef.current === 'host' &&
            (phaseRef.current === 'recording' || phaseRef.current === 'finalizing')
          ) {
            takeTroubleRef.current = true;
          }
          forgetUnrecordedScreen(m.peerId);
          // The room got smaller, so everyone left can spend more again.
          syncSendQuality();
        }
        if (m.recordingEnded === true) {
          clearTimeout(countdownExpiryRef.current);
          if (capturing()) {
            hostLeftTakeRef.current = true;
            setState((s) => ({
              ...s,
              countdownEndsAt: null,
              ...(roleRef.current === 'guest' ? problem('host-gone', HOST_GONE_STILL_RECORDING) : {}),
            }));
          } else {
            setState((s) => ({ ...s, peerRecording: false, countdownEndsAt: null }));
          }
        }
        const stillRecording = capturing();
        const restConnected = [...peersRef.current.values()].every((p) => p.connectionState === 'connected');
        setState((s) => {
          // A peer this tab never knew changes nothing. When a new tab takes
          // over the host seat, the DO announces the replaced socket's close,
          // before or after this tab's own role-assigned; read as "everyone
          // left", it stranded a host alone in the room on "The other person left".
          const gone = s.remotePeers.find((r) => r.peerId === m.peerId);
          if (m.peerId && !gone) return s;
          const recording = s.phase === 'recording' || s.phase === 'finalizing';
          const remotePeers = m.peerId ? removeRemotePeer(s.remotePeers, m.peerId) : [];
          // Stale once the peer is gone — a returning peer re-announces on its
          // next role-assigned/peer-joined, same as everyone else does.
          const capabilities = { ...s.capabilities };
          if (m.peerId) delete capabilities[m.peerId];
          const links = m.peerId ? { ...s.links } : {};
          if (m.peerId) delete links[m.peerId];
          const name = gone?.name ?? '';
          // A new connection can be here before the old one's close is announced.
          const back = remotePeers.some((r) => !r.companion && (r.name ?? '') === name);
          const leftInTake =
            s.role === 'host' && s.phase === 'recording' && gone && !gone.companion && !back
              ? [
                  ...s.leftInTake,
                  {
                    peerId: gone.peerId,
                    name,
                    recorded: gone.role === 'guest' && !gone.notRecorded && s.capabilities[gone.peerId]?.mp4 !== false,
                    lost: m.reason === 'disconnect',
                  },
                ]
              : s.leftInTake;
          // Others still present → the call continues; only an empty mesh ends it.
          const screens = m.peerId ? withoutScreen(s.remoteScreens, m.peerId) : [];
          if (remotePeers.length > 0) {
            return withRemoteScreens(screens, {
              ...s,
              remotePeers,
              links,
              leftInTake,
              capabilities,
              // Everyone still here is connected, so the warning was about the one who left.
              ...(restConnected ? { connectionWarning: null } : {}),
              remoteStream: remotePeers.find(isStagePeer)?.stream ?? null,
            });
          }
          return withRemoteScreens([], {
            ...s,
            remotePeers,
            links,
            leftInTake,
            capabilities,
            phase: phaseOnPeerLeft(s.phase),
            // About the connection that just ended; left set, it greeted the
            // next person to join with "Still trying. This is taking longer than usual."
            connectionWarning: null,
            ...(!recording || roleRef.current !== 'guest'
              ? {}
              : stillRecording
                ? problem('host-gone', HOST_GONE_STILL_RECORDING)
                : s.phase === 'recording'
                  ? problem('host-gone', HOST_GONE)
                  : {}),
            remoteStream: null,
          });
        });
      });
      // Same guard as peer-left: never yank the call out from under a live
      // recording, or the file handle is never closed and the MP4 stays 0 bytes.
      signal.on('room-closed', () => setState((s) => ({ ...s, phase: phaseOnPeerLeft(s.phase) })));

      signal.connect();
    },
    [slug, beginGuestRecording, capturing, forgetUnrecordedScreen, recordMarker, sendPresence, offerResume, stopLeftoverTake]
  );

  const setMic = useCallback(
    (on: boolean) => {
      if (releasedRef.current) return;
      switchableMediaRef.current?.setAudioEnabled(on);
      mediaRef.current?.setAudioEnabled(on);
      micOnRef.current = on;
      sendPresence();
      // Their own switch ends a mute the host asked for.
      if (on) setState((s) => (s.hostMuted ? { ...s, hostMuted: false } : s));
    },
    [sendPresence]
  );
  const keepCamAfterShare = useCallback((camAfterShare: boolean | null) => {
    camAfterShareRef.current = camAfterShare;
    setState((s) => ({ ...s, camAfterShare }));
  }, []);
  const setCam = useCallback(
    (on: boolean) => {
      // The front camera is stopped and the others know it is off: the press takes effect when the share ends.
      if (camAfterShareRef.current !== null) {
        keepCamAfterShare(on);
        return;
      }
      if (releasedRef.current) return;
      switchableMediaRef.current?.setVideoEnabled(on);
      mediaRef.current?.setVideoEnabled(on);
      camOnRef.current = on;
      sendPresence();
    },
    [sendPresence, keepCamAfterShare]
  );

  const switchCamera = useCallback(async (target: string) => {
    if (!switchableMediaRef.current) return;
    await switchableMediaRef.current.switchCamera(target);
    if (!camOnRef.current) {
      switchableMediaRef.current.setVideoEnabled(false);
    }
    setState((s) => ({
      ...s,
      activeCamId: switchableMediaRef.current?.activeCamId,
    }));
  }, []);

  const switchMic = useCallback(async (deviceId: string) => {
    if (!switchableMediaRef.current) return;
    await switchableMediaRef.current.switchMic(deviceId);
    if (!micOnRef.current) {
      switchableMediaRef.current.setAudioEnabled(false);
    }
    setState((s) => ({
      ...s,
      activeMicId: switchableMediaRef.current?.activeMicId,
    }));
  }, []);

  /**
   * UI entry point: mark a moment. Guests relay to the host. Every label this
   * page makes comes through here (a typed note, a pad's file name, none), so
   * here it is cut to the length the host accepts from a participant and the
   * crash copy reads back. `at` is when the moment was, on this page's clock;
   * only the host's own is used, because the host takes no position from
   * anyone else. Null: the marker is not in the take, or did not reach a host.
   */
  const addMarker = useCallback(
    (raw: string, at?: number): ChapterMarker | null => {
      const label = raw.slice(0, MAX_MARKER_LABEL_LENGTH);
      const role: Role = roleRef.current ?? 'host';
      if (role === 'host') return recordMarker(label, 'host', localNameRef.current || undefined, at);
      // A host that is back and has not resumed the take has none to put it in.
      if (hostLeftTakeRef.current || !remotePeersRef.current.some((p) => p.role === 'host')) return null;
      if (!signalRef.current?.send({ type: 'marker', label })) return null;
      // Local count only, so the guest sees its press land the way the host
      // does. The host stamps the real position; this one is never exported.
      const marker: ChapterMarker = { atMs: 0, label, from: 'guest' };
      setState((s) => ({ ...s, markers: [...s.markers, marker] }));
      return marker;
    },
    [recordMarker]
  );

  /** Host: put a note on a marker of the running take. Found by identity, because two markers can share a second. */
  const noteMarker = useCallback((marker: ChapterMarker, note: string) => {
    const noted = { ...marker, label: note.slice(0, MAX_MARKER_LABEL_LENGTH) };
    const swap = (markers: ChapterMarker[]) => markers.map((m) => (m === marker ? noted : m));
    markersRef.current = swap(markersRef.current);
    setState((s) => ({ ...s, markers: markersRef.current }));
    recordingRef.current?.journal?.note((n) => {
      n.markers = swap(n.markers);
    });
  }, []);

  /** Once the timer fired, the take goes on. */
  const cancelCountdown = useCallback(() => {
    const settle = countdownSettleRef.current;
    if (!settle) return;
    settle(false);
    signalRef.current?.send({ type: 'recording-countdown', seconds: 0 });
  }, []);

  /**
   * Continue the take whose crash copy the offer came from, binding whatever
   * guest channels are still waiting and re-announcing the same take id so the
   * guests keep writing into the files they already started.
   */
  const resumeRecording = useCallback(async () => {
    const journal = resumeJournalRef.current;
    if (!journal || recordingRef.current || recoveryBusyRef.current) return;
    cancelCountdown();
    recoveryBusyRef.current = true;
    // Cleared here and not after the call: what the resume reports while it
    // runs is about the take that follows, and has to stay on screen.
    unrecordedScreensRef.current.clear();
    setState((s) => ({ ...s, ...NOTHING_SAID, unrecordedScreens: [], takeNotice: null, recoveryBusy: true }));
    const onError = (e: unknown) => setState((s) => withProblem(s, problemFrom(e)));
    // Set as not recorded since the reload: its waiting channels are closed,
    // never bound, so the resumed take writes nothing more from that guest.
    const refused = pendingChannelsRef.current.filter((p) =>
      isNotRecordedPeer(remotePeersRef.current, p.peerId)
    );
    for (const p of refused) {
      try {
        p.channel.close();
      } catch {
        /* already gone */
      }
    }
    pendingChannelsRef.current = pendingChannelsRef.current.filter((p) => !refused.includes(p));
    // What the controller is given. A channel that arrives while the folder
    // prompt or the replay runs is not in it, and is bound below.
    const handed = pendingChannelsRef.current;
    // Declared before the call: the warning callback has to tell a take that is
    // still being resumed (no handles yet) from one that has ended.
    let handles: RecordingHandles | null = null;
    try {
      const h = await resumeHostRecording({
        journal,
        channels: handed,
        // The host's own track is recorded from here on, so it needs the same
        // streams a fresh take passes: the MP4 stream (board mix included) and
        // the raw mic for the WAV master.
        localStream: withBoardAudio(localStreamRef.current!, boardRef.current),
        micStream: switchableMediaRef.current?.micStream ?? localStreamRef.current ?? undefined,
        hostName: localNameRef.current,
        onError,
        onWarn: (msg, reason = 'failed', who) => {
          // A commit to the crash copy can give up some seconds after End &
          // save closed the files. A warning for a take that has ended must not
          // put a notice over the saved take or mark the take after it. Before
          // the handles exist the take is still being resumed, and what it
          // reports then belongs on screen.
          if (handles && recordingRef.current !== handles) return;
          // The notice is shared and the next problem replaces it, so a lost
          // crash copy is also said in the take's own status line, which stays
          // until the take ends.
          const lost = lostCrashCopy(reason, journal);
          setState((s) => ({ ...withProblem(s, problem(reason, msg, who)), ...(lost ? { unprotectedRecording: true } : {}) }));
        },
      });
      recordingRef.current = handles = h;
      // A guest the resume took up again was told when its take began, and its
      // channel was already here, so nothing else marks it for the call-audio
      // copy the host keeps of everyone it records.
      const told = new Set<string>(h.slotPeerIds?.values());
      // A guest ignores the re-announced take it is already in and opens no
      // other channel, so one that arrived meanwhile is bound here, the way a
      // channel arriving during a take is, or its file would stop at the crash.
      for (const late of pendingChannelsRef.current) {
        if (handed.includes(late)) continue;
        const name = remotePeersRef.current.find((r) => r.peerId === late.peerId)?.name ?? undefined;
        const audio = recordingChannelKind(late.channel.label).base === DATA_CHANNEL_RECORDING_AUDIO;
        if (!audio) told.add(late.peerId);
        const bind = audio ? bindHostAudioChannel : bindHostGuestChannel;
        const onGuestError = (e: unknown) => setState((s) => withProblem(s, guestProblem(e, name)));
        void bind(late.channel, h, late.peerId, onGuestError, name).catch(onGuestError);
      }
      setToldPeers([...told]);
      pendingChannelsRef.current = [];
      resumeJournalRef.current = null;
      setFolder(h.dir ?? dirRef.current);
      // Still the original take's start: the markers and every offset in the
      // report are measured from it, across both host files.
      hostStartRef.current = h.hostStartMs ?? Date.now();
      // The markers placed before the crash belong to this take; its report is
      // built from this list and the crash copy is removed when the take ends
      // unless the folder did not take back all of a guest's file at the resume.
      markersRef.current = [...journal.notes.markers];
      relayedMarkersCountRef.current = markersRef.current.filter((m) => m.from !== 'host').length;
      // A screen share that was already running sent its channel before the
      // take was back, and nothing binds that channel: the share is recorded
      // again only once it is restarted, so the host is told whose it is.
      const unrecorded = new Map<string, string>();
      for (const [id, connection] of peersRef.current) {
        const screen = idleScreensRef.current.get(connection);
        // A share that has stopped closed its channel.
        if (!screen || screen.readyState === 'closed') continue;
        unrecorded.set(id, remotePeersRef.current.find((r) => r.peerId === id)?.name ?? '');
        // The close is what tells the sharer's page, too.
        screen.close();
      }
      // The notice goes when they share again; that a part is missing stays true.
      for (const [id, name] of idleSharersRef.current) noteLost(h, unrecordedShareText(unrecorded.get(id) || name));
      idleSharersRef.current.clear();
      unrecordedScreensRef.current = unrecorded;
      if (h.shareLost) void h.journal?.flushNotes();
      // The take after this one must not reuse its number: the summary lists
      // takes by it.
      takeRef.current = Math.max(takeRef.current, h.take ?? 0);
      signalRef.current?.send({
        type: 'recording-started',
        recordingId: h.recordingId,
        kind: 'camera',
        filename: resumedName(h.recordingId, 'mp4'),
      });
      // The record of who was told starts again with that announcement. A guest
      // whose channel the resume took up was told before the interruption, so
      // it is confirmed from here, and the guests the crash copy names go
      // beside it.
      const resumedAt = Date.now();
      const notice = (noticeLogRef.current = new NoticeLog(
        remotePeersRef.current,
        resumedAt,
        peopleFromNotes(journal.notes.files)
      ));
      // By the room's list and not by `told` alone: a connection that left
      // while its channel waited is still in `told`, and is not in the room.
      for (const p of remotePeersRef.current) {
        if (told.has(p.peerId)) notice.confirmed(p, resumedAt);
      }
      phaseRef.current = 'recording';
      setState((s) => ({
        ...s,
        phase: 'recording',
        safeCopy: false,
        takeStartedAt: h.hostStartMs ?? Date.now(),
        peerRecording: true,
        take: takeRef.current,
        resumeOffer: null,
        markers: markersRef.current,
        unrecordedScreens: [...unrecorded.values()],
      }));
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return; // the folder prompt was dismissed
      setState((s) => withProblem(s, problemFrom(e)));
    } finally {
      recoveryBusyRef.current = false;
      setState((s) => ({ ...s, recoveryBusy: false }));
    }
  }, [cancelCountdown, setFolder]);

  /** Rebuild the interrupted take into a folder this browser can write to. */
  const saveRecordingFromCall = useCallback(async () => {
    const journal = resumeJournalRef.current;
    if (!journal || recoveryBusyRef.current) return;
    cancelCountdown();
    recoveryBusyRef.current = true;
    setState((s) => ({ ...s, recoveryBusy: true }));
    try {
      const folder = await pickRecordingDirectory();
      // A file of the failed save that closed after its rebuilt one would take its place.
      await Promise.race([
        failedFilesRef.current,
        new Promise<void>((r) => afterRunningTime(SCREEN_OPENING_TIMEOUT_MS, r)),
      ]);
      // `unread` never clears by itself: a copy that was not read in full at the join is read again.
      const now = journal.unread
        ? ((await findTakeJournals()).find((j) => j.dirName === journal.dirName) ?? journal)
        : journal;
      // The notes of a Backup that storage refused are on this page only.
      const lacking = journal.notes.backups.filter((b) => !now.notes.backups.some((own) => own.file === b.file));
      if (lacking.length > 0) now.note((n) => n.backups.push(...lacking));
      const result = await saveRecoveredTake(now, folder, tabOnlyFilesRef.current);
      const missing = result.files.filter((f) => f.source === 'failed').map((f) => f.name);
      const total = result.files.length;
      const saved = total - missing.length;
      const takeNotice = { take: journal.notes.take, saved, total, missing, syncSaved: result.json !== null };
      // The save says when the crash copy was left in browser storage: a file
      // is not in the folder in full, or the sync file was not written. Until
      // it is removed the take is still here, to resume or to save again.
      if (result.kept) {
        setState((s) => ({ ...s, takeNotice }));
        return;
      }
      resumeJournalRef.current = null;
      tabOnlyFilesRef.current = new Map();
      nothingToResumeRef.current = true;
      // With the crash copy gone the take cannot be continued, so the guests
      // still recording it are told it ended, the way End & save tells them.
      // Everyone in the room hears this stop, so none of them is sent another.
      stoppedPeersRef.current = new Set(peersRef.current.keys());
      endedTakesRef.current.add(journal.notes.recordingId);
      signalRef.current?.send({ type: 'recording-stop', recordingId: journal.notes.recordingId });
      leftOnlyHereRef.current = [];
      const { take, hostStartMs } = journal.notes;
      // By its start too: an older crash copy can have the same number.
      const whole = (t: TakeEntry) =>
        t.verdict === 'failed' &&
        t.take === take &&
        t.startedAt === hostStartMs &&
        result.files.every((f) => f.source !== 'failed' && !f.noPicture);
      const fileHeld = guestHeldInTab();
      setState((s) => ({
        ...s,
        ...(s.recordingReason === 'save-failed' ? NO_PROBLEM : {}),
        resumeOffer: null,
        takeNotice,
        // This take's sync.json is in the folder. The one in this tab is of a take before it.
        ...(s.takes.some(whole) ? { heldInTab: fileHeld || sidecarsOnlyHere(s) } : {}),
        takes: s.takes.map((t) => {
          if (!whole(t)) return t;
          const { stillMissing: trouble = [], ...entry } = t;
          return { ...entry, files: saved, verdict: trouble.length > 0 ? 'attention' : 'saved', trouble, folder: folder.name || 'your folder' };
        }),
      }));
    } catch (e) {
      if ((e as { name?: string })?.name === 'AbortError') return;
      setState((s) => withProblem(s, problemFrom(e)));
    } finally {
      recoveryBusyRef.current = false;
      setState((s) => ({ ...s, recoveryBusy: false }));
    }
  }, [cancelCountdown, guestHeldInTab]);

  const dismissTakeNotice = useCallback(() => setState((s) => ({ ...s, takeNotice: null })), []);

  /** The crash copy stays in this browser, where the lobby lists it. What only this tab holds whole stays on offer here. */
  const leaveRecordingForLater = useCallback(() => {
    const journal = resumeJournalRef.current;
    if (!journal || recoveryBusyRef.current) return;
    leftForLaterRef.current.add(journal.dirName);
    // The full disk that failed the save can have refused them then.
    void journal.flushNotes();
    resumeJournalRef.current = null;
    tabOnlyFilesRef.current = new Map();
    const lastTakeBackups = (lastTakeBackupsRef.current = leftOnlyHereRef.current);
    setState((s) => ({ ...s, resumeOffer: null, lastTakeBackups }));
  }, []);

  /**
   * Leave the summary and go back to the call so another take can be recorded.
   * The directory handle and take counter persist, so take 2 opens new files in
   * the same folder with no second prompt.
   */
  const newTake = useCallback(() => {
    recordingRef.current = null;
    hostStartRef.current = null;
    markersRef.current = [];
    relayedMarkersCountRef.current = 0;
    // A guest mints a new recordingId (channel-label key) per take. Without
    // this, a dead take-1 channel left pending claims slot 0 in take 2 before
    // the real take-2 channel arrives.
    forgetPreTakeGuestChannels(pendingChannelsRef);
    resumeJournalRef.current = null;
    // What a save that failed left only in this tab stays on offer. And a Present-only page can have become the
    // host: a screen it recorded as a guest may be nowhere else.
    const offered = offerBackups([]);
    for (const ref of [backupUrlRef, wavBackupUrlRef]) {
      if (ref.current && !offered.earlierTakeBackups.some((f) => f.url === ref.current)) URL.revokeObjectURL(ref.current);
      ref.current = null;
    }
    const guestFileHeld = guestHeldInTab();
    setState((s) => ({
      ...s,
      ...offered,
      phase: s.remotePeers.some(isStagePeer) ? 'in-call' : 'waiting',
      markers: [],
      summary: null,
      backupBlobUrl: null,
      wavBackupBlobUrl: null,
      backupBytes: null,
      wavBackupBytes: null,
      // The Backups go with the take; sync.json and the chapters stay in this tab until a take saves them.
      heldInTab: guestFileHeld || sidecarsOnlyHere(s),
      unprotectedRecording: false,
      resumeOffer: null,
      takeNotice: null,
    }));
  }, [guestHeldInTab, offerBackups]);

  /** Mark a finished take as discarded. Never deletes files — that is the user's call. */
  const discardTake = useCallback((take: number) => {
    setState((s) => ({
      ...s,
      takes: s.takes.map((t) => (t.take === take ? { ...t, discarded: !t.discarded } : t)),
    }));
  }, []);

  /**
   * Host: save the offered backups into the recording folder, or, handed the
   * picked files a row showed, those files. Must run inside a click.
   */
  const acceptBackups = useCallback(async (only?: BackupTransfer[]) => {
    const intake = backupIntakeRef.current;
    if (!intake) return;
    // This click covers exactly the offers that were on screen when it was
    // pressed. An offer that arrives, or whose size changes, while the folder
    // prompt is open is a backup the host was never shown: it waits for the
    // next Save instead of being taken at a size nobody read.
    // A picked file is asked about in a row of its own, which hands over the
    // files it showed; without them this is the Save on the backups.
    const shown = only ?? backupShownRef.current.filter((t) => t.kind !== 'file');
    // A folder already chosen this session is reused, so a take and the backups
    // returned for it sit together; otherwise this click opens the prompt.
    const saveIn = async (dir: FsDirectoryHandle, offers: BackupTransfer[]) => {
      const putBack = await intake.accept(dir, offers);
      // The folder is gone: the next press asks for another one.
      if (putBack && dirRef.current === dir) setFolder(null);
      return putBack;
    };
    const sayGone = (e: unknown) =>
      sayFolder(folderErrorMessage(e, 'Press Save to folder again and choose a folder.'));
    let putBack: PutBack | undefined;
    if (dirRef.current) {
      putBack = await saveIn(dirRef.current, shown);
      if (!putBack?.offers.length) return;
    }
    let dir: FsDirectoryHandle;
    try {
      dir = await pickRecordingDirectory();
    } catch {
      // Dismissed, or too long after the click for the browser to ask: the offers stay, and Save can be pressed again.
      if (putBack) sayGone(putBack.error);
      return;
    }
    setFolder(dir);
    clearFolderAlert();
    putBack = await saveIn(dir, putBack?.offers ?? shown);
    if (putBack?.offers.length) sayGone(putBack.error);
  }, [clearFolderAlert, sayFolder, setFolder]);

  const declineBackups = useCallback(
    () => backupIntakeRef.current?.decline(backupShownRef.current.filter((t) => t.kind !== 'file')),
    []
  );

  /** Host: turn down the picked files a row showed. */
  const declineFiles = useCallback(
    (shown: BackupTransfer[]) => backupIntakeRef.current?.decline(shown),
    []
  );

  /** Host: give up on a dead transfer, so its sender may offer that name again. */
  const dismissBackup = useCallback(async (id: string) => {
    await backupIntakeRef.current?.dismiss(id);
  }, []);

  /** Host: end a transfer that is still running. A backup keeps the part that arrived; a picked file is removed whole. */
  const stopBackup = useCallback((id: string) => backupIntakeRef.current?.stop(id), []);

  /** Guest: send these leftover backups to the host, at once or as soon as the host is connected. */
  const sendBackups = useCallback((files: File[]) => {
    const report = () => {
      const held = roleRef.current === 'host' ? {} : { heldInTab: guestHeldInTab() };
      setState((s) => ({ ...s, backupTransfers: backupSendsRef.current.map((b) => b.item), ...held }));
    };
    const added: BackupSend[] = [];
    let after: Promise<unknown> = Promise.all(backupSendsRef.current.map((b) => b.done));
    for (const file of files) {
      // The same backup chosen twice travels once.
      if (backupSendsRef.current.some((b) => b.item.id === file.name && !b.settled)) continue;
      const send = new BackupSend({
        file,
        after,
        // A take being recorded here always goes first.
        hold: () => recordingRef.current !== null,
        onChange: report,
      });
      after = send.done;
      backupSendsRef.current.push(send);
      added.push(send);
    }
    report();
    const hostId = remotePeersRef.current.find((r) => r.role === 'host')?.peerId;
    const host = hostId ? peersRef.current.get(hostId) : undefined;
    // Only the new ones: the others already have a channel on this connection.
    if (host) void attachBackupSends(host, added).catch(() => {});
  }, [guestHeldInTab]);

  /**
   * Anyone but the host: offer the host one picked file for its recording
   * folder. Only its name and size leave this device before the host accepts.
   */
  const sendFile = useCallback((file: File) => {
    // The host takes files and sends none; its page is offered no control.
    if (roleRef.current === 'host') return;
    const report = () =>
      setState((s) => ({ ...s, backupTransfers: backupSendsRef.current.map((b) => b.item) }));
    // No `after`: the host answers backups and files apart, and a file behind
    // a backup the host has not answered would never start.
    const send = new BackupSend({
      file,
      shared: true,
      // A take being recorded here always goes first.
      hold: () => recordingRef.current !== null,
      onChange: report,
    });
    backupSendsRef.current.push(send);
    report();
    const hostId = remotePeersRef.current.find((r) => r.role === 'host')?.peerId;
    const host = hostId ? peersRef.current.get(hostId) : undefined;
    if (host) void attachBackupSends(host, [send]).catch(() => {});
  }, []);

  /**
   * What each file of the running take has recorded or received so far. The
   * track panel calls this on its own timer, so a chunk arriving never
   * renders React.
   */
  const readTrackHealth = useCallback((): TrackReading[] => {
    const h = recordingRef.current;
    if (!h) return [];
    const rows = collectTrackHealth(
      h,
      remotePeersRef.current.map((p) => ({
        peerId: p.peerId,
        name: p.name,
        // Only a guest sends the host a camera, and one whose browser said
        // it cannot record is already named in a notice of its own.
        expected:
          p.role === 'guest' && !p.companion && !p.notRecorded && capabilitiesRef.current[p.peerId]?.mp4 !== false,
      }))
    );
    // A tab the host removed offers nothing after the take.
    if (removedRef.current) for (const row of rows) delete row.deferred;
    return rows;
  }, []);

  /**
   * What happens now to what this person shares: it is being `saved` in the
   * take, it is kept to be sent `later`, or neither (null).
   */
  const readOwnShare = useCallback((): 'saved' | 'later' | null => {
    const h = recordingRef.current;
    if (!h?.screenRecorder || h.screenRecorder.failed) return null;
    if (h.screenWriter) {
      // A refused piece never reaches the file, and one that is being written is only a moment behind.
      // shortcut: a share that hardly changes on a full disk takes long to fall this far behind, let FileWriter say that it failed when that matters
      return h.screenRecorder.totalBytes - h.screenWriter.size < MAX_BYTES_BEHIND ? 'saved' : null;
    }
    if (hostLeftTakeRef.current) return null;
    // Deferred, when its Backup is on disk; one in memory goes on being streamed. Otherwise the backlog cap ended it.
    // A tab the host removed offers nothing after the take.
    if (h.screenSender?.isAbandoned) return h.deferred && h.screenBackup?.dirName && !removedRef.current ? 'later' : null;
    return h.screenChannel?.readyState === 'open' ? 'saved' : null;
  }, []);

  /**
   * Read once how this device is coping. Both figures exist already: the WAV
   * recorder counts the audio it had to pad, and the browser says when a live
   * encoder is limited by the processor. Meant to be polled every few seconds.
   */
  const readLoad = useCallback(async (): Promise<LoadSample> => {
    const h = recordingRef.current;
    const limited = await Promise.all([...peersRef.current.values()].map((p) => p.cpuLimited()));
    return {
      audioDroppedMs: (h?.hostPcm ?? h?.guestPcm)?.droppedMs ?? 0,
      cpuLimited: limited.includes(true),
    };
  }, []);

  /** Turn low-power mode on or off for every connection, now and later. */
  const setLowPower = useCallback((on: boolean) => {
    lowPowerRef.current = on;
    for (const p of peersRef.current.values()) p.setLowPower(on);
    setState((s) => ({ ...s, lowPower: on }));
  }, []);

  /** Stop taking everyone else's video, or take it again, on every connection. */
  const setIncomingVideoOff = useCallback((off: boolean) => {
    incomingVideoOffRef.current = off;
    for (const p of peersRef.current.values()) p.setIncomingVideoOff(off);
    setState((s) => ({ ...s, incomingVideoOff: off }));
  }, []);

  /**
   * Guest: keep takes on this device while they record and send them to the
   * host afterwards, or go back to streaming them. Turned on during a take it
   * stops that take's streams at once. A take that was not streamed cannot be
   * streamed again, so it stays on until that take has ended. Nothing changes
   * while a take is being saved.
   */
  const setSendLater = useCallback((on: boolean) => {
    // A host writes its own files, and a present-only device has no camera backup.
    if (roleRef.current !== 'guest' || companionRef.current) return;
    // A take that is being saved has already decided what is streamed and what is kept.
    if (phaseRef.current === 'finalizing') return;
    const h = recordingRef.current;
    if (!on && h?.deferred) return;
    if (on && h?.sender && !deferGuestStreams(h)) {
      setState((s) => withProblem(s, problem('send-later-refused', SEND_LATER_REFUSED)));
      return;
    }
    sendLaterRef.current = on;
    setState((s) => ({ ...s, sendLater: on }));
  }, []);

  /** A refusal is an event: cleared as it is sent away, so that the next one is said again. */
  const dismissSendLaterRefused = useCallback(
    () =>
      setState((s) => ({
        ...s,
        ...(s.recordingReason === 'send-later-refused' ? NO_PROBLEM : {}),
        quietProblems: { ...s.quietProblems, 'send-later-refused': undefined },
      })),
    []
  );

  /**
   * Raise or lower this person's hand. It travels with presence, which is sent
   * again to everyone who joins and after a reconnect, so nobody misses it.
   */
  const setHandRaised = useCallback(
    (raised: boolean) => {
      handRaisedRef.current = raised;
      sendPresence();
      setState((s) => ({ ...s, handRaised: raised }));
    },
    [sendPresence]
  );

  /** React: drawn on this person's own tile at once, and sent for everyone else's. */
  const sendReaction = useCallback((reaction: Reaction) => {
    // Everyone else takes one a second from a sender, so no more than that is sent.
    if (!takeReaction(reactionsRef, OWN_REACTION, reaction, Date.now())) return;
    setState((s) => ({ ...s, reactions: reactionsRef.current }));
    signalRef.current?.send({ type: 'reaction', reaction });
  }, []);

  /**
   * Build the soundboard on first use and route its mix to every peer.
   *
   * From here on the mix replaces the raw mic on every connection, now and later
   * (withBoardAudio), and in the MP4 and backup of every take STARTED later. The
   * WAV master keeps the raw mic (micStream), so a sting is never baked into the
   * uncompressed master where it could not be re-timed. A take already running
   * keeps the track it started with — a live MediaRecorder can't have its track
   * swapped — so the pads alone are mixed into that track (mixIn); where there is
   * no such graph they survive only as chapter markers.
   */
  const openMediaBoard = useCallback((): MediaBoard | null => {
    if (boardRef.current) return boardRef.current;
    const mic = localStreamRef.current;
    if (!mic || mic.getAudioTracks().length === 0) return null;
    let board: MediaBoard;
    try {
      // The mix is built on the microphone alone, and the pads alone go onto the
      // stable track: a take that is already recording holds that track, and a
      // mix built on it would carry every pad twice.
      const media = switchableMediaRef.current;
      board = new MediaBoard(media?.micStream ?? mic, undefined, (pads) => media?.mixIn(pads) ?? false);
    } catch {
      return null; // no Web Audio here; the call is unaffected
    }
    const mixed = board.outputTrack;
    // EVERY peer, not just the primary one — the same mesh trap as screen share.
    if (mixed) for (const p of peersRef.current.values()) p.replaceAudioTrack(mixed);
    boardRef.current = board;
    return board;
  }, []);

  const sendChat = useCallback((text: string, to?: string) => {
    const ts = Date.now();
    // Lines go over the connections to the other browsers, not through the
    // Room. A line for one person goes to that connection alone. A line that
    // does not get through is not sent later; the sender's own line says to
    // whom it did not get through. A Present-only device gets the line and is
    // never named: it is someone's second screen, not a person.
    const handed = new Map<string, boolean | undefined>();
    if (to) handed.set(to, peersRef.current.get(to)?.sendChat(text, true));
    else for (const [id, peer] of peersRef.current) handed.set(id, peer.sendChat(text, false));
    const toRole: Role = (to && remotePeersRef.current.find((r) => r.peerId === to)?.role) || 'guest';
    const notDeliveredTo = to
      ? handed.get(to) ? [] : [{ peerId: to, role: toRole }]
      : remotePeersRef.current
          .filter((r) => !r.companion && !handed.get(r.peerId))
          .map((r) => ({ peerId: r.peerId, role: r.role ?? 'guest' }));
    const from: Role = roleRef.current ?? 'host';
    const msg: ChatMessage = {
      from,
      text,
      ts,
      self: true,
      ...(localNameRef.current ? { fromName: localNameRef.current } : {}),
      ...(to ? { private: true, toPeerId: to, toRole } : {}),
      // A page the host removed lists nobody: its line went nowhere, and the empty list says so.
      ...(notDeliveredTo.length || removedRef.current ? { notDeliveredTo } : {}),
    };
    messagesRef.current = [...messagesRef.current, msg];
    setState((s) => ({
      ...s,
      messages: messagesRef.current,
    }));
  }, []);

  /**
   * Host: offer this teleprompter script to everyone else in the room. False
   * when it did not go out because the socket is not open. The Room
   * passes on only a host's, and only a text within MAX_SCRIPT_LENGTH.
   */
  const sendScript = useCallback(
    (text: string): boolean => signalRef.current?.send({ type: 'script', text }) ?? false,
    []
  );

  /** The person took the offered script or turned it down. */
  const dismissIncomingScript = useCallback(() => {
    setState((s) => ({ ...s, incomingScript: null }));
  }, []);

  /** Host: choose whether one guest is recorded in the takes that follow. The Room's answer updates the state. */
  const setPeerRecorded = useCallback((peerId: string, recorded: boolean) => {
    signalRef.current?.send({ type: 'peer-recorded', peerId, recorded });
  }, []);

  /**
   * Host: lock or unlock the room, turn its waiting room on or off, or set or
   * remove its passcode. Changes nothing here: the Room's `room-access` answer does.
   */
  const setRoomAccess = useCallback((change: { locked?: boolean; waitingRoom?: boolean; passcode?: string | null }) => {
    signalRef.current?.send({ type: 'room-access', ...change });
  }, []);

  /** Answer the Room's request for a passcode. Its next `door` or `role-assigned` is the answer. */
  const sendPasscode = useCallback((code: string) => {
    signalRef.current?.rejoin(code);
  }, []);

  /** Host: let one waiting person in, or refuse them. Their `role-assigned` or close is the answer. */
  const admitPeer = useCallback((peerId: string, admit: boolean) => {
    signalRef.current?.send({ type: 'admit', peerId, admit });
  }, []);

  /** Host: ask for one person's microphone to be turned off. Their page does it, and their presence shows it. */
  const mutePeer = useCallback((peerId: string) => {
    signalRef.current?.send({ type: 'peer-mute', peerId });
  }, []);

  /** Host: ask one person to do something about their connection. False when it did not go out. Their page asks them. */
  const askPeer = useCallback(
    (peerId: string, ask: HelpAsk): boolean => signalRef.current?.send({ type: 'peer-help', peerId, ask }) ?? false,
    []
  );

  /** The person turned down the host's ask. */
  const dismissHelpAsk = useCallback(() => {
    setState((s) => ({ ...s, helpAsk: null }));
  }, []);

  /** The person accepted the host's ask: the socket is dropped and opened again, and joining rebuilds the rest. */
  const restartConnection = useCallback(() => {
    setState((s) => ({ ...s, helpAsk: null }));
    // The restart is the rebuild of this cooldown: a second failed connection
    // right after it must not tear every connection down again.
    lastIceReconnectRef.current = Date.now();
    signalRef.current?.reconnect();
  }, []);

  /** Host: remove one person from the room. The Room closes their socket, and its `peer-left` updates the state. */
  const removePeer = useCallback((peerId: string) => {
    signalRef.current?.send({ type: 'peer-remove', peerId });
  }, []);

  const toggleScreenShare = useCallback(
    async (source?: PresentSource): Promise<string | null> => {
      if (releasedRef.current) return null;
      const peer = peerRef.current;
      // A guest's screen recording travels over its connection to the host.
      // The host writes its own to the folder, so it can present with nobody
      // connected.
      if (!peer && roleRef.current !== 'host') return null;
      if (!screenSharingRef.current) {
        if (presentPendingRef.current) return null;
        presentPendingRef.current = true;
        let screen: MediaStream;
        let isRearCamera = false;
        let customStop: (() => void) | null = null;
        let deck: PresentedSlides | null = null;
        try {
          if (source === 'rear-camera') {
            screen = await presentRearCamera();
            isRearCamera = true;
          } else if (source instanceof File) {
            // Heard on a computer, where the presenter wears headphones. A phone
            // on its loudspeaker, or a present-only device beside the one with
            // the microphone, would put the sound back into the call.
            const res = await presentFile(source, !isPhone() && !companionRef.current);
            screen = res.stream;
            customStop = res.stop;
          } else if (Array.isArray(source)) {
            deck = await presentSlides(source);
            screen = deck.stream;
            customStop = deck.stop;
          } else {
            screen = await getScreenStream();
          }
        } catch (e) {
          // A dismissed screen picker is no error. A list of files that cannot be presented says why.
          return Array.isArray(source) && e instanceof Error ? e.message : null;
        } finally {
          presentPendingRef.current = false;
        }
        if (releasedRef.current) {
          try {
            if (customStop) customStop();
            else screen.getTracks().forEach((t) => t.stop());
          } catch {}
          return null;
        }
        const track = screen.getVideoTracks()[0];
        if (!track) return null;
        screenTrackRef.current = track;
        screenStreamRef.current = screen;

        if (isRearCamera) {
          // Stopping the share must bring the front camera back (on a phone the rear
          // camera replaced it: one camera at a time), so hand that to stopScreenShare.
          const target = switchableMediaRef.current?.activeCamId || 'user';
          if (isPhone()) {
            const camOn = camOnRef.current;
            setCam(false);
            // After setCam: from here on it only keeps what it is given.
            keepCamAfterShare(camOn);
            switchableMediaRef.current?.currentCameraTrack?.stop?.();
          }
          customStop = () => {
            const camOn = camAfterShareRef.current;
            if (camOn !== null) {
              keepCamAfterShare(null);
              setCam(camOn);
            }
            if (!releasedRef.current) void switchCamera(target).catch(() => {});
          };
        }
        customStopRef.current = customStop;

        // EVERY peer, not just the primary one. On its OWN stream id (not the
        // camera stream) so each remote receives it as a distinct stream and
        // gives it its own tile. Renegotiation fires via onnegotiationneeded.
        //
        // This used to add the track to peerRef.current alone, so in a mesh
        // exactly ONE other person saw the shared screen and the rest saw
        // nothing — with no error on either side.
        for (const p of peersRef.current.values()) {
          for (const tk of screen.getTracks()) {
            p.addTrack(tk, screen);
          }
        }
        // If a recording is running, capture the screen to its own file too —
        // otherwise a twenty-minute deck presentation leaves no trace on disk.
        const rec = recordingRef.current;
        if (rec && phaseRef.current === 'recording') {
          void startScreenRecording(
            rec,
            screen,
            rolePicker(roleRef.current),
            peer,
            (e) => setState((s) => withProblem(s, problemFrom(e))),
            localNameRef.current
          ).then(
            () => {
              // It also resolves when it started nothing.
              if (!rec.screenRecorder) return;
              setState(shareRecorded);
            },
            () => {
              rec.screenMissed = true;
              const now = recordingRef.current;
              // A later take runs: this share was not part of it.
              if (now && now !== rec) return;
              const words =
                now === rec && screenStreamRef.current === screen ? SCREEN_NOT_SAVED : EARLIER_SCREEN_NOT_SAVED;
              setState((s) => withProblem(s, problem('own-screen', words)));
            }
          );
        }
        // Stop via the browser's native "Stop sharing" affordance.
        track.addEventListener('ended', () => stopScreenShare());
        screenSharingRef.current = true;
        // A desktop screen sharer sees a "You’re sharing your screen" card, not a
        // mirror of their screen (a hall of mirrors). A rear camera or a file has
        // nothing to mirror, and its presenter needs the viewfinder to see it.
        setState((s) => ({
          ...s,
          screenSharing: true,
          presentingRearCamera: isRearCamera,
          localScreenStream: isRearCamera || source instanceof File || deck ? screen : null,
          slides: deck,
        }));
        sendPresence();
      } else {
        stopScreenShare();
      }
      return null;
    },
    [sendPresence, stopScreenShare, switchCamera, setCam, keepCamAfterShare]
  );

  const startRecording = useCallback(async () => {
    // A resume or a save of the interrupted take is still running on its crash
    // copy and its guests: a fresh take beside it would be a second one.
    if (recoveryBusyRef.current) return;
    // A host records its own camera with nobody connected. What a take
    // cannot do without is the stream, and a tab that has let go of the
    // room holds none.
    const localStream = localStreamRef.current;
    if (!localStream) return;
    const recordingId = crypto.randomUUID();
    const lastTake = takeRef.current;
    // Null while the take is still starting: the warning callback tells that from a take that has ended.
    let handles: RecordingHandles | null = null;
    let failed = false;
    /** The page can have left, been closed by the room or gone away during any wait of the start. */
    const hasLeft = () => releasedRef.current || FINAL_PHASES.includes(phaseRef.current);
    // What the recorders and files of a failed start still report is about no take, and must not replace the reason.
    const onError = (e: unknown) => {
      if (!failed) setState((s) => withProblem(s, problemFrom(e)));
    };
    const fail = (e: unknown) => {
      failed = true;
      const name = (e as { name?: string })?.name;
      // A direct call with no folder opens the picker inside startHostRecording, and dismissing it is no failure.
      if (name === 'AbortError' && !dirRef.current) return;
      if (name && LOST_FOLDER.includes(name)) setFolder(null);
      if (hasLeft()) return;
      const reason = name && LOST_FOLDER.includes(name) ? 'folder' : problemOf(e);
      setState((s) => withProblem(s, problem(reason, folderErrorMessage(e))));
    };
    const stopIfLeft = () => {
      if (hasLeft()) throw new Error('left');
    };
    takeTroubleRef.current = false;
    unrecordedScreensRef.current.clear();
    idleSharersRef.current.clear();
    setState((s) => ({ ...s, ...NOTHING_SAID, unrecordedScreens: [], resumeOffer: null, takeNotice: null }));
    resumeJournalRef.current = null;
    // Every failure below used to vanish: RoomView called this as
    // `void startRecording()`, so an unsupported codec, a rejected file picker
    // or a DataChannel hiccup produced no state change and no log. The user
    // clicked Record and nothing happened, forever.
    try {
    if (roleRef.current === 'guest') {
      // Guests don't drive recording — the host does, and this is only
      // reachable if a guest UI somehow still offers the button.
      await beginGuestRecording();
      return;
    }
    {
      // Forget any guest channels that arrived before this take started. Guests
      // create channels only after recording-started, so older channels belong to
      // a previous host connection or take.
      forgetPreTakeGuestChannels(pendingChannelsRef);
      markersRef.current = [];
      relayedMarkersCountRef.current = 0;
      setState((s) => ({ ...s, markers: [] }));
      takeRef.current += 1;
      // Nobody is proven told for this take until its recording channel arrives.
      setToldPeers([]);
      // Storage the browser cannot describe is storage this take cannot promise;
      // Record runs either way and the folder recording is untouched.
      let journal = false;
      try {
        // Record must never hang on a storage question: no answer within a second is no promise.
        const estimate = await Promise.race([
          navigator.storage?.estimate?.(),
          new Promise<undefined>((resolve) => setTimeout(resolve, 1000)),
        ]);
        journal = journalSpaceCheck(
          estimate?.quota,
          estimate?.usage,
          presetForTrack(localStream.getVideoTracks()[0])
        );
      } catch {
        /* estimate() failed; the take records without the crash copy */
      }
      stopIfLeft();
      const dir = dirRef.current;
      recordingRef.current = handles = await startHostRecording({
        recordingId,
        localStream: withBoardAudio(localStream, boardRef.current),
        micStream: switchableMediaRef.current?.micStream ?? localStream,
        take: takeRef.current,
        journal,
        room: slug,
        hostName: localNameRef.current,
        ...(dir ? { dir } : {}),
        // Deliberately NOT phase:'error'. That unmounts CallStage, removing the
        // only button that closes the file handle — so a transient disk error
        // used to destroy the whole recording.
        onError,
        onFail: fail,
        left: hasLeft,
        onWarn: (msg, reason = 'failed', who) => {
          // A commit to the crash copy can give up some seconds after End &
          // save closed the files; a warning for a take that has ended must
          // not put a notice over the saved take or mark the one after it.
          if (failed || (handles && recordingRef.current !== handles)) return;
          // The notice is shared and the next problem replaces it, so a lost
          // crash copy is also said in the take's own status line, which stays
          // until the take ends.
          const lost = lostCrashCopy(reason, handles?.journal);
          setState((s) => ({ ...withProblem(s, problem(reason, msg, who)), ...(lost ? { unprotectedRecording: true } : {}) }));
        },
      });
      stopIfLeft();
      const taken = recordingRef.current?.dir ?? dir ?? dirRef.current;
      // Another folder was picked after this take had taken its own.
      if (dir && dirRef.current && dirRef.current !== dir) sayFolder(takeHadStarted(taken));
      setFolder(taken);
      hostStartRef.current = recordingRef.current?.hostStartMs ?? Date.now();
    }
    // Already presenting when Record was pressed: start the screen file too,
    // or everything shared before the first toggle is lost.
    const activeScreen = screenStreamRef.current;
    const recNow = recordingRef.current;
    if (activeScreen && recNow) {
      await startScreenRecording(
        recNow,
        activeScreen,
        rolePicker(roleRef.current),
        peerRef.current,
        onError,
        localNameRef.current
      );
    }
    if (handles?.ending) return;
    stopIfLeft();
    signalRef.current?.send({
      type: 'recording-started',
      recordingId,
      kind: 'camera',
      filename: `host_${recordingId}.mp4`,
    });
    // Who that announcement went to, as this page lists the room.
    noticeLogRef.current = new NoticeLog(remotePeersRef.current, Date.now());
    phaseRef.current = 'recording';
    setState((s) => ({
      ...s,
      phase: 'recording',
      safeCopy: false,
      takeStartedAt: hostStartRef.current ?? Date.now(),
      peerRecording: true,
      take: takeRef.current,
      // A crash copy can also have been lost while the take started.
      unprotectedRecording: s.unprotectedRecording || recordingRef.current?.unprotected === true,
    }));
    } catch (e) {
      // Leave ended this take and saved it: there is no start left to undo.
      if (handles?.ending) return;
      takeRef.current = lastTake;
      if (handles) {
        // Let go of before the undo: neither Leave nor a room that closed this tab waits for a take that never ran.
        recordingRef.current = null;
        hostStartRef.current = null;
      }
      if (!failed) fail(e);
      // The room closed this tab during the start, and the effect that lets go then kept what the start still used.
      // `release` is declared below, so it cannot be named in the list of dependencies; it never changes.
      if (FINAL_PHASES.includes(phaseRef.current)) release();
      if (handles) await undoHostStart(handles, hasLeft());
    }
  }, [beginGuestRecording, sayFolder, setFolder, slug]);

  /** The Record click. With no folder it does nothing, so nobody sits through a count while the host looks for one. */
  const recordWithCountdown = useCallback(async () => {
    if (startingRef.current || recoveryBusyRef.current || !dirRef.current || takeRuns()) return;
    startingRef.current = true;
    try {
      const ms = RECORD_COUNTDOWN_S * 1000;
      const endsAt = Date.now() + ms;
      setState((s) => ({ ...s, countdownEndsAt: endsAt }));
      // A cue for the other screens. The take does not wait to hear it arrived.
      signalRef.current?.send({ type: 'recording-countdown', seconds: RECORD_COUNTDOWN_S });
      const go = await new Promise<boolean>((resolve) => {
        const settle = (ok: boolean) => {
          clearTimeout(timer);
          countdownSettleRef.current = null;
          resolve(ok);
        };
        const timer = setTimeout(() => settle(true), ms);
        countdownSettleRef.current = settle;
      });
      setState((s) => ({ ...s, countdownEndsAt: null }));
      if (!go) return;
      await startRecording();
    } catch (e) {
      setState((s) => withProblem(s, problemFrom(e)));
    } finally {
      startingRef.current = false;
    }
  }, [startRecording, takeRuns]);

  const endTake = useCallback(
    async (opts?: { from?: 'recording-stop' | 'leave'; internal?: boolean } | boolean) => {
      const isInternal =
        typeof opts === 'boolean'
          ? opts
          : Boolean(opts?.internal || opts?.from === 'recording-stop' || opts?.from === 'leave');
      // Read once: the Room can make this tab a guest while its take as host is being saved.
      const guest = roleRef.current === 'guest';
      if (guest && !isInternal && !fatalCloseRef.current) return;
      const h = recordingRef.current;
      if (!h) return;
      h.ending = true;
      /** A shared screen that the host may not have, and that is not among the `offered` backups. */
      const screenUnsent = (offered: typeof h.screenBackups = []) =>
        [...(h.screenUnsent ?? [])].some((b) => !offered.includes(b));
      /** This take in `unsentTakesRef`. Not its id: two takes can carry the same one. */
      const thisTake = {};
      const screenByUrl = new Map<string, BackupRecorder>();
      /** `backupUnsent` as it is now; asked again whenever the host's word on a file of this take comes. */
      let ask!: () => boolean;
      const followUnsent = (isUnsent: () => boolean): boolean => {
        ask = () => {
          unsentTakesRef.current[isUnsent() ? 'add' : 'delete'](thisTake);
          return unsentTakesRef.current.size > 0 || missedShareRef.current === 'last';
        };
        h.onScreenArrived = () => {
          const backupUnsent = ask();
          const heard = (f: GuestBackupFile) => {
            const sb = screenByUrl.get(f.url);
            return sb ? { ...f, notArrived: Boolean(h.screenUnsent?.has(sb)) } : f;
          };
          const lastTakeBackups = (lastTakeBackupsRef.current = lastTakeBackupsRef.current.map(heard));
          const earlierTakeBackups = (earlierTakeBackupsRef.current = earlierTakeBackupsRef.current.map(heard));
          const heldInTab = guestHeldInTab();
          setState((s) => ({ ...s, backupUnsent, lastTakeBackups, earlierTakeBackups, heldInTab }));
        };
        return ask();
      };
      type Stretch = { sb: BackupRecorder; blob: Blob | null };
      // Never sb.stop() here: a stretch that stopped a moment ago has not handed over its last piece.
      const whenStopped = async (sb: BackupRecorder): Promise<Stretch> => ({
        sb,
        blob: (await h.screenStops?.get(sb)?.catch(() => null)) ?? null,
      });
      const unsentStretches = () => Promise.all([...(h.screenUnsent ?? [])].map(whenStopped));
      /** Host: links to its own shared screens of this take. `screenBackups` lists only what has stopped, so this holds up nothing. */
      const linkOwnScreens = async () => {
        const stretches = await Promise.all((h.screenBackups ?? []).map(whenStopped));
        return offerBackups(stretches.flatMap(({ sb, blob }) =>
          blob?.size
            ? [
                {
                  url: URL.createObjectURL(blob),
                  kind: 'screen' as const,
                  transferId: null,
                  tabOnly: !sb.wholeOnDisk,
                  notArrived: false,
                  startedAtMs: h.hostStartMs ?? Date.now(),
                },
              ]
            : []
        ));
      };
      /**
       * Guest: what this tab keeps on offer now that the take has ended, of this
       * take and of the ones before it, and lets go of every other link. Waits
       * for nothing, so no send and no press can come in between.
       */
      const keepBackups = (made: {
        backup: Blob | null | undefined;
        backupBlobUrl: string | null;
        wavBackup: Blob | null | undefined;
        wavBackupBlobUrl: string | null;
        screens: readonly Stretch[];
        notArrived: (kind: 'camera' | 'wav') => boolean;
        offeredIds: ReadonlySet<string>;
        isUnsent: () => boolean;
      }) => {
        const startedAtMs = h.guestStartMs ?? Date.now();
        const lastTakeBackups: GuestBackupFile[] = [];
        for (const [kind, blob, url, recorder] of [
          ['camera', made.backup, made.backupBlobUrl, h.backup],
          ['wav', made.wavBackup, made.wavBackupBlobUrl, h.wavBackup],
        ] as const) {
          if (!blob || !url) continue;
          lastTakeBackups.push({
            url,
            kind,
            transferId: transferIdOf(blob),
            // Whole in OPFS, not only started there: a disk that filled part way keeps the first chunks, and the complete copy is this tab's.
            tabOnly: !recorder?.wholeOnDisk,
            notArrived: made.notArrived(kind),
            startedAtMs,
          });
        }
        for (const { sb, blob } of made.screens) {
          if (!blob?.size) continue;
          const tabOnly = !sb.wholeOnDisk;
          const notArrived = Boolean(h.screenUnsent?.has(sb));
          const transferId = transferIdOf(blob);
          if (!notArrived && !(tabOnly && transferId !== null && made.offeredIds.has(transferId))) continue;
          const url = URL.createObjectURL(blob);
          screenByUrl.set(url, sb);
          lastTakeBackups.push({ url, kind: 'screen', transferId, tabOnly, notArrived, startedAtMs });
        }
        missedShareRef.current = h.screenMissed ? 'last' : missedShareRef.current && 'earlier';
        const backupUnsent = followUnsent(made.isUnsent);
        return {
          backupUnsent,
          // Only a running take can be lost in a crash, and the next one can leave this guest out.
          unprotectedRecording: false,
          ...offerBackups(lastTakeBackups),
          heldInTab: guestHeldInTab(),
          lastTakeRecorded: Boolean(made.backup || made.wavBackup || h.screenStops?.size),
        };
      };
      // The record of who was told is the ending take's and no other's. It
      // leaves the ref here, before anything below can throw, so a take this
      // page does not announce cannot inherit it after a save that failed.
      const noticeLog = noticeLogRef.current;
      noticeLogRef.current = null;
      // The take ends at the press; the wait for the guests' tail is not part of its length.
      const stoppedAtMs = Date.now();
      /** Every file is in the folder and the crash copy goes: whatever fails after that, nothing is left to offer. */
      let copyRemoved = false;
      phaseRef.current = 'finalizing';
      setState((s) => ({
        ...s,
        phase: 'finalizing',
        leftInTake: [],
        // Nothing records from here on, while the last of it can still be on its way.
        ...(s.recordingError === HOST_GONE_STILL_RECORDING ? NO_PROBLEM : {}),
      }));
      try {
        if (!guest) {
          // Send FIRST. The guest needs a round trip plus an encoder flush plus
          // three channel drains before its tail is on the wire; endHostRecording
          // waits for that, and the wait only overlaps the host's own flush if the
          // signal has already gone out.
          // Not for a take that ended while it was still starting: nobody was told that it began.
          if (noticeLog) {
            endedTakesRef.current.add(h.recordingId);
            signalRef.current?.send({ type: 'recording-stop', recordingId: h.recordingId });
          }
          setState((s) => ({ ...s, peerRecording: false }));
        }
        const fromLeave = typeof opts === 'object' && opts.from === 'leave';
        /** Turn this person's devices off: all of them is recorded, while files can still be on their way. Not `release`, which closes the connections those come on. */
        const devicesOff = () => {
          // `stopCaptures` is declared below, so it cannot be named in the list of dependencies; it never changes.
          stopCaptures();
          // What the others hear is the sounds board's mix once there is a board.
          boardRef.current?.outputTrack?.stop();
          micOnRef.current = false;
          camOnRef.current = false;
          sendPresence();
          setState((s) => ({ ...s, ...NOT_PRESENTING }));
        };
        if (guest) {
          fatalCloseRef.current = false;
          if (hostLeftTakeRef.current) {
            hostLeftTakeRef.current = false;
            setState((s) => ({ ...s, peerRecording: false }));
          }
          const hurried = new Promise<void>((resolve) => (hurryRef.current = resolve));
          // The word mostly comes within a moment, and without it the page reads that something is not confirmed.
          const hearHost = async (ended: Awaited<ReturnType<typeof endGuestRecording>>) => {
            if (!ended.drained || h.leaving || nextTakeRef.current) return ended;
            await Promise.race([
              hurried,
              new Promise((resolve) => setTimeout(resolve, HOST_WORD_WAIT_MS)),
              Promise.all([
                ...(ended.unconfirmed ?? []).map((w) => w.all),
                new Promise<void>((resolve) => {
                  h.onScreenArrived = () => {
                    if (!screenUnsent()) resolve();
                  };
                  h.onScreenArrived();
                }),
              ]),
            ]);
            return ended;
          };
          const { drained, backup, wavBackup, unconfirmed } = await endGuestRecording(
            h,
            fromLeave || removedRef.current ? devicesOff : undefined
          )
            .then(hearHost)
            .finally(() => (h.leaving ? closeSentChannels(h) : undefined));
          // Never marked finalized: a guest can't know the host's file was
          // committed (a host tab that dies before End & save loses its copy), so
          // this backup stays until the guest deletes it.
          const backupBlobUrl = backup ? URL.createObjectURL(backup) : null;
          backupUrlRef.current = backupBlobUrl;
          const wavBackupBlobUrl = wavBackup ? URL.createObjectURL(wavBackup) : null;
          wavBackupUrlRef.current = wavBackupBlobUrl;
          const screens = await unsentStretches();
          // Release the handles. The host clears its own in newTake(), which the
          // guest never calls — so leaving these set made `alreadyRecording` true
          // forever, and the guest silently sat out take 2 and every take after it.
          // The channels and recorders in here are already stopped and drained.
          recordingRef.current = null;
          // The host's stop ended a take that did not all reach it, and
          // both are still in the call. The backup holds all of it, so it
          // is offered from here: nothing is written until the host
          // accepts. Not for a guest the host set as not recorded, whose
          // page must send nothing of them by itself. A failure must not
          // keep the take from ending; the backup stays on this device
          // and in its lobby either way.
          let backupQueued = false;
          let offeredIds = new Set<string>();
          // Files that left this device and wait for the host's word. With a file that did not leave it, both are decided below.
          // A word that has come already is heard below before the page is drawn.
          const waiting = new Set(drained ? unconfirmed ?? [] : []);
          let isUnsent = () => !drained || screenUnsent() || waiting.size > 0;
          if (
            !drained &&
            !notRecordedRef.current &&
            typeof opts === 'object' &&
            opts.from === 'recording-stop'
          ) {
            try {
              let leftOut = false;
              // Every stretch whose backup stopped, also one that the host never confirmed.
              const offered = h.screenBackups;
              const files = await takeBackupFiles(backup, wavBackup, offered, () => {
                leftOut = true;
              });
              offeredIds = new Set(files.map((f) => f.name));
              for (const sb of offered ?? []) {
                if (!screens.some((s) => s.sb === sb)) screens.push(await whenStopped(sb));
              }
              sendBackups(files);
              // A file without a backup cannot be offered. For the rest the offers say from now on how it stands.
              isUnsent = () =>
                leftOut || (Boolean(h.sender) && !backup) || (Boolean(h.wavSender) && !wavBackup) || screenUnsent(offered);
              backupQueued = files.length > 0;
            } catch {
              // Send to host in the lobby does the same by hand.
            }
          }
          const kept = keepBackups({
            backup,
            backupBlobUrl,
            wavBackup,
            wavBackupBlobUrl,
            screens,
            notArrived: (kind) => !drained || [...waiting].some((w) => w.file === kind),
            offeredIds,
            isUnsent,
          });
          setState((s) => ({
            ...s,
            // A removed tab has no call to go back to. Its take is saved, so
            // the removed screen follows, with this backup on it.
            phase: removedRef.current ? 'removed' : 'done',
            ...(asksToKeepTake(s.recordingReason) || asksToShareAgain(s.recordingReason) ? NO_PROBLEM : {}),
            drained,
            backupQueued,
            backupBlobUrl,
            wavBackupBlobUrl,
            backupBytes: backup?.size ?? null,
            wavBackupBytes: wavBackup?.size ?? null,
            ...kept,
            recordedHere: s.recordedHere || kept.lastTakeRecorded,
            // The next take can run by now, without this guest.
            ...(s.notRecorded && s.peerRecording ? { lastTakeRecorded: false } : {}),
          }));
          // Asked when the wait is over: by then the guest can have left, or been set as not recorded.
          const mayOffer = () =>
            typeof opts === 'object' &&
            opts.from === 'recording-stop' &&
            !notRecordedRef.current &&
            !h.leaving &&
            !removedRef.current &&
            !releasedRef.current;
          for (const w of waiting) {
            void w.all.then(async (all) => {
              let files: File[] = [];
              if (!all && mayOffer()) {
                try {
                  files = await takeBackupFiles(w.file === 'camera' ? backup : null, w.file === 'wav' ? wavBackup : null);
                  if (files.length > 0) sendBackups(files);
                } catch {
                  // Send to host in the lobby does the same by hand.
                }
              }
              if (all || files.length > 0) waiting.delete(w);
              const url = w.file === 'camera' ? backupBlobUrl : wavBackupBlobUrl;
              // A later take can have ended meanwhile, so the file can be in either list.
              const heard = (f: GuestBackupFile) => (all && f.url === url ? { ...f, notArrived: false } : f);
              const lastTakeBackups = (lastTakeBackupsRef.current = lastTakeBackupsRef.current.map(heard));
              const earlierTakeBackups = (earlierTakeBackupsRef.current = earlierTakeBackupsRef.current.map(heard));
              const backupUnsent = ask();
              const heldInTab = guestHeldInTab();
              setState((s) => ({ ...s, backupUnsent, lastTakeBackups, earlierTakeBackups, heldInTab }));
            });
          }
        } else {
          const peerNameMap = new Map<string, string>();
          for (const p of remotePeersRef.current) {
            const name = typeof p.name === 'string' ? sanitizeText(p.name).trim() : '';
            if (name) peerNameMap.set(p.peerId, name);
          }
          // Read before Leave stops the microphone. Anything but false or nothing is on, as in the lobby.
          const hostEcho = Boolean(switchableMediaRef.current?.currentMicTrack?.getSettings?.().echoCancellation);
          const { backup, wavBackup } = await endHostRecording(h, {
            onProgress: (pending) => setState((s) => ({ ...s, finalizingGuests: pending })),
            getPeerName: (peerId) => peerNameMap.get(peerId),
            // After End & save the host stays in the call.
            ...(fromLeave ? { onCaptured: devicesOff } : {}),
          });
          // The part from before the reload may still be on its way into the folder.
          if (h.hostCopies) {
            let cancel = () => {};
            const limit = new Promise<void>((resolve) => {
              cancel = afterRunningTime(SCREEN_OPENING_TIMEOUT_MS, resolve);
            });
            await Promise.race([h.hostCopies, limit]);
            cancel();
          }
          // Every file is closed. Keep the crash copy when a resumed guest file stayed short;
          // neither call is awaited: only the limited wait above may sit between the closed files and `done`.
          // The note outlives a second crash; `shortFiles` knows only this page's resume.
          const hasShort = Boolean(
            h.shortFiles?.size ||
              h.resumedScreens?.some((s) => s.short) ||
              h.journal?.notes.files.some((f) => f.short)
          );
          if (h.journal) {
            if (hasShort) void h.journal.markEnded();
            else {
              copyRemoved = true;
              void h.journal.finish();
            }
          }
          // A host file that is empty or cut leaves its backup as the only whole copy of
          // that track, so the backups stay for the lobby to list. The report does not know of a recorder that failed: its
          // file holds bytes and reads as complete.
          const fileCut =
            [h.hostWriter, h.hostWavWriter].some((w) => w?.size === 0) ||
            allWriters(h).some((w) => w.failed) ||
            [h.hostRecorder, h.hostPcm, ...(h.screenRecorders ?? [])].some((r) => r?.failed);
          if (!takeTroubleRef.current && !fileCut) {
            void h.backup?.markFinalized();
            // Without a WAV file its backup is the only copy; it stays for the lobby too.
            if (h.hostWavWriter) void h.wavBackup?.markFinalized();
            for (const sb of h.screenBackups ?? []) {
              void sb.markFinalized();
            }
          }
          if (backupUrlRef.current) URL.revokeObjectURL(backupUrlRef.current);
          const backupBlobUrl = backup ? URL.createObjectURL(backup) : null;
          backupUrlRef.current = backupBlobUrl;
          if (wavBackupUrlRef.current) URL.revokeObjectURL(wavBackupUrlRef.current);
          const wavBackupBlobUrl = wavBackup ? URL.createObjectURL(wavBackup) : null;
          wavBackupUrlRef.current = wavBackupBlobUrl;
          const offered = await linkOwnScreens();

          const guestReports = await collectGuestReports(h, (peerId) => peerNameMap.get(peerId));

          // The checks decorate the report; failing to gather them must not cost the take.
          let checks: Awaited<ReturnType<typeof collectFileChecks>> = new Map();
          try {
            checks = await collectFileChecks(h);
          } catch (e) {
            console.warn("openMeet: checking the take's files failed", e);
          }

          // Editor companion: start-offset alignment + lossless faststart remux commands.
          const syncInput = {
            recordingId: h.recordingId,
            ...(h.hostWriter?.fileName ? { hostFile: h.hostWriter.fileName } : {}),
            guests: guestReports,
            missingFor: guestsMissingFiles(h, (peerId) => peerNameMap.get(peerId)),
            withoutFile: guestsWithoutFile(h, noticeLog?.toBeRecorded() ?? [], noticeLog?.persons()),
            shareLost: [...(h.shareLost ?? [])],
            checks,
            hostStartMs: h.hostStartMs ?? Date.now(),
            hostTrackFps: h.videoFps,
            hostWavFile:
              (h.hostPcm?.totalBytes ?? 1) > 0 ? h.hostWavWriter?.fileName : undefined,
            screenSegments: collectScreenSegments(h, (peerId) => peerNameMap.get(peerId)),
            callCopies: collectCallCopies(h),
            callCopiesCapped: h.callCopiesCapped,
            echoCancelled: {
              host: hostEcho,
              slots: guestReports
                .filter((g) => echoPeersRef.current.has(h.slotPeerIds?.get(g.slot) ?? ''))
                .map((g) => g.slot),
            },
            nameTags: {
              hostName: localNameRef.current,
              hostTitle: joinedTitle(),
              slotTitles: new Map(
                guestReports.flatMap((g) => {
                  const title = titlesRef.current.get(h.slotPeerIds?.get(g.slot) ?? '');
                  return title ? [[g.slot, title] as const] : [];
                })
              ),
            },
            ...(h.resumed ? { resumed: true } : {}),
            ...(h.hostCameraMissing ? { missingHostCamera: true } : {}),
            ...(h.hostParts?.length ? { hostParts: h.hostParts } : {}),
            // Undefined on a page that announced no take; the report then has no such section.
            recordingNotice: noticeLog?.record(h.hostStartMs ?? Date.now()),
          };
          let report: SyncReport;
          try {
            report = buildSyncReport({
              ...syncInput,
              markers: markersRef.current,
            });
          } catch (e) {
            console.warn('openMeet: buildSyncReport with markers failed, retrying without markers', e);
            report = buildSyncReport({
              ...syncInput,
              markers: [],
            });
          }
          if (hasShort && h.journal) {
            const short =
              "Part of a guest's recording is missing in your folder. This browser still has a copy. In this room's lobby, press Save to folder and choose the same folder.";
            report.data.warnings.push(short);
            report.data.lost.push(short);
          }
          // A throw here must not read as a failed save: every file is closed.
          const { data } = report;
          const check = (diskFull: boolean): TakeCheck => {
            try {
              return takeCheck(data, diskFull);
            } catch (e) {
              console.warn('openMeet: judging the take failed', e);
              return { files: data.fileList.length, verdict: diskFull ? 'attention' : 'saved', trouble: [] };
            }
          };
          if (syncReportUrlRef.current) URL.revokeObjectURL(syncReportUrlRef.current);
          const syncReportUrl = URL.createObjectURL(
            new Blob([report.json], { type: 'application/json' })
          );
          syncReportUrlRef.current = syncReportUrl;
          // chapters.txt only exists if anything was actually marked.
          if (chaptersUrlRef.current) URL.revokeObjectURL(chaptersUrlRef.current);
          const chaptersUrl = report.chapters
            ? URL.createObjectURL(new Blob([report.chapters], { type: 'text/plain' }))
            : null;
          chaptersUrlRef.current = chaptersUrl;
          // The row describes the host's own file; a host who recorded no camera has no size to give.
          const hostBytes = h.hostWriter?.size;
          const patchPromise = patchRecording(
            h.recordingId,
            { ...(hostBytes !== undefined ? { total_bytes: hostBytes } : {}), status: 'finalized' },
            getHostToken(slug) ?? undefined
          ).catch((e) => {
            // Non-fatal: the recording is already safely on disk; only the metadata
            // PATCH failed. Don't fail the UI, but don't swallow it silently either.
            console.warn('openMeet: recording metadata save failed', e);
          });

          let sidecarFiles: RoomState['sidecarFiles'] = null;
          if (h.dir) {
            const take = h.take ?? 1;
            let chatLog = '';
            try {
              chatLog = buildChatLog(messagesRef.current, {
                startMs: h.hostStartMs ?? Date.now(),
                endMs: stoppedAtMs,
                localName: localNameRef.current,
              });
            } catch (e) {
              console.warn('openMeet: building chat log failed', e);
            }
            const names = {
              sync: takeName('sync', h.recordingId, take, 'json'),
              chapters: takeName('chapters', h.recordingId, take, 'txt'),
            };
            // A folder that does not answer must not hold the save.
            const written = await Promise.race([
              writeTakeSidecars(h.dir, [
                { name: names.sync, content: report.json },
                { name: names.chapters, content: report.chapters },
                { name: takeName('chat', h.recordingId, take, 'txt'), content: chatLog },
              ]),
              new Promise<false>((r) => afterRunningTime(SCREEN_OPENING_TIMEOUT_MS, () => r(false))),
            ]);
            if (written) sidecarFiles = { ...names, chapters: report.chapters ? names.chapters : null };
          }

          await patchPromise;
          recordingRef.current = null;
          // Trouble keeps the Backups in the browser. They are the only copy of nothing when every file was checked and each has its own there.
          const inFolder = new Set(data.fileList.map((f) => f.name));
          const allInFolder =
            !fileCut &&
            data.lost.length === 0 &&
            data.fileList.every((f) => f.verdict?.status === 'complete') &&
            [backupBlobUrl && h.backup, wavBackupBlobUrl && h.wavBackup, ...(h.screenBackups ?? [])].every(
              (b) => !b || inFolder.has(h.backupFiles?.get(b) ?? '')
            );
          // Read now: the updater runs later, and takeTroubleRef may have moved by then.
          const heldInTab =
            !sidecarFiles ||
            guestHeldInTab() ||
            ((takeTroubleRef.current || fileCut) &&
              !allInFolder &&
              Boolean(backupBlobUrl || wavBackupBlobUrl || offered.lastTakeBackups.length));
          unrecordedScreensRef.current.clear();
          setState((s) => ({
            ...s,
            phase: 'done',
            unrecordedScreens: [],
            finalizingGuests: [],
            ...(asksToKeepTake(s.recordingReason) ? NO_PROBLEM : {}),
            backupBlobUrl,
            wavBackupBlobUrl,
            backupBytes: backup?.size ?? null,
            wavBackupBytes: wavBackup?.size ?? null,
            ...offered,
            syncReportUrl,
            chaptersUrl,
            reportTake: h.take ?? 1,
            sidecarFiles,
            heldInTab,
            summary: report.data,
            takes: [
              ...otherTakes(s.takes, h),
              {
                take: h.take ?? 1,
                startedAt: h.hostStartMs ?? Date.now(),
                durationMs: stoppedAtMs - (h.hostStartMs ?? stoppedAtMs),
                discarded: false,
                ...(h.dir ? { folder: h.dir.name || 'your folder' } : {}),
                ...check(s.diskFullTakes.includes(h.take ?? 1)),
              },
            ],
          }));
        }
      } catch (e) {
        if (!guest && h.journal) endedTakesRef.current.delete(h.recordingId);
        // Nothing may leave the room on 'finalizing': Leave is off there and the
        // toast keeps promising a save. A full disk does throw here: the writer
        // it errored rejects close(). Commit what still can be, hand over the
        // backups (stop() is idempotent), let go and say what happened.
        failedFilesRef.current = closeAllWriters(h);
        // A file did not close, so the crash copy stays, to be saved from here
        // or from the lobby.
        const screens = guest ? await unsentStretches() : [];
        recordingRef.current = null;
        const [backup, wavBackup] = await Promise.all(
          [h.backup, h.wavBackup].map((b) => b?.stop().catch(() => null))
        );
        if (!guest) {
          if (backupUrlRef.current) URL.revokeObjectURL(backupUrlRef.current);
          if (wavBackupUrlRef.current) URL.revokeObjectURL(wavBackupUrlRef.current);
        }
        const backupBlobUrl = backup ? URL.createObjectURL(backup) : null;
        const wavBackupBlobUrl = wavBackup ? URL.createObjectURL(wavBackup) : null;
        backupUrlRef.current = backupBlobUrl;
        wavBackupUrlRef.current = wavBackupBlobUrl;
        const reason = e instanceof Error ? e.message : String(e);
        // Not `screenBackups`: a screen whose file did not close ends the take before its Backup has stopped.
        const stretches = guest ? [] : await Promise.all([...(h.screenStops?.keys() ?? [])].map(whenStopped));
        const offered = guest ? null : await linkOwnScreens();
        const backupHeld = Boolean(backupBlobUrl || wavBackupBlobUrl || offered?.lastTakeBackups.length);
        const kept =
          guest &&
          keepBackups({
            backup,
            backupBlobUrl,
            wavBackup,
            wavBackupBlobUrl,
            screens,
            notArrived: () => true,
            offeredIds: new Set(),
            isUnsent: () => backupHeld || Boolean(h.sender) || screenUnsent(),
          });
        const removed = removedRef.current;
        unrecordedScreensRef.current.clear();
        // `release` is declared below, so it cannot be named in the list of dependencies; it never changes.
        if (removed) release();
        let stillMissing: TakeEntry['trouble'] = [];
        if (!guest) {
          try {
            const nameOf = (id: string) => remotePeersRef.current.find((p) => p.peerId === id)?.name ?? undefined;
            const cut = { bytes: 1, received: { finalized: false, abandoned: false, sha256Written: '' } };
            const { data } = buildSyncReport({
              recordingId: h.recordingId,
              hostStartMs: h.hostStartMs ?? stoppedAtMs,
              checks: new Map(cutGuestFiles(h).map((file) => [file, cut])),
              guests: await collectGuestReports(h, nameOf),
              screenSegments: collectScreenSegments(h, nameOf),
              missingFor: guestsMissingFiles(h, nameOf),
              withoutFile: guestsWithoutFile(h, noticeLog?.toBeRecorded() ?? [], noticeLog?.persons()),
              shareLost: [...(h.shareLost ?? [])],
            });
            stillMissing = takeCheck(data, false).trouble;
          } catch (err) {
            console.warn('openMeet: what the guests’ files lack is not known', err);
          }
        }
        const { name = 'Error', message = String(e) } = (e ?? {}) as { name?: string; message?: string };
        const diskFull = !guest && (name === 'DiskFullError' || name === 'QuotaExceededError');
        const take = h.take ?? 1;
        const journal = guest || removed || copyRemoved || h.journal?.dead ? undefined : h.journal;
        if (journal) {
          resumeJournalRef.current = failedSaveRef.current = journal;
          // A take with no guest has no commit that writes them, and a lobby deletes a crash copy that holds nothing.
          void journal.flushNotes();
          tabOnlyFilesRef.current = new Map();
          for (const { sb, blob } of [{ sb: h.backup, blob: backup }, { sb: h.wavBackup, blob: wavBackup }, ...stretches]) {
            const file = sb && h.backupFiles?.get(sb);
            if (file && blob?.size && !sb.wholeOnDisk) tabOnlyFilesRef.current.set(file, blob);
          }
        }
        if (offered && !copyRemoved) {
          // What only this tab holds whole must outlive the next Record: at once when no offer will save it, else once the offer is left.
          const startedAtMs = h.hostStartMs ?? Date.now();
          const own = [['camera', backupBlobUrl, h.backup], ['wav', wavBackupBlobUrl, h.wavBackup]] as const;
          const left: GuestBackupFile[] = [
            ...own.flatMap(([kind, url, b]) =>
              url && !b?.wholeOnDisk ? [{ url, kind, transferId: null, tabOnly: true, notArrived: true, startedAtMs }] : []
            ),
            ...offered.lastTakeBackups.map((f) => ({ ...f, notArrived: f.tabOnly })),
          ];
          if (journal) leftOnlyHereRef.current = left;
          else lastTakeBackupsRef.current = offered.lastTakeBackups = left;
        }
        const tabOnly = tabOnlyFilesRef.current.size > 0 || offered?.lastTakeBackups.some((f) => f.tabOnly);
        setState((s) => ({
          ...s,
          phase: removed ? 'removed' : 'done',
          ...(diskFull ? noteDiskFull(s, take) : {}),
          ...(journal
            ? {
                resumeOffer: {
                  take,
                  canResume: false,
                  failed: `${name}: ${message}`,
                  ...(h.hostStartMs !== undefined ? { lengthMs: stoppedAtMs - h.hostStartMs } : {}),
                  ...(tabOnly ? { tabOnly } : {}),
                },
              }
            : {}),
          finalizingGuests: [],
          ...(removed ? NOT_PRESENTING : {}),
          backupBlobUrl,
          wavBackupBlobUrl,
          backupBytes: backup?.size ?? null,
          wavBackupBytes: wavBackup?.size ?? null,
          // A host keeps what an earlier take left only in this tab: its sync.json is still there.
          ...(kept
            ? {
                drained: false,
                backupQueued: false,
                ...kept,
                recordedHere: s.recordedHere || kept.lastTakeRecorded,
              }
            : { ...offered, heldInTab: s.heldInTab || backupHeld }),
          unrecordedScreens: [],
          ...(!guest && h.hostStartMs !== undefined
            ? {
                takes: [
                  ...otherTakes(s.takes, h),
                  {
                    take: h.take ?? 1,
                    startedAt: h.hostStartMs,
                    durationMs: stoppedAtMs - h.hostStartMs,
                    discarded: false,
                    ...(h.dir ? { folder: h.dir.name || 'your folder' } : {}),
                    files: 0,
                    verdict: 'failed',
                    trouble: [],
                    stillMissing,
                  },
                ],
              }
            : {}),
          ...(guest
            ? problem('send-failed', `Sending your recording didn’t finish (${reason}).`)
            : problem(
                'save-failed',
                `Saving didn’t finish (${reason}). Some files in ${h.dir?.name || 'your recording folder'} may be incomplete.`,
                undefined,
                h.dir?.name || 'your recording folder'
              )),
        }));
      }
    },
    [slug, sendBackups, guestHeldInTab, offerBackups]
  );

  /** Ends the running take, once: a second end would finish after the first and let go of the take that follows. */
  const endRecording = useCallback(
    (opts?: Parameters<typeof endTake>[0]): Promise<void> => {
      if (!recordingRef.current?.ending) endingRef.current = endTake(opts);
      else hurryRef.current();
      return endingRef.current;
    },
    [endTake]
  );

  // Close the seam the signal handlers registered in join() reach through.
  useEffect(() => {
    endRecordingRef.current = endRecording;
  }, [endRecording]);

  /** Not stopScreenShare, which also ends the take's screen file and sends presence. */
  const stopCaptures = useCallback(() => {
    // Before customStop: the end of a rear camera share reads it.
    releasedRef.current = true;
    if (customStopRef.current) {
      try {
        customStopRef.current();
      } catch {}
      customStopRef.current = null;
    }
    screenStreamRef.current?.getTracks().forEach((tk) => tk.stop());
    screenStreamRef.current = null;
    // A page that joins again is not sharing.
    screenTrackRef.current = null;
    screenSharingRef.current = false;
    switchableMediaRef.current?.stop();
    mediaRef.current?.stop();
  }, []);

  /** Let go of the room, every connection, the shared screen, the camera and the mic. */
  const release = useCallback(() => {
    for (const b of backupSendsRef.current) b.cancel();
    void backupIntakeRef.current?.close();
    signalRef.current?.close();
    boardRef.current?.close();
    boardRef.current = null;
    for (const p of peersRef.current.values()) p.close();
    peersRef.current.clear();
    peerRef.current?.close();
    peerRef.current = null;
    countdownSettleRef.current?.(false);
    // startRecording starts nothing without this stream.
    localStreamRef.current = null;
    stopCaptures();
  }, [stopCaptures]);

  // A terminal screen has nothing left to send, so the camera light goes off.
  // Not 'peer-left': that tab is still in the room, showing its own camera,
  // and resumes by itself when the peer comes back.
  // Never mid-take: phaseOnPeerLeft and phaseOnFatalClose hold 'recording' and
  // 'finalizing', and a take still starting up (handles set, phase not yet
  // 'recording') keeps its tracks too. When that start fails, startRecording
  // lets go of them itself.
  useEffect(() => {
    if (FINAL_PHASES.includes(state.phase) && !recordingRef.current) release();
  }, [state.phase, release]);

  // A reconnect can hold a guest at the door again, with the phase and the people they had.
  const waitsForFirst = !state.door && waitsForFirstConnection(state);
  useEffect(() => {
    if (!waitsForFirst) return;
    const giveUp = () => {
      // A guest who joins during a take is recorded into this browser while the page still connects.
      if (everConnectedRef.current || recordingRef.current) return;
      const countEndsAt = countEndsAtRef.current;
      if (nextTakeRef.current || (countEndsAt !== null && Date.now() - countEndsAt < TAKE_BEGINS_MS)) {
        // Asked again, not dropped: a count can be cancelled.
        timer = setTimeout(giveUp, TAKE_BEGINS_MS);
        return;
      }
      // Before the state: a take that starts in between must find nothing to record under an end screen.
      release();
      setState((s) => ({
        ...s,
        phase: 'error',
        connectFailed: true,
        error: CANNOT_CONNECT[cannotConnectRef.current],
        connectionWarning: null,
      }));
    };
    // From when the wait began: a page that reconnects can lose sight of the host for a moment.
    connectSinceRef.current ??= Date.now();
    let timer = setTimeout(giveUp, connectSinceRef.current + CONNECT_GIVE_UP_MS - Date.now());
    return () => clearTimeout(timer);
  }, [waitsForFirst, release]);

  const leave = useCallback(async () => {
    cancelCountdown();
    fatalCloseRef.current = false;
    nextTakeRef.current = null;
    // "Leave call" sits directly beside "End & save" during a recording. It used
    // to tear everything down without closing the writers, so clicking the wrong
    // one of two adjacent buttons cost the whole recording.
    if (recordingRef.current) {
      recordingRef.current.leaving = true;
      try {
        await endRecording({ from: 'leave' });
      } catch {
        // Even a failed finalize must not block the teardown below.
      }
    }
    signalRef.current?.send({ type: 'leave', reason: 'user-exit' });
    release();
    if (missedShareRef.current) missedShareRef.current = 'last';
    const missedShare = missedShareRef.current !== null;
    // Actually tell the UI. Everything above is teardown; without this the user
    // stays on the call stage watching frozen tiles of a connection that no
    // longer exists.
    setState((s) =>
      withRemoteScreens([], {
        ...s,
        phase: 'left',
        backupUnsent: s.backupUnsent || missedShare,
        localStream: null,
        remoteStream: null,
        remotePeers: [],
        links: {},
        localScreenStream: null,
        slides: null,
        screenSharing: false,
        connectionWarning: null,
      })
    );
  }, [cancelCountdown, endRecording, release]);

  // Last-resort commit. A FileSystemWritableFileStream only writes through to
  // the real file on close(), so an unclosed handle means a zero-byte MP4.
  // pagehide (not beforeunload) is the event that still fires on mobile Safari
  // and on bfcache navigations. Best-effort: the browser may kill us first, but
  // best-effort beats the previous guaranteed loss.
  useEffect(() => {
    const commit = () => {
      // A transfer can be running with no take at all, and its file reaches the
      // folder only when it is closed, so this must not wait for the take below.
      void backupIntakeRef.current?.close();
      const h = recordingRef.current;
      if (!h) return;
      // EVERY writer, not just the host's and the first guest's. A live
      // recording can also hold both WAV masters, one writer per screen-share
      // segment and one per guest 2+ — all of which stayed at 0 bytes here,
      // which is exactly the loss this handler exists to prevent.
      for (const w of allWriters(h)) void w.close();
    };
    window.addEventListener('pagehide', commit);
    return () => window.removeEventListener('pagehide', commit);
  }, []);

  useEffect(() => {
    return () => {
      countdownSettleRef.current?.(false);
      clearTimeout(countdownExpiryRef.current);
      // Same reason as pagehide: never unmount holding an open writer.
      for (const b of backupSendsRef.current) b.cancel();
      void backupIntakeRef.current?.close();
      const h = recordingRef.current;
      if (h) for (const w of allWriters(h)) void w.close();
      signalRef.current?.close();
      for (const p of peersRef.current.values()) p.close();
      peersRef.current.clear();
      peerRef.current?.close();
      stopCaptures();
      const kept = [...lastTakeBackupsRef.current, ...earlierTakeBackupsRef.current].map((f) => f.url);
      const urls = new Set([backupUrlRef.current, wavBackupUrlRef.current, syncReportUrlRef.current, ...kept]);
      for (const url of urls) if (url) URL.revokeObjectURL(url);
    };
  }, [stopCaptures]);

  return {
    state,
    join,
    leave,
    setMic,
    setCam,
    switchCamera,
    switchMic,
    sendChat,
    sendScript,
    dismissIncomingScript,
    setPeerRecorded,
    mutePeer,
    askPeer,
    dismissHelpAsk,
    restartConnection,
    removePeer,
    setRoomAccess,
    sendPasscode,
    admitPeer,
    toggleScreenShare,
    startRecording,
    chooseFolder,
    recordWithCountdown,
    cancelCountdown,
    resumeRecording,
    saveRecordingFromCall,
    leaveRecordingForLater,
    dismissTakeNotice,
    endRecording,
    acceptBackups,
    declineBackups,
    dismissBackup,
    stopBackup,
    declineFiles,
    sendBackups,
    markBackupDownloaded,
    sendFile,
    addMarker,
    noteMarker,
    openMediaBoard,
    newTake,
    discardTake,
    readTrackHealth,
    readOwnShare,
    markTakeTrouble,
    readLoad,
    setLowPower,
    setIncomingVideoOff,
    setSendLater,
    dismissSendLaterRefused,
    setHandRaised,
    sendReaction,
  };
}
