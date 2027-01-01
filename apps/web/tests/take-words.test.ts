import { describe, expect, it } from 'vitest';
import { buildSyncReport, type FileCheck, type SyncReportInput } from '@/lib/sync-report';
import type { BackupTransfer } from '@/hooks/backup-return';
import { copyAdded, takeCheck, takeOf, takeWords, type TakeCheck } from '@/lib/take-words';
import { takeEntry } from './helpers/call-stage';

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

  it('names the host’s own file that the folder refused a piece of', () => {
    const check = takeCheck(report({ 'host.mp4': { bytes: 1249, refused: true } }), true);
    expect(check).toEqual({ files: 4, verdict: 'attention', trouble: [{ who: null, own: true, kind: 'video', endedEarly: false }] });
    expect(words(check)).toEqual({
      line: 'Take 4 needs attention',
      title: 'Take 4 saved · your own recording is incomplete',
      row: 'Your video incomplete',
    });
  });

  it.each([
    ['Sam Rivera', 'Sam Rivera’s call audio copy is incomplete', 'Sam’s call audio copy incomplete'],
    [undefined, 'a guest’s call audio copy is incomplete', 'A guest’s call audio copy incomplete'],
  ])('does not call the recording of %s incomplete when it is only the copy of the call', (name, title, row) => {
    const check = takeCheck(
      report({ 'call1_r.m4a': { bytes: 10, refused: true } }, { callCopies: [{ file: 'call1_r.m4a', offsetMs: 0, name }] }),
      false
    );
    expect(words(check)).toMatchObject({ title: `Take 4 saved · ${title}`, row });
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

describe('the copies that guests send back', () => {
  const START = 1_700_000_000_000;
  const MINUTE = 60_000;
  const one = takeEntry({ take: 1, startedAt: START - 10 * MINUTE, durationMs: MINUTE });
  const nameOf = (at: number, prefix = '', ext = 'mp4') => `openmeet-backup-${prefix}${at}-abc-defg-hij.${ext}`;
  const cut = (who: string | null, kind: TakeCheck['trouble'][number]['kind'], own = false) => ({ who, own, kind, endedEarly: true });
  const bad = (...trouble: TakeCheck['trouble']) =>
    takeEntry({ take: 4, startedAt: START, durationMs: MINUTE, verdict: 'attention', trouble });
  const copy = (over: Partial<BackupTransfer> = {}): BackupTransfer => ({
    id: nameOf(START + 200),
    kind: 'camera',
    size: 6,
    status: 'saved',
    percent: 100,
    from: 'Sam Rivera',
    ...over,
  });
  const wav = (over: Partial<BackupTransfer> = {}) =>
    copy({ id: nameOf(START + 210, 'audio-', 'wav'), kind: 'audio', ...over });

  it.each([
    ['as the take starts', START, 4],
    ['5 s before it, by a clock that is behind', START - 5000, 4],
    ['5 s after it', START + MINUTE + 5000, 4],
    ['more than 5 s before it', START - 5001, null],
    ['more than 5 s after it', START + MINUTE + 5001, null],
    ['during an earlier take', START - 10 * MINUTE + 500, 1],
    ['by a clock that is 10 minutes ahead', START + 10 * MINUTE, null],
  ])('are of the take that ran when they start %s', (_when, at, take) => {
    expect(takeOf(nameOf(at), [one, bad()])?.take ?? null).toBe(take);
  });

  it('are of no take when two could fit, when they were recorded alone, or without a backup’s name', () => {
    const next = takeEntry({ take: 5, startedAt: START + MINUTE + 4000 });
    expect(takeOf(nameOf(START + MINUTE + 4100), [bad(), next])).toBeNull();
    expect(takeOf(nameOf(START, 'solo-'), [bad()])).toBeNull();
    expect(takeOf('file-1', [bad()])).toBeNull();
  });

  it('stand in for a take when every file that is wrong has one', () => {
    const t = bad(cut('Sam Rivera', 'video'), cut('Sam Rivera', 'audio'), cut('Ana', 'audio-only'), cut('Ana', 'screen'));
    const ana = [copy({ from: 'Ana', id: nameOf(START + 1) }), copy({ from: 'Ana', kind: 'screen', id: nameOf(START + 2, 'screen-') })];
    expect(copyAdded(t, [copy(), wav(), ...ana], [one, t])).toEqual(['Sam Rivera', 'Ana']);
  });

  it('stand in by the latest send of each: one that failed and was saved when it was sent again counts', () => {
    const t = bad(cut('Sam Rivera', 'video'));
    expect(copyAdded(t, [copy({ status: 'failed' }), copy()], [one, t])).toEqual(['Sam Rivera']);
    expect(copyAdded(t, [copy(), copy({ status: 'failed' })], [one, t])).toEqual([]);
  });

  const video = [cut('Sam Rivera', 'video')];
  // One of the two arrived whole, and nothing says which.
  const twoScreens = (second: Partial<BackupTransfer>) => [
    copy({ kind: 'screen', id: nameOf(START + 1, 'screen-') }),
    copy({ kind: 'screen', id: nameOf(START + 2, 'screen-'), ...second }),
  ];
  const oneScreen = [cut('Sam Rivera', 'screen')];
  it('stand in for a cut screen once both screens of that guest are saved', () => {
    const t = bad(...oneScreen);
    expect(copyAdded(t, twoScreens({}), [one, t])).toEqual(['Sam Rivera']);
  });

  it.each<[string, TakeCheck['trouble'], BackupTransfer[]]>([
    ['one of two files is saved', [...video, cut('Sam Rivera', 'audio')], [copy(), wav({ status: 'active' })]],
    ['two files of one kind have one copy', [...video, ...video], [copy()]],
    ['the clock of its sender is 10 minutes off', video, [copy({ id: nameOf(START + 10 * MINUTE) })]],
    ['it is somebody else’s', video, [copy({ from: 'Ana' })]],
    ['it is of another take', video, [copy({ id: nameOf(one.startedAt) })]],
    ['the host’s own file is wrong too', [...video, cut(null, 'video', true)], [copy()]],
    ['something is missing that has no file', [...video, cut(null, null)], [copy()]],
    ['nobody knows whose file it is', [cut(null, 'video')], [copy({ from: 'Guest' })]],
    ['the copy of the call is wrong', [cut('Sam Rivera', 'call')], [copy()]],
    ['only the disk was full', [], [copy()]],
    ['the other of two screens is on its way', oneScreen, twoScreens({ status: 'active' })],
    ['the other of two screens failed', oneScreen, twoScreens({ status: 'failed' })],
    ['the other of two screens stopped part-way', oneScreen, twoScreens({ status: 'stalled' })],
  ])('stand in for nothing when %s', (_when, trouble, transfers) => {
    const t = bad(...trouble);
    expect(copyAdded(t, transfers, [one, t])).toEqual([]);
  });

  it('make the line good, and leave what was wrong in the title and the row', () => {
    const check = bad(...video);
    expect(takeWords(check, ['Sam Rivera'])).toEqual({
      line: 'Take 4 saved · Sam’s copy added',
      title: 'Take 4 saved · Sam Rivera’s recording stopped early · Sam’s copy added',
      row: 'Sam’s video cut short · Sam’s copy added',
    });
    expect(takeWords(check, ['Sam Rivera', 'Ana']).line).toBe('Take 4 saved · Sam’s and Ana’s copies added');
    expect(takeWords(check, ['Sam Rivera', 'Sam Lee']).line).toBe('Take 4 saved · Sam Rivera’s and Sam Lee’s copies added');
  });
});
