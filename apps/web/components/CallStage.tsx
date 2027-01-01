'use client';

import { Fragment, useEffect, useEffectEvent, useId, useRef, useState, useSyncExternalStore, useCallback, useLayoutEffect, type ComponentProps, type Dispatch, type SetStateAction, type ReactNode } from 'react';
import type { BrowserNote, HelpAsk as HelpAskCode, Listening, Role } from '@openmeet/protocol';
import { Stage } from './Stage';
import { ControlBar, type MenuState } from './ControlBar';
import { Drawer, type PanelId } from './Drawer';
import { SlideControls } from './SlideControls';
import { Button } from './ui/Button';
import { ShowTab, type ShowTool } from './ShowTab';
import { PrompterEditor, PrompterSheet, PrompterStage, usePrompter } from './Teleprompter';
import { RundownChip, RundownPanel, useRundown } from './Rundown';
import { TakePanel } from './TakePanel';
import { LevelsPanel } from './LevelsPanel';
import { MediaBoardPanel } from './MediaBoardPanel';
import { PeoplePanel } from './PeoplePanel';
import { RoomAccess } from './RoomAccess';
import type { RoomAccess as Access } from '@/lib/room-access';
import type { MediaBoard } from '@/lib/media-board';
import { ACCENT_HEX, type Look } from '@/lib/look';
import { isBackupSaved, reachedHost, type CallPhase, type GuestBackupFile, type LoadSample, type PresentSource, type RemotePeer, type RoomState } from '@/hooks/useRoom';
import type { PresentedSlides } from '@/lib/slides';
import type { TrackReading } from '@/hooks/recording-controller';
import { formatTimecode, type ChapterMarker, type SyncReportData } from '@/lib/sync-report';
import { ChatPanel, chatSenderLabel, numberPeers, PrivateMark, PublicMark, privateDetail, type ChatMessage } from './ChatPanel';
import { Icon } from './Icon';
import { MicTest } from './MicTest';
import { Dialog, modalOpen, useConfirm } from './ui/Dialog';
import { called, CallNotices, drawnProblem, LIST, OFFER_TEXT_ID, offerWords } from './CallNotices';
import { CountdownOverlay } from './RecordingNotice';
import { MarkerNote, useMarkerNote } from './MarkerNote';
import { Shortcuts } from './Shortcuts';
import { RecordingHealth, TracksTab } from './RecordingHealth';
import { StatusBar } from './StatusBar';
import { LINE_PANEL, STATUS_LINE, StatusLine } from './StatusLine';
import { guestBackupLinks, type DownloadLink } from './guest-backup-links';
import { focusFirst } from './ui/Menu';
import { ABOVE_SHEET } from './ui/NoticeTray';
import { Sheet } from './ui/Sheet';
import { useKeyboardInset } from '@/hooks/use-keyboard-inset';
import { useNarrow } from '@/hooks/use-narrow';
import { singleKeysOn, useSingleKeys } from '@/hooks/use-single-keys';
import { latestBackupStatuses, type BackupTransfer } from '@/hooks/backup-return';
import { InvitePopover } from './Invite';import { isPhone, SWITCH_AFTER_TAKE } from '@/lib/switchable-media';
import { cameraControls } from '@/lib/camera-controls';
import { mirrorOn, onMirrorChange, setMirror } from '@/lib/mirror';
import { useLongerThan, useProblemAlert, requestProblemNotifications } from '@/hooks/use-problem-alert';
import { useTakeGuard } from '@/hooks/use-take-guard';
import { announce } from '@/lib/announce';
import { downloadNamesFor } from '@/lib/file-names';
import { copyAdded, takeWords, type TakeCheck, type TakeEntry } from '@/lib/take-words';
import { useOverloadWatch } from '@/hooks/use-overload-watch';
import { allStopped, useTrackHealth, type TrackRow } from '@/hooks/use-track-health';
import type { MicWarning } from '@/lib/mic-watch';
import { canPopOut, usePopOut } from '@/hooks/use-pop-out';
import { useStageFeeds } from '@/hooks/use-stage-feeds';
import type { Reaction, ShownReactions } from '@/lib/reactions';
import { asksToKeepTake, SCREEN_NOT_SAVED, unrecordedScreenLine, type ProblemReason, type ProblemWho, type QuietProblems } from '@/lib/problem';
import type { RemoteScreen } from '@/lib/remote-screens';
import { shareNote } from '@/lib/share-note';

function everySecond(ask: () => void): () => void {
  const id = setInterval(ask, 1000);
  return () => clearInterval(id);
}
const never = () => () => {};
const NO_LINKS: RoomState['links'] = {};
/** How long a lost connection is said quietly: it is probably coming back. */
const LOST_MS = 60_000;
/** Of the guests' cameras and uncompressed audio, the one that has not arrived for the longest. */
function longestQuiet(rows: readonly TrackRow[]): TrackRow | null {
  const quiet = rows.filter((r) => r.who !== undefined && r.track !== 'screen' && r.state === 'quiet');
  return quiet.reduce<TrackRow | null>((worst, r) => (worst && worst.idleMs >= r.idleMs ? worst : r), null);
}
const EVERYONE_LEFT = 'Everyone else left. Your recording is still running.';

/** The word on a panel's tab, which the name of its key in the bar starts with. The take's key is the host's line. */
const PANEL_WORD: Record<PanelId, string> = { chat: 'Chat', people: 'People', show: 'Show', take: 'Take' };

export function CallStage({
  role,
  phase,
  companion,
  localStream,
  remoteStream,
  remotePeers,
  leftInTake = [],
  links = NO_LINKS,
  remoteScreens,
  remoteScreenStream,
  localScreenStream,
  localName,
  peerName,
  hostName,
  screenSharing,
  canRecord,
  roomRecording,
  roomRecordingSeq = 0,
  recordBlocked,
  messages,
  peerPresence,
  screenShareSupported,
  backupUrl,
  wavBackupUrl,
  recordingError,
  recordingReason,
  recordingWho,
  recordingFolder,
  unrecordedScreens,
  micWarning = null,
  recordUnavailableReason,
  syncReportUrl,
  sidecarFiles,
  lastTakeBackups,
  earlierTakeBackups,
  onBackupDownloaded,
  lastTakeRecorded = true,
  onToggleMic,
  onToggleCam,
  folderName,
  onChooseFolder,
  onRecord,
  onCancelCountdown,
  onEnd,
  onLeave,
  onSendChat,
  chatNumbers: roomNumbers,
  chatTo: roomTo,
  onChatTo,
  chatDraft: roomDraft,
  onChatDraft,
  board: roomBoard,
  onBoard,
  slug,
  onMark,
  onNoteMarker,
  markerCount,
  chaptersUrl,
  summary,
  takes,
  onNewTake,
  onDiscardTake,
  onOpenMediaBoard,
  incomingScript = null,
  look,
  onSendScript,
  onDismissScript,
  onToggleScreen,
  capabilities,
  finalizingGuests,
  onSwitchMic,
  onSwitchCamera,
  activeMicId,
  activeCamId,
  isFallbackMedia = false,
  presentingRearCamera = false,
  camAfterShare,
  slides = null,
  readLoad,
  readTrackHealth,
  readOwnShare,
  onTakeTrouble,
  lowPower = false,
  onSetLowPower,
  incomingVideoOff = false,
  onSetIncomingVideoOff,
  sendLater = false,
  onSetSendLater,
  handRaised = false,
  onSetHandRaised,
  reactions,
  onReact,
  unprotectedRecording = false,
  quietProblems = {},
  onDismissSendLaterRefused,
  backupTransfers,
  backupUnsent = false,
  backupQueued = false,
  onAcceptBackups,
  onDeclineBackups,
  onDismissBackup,
  onStopBackup,
  onAcceptFiles,
  onDeclineFiles,
  onSendFile,
  resumeOffer,
  onResumeRecording,
  onSaveRecording,
  onLeaveForLater,
  safeCopy = false,
  takeNotice,
  onDismissTakeNotice,
  recoveryBusy = false,
  notRecorded,
  onSetPeerRecorded,
  hostMuted = false,
  helpAsk = null,
  onRestartConnection,
  onDismissHelpAsk,
  onMutePeer,
  onAskPeer,
  onRemovePeer,
  roomAccess,
  onRoomAccess,
  onAdmit,
  heardKnocks,
  countdownEndsAt = null,
  take,
  takeStartedAt,
  afterTake,
  onUnread,
}: {
  role: Role | null;
  phase: CallPhase;
  companion?: boolean | undefined;
  finalizingGuests?: string[];
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  remotePeers: RemotePeer[];
  /** Host: who left while this take ran and is not back. */
  leftInTake?: RoomState['leftInTake'];
  /** The connection to each person, by peer id. */
  links?: RoomState['links'];
  /** One screen per presenter, oldest first. The first one is named after its presenter. */
  remoteScreens?: RemoteScreen[];
  remoteScreenStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  localName: string;
  peerName?: string | null;
  /** The first word of the host's name, also once the host is gone. Null: nobody knows it. */
  hostName: string | null;
  screenSharing: boolean;
  canRecord: boolean;
  /**
   * The HOST has a recording running. Not the same as phase==='recording',
   * which is only this peer's own capture: a guest whose browser can't encode
   * MP4 still has to be told the room is being recorded.
   */
  roomRecording: boolean;
  roomRecordingSeq?: number | undefined;
  /** The reason below is a real problem, not just "you aren't the host". */
  recordBlocked: boolean;
  messages: ChatMessage[];
  peerPresence?: { micOn: boolean; camOn: boolean; screenSharing: boolean } | null;
  screenShareSupported: boolean;
  backupUrl: string | null;
  wavBackupUrl: string | null;
  syncReportUrl: string | null;
  /** Host: null while the sync file of the last take is only in this tab. */
  sidecarFiles?: RoomState['sidecarFiles'] | undefined;
  /** Guest: the last take's backups on offer in this tab. */
  lastTakeBackups?: GuestBackupFile[] | undefined;
  /** Guest: the backups of earlier takes that this tab still holds. */
  earlierTakeBackups?: GuestBackupFile[] | undefined;
  /** A backup's download link was pressed. */
  onBackupDownloaded?: ((url: string) => void) | undefined;
  /** Guest: this device recorded something in the last take. */
  lastTakeRecorded?: boolean | undefined;
  // Non-fatal: it does not end the call.
  recordingError: string | null;
  recordingReason: ProblemReason | null;
  recordingWho: ProblemWho | null;
  /** The folder of the take whose save failed. */
  recordingFolder?: string | null;
  /** The sharers whose screen a resumed take does not record. */
  unrecordedScreens?: readonly string[] | undefined;
  micWarning?: MicWarning | null;
  // Why Record is disabled, if it is. Computed by the caller so the capability
  // rules live in one place — and so the message names the ACTUAL cause rather
  // than always blaming the File System Access API.
  recordUnavailableReason: string | null;
  onToggleMic: (on: boolean) => void;
  onToggleCam: (on: boolean) => void;
  /** Host: the folder the takes are saved in. Null makes Record ask for one first; undefined asks nothing. */
  folderName?: string | null | undefined;
  onChooseFolder?: (() => Promise<void>) | undefined;
  onRecord: () => void;
  onCancelCountdown?: (() => void) | undefined;
  onEnd: () => void;
  onLeave: () => void;
  onSendChat: (text: string, to?: string) => void;
  /** The numbers this page gave people under To, kept by whoever outlives this screen. */
  chatNumbers?: Map<string, number>;
  /** Who the next chat message is for, and how it is changed, kept by whoever outlives this screen. */
  chatTo?: string;
  onChatTo?: (to: string) => void;
  /** What is typed in chat and not sent, and how it is changed, kept by whoever outlives this screen. */
  chatDraft?: string | undefined;
  onChatDraft?: ((text: string) => void) | undefined;
  /** The media board this page made, and how it is set, kept by whoever outlives this screen. */
  board?: MediaBoard | null;
  onBoard?: (board: MediaBoard | null) => void;
  slug: string;
  /** `at`: when the marked moment was, on this page's clock; left out, it is now. Null: it is not in the take. */
  onMark: (label: string, at?: number) => ChapterMarker | null;
  /** Host: put a note on a marker that is in the take. */
  onNoteMarker?: ((marker: ChapterMarker, note: string) => void) | undefined;
  markerCount: number;
  chaptersUrl: string | null;
  summary: SyncReportData | null;
  takes: TakeEntry[];
  onNewTake: () => void;
  onDiscardTake: (take: number) => void;
  onOpenMediaBoard: () => MediaBoard | null;
  /** A script the host sent that this person has not answered; null when none. */
  incomingScript?: string | null;
  /** The host's look for the room: its accent colour is drawn as a bar on every name tag, its logo in a corner of the stage. */
  look?: Look;
  /** Host: offer the teleprompter script to everyone else. False when it did not go out. */
  onSendScript?: (text: string) => boolean;
  /** The person took the offered script or turned it down. */
  onDismissScript?: () => void;
  onToggleScreen: (source?: PresentSource) => void | Promise<string | null>;
  /** What each remote peer's browser can actually capture, keyed by peerId. */
  capabilities: Record<string, { mp4: boolean; wav: boolean; note?: BrowserNote; listening?: Listening }>;
  onSwitchMic?: (deviceId: string) => Promise<void>;
  onSwitchCamera?: (deviceId: string) => Promise<void>;
  activeMicId?: string | undefined;
  activeCamId?: string | undefined;
  isFallbackMedia?: boolean;
  presentingRearCamera?: boolean;
  /** What Camera returns to when a phone's rear camera share ends; null or absent when there is none. */
  camAfterShare?: boolean | null | undefined;
  /** The deck this page presents, turned with Previous and Next; null or absent when there is none. */
  slides?: PresentedSlides | null;
  /** One reading of how this device is coping; polled only while a take records. */
  readLoad?: () => Promise<LoadSample>;
  /** Read once a second while a take runs; it must keep its identity between renders. */
  readTrackHealth?: () => TrackReading[];
  /** What the recorder does now with what this person shares: null is neither. Left out, the call screen goes by who is here. */
  readOwnShare?: (() => 'saved' | 'later' | null) | undefined;
  /** The running take may have lost something of this person's own, so the page keeps its backup. It must keep its identity between renders. */
  onTakeTrouble?: (() => void) | undefined;
  /** This device is sending everyone a smaller live picture to spare its processor. */
  lowPower?: boolean;
  onSetLowPower?: (on: boolean) => void;
  /** This device has stopped taking everyone else's video; it still hears the call. */
  incomingVideoOff?: boolean;
  onSetIncomingVideoOff?: (off: boolean) => void;
  /** Guest: takes stay on this device while they record and are sent to the host afterwards. */
  sendLater?: boolean;
  onSetSendLater?: (on: boolean) => void;
  /** This person has a hand raised, which everyone in the call sees on their tile. */
  handRaised?: boolean;
  onSetHandRaised?: (raised: boolean) => void;
  /** The reaction each tile is showing, by peer id; this person's own under OWN_REACTION. */
  reactions?: ShownReactions;
  onReact?: (reaction: Reaction) => void;
  /** The running take has no crash copy in this browser, so say so. */
  unprotectedRecording?: boolean;
  quietProblems?: QuietProblems;
  onDismissSendLaterRefused?: () => void;
  /** Returned backups: what the guests are sending back, and the host's answer. */
  backupTransfers?: BackupTransfer[];
  /** A take of this visit did not all arrive, and its backup, or a shared screen's, was not offered to the host. */
  backupUnsent?: boolean;
  /** Guest: the last take did not all arrive, and its copy was offered to the host. */
  backupQueued?: boolean;
  onAcceptBackups?: () => void;
  onDeclineBackups?: () => void;
  /** The host gave up on a dead returned backup. */
  onDismissBackup?: (id: string) => void;
  /** The host ended a returned backup that was still running. */
  onStopBackup?: (id: string) => void;
  /** Picked files: the host's two answers, each for the files its row showed. */
  onAcceptFiles?: (shown: BackupTransfer[]) => void;
  onDeclineFiles?: (shown: BackupTransfer[]) => void;
  /** Offer the host one file from this device. Left out on the host's own page. */
  onSendFile?: ((file: File) => void) | undefined;
  /** A take in this room ended without its files and its crash copy is here. */
  resumeOffer?: RoomState['resumeOffer'];
  onResumeRecording?: () => void;
  onSaveRecording?: () => void;
  /** After a save that failed: the take stays in this browser, and Record is on again. */
  onLeaveForLater?: () => void;
  /** Every Backup of the running take is whole on this browser's disk. */
  safeCopy?: boolean;
  /** One line after an interrupted take was saved from inside the call. */
  takeNotice?: RoomState['takeNotice'];
  onDismissTakeNotice?: () => void;
  /** A Resume or a Save of the interrupted take is running, so neither can be pressed, nor Record. */
  recoveryBusy?: boolean;
  /** The host set this viewer as not recorded. */
  notRecorded?: boolean;
  /** Host: choose whether one guest is recorded in the takes that follow. */
  onSetPeerRecorded?: (peerId: string, recorded: boolean) => void;
  /** The host turned this viewer's microphone off, and it is still off. */
  hostMuted?: boolean;
  /** The host asked this viewer to restart their connection, and they have not answered. */
  helpAsk?: HelpAskCode | null;
  /** The viewer chose to restart their connection. */
  onRestartConnection?: () => void;
  /** The viewer turned the host's ask down. */
  onDismissHelpAsk?: () => void;
  /** Host: ask for one person's microphone to be turned off. */
  onMutePeer?: (peerId: string) => void;
  /** Host: ask one person to do something about their connection. False when it did not go out. */
  onAskPeer?: (peerId: string, ask: HelpAskCode) => boolean;
  /** Host: remove one person from the room. */
  onRemovePeer?: (peerId: string) => void;
  /** Host: the lock, the waiting room and who waits, as the Room last said; absent until it has. */
  roomAccess?: Access | null;
  /** Host: lock or unlock the room, turn its waiting room on or off, or set or remove its passcode. */
  onRoomAccess?: (change: { locked?: boolean; waitingRoom?: boolean; passcode?: string | null }) => void;
  /** Host: let one waiting person in, or refuse them. */
  onAdmit?: (peerId: string, admit: boolean) => void;
  heardKnocks?: Set<string> | undefined;
  /** When the countdown before a take ends, on this tab's own clock; null while none runs. */
  countdownEndsAt?: number | null;
  /** Host: the number of the take that runs; a guest is not told it. */
  take?: number | undefined;
  /** When the running take began, on this page's clock. */
  takeStartedAt?: number | undefined;
  /** A take has run while this page was in the room. */
  afterTake?: boolean | undefined;
  /** The number of chat messages not seen yet, as it changes; 0 on unmount. */
  onUnread?: ((unread: number) => void) | undefined;
}) {
  const [micOn, setMicOn] = useState(
    () => (localStream ? localStream.getAudioTracks().some((t) => t.enabled) : true)
  );
  const [camOn, setCamOn] = useState(
    () => camAfterShare ?? (localStream ? localStream.getVideoTracks().some((t) => t.enabled) : true)
  );
  // The host turned this microphone off. The button has to show it: it is how
  // the person sees what happened, and the switch they turn it back on with.
  useEffect(() => {
    if (hostMuted) setMicOn(false);
  }, [hostMuted]);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [micMenuOpen, setMicMenuOpen] = useState(false);
  const [camMenuOpen, setCamMenuOpen] = useState(false);
  const micArrowRef = useRef<HTMLButtonElement>(null);
  const camArrowRef = useRef<HTMLButtonElement>(null);
  // Set when the person answers a device question; a new object each time, so
  // focus moves again even when that list is already open.
  const [focusArrow, setFocusArrow] = useState<{ device: 'microphone' | 'camera' } | null>(null);
  useEffect(() => {
    if (!focusArrow) return;
    const arrow = (focusArrow.device === 'microphone' ? micArrowRef : camArrowRef).current;
    // On a five-key bar the list, the one menu that is open now, takes the focus itself: the microphone has no arrow there.
    if (arrow && !five) arrow.focus();
    else focusFirst(document.querySelector('[role="toolbar"] [role="menu"]'));
  }, [focusArrow]);
  const [presentMenuOpen, setPresentMenuOpen] = useState(false);
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const menuSetters = [setMicMenuOpen, setCamMenuOpen, setPresentMenuOpen, setRecordMenuOpen, setMoreMenuOpen];
  const menuState = (open: boolean, set: Dispatch<SetStateAction<boolean>>): MenuState => ({
    open,
    toggle: () => {
      set((o) => !o);
      for (const other of menuSetters) if (other !== set) other(false);
    },
    close: () => set(false),
  });
  const micMenu = menuState(micMenuOpen, setMicMenuOpen);
  const camMenu = menuState(camMenuOpen, setCamMenuOpen);
  const presentMenu = menuState(presentMenuOpen, setPresentMenuOpen);
  const recordMenu = menuState(recordMenuOpen, setRecordMenuOpen);
  const moreMenu = menuState(moreMenuOpen, setMoreMenuOpen);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [deviceError, setDeviceError] = useState<{ title: string; text: string } | null>(null);
  // A mic that gates to silence makes this note wrong for a setup that is
  // fine, so each kind can be sent away.
  const [micDismissed, setMicDismissed] = useState<MicWarning[]>([]);
  // A take is where a dead mic costs the most, so each take starts with the note
  // armed. The updater hands back the same array when nothing was dismissed, so
  // starting a take costs no extra render.
  useEffect(() => {
    if (phase === 'recording') setMicDismissed((d) => (d.length ? [] : d));
  }, [phase]);
  const micNote = micWarning && !micDismissed.includes(micWarning) ? micWarning : null;
  const isTakeActive = phase === 'recording' || phase === 'finalizing';
  // The test plays out of the speakers, where anybody recorded in this room would record it again.
  const micTestBlocked = isTakeActive || roomRecording || countdownEndsAt !== null;
  const [micTestOpen, setMicTestOpen] = useState(false);
  const micTestNoteId = useId();
  const micTestRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (micTestBlocked) micTestRef.current?.closest('dialog')?.close();
  }, [micTestBlocked]);
  const [copiesOpen, setCopiesOpen] = useState(false);
  const copiesRef = useRef<HTMLUListElement>(null);
  // A guest who is not recorded has nothing of its own to hold back.
  const sendLaterOffered = role === 'guest' && !notRecorded && !recordBlocked;
  const { hiddenMs, dismissBackgroundNote, batteryPercent } = useTakeGuard(isTakeActive);
  const overloaded = useOverloadWatch(phase === 'recording', readLoad, lowPower);
  useEffect(() => {
    if (overloaded) onTakeTrouble?.();
  }, [overloaded, onTakeTrouble]);
  const health = useTrackHealth(readTrackHealth, phase === 'recording', onTakeTrouble);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
    function updateDevices() {
      navigator.mediaDevices.enumerateDevices().then(setDevices).catch(() => {});
    }
    updateDevices();
    navigator.mediaDevices.addEventListener?.('devicechange', updateDevices);
    return () => {
      navigator.mediaDevices.removeEventListener?.('devicechange', updateDevices);
    };
  }, []);

  const currentMicId = activeMicId ?? localStream?.getAudioTracks()[0]?.getSettings?.().deviceId;
  const currentCamSettings = localStream?.getVideoTracks()[0]?.getSettings?.();
  const currentCamId = activeCamId ?? currentCamSettings?.deviceId;
  const currentFacingMode = currentCamSettings?.facingMode;

  const audioInputs = devices.filter((d) => d.kind === 'audioinput');
  const videoInputs = devices.filter((d) => d.kind === 'videoinput');
  const hasFacingMode =
    devices.some((d) => 'facingMode' in d && (d as { facingMode?: unknown }).facingMode) ||
    Boolean(currentFacingMode);

  const takeActive = phase === 'recording' || roomRecording;
  const showFallbackNotice = Boolean(isFallbackMedia && takeActive);
  // Joined with no camera: there is none to turn on or to pick until this person rejoins.
  const noCamera = !!localStream && localStream.getVideoTracks().length === 0;
  const cameraTrack = localStream?.getVideoTracks()[0];
  const [cameraSettingsOpen, setCameraSettingsOpen] = useState(false);
  // Asked of the camera only while the menu is open, not on every render.
  const offersCameraSettings = camMenuOpen && !noCamera && !!cameraTrack && cameraControls(cameraTrack).length > 0;

  // What a browser says about a device it cannot open helps nobody in a call.
  const switchFailed = (device: 'microphone' | 'camera', err: unknown) =>
    setDeviceError(
      err instanceof Error && err.message === SWITCH_AFTER_TAKE
        ? { title: 'Can’t switch devices during a take', text: 'Switch your microphone or camera after the take.' }
        : { title: `Couldn’t switch ${device}`, text: 'Check it’s plugged in, or pick another one.' }
    );

  async function handleSwitchMic(deviceId: string) {
    if (!onSwitchMic) return;
    try {
      setDeviceError(null);
      await onSwitchMic(deviceId);
      setMicMenuOpen(false);
    } catch (err) {
      switchFailed('microphone', err);
    }
  }

  async function handleSwitchCamera(deviceIdOrFacing: string) {
    if (!onSwitchCamera) return;
    try {
      setDeviceError(null);
      await onSwitchCamera(deviceIdOrFacing);
      setCamMenuOpen(false);
    } catch (err) {
      switchFailed('camera', err);
    }
  }

  const summaryOffered = phase === 'done' && !!summary;
  const peopleOffered =
    role === 'producer' ? remotePeers.length > 0 : role === 'host' && !!onMutePeer && (remotePeers.length > 0 || !!roomAccess);
  // A rundown is stepped through during a take, so it is offered only where
  // one can be started: to a host who can record.
  const hasRundown = role === 'host' && canRecord;
  // While a take runs the same tab has the files that it writes.
  const tracksOffered = role === 'host' && phase === 'recording';
  // A present-only device reads no script, and its host still runs the show.
  const offered = { chat: true, people: peopleOffered, show: !companion || hasRundown, take: summaryOffered || tracksOffered };
  const panelWord = (id: PanelId) => (id === 'take' && tracksOffered ? 'Tracks' : PANEL_WORD[id]);
  const panelTabs = (['chat', 'people', 'show', 'take'] as const)
    .filter((id) => offered[id])
    .map((id) => ({ id, label: panelWord(id) }));
  // The one panel beside the stage, or on a phone over or under it.
  const [panel, setPanel] = useState<PanelId | null>(summaryOffered ? 'take' : null);
  // The start of a take closes the last one's panel, and its end the files: neither opens in the place of the other.
  const [hadTracks, setHadTracks] = useState(tracksOffered);
  if (hadTracks !== tracksOffered) {
    setHadTracks(tracksOffered);
    if (panel === 'take') setPanel(null);
  }
  // A panel whose tab is gone is not drawn.
  const shown = panel && offered[panel] ? panel : null;
  const chatOpen = shown === 'chat';
  // Around whatever draws the panel. Asked while rendering: what held the focus may be gone after it.
  const panelBox = useRef<HTMLDivElement>(null);
  const inPanel = () => !!panelBox.current?.contains(document.activeElement);
  const wasInPanel = inPanel();
  // True only for the render that follows a press, so a drawer that a wider window or a guest who is back brings takes no focus.
  const pressed = useRef(false);
  // What the effect below gave the focus to: nobody went there.
  const placed = useRef<HTMLElement | null>(null);
  // Who the next chat message is for: '' is everyone, otherwise a peerId. Kept
  // outside the panel, which unmounts when chat closes: a person chosen for
  // one message must still be chosen when chat opens again, or the next
  // message meant for them goes to everyone. The caller keeps it, because
  // this screen is unmounted too while everyone else is away; without a
  // caller it lasts as long as this screen.
  const [ownTo, setOwnTo] = useState('');
  const chatTo = roomTo ?? ownTo;
  const setChatTo = onChatTo ?? setOwnTo;
  const [ownDraft, setOwnDraft] = useState('');
  const chatDraft = roomDraft ?? ownDraft;
  const setChatDraft = onChatDraft ?? setOwnDraft;
  // The numbers this page gave people under To: a number is never handed to
  // another person when someone leaves or reconnects. The caller keeps
  // them, because this screen is unmounted while everyone else is away;
  // without a caller they last as long as this screen.
  const [ownNumbers] = useState(() => new Map<string, number>());
  const chatNumbers = roomNumbers ?? ownNumbers;
  // People are numbered as they are listed, not as each one first writes.
  useEffect(() => numberPeers(remotePeers, chatNumbers), [remotePeers, chatNumbers]);
  const keyOf = (id: PanelId) =>
    id === 'take'
      ? document.getElementById(STATUS_LINE)
      : document.querySelector<HTMLElement>(
          id === 'show'
            ? '[role="toolbar"] button[aria-label^="More"], [role="toolbar"] button[aria-label="Show rundown"]'
            : `button[aria-label^="${PANEL_WORD[id]}"]`
        );
  function closePanel() {
    pressed.current = true;
    setPanel(null);
  }
  // Hand focus back to the panel's key, as the device menus do for theirs, also when its tab went away with the focus in
  // it. Not when something else holds the focus, such as a dialog. After the render: on phones the control bar is hidden until then.
  // The line in the top bar goes with the take. When its save has not taken that focus already, it goes to the Chat key too.
  const lastShown = useRef(shown);
  useEffect(() => {
    const last = lastShown.current;
    lastShown.current = shown;
    const closed = last && !shown && (pressed.current || wasInPanel || !focused?.isConnected);
    if ((closed || onLine) && document.activeElement === document.body) {
      ((closed && keyOf(last)) || keyOf('chat'))?.focus();
    }
  }, [shown, phase]);
  useEffect(() => {
    // What was pressed in the open panel, or on the stage for it, can go with the press: the focus never falls on the page.
    if (shown && (pressed.current || wasInPanel) && document.activeElement === document.body) {
      placed.current =
        panelBox.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"], [role="dialog"]') ?? null;
      placed.current?.focus();
    }
    pressed.current = false;
  });
  // The summary opens at the end of every take, unless the host is busy in
  // another panel: someone may be typing there. Both are read, not
  // dependencies: this runs when a take ends, never because a panel closed.
  useEffect(() => {
    if (!summaryOffered || chatOpen || shown === 'take') return;
    const held = inPanel();
    if (held && document.activeElement !== placed.current) return;
    // The focus goes along, as what it is on goes or is no longer the tab that is open.
    pressed.current = held;
    setPanel('take');
  }, [phase, summary]);
  function openPanel(id: PanelId) {
    pressed.current = id !== shown;
    setPanel(id);
    if (id !== 'chat') return;
    // Opened on "Everyone" with a private message among those that arrived
    // while chat was closed: address the sender of the newest one, so the
    // answer does not go to everyone. A person the reader chose is never
    // replaced, or whoever writes privately would decide where the reader's
    // next message goes; and a sender who has left is not addressed.
    const sender = messages
      .slice(messages.length - unread)
      .filter((m) => m.private && m.fromPeerId)
      .pop()?.fromPeerId;
    if (sender && chatTo === '' && chatRecipients.some((r) => r.peerId === sender)) setChatTo(sender);
  }
  // Opens this person's own list for the device the host asked about. Nothing
  // is switched here: that is a press on an item of the list.
  function chooseDevice(device: 'microphone' | 'camera') {
    onDismissHelpAsk?.();
    // On a phone the control bar is hidden while a panel is open. Not closePanel(): the focus goes to the arrow, not to that panel's key.
    setPanel(null);
    openDeviceList(device);
  }
  function openDeviceList(device: 'microphone' | 'camera') {
    setMicMenuOpen(device === 'microphone');
    setCamMenuOpen(device === 'camera');
    setPresentMenuOpen(false);
    setRecordMenuOpen(false);
    setMoreMenuOpen(false);
    setFocusArrow({ device });
  }
  // Messages up to here were on screen; anything past it arrived while chat was closed.
  const [seenCount, setSeenCount] = useState(0);
  useEffect(() => {
    if (chatOpen) setSeenCount(messages.length);
  }, [chatOpen, messages.length]);
  const unread = chatOpen ? 0 : messages.length - seenCount;

  const [popup, setPopup] = useState<{ sender: string; text: string; privateDetail?: string } | null>(null);
  const prevMessagesLengthRef = useRef(messages.length);

  useEffect(() => {
    if (messages.length > prevMessagesLengthRef.current) {
      const newest = messages[messages.length - 1];
      if (newest && !newest.self && !chatOpen) {
        const text = newest.text.length > 120 ? `${newest.text.slice(0, 120)}…` : newest.text;
        const shown = {
          sender: chatSenderLabel(newest),
          ...(newest.private ? { privateDetail: privateDetail(newest, chatNumbers) } : {}),
          text,
        };
        setPopup(shown);
        // The mark goes first, so a sender's name cannot pass for it.
        announce(
          `${shown.privateDetail ? `Private · ${shown.privateDetail}: ` : 'To everyone: '}${shown.sender}: ${shown.text}`
        );
      }
    }
    prevMessagesLengthRef.current = messages.length;
  }, [messages, chatOpen]);

  useEffect(() => {
    if (chatOpen) setPopup(null);
  }, [chatOpen]);

  useEffect(() => {
    if (!popup) return;
    const t = setTimeout(() => setPopup(null), 6000);
    return () => clearTimeout(t);
  }, [popup]);

  // RoomView composes the tab title; reports 0 when unmounted, as the waiting screen that replaces the call shows no chat.
  useEffect(() => {
    onUnread?.(unread);
    return () => onUnread?.(0);
  }, [unread, onUnread]);

  const [chosenTool, setShowTool] = useState<ShowTool>(companion ? 'rundown' : 'prompter');
  const showTool = chosenTool === 'rundown' && !hasRundown ? 'prompter' : chosenTool;
  const onScreen = (tool: ShowTool) => shown === 'show' && showTool === tool;
  // The one place where a tool is chosen. Making the board puts another audio track on every connection and gives the next
  // take two channels, so only this makes it, for Sounds alone: never an effect, a mount or the Show tab as it opens.
  function chooseTool(tool: ShowTool) {
    if (tool === 'sounds' && !board) {
      setBoard(onOpenMediaBoard());
      setBoardMidTake(phase === 'recording');
    }
    setShowTool(tool);
  }
  function openShow(tool: ShowTool) {
    chooseTool(tool);
    openPanel('show');
    // With the tab open already too: the key that was pressed may be gone.
    pressed.current = true;
  }
  const toggleShow = (tool: ShowTool) => (onScreen(tool) ? closePanel() : openShow(tool));
  const prompter = usePrompter(slug);
  // Counts the presses of Read on stage: each one starts at the first line.
  const [readings, setReadings] = useState(0);
  const [startsLow, setStartsLow] = useState(false);
  const rundown = useRundown(slug, phase === 'recording', onMark);
  const chipShown = rundown.index !== null;
  // A present-only device has no More key to open it from, so its list keeps a button of its own in the status bar.
  const shortcuts = (
    <Shortcuts
      role={role}
      companion={companion}
      recording={takeActive}
      counting={countdownEndsAt !== null}
      takeSeq={roomRecordingSeq}
      {...(!companion && { open: shortcutsOpen, onOpenChange: setShortcutsOpen, actions: { T: () => toggleShow('prompter') } })}
    />
  );
  // The host's script is offered inside the Prompter tool. While that is not on
  // screen, or shows the offer only under its keys, the More key carries a count, as Chat's does for unread messages.
  const [offerBelow, setOfferBelow] = useState(false);
  const scriptWaiting = incomingScript !== null && (!onScreen('prompter') || offerBelow);
  const [ownBoard, setOwnBoard] = useState<MediaBoard | null>(null);
  const board = roomBoard ?? ownBoard;
  const setBoard = onBoard ?? setOwnBoard;
  // Made mid-take: that take's recorder keeps the track it has (a running
  // MediaRecorder can't swap tracks). Its pads reach the file only where the
  // board could mix them into that track, and only while the mic is on. Only
  // that take: the next one starts with the board already in the mix.
  const [boardMidTake, setBoardMidTake] = useState(false);
  useEffect(() => {
    if (phase !== 'recording') setBoardMidTake(false);
  }, [phase]);
  const { note, openNote, closeNote: shutNote } = useMarkerNote(phase === 'recording');
  const [marked, setMarked] = useState<ComponentProps<typeof CallNotices>['marked']>(null);
  const markSeq = useRef(0);
  useEffect(() => {
    // A note written after the take ends is in no file.
    if (phase !== 'recording') setMarked(null);
  }, [phase]);
  function addNote(marker: ChapterMarker) {
    // The field says the marker's time itself, and a second press would empty it.
    setMarked(null);
    openNote(marker);
  }
  /** Says what became of a press: a marker with this note, or none. */
  function showMarked(marker: ChapterMarker | null, text: string) {
    setMarked({
      seq: ++markSeq.current,
      title: !marker ? (
        'Marker not added: the host can’t be reached.'
      ) : isHost ? (
        <>
          Marker at <span className="font-mono font-medium">{formatTimecode(marker.atMs)}</span>
        </>
      ) : (
        'Marker added'
      ),
      text: text || undefined,
      actions: marker && isHost && !text ? [{ label: 'Add note', onClick: () => addNote(marker) }] : undefined,
    });
  }
  // A pad and a segment of the rundown show their own press, so they call onMark themselves.
  function mark(...press: Parameters<typeof onMark>) {
    showMarked(onMark(...press), press[0]);
  }
  const markNow = useEffectEvent(() => mark(''));
  // 'M' marks the moment. Ignored while typing so it can't fire from chat or
  // the teleprompter editor.
  useEffect(() => {
    if (phase !== 'recording') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'm' && e.key !== 'M') return;
      // The single keys can be switched off; the choice is asked as the key arrives.
      if (!singleKeysOn()) return;
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (modalOpen()) return;
      markNow();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase]);
  // The Marker key names its key only while that key works.
  const singleKeys = useSingleKeys();
  // Hand focus back to the Marker key, or to More where a guest has none, as closing chat does for its own.
  function closeNote() {
    shutNote();
    setTimeout(() => document.querySelector<HTMLElement>('button[aria-label^="Marker"], button[aria-label^="More"]')?.focus());
  }
  function saveNote(text: string) {
    if (note?.marker) {
      onNoteMarker?.(note.marker, text);
      showMarked(note.marker, text);
    } else mark(text, note?.openedAt);
    closeNote();
  }

  const everyoneLeft = role === 'host' && phase === 'recording' && remotePeers.length === 0 && leftInTake.length > 0;
  const [aloneOk, setAloneOk] = useState(false);
  if (aloneOk && remotePeers.length > 0) setAloneOk(false);
  const stageRef = useRef<HTMLElement>(null);
  // What was pressed to come here went with the page before this one.
  useEffect(() => {
    if (document.activeElement === document.body) stageRef.current?.focus();
  }, []);
  // Runs as the card goes, while it is still in the page: a key that had the focus gives it to the stage.
  const leftCardRef = useCallback(
    (card: HTMLDivElement) => () => {
      if (card.contains(document.activeElement)) stageRef.current?.focus();
    },
    []
  );
  useEffect(() => {
    if (everyoneLeft) announce(EVERYONE_LEFT, 'assertive');
  }, [everyoneLeft]);
  const leftCard = everyoneLeft && !aloneOk && (
    <div ref={leftCardRef} className="flex w-full items-center rounded-2xl border border-warn bg-surface p-[16px] sm:p-[24px]">
      {/* Where the words have no room beside the triangle, they go under it. */}
      <div className="flex min-w-0 flex-1 flex-wrap gap-[12px]">
        <Icon name="warning" size={24} className="mt-0.5 shrink-0 text-warn" />
        <div className="min-w-0 flex-1 basis-64 wrap-anywhere">
          <h2 className="text-xl/7 font-semibold text-fg">Everyone else left</h2>
          <p className="mt-2 text-base/6 text-fg-2">
            {leftInTake.map(({ peerId, name }, i) => (
              <Fragment key={peerId}>
                {i > 0 && (i === leftInTake.length - 1 ? ' and ' : ', ')}
                {name ? <bdi>{name}</bdi> : i > 0 ? 'a guest' : 'A guest'}
              </Fragment>
            ))}
            {' left. Your recording is still running.'}
            {leftInTake.some((p) => p.recorded) &&
              ' If they only lost connection, they’re picked up automatically when they come back.'}
          </p>
          <div className="mt-6 flex flex-wrap gap-2">
            <Button size="lg" onClick={onEnd}>
              End & save
            </Button>
            <Button
              kind="secondary"
              size="lg"
              onClick={() => {
                setAloneOk(true);
                // Never to the bar's End & save key: a second Enter there would end the take.
                stageRef.current?.focus();
              }}
            >
              Keep recording alone
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  const [dismissedDrops, setDismissedDrops] = useState<string[]>([]);
  // The card names them when nobody is left.
  const dropped = everyoneLeft
    ? []
    : leftInTake.filter((p) => p.lost && p.recorded && !dismissedDrops.includes(p.peerId));
  const droppedNames = dropped.map((p) => p.name);

  // A page that says the host or the room is gone promises nothing about getting back.
  const hostLink =
    role === 'host' || asksToKeepTake(recordingReason)
      ? undefined
      : links[remotePeers.find((p) => p.role === 'host')?.peerId ?? ''];
  const lostAt = hostLink?.lostAt ?? null;
  const longLost = useLongerThan(lostAt, LOST_MS);
  const [dismissedLoss, setDismissedLoss] = useState<number | null>(null);
  // Nothing connects again in this tab, so trying again does nothing.
  const roomClosed = recordingReason === 'disconnected' || recordingReason === 'removed';
  const blocked = (roomClosed ? [] : remotePeers).flatMap((p) => {
    const cause = links[p.peerId]?.blocked;
    const name = p.name?.trim() || (p.role === 'host' ? 'the host' : 'a guest');
    return cause ? [{ peerId: p.peerId, name, cause, isHost: p.role === 'host' }] : [];
  });
  // Of a host who cannot be reached at all the notice about that says it.
  const connection =
    lostAt === null || hostLink?.blocked
      ? null
      : longLost
        ? { title: 'Connection lost', red: true }
        : dismissedLoss === lostAt
          ? null
          : { title: 'Connection unstable. Reconnecting…', red: false, onDismiss: () => setDismissedLoss(lostAt) };

  // The row stays the same object until the next sample, so nothing is drawn each second while everything arrives.
  const quietRow = useSyncExternalStore(
    health.subscribe,
    () => (role === 'host' ? longestQuiet(health.rows()) : null),
    () => null
  );
  // The sample is up to a second older than the list of who is here. Once the room closed this tab, no ask can go out.
  const behind =
    !asksToKeepTake(recordingReason) && quietRow?.peerId && quietRow.who && remotePeers.some((p) => p.peerId === quietRow.peerId)
      ? { peerId: quietRow.peerId, name: quietRow.who, seconds: Math.floor(quietRow.idleMs / 1000) }
      : null;

  const peerFallback = role === 'host' ? 'Guest' : 'Host';
  const isHost = role === 'host';
  const waitingCount = roomAccess?.waiting.length ?? 0;
  const hostPeer = remotePeers.find((p) => p.role === 'host');  // Only of the host's own files: a guest whose sending stopped is still recorded in that browser.
  const filesStopped = useSyncExternalStore(health.subscribe, () => isHost && allStopped(health.rows()), () => false);
  const [stoppedAt, setStoppedAt] = useState<number | null>(null);
  // Set while rendering, so that the clock stands still with the frame that says so.
  if (filesStopped !== (stoppedAt !== null)) setStoppedAt(filesStopped ? Date.now() : null);
  const stopped = resumeOffer
    ? { atMs: resumeOffer.lengthMs ?? null }
    : stoppedAt !== null
      ? { atMs: stoppedAt - (takeStartedAt ?? stoppedAt) }
      : undefined;
  const stillRecording = phase === 'recording' && !filesStopped;
  const failedSave = resumeOffer?.failed ? offerWords(resumeOffer) : null;
  const guestInTake = isHost && remotePeers.some((p) => p.role === 'guest' && !p.notRecorded);
  // A Present-only device records nothing but its share, and has no file until the channel of that share is open.
  const presentsFile = useSyncExternalStore(health.subscribe, () => !!companion && health.rows().length > 0, () => false);
  // Also when that share is over: its file is still this take's.
  const [presentedFile, setPresentedFile] = useState(false);
  if (presentedFile ? phase !== 'recording' : presentsFile && phase === 'recording') setPresentedFile(!presentedFile);
  // As long as the bar has its key for it, and there is something to save.
  const onSaveMine =
    role === 'guest' && phase === 'recording' && roomClosed && (!companion || presentsFile || presentedFile) ? onEnd : undefined;
  const problemNow = drawnProblem({
    phase, resumeOffer, recordingError, recordingReason, role, safeCopy, hostName, guestInTake, onSaveMine, ownCopy: null,
    recording: stillRecording, who: recordingWho, folderName: folderName ?? null, recordingFolder,
    backupUnsent, backupTransfers: backupTransfers ?? [],
  });
  // The alarm sounds again at each new sentence. What these say changes with the copy on disk, with who is here and with
  // the press on End & save. Several people have a sentence each, so that one less is not a new one.
  const titleAlone =
    role === 'guest' || recordingReason === 'own-tracks' || recordingReason === 'disconnected' || recordingReason === 'failed';
  useProblemAlert({
    active: phase === 'recording' || phase === 'finalizing' || failedSave !== null,
    messages: [
      failedSave && `${failedSave.title} ${failedSave.text}`,
      problemNow && [problemNow.title, titleAlone ? undefined : problemNow.text].filter(Boolean).join(' '),
      ...(unrecordedScreens ?? []).map((name) => unrecordedScreenLine([name])!).map(({ title, text }) => `${title} ${text}`),
      ...blocked.map((p) => `Can’t connect to ${p.name}`),
      connection?.red ? connection.title : null,
      ...droppedNames.map((name) => `${called([name])[0]} lost connection`),
      behind && `${behind.name}’s recording isn’t reaching you`,
      everyoneLeft && !aloneOk ? EVERYONE_LEFT : null,
    ].filter((m) => m !== null),
  });
  /** What a press on the line about a take that is not saved opens. */
  const lineDetails = (body: ReactNode) => (
    // aria-live off, as the line is in a live region: this is read when it is opened.
    <div aria-live="off" className={LINE_PANEL}>
      {body}
    </div>
  );
  const saveFailure = resumeOffer?.failed ?? (recordingReason === 'save-failed' ? recordingError : null);
  // Name tags truncate, so the one warning a host must not miss gets a notice of its own.
  const unrecordable = isHost
    ? remotePeers
        .filter((p) => !p.notRecorded && capabilities[p.peerId]?.mp4 === false)
        .map((p) => p.name ?? 'A guest')
    : [];
  // Said to everyone, in a notice of its own like the warning above: name tags truncate.
  const notRecordedNames = remotePeers.filter((p) => p.notRecorded).map((p) => p.name ?? 'A guest');
  // Guests the host can choose. A present-only device is listed only while it
  // is set, so a guest who was set and came back that way can be ticked again.
  const choosable = remotePeers.filter((p) => p.role === 'guest' && (!p.companion || p.notRecorded));
  // Who a chat message can be sent to on its own. A present-only device is
  // someone's second screen, not a person to write to.
  const chatRecipients = remotePeers
    .filter((p) => !p.companion)
    .map((p) => ({
      peerId: p.peerId,
      name: p.name || (p.role === 'host' ? 'Host' : p.role === 'producer' ? 'Producer' : 'Guest'),
      role: p.role ?? 'guest',
    }));
  const phone = isPhone();
  const faceTrackEnded = !localStream?.getVideoTracks()[0] || localStream.getVideoTracks()[0]?.readyState === 'ended';
  const rearCameraEndsFace = !!presentingRearCamera && (phone || !!isFallbackMedia || faceTrackEnded);

  const mirror = useSyncExternalStore(onMirrorChange, mirrorOn, () => true);
  const { local, remote, others, screenChip, otherScreens, screenLabel, sharingNote, stagePeers, raisedNames, volumes, onVolume, turnedDown } =
    useStageFeeds({
      role,
      companion,
      isHost,
      peerFallback,
      localStream,
      localName,
      camOn,
      rearCameraEndsFace,
      currentFacingMode,
      mirror,
      handRaised,
      reactions,
      remoteStream,
      remotePeers,
      links,
      dropped,
      peerName,
      peerPresence,
      capabilities,
      incomingVideoOff,
      remoteScreens,
      remoteScreenStream,
      localScreenStream,
      presentingRearCamera,
      health: isHost && phase === 'recording' ? health : undefined,
    });
  // Until somebody chooses: at the top, near the camera, or with rows of tiles at the bottom, off the faces of the first.
  // Asked at the press of Read on stage: a text does not move under the eyes of its reader when people come and go.
  const rowsOfTiles = 1 + (remote ? 1 : 0) + others.length >= 3;
  const textAtBottom = prompter.dock ? prompter.dock === 'bottom' : startsLow;
  const linesRef = useRef<HTMLDivElement>(null);
  // Measured, never computed: how high a text is follows the browser's text size. `--dock` is what the one at the bottom
  // takes of the stage, `--over` where the last thing at the top ends. `--least` is what the stage needs for every key of the
  // text and two of its lines: the page grows to that and scrolls.
  useLayoutEffect(() => {
    const lines = linesRef.current;
    const drawn = [...(lines?.children ?? [])] as HTMLElement[];
    const text = prompter.reading ? drawn[0] : undefined;
    const low = textAtBottom ? text : undefined;
    const [words, keys] = [...(text?.children ?? [])] as HTMLElement[];
    const last = drawn.filter((el) => el !== low).at(-1);
    const measure = () => {
      const main = stageRef.current!;
      const { style } = main;
      // Under a phone's line, which is no part of what the stage has.
      const top = main.offsetTop;
      style.setProperty('--dock', `${lines && low ? lines.offsetHeight - low.offsetTop : 0}px`);
      style.setProperty('--over', `${last ? last.offsetTop + last.offsetHeight : 0}px`);
      // 8 is the gap over the chip; 16 is the room under the column, the borders of both boxes and what is lost in whole pixels.
      const least =
        lines && words && keys
          ? top + lines.offsetTop + parseFloat(getComputedStyle(words).minHeight) + keys.offsetHeight + (chipShown ? drawn[1]!.offsetHeight + 8 : 0) + 16
          : 0;
      // On the box around the stage and the panel: the bar comes after it.
      main.parentElement!.parentElement!.style.setProperty('--least', `${least}px`);
    };
    measure();
    if (!lines || typeof ResizeObserver === 'undefined') return;
    // In the next frame: `--least` changes the height of what is watched. The column itself tells of an alert that comes or goes.
    let frame = 0;
    const watch = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    for (const el of [lines, ...drawn, ...(text?.children ?? [])]) watch.observe(el);
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [prompter.reading, prompter.size, readings, textAtBottom, chipShown]);
  const topTaken = chipShown || (prompter.reading && !textAtBottom);
  const readShare = screenSharing && phase === 'recording' ? readOwnShare : undefined;
  // Undefined while nothing is asked, which leaves it to what this page knows by itself.
  const ownShare = useSyncExternalStore(readShare ? everySecond : never, () => readShare?.(), () => undefined);
  const share = {
    recorded: isHost ? canRecord : role === 'guest' && !notRecorded && !recordBlocked,
    // A guest's page stays in 'recording' after its host is gone, and then nothing is saved.
    recording:
      phase === 'recording' &&
      recordingError !== SCREEN_NOT_SAVED &&
      recordingReason !== 'screen-not-reaching' &&
      (ownShare === undefined ? isHost || remotePeers.some((p) => p.role === 'host') : ownShare !== null),
    later: sendLater && sendLaterOffered && (ownShare === undefined || ownShare === 'later'),
  };
  // The take runs without this share. The alert says so, and "If you’re recording, …" beside it would be untrue.
  const shareMissed = ownShare !== undefined && share.recorded && !share.recording && !share.later;
  const sendingOver = useSyncExternalStore(
    health.subscribe,
    () => health.rows().some((r) => r.who === undefined && (r.state === 'stopped' || r.state === 'later')),
    () => false
  );
  const recordsHere = phase === 'recording' && !(companion && !presentsFile);
  // On a phone the note about the background is about now. Let go of too, or the next take would say it as it starts.
  const phoneNoteOver = phone && !recordsHere;
  useEffect(() => {
    if (phoneNoteOver) dismissBackgroundNote();
  }, [phoneNoteOver, hiddenMs]);
  // Only a page that records now says anything of the recording.
  const ownRecording =
    role !== 'guest' || !recordsHere
      ? undefined
      : !safeCopy
        ? 'Keep this tab open. This browser isn’t keeping a copy that survives a crash.'
        : sendingOver || (sendLater && sendLaterOffered)
          ? 'Your recording is safe in this browser. Keep this tab open.'
          : 'Your recording is safe in this browser. Keep this tab open: sending goes on when you’re back.';
  const connectionText = connection?.red ? ownRecording : undefined;
  // Pop out: one other person's picture in the browser's floating window, to
  // sit just under the webcam. `popped` is the stream that floats, or null.
  const [popped, setPopped] = usePopOut(
    // With incoming video stopped there is no picture to float.
    incomingVideoOff ? [] : stagePeers.map((p) => p.stream),
    () => setDeviceError({ title: 'Couldn’t open the pop-out window', text: 'Try again once you can see the others.' })
  );

  // A take that recorded nothing here has no verdict: only what the visit still owes is said.
  const allThere =
    isHost || phase !== 'done' || roomRecording
      ? null
      : reachedHost({ backupUnsent, backupTransfers: backupTransfers ?? [] });
  const reached = allThere && !lastTakeRecorded ? null : allThere;
  const held = [...(lastTakeBackups ?? []), ...(earlierTakeBackups ?? [])];
  const tabOnly = held.filter((f) => f.tabOnly);
  const tabOnlyIds = tabOnly.flatMap((f) => (f.transferId !== null ? [f.transferId] : []));

  const lastTake = takes.at(-1);
  const ownFiles = { room: slug, take: lastTake?.take, localName, role };
  const downloadNames = downloadNamesFor(ownFiles);
  const copies: DownloadLink[] = [
    ...(backupUrl ? [{ url: backupUrl, name: downloadNames.backup, label: 'Download your backup' }] : []),
    ...(wavBackupUrl ? [{ url: wavBackupUrl, name: downloadNames.wav, label: 'Download your WAV backup' }] : []),
    ...guestBackupLinks({ ...ownFiles, place: 'call', lastTakeBackups, earlierTakeBackups, backupTransfers }),
  ];
  // Beside "may not have reached" a copy of what did arrive is the wrong one to point to.
  const latestSends = latestBackupStatuses(backupTransfers ?? []);
  const withHost = held.filter((f) => !f.notArrived || isBackupSaved(f, latestSends));
  const told = reached === false ? copies.filter((c) => !withHost.some((f) => f.url === c.url)) : copies;
  const copyOf = (id: string) => {
    const file = held.find((f) => f.transferId === id);
    return copies.find((c) => c.url === file?.url) ?? null;
  };
  const copyLinks = copies.map(({ url, name, label }) => (
    <li key={url}>
      <Button kind="link" href={url} download={name} onClick={() => onBackupDownloaded?.(url)}>
        <span className="text-left whitespace-normal">{label}</span>
      </Button>
    </li>
  ));
  // A take takes the links away, and a copy that the host has saved goes from them. Off from the count on, as the mic test is.
  const copiesOff = micTestBlocked || copies.length === 0;
  useEffect(() => {
    if (copiesOff) copiesRef.current?.closest('dialog')?.close();
  }, [copiesOff]);
  // Pressed during the count it does nothing: a key that went away then would take the focus with it.
  const openCopies = copies.length > 0 ? () => setCopiesOpen(!copiesOff) : undefined;

  // A guest's device that only presents has a line about its live picture, outside a take too, while it shares and the
  // host is here. What the last take left (`reached`) goes before it.
  const presents = !!companion && role === 'guest';
  const lineOffered = !presents || (screenSharing && !!hostPeer);
  // Without an entry the room has closed this tab, and nothing connects any more.
  const lineLink = hostPeer && links[hostPeer.peerId];
  const hostUp = !!lineLink?.up;

  // "Record another take" has to record, and newTake only resets the refs, so the button presses Record too.
  const canRecordNext = isHost && canRecord;
  const { confirm, dismiss, dialog } = useConfirm();
  // As the question about leaving goes with the take. Only then: the folder question of the next take stays.
  useEffect(() => (phase === 'recording' ? dismiss : undefined), [phase]);
  const livePhase = useRef(phase);
  livePhase.current = phase;
  async function handleLeave() {
    // A guest's Present-only device records nothing but what it shares.
    const asks = phase === 'recording' && (isHost || !companion || screenSharing);
    if (!asks) return onLeave();
    const takeName = take ? `Take ${take}` : 'the take';
    const yes = await confirm({
      ...(isHost
        ? {
            title: `End ${takeName} and leave?`,
            body: `Everyone stops recording, and ${takeName} is saved first.`,
            confirmLabel: 'End & leave',
          }
        : { title: 'Leave the call?', body: 'Your recording stops now.', confirmLabel: 'Leave' }),
      cancelLabel: 'Stay',
      danger: true,
      width: 480,
    });
    // The take can have ended behind the question. A second save tears down the connections the last seconds come on.
    if (yes && livePhase.current === 'recording') onLeave();
  }
  // One press of Record at a time: the dialog hands the focus back to Record before the picker is up.
  const askingRef = useRef(false);
  const handleRecord = async () => {
    if (askingRef.current || resumeOffer) return;
    askingRef.current = true;
    try {
      setRecordMenuOpen(false);
      requestProblemNotifications();
      if (folderName === null && onChooseFolder) {
        const choose = await confirm({
          title: 'Choose where to save this recording',
          body: (
            <>
              <p>Pick a folder on this computer. openMeet uploads nothing.</p>
              <p className="mt-6">
                Make a new folder, for example Podcast. Chrome won’t save into Desktop, Documents or Downloads themselves.
              </p>
            </>
          ),
          confirmLabel: 'Choose folder',
        });
        if (!choose) return;
        await onChooseFolder();
      }
      onRecord();
    } finally {
      askingRef.current = false;
    }
  };
  const recordNextTake = () => {
    // Not over a take that still waits for the host's choice: this lets go of its offer.
    if (resumeOffer) return;
    onNewTake();
    void handleRecord();
  };

  const cancelCountdown = () => {
    onCancelCountdown?.();
    setTimeout(() => document.querySelector<HTMLElement>('button[aria-label="Start recording"]')?.focus());
  };

  // A guest whose host is gone, or who sends later, sends nothing now.
  const sendsNow = !isHost && remotePeers.some((p) => p.role === 'host') && !sendLater;
  const finalizingCopy = sendsNow
    ? `Sending your last few seconds to ${hostName ?? 'the host'}. Keep this tab open.`
    : isHost && finalizingGuests?.length
      ? `Getting the last few seconds from ${finalizingGuests.join(', ')}. Keep this tab open.`
      : 'Saving your files. Keep this tab open.';

  const narrow = useNarrow();
  const fiveFits = narrow && role === 'guest' && !companion;
  const [five, setFive] = useState(fiveFits);
  // Not while a menu with the rows for a file is open: the browser's file window may be over it, and a phone that is turned
  // would take away the field that the file comes to. Any other menu closes: a sheet has no place in the other bar.
  const mayPickFile = () =>
    (moreMenuOpen || presentMenuOpen) && document.querySelector('[role="toolbar"] input[type="file"]') !== null;
  if (five !== fiveFits && !mayPickFile()) {
    setFive(fiveFits);
    for (const set of menuSetters) set(false);
  }
  // Without its arrow the microphone's menu gives the focus to More. On the page itself one letter switches the microphone.
  useEffect(() => {
    if (!five || !micMenuOpen) return;
    return () => {
      if (document.activeElement === document.body) keyOf('show')?.focus();
    };
  }, [five, micMenuOpen]);
  const chatSheet = narrow && shown !== null;
  // The bar stays under the Show sheet: somebody who reads a script needs the Mic key.
  const covered = chatSheet && shown !== 'show';
  // A panel's sheet, or a menu's on the five keys.
  const sheetOpen = chatSheet || (five && (moreMenuOpen || camMenuOpen || micMenuOpen));
  // On a phone warnings stand at the bottom of the stage, where the preview of a message is: it goes into their column.
  const popupDocked = narrow && !sheetOpen;
  const popupRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // In braces: some browsers answer with a promise, and React would call that as the clean-up.
    popupRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [popup, popupDocked]);
  // On a phone a panel hides the note field, or leaves it no room beside the keyboard, so opening it closes the panel.
  // Closed while rendering: a field that is not displayed cannot take the focus.
  const [openedNote, setOpenedNote] = useState(note);
  if (note !== openedNote) {
    setOpenedNote(note);
    if (note && narrow) setPanel(null);
  }
  useEffect(() => {
    // One that was open under the panel is not drawn anew, so it does not take the focus itself.
    if (note) document.querySelector<HTMLElement>('[data-note] input')?.focus();
  }, [note]);
  // A change of width puts the panel in another place, with new fields, and a sheet takes the focus as it opens there. Asked
  // while rendering: an old field is gone after it.
  const focused = document.activeElement as HTMLElement | null;
  // On the line, or in what it opened under itself.
  const onLine = (focused?.closest('details')?.querySelector('summary') ?? focused)?.id === STATUS_LINE;
  useEffect(() => {
    const field = ['#chat-message', '#chat-to', '#teleprompter-script', '#rundown-segments'].find((id) => focused?.matches(id));
    if (field) document.querySelector<HTMLElement>(field)?.focus();
    // The line goes to its other place, where it is drawn anew.
    else if (!wasInPanel) (onLine ? document.getElementById(STATUS_LINE) : focused)?.focus();
    else if (!inPanel()) {
      const box = panelBox.current;
      (box?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? box?.querySelector('button'))?.focus();
    }
  }, [narrow]);
  // The bar of another width does not have every key.
  const wasInBar = !!focused?.closest('[role="toolbar"]');
  useEffect(() => {
    // A key that only moved in the page has lost it too.
    if (wasInBar && document.activeElement === document.body) (focused?.isConnected ? focused : keyOf('show'))?.focus();
  }, [five]);
  // A save takes away what the focus can be on: the card's keys as it starts, the bar's pill and Marker as it ends. On the page
  // itself one letter would switch the microphone. The stage, where a narrow window hides the bar under the summary.
  const focusRecord = () => {
    const record = document.querySelector<HTMLElement>('button[aria-label="Start recording"]');
    (record ?? document.querySelector<HTMLElement>('button[aria-label^="Chat"]'))?.focus();
    if (document.activeElement === document.body) stageRef.current?.focus();
  };
  useLayoutEffect(() => {
    if (!focused || focused.isConnected) return;
    const pill = 'button[aria-keyshortcuts="Alt+S"]';
    if (phase === 'finalizing') document.querySelector<HTMLElement>(pill)?.focus();
    else if (focused.matches(`${pill}, button[aria-label^="Marker"]`)) focusRecord();
    else if (phase === 'recording' && focused.matches('button[aria-label="Start recording"], [data-countdown], [data-countdown] *')) {
      // Never to End & save: a second Enter there would end the take.
      document.querySelector<HTMLElement>('button[aria-label^="Marker"]')?.focus();
      if (document.activeElement === document.body) stageRef.current?.focus();
    }
    // A count takes Invite and its popover away.
    else if (countdownEndsAt !== null) stageRef.current?.focus();
  }, [phase, countdownEndsAt]);
  // An offer that is answered takes the pressed button with it.
  useLayoutEffect(() => {
    if (!resumeOffer && phase !== 'recording' && focused && !focused.isConnected) focusRecord();
  }, [resumeOffer]);
  const stageBox = useRef<HTMLDivElement>(null);
  useKeyboardInset(stageBox);
  const present = { screenSharing, screenShareSupported, onToggleScreen, menu: presentMenu };
  const chatPanel = (
    <ChatPanel
      variant={narrow ? 'sheet' : 'panel'}
      messages={messages}
      recipients={chatRecipients}
      to={chatTo}
      onTo={setChatTo}
      numbers={chatNumbers}
      draft={chatDraft}
      onDraft={setChatDraft}
      onSend={onSendChat}
      onSendFile={onSendFile}
      notRecorded={!!notRecorded}
    />
  );

  const peoplePanel = role === 'producer' ? (
    <PeoplePanel self={null} people={remotePeers} numbers={chatNumbers} recording={takeActive} />
  ) : onMutePeer && (
    <PeoplePanel
      self={{ name: localName, micOn, camOn: camOn && !noCamera, recorded: canRecord }}
      people={remotePeers}
      numbers={chatNumbers}
      capabilities={capabilities}
      recording={takeActive || Boolean(resumeOffer)}
      waiting={roomAccess?.waiting}
      onAdmit={onAdmit}
      actions={{
        // Not openPanel: it would put the newest private sender in the place of the person chosen here.
        onMessage: (peerId) => {
          setChatTo(peerId);
          pressed.current = true;
          setPanel('chat');
        },
        onMute: onMutePeer,
        onAsk: (peerId, ask) => onAskPeer?.(peerId, ask) ?? false,
        onRemove: (peerId) => onRemovePeer?.(peerId),
      }}
    >
      {roomAccess && onRoomAccess && <RoomAccess access={roomAccess} onChange={onRoomAccess} />}
    </PeoplePanel>
  );
  const readable = {
    ...prompter,
    setReading(on: boolean) {
      prompter.setReading(on);
      if (!on) return;
      setReadings((n) => n + 1);
      setStartsLow(rowsOfTiles);
      // The sheet would lie over a text at the bottom. Not closePanel(): the text takes the focus, not More.
      if (narrow) setPanel(null);
    },
  };
  const showTools = [
    ...(companion
      ? []
      : [
          {
            value: 'prompter' as const,
            label: 'Prompter',
            panel: fiveFits ? (
              <PrompterSheet
                prompter={readable}
                incoming={incomingScript}
                onIncomingDone={onDismissScript}
                onOfferBelow={setOfferBelow}
                hostName={hostName}
                onTop={() => {
                  prompter.setDock('top');
                  readable.setReading(true);
                }}
              />
            ) : (
              <PrompterEditor
                prompter={readable}
                incoming={incomingScript}
                onIncomingDone={onDismissScript}
                hostName={hostName}
                send={
                  isHost && onSendScript
                    ? { to: called(chatRecipients.map((r) => r.name), true), onSend: onSendScript }
                    : undefined
                }
              />
            ),
          },
        ]),
    ...(hasRundown
      ? [
          {
            value: 'rundown' as const,
            label: 'Rundown',
            panel: <RundownPanel rundown={rundown} recording={phase === 'recording'} take={take} />,
          },
        ]
      : []),
    ...(companion || role === 'producer'
      ? []
      : [
          {
            value: 'sounds' as const,
            label: 'Sounds',
            panel: (
              <MediaBoardPanel
                board={board}
                midTake={boardMidTake && !board?.recordsInRunningTake}
                micOffInTake={boardMidTake && !!board?.recordsInRunningTake && !micOn}
                marks={!notRecorded}
                onFire={(name) => onMark(name)}
              />
            ),
          },
        ]),
    ...(companion
      ? []
      : [
          {
            value: 'volume' as const,
            label: 'Volume',
            panel: <LevelsPanel peers={stagePeers} volumes={volumes} onVolume={onVolume} />,
          },
        ]),
  ];
  const showPanel = <ShowTab tools={showTools} tool={showTool} onTool={chooseTool} />;
  const summaryPanel = summary && (
    <TakePanel
      summary={summary}
      takes={takes}
      localName={localName}
      // Without what else is in the address, such as a passcode: it is copied into a message.
      roomLink={`${location.origin}${location.pathname}`}
      transfers={backupTransfers ?? []}
      sidecarFiles={sidecarFiles ?? null}
      downloads={{
        sync: syncReportUrl ? { url: syncReportUrl, name: downloadNames.sync, label: 'Download sync.json' } : null,
        chapters: chaptersUrl ? { url: chaptersUrl, name: downloadNames.chapters, label: 'Download chapters' } : null,
        copies,
      }}
      onNewTake={recordNextTake}
      blockedBy={resumeOffer ? OFFER_TEXT_ID : undefined}
      onDiscardTake={onDiscardTake}
      onDone={closePanel}
    />
  );
  const tracksTab = (
    <TracksTab
      health={health}
      take={take}
      startedAt={takeStartedAt}
      stoppedMs={stopped?.atMs}
      you={localName ? `${localName} (you)` : 'You'}
      folderName={folderName}
    />
  );
  const takeLine = () => {
    // A save that failed on a take that never started leaves no entry, and the last one is then another take's.
    const ended: TakeCheck & { take: number } =
      lastTake && (summary || lastTake.take === (take ?? lastTake.take))
        ? lastTake
        : { take: take ?? 1, files: 0, verdict: 'failed', trouble: [] };
    // The last copy of the sync file can be the one in this tab.
    const added = ended === lastTake ? copyAdded(lastTake, backupTransfers ?? [], takes) : [];
    const bad =
      (ended.verdict === 'attention' && added.length === 0) || ended.verdict === 'failed' || (summary !== null && !sidecarFiles);
    const line = { dot: bad ? 'rec' : 'ok', text: takeWords(bad ? { ...ended, verdict: 'attention' } : ended, bad ? [] : added).line } as const;
    if (summary) return <StatusLine {...line} press={{ open: shown === 'take', onPress: togglePanel('take') }} />;
    const unsaved = saveFailure !== null || ended.verdict === 'failed';
    const text = unsaved ? 'Not fully saved' : line.text;
    return (
      <StatusLine
        {...line}
        text={text}
        details={
          (unsaved || copies.length > 0) &&
          lineDetails(
            <>
              {/* No summary means the finalize threw. */}
              {saveFailure ? (
                <div>
                  <p className="mb-1 text-xs text-fg-2">Details</p>
                  <p className="font-mono text-xs wrap-anywhere">{saveFailure}</p>
                </div>
              ) : (
                unsaved && <p>Saving didn’t finish.</p>
              )}
              <ul className="max-sm:[&_a]:min-h-11">{copyLinks}</ul>
            </>
          )
        }
      />
    );
  };
  // The height grows with the browser's text size, as the bars do, and is 0 at normal size: the countdown fits in it. While
  // somebody shares it is never less than their picture needs, and more for your own, which has the sentence over it and
  // the slide keys: a page that is too low for it scrolls. Beside the drawer it is never less than a message field needs.
  const drawer = shown && !narrow;
  const stageMin = screenSharing
    ? 'min-h-[max(18rem,52rem_-_832px)]'
    : remoteScreenStream
      ? 'min-h-[max(14rem,35rem_-_560px)]'
      : drawer
        ? 'min-h-[max(15rem,35rem_-_560px)]'
        : 'min-h-[max(0px,35rem_-_560px)]';
  const stageLowMin = chatSheet
    ? '[@media(max-height:20rem)]:min-h-[calc(100dvh+8rem)]'
    : screenSharing || remoteScreenStream
      ? 'max-sm:[@media(max-height:20rem)]:min-h-96'
      : drawer
        ? ''
        : 'max-sm:[@media(max-height:20rem)]:min-h-32';
  const togglePanel = (id: PanelId) => () => (shown === id ? closePanel() : openPanel(id));

  const popupEl = popup ? (
    // z-30: above a phone's sheet, which hides the bar and its badge.
    <div
      ref={popupDocked ? popupRef : undefined}
      className={
        popupDocked
          ? 'pointer-events-auto z-30 order-4 mb-2 w-full max-w-140'
          : 'absolute bottom-[calc(var(--dock,0px)+2.75rem)] left-4 z-30 max-w-[calc(100%-9.5rem)] sm:bottom-[calc(var(--dock,0px)+3.5rem)] sm:left-5 sm:max-w-sm'
      }
    >
      <button
        type="button"
        onClick={() => {
          openPanel('chat');
          setPopup(null);
        }}
        className="w-full rounded-xl border border-hairline bg-float p-3 text-left shadow-elev transition-colors hover:bg-hover"
      >
        <span className="block text-xs font-medium text-fg-2">
          {popup.privateDetail ? <PrivateMark detail={popup.privateDetail} /> : <PublicMark />}
          <bdi>{popup.sender}</bdi>
        </span>
        <span className="block text-sm text-fg wrap-anywhere">{popup.text}</span>
      </button>
    </div>
  ) : null;

  // One node, in one of two places: a second one would be read out twice.
  const line =
    phase === 'finalizing' ? (
      // Not live: `spoken` says the whole sentence.
      <span aria-live="off" className="inline-flex min-w-0">
        <StatusLine dot={null} text="Keep this tab open" />
      </span>
    ) : reached !== null ? (
      // Not live: the notice says it.
      <span aria-live="off" className="inline-flex min-w-0">
        <StatusLine
          dot={reached ? 'ok' : 'warn'}
          text={`Your recording ${reached ? 'reached' : 'may not have reached'} ${hostName ?? 'the host'}`}
          press={openCopies && { open: copiesOpen, onPress: openCopies }}
        />
      </span>
    ) : !lineOffered ? null : phase === 'recording' && presentsFile && ownShare === null ? (
      // A screen is judged on what this browser recorded, so its own row cannot say this.
      <StatusLine dot="warn" text={`Your recording isn’t reaching ${hostName ?? 'the host'}`} />
    ) : presents && !(hostUp && phase === 'recording' && presentsFile) ? (
      lineLink && (
        <StatusLine
          dot={hostUp ? 'ok' : 'wait'}
          text={hostUp ? `Your screen is reaching ${hostName ?? 'the host'}` : `Connecting to ${hostName ?? 'the host'}…`}
        />
      )
    ) : phase === 'recording' ? (
      <RecordingHealth
        health={health}
        isHost={isHost}
        hostName={hostName}
        silent={hostMuted}
        alone={everyoneLeft}
        dropped={LIST.format(called(droppedNames, true))}
        tab={isHost ? { open: shown === 'take', onToggle: togglePanel('take') } : undefined}
      />
    ) : resumeOffer && !resumeOffer.failed ? (
      <StatusLine
        dot="rec"
        text="Not saved yet"
        details={lineDetails(<p>{`Take ${resumeOffer.take} is kept in this browser.`}</p>)}
      />
    ) : (
      isHost && phase === 'done' && !roomRecording && takeLine()
    );

  return (
    <div
      className="theme-dark relative flex h-[100dvh] flex-col overflow-hidden overflow-y-auto bg-bg text-fg"
      style={
        {
          ...(look?.accent ? { '--om-tag-bar': `3px solid ${ACCENT_HEX[look.accent]}` } : {}),
          // The logo or the rundown's chip can lie over the first tile's top left corner, where the marks are: they start below it.
          ...(look?.logo || chipShown ? { '--om-marks-top': '3rem' } : {}),
        } as React.CSSProperties
      }
    >
      <StatusBar
        role={role}
        slug={slug}
        phase={phase}
        roomRecording={roomRecording}
        countdownEndsAt={countdownEndsAt}
        stopped={stopped}
        canRecord={canRecord}
        companion={companion}
        // Why there is no Record button, when that is just how the room works. A Present-only device is not captured.
        hint={!companion && !canRecord && recordUnavailableReason && phase === 'in-call' && !recordBlocked ? recordUnavailableReason : null}
        take={resumeOffer?.take ?? take}
        takeStartedAt={takeStartedAt}
        afterTake={afterTake}
        peopleCount={1 + remotePeers.filter((p) => !p.companion).length}
        markerCount={markerCount}
        unprotectedRecording={unprotectedRecording}
        line={narrow ? undefined : line}
        shortcuts={companion && shortcuts}
        spoken={[
          // Said from the bar, a live region that is always mounted: many screen readers skip one inserted with its text.
          ...(phase === 'finalizing' ? [finalizingCopy] : []),
          // A present-only device has no teleprompter to take it into.
          ...(incomingScript !== null && !companion ? ['The host sent a script. Use it or ignore it in the teleprompter.'] : []),
        ]}
        invite={
          isHost && countdownEndsAt === null && <InvitePopover access={roomAccess ?? null} onAccess={onRoomAccess} />
        }
      />

      {/* Body: the stage and the panel beside it, with the control bar under both. `relative` here is the box a phone's
          sheet is placed in, so it never covers the status bar and its Recording pill. No `z-index`, here or on the stage
          column: a red notice lies over the bar. It is as high as the stage needs at least, or the bar would lie over it. */}
      <div
        // `auto` on a phone: as high as the line and the least the stage under it needs.
        className={`relative flex flex-1 shrink-0 ${narrow ? 'basis-auto' : 'basis-[var(--least,0px)]'} ${stageMin} ${stageLowMin}`}
      >
        <div data-testid="stage-column" className="relative flex min-h-[var(--least,0px)] min-w-0 flex-1 flex-col max-sm:[@media(max-height:20rem)]:min-h-[max(8rem,var(--least,0px))]">
          {narrow && (
            // Always there on a phone, or a screen reader would miss its first words. Outside `stage-main`, so nothing lies over
            // it. No `z-index`: the open list goes over a red notice.
            <div
              key="line"
              data-testid="stage-line"
              aria-live="polite"
              className={`relative flex shrink-0 flex-col items-center border-2 border-b-0 px-2 ${takeActive ? 'border-rec' : 'border-transparent'}`}
            >
              {line}
              {/* Its margin is the padding under the line, which a press still reaches through it. */}
              {ownRecording && (
                <p className="pointer-events-none relative px-2 text-center text-sm text-fg-2 not-first:-mt-3 first:pt-3">
                  Keep this tab open and in front.
                </p>
              )}
            </div>
          )}
          <main
            ref={stageRef}
            tabIndex={-1}
            data-testid="stage-main"
            className={`relative border-2 ${narrow ? 'border-t-0' : ''} ${takeActive ? 'border-rec' : 'border-transparent'} ${stageMin} flex-1 ${stageLowMin}`}
            style={topTaken ? ({ '--note-room': '0px' } as React.CSSProperties) : undefined}
          >
            {/* Before the notices in the page, so the recording notice is drawn
                over the field and never hidden by it. On a phone it leaves the
                screen with the control bar, and is at the top, under what lies there: the keyboard covers the bottom. */}
            {note && (
              <MarkerNote
                key={note.openedAt}
                at={isHost ? formatTimecode(note.marker?.atMs ?? note.openedAt - (takeStartedAt ?? note.openedAt)) : null}
                onSave={saveNote}
                onClose={closeNote}
                className={`${topTaken ? 'top-[calc(var(--alerts,0px)+var(--over,0px)+16px)]' : 'top-3'} sm:top-auto sm:bottom-[calc(var(--dock,0px)+1rem)] ${covered ? 'hidden' : 'flex'}`}
              />
            )}
            {/* Before the tray, so a message that arrives as a take starts never covers the recording notice. */}
            {!popupDocked && popupEl}
            <CallNotices
              preview={popupDocked && popupEl}
              covered={covered}
              chatSheet={sheetOpen}
              role={role}
              phase={phase}
              localName={localName}
              companion={companion}
              canRecord={canRecord}
              recordBlocked={recordBlocked}
              recordUnavailableReason={recordUnavailableReason}
              roomRecording={roomRecording}
              roomRecordingSeq={roomRecordingSeq}
              notRecorded={notRecorded}
              notRecordedNames={notRecordedNames}
              unrecordable={unrecordable}
              hostName={hostName}
              folderName={folderName}
              hostMuted={hostMuted}
              onUnmute={() => {
                // The pressed button goes with its notice. Its focus goes to the key it stood for, or to the stage while a panel hides the bar.
                const pressed = document.activeElement;
                if (stageRef.current?.contains(pressed)) {
                  document.querySelector<HTMLElement>('button[aria-label="Muted, turn on microphone"]')?.focus();
                  if (document.activeElement === pressed) stageRef.current?.focus();
                }
                setMicOn(true);
                onToggleMic(true);
              }}
              helpAsk={helpAsk}
              onRestartConnection={onRestartConnection}
              onChooseDevice={chooseDevice}
              onDismissHelpAsk={onDismissHelpAsk}
              hiddenMs={phoneNoteOver ? null : hiddenMs}
              onDismissBackgroundNote={dismissBackgroundNote}
              batteryPercent={batteryPercent}
              unprotectedRecording={unprotectedRecording}
              quietProblems={quietProblems}
              onDismissSendLaterRefused={onDismissSendLaterRefused}
              resumeOffer={resumeOffer}
              recoveryBusy={recoveryBusy}
              onResumeRecording={onResumeRecording}
              onSaveRecording={onSaveRecording}
              onLeaveForLater={onLeaveForLater}
              takeNotice={takeNotice}
              onDismissTakeNotice={onDismissTakeNotice}
              micNote={micNote}
              onDismissMicNote={() => setMicDismissed((d) => (micNote ? [...d, micNote] : d))}
              overloaded={overloaded}
              lowPower={lowPower}
              onSetLowPower={onSetLowPower}
              incomingVideoOff={incomingVideoOff}
              onSetIncomingVideoOff={onSetIncomingVideoOff}
              sendLater={sendLater}
              sendLaterOffered={sendLaterOffered}
              recordingError={recordingError}
              recordingReason={recordingReason}
              recordingWho={recordingWho}
              recordingFolder={recordingFolder}
              recording={stillRecording}
              safeCopy={safeCopy}
              guestInTake={guestInTake}
              onEnd={onEnd}
              onSaveMine={onSaveMine}
              ownCopy={copies[0] ?? null}
              onBackupDownloaded={onBackupDownloaded}
              copyOf={copyOf}
              unrecordedScreens={unrecordedScreens}
              deviceError={deviceError}
              onDismissDeviceError={() => setDeviceError(null)}
              raisedNames={raisedNames}
              finalizingCopy={finalizingCopy}
              backupTransfers={backupTransfers ?? []}
              backupUnsent={backupUnsent}
              backupQueued={backupQueued}
              tabOnlyIds={tabOnlyIds}
              isTakeActive={isTakeActive}
              onAcceptBackups={onAcceptBackups}
              onDeclineBackups={onDeclineBackups}
              onAcceptFiles={onAcceptFiles}
              onDeclineFiles={onDeclineFiles}
              onDismissBackup={onDismissBackup}
              onStopBackup={onStopBackup}
              takes={takes}
              reached={reached}
              copy={told.length === 0 ? null : tabOnly.some((f) => told.some((c) => c.url === f.url)) ? 'tab' : 'browser'}
              onOpenCopies={openCopies}
              waiting={roomAccess?.waiting ?? []}
              onAdmit={onAdmit}
              heardKnocks={heardKnocks}
              knocksListed={shown === 'people'}
              blocked={blocked.map((p) => ({ ...p, recording: p.isHost && hostLink ? ownRecording : undefined }))}
              connection={connection && { ...connection, ...(connectionText && { text: connectionText }) }}
              dropped={
                dropped.length > 0
                  ? {
                      names: droppedNames,
                      onDismiss: () => setDismissedDrops((d) => [...d, ...dropped.map((p) => p.peerId)]),
                    }
                  : null
              }
              behind={behind}
              onAskRestart={onAskPeer && ((peerId) => onAskPeer(peerId, 'reconnect'))}
              marked={marked}
              onMarkedDone={() => setMarked(null)}
            />
            {/* One box at every width and with every sheet: another one would mount every picture again. */}
            <div ref={stageBox} className={`absolute inset-x-0 top-0 ${sheetOpen ? ABOVE_SHEET : 'bottom-0'}`}>
              <Stage
                companion={companion}
                local={local}
                remote={remote}
                others={others}
                remoteScreen={remoteScreenStream}
                screenChip={screenChip}
                otherScreens={otherScreens}
                localScreen={localScreenStream}
                localPresenting={screenSharing}
                hasViewers={remotePeers.length > 0}
                screenLabel={screenLabel}
                sharingNote={sharingNote}
                ownNote={
                  screenSharing && !shareMissed
                    ? shareNote({ what: slides ? 'slides' : localScreenStream ? 'other' : 'screen', role, hostName, presentOnly: companion, ...share })
                    : undefined
                }
                ownNoteLive={share.recorded && share.recording && !share.later}
                slideStrip={slides && <SlideControls key={slides.stream.id} slides={slides} covered={sheetOpen} />}
                card={leftCard}
                onStopPresenting={() => onToggleScreen()}
                onShowVideo={incomingVideoOff ? () => onSetIncomingVideoOff?.(false) : undefined}
              />
            </div>
            {/* Under the notices (z-30) and over the tiles. Only a value the page
                accepted as a logo reaches here, and it is only ever an image source. */}
            {look?.logo && (
              <img
                src={look.logo}
                alt=""
                className="pointer-events-none absolute left-3 top-3 z-10 h-8 w-auto max-w-24 object-contain sm:h-10"
              />
            )}
            {/* Over the tiles and beside the Stage, so that nothing here moves or mounts a picture again. */}
            {(prompter.reading || chipShown) && (
              <div
                ref={linesRef}
                data-testid="stage-lines"
                className="pointer-events-none absolute inset-x-0 top-[calc(var(--alerts,0px)+8px)] bottom-0 z-20 flex flex-col gap-[8px] px-[8px] pb-[8px] sm:px-[16px]"
              >
                {prompter.reading && (
                  <PrompterStage
                    key={readings}
                    prompter={prompter}
                    bottom={textAtBottom}
                    onClose={() => {
                      prompter.setReading(false);
                      openShow('prompter');
                    }}
                  />
                )}
                {chipShown && (
                  <div className="flex shrink-0 flex-wrap gap-[8px]">
                    {/* As wide as a logo can be. Where the chip has no room beside it, it goes under it. */}
                    {look?.logo && <span className="h-9 w-24 shrink-0" />}
                    <div className="min-w-0 flex-1 basis-44">
                      <RundownChip rundown={rundown} />
                    </div>
                  </div>
                )}
              </div>
            )}
            <CountdownOverlay
              endsAt={countdownEndsAt}
              host={role === 'host'}
              hostName={hostName}
              onCancel={role === 'host' && onCancelCountdown ? cancelCountdown : undefined}
            />
          </main>
        </div>

        <div
          ref={panelBox}
          data-testid={chatOpen && !narrow ? 'chat-column' : undefined}
          className="contents"
          // The bar's menus leave a press on a person's button alone, as that is in a picker container too.
          onClick={() => menuSetters.forEach((set) => set(false))}
        >
          {drawer && (
            <Drawer tabs={panelTabs} value={shown} onChange={openPanel} onClose={closePanel} takeFocus={pressed.current}>
              {chatOpen ? (
                chatPanel
              ) : shown === 'people' ? (
                peoplePanel
              ) : shown === 'show' ? (
                showPanel
              ) : tracksOffered ? (
                tracksTab
              ) : (
                <div data-testid="summary-column" className="p-4">
                  {summaryPanel}
                </div>
              )}
            </Drawer>
          )}
          {/* A key each: a sheet takes the focus as it mounts, and the chat pop-up puts one in the place of the other. */}
          {chatSheet && (
            <Sheet
              key={shown}
              title={
                shown !== 'show'
                  ? panelWord(shown)
                  : { prompter: 'Teleprompter', rundown: 'Rundown', sounds: 'Sounds', volume: 'Volume' }[showTool]
              }
              onClose={closePanel}
            >
              {chatOpen ? (
                chatPanel
              ) : shown === 'people' ? (
                peoplePanel
              ) : shown === 'take' && !tracksOffered ? (
                <div data-testid="summary-column" className="min-h-0 overflow-y-auto px-4 py-2 [scrollbar-color:var(--edge)_transparent] [scrollbar-width:thin]">
                  {summaryPanel}
                </div>
              ) : (
                <div className="min-h-0 overflow-y-auto">{shown === 'show' ? showPanel : tracksTab}</div>
              )}
            </Sheet>
          )}
        </div>
      </div>
      <ControlBar
        covered={covered}
        five={five}
        strips={{
          cameraSettings:
            cameraSettingsOpen && cameraTrack
              ? { track: cameraTrack, key: currentCamId, onClose: () => setCameraSettingsOpen(false) }
              : null,
          slides: !!slides,
        }}
        devices={{
          role,
          companion,
          onDeviceError: setDeviceError,
          mic: {
            micOn,
            setMicOn,
            onToggleMic,
            micArrowRef,
            menu: micMenu,
            devices,
            showFallbackNotice,
            audioInputs,
            currentMicId,
            handleSwitchMic,
            test: { blocked: micTestBlocked, onOpen: () => setMicTestOpen(true) },
          },
          camera: {
            camOn,
            setCamOn,
            onToggleCam,
            noCamera,
            camArrowRef,
            menu: camMenu,
            offersCameraSettings,
            setCameraSettingsOpen,
            showFallbackNotice,
            hasFacingMode,
            currentFacingMode,
            handleSwitchCamera,
            videoInputs,
            currentCamId,
            mirror: { on: mirror, onChange: setMirror },
          },
          present,
        }}
        panels={{
          chat: { open: chatOpen, unread, onToggle: togglePanel('chat') },
          people: peopleOffered ? { open: shown === 'people', waiting: waitingCount, onToggle: togglePanel('people') } : null,
        }}
        more={{
          menu: moreMenu,
          role,
          companion,
          hostName,
          levels: { open: onScreen('volume'), turnedDown, onToggle: () => toggleShow('volume') },
          prompter: { open: onScreen('prompter'), scriptWaiting, onToggle: () => toggleShow('prompter') },
          board: { open: onScreen('sounds'), onToggle: () => toggleShow('sounds') },
          rundown: hasRundown ? { open: onScreen('rundown'), onToggle: () => toggleShow('rundown') } : null,
          markers:
            role === 'guest' && phase === 'recording' ? { onMark: () => mark(''), onNote: () => openNote() } : null,
          // A producer has nothing to turn on beside it, so Share is in the menu at every width.
          share: five || role === 'producer' ? { present, onDeviceError: setDeviceError } : null,
          micOptions: five ? () => openDeviceList('microphone') : null,
          hand: onSetHandRaised ? { raised: handRaised, onToggle: () => onSetHandRaised(!handRaised) } : null,
          onReact,
          popOut:
            !phone && !incomingVideoOff && canPopOut()
              ? {
                  peers: stagePeers,
                  popped,
                  onPopOut: (stream) => {
                    setDeviceError(null);
                    setPopped(stream);
                  },
                }
              : null,
          incomingVideo: onSetIncomingVideoOff ? { off: incomingVideoOff, onChange: onSetIncomingVideoOff } : null,
          sendLater:
            onSetSendLater && sendLaterOffered
              ? {
                  on: sendLater,
                  // A take that was deferred cannot be streamed again, and the
                  // choice is not changed while a take is being saved.
                  locked: phase === 'finalizing' || (sendLater && phase === 'recording'),
                  onChange: onSetSendLater,
                }
              : null,
          onShortcuts: () => setShortcutsOpen(true),
        }}
        record={{
          phase,
          canRecord,
          canRecordNext,
          recoveryBusy,
          countdownEndsAt,
          recordNextTake,
          handleRecord,
          onSetPeerRecorded,
          roomRecording,
          resumeOffer,
          blockedBy: resumeOffer ? OFFER_TEXT_ID : undefined,
          choosable,
          folderName,
          onChooseFolder,
          menu: recordMenu,
          singleKeys,
          markerCount,
          onMark: mark,
          isHost,
          companion,
          onEnd,
          recordingReason,
        }}
        leave={{ phase, onLeave: () => void handleLeave() }}
      />
      {dialog}
      {!companion && shortcuts}
      {copiesOpen && (
        <Dialog
          title="Your safety copy"
          dismissible
          onClose={() => {
            setCopiesOpen(false);
            // What opened it can be gone by then, as when a take starts.
            if (document.activeElement === document.body) keyOf('chat')?.focus();
          }}
        >
          <ul ref={copiesRef} className="max-sm:[&_a]:min-h-11">{copyLinks}</ul>
        </Dialog>
      )}
      {micTestOpen && (
        <Dialog
          title="Test your mic"
          describedBy={micTestNoteId}
          dismissible
          onClose={() => {
            setMicTestOpen(false);
            (micArrowRef.current ?? keyOf('show'))?.focus();
          }}
        >
          {/* MicTest's colours are made for white. */}
          <div ref={micTestRef} className="theme-light rounded-xl bg-surface px-4 pb-1 pt-3 text-fg">
            <p id={micTestNoteId} className="mb-1 text-sm/5 text-fg-2">
              Everyone in the call can hear you while you test.
            </p>
            <MicTest stream={localStream} inCall />
          </div>
        </Dialog>
      )}
    </div>
  );
}
