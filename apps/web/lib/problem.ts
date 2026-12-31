import type { Role } from '@openmeet/protocol';

/** What a Present-only device that records nothing reads when it is left alone in a take. */
export const HOST_GONE = 'The host is no longer connected.';

/** What a guest who is being recorded reads while the host is gone. */
export const HOST_GONE_STILL_RECORDING =
  HOST_GONE +
  ' This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.';

const HOST_GONE_TEXT = HOST_GONE_STILL_RECORDING.slice(HOST_GONE.length + 1);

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

/** A problem as the room's state holds it. This and `NO_PROBLEM` are the only writers of these four fields. */
export function problem(
  reason: ProblemReason,
  text: string,
  who?: string,
  folder?: string
): { recordingError: string; recordingReason: ProblemReason; recordingWho: string | null; recordingFolder: string | null } {
  return { recordingError: text, recordingReason: reason, recordingWho: who || null, recordingFolder: folder || null };
}

export const NO_PROBLEM: { recordingError: null; recordingReason: null; recordingWho: null; recordingFolder: null } = {
  recordingError: null,
  recordingReason: null,
  recordingWho: null,
  recordingFolder: null,
};

/**
 * What people read about a problem. `raw` is the sentence of its error, and all there is to say for most
 * reasons. `recording`: a take runs, and at least one of its files has not stopped.
 */
export function problemWords(p: {
  reason: ProblemReason;
  raw: string;
  role: Role | null;
  recording: boolean;
  who: string | null;
  hostName: string | null;
  folderName: string | null;
  /** The folder of the take whose save failed: another can be chosen since. */
  recordingFolder?: string | null | undefined;
  safeCopy: boolean;
}): { title: string; text?: string | undefined } {
  const folder = p.folderName || 'your recording folder';
  switch (p.reason) {
    case 'disk-full':
      return {
        title: p.recording ? 'Disk full: some files have stopped' : 'Disk full — recording stopped',
        text: 'Free up space, then press End & save to keep what was recorded.',
      };
    case 'folder-lost':
      return {
        title: `openMeet can’t write to ${folder} any more`,
        text: 'Press End & save to keep what was recorded, then choose the folder again.',
      };
    case 'host-gone':
      return { title: HOST_GONE.slice(0, -1), text: p.raw === HOST_GONE_STILL_RECORDING ? HOST_GONE_TEXT : undefined };
    case 'save-failed':
      return { title: 'Saving stopped part-way', text: `Some files in ${p.recordingFolder ?? folder} may be incomplete.` };
    default:
      return { title: p.raw };
  }
}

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
