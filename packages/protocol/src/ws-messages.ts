import { LOGO_MAX_PX, MAX_LOGO_LENGTH, MAX_TITLE_LENGTH } from './constants';

/**
 * `producer` is present but never recorded and never publishes media: a
 * technical operator who watches the session so the host can focus on the
 * conversation. It does not occupy a recorded seat.
 */
export type Role = 'host' | 'guest' | 'producer';
export type RecordingKind = 'camera' | 'screen';

export interface IceCandidatePayload {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export type ClientJoin = {
  type: 'join';
  displayName: string;
  userAgent: string;
  // Host proves identity by presenting its host_token in the join message.
  // Used when an httpOnly cookie can't cross origins (default *.pages.dev /
  // *.workers.dev deploy). Absent for guests.
  hostToken?: string;
  /** Join as an unrecorded observer. Takes no recorded seat. */
  producer?: boolean;
  /** Join as an unrecorded screen-share companion. Takes no recorded seat. */
  companion?: boolean;
  /** Join with the microphone only: this seat sends no camera for as long as the socket is in the room. */
  audioOnly?: boolean;
  /** Per-tab client ID so a reconnecting tab replaces its own stale socket. */
  clientId?: string;
  /**
   * What the guest typed when the room asked for a passcode. Sent only after
   * the Room's `door` message with state `passcode`, and on each join after.
   */
  passcode?: string;
};
// `to` addresses a specific peer. Omitted means 'the other one', which is
// still correct in a two-person room and keeps the 1:1 path unchanged.
export type ClientWebrtcOffer = { type: 'webrtc-offer'; sdp: string; to?: string };
export type ClientWebrtcAnswer = { type: 'webrtc-answer'; sdp: string; to?: string };
export type ClientIceCandidate = { type: 'ice-candidate'; candidate: IceCandidatePayload; to?: string };
export type ClientRecordingStarted = {
  type: 'recording-started';
  recordingId: string;
  kind: RecordingKind;
  filename: string;
};
/**
 * Kept only so an older tab's message is still a known type: the server ignores
 * it and current clients do not send it.
 */
export type ClientRecordingCompleted = {
  type: 'recording-completed';
  recordingId: string;
  lastIdx: number;
  totalBytes: number;
  sha256: string | null;
};
/**
 * Host-driven stop. Recording is one room-wide act, not a per-peer one: the
 * host owns the disk, so it owns the start and the stop. Guests wind down on
 * this signal and the host then waits for their tails over the DataChannel.
 */
export type ClientRecordingStop = { type: 'recording-stop'; recordingId: string };
/**
 * The host is about to start a take: a cue for the other screens, in
 * seconds. It starts nothing. The take begins with `recording-started`,
 * whether or not this arrived.
 */
export type ClientRecordingCountdown = { type: 'recording-countdown'; seconds: number };
/**
 * The host's teleprompter script, offered to everyone else in the room. Each
 * person takes it or leaves it; it replaces nothing by itself. `text` is at
 * most MAX_SCRIPT_LENGTH long.
 */
export type ClientScript = { type: 'script'; text: string };
/** The host's look for the room. No `accent` means the plain colour, no `logo` no logo. */
export type ClientLook = { type: 'look'; accent?: LookAccent; logo?: string };
export type ClientChat = { type: 'chat'; text: string; ts: number };
/**
 * A chat line for one person. `to` is that person's peerId. A type of its
 * own rather than a `chat` with a `to`: a Room that does not know the type
 * drops it, where it would pass a `chat` with one more field on to everyone.
 */
export type ClientPrivateMessage = { type: 'private-message'; to: string; text: string };
export type ClientPresence = {
  type: 'presence';
  micOn: boolean;
  camOn: boolean;
  screenSharing: boolean;
  /** This person has a hand raised: they are waiting to speak. Sent only while true. */
  handRaised?: boolean;
  /** The sender's own title, shown under their name. Absent when they gave none. */
  title?: string;
};
/**
 * A quick reaction, drawn for a moment on its sender's tile. A code, not a
 * picture: each page draws its own, and the Room drops anything not on this
 * list. It is relayed and never kept, and no recording holds it.
 */
export const REACTIONS = ['thumbs-up', 'clap', 'laugh', 'heart'] as const;
export type Reaction = (typeof REACTIONS)[number];

export function isReaction(v: unknown): v is Reaction {
  return (REACTIONS as readonly unknown[]).includes(v);
}

/**
 * The accent colour a host picks for the room's name tags. A code, never CSS:
 * each page draws its own colour for it, and the Room drops anything not on
 * this list.
 */
export const LOOK_ACCENTS = ['blue', 'red', 'green', 'yellow', 'purple', 'pink'] as const;
export type LookAccent = (typeof LOOK_ACCENTS)[number];

export function isLookAccent(v: unknown): v is LookAccent {
  return (LOOK_ACCENTS as readonly unknown[]).includes(v);
}

const LOGO_PREFIX = 'data:image/png;base64,';
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const PNG_SIGNATURE_AND_IHDR = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52];

/**
 * Whether `v` is a logo to draw: a PNG as `data:` text, no longer than
 * MAX_LOGO_LENGTH, whose own header says it is at most LOGO_MAX_PX wide and
 * high. The header is what keeps a few kilobytes from decoding into a picture
 * of a gigabyte in every tab. Used by the Room and by the page, because the
 * field is another participant's. Never throws.
 */
export function isLogo(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > MAX_LOGO_LENGTH || !v.startsWith(LOGO_PREFIX)) return false;
  const data = v.slice(LOGO_PREFIX.length);
  // 32 characters are the first 24 bytes: the signature, the IHDR chunk header, width and height.
  if (data.length < 32 || !BASE64.test(data)) return false;
  const bytes = Uint8Array.from(atob(data.slice(0, 32)), (c) => c.charCodeAt(0));
  if (bytes.length !== 24 || !PNG_SIGNATURE_AND_IHDR.every((b, i) => bytes[i] === b)) return false;
  const view = new DataView(bytes.buffer);
  const [width, height] = [view.getUint32(16), view.getUint32(20)];
  return width >= 1 && width <= LOGO_MAX_PX && height >= 1 && height <= LOGO_MAX_PX;
}

/**
 * A person's title as text to show, or '' when `v` is not one: not a string,
 * without a visible character, or longer than MAX_TITLE_LENGTH once cleaned.
 * Each run of control characters and line or paragraph separators becomes one
 * space, so a title is one line, and the ends are trimmed. A text that holds
 * only control, format and space characters (a zero-width space, a
 * right-to-left override) draws nothing and is not a title. Format characters
 * inside a title that has visible ones are kept, as some scripts and emoji
 * need them. Used by the Room and by the page, because the field is another
 * participant's.
 */
export function titleFrom(v: unknown): string {
  if (typeof v !== 'string') return '';
  const t = v.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').trim();
  if (/^[\p{Cc}\p{Cf}\p{Z}]*$/u.test(t)) return '';
  return t.length <= MAX_TITLE_LENGTH ? t : '';
}

export type ClientReaction = { type: 'reaction'; reaction: Reaction };
/**
 * Chapter marker dropped during a recording.
 *
 * `label` is optional; the HOST stamps the position on receipt rather than
 * carrying a timestamp. Markers are second-granularity by nature, so the ~10-50ms
 * of relay latency is irrelevant — and stamping host-side avoids needing a live
 * clock offset for a peer whose clock may be arbitrarily wrong.
 */
export type ClientMarker = { type: 'marker'; label: string };
export type ClientLeave = { type: 'leave'; reason: string };
export type ClientPing = { type: 'ping' };
/**
 * Sent by every non-producer peer right after `role-assigned`, and again on
 * each `peer-joined` so a late joiner learns it too. Lets the host see BEFORE
 * pressing Record which participants won't be captured, and why, instead of
 * finding out at playback.
 */
/**
 * Why a browser records less than desktop Chromium. A code, not copy: the host
 * renders its own text, and the Room drops anything not on this list.
 */
export const BROWSER_NOTES = ['safari', 'ios', 'android', 'mobile'] as const;
export type BrowserNote = (typeof BROWSER_NOTES)[number];

/**
 * How a person said, in the lobby, that they hear the call. A code, not copy.
 * `speakers-ec` is speakers with the browser's echo cancellation on for that
 * person's own microphone, so their recorded audio is processed. Someone who
 * did not say has no code at all.
 */
export const LISTENING_CHOICES = ['headphones', 'speakers', 'speakers-ec'] as const;
export type Listening = (typeof LISTENING_CHOICES)[number];

export function isListening(v: unknown): v is Listening {
  return (LISTENING_CHOICES as readonly unknown[]).includes(v);
}

export type ClientRecordingCapability = {
  type: 'recording-capability';
  mp4: boolean;
  wav: boolean;
  note?: BrowserNote;
  /** How the sender said they hear the call; absent when they did not say. */
  listening?: Listening;
};

/**
 * The host chooses whether one guest is recorded in the takes that follow.
 * Acted on only from the host, and never while a take is running.
 */
export type ClientPeerRecorded = { type: 'peer-recorded'; peerId: string; recorded: boolean };

/**
 * The host asks for one person's microphone to be turned off. Passed on only
 * from the host, to that person alone, whose own page carries it out and can
 * turn the microphone back on. Nobody's microphone is turned on this way.
 */
export type ClientPeerMute = { type: 'peer-mute'; peerId: string };

/**
 * What a host can ask one person to do. A code, not copy. `reconnect` is a
 * full restart of that person's connection to the room. `microphone` and
 * `camera` ask them to switch that device: the code names no device, so the
 * choice stays with the person on their own screen.
 */
export const HELP_ASKS = ['reconnect', 'microphone', 'camera'] as const;
export type HelpAsk = (typeof HELP_ASKS)[number];

export function isHelpAsk(v: unknown): v is HelpAsk {
  return (HELP_ASKS as readonly unknown[]).includes(v);
}

/**
 * The host asks one person to do something about their own connection.
 * Passed on only from the host, to that person alone, whose own page asks
 * them and acts only on their answer.
 */
export type ClientPeerHelp = { type: 'peer-help'; peerId: string; ask: HelpAsk };

/**
 * The host removes one person from the room. Acted on only from the host:
 * the Room closes that socket with WS_CLOSE_REMOVED, tells everyone else
 * with `peer-left`, and refuses the same tab until the session ends.
 */
export type ClientPeerRemove = { type: 'peer-remove'; peerId: string };

/**
 * The host locks or unlocks the room, or turns the waiting room on or off.
 * Acted on only from the host, and each field only when it is exactly a
 * boolean. While locked, the Room refuses any join from a tab it did not seat
 * in this session, with WS_CLOSE_NOT_ADMITTED. Locking closes nobody. With the
 * waiting room on, such a join is held until the host answers it with
 * ClientAdmit; turning it off lets in everyone who waits.
 *
 * A string `passcode` of MIN_PASSCODE_LENGTH to MAX_PASSCODE_LENGTH units sets
 * the passcode a guest gives before it joins; `null` removes it. Any other
 * value is ignored. Setting or removing one closes nobody.
 */
export type ClientRoomAccess = {
  type: 'room-access';
  locked?: boolean;
  waitingRoom?: boolean;
  passcode?: string | null;
};

/**
 * The host answers one waiting person. Acted on only from the host, with a
 * `peerId` that names a waiting socket and a boolean `admit`: true seats it as
 * if it had just joined, false closes it with WS_CLOSE_NOT_ADMITTED.
 */
export type ClientAdmit = { type: 'admit'; peerId: string; admit: boolean };

export type ClientMessage =
  | ClientJoin
  | ClientWebrtcOffer
  | ClientWebrtcAnswer
  | ClientIceCandidate
  | ClientRecordingStarted
  | ClientRecordingCompleted
  | ClientRecordingStop
  | ClientRecordingCountdown
  | ClientScript
  | ClientLook
  | ClientChat
  | ClientPrivateMessage
  | ClientPresence
  | ClientReaction
  | ClientMarker
  | ClientLeave
  | ClientPing
  | ClientRecordingCapability
  | ClientPeerMute
  | ClientPeerHelp
  | ClientPeerRemove
  | ClientPeerRecorded
  | ClientRoomAccess
  | ClientAdmit;

export interface PeerInfo {
  peerId: string;
  role: Role;
  displayName: string | null;
  ordinal: number;
  companion?: boolean;
  /**
   * The host set this guest as not recorded, so it is left out of the takes
   * that follow. Present only when true: absent means recorded, which is also
   * what a client deployed around this Worker reads.
   */
  notRecorded?: boolean;
  /**
   * The Room admitted this seat as microphone only, so no camera picture is
   * received from it. Present only when true, and never on a producer or a
   * companion.
   */
  audioOnly?: boolean;
}

export type ServerRoleAssigned = {
  type: 'role-assigned';
  role: Role;
  peerCount: number;
  /** This connection's own id. Every relayed message is addressed by these. */
  peerId: string;
  /**
   * Join-order position, and the basis for perfect-negotiation politeness
   * (https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Perfect_negotiation):
   * for any PAIR, the lower ordinal is impolite. That is a total
   * order, so every pair gets exactly one impolite side no matter how many
   * peers are in the room.
   *
   * Deliberately NOT derived from `role`. Politeness is a negotiation concern;
   * role is an authorization concern. Deriving one from the other deadlocks the
   * handshake whenever role assignment degrades — e.g. everyone opens the
   * invite link directly, so nobody holds the host token and ALL peers are
   * assigned 'guest'. Two polite peers each accept the other's colliding offer,
   * each roll back their own, and each discard the answer that comes back, so
   * no offer/answer pair completes and ICE sits in 'checking' forever.
   */
  ordinal: number;
  /** Everyone already in the room, so a late joiner can connect to all of them. */
  peers: PeerInfo[];
  /**
   * A recording is already running. Someone who rejoins mid-session — a crashed
   * tab, a dropped laptop — would otherwise never see the `recording-started`
   * broadcast that went out before they arrived, and would sit in the call
   * neither recorded nor told they were being recorded.
   *
   * Optional for wire compatibility: a client deployed ahead of the Worker (or
   * behind it) sees `undefined`, which degrades to "not recording" — the
   * pre-existing behaviour — rather than throwing.
   */
  recording?: boolean;
  /** Last take the host announced and whether the host ended it. Optional for wire compatibility. */
  take?: { id: string; ended: boolean };
  /**
   * This connection: the host set this guest as not recorded. It is delivered
   * on a reconnect or a reload too, because the choice is remembered by the
   * tab's client id rather than by the peer id this socket was minted with.
   * Present only when true, and optional for wire compatibility like
   * `recording` above.
   */
  notRecorded?: boolean;
};
export type ServerPeerJoined = {
  type: 'peer-joined';
  role: Role;
  displayName: string;
  userAgent: string;
  peerId: string;
  ordinal: number;
  companion?: boolean;
  /** The host has this guest set as not recorded. Present only when true. */
  notRecorded?: boolean;
  /** The Room admitted this seat as microphone only. Present only when true. */
  audioOnly?: boolean;
};
export type ServerMarker = {
  type: 'marker';
  label: string;
  from: Role;
  fromPeerId?: string;
  fromName?: string;
};
export type ServerPeerLeft = {
  type: 'peer-left';
  role: Role;
  reason: string;
  peerId: string;
  /**
   * The last host dropped out of a running take, so the Room no longer counts
   * the call as recorded. Present only when true. No stop: a guest that is
   * recording goes on, so that the host can resume the take.
   */
  recordingEnded?: true;
};
export type ServerWebrtcOffer = { type: 'webrtc-offer'; sdp: string; from: Role; fromPeerId: string };
export type ServerWebrtcAnswer = { type: 'webrtc-answer'; sdp: string; from: Role; fromPeerId: string };
export type ServerIceCandidate = {
  type: 'ice-candidate';
  candidate: IceCandidatePayload;
  from: Role;
  fromPeerId: string;
};
export type ServerChat = {
  type: 'chat';
  text: string;
  ts: number;
  from: Role;
  fromPeerId?: string;
  fromName?: string;
};
/**
 * A ClientPrivateMessage as the Room hands it to the one peer it named, and
 * to no other. Stamped like a chat line. It carries no `to`: whoever
 * receives it is the person it was for.
 */
export type ServerPrivateMessage = {
  type: 'private-message';
  text: string;
  from: Role;
  fromPeerId: string;
  fromName?: string;
};
export type ServerPresence = {
  type: 'presence';
  micOn: boolean;
  camOn: boolean;
  screenSharing: boolean;
  /** The sender has a hand raised. The Room passes it on only when it is exactly true. */
  handRaised?: boolean;
  /** The sender's title. The Room passes it on only when `titleFrom` accepts it. */
  title?: string;
  from: Role;
  fromPeerId?: string;
  fromName?: string;
};
/** Relay of ClientReaction, stamped like presence. Never kept. */
export type ServerReaction = { type: 'reaction'; reaction: Reaction; from: Role; fromPeerId: string };
/**
 * Relayed so every peer learns the room is being recorded — consent notice for
 * guests, and the trigger that starts their own capture. The `recordingId` is
 * the HOST's; guests have no database row; each mints its own id, used as the
 * channel key.
 */
export type ServerRecordingStarted = {
  type: 'recording-started';
  recordingId: string;
  from: Role;
};
export type ServerRecordingStop = { type: 'recording-stop'; recordingId: string; from: Role };
/**
 * The host's ClientRecordingCountdown, passed on to everyone else in the
 * room. Only the host's is passed on, so it carries no `from`.
 */
export type ServerRecordingCountdown = { type: 'recording-countdown'; seconds: number };
/**
 * The host's ClientScript, passed on to everyone else in the room. Only the
 * host's is passed on, so it carries no `from`.
 */
export type ServerScript = { type: 'script'; text: string };
/**
 * The host's ClientLook, passed on to everyone else in the room. Only the
 * host's is passed on, so it carries no `from`.
 */
export type ServerLook = { type: 'look'; accent?: LookAccent; logo?: string };
export type ServerRecordingAck = {
  type: 'recording-ack';
  recordingId: string;
  uptoOffset: number;
  uptoIdx: number;
};
export type ServerRoomClosed = { type: 'room-closed'; reason: string };
export type ServerPong = { type: 'pong' };
export type ServerError = { type: 'error'; code: string; message: string };
/** Relay of ClientRecordingCapability, stamped like the other relay types. Never persisted. */
export type ServerRecordingCapability = {
  type: 'recording-capability';
  mp4: boolean;
  wav: boolean;
  note?: BrowserNote;
  /** How the sender said they hear the call; absent when they did not say. */
  listening?: Listening;
  from: Role;
  fromPeerId: string;
};

/**
 * The Room's own answer to a host's ClientPeerRecorded, sent to every peer
 * in the room, the host included. Not a relay: it carries no `from`.
 */
export type ServerPeerRecorded = { type: 'peer-recorded'; peerId: string; recorded: boolean };

/**
 * A host's ClientPeerMute, handed to the one person it names. It carries
 * nothing: only the host's is passed on, and whoever receives it is the
 * person meant.
 */
export type ServerPeerMute = { type: 'peer-mute' };

/** A person held at the door of a room with a waiting room, as its hosts are told. */
export type WaitingPerson = {
  peerId: string;
  displayName: string;
  role: 'guest' | 'producer';
  companion?: boolean;
};

/**
 * Whether the room is locked, whether its waiting room is on, and who waits
 * (at most eight, in the order they arrived), sent to every host in the room:
 * right after its `role-assigned`, and again after each change. Guests are
 * never told. `passcode` says whether one is set, never what it is.
 */
export type ServerRoomAccess = {
  type: 'room-access';
  locked: boolean;
  waitingRoom: boolean;
  passcode: boolean;
  waiting: WaitingPerson[];
};

/**
 * Sent to a person who is not in the room yet. State `waiting`: its join was
 * received and the host has not answered; it is followed by `role-assigned` or
 * by a close. State `passcode`: the room asks for a passcode, and `wrong` is
 * true when the join carried one that is not right; the socket stays open for
 * another `join`.
 */
export type ServerDoor = { type: 'door'; state: 'waiting' } | { type: 'door'; state: 'passcode'; wrong?: boolean };

/**
 * A host's ClientPeerHelp, handed to the one person it names. It carries only
 * the ask: whoever receives it is the person meant.
 */
export type ServerPeerHelp = { type: 'peer-help'; ask: HelpAsk };

export type ServerMessage =
  | ServerRoleAssigned
  | ServerPeerJoined
  | ServerPeerLeft
  | ServerWebrtcOffer
  | ServerWebrtcAnswer
  | ServerIceCandidate
  | ServerChat
  | ServerPrivateMessage
  | ServerPresence
  | ServerReaction
  | ServerMarker
  | ServerRecordingStarted
  | ServerRecordingStop
  | ServerRecordingCountdown
  | ServerScript
  | ServerLook
  | ServerRecordingAck
  | ServerRoomClosed
  | ServerPong
  | ServerError
  | ServerRecordingCapability
  | ServerPeerMute
  | ServerPeerHelp
  | ServerPeerRecorded
  | ServerRoomAccess
  | ServerDoor;

const CLIENT_TYPES = new Set<ClientMessage['type']>([
  'join',
  'webrtc-offer',
  'webrtc-answer',
  'ice-candidate',
  'recording-started',
  'recording-completed',
  'recording-stop',
  'recording-countdown',
  'script',
  'look',
  'chat',
  'private-message',
  'presence',
  'reaction',
  'marker',
  'leave',
  'ping',
  'recording-capability',
  'peer-mute',
  'peer-help',
  'peer-remove',
  'peer-recorded',
  'room-access',
  'admit',
]);

const SERVER_TYPES = new Set<ServerMessage['type']>([
  'role-assigned',
  'peer-joined',
  'peer-left',
  'webrtc-offer',
  'webrtc-answer',
  'ice-candidate',
  'chat',
  'private-message',
  'presence',
  'reaction',
  'marker',
  'recording-started',
  'recording-stop',
  'recording-countdown',
  'script',
  'look',
  'recording-ack',
  'room-closed',
  'pong',
  'error',
  'recording-capability',
  'peer-mute',
  'peer-help',
  'peer-recorded',
  'room-access',
  'door',
]);

export function isClientMessage(v: unknown): v is ClientMessage {
  if (typeof v !== 'object' || v === null) return false;
  const t = (v as { type?: unknown }).type;
  return typeof t === 'string' && CLIENT_TYPES.has(t as ClientMessage['type']);
}

export function isServerMessage(v: unknown): v is ServerMessage {
  if (typeof v !== 'object' || v === null) return false;
  const t = (v as { type?: unknown }).type;
  return typeof t === 'string' && SERVER_TYPES.has(t as ServerMessage['type']);
}
