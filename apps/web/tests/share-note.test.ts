import { describe, expect, it } from 'vitest';
import { shareNote } from '@/lib/share-note';

type Asked = Parameters<typeof shareNote>[0];
const WHATS = ['screen', 'slides', 'other'] as const;
const guest: Asked = { what: 'screen', role: 'guest', hostName: 'Maya', recorded: true, recording: false };
const host: Asked = { ...guest, role: 'host', hostName: null };

describe('shareNote', () => {
  it.each([
    // A guest, no take running, then one that runs.
    [{ ...guest }, 'If Maya is recording, your screen is saved on Maya’s computer too.'],
    [{ ...guest, what: 'slides' }, 'If Maya is recording, your slides are saved on Maya’s computer too.'],
    [{ ...guest, what: 'other' }, 'If Maya is recording, what you’re presenting is saved on Maya’s computer too.'],
    [{ ...guest, recording: true }, 'Maya is recording. Your screen is saved on Maya’s computer.'],
    [{ ...guest, what: 'slides', recording: true }, 'Maya is recording. Your slides are saved on Maya’s computer.'],
    [{ ...guest, what: 'other', recording: true }, 'Maya is recording. What you’re presenting is saved on Maya’s computer.'],
    // A guest whose recording is sent after the take.
    [{ ...guest, later: true }, 'If Maya is recording, your screen is offered to Maya after the take.'],
    [{ ...guest, what: 'slides', later: true }, 'If Maya is recording, your slides are offered to Maya after the take.'],
    [{ ...guest, what: 'other', later: true }, 'If Maya is recording, what you’re presenting is offered to Maya after the take.'],
    [{ ...guest, recording: true, later: true }, 'Your screen is offered to Maya after the take.'],
    [{ ...guest, what: 'slides', recording: true, later: true }, 'Your slides are offered to Maya after the take.'],
    [{ ...guest, what: 'other', recording: true, later: true }, 'What you’re presenting is offered to Maya after the take.'],
    // The host has no name, or is away.
    [{ ...guest, hostName: null }, 'If the host is recording, your screen is saved on the host’s computer too.'],
    [{ ...guest, hostName: null, recording: true }, 'The host is recording. Your screen is saved on the host’s computer.'],
    [{ ...guest, hostName: null, later: true }, 'If the host is recording, your screen is offered to the host after the take.'],
    [{ ...guest, hostName: null, recording: true, later: true }, 'Your screen is offered to the host after the take.'],
    // A device that only presents.
    [{ ...guest, presentOnly: true }, 'If Maya is recording, your screen is saved on Maya’s computer too.'],
    [{ ...guest, presentOnly: true, what: 'slides' }, 'If Maya is recording, your slides are saved on Maya’s computer too.'],
    [{ ...guest, presentOnly: true, what: 'other' }, 'If Maya is recording, what you’re presenting is saved on Maya’s computer too.'],
    [{ ...guest, presentOnly: true, recording: true }, 'Your screen is recorded and saved on the host’s computer, not on a server.'],
    [{ ...guest, presentOnly: true, what: 'slides', recording: true }, 'Your slides are recorded and saved on the host’s computer, not on a server.'],
    [{ ...guest, presentOnly: true, what: 'other', recording: true }, 'What you’re presenting is recorded and saved on the host’s computer, not on a server.'],
    [{ ...guest, presentOnly: true, recording: true, later: true }, 'Your screen is offered to Maya after the take.'],
    [{ ...guest, presentOnly: true, what: 'slides', recording: true, later: true }, 'Your slides are offered to Maya after the take.'],
    [{ ...guest, presentOnly: true, what: 'other', recording: true, later: true }, 'What you’re presenting is offered to Maya after the take.'],
    [{ ...host, presentOnly: true }, 'If you’re recording, your screen is saved on this computer too.'],
    [{ ...host, presentOnly: true, recording: true }, 'You’re recording. Your screen is saved on this computer.'],
    // The host.
    [{ ...host }, 'If you’re recording, your screen is saved on this computer too.'],
    [{ ...host, what: 'slides' }, 'If you’re recording, your slides are saved on this computer too.'],
    [{ ...host, what: 'other' }, 'If you’re recording, what you’re presenting is saved on this computer too.'],
    [{ ...host, recording: true }, 'You’re recording. Your screen is saved on this computer.'],
    [{ ...host, what: 'slides', recording: true }, 'You’re recording. Your slides are saved on this computer.'],
    [{ ...host, what: 'other', recording: true }, 'You’re recording. What you’re presenting is saved on this computer.'],
  ] satisfies [Asked, string][])('%o', (asked, words) => {
    expect(shareNote(asked)).toBe(words);
  });

  const NOT_RECORDED = {
    screen: 'Your screen isn’t recorded.',
    slides: 'Your slides aren’t recorded.',
    other: 'What you’re presenting isn’t recorded.',
  };

  it('says so for everybody who is not recorded, whatever else is true', () => {
    for (const what of WHATS)
      for (const role of ['host', 'guest', 'producer', null] as const)
        for (const recording of [false, true])
          for (const later of [undefined, false, true])
            for (const presentOnly of [false, true])
              expect(shareNote({ what, role, hostName: 'Maya', recorded: false, recording, later, presentOnly })).toBe(NOT_RECORDED[what]);
  });

  it('never claims that a producer is recorded', () => {
    expect(shareNote({ ...guest, role: 'producer', recorded: true, recording: true })).toBe(NOT_RECORDED.screen);
  });
});
