import { describe, it, expect } from 'vitest';
import { problemOf } from '@/hooks/useRoom';
import {
  asksToKeepTake,
  EARLIER_SCREEN_NOT_SAVED,
  problemWords,
  HOST_GONE,
  HOST_GONE_STILL_RECORDING,
  NO_NAME_FOR_SCREEN,
  NO_PROBLEM,
  problem,
  SCREEN_NOT_SAVED,
  unrecordedScreenLine,
  type ProblemReason,
} from '@/lib/problem';

/** Every reason, with whether it asks to keep the take. A new one does not compile until it is listed. */
const REASONS: Record<ProblemReason, boolean> = {
  disconnected: true,
  removed: true,
  'host-gone': true,
  folder: false,
  'folder-lost': false,
  'disk-full': false,
  'save-failed': false,
  'send-failed': false,
  'no-crash-copy': false,
  'not-reaching-host': false,
  'no-wav': false,
  'send-later-refused': false,
  'cannot-record': false,
  'own-screen': false,
  'screen-not-reaching': false,
  'guest-screen-name': false,
  'guest-part': false,
  'own-tracks': false,
  'guest-failed': false,
  failed: false,
};

describe('a problem', () => {
  it('has its sentence, its reason and whose part it is about', () => {
    expect(problem('guest-part', 'A file is missing.', 'Sam')).toEqual({
      recordingError: 'A file is missing.',
      recordingReason: 'guest-part',
      recordingWho: 'Sam',
      recordingFolder: null,
    });
  });

  it.each([undefined, ''])('is about nobody when the name is %j', (who) => {
    expect(problem('failed', 'It failed.', who).recordingWho).toBeNull();
  });

  it('that is over leaves none of the four behind', () => {
    expect({ ...problem('save-failed', 'Gone.', 'Sam', 'Podcast'), ...NO_PROBLEM }).toEqual({
      recordingError: null,
      recordingReason: null,
      recordingWho: null,
      recordingFolder: null,
    });
  });
});

describe('asksToKeepTake', () => {
  it.each(Object.entries(REASONS) as [ProblemReason, boolean][])('%s: %s', (reason, asks) => {
    expect(asksToKeepTake(reason)).toBe(asks);
  });

  it('says no when there is no problem', () => {
    expect(asksToKeepTake(null)).toBe(false);
  });
});

describe('problemWords', () => {
  const p = { raw: 'As before.', role: 'host' as const, recording: true, who: null, hostName: null, folderName: 'Podcast', safeCopy: true };
  type Case = Partial<Parameters<typeof problemWords>[0]> & { reason: ProblemReason };

  it.each<[ProblemReason, 'host' | 'guest']>([
    ['folder', 'host'],
    ['no-crash-copy', 'host'],
    ['no-wav', 'host'],
    ['cannot-record', 'host'],
    ['no-wav', 'guest'],
    ['no-crash-copy', 'guest'],
    ['send-later-refused', 'guest'],
  ])('keeps the sentence of %s for a %s', (reason, role) => {
    expect(problemWords({ ...p, role, reason })).toEqual({ title: 'As before.' });
  });

  it.each<ProblemReason>([
    'disk-full', 'folder-lost', 'save-failed', 'host-gone', 'disconnected', 'own-tracks', 'own-screen',
    'guest-part', 'guest-screen-name', 'guest-failed', 'failed',
  ])('never shows the raw reason of %s, and names nothing it does not know', (reason) => {
    const { title, text } = problemWords({ ...p, reason, folderName: null });
    expect(`${title} ${text}`).not.toMatch(/As before|null|Podcast/);
  });

  describe('to a guest', () => {
    const maya = { ...p, role: 'guest' as const, hostName: 'Maya', folderName: null };
    const STAYS = 'A safety copy stays in this browser.';
    const ONLY_HERE = 'Keep this tab open: your copy is only here.';
    const NOT_RECORDED = 'Your screen isn’t being recorded';

    it.each<[string, Case, string, string, string]>([
      [
        'disconnected',
        { reason: 'disconnected' },
        'You were disconnected from the room',
        `Save your recording now. ${STAYS}`,
        `Save your recording now. ${ONLY_HERE}`,
      ],
      [
        'removed',
        { reason: 'removed' },
        'The host removed you from this call',
        `Save what you’ve recorded so far. ${STAYS}`,
        `Save what you’ve recorded so far. ${ONLY_HERE}`,
      ],
      [
        'send-failed',
        { reason: 'send-failed', recording: false },
        'Part of your recording may not have reached Maya',
        'Your safety copy is kept in this browser. Download it, or send it next time you open the room.',
        'Your safety copy is only in this tab. Download it before you close the tab.',
      ],
      [
        'not-reaching-host',
        { reason: 'not-reaching-host' },
        'Your recording isn’t reaching Maya',
        'Your safety copy is kept in this browser. Keep this tab open: it is offered to Maya after the take.',
        ONLY_HERE,
      ],
      [
        'not-reaching-host, after the take',
        { reason: 'not-reaching-host', recording: false },
        'Your recording isn’t reaching Maya',
        'Your safety copy is kept in this browser.',
        ONLY_HERE,
      ],
    ])('%s: speaks of a kept copy only while there is one', (_, over, title, kept, notKept) => {
      expect(problemWords({ ...maya, ...over })).toEqual({ title, text: kept });
      expect(problemWords({ ...maya, ...over, safeCopy: false })).toEqual({ title, text: notKept });
    });

    it.each<[string, Case, string, string]>([
      [
        'a browser that cannot record',
        { reason: 'cannot-record' },
        'You’re not being recorded',
        'This browser can’t record video. Open the link in Chrome or Edge to be recorded.',
      ],
      ['a share that is not saved', { reason: 'own-screen', raw: SCREEN_NOT_SAVED }, NOT_RECORDED, 'Stop sharing, then share again.'],
      [
        'a share whose channel did not open',
        { reason: 'own-screen', raw: 'Recording failed: The screen-recording channel did not open; the screen is not being recorded.' },
        NOT_RECORDED,
        'Stop sharing, then share again.',
      ],
      [
        'a share that is over',
        { reason: 'own-screen', raw: EARLIER_SCREEN_NOT_SAVED },
        NOT_RECORDED,
        'One of your screen shares wasn’t saved in this take.',
      ],
      [
        'a share that the host takes no more of',
        { reason: 'screen-not-reaching' },
        'Your screen isn’t reaching Maya',
        'This browser still records it. Stop sharing, then share again.',
      ],
      ['anything else', { reason: 'failed' }, 'Something went wrong with your recording', 'Keep this tab open and tell Maya.'],
    ])('%s', (_, over, title, text) => {
      expect(problemWords({ ...maya, ...over })).toEqual({ title, text });
    });

    it('says "the host" without a name', () => {
      const nobody = { ...maya, hostName: null };
      expect(problemWords({ ...nobody, reason: 'failed' }).text).toBe('Keep this tab open and tell the host.');
      expect(problemWords({ ...nobody, reason: 'send-failed' }).title).toBe('Part of your recording may not have reached the host');
      expect(problemWords({ ...nobody, reason: 'screen-not-reaching' }).title).toBe('Your screen isn’t reaching the host');
      expect(problemWords({ ...nobody, reason: 'not-reaching-host' }).text).toContain('offered to the host after');
    });
  });

  describe('to the host', () => {
    const sam = { ...p, who: 'Sam Rivera' };
    const ASK_SAM = 'After the take, ask Sam to send the copy from Sam’s browser, if it kept one.';
    const ASK_THEM = 'After the take, ask them to send the copy from their browser, if it kept one.';
    const SCREEN = 'Your screen isn’t being recorded';
    const WRONG = 'Something went wrong with your recording';

    it.each<[string, Case, string, string?]>([
      [
        'disconnected',
        { reason: 'disconnected' },
        'You were disconnected from the room',
        'Your recording is still running. Press End & save to keep it.',
      ],
      ['disconnected, with no take', { reason: 'disconnected', recording: false }, 'You were disconnected from the room'],
      ['own-tracks', { reason: 'own-tracks' }, 'Your camera and microphone aren’t being recorded', 'The resume couldn’t restart them.'],
      ['failed', { reason: 'failed' }, WRONG, 'Press End & save to keep what was recorded.'],
      ['failed, with no take', { reason: 'failed', recording: false }, WRONG],
      [
        'own-screen, no free name',
        { reason: 'own-screen', raw: NO_NAME_FOR_SCREEN },
        SCREEN,
        'Podcast has too many files with the same name. End & save, then choose another folder.',
      ],
      [
        'own-screen, no free name in a folder without a name',
        { reason: 'own-screen', raw: NO_NAME_FOR_SCREEN, folderName: null },
        SCREEN,
        'The folder has too many files with the same name. End & save, then choose another folder.',
      ],
      [
        'own-screen, the share failed',
        { reason: 'own-screen', raw: SCREEN_NOT_SAVED },
        SCREEN,
        'Stop presenting, then present again to retry.',
      ],
      [
        'own-screen, the share is over',
        { reason: 'own-screen', raw: EARLIER_SCREEN_NOT_SAVED },
        SCREEN,
        'One of your screen shares wasn’t saved in this take.',
      ],
      ['guest-part', { reason: 'guest-part' }, 'Part of Sam Rivera’s recording wasn’t saved', ASK_SAM],
      [
        'guest-part, of several',
        { reason: 'guest-part', who: ['Sam Rivera', 'Ana Lee', 'Leo'] },
        'Part of Sam Rivera’s, Ana Lee’s and Leo’s recordings wasn’t saved',
        'After the take, ask them to send the copies from their browsers, if they kept one.',
      ],
      ['guest-part, of nobody known', { reason: 'guest-part', who: null }, 'Part of a guest’s recording wasn’t saved', ASK_THEM],
      [
        'guest-screen-name',
        { reason: 'guest-screen-name' },
        'Sam Rivera’s screen isn’t being saved',
        `Podcast has too many files with the same name. ${ASK_SAM}`,
      ],
      [
        'guest-screen-name, of nobody known',
        { reason: 'guest-screen-name', who: null, folderName: null },
        'A guest’s screen isn’t being saved',
        `The folder has too many files with the same name. ${ASK_THEM}`,
      ],
      [
        'guest-failed',
        { reason: 'guest-failed' },
        'Something went wrong with Sam Rivera’s recording',
        'Your own recording is not affected.',
      ],
      [
        'guest-failed, of nobody known',
        { reason: 'guest-failed', who: null },
        'Something went wrong with a guest’s recording',
        'Your own recording is not affected.',
      ],
    ])('%s', (_, over, title, text) => {
      expect(problemWords({ ...sam, ...over })).toEqual({ title, text });
    });
  });

  it('says of a host who is gone that this browser still records, only while it does', () => {
    const gone = (raw: string) => problemWords({ ...p, role: 'guest', reason: 'host-gone', raw });
    expect(gone(HOST_GONE)).toEqual({ title: 'The host is no longer connected' });
    expect(gone(HOST_GONE_STILL_RECORDING)).toEqual({
      title: 'The host is no longer connected',
      text: 'This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.',
    });
  });
});

describe('problemOf', () => {
  const named = (name: string, over: object = {}) => Object.assign(new Error('x'), { name }, over);

  it.each([
    ['DiskFullError', 'disk-full'],
    ['FolderLostError', 'folder-lost'],
    ['UnsupportedCodecError', 'cannot-record'],
    ['ConnectionTimeoutError', 'not-reaching-host'],
    ['ChannelNeverOpenedError', 'not-reaching-host'],
    ['StreamAbandonedError', 'not-reaching-host'],
    ['ShareTurnedAwayError', 'screen-not-reaching'],
    // Only a failed start says that these are about a folder.
    ['NotAllowedError', 'failed'],
    ['NotFoundError', 'failed'],
    ['GuestLimitError', 'failed'],
    ['Error', 'failed'],
  ])('reads %s as %s', (name, reason) => {
    expect(problemOf(named(name))).toBe(reason);
  });

  it.each(Object.keys(REASONS) as ProblemReason[])('takes the reason an error brings before its name: %s', (reason) => {
    expect(problemOf(named('DiskFullError', { reason }))).toBe(reason);
  });

  it.each([null, undefined, 'a text'])('says failed for %j', (e) => {
    expect(problemOf(e)).toBe('failed');
  });
});

describe('the words that move here with it', () => {
  it('stay to the letter', () => {
    expect(HOST_GONE).toBe('The host is no longer connected.');
    expect(HOST_GONE_STILL_RECORDING).toBe(
      'The host is no longer connected. This browser is still recording you, and the host can get this part if they come back. To stop recording, press Leave.'
    );
    expect(SCREEN_NOT_SAVED).toBe('Your screen isn’t being saved in this take. Stop sharing, then share again to retry.');
    expect(EARLIER_SCREEN_NOT_SAVED).toBe('One of your screen shares wasn’t saved in this take.');
    expect(NO_NAME_FOR_SCREEN).toBe('Your screen is not being recorded: the folder has no free file name left for it.');
  });
});

describe('unrecordedScreenLine', () => {
  it.each([
    [['Sam Rivera'], 'Sam Rivera’s screen isn’t being recorded', 'Ask Sam to stop sharing, then share again.'],
    [[''], 'A guest’s screen isn’t being recorded', 'Ask them to stop sharing, then share again.'],
    [['Sam Rivera', 'Ana Ortiz'], 'Screens not being recorded: Sam, Ana', 'Ask them to stop sharing, then share again.'],
    [['Sam Rivera', 'Ana Ortiz', 'Sam Lee'], 'Screens not being recorded: Sam Rivera, Ana, Sam Lee', 'Ask them to stop sharing, then share again.'],
    [['Sam Rivera', ''], 'Screens not being recorded: Sam, a guest', 'Ask them to stop sharing, then share again.'],
  ])('%j', (names, title, text) => {
    expect(unrecordedScreenLine(names)).toEqual({ title, text });
  });

  it('is nothing for nobody', () => {
    expect(unrecordedScreenLine([])).toBeNull();
  });
});
