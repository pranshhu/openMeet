import { describe, expect, it } from 'vitest';
import { buildSyncReport, type FileCheck, type SyncReportInput } from '@/lib/sync-report';
import { takeCheck, takeWords, type TakeCheck } from '@/lib/take-words';

const whole = { bytes: 10, received: { finalized: true, abandoned: false, sha256Sent: 'a', sha256Written: 'a' } };
const cut = { bytes: 10, received: { finalized: false, abandoned: true, sha256Written: 'a' } };
const damaged = { bytes: 10, received: { finalized: true, abandoned: false, sha256Sent: 'a', sha256Written: 'b' } };
const unverified = { bytes: 10, received: { finalized: true, abandoned: false, sha256Written: 'a' } };

const guest = (over: Partial<SyncReportInput['guests'][number]> = {}) => ({
  slot: 0,
  name: 'Sam Rivera',
  file: 'guest.mp4',
  wavFile: 'guest.wav',
  startHostMs: 1010,
  rttMs: 5,
  ...over,
});
/** The report of a take of the host and one guest, each with a camera and a WAV file; `files` replaces what is known of one. */
const report = (files: Record<string, FileCheck> = {}, over: Partial<SyncReportInput> = {}) =>
  buildSyncReport({
    recordingId: 'r',
    hostStartMs: 1000,
    hostFile: 'host.mp4',
    hostWavFile: 'host.wav',
    guests: [guest()],
    checks: new Map<string, FileCheck>(
      Object.entries({ 'host.mp4': { bytes: 10 }, 'host.wav': { bytes: 10 }, 'guest.mp4': whole, 'guest.wav': whole, ...files })
    ),
    ...over,
  }).data;
const words = (check: TakeCheck, take = 4) => takeWords({ ...check, take }, []);

describe('takeCheck', () => {
  it('is checked when every file is complete and nothing is missing', () => {
    expect(takeCheck(report(), false)).toEqual({ files: 4, verdict: 'checked', trouble: [] });
  });

  it('is saved, and never in need of attention, when files are only unverified', () => {
    const check = takeCheck(report({ 'guest.mp4': unverified }), false);
    expect(check).toEqual({ files: 4, verdict: 'saved', trouble: [] });
    expect(words(check, 2)).toEqual({ line: 'Take 2 saved', title: 'Take 2 saved', row: 'saved' });
  });

  it('names whose file is incomplete, and that it ended early when the report says so', () => {
    const input = { guests: [guest({ endedEarly: true })] };
    expect(takeCheck(report({ 'guest.wav': cut }, input), false)).toEqual({
      files: 4,
      verdict: 'attention',
      trouble: [{ who: 'Sam Rivera', own: false, kind: 'audio', endedEarly: true }],
    });
    expect(takeCheck(report({ 'guest.wav': damaged }), false).trouble[0]).toMatchObject({ endedEarly: false });
  });

  it('tells the host’s own file from one of a guest without a name, a guest’s screen and a call copy', () => {
    const data = report(
      { 'host.mp4': { bytes: 0 }, 'guest.mp4': cut, 'guest_screen_r.mp4': cut, 'host_screen_r.mp4': { bytes: 0 }, 'call1_r.m4a': { bytes: 0 } },
      {
        guests: [guest({ name: undefined })],
        screenSegments: [{ file: 'guest_screen_r.mp4', offsetMs: 0 }, { file: 'host_screen_r.mp4', offsetMs: 0 }],
        callCopies: [{ file: 'call1_r.m4a', offsetMs: 0 }],
      }
    );
    const who = Object.fromEntries(
      data.fileList.filter((f) => f.verdict?.status === 'incomplete').map((f, i) => [f.name, takeCheck(data, false).trouble[i]])
    );
    expect(Object.entries(who).filter(([, t]) => t!.own).map(([name]) => name)).toEqual(['host.mp4', 'host_screen_r.mp4']);
    expect(Object.values(who).every((t) => t!.who === null)).toBe(true);
  });

  it('calls the host’s own screen theirs though the report has their name on it, and a guest’s screen that guest’s', () => {
    const screens = (file: string, sharer: string) =>
      takeCheck(report({ [file]: { bytes: 0 } }, { screenSegments: [{ file, offsetMs: 0, sharer }] }), false);
    const own = screens('host-maya-chen_screen_r.mp4', 'Maya Chen');
    expect(own.trouble).toEqual([{ who: null, own: true, kind: 'screen', endedEarly: false }]);
    expect(words(own)).toMatchObject({
      title: 'Take 4 saved · your own recording is incomplete',
      row: 'Your screen incomplete',
    });
    expect(screens('guest-sam-rivera_screen_r.mp4', 'Sam Rivera').trouble).toEqual([
      { who: 'Sam Rivera', own: false, kind: 'screen', endedEarly: false },
    ]);
  });

  it('has no name for a guest whose name shows nothing', () => {
    const check = takeCheck(report({ 'guest.mp4': cut }, { guests: [guest({ name: '\u200B\u2060' })] }), false);
    expect(check.trouble).toEqual([{ who: null, own: false, kind: 'video', endedEarly: false }]);
    expect(words(check).title).toBe('Take 4 saved · a guest’s recording is incomplete');
  });

  it('needs attention for what has no file at all, with every file there complete', () => {
    const check = takeCheck(report({}, { withoutFile: [{ name: 'Priya', cannotRecord: false }] }), false);
    expect(check).toEqual({
      files: 4,
      verdict: 'attention',
      trouble: [{ who: null, own: false, kind: null, endedEarly: false }],
    });
    expect(words(check).title).toBe('Take 4 saved · something is missing');
    expect(words(check).row).toBe('something is missing');
  });

  it('needs attention when the host’s part from before a reload is missing beside a file that is only unverified', () => {
    const data = report({ 'guest.mp4': unverified }, { missingHostCamera: true });
    expect(data.integrity.text).not.toContain('before the reload');
    expect(takeCheck(data, false).verdict).toBe('attention');
  });

  it('needs attention after a full disk, whatever the files say', () => {
    expect(takeCheck(report(), true)).toEqual({ files: 4, verdict: 'attention', trouble: [] });
  });
});

describe('takeWords', () => {
  const sams = (kind: 'video' | 'audio', endedEarly: boolean) => ({ who: 'Sam Rivera', own: false, kind, endedEarly });
  const own = { who: null, own: true, kind: 'audio' as const, endedEarly: false };
  const nameless = { who: null, own: false, kind: 'video' as const, endedEarly: true };
  const bad = (...trouble: TakeCheck['trouble']) => words({ files: 4, verdict: 'attention', trouble });

  it.each([
    ['checked', { line: 'Take 4 saved', title: 'Take 4 saved · every file checked', row: 'checked' }],
    ['saved', { line: 'Take 4 saved', title: 'Take 4 saved', row: 'saved' }],
    ['failed', { line: 'Take 4 needs attention', title: 'Take 4 didn’t finish saving', row: 'didn’t finish saving' }],
  ] as const)('says a take is %s', (verdict, expected) => {
    expect(words({ files: 4, verdict, trouble: [] })).toEqual(expected);
  });

  it.each([
    ['one of Sam’s files ended early', [sams('audio', true)], 'Sam Rivera’s recording stopped early', 'Sam’s studio audio cut short'],
    ['one of Sam’s files is damaged', [sams('video', false)], 'Sam Rivera’s recording is incomplete', 'Sam’s video incomplete'],
    ['both of Sam’s files ended early', [sams('video', true), sams('audio', true)], 'Sam Rivera’s recording stopped early', '2 files need attention'],
    ['only one of Sam’s two ended early', [sams('video', true), sams('audio', false)], 'Sam Rivera’s recording is incomplete', '2 files need attention'],
    ['the host’s own', [own], 'your own recording is incomplete', 'Your studio audio incomplete'],
    ['Sam’s and the host’s own', [sams('video', true), sams('audio', true), own], '3 files are incomplete', '3 files need attention'],
    ['one of a guest without a name', [nameless], 'a guest’s recording stopped early', 'A guest’s video cut short'],
    ['two of guests without a name, who may be two people', [nameless, nameless], '2 files are incomplete', '2 files need attention'],
    ['something without a file', [{ ...nameless, kind: null }], 'something is missing', 'something is missing'],
  ])('names what is wrong: %s', (_case, trouble, title, row) => {
    expect(bad(...trouble)).toEqual({ line: 'Take 4 needs attention', title: `Take 4 saved · ${title}`, row });
  });
});
