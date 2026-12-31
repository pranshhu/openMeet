import type { Role } from '@openmeet/protocol';

const SUBJECTS = { screen: 'your screen is', slides: 'your slides are', other: 'what you’re presenting is' };
const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * Whether what this person shares is saved, and where. Every sentence is a promise about privacy, so
 * nothing else says it.
 *  - `what`: a computer's screen, a deck, or a photo, a video or the rear camera ('other').
 *  - `recorded`: this person's share goes into a take.
 *  - `recording`: a take runs and has this share.
 *  - `later`: this guest sends the recording after the take.
 *  - `presentOnly`: this device joined only to share a screen.
 */
export function shareNote(o: {
  what: 'screen' | 'slides' | 'other';
  role: Role | null;
  hostName: string | null;
  recorded: boolean;
  recording: boolean;
  later?: boolean | undefined;
  presentOnly?: boolean | undefined;
}): string {
  const share = SUBJECTS[o.what];
  // "is" and "are" both take it: isn’t, aren’t.
  if (!o.recorded || o.role === 'producer') return `${capital(share)}n’t recorded.`;
  if (o.role === 'host') {
    return o.recording
      ? `You’re recording. ${capital(share)} saved on this computer.`
      : `If you’re recording, ${share} saved on this computer too.`;
  }
  const host = o.hostName ?? 'the host';
  if (o.later) {
    const offered = `${share} offered to ${host} after the take.`;
    return o.recording ? capital(offered) : `If ${host} is recording, ${offered}`;
  }
  if (o.presentOnly && o.recording) return `${capital(share)} recorded and saved on the host’s computer, not on a server.`;
  return o.recording
    ? `${o.hostName ?? 'The host'} is recording. ${capital(share)} saved on ${host}’s computer.`
    : `If ${host} is recording, ${share} saved on ${host}’s computer too.`;
}
