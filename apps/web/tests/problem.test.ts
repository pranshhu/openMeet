import { describe, it, expect } from 'vitest';
import { problemOf } from '@/hooks/useRoom';
import {
  asksToKeepTake,
  HOST_GONE,
  HOST_GONE_STILL_RECORDING,
  NO_PROBLEM,
  problem,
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
    });
  });

  it.each([undefined, ''])('is about nobody when the name is %j', (who) => {
    expect(problem('failed', 'It failed.', who).recordingWho).toBeNull();
  });

  it('that is over leaves none of the three behind', () => {
    expect({ ...problem('removed', 'Gone.', 'Sam'), ...NO_PROBLEM }).toEqual({
      recordingError: null,
      recordingReason: null,
      recordingWho: null,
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

describe('problemOf', () => {
  const named = (name: string, over: object = {}) => Object.assign(new Error('x'), { name }, over);

  it.each([
    ['DiskFullError', 'disk-full'],
    ['UnsupportedCodecError', 'cannot-record'],
    ['ConnectionTimeoutError', 'not-reaching-host'],
    ['ChannelNeverOpenedError', 'not-reaching-host'],
    ['StreamAbandonedError', 'not-reaching-host'],
    ['ShareTurnedAwayError', 'own-screen'],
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
    expect(unrecordedScreenLine(['Sam', 'Ana'])).toBe(
      'The screen share from Sam, Ana is not being recorded until they stop sharing and share again.'
    );
    expect(unrecordedScreenLine([])).toBeNull();
  });
});
