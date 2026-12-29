'use client';

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { BrowserNote, HelpAsk as HelpAskCode, Listening, Role } from '@openmeet/protocol';
import { Stage } from './Stage';
import { ControlBar, type MenuState } from './ControlBar';
import { Teleprompter } from './Teleprompter';
import { SessionSummary } from './SessionSummary';
import { MediaBoardPanel } from './MediaBoardPanel';
import { HelpAsk } from './HelpAsk';
import { PeoplePanel } from './PeoplePanel';
import { RoomAccess } from './RoomAccess';
import type { RoomAccess as Access } from '@/lib/room-access';
import type { MediaBoard } from '@/lib/media-board';
import { ACCENT_HEX, type Look } from '@/lib/look';
import type { CallPhase, LoadSample, PresentSource, RemotePeer } from '@/hooks/useRoom';
import type { PresentedSlides } from '@/lib/slides';
import type { TrackReading } from '@/hooks/recording-controller';
import type { SyncReportData } from '@/lib/sync-report';
import { ChatPanel, chatSenderLabel, numberPeers, PrivateMark, PublicMark, privateDetail, type ChatMessage } from './ChatPanel';
import { Icon } from './Icon';
import { useConfirm } from './ui/Dialog';
import { RecordingCountdown, RecordingNotice } from './RecordingNotice';
import { MarkerNote, useMarkerNote } from './MarkerNote';
import { BackupNotice } from './BackupNotice';
import { StatusBar } from './StatusBar';
import { singleKeysOn, useSingleKeys } from '@/hooks/use-single-keys';
import { FileNotice } from './FileNotice';
import { KnockNotice } from './KnockNotice';
import { NoticeTray } from './ui/NoticeTray';
import type { BackupTransfer } from '@/hooks/backup-return';
import { RoleLinks } from './RoleLinks';
import { isPhone } from '@/lib/switchable-media';
import { cameraControls } from '@/lib/camera-controls';
import { useProblemAlert, requestProblemNotifications } from '@/hooks/use-problem-alert';
import { useTakeGuard } from '@/hooks/use-take-guard';
import { useCopy } from '@/hooks/use-copy';
import { announce } from '@/lib/announce';
import { downloadNamesFor } from '@/lib/file-names';
import { useOverloadWatch } from '@/hooks/use-overload-watch';
import { MIC_WARNING_TEXT, type MicWarning } from '@/lib/mic-watch';
import { usePopOut } from '@/hooks/use-pop-out';
import { useStageFeeds } from '@/hooks/use-stage-feeds';
import type { Reaction, ShownReactions } from '@/lib/reactions';
import type { RemoteScreen } from '@/lib/remote-screens';

export function CallStage({
  role,
  phase,
  companion,
  localStream,
  remoteStream,
  remotePeers,
  remoteScreens,
  remoteScreenStream,
  localScreenStream,
  localName,
  peerName,
  screenSharing,
  canRecord,
  roomRecording,
  recordBlocked,
  messages,
  peerPresence,
  screenShareSupported,
  backupUrl,
  wavBackupUrl,
  recordingError,
  micWarning = null,
  recordUnavailableReason,
  syncReportUrl,
  sidecarsSaved,
  drained = true,
  backupQueued = false,
  backupInMemory = false,
  onToggleMic,
  onToggleCam,
  folderName,
  onChooseFolder,
  onRecord,
  onEnd,
  onLeave,
  onSendChat,
  chatNumbers: roomNumbers,
  chatTo: roomTo,
  onChatTo,
  board: roomBoard,
  onBoard,
  slug,
  onMark,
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
  unprotectedRecording,
  backupTransfers,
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
  takeNotice,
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
  /** One screen per presenter, oldest first. The first one is named after its presenter. */
  remoteScreens?: RemoteScreen[];
  remoteScreenStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  localName: string;
  peerName?: string | null;
  screenSharing: boolean;
  canRecord: boolean;
  /**
   * The HOST has a recording running. Not the same as phase==='recording',
   * which is only this peer's own capture: a guest whose browser can't encode
   * MP4 still has to be told the room is being recorded.
   */
  roomRecording: boolean;
  /** The reason below is a real problem, not just "you aren't the host". */
  recordBlocked: boolean;
  messages: ChatMessage[];
  peerPresence?: { micOn: boolean; camOn: boolean; screenSharing: boolean } | null;
  screenShareSupported: boolean;
  backupUrl: string | null;
  wavBackupUrl: string | null;
  syncReportUrl: string | null;
  sidecarsSaved?: boolean;
  /** Guest: every chunk of the last take reached the host before the drain cap. */
  drained?: boolean;
  /** Guest: the last take's backups were offered to the host, because not all of it arrived while it recorded. */
  backupQueued?: boolean;
  /** Guest: the last take's camera backup is held in memory only, so no lobby lists it. */
  backupInMemory?: boolean;
  // Non-fatal: shown as a banner without ending the call.
  recordingError: string | null;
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
  onEnd: () => void;
  onLeave: () => void;
  onSendChat: (text: string, to?: string) => void;
  /** The numbers this page gave people under To, kept by whoever outlives this screen. */
  chatNumbers?: Map<string, number>;
  /** Who the next chat message is for, and how it is changed, kept by whoever outlives this screen. */
  chatTo?: string;
  onChatTo?: (to: string) => void;
  /** The media board this page made, and how it is set, kept by whoever outlives this screen. */
  board?: MediaBoard | null;
  onBoard?: (board: MediaBoard | null) => void;
  slug: string;
  /** `at`: when the marked moment was, on this page's clock; left out, it is now. */
  onMark: (label: string, at?: number) => void;
  markerCount: number;
  chaptersUrl: string | null;
  summary: SyncReportData | null;
  takes: { take: number; durationMs: number; discarded: boolean }[];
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
  /** Read on a timer by the track panel; it must keep its identity between renders. */
  readTrackHealth?: () => TrackReading[];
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
  /** Returned backups: what the guests are sending back, and the host's answer. */
  backupTransfers?: BackupTransfer[];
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
  resumeOffer?: { take: number; canResume: boolean } | null;
  onResumeRecording?: () => void;
  onSaveRecording?: () => void;
  /** One line after an interrupted take was saved from inside the call. */
  takeNotice?: string | null;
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
    if (focusArrow) (focusArrow.device === 'microphone' ? micArrowRef : camArrowRef).current?.focus();
  }, [focusArrow]);
  const [presentMenuOpen, setPresentMenuOpen] = useState(false);
  const [recordMenuOpen, setRecordMenuOpen] = useState(false);
  // Opening one of the bar's four menus closes the other three.
  const menuSetters = [setMicMenuOpen, setCamMenuOpen, setPresentMenuOpen, setRecordMenuOpen];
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
  const [deviceError, setDeviceError] = useState<string | null>(null);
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
  const inviteCopy = useCopy({ say: false });
  const isTakeActive = phase === 'recording' || phase === 'finalizing';
  // A guest who is not recorded has nothing of its own to hold back.
  const sendLaterOffered = role === 'guest' && !notRecorded && !recordBlocked;
  const { backgroundNote, dismissBackgroundNote, batteryNote } = useTakeGuard(isTakeActive);
  const overloaded = useOverloadWatch(phase === 'recording', readLoad, lowPower);

  // The invite link is only in the waiting room otherwise, and the host leaves
  // that as soon as the first guest arrives. origin+pathname drops ?producer=1
  // and ?present=1, so this always invites a recorded guest.
  function copyInvite() {
    void inviteCopy.copy(`${location.origin}${location.pathname}`);
  }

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

  async function handleSwitchMic(deviceId: string) {
    if (!onSwitchMic) return;
    try {
      setDeviceError(null);
      await onSwitchMic(deviceId);
      setMicMenuOpen(false);
    } catch (err) {
      setDeviceError(err instanceof Error ? err.message : 'Could not switch microphone.');
    }
  }

  async function handleSwitchCamera(deviceIdOrFacing: string) {
    if (!onSwitchCamera) return;
    try {
      setDeviceError(null);
      await onSwitchCamera(deviceIdOrFacing);
      setCamMenuOpen(false);
    } catch (err) {
      setDeviceError(err instanceof Error ? err.message : 'Could not switch camera.');
    }
  }

  const [chatOpen, setChatOpen] = useState(false);
  // Who the next chat message is for: '' is everyone, otherwise a peerId. Kept
  // outside the panel, which unmounts when chat closes: a person chosen for
  // one message must still be chosen when chat opens again, or the next
  // message meant for them goes to everyone. The caller keeps it, because
  // this screen is unmounted too while everyone else is away; without a
  // caller it lasts as long as this screen.
  const [ownTo, setOwnTo] = useState('');
  const chatTo = roomTo ?? ownTo;
  const setChatTo = onChatTo ?? setOwnTo;
  // The numbers this page gave people under To: a number is never handed to
  // another person when someone leaves or reconnects. The caller keeps
  // them, because this screen is unmounted while everyone else is away;
  // without a caller they last as long as this screen.
  const [ownNumbers] = useState(() => new Map<string, number>());
  const chatNumbers = roomNumbers ?? ownNumbers;
  // People are numbered as they are listed, not as each one first writes.
  useEffect(() => numberPeers(remotePeers, chatNumbers), [remotePeers, chatNumbers]);
  // Hand focus back to the Chat button, as the device menus do for theirs. A
  // tick later, because on phones the control bar is hidden until chat closes.
  function closeChat() {
    setChatOpen(false);
    setTimeout(() => document.querySelector<HTMLElement>('button[aria-label^="Chat"]')?.focus());
  }
  // The summary is a column beside the stage, so the host still sees the
  // guests between takes. It shares that side with chat (never both, so the
  // stage isn't squeezed) and opens again at the end of every take, unless
  // chat is open: closing chat there threw away whatever was being typed.
  const [summaryOpen, setSummaryOpen] = useState(true);
  useEffect(() => {
    if (phase !== 'done' || !summary) return;
    // chatOpen is read, not a dependency: this runs when a take ends, never
    // because chat closed.
    setSummaryOpen(!chatOpen);
  }, [phase, summary]);
  const showSummary = phase === 'done' && !!summary && summaryOpen;
  function openChat(open: boolean) {
    setChatOpen(open);
    if (open) setSummaryOpen(false);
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
    // The control bar is hidden while chat covers the screen.
    if (chatOpen) openChat(false);
    setMicMenuOpen(device === 'microphone');
    setCamMenuOpen(device === 'camera');
    setPresentMenuOpen(false);
    setRecordMenuOpen(false);
    setFocusArrow({ device });
  }
  function closeSummary() {
    setSummaryOpen(false);
    setTimeout(() => document.querySelector<HTMLElement>('button[aria-label="Show session summary"]')?.focus());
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

  const [prompterOpen, setPrompterOpen] = useState(false);
  // The host's script is offered inside the teleprompter. While that is
  // closed its button carries the dot, as Chat's does for an unread message.
  const scriptWaiting = incomingScript !== null && !prompterOpen;
  // The host's rundown strip, above the control bar.
  const [rundownOpen, setRundownOpen] = useState(false);
  const [ownBoard, setOwnBoard] = useState<MediaBoard | null>(null);
  const board = roomBoard ?? ownBoard;
  const setBoard = onBoard ?? setOwnBoard;
  const [boardOpen, setBoardOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  // Hand focus back to the People button, as closing chat does for its own.
  function closePeople() {
    setPeopleOpen(false);
    setTimeout(() => document.querySelector<HTMLElement>('button[aria-label="People"]')?.focus());
  }
  // Made mid-take: that take's recorder keeps the track it has (a running
  // MediaRecorder can't swap tracks). Its pads reach the file only where the
  // board could mix them into that track, and only while the mic is on. Only
  // that take: the next one starts with the board already in the mix.
  const [boardMidTake, setBoardMidTake] = useState(false);
  useEffect(() => {
    if (phase !== 'recording') setBoardMidTake(false);
  }, [phase]);
  // 'M' marks the moment. Ignored while typing so it can't fire from chat or
  // the teleprompter editor.
  useEffect(() => {
    if (phase !== 'recording') return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'm' && e.key !== 'M') return;
      // The single keys can be switched off; the choice is asked as the key arrives.
      if (!singleKeysOn()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      onMark('');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [phase, onMark]);
  // N opens a field for a marker with a typed note; it closes with the take.
  const [noteOpen, setNoteOpen] = useMarkerNote(phase === 'recording');
  // The two marker buttons name their keys only while those keys work.
  const singleKeys = useSingleKeys();
  // Hand focus back to the note button, as closing chat does for its own.
  function closeNote() {
    setNoteOpen(false);
    setTimeout(() => document.querySelector<HTMLElement>('button[aria-label^="Mark with a note"]')?.focus());
  }

  useProblemAlert({
    active: phase === 'recording' || phase === 'finalizing',
    message: recordingError,
  });

  const [spotlight, setSpotlight] = useState<'local' | 'remote'>('remote');

  const peerFallback = role === 'host' ? 'Guest' : 'Host';
  const isHost = role === 'host';
  const waitingCount = roomAccess?.waiting.length ?? 0;
  const hostName = (remotePeers.find((p) => p.role === 'host')?.name ?? '').trim().split(/\s+/)[0] || null;
  // A rundown is stepped through during a take, so it is offered only where
  // one can be started: to a host who can record.
  const hasRundown = isHost && canRecord;
  // Name tags truncate, so the one warning a host must not miss gets a line of its own.
  const unrecordable = isHost
    ? remotePeers
        .filter((p) => !p.notRecorded && capabilities[p.peerId]?.mp4 === false)
        .map((p) => p.name ?? 'A guest')
    : [];
  // Said to everyone, on a line of its own like the warning above: name tags truncate.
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

  const { local, remote, others, otherScreens, screenLabel, stagePeers, raisedNames, volumes, onVolume, turnedDown } =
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
      handRaised,
      reactions,
      remoteStream,
      remotePeers,
      peerName,
      peerPresence,
      capabilities,
      incomingVideoOff,
      remoteScreens,
      remoteScreenStream,
      localScreenStream,
      presentingRearCamera,
    });
  const [levelsOpen, setLevelsOpen] = useState(false);
  // Pop out: one other person's picture in the browser's floating window, to
  // sit just under the webcam. `popped` is the stream that floats, or null.
  const [popped, setPopped] = usePopOut(
    // With incoming video stopped there is no picture to float.
    incomingVideoOff ? [] : stagePeers.map((p) => p.stream),
    () => setDeviceError('Could not open the pop-out window. Try again once you can see them.')
  );

  const summaryFiles = summary?.fileList ?? [];
  const fileCount = summaryFiles.length;
  const savedWithWarnings = !!summary?.warnings.length;

  const downloadNames = downloadNamesFor({
    room: slug,
    take: takes[takes.length - 1]?.take,
    localName,
    role,
  });

  // "Record another take" has to record, and newTake only resets the refs, so the button presses Record too.
  const canRecordNext = isHost && canRecord;
  const { confirm, dialog } = useConfirm();
  // One press of Record at a time: the dialog hands the focus back to Record before the picker is up.
  const askingRef = useRef(false);
  const handleRecord = async () => {
    if (askingRef.current) return;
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
    onNewTake();
    void handleRecord();
  };

  // Pause is End & save by another name: the take is closed and saved, every
  // guest is stopped, and what follows is a new take. Only the words on this
  // page differ, so a host can tell a break from the end. Dropped when a take
  // records, not in the Record press: a take can start without that press,
  // and the word must not outlive the break.
  const [paused, setPaused] = useState(false);
  // The summary this page held when Pause was pressed. A save that fails
  // leaves it in place, and the word must not show over that.
  const summaryAtPause = useRef(summary);
  useEffect(() => {
    if (phase === 'recording') setPaused(false);
  }, [phase]);
  const handlePause = () => {
    summaryAtPause.current = summary;
    setPaused(true);
    onEnd();
  };

  const toastPlace = prompterOpen ? 'top-3 sm:top-auto sm:bottom-3' : 'top-3';
  // 44px to tap on a phone, and underlined so they aren't told apart by colour alone.
  const guestLink = 'inline-flex min-h-11 items-center text-[#8ab4f8] underline underline-offset-2 sm:min-h-0';

  const finalizingCopy = !isHost
    ? 'Sending your last few seconds to the host. Keep this tab open.'
    : finalizingGuests?.length
      ? `Saving — getting the last few seconds from ${finalizingGuests.join(', ')}. Keep this tab open.`
      : 'Saving your files. Keep this tab open.';

  const popupEl = popup ? (
    // z-30: above the phone summary sheet, which hides the bar and its badge.
    <div className="absolute bottom-11 left-4 z-30 max-w-[calc(100%-9.5rem)] sm:bottom-14 sm:left-5 sm:max-w-sm">
      <button
        type="button"
        onClick={() => {
          openChat(true);
          setPopup(null);
        }}
        className="w-full rounded-xl bg-[#202124]/95 p-3 text-left shadow-2xl ring-1 ring-white/10 backdrop-blur transition hover:bg-[#2d2f34] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
      >
        <span className="block text-xs font-medium text-white/70">
          {popup.privateDetail ? <PrivateMark detail={popup.privateDetail} /> : <PublicMark />}
          <bdi>{popup.sender}</bdi>
        </span>
        <span className="block text-sm text-white/95 wrap-anywhere">{popup.text}</span>
      </button>
    </div>
  ) : null;

  return (
    <div
      className="theme-dark relative flex h-[100dvh] flex-col overflow-hidden bg-[#202124] text-white [color-scheme:dark]"
      style={look?.accent ? ({ '--om-tag-bar': `3px solid ${ACCENT_HEX[look.accent]}` } as React.CSSProperties) : undefined}
    >
      <StatusBar
        role={role}
        slug={slug}
        phase={phase}
        roomRecording={roomRecording}
        canRecord={canRecord}
        companion={companion}
        // Why there is no Record button, when that is just how the room works (a guest or producer).
        hint={!canRecord && recordUnavailableReason && phase === 'in-call' && !recordBlocked ? recordUnavailableReason : null}
        take={take}
        afterTake={afterTake}
        peopleCount={1 + remotePeers.filter((p) => !p.companion).length}
        markerCount={markerCount}
        unprotectedRecording={unprotectedRecording}
        readTrackHealth={readTrackHealth}
        spoken={[
          // Said from the bar, a live region that is always mounted: many screen readers skip one inserted with its text.
          ...(phase === 'finalizing' ? [finalizingCopy] : []),
          // A present-only device has no teleprompter to take it into.
          ...(incomingScript !== null && !companion ? ['The host sent a script. Use it or ignore it in the teleprompter.'] : []),
          // A mark on a tile is silent, so the names are said here.
          ...(raisedNames.length > 0 ? [`Hand raised: ${raisedNames.join(', ')}`] : []),
        ]}
        invite={
          isHost &&
          phase === 'in-call' && (
            <>
              {/* 44px tall for touch; the negative margin keeps the bar from growing when a take starts. */}
              <button
                type="button"
                onClick={copyInvite}
                className="-my-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm text-fg-2 transition-colors hover:bg-hover hover:text-fg"
              >
                <Icon name={inviteCopy.state === 'copied' ? 'check' : 'copy'} size={16} />
                {inviteCopy.state === 'copied'
                  ? 'Link copied'
                  : inviteCopy.state === 'failed'
                    ? 'Couldn’t copy — use the address bar'
                    : 'Copy invite link'}
              </button>
              <RoleLinks className="-my-2 -ml-2" menuClassName="left-4 top-full min-[861px]:left-14" />
            </>
          )
        }
        // The host's downloads live in the summary; here is only the verdict. A guest has no summary, so its backups stay here.
        verdict={
          phase === 'done' &&
          !roomRecording && (
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            {/* Only where the take is closed and saved. Over a save that did not
                finish, or a recorder that still runs, the word would be false. */}
            {paused && summary && summary !== summaryAtPause.current && (
              <span className="font-medium text-white">Paused. Continue starts a new take.</span>
            )}
            {isHost && summary ? (
              <span className={savedWithWarnings ? 'text-[#fdd663]' : 'text-[#81c995]'}>
                {`${savedWithWarnings ? 'Saved with warnings' : 'Saved'} — ${fileCount} file${fileCount === 1 ? '' : 's'} in your recording folder.`}
              </span>
            ) : isHost ? (
              // No summary means the finalize threw; the banner says why.
              <span className="text-[#fdd663]">Saving didn’t finish.</span>
            ) : drained ? (
              <span className="text-[#81c995]">Sent to the host.</span>
            ) : backupQueued ? (
              // Not all of it arrived while the take ran. The backup that
              // holds all of it has its own rows below, which say where it is.
              <span className="text-[#fdd663]">
                Your backup of this take holds all of it and was offered to the host.
              </span>
            ) : (
              // The drain hit its cap or the sender gave up: the host's copy may
              // be short, and only this guest's backup has the rest.
              <span className="text-[#fdd663]">
                {`Some of your recording may not have reached the host${backupUrl ? (backupInMemory ? ' — download your backup.' : ' — rejoin and press Send to host on your backup, or download it.') : '.'}`}
              </span>
            )}
            {!(isHost && summary) && backupUrl && (
              <a href={backupUrl} download={downloadNames.backup} className={guestLink}>
                Download your backup
              </a>
            )}
            {!(isHost && summary) && wavBackupUrl && (
              <a href={wavBackupUrl} download={downloadNames.wav} className={guestLink}>
                Download your WAV backup
              </a>
            )}
          </span>
          )
        }
      />

      {/* Real capture problems live up here, in the flow, so they never cover
          the Recording pill, a name tag or the PiP. */}
      {unrecordable.length > 0 && (
        <p className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]">
          {unrecordable.join(', ')} won’t be recorded — their browser can’t record MP4.
        </p>
      )}
      {(notRecorded || notRecordedNames.length > 0) && (
        <p
          role="status"
          className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-white/80"
        >
          {notRecorded && (
            <span className="text-base">
              {hostName ? <bdi>{hostName}</bdi> : 'The host'} set you as not recorded. Your camera, microphone, screen and
              chat are left out.
            </span>
          )}
          {notRecorded && notRecordedNames.length > 0 && ' '}
          {notRecordedNames.length > 0 &&
            `${notRecordedNames.join(', ')} ${notRecordedNames.length === 1 ? 'is' : 'are'} not being recorded.`}
        </p>
      )}
      {hostMuted && (
        <p
          role="status"
          className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]"
        >
          {phase === 'recording'
            ? 'The host muted your microphone. Your recording has no sound until you turn it back on.'
            : 'The host muted your microphone. Turn it back on when you want to speak.'}
        </p>
      )}
      {!canRecord && recordUnavailableReason && phase === 'in-call' && recordBlocked && (
        <p className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]">
          {recordUnavailableReason}
        </p>
      )}
      {backgroundNote && (
        <div
          role="status"
          className="mb-1 flex max-w-[92vw] items-center gap-2 self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]"
        >
          <span>{backgroundNote}</span>
          <button
            type="button"
            onClick={dismissBackgroundNote}
            className="rounded-full px-2 py-0.5 text-xs text-white/80 transition-colors hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
          >
            Dismiss
          </button>
        </div>
      )}
      {batteryNote && (
        <p
          role="status"
          className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]"
        >
          {batteryNote}
        </p>
      )}
      {resumeOffer && (
        <div role="status" aria-busy={recoveryBusy} className="mb-1 flex max-w-[92vw] flex-wrap items-center justify-center gap-x-2 gap-y-1 self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]">
          <span>Recording was interrupted. This browser still has the take.</span>
          {resumeOffer.canResume && (
            <button
              type="button"
              onClick={onResumeRecording}
              disabled={recoveryBusy}
              className="inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-xs font-medium text-white ring-1 ring-white/30 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8] disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-7"
            >
              Resume recording
            </button>
          )}
          <button
            type="button"
            onClick={onSaveRecording}
            disabled={recoveryBusy}
            className={`${guestLink} disabled:cursor-not-allowed disabled:opacity-50`}
          >
            Save what was recorded
          </button>
        </div>
      )}
      {takeNotice && (
        <p role="status" className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]">
          {takeNotice}
        </p>
      )}
      {micNote && (
        <div className="mb-1 flex max-w-[92vw] items-center gap-2 self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]">
          <span role="alert">{MIC_WARNING_TEXT[micNote]}</span>
          <button
            type="button"
            aria-label="Dismiss microphone warning"
            onClick={() => setMicDismissed((d) => [...d, micNote])}
            className="rounded-full px-2 py-0.5 text-xs text-white/80 transition-colors hover:bg-white/10 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8]"
          >
            Dismiss
          </button>
        </div>
      )}
      {(overloaded || lowPower) && (
        <div
          role="status"
          className="mb-1 flex max-w-[92vw] flex-wrap items-center justify-center gap-x-2 gap-y-1 self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-[#fdd663]"
        >
          <span>
            {!lowPower
              ? 'This device is struggling to keep up, so the recording may skip. Close other apps and tabs.'
              : overloaded
                ? 'Low-power mode is on, but this device is still struggling. Turn your camera off to protect the audio, and pick a lower quality before you join next time.'
                : 'Low-power mode is on: the others see you in lower quality. Your recording is unchanged.'}
          </span>
          <button
            type="button"
            onClick={() => onSetLowPower?.(!lowPower)}
            className="inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-xs font-medium text-white ring-1 ring-white/30 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8] sm:min-h-7"
          >
            {lowPower ? 'Turn off low-power mode' : 'Turn on low-power mode'}
          </button>
        </div>
      )}
      {incomingVideoOff && (
        <div
          role="status"
          className="mb-1 flex max-w-[92vw] flex-wrap items-center justify-center gap-x-2 gap-y-1 self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-white/80"
        >
          <span>Incoming video is off. You still hear everyone, and the recording is not affected.</span>
          <button
            type="button"
            onClick={() => onSetIncomingVideoOff?.(false)}
            className="inline-flex min-h-11 shrink-0 items-center rounded-full px-3 text-xs font-medium text-white ring-1 ring-white/30 transition-colors hover:bg-white/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#8ab4f8] sm:min-h-7"
          >
            Show video
          </button>
        </div>
      )}

      {sendLater && sendLaterOffered && (
        <p
          role="status"
          className="mb-1 max-w-[92vw] self-center rounded-2xl bg-black/40 px-3 py-1 text-center text-xs text-white/80"
        >
          Your recording stays on this device during a take and goes to the host after it. Keep
          this tab open until the host has saved it. You can turn this off between takes.
        </p>
      )}

      {/* Recording failures render HERE, inside the call, rather than switching
          the app to an error screen. Unmounting this component would take the
          "End & save" button with it, and that button is the only thing that
          commits the file to disk. */}
      {recordingError &&
        !(
          phase === 'done' &&
          (recordingError === 'The other person disconnected. Press End & save to keep this recording.' ||
            recordingError.includes('keep this recording'))
        ) && (
          <div
            role="alert"
            className="relative z-50 mx-5 mb-1 rounded-md border border-[#f28b82]/40 bg-[#f28b82]/10 px-4 py-2.5 text-sm text-[#f6aea9]"
          >
            {recordingError}
          </div>
        )}

      {deviceError && (
        <div
          role="alert"
          className="relative z-50 mx-5 mb-1 rounded-md border border-[#f28b82]/40 bg-[#f28b82]/10 px-4 py-2.5 text-sm text-[#f6aea9]"
        >
          {deviceError}
        </div>
      )}

      {/* Body: stage column (stage/summary, then the control bar) + optional
          chat. The bar lives in the stage column so it is centred under the
          stage, not under the chat column beside it. `relative` here is what
          the mobile chat sheet fills, so it never covers the status bar and its
          Recording pill. */}
      <div className="relative flex min-h-0 flex-1">
        <div data-testid="stage-column" className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <main data-testid="stage-main" className="relative min-h-0 flex-1">
            {/* Before the notices in the page, so the recording notice is drawn
                over the field and never hidden by it. On a phone it leaves the
                screen with the control bar, whose button opened it. */}
            {noteOpen && (
              <MarkerNote
                onMark={onMark}
                onClose={closeNote}
                className={`${toastPlace} ${chatOpen ? 'hidden sm:flex' : 'flex'}`}
              />
            )}
            {/* Before the tray, so a message that arrives as a take starts never covers the recording notice. */}
            {popupEl}
            <NoticeTray covered={chatOpen || showSummary}>
              {helpAsk && phase !== 'finalizing' && (
                <HelpAsk
                  ask={helpAsk}
                  recording={phase === 'recording'}
                  onRestart={() => onRestartConnection?.()}
                  onChoose={() => chooseDevice(helpAsk === 'camera' ? 'camera' : 'microphone')}
                  onDismiss={() => onDismissHelpAsk?.()}
                />
              )}
              <BackupNotice
                role={role}
                transfers={backupTransfers ?? []}
                takeActive={isTakeActive}
                onAccept={onAcceptBackups}
                onDecline={onDeclineBackups}
                onDismiss={onDismissBackup}
                onStop={onStopBackup}
              />
              <FileNotice
                role={role}
                transfers={backupTransfers ?? []}
                takeActive={isTakeActive}
                onAccept={onAcceptFiles}
                onDecline={onDeclineFiles}
                onDismiss={onDismissBackup}
                onStop={onStopBackup}
              />
              <KnockNotice role={role} waiting={roomAccess?.waiting ?? []} onAdmit={onAdmit} heard={heardKnocks} />
              <RecordingNotice
                recording={roomRecording}
                role={role}
                companion={companion}
                notRecorded={notRecorded}
                cannotRecord={role === 'guest' && recordBlocked}
                sendLater={sendLater && sendLaterOffered}
                hostName={hostName}
                folderName={folderName}
              />
            </NoticeTray>
            {/* An open teleprompter has its controls in the top band, so on desktop these two go to the bottom centre. */}
            <RecordingCountdown endsAt={countdownEndsAt} className={toastPlace} />
            {/* Saving takes up to ~45 s while the last seconds arrive. Leave is
                off until it finishes, so this says why and what to do. */}
            {phase === 'finalizing' && (
              <div aria-hidden className={`pointer-events-none absolute inset-x-0 z-30 flex justify-center px-4 ${toastPlace}`}>
                {/* rounded-3xl, not -full: a pill on one line, and a soft card
                    rather than a squashed stadium when it wraps on a phone. */}
                <div className="flex max-w-md items-center gap-3 rounded-3xl bg-[#3c4043] px-5 py-2.5 text-sm font-medium text-white shadow-2xl">
                  <span
                    aria-hidden
                    className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-white/30 border-t-white motion-reduce:animate-none"
                  />
                  {finalizingCopy}
                </div>
              </div>
            )}
            <Stage
              companion={companion}
              local={local}
              remote={remote}
              others={others}
              remoteScreen={remoteScreenStream}
              otherScreens={otherScreens}
              localScreen={localScreenStream}
              localPresenting={screenSharing}
              screenLabel={screenLabel}
              spotlight={spotlight}
              onSwapSpotlight={() => setSpotlight((s) => (s === 'remote' ? 'local' : 'remote'))}
              onStopPresenting={() => onToggleScreen()}
              onShowVideo={incomingVideoOff ? () => onSetIncomingVideoOff?.(false) : undefined}
            />
            {/* Under the notices (z-30) and over the tiles. Only a value the page
                accepted as a logo reaches here, and it is only ever an image source. */}
            {look?.logo && (
              <img
                src={look.logo}
                alt=""
                className="pointer-events-none absolute left-3 top-3 z-10 h-8 w-auto max-w-24 object-contain sm:h-10"
              />
            )}
            {prompterOpen && (
              <Teleprompter
                slug={slug}
                onClose={() => setPrompterOpen(false)}
                incoming={incomingScript}
                onIncomingDone={onDismissScript}
                onSend={isHost ? onSendScript : undefined}
              />
            )}
            {boardOpen && (
              <MediaBoardPanel
                board={board}
                midTake={boardMidTake && !board?.recordsInRunningTake}
                micOffInTake={boardMidTake && !!board?.recordsInRunningTake && !micOn}
                onFire={(name) => onMark(name)}
                onClose={() => setBoardOpen(false)}
              />
            )}
            {peopleOpen && isHost && onMutePeer && (remotePeers.length > 0 || roomAccess) && (
              <PeoplePanel
                people={remotePeers}
                recording={takeActive || Boolean(resumeOffer)}
                onMute={onMutePeer}
                onAsk={onAskPeer}
                onRemove={onRemovePeer}
                onClose={closePeople}
              >
                {roomAccess && onRoomAccess && <RoomAccess access={roomAccess} onChange={onRoomAccess} />}
              </PeoplePanel>
            )}
          </main>

          <ControlBar
            covered={chatOpen || showSummary}
            strips={{
              levels: levelsOpen ? { peers: stagePeers, volumes, onVolume } : null,
              cameraSettings:
                cameraSettingsOpen && cameraTrack
                  ? { track: cameraTrack, key: currentCamId, onClose: () => setCameraSettingsOpen(false) }
                  : null,
              slides,
              rundown: hasRundown ? { slug, open: rundownOpen, recording: phase === 'recording', onMark } : null,
            }}
            devices={{
              role,
              companion,
              phase,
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
              },
              camera: {
                camOn,
                setCamOn,
                onToggleCam,
                noCamera,
                camArrowRef,
                menu: camMenu,
                incomingVideoOff,
                onSetIncomingVideoOff,
                sendLater,
                sendLaterOffered,
                onSetSendLater,
                phone,
                stagePeers,
                popped,
                setPopped,
                offersCameraSettings,
                setCameraSettingsOpen,
                showFallbackNotice,
                hasFacingMode,
                currentFacingMode,
                handleSwitchCamera,
                videoInputs,
                currentCamId,
              },
              present: { screenSharing, screenShareSupported, onToggleScreen, menu: presentMenu },
            }}
            panels={{
              chat: { open: chatOpen, unread, onToggle: () => openChat(!chatOpen) },
              people:
                isHost && onMutePeer && (remotePeers.length > 0 || roomAccess)
                  ? {
                      open: peopleOpen,
                      waiting: waitingCount,
                      onToggle: () => {
                        setPeopleOpen((o) => !o);
                        setBoardOpen(false);
                      },
                    }
                  : null,
              summary:
                phase === 'done' && summary
                  ? {
                      open: summaryOpen,
                      onToggle: () => {
                        setSummaryOpen(!summaryOpen);
                        if (!summaryOpen) setChatOpen(false);
                      },
                    }
                  : null,
            }}
            more={{
              role,
              companion,
              levels: { levelsOpen, setLevelsOpen, turnedDown },
              prompter: { prompterOpen, setPrompterOpen, scriptWaiting },
              board: { boardOpen, setBoardOpen, board, setBoard, onOpenMediaBoard, setBoardMidTake, phase, setPeopleOpen },
              rundown: { hasRundown, rundownOpen, setRundownOpen },
              hand: { handRaised, onSetHandRaised, onReact },
            }}
            record={{
              phase,
              canRecord,
              canRecordNext,
              paused,
              recoveryBusy,
              countdownEndsAt,
              recordNextTake,
              handleRecord,
              onSetPeerRecorded,
              roomRecording,
              resumeOffer,
              choosable,
              menu: recordMenu,
              singleKeys,
              markerCount,
              onMark,
              noteOpen,
              setNoteOpen,
              isHost,
              handlePause,
              onEnd,
              recordingError,
            }}
            leave={{ phase, onLeave }}
          />
        </div>

        {/* Chat: full sheet on mobile (covers the stage, not the status bar),
            a card beside the stage on desktop, top level with the stage tile
            and bottom level with the control bar. On mobile the control bar
            hides while chat is open (above), so the chat input and the bar
            never collide. */}
        {chatOpen && (
          <div
            data-testid="chat-column"
            className="absolute inset-0 z-20 sm:static sm:z-0 sm:w-80 sm:shrink-0 sm:pb-5 sm:pr-2 sm:pt-2"
          >
            <ChatPanel
              messages={messages}
              recipients={chatRecipients}
              to={chatTo}
              onTo={setChatTo}
              numbers={chatNumbers}
              onSend={onSendChat}
              onClose={closeChat}
              onSendFile={onSendFile}
            />
          </div>
        )}

        {/* The summary sits where chat does, as the same card: a sheet over the
            stage on a phone, a column beside it on desktop. */}
        {showSummary && (
          <aside
            data-testid="summary-column"
            aria-label="Session summary"
            className="absolute inset-0 z-20 sm:static sm:z-0 sm:w-80 sm:shrink-0 sm:pb-5 sm:pr-2 sm:pt-2 lg:w-[26rem]"
          >
            <div className="h-full overflow-y-auto bg-[#202124] px-4 py-5 [scrollbar-color:rgb(255_255_255/0.25)_transparent] [scrollbar-width:thin] sm:rounded-2xl sm:bg-[#2a2b2e] sm:px-5">
              <SessionSummary
                files={summaryFiles}
                markers={summary.markers}
                warnings={summary.warnings}
                integrity={summary.integrity}
                alignment={summary.alignment}
                commands={summary.commands}
                syncReportUrl={syncReportUrl}
                chaptersUrl={chaptersUrl}
                backupUrl={backupUrl}
                wavBackupUrl={wavBackupUrl}
                downloadNames={downloadNames}
                takes={takes}
                sidecarsSaved={sidecarsSaved ?? false}
                onNewTake={recordNextTake}
                {...(paused ? { nextTakeLabel: 'Continue recording' } : {})}
                onDiscardTake={onDiscardTake}
                onClose={closeSummary}
              />
            </div>
          </aside>
        )}
      </div>
      {dialog}
    </div>
  );
}
