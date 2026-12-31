/** What a Present-only device that records nothing reads when it is left alone in a take. */
export const HOST_GONE = 'The host is no longer connected.';

/** What a guest who is being recorded reads while the host is gone. */
export const HOST_GONE_STILL_RECORDING =
  HOST_GONE +
  ' This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.';

/** What people read about a connection that cannot be made, by its cause. */
export const CANNOT_CONNECT = {
  relay:
    'Can’t connect to the other person. A firewall on one of your networks may be ' +
    'blocking the call — try another Wi-Fi network or a phone hotspot.',
  'no-relay':
    'Can’t connect to the other person. Your networks block a direct connection and ' +
    'this server has no relay (TURN). Try the same Wi-Fi network or a phone hotspot, ' +
    'or ask whoever runs this openMeet to set up TURN.',
  negotiation: 'Negotiation failed while connecting. Try rejoining the room.',
} as const;

/** What went wrong in a recording. Code asks this, never the sentence that people read. */
export type ProblemReason =
  | 'disconnected' | 'removed' | 'host-gone' | 'folder' | 'folder-lost' | 'disk-full' | 'save-failed' | 'send-failed'
  | 'no-crash-copy' | 'not-reaching-host' | 'no-wav' | 'send-later-refused' | 'cannot-record' | 'own-screen'
  | 'guest-screen-name' | 'guest-part' | 'own-tracks' | 'guest-failed' | 'failed';

/** Hears a recorder's warning. `who` is the person whose part it is about. */
export type OnWarn = (msg: string, reason?: ProblemReason, who?: string) => void;

/** A problem as the room's state holds it. This and `NO_PROBLEM` are the only writers of these three fields. */
export function problem(
  reason: ProblemReason,
  text: string,
  who?: string
): { recordingError: string; recordingReason: ProblemReason; recordingWho: string | null } {
  return { recordingError: text, recordingReason: reason, recordingWho: who || null };
}

export const NO_PROBLEM: { recordingError: null; recordingReason: null; recordingWho: null } = {
  recordingError: null,
  recordingReason: null,
  recordingWho: null,
};

/** True only while the take runs: once it is saved, there is nothing left to keep. */
export function asksToKeepTake(reason: ProblemReason | null): boolean {
  return reason === 'disconnected' || reason === 'removed' || reason === 'host-gone';
}

/** The host's line for screen shares a resume could not take up, or null when there is none. */
export function unrecordedScreenLine(names: readonly string[]): string | null {
  return names.length > 0
    ? `The screen share from ${names.join(', ')} is not being recorded until they stop sharing and share again.`
    : null;
}
