import type { Role } from '@openmeet/protocol';

/** What a Present-only device that records nothing reads when it is left alone in a take. */
export const HOST_GONE = 'The host is no longer connected.';

/** What a guest who is being recorded reads while the host is gone. */
export const HOST_GONE_STILL_RECORDING =
  HOST_GONE +
  ' This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.';

const HOST_GONE_TEXT = HOST_GONE_STILL_RECORDING.slice(HOST_GONE.length + 1);

/** A share that starts during a take and gets no recording: the take itself goes on. */
export const SCREEN_NOT_SAVED =
  'Your screen isn’t being saved in this take. Stop sharing, then share again to retry.';

/** The host closed the channel of a share that runs: its recorder and its Backup go on. */
export const SCREEN_NOT_REACHING =
  'Your screen isn’t reaching the host. This browser still records it. Stop sharing, then share again.';

/** The same as `SCREEN_NOT_SAVED` for a share that is over: presenting again does not bring it back, so a later share does not clear this. */
export const EARLIER_SCREEN_NOT_SAVED = 'One of your screen shares wasn’t saved in this take.';

/** The same for a share of the host's own: the folder has every name taken that its file could have. */
export const NO_NAME_FOR_SCREEN = 'Your screen is not being recorded: the folder has no free file name left for it.';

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
  | 'screen-not-reaching' | 'guest-screen-name' | 'guest-part' | 'own-tracks' | 'guest-failed' | 'failed';

/** Said in amber or quietly: the take goes on, and there is nothing to run for. */
export const isQuiet = (reason: ProblemReason | null): boolean =>
  reason === 'no-crash-copy' || reason === 'no-wav' || reason === 'send-later-refused';

/** The sentence of each quiet problem that stands, whatever else went wrong. A lost crash copy has `unprotectedRecording`. */
export type QuietProblems = { 'no-wav'?: string | undefined; 'send-later-refused'?: string | undefined };

/** Whose part a problem is about: one person, or all of them when it is about files of several. */
export type ProblemWho = string | readonly string[];

/** Hears a recorder's warning. */
export type OnWarn = (msg: string, reason?: ProblemReason, who?: ProblemWho) => void;

/** A problem as the room's state holds it. This and `NO_PROBLEM` are the only writers of these four fields. */
export function problem(
  reason: ProblemReason,
  text: string,
  who?: ProblemWho,
  folder?: string
): { recordingError: string; recordingReason: ProblemReason; recordingWho: ProblemWho | null; recordingFolder: string | null } {
  return { recordingError: text, recordingReason: reason, recordingWho: who || null, recordingFolder: folder || null };
}

export const NO_PROBLEM: { recordingError: null; recordingReason: null; recordingWho: null; recordingFolder: null } = {
  recordingError: null,
  recordingReason: null,
  recordingWho: null,
  recordingFolder: null,
};

/** What a person is called in the middle of a sentence. */
export const firstName = (name: string) => name.trim().split(/\s+/)[0]!;

/** What several people are called in one sentence: two of one first name keep their full names. '' stays ''. */
export function shortNames(names: readonly string[]): string[] {
  const first = names.map(firstName);
  return names.map((name, i) => (first.indexOf(first[i]!) === first.lastIndexOf(first[i]!) ? first[i]! : name.trim()));
}

/**
 * What people read about a problem. `raw` is the sentence of its error: it is shown for a reason without words
 * of its own, and else only tells the causes of one reason apart. `recording`: a take runs, and for a full disk
 * at least one of its files has not stopped.
 */
export function problemWords(p: {
  reason: ProblemReason;
  raw: string;
  role: Role | null;
  recording: boolean;
  who: ProblemWho | null;
  hostName: string | null;
  folderName: string | null;
  /** The folder of the take whose save failed: another can be chosen since. */
  recordingFolder?: string | null | undefined;
  safeCopy: boolean;
}): { title: string; text?: string | undefined } {
  const folder = p.folderName || 'your recording folder';
  const guest = p.role === 'guest';
  const host = p.hostName || 'the host';
  const people = [p.who ?? []].flat().flatMap((name) => name.trim() || []);
  const several = people.length > 1;
  const who = people[0] ?? null;
  const sam = who ? firstName(who) : 'them';
  const askForCopy = `After the take, ask ${sam} to send the copy from ${who ? `${sam}’s` : 'their'} browser, if it kept one.`;
  const sameNames = `${p.folderName || 'The folder'} has too many files with the same name.`;
  const stays = p.safeCopy ? 'A safety copy stays in this browser.' : 'Keep this tab open: your copy is only here.';
  switch (p.reason) {
    case 'disconnected':
      return {
        title: 'You were disconnected from the room',
        text: guest
          ? `Save your recording now. ${stays}`
          : p.recording
            ? 'Your recording is still running. Press End & save to keep it.'
            : undefined,
      };
    case 'removed':
      return { title: 'The host removed you from this call', text: `Save what you’ve recorded so far. ${stays}` };
    case 'send-failed':
      return {
        title: `Part of your recording may not have reached ${host}`,
        text: p.safeCopy
          ? 'Your safety copy is kept in this browser. Download it, or send it next time you open the room.'
          : 'Your safety copy is only in this tab. Download it before you close the tab.',
      };
    case 'not-reaching-host':
      return {
        title: `Your recording isn’t reaching ${host}`,
        text: !p.safeCopy
          ? stays
          : `Your safety copy is kept in this browser.${
              p.recording ? ` Keep this tab open: it is offered to ${host} after the take.` : ''
            }`,
      };
    case 'cannot-record':
      return guest
        ? {
            title: 'You’re not being recorded',
            text: 'This browser can’t record video. Open the link in Chrome or Edge to be recorded.',
          }
        : { title: p.raw };
    case 'screen-not-reaching':
      return {
        title: `Your screen isn’t reaching ${host}`,
        text: 'This browser still records it. Stop sharing, then share again.',
      };
    case 'own-screen':
      return {
        title: 'Your screen isn’t being recorded',
        text:
          p.raw === EARLIER_SCREEN_NOT_SAVED
            ? p.raw
            : guest
              ? 'Stop sharing, then share again.'
              : p.raw === NO_NAME_FOR_SCREEN
                ? `${sameNames} End & save, then choose another folder.`
                : 'Stop presenting, then present again to retry.',
      };
    case 'own-tracks':
      return { title: 'Your camera and microphone aren’t being recorded', text: 'The resume couldn’t restart them.' };
    case 'guest-part':
      if (several) {
        return {
          title: `Part of ${new Intl.ListFormat('en-GB').format(people.map((name) => `${name}’s`))} recordings wasn’t saved`,
          text: 'After the take, ask them to send the copies from their browsers, if they kept one.',
        };
      }
      return { title: `Part of ${who ?? 'a guest'}’s recording wasn’t saved`, text: askForCopy };
    case 'guest-screen-name':
      return { title: `${who ?? 'A guest'}’s screen isn’t being saved`, text: `${sameNames} ${askForCopy}` };
    case 'guest-failed':
      return {
        title: `Something went wrong with ${who ?? 'a guest'}’s recording`,
        text: 'Your own recording is not affected.',
      };
    case 'failed':
      return {
        title: 'Something went wrong with your recording',
        text: guest
          ? `Keep this tab open and tell ${host}.`
          : p.recording
            ? 'Press End & save to keep what was recorded.'
            : undefined,
      };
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

/** The same of a guest's share: after the take there is none to share again for. */
export function asksToShareAgain(reason: ProblemReason | null): boolean {
  return reason === 'own-screen' || reason === 'screen-not-reaching';
}

/** What the host reads about screen shares a resume could not take up, or null when there is none. '' is a sharer without a name. */
export function unrecordedScreenLine(names: readonly string[]): { title: string; text: string } | null {
  const [name, ...others] = names;
  if (name === undefined) return null;
  return {
    title: others.length
      ? `Screens not being recorded: ${shortNames(names).map((n) => n || 'a guest').join(', ')}`
      : `${name.trim() || 'A guest'}’s screen isn’t being recorded`,
    text: `Ask ${(!others.length && firstName(name)) || 'them'} to stop sharing, then share again.`,
  };
}
