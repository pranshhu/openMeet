import { describe, it, expect } from 'vitest';
import { asksToKeepTake, HOST_GONE_STILL_RECORDING } from '@/lib/keep-take';

describe('asksToKeepTake', () => {
  it.each([
    'The other person disconnected. Press End & save to keep this recording.',
    'The connection to the room ended. Press End & save to keep this recording.',
    'The connection to the room ended. Press Stop and save my recording to keep this recording.',
    'The host removed you from this call. Press Stop and save my recording to keep this recording.',
    HOST_GONE_STILL_RECORDING,
  ])('knows the page’s own sentence, also with another one behind it: %s', (text) => {
    expect(asksToKeepTake(text)).toBe(true);
    expect(asksToKeepTake(`${text} Ana’s screen is not in this recording.`)).toBe(true);
  });

  it('is not misled by a guest’s name', () => {
    expect(asksToKeepTake('The folder did not open every file for keep this recording in time.')).toBe(false);
    expect(asksToKeepTake('The folder did not open every file for The connection to the room ended. Press in time.')).toBe(false);
  });

  it('says no when there is no message', () => {
    expect(asksToKeepTake(null)).toBe(false);
    expect(asksToKeepTake(undefined)).toBe(false);
  });
});
