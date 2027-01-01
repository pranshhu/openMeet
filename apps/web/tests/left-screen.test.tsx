import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LeftScreen, leftView, type LeftView } from '@/components/LeftScreen';
import { StatusScreen } from '@/components/StatusScreen';
import type { BackupTransfer } from '@/hooks/backup-return';
import type { RoomState } from '@/hooks/useRoom';
import { buildSyncReport, unrecordedShareText } from '@/lib/sync-report';
import { takeCheck, type TakeEntry } from '@/lib/take-words';
import { axe } from './helpers/axe';
import { guestFile, takeEntry } from './helpers/call-stage';

const STARTED = 1_700_000_000_000;
const SIDECARS = { sync: 'sync_r.json', chapters: null };

const state = (over: Partial<RoomState> = {}): RoomState =>
  ({
    phase: 'left',
    role: 'guest',
    companion: false,
    localName: 'Sam Lee',
    heldInTab: false,
    backupUnsent: false,
    backupTransfers: [],
    recordedHere: false,
    takes: [],
    diskFullTakes: [],
    sidecarFiles: null,
    syncReportUrl: null,
    chaptersUrl: null,
    backupBlobUrl: null,
    wavBackupBlobUrl: null,
    backupBytes: null,
    wavBackupBytes: null,
    lastTakeBackups: [],
    earlierTakeBackups: [],
    ...over,
  }) as unknown as RoomState;

const host = (over: Partial<RoomState> = {}) => state({ role: 'host', localName: 'Maya Chen', sidecarFiles: SIDECARS, ...over });
const take = (over: Partial<TakeEntry> = {}): TakeEntry =>
  takeEntry({ take: 1, startedAt: STARTED, durationMs: 760_000, files: 4, folder: 'Podcast', ...over });
const failed = (over: Partial<TakeEntry> = {}) => take({ verdict: 'failed', files: 0, ...over });
const wrong = (over: Partial<TakeEntry['trouble'][number]> = {}): TakeEntry['trouble'][number] => ({
  who: null,
  own: false,
  kind: 'audio',
  endedEarly: false,
  ...over,
});
const OWN = wrong({ own: true });
const SAMS = wrong({ who: 'Sam Rivera', endedEarly: true });
const attention = (trouble: TakeEntry['trouble'], over: Partial<TakeEntry> = {}) => take({ verdict: 'attention', trouble, ...over });

/** What the tab holds of the last take: 4 MB of recording and 2 MB of studio audio. */
const COPY = {
  backupBlobUrl: 'blob:backup',
  backupBytes: 4_000_000,
  wavBackupBlobUrl: 'blob:wav',
  wavBackupBytes: 2_000_000,
};
const files = (tabOnly: boolean) => [
  guestFile({ url: 'blob:backup', kind: 'camera', tabOnly }),
  guestFile({ url: 'blob:wav', kind: 'wav', tabOnly }),
];
const transfer = (over: Partial<BackupTransfer> = {}): BackupTransfer => ({
  id: `openmeet-backup-audio-${STARTED + 1000}-abc-defg-hij.wav`,
  kind: 'audio',
  size: 1,
  status: 'saved',
  percent: 100,
  ...over,
});

const show = (s: RoomState, hostName: string | null = 'Maya', onDownload = vi.fn()) => ({
  onDownload,
  ...render(<LeftScreen slug="abc-defg-hij" state={s} hostName={hostName} onDownload={onDownload} />),
});
const text = () => screen.getByRole('main').textContent;
const title = () => screen.getByRole('heading', { level: 1 }).textContent;
const rows = () => screen.getAllByRole('listitem').map((li) => li.textContent);
/** Every button and link of the page in order, with its look. */
const choices = () =>
  [...document.querySelectorAll('main button, main a')].map((el) => {
    const look = el.classList.contains('bg-primary')
      ? 'primary'
      : el.classList.contains('bg-control')
        ? 'secondary'
        : el.classList.contains('underline')
          ? 'link'
          : 'ghost';
    return `${look}: ${el.textContent}`;
  });

const RISK = host({ takes: [failed()], ...COPY, heldInTab: true });
const SCREENS: [LeftView, RoomState, string | null][] = [
  ['host-saved', host({ takes: [take()], ...COPY, syncReportUrl: 'blob:sync' }), 'text-ok'],
  ['host-risk', RISK, 'text-rec'],
  ['host-tab-only', host({ takes: [take()], ...COPY, syncReportUrl: 'blob:sync', sidecarFiles: null, heldInTab: true }), 'text-warn'],
  ['guest-reached', state({ recordedHere: true, ...COPY, lastTakeBackups: files(false) }), 'text-ok'],
  ['guest-unsent', state({ recordedHere: true, backupUnsent: true, ...COPY, lastTakeBackups: files(false) }), 'text-warn'],
  ['plain', state(), null],
];

describe('leftView', () => {
  it.each(SCREENS)('%s', (view, s) => {
    expect(leftView(s)).toBe(view);
  });

  it.each<[string, RoomState, LeftView]>([
    ['a take that lacks something', host({ takes: [attention([SAMS])] }), 'host-risk'],
    ['one that failed, before a good one', host({ takes: [failed(), take({ take: 2 })] }), 'host-risk'],
    ['the same, marked as discarded', host({ takes: [failed({ discarded: true }), take({ take: 2 })] }), 'host-saved'],
    ['one that lacks something, marked as discarded', host({ takes: [attention([SAMS], { discarded: true })] }), 'host-saved'],
    [
      'one that lacks something the guest has sent since',
      host({ takes: [attention([SAMS])], backupTransfers: [transfer({ from: 'Sam Rivera' })] }),
      'host-saved',
    ],
    ['only failed takes, all marked, with a file only here', host({ takes: [failed({ discarded: true })], heldInTab: true }), 'host-tab-only'],
    ['only failed takes, all marked', host({ takes: [failed({ discarded: true })] }), 'plain'],
    ['no take', host(), 'plain'],
  ])('a host with %s', (_what, s, view) => {
    expect(leftView(s)).toBe(view);
  });

  it.each<[string, RoomState, LeftView]>([
    ['copy was still going at Leave, so it failed', state({ recordedHere: true, backupTransfers: [transfer({ status: 'failed' })] }), 'guest-unsent'],
    ['old copy did not go', state({ backupTransfers: [transfer({ status: 'failed' })] }), 'guest-unsent'],
    ['copy was saved', state({ recordedHere: true, backupTransfers: [transfer()] }), 'guest-reached'],
    ['page is a producer’s', state({ role: 'producer' }), 'plain'],
    ['page got no role', state({ role: null }), 'plain'],
  ])('somebody else whose %s', (_what, s, view) => {
    expect(leftView(s)).toBe(view);
  });
});

describe('every screen', () => {
  it.each(SCREENS)('%s: one mark in its colour, the heading in focus, nothing for axe', async (_view, s, tone) => {
    const { container } = show(s);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    const mark = container.querySelector('main svg[width="64"]');
    if (tone) expect(mark).toHaveClass(tone);
    else expect(mark).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });

  // The leave guard goes on asking about a file whose download the page did not hear of.
  it.each(SCREENS)('%s: tells the page of every download, whatever is held', (_view, s) => {
    const all = {
      ...s,
      ...COPY,
      syncReportUrl: 'blob:sync',
      chaptersUrl: 'blob:chapters',
      lastTakeBackups: [...files(false), guestFile({ url: 'blob:screen', tabOnly: false })],
      earlierTakeBackups: [guestFile({ url: 'blob:earlier', kind: 'camera', tabOnly: false })],
    };
    const { onDownload } = show(all);
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a[download]')];
    for (const a of links) {
      a.addEventListener('click', (e) => e.preventDefault());
      fireEvent.click(a);
    }
    expect(onDownload.mock.calls.flat().sort()).toEqual(
      ['blob:backup', 'blob:chapters', 'blob:earlier', 'blob:screen', 'blob:sync', 'blob:wav']
    );
  });

  it('gives StatusScreen’s other users the ring they had, and no note', () => {
    const { container } = render(
      <StatusScreen title="Gone" icon="tab">
        Words
      </StatusScreen>
    );
    expect(container.querySelector('main svg[width="24"]')!.parentElement).toHaveClass('rounded-full', 'border');
    expect(container.querySelector('main svg[width="64"]')).toBeNull();
    expect(text()).toBe('GoneWords');
  });
});

describe('a host whose recordings are saved', () => {
  it('reads where they are, how many, and what became of each take', () => {
    show(host({ takes: [take(), take({ take: 2, durationMs: 1_082_000, verdict: 'saved' })] }));
    expect(title()).toBe('Your recordings are saved');
    expect(text()).toContain('They’re in Podcast: 2 takes, 8 files.');
    expect(text()).toContain('No recording was uploaded.');
    expect(text()).toContain('Give this folder to your editor. You can close this tab.');
    expect(screen.getByRole('heading', { level: 2, name: 'Takes this session' })).toBeInTheDocument();
    expect(rows()).toEqual(['Take 1 12:40 every file checked', 'Take 2 18:02 saved']);
    expect(choices()).toEqual(['primary: Rejoin', 'ghost: Back to home']);
  });

  it('reads of one take in the singular', () => {
    show(host({ takes: [take({ files: 1 })] }));
    expect(title()).toBe('Your recording is saved');
    expect(text()).toContain('It’s in Podcast: 1 take, 1 file.');
  });

  it('reads one sentence for each folder', () => {
    show(host({ takes: [take(), take({ take: 2, folder: 'Show' }), take({ take: 3 })] }));
    expect(text()).toContain('They’re in Podcast: 2 takes, 8 files. It’s in Show: 1 take, 4 files.');
    expect(text()).toContain('Give these folders to your editor. You can close this tab.');
  });

  it('counts no failed take, also when it is marked, and strikes the words of a marked one', () => {
    show(host({ takes: [failed({ discarded: true }), take({ take: 2 })] }));
    expect(title()).toBe('Your recording is saved');
    expect(text()).toContain('It’s in Podcast: 1 take, 4 files.');
    expect(rows()).toEqual(['Take 1 12:40 didn’t finish saving discarded', 'Take 2 12:40 every file checked']);
    const struck = document.querySelectorAll('.line-through');
    expect([...struck].map((el) => el.textContent)).toEqual(['Take 1 12:40 didn’t finish saving']);
  });

  it('gets its files as small links with their sizes, under the buttons', () => {
    show(host({ takes: [take()], ...COPY, syncReportUrl: 'blob:sync' }));
    expect(choices()).toEqual([
      'primary: Rejoin',
      'ghost: Back to home',
      'link: sync.json',
      'link: Download recording (4 MB)',
      'link: Download studio audio (2 MB)',
    ]);
    expect(text()).not.toContain('exist only');
  });
});

describe('a host with a take in trouble', () => {
  const DOWNLOAD = 'Download this browser’s safety copy.';
  const REJOIN = 'Rejoin: the lobby lists this browser’s safety copies.';

  it.each<[string, Partial<RoomState>, string, string[]]>([
    ['the host’s own file', { takes: [take(), attention([OWN], { take: 2 })], ...COPY }, 'One file needs your attention',
      ['Your own studio audio for Take 2 didn’t finish saving.', DOWNLOAD, 'Everything else is in Podcast.']],
    ['the same on a full disk', { takes: [attention([OWN], { take: 2 })], diskFullTakes: [2], ...COPY }, 'One file needs your attention',
      ['Your own studio audio for Take 2 didn’t finish saving: your disk ran out of space.', 'Free up some space, then download this browser’s safety copy.']],
    ['a guest’s file, cut short', { takes: [attention([SAMS], { take: 2 })] }, 'One file needs your attention',
      ['Sam’s studio audio for Take 2 was cut short.', 'Sam’s browser may have the rest. Rejoin to receive it.', 'Everything else is in Podcast.']],
    ['a guest’s file that nobody says was cut', { takes: [attention([wrong({ who: 'Sam Rivera', kind: 'video' })])] }, 'One file needs your attention',
      ['Sam’s video for Take 1 is incomplete.']],
    ['a file of a guest without a name', { takes: [attention([wrong({ kind: 'screen' })])] }, 'One file needs your attention',
      ['A guest’s screen for Take 1 is incomplete.', 'The guest’s browser may have the rest. Rejoin to receive it.']],
    ['two files', { takes: [attention([SAMS, wrong({ who: 'Sam Rivera', kind: 'video', endedEarly: true })], { take: 2 })] }, 'Take 2 needs your attention',
      ['Sam’s studio audio for Take 2 was cut short.', 'Sam’s video for Take 2 was cut short.']],
    ['something that has no file', { takes: [attention([wrong({ kind: null }), wrong({ kind: null })])] }, 'Take 1 needs your attention',
      ['Something is missing from Take 1.']],
    ['a full disk, and no file that is short', { takes: [attention([])], diskFullTakes: [1] }, 'Take 1 needs your attention',
      ['Something is missing from Take 1: your disk ran out of space.']],
    ['a save that failed', { takes: [take(), failed({ take: 2 })], ...COPY }, 'Take 2 needs your attention',
      ['Take 2 didn’t finish saving.', DOWNLOAD, 'Your other takes are in Podcast.']],
    ['two of them', { takes: [failed(), failed({ take: 2 })], ...COPY }, '2 takes need your attention',
      ['Take 1 didn’t finish saving.', REJOIN, 'Take 2 didn’t finish saving.', DOWNLOAD]],
  ])('reads of %s', (_what, over, heading, sentences) => {
    show(host(over));
    expect(title()).toBe(heading);
    for (const s of sentences) expect(text()).toContain(s);
  });

  it('does not call a take saved that lacks a part of a shared screen, also once the sharer’s camera copy has come', () => {
    const { data } = buildSyncReport({
      recordingId: 'r',
      hostFile: 'host_r.mp4',
      hostStartMs: STARTED,
      guests: [],
      checks: new Map([['host_r.mp4', { bytes: 9 }]]),
      shareLost: [unrecordedShareText('Sam Rivera')],
    });
    show(
      host({
        takes: [take(takeCheck(data, false))],
        backupTransfers: [transfer({ id: `openmeet-backup-${STARTED + 1000}-abc-defg-hij.mp4`, kind: 'camera', from: 'Sam Rivera' })],
      })
    );
    expect(title()).toBe('Take 1 needs your attention');
    expect(text()).toContain('Something is missing from Take 1.');
    expect(rows().join()).toContain('something is missing');
  });

  it('says a thing once, and never what it does not know', () => {
    show(host({ takes: [attention([SAMS, SAMS, wrong({ kind: null }), wrong({ kind: null })])] }));
    expect(text()!.split('may have the rest').length - 1).toBe(1);
    expect(text()!.split('Something is missing').length - 1).toBe(1);
    expect(text()).not.toContain('disk');
    expect(text()).not.toContain('safety cop');
  });

  // The copy of the live call is the host's own: no guest has more of it.
  it('promises no rest of a call audio copy', () => {
    show(host({ takes: [attention([wrong({ who: 'Sam Rivera', kind: 'call' })])] }));
    expect(text()).toContain('Sam’s call audio copy for Take 1 is incomplete.');
    expect(text()).not.toContain('may have the rest');
  });

  it('never reads "saved" of a lone take that failed, nor of its files', () => {
    show(host({ takes: [failed()], diskFullTakes: [1], ...COPY, heldInTab: true }));
    expect(text()).not.toMatch(/\bsaved\b/i);
    expect(text()).not.toContain('Podcast');
    expect(text()).not.toContain('Your other takes');
    expect(rows()).toEqual(['Take 1 12:40 didn’t finish saving']);
    expect(choices()).toEqual([
      'primary: Download recording (4 MB)',
      'secondary: Download studio audio (2 MB)',
      'ghost: Rejoin',
      'ghost: Back to home',
    ]);
  });

  it('is led to the copy after a full disk that cut no file by name', () => {
    show(host({ takes: [attention([])], diskFullTakes: [1], ...COPY, heldInTab: true }));
    expect(text()).toContain('Something is missing from Take 1: your disk ran out of space.');
    expect(text()).toContain('Free up some space, then download this browser’s safety copy.');
    expect(choices()[0]).toBe('primary: Download recording (4 MB)');
  });

  it('is not sent to their own copy when a full disk cut only a guest’s file', () => {
    show(host({ takes: [attention([SAMS])], diskFullTakes: [1], ...COPY, heldInTab: true }));
    expect(text()).toContain('Sam’s studio audio for Take 1 was cut short: your disk ran out of space.');
    expect(text()).toContain('Everything else is in Podcast.');
    expect(text()).not.toContain('safety copy');
    expect(choices()[0]).not.toContain('Download recording');
  });

  it('never reads "saved" while their own file is cut, also when the guest’s copy has come', () => {
    const sent = { finalized: true, abandoned: false, sha256Sent: 'a', sha256Written: 'b' };
    const { data } = buildSyncReport({
      recordingId: 'r',
      hostStartMs: STARTED,
      hostFile: 'host_r.mp4',
      guests: [{ slot: 0, name: 'Sam Rivera', file: 'guest_r.mp4', wavFile: 'guest_r.wav', startHostMs: STARTED, rttMs: 5 }],
      checks: new Map([
        ['host_r.mp4', { bytes: 1249, refused: true }],
        ['guest_r.mp4', { bytes: 10, received: { ...sent, sha256Written: 'a' } }],
        ['guest_r.wav', { bytes: 10, received: sent }],
      ]),
    });
    const s = host({ takes: [take(takeCheck(data, true))], diskFullTakes: [1], ...COPY, heldInTab: true });
    const { rerender, onDownload } = show(s);
    const expectOwnCut = () => {
      expect(title()).toBe('Take 1 needs your attention');
      expect(text()).toContain('Your own video for Take 1 didn’t finish saving: your disk ran out of space.');
      expect(text()).toContain('Free up some space, then download this browser’s safety copy.');
      expect(text()).not.toMatch(/\bsaved\b/i);
      expect(choices()[0]).toBe('primary: Download recording (4 MB)');
    };
    expectOwnCut();
    expect(text()).toContain('Sam’s browser may have the rest. Rejoin to receive it.');
    const come = { ...s, backupTransfers: [transfer({ from: 'Sam Rivera' })] };
    expect(leftView(come)).toBe('host-risk');
    rerender(<LeftScreen slug="abc-defg-hij" state={come} hostName="Maya" onDownload={onDownload} />);
    expectOwnCut();
    expect(text()).not.toContain('Sam’s browser');
  });

  it('is never offered another take’s copy as the one of the take that failed', () => {
    show(host({ takes: [failed(), take({ take: 2 })], ...COPY }));
    expect(text()).toContain(REJOIN);
    expect(text()).not.toContain('ownload this browser');
    expect(text()).toContain('Your other takes are in Podcast.');
    expect(choices()).toEqual([
      'primary: Rejoin',
      'ghost: Back to home',
      'link: Download recording (4 MB)',
      'link: Download studio audio (2 MB)',
    ]);
  });

  /** Take 1 failed when the browser had no room for a copy of it, and Take 2 went well. */
  const ALONE = {
    takes: [failed(), take({ take: 2, startedAt: STARTED + 900_000 })],
    ...COPY,
    heldInTab: true,
    earlierTakeBackups: (['camera', 'wav', 'screen'] as const).map((kind) =>
      guestFile({ url: `blob:1-${kind}`, kind, startedAtMs: STARTED })
    ),
  };
  const ONLY_TAB = 'Your recording is only in this tab. Download it before you close it.';

  it('is led to every file of an earlier take that is only in this tab, and not to the lobby', () => {
    show(host(ALONE));
    expect(text()).toContain(`Take 1 didn’t finish saving. ${ONLY_TAB}`);
    expect(text()).not.toContain('the lobby lists');
    expect(choices()).toEqual([
      'primary: Backup video of the earlier take',
      'secondary: Backup audio (WAV) of the earlier take',
      'secondary: Backup shared screen of the earlier take',
      'link: Download recording (4 MB)',
      'link: Download studio audio (2 MB)',
      'ghost: Rejoin',
      'ghost: Back to home',
    ]);
  });

  it('is led to it also when no take came after it', () => {
    show(host({ takes: [failed()], heldInTab: true, earlierTakeBackups: ALONE.earlierTakeBackups.slice(0, 1) }));
    expect(text()).toContain(ONLY_TAB);
    expect(choices()).toEqual(['primary: Backup video of the earlier take', 'ghost: Rejoin', 'ghost: Back to home']);
  });

  it('is led to it before the copy of a last take that failed too', () => {
    show(host({ ...ALONE, takes: [failed(), failed({ take: 2, startedAt: STARTED + 900_000 })] }));
    expect(text()).toContain(ONLY_TAB);
    expect(text()).toContain(DOWNLOAD);
    expect(choices().slice(0, 4)).toEqual([
      'primary: Backup video of the earlier take',
      'secondary: Backup audio (WAV) of the earlier take',
      'secondary: Backup shared screen of the earlier take',
      'secondary: Download recording (4 MB)',
    ]);
  });

  it.each([
    ['of another take', { startedAtMs: STARTED + 1 }],
    ['whole in the browser too', { tabOnly: false }],
  ])('is sent to the lobby when the file here is %s', (_what, over) => {
    show(host({ ...ALONE, earlierTakeBackups: [{ ...ALONE.earlierTakeBackups[0]!, ...over }] }));
    expect(text()).toContain(REJOIN);
    expect(text()).not.toContain(ONLY_TAB);
    expect(choices()).toContain('link: Backup video of the earlier take');
  });

  it('is sent to the lobby for a screen that this tab does not hold', () => {
    const own = { takes: [attention([wrong({ own: true, kind: 'screen' })])], ...COPY };
    const { unmount } = show(host(own));
    expect(text()).toContain('Your own screen for Take 1 didn’t finish saving.');
    expect(text()).toContain(REJOIN);
    unmount();
    show(host({ ...own, lastTakeBackups: [guestFile({ url: 'blob:s1' })] }));
    expect(text()).toContain(DOWNLOAD);
    expect(choices()).toContain('link: Backup shared screen');
  });

  it('still gets the sync file and the chapters, with the warning only when the folder has neither', () => {
    const over = { takes: [attention([SAMS])], syncReportUrl: 'blob:sync', chaptersUrl: 'blob:chapters' };
    const { unmount } = show(host({ ...over, sidecarFiles: null, heldInTab: true }));
    expect(text()).toContain('They exist only here.sync.jsonchapters.txt');
    // The sync file is not in it.
    expect(text()).not.toContain('Everything else is in');
    unmount();
    show(host(over));
    expect(choices()).toEqual(['primary: Rejoin', 'ghost: Back to home', 'link: sync.json', 'link: chapters.txt']);
    expect(text()).not.toContain('They exist only here.');
  });
});

describe('a host whose files are only in this tab', () => {
  it.each<[string, RoomState['sidecarFiles'], string]>([
    ['nothing of the last take’s own files reached the folder', null, 'They exist only here.'],
    ['a copy was kept after trouble', SIDECARS, 'Some of these files may exist only in this tab.'],
  ])('reads it when %s', (_what, sidecarFiles, words) => {
    show(host({ takes: [take()], ...COPY, syncReportUrl: 'blob:sync', sidecarFiles, heldInTab: true }));
    expect(title()).toBe('Download your files before you close this tab');
    expect(text()).toContain(words);
    expect(text()).not.toContain('You can close this tab');
    expect(choices()).toEqual([
      'primary: Download recording (4 MB)',
      'secondary: Download studio audio (2 MB)',
      'link: sync.json',
      'ghost: Rejoin',
      'ghost: Back to home',
    ]);
  });
});

describe('a guest whose recording reached the host', () => {
  const reached = (over: Partial<RoomState> = {}) => state({ recordedHere: true, ...over });
  const STAYS = 'A safety copy stays in this browser. You need it only if Maya asks.';
  const TAB = 'A safety copy is in this tab until you close it. You need it only if Maya asks.';

  it('reads it by the host’s name, and where the copy is', () => {
    show(reached({ ...COPY, lastTakeBackups: files(false) }));
    expect(title()).toBe('Your recording reached Maya');
    expect(text()).toContain('Everything you recorded reached Maya’s computer.');
    expect(text()).toContain('You can close this tab.');
    expect(text()).toContain(STAYS);
    expect(choices()).toEqual([
      'primary: Back to home',
      'ghost: Rejoin',
      'link: Download recording (4 MB)',
      'link: Download studio audio (2 MB)',
    ]);
  });

  it('reads "the host" when no name is known', () => {
    show(reached({ ...COPY, lastTakeBackups: files(false) }), null);
    expect(title()).toBe('Your recording reached the host');
    expect(text()).toContain('reached the host’s computer.');
    expect(text()).toContain('You need it only if the host asks.');
  });

  it('is told of a copy that goes with the tab, and of none when there is none', () => {
    const { unmount } = show(reached({ ...COPY, lastTakeBackups: files(true) }));
    expect(text()).toContain(TAB);
    expect(text()).not.toContain('stays in this browser');
    unmount();
    show(reached());
    expect(text()).not.toContain('safety copy');
  });
});

describe('a guest whose recording may not have reached the host', () => {
  const IN_BROWSER = 'Your recording is in this browser. Download it now, or send it next time you open the room.';
  const IN_TAB = 'Your recording is only in this tab. Download it before you close it.';
  const SEND = 'Your recording is in this browser. Send it next time you open the room.';
  const lost = [transfer({ status: 'failed' })];

  it.each<[string, Partial<RoomState>, string]>([
    ['a copy in this browser', { recordedHere: true, backupUnsent: true, ...COPY, lastTakeBackups: files(false) }, IN_BROWSER],
    ['a copy in this tab only', { recordedHere: true, backupUnsent: true, ...COPY, lastTakeBackups: files(true), heldInTab: true }, IN_TAB],
    ['one of an earlier take only here', { recordedHere: true, backupUnsent: true, earlierTakeBackups: [guestFile({ kind: 'camera' })] }, IN_TAB],
    ['an old copy that did not go', { backupTransfers: lost }, SEND],
    ['an old copy that did not go, after a take that left none', { recordedHere: true, backupTransfers: lost }, SEND],
    ['no copy at all', { recordedHere: true, backupUnsent: true }, 'You can close this tab.'],
  ])('with %s', (_what, over, words) => {
    show(state(over));
    expect(title()).toBe('Part of your recording may not have reached Maya');
    const said = [IN_BROWSER, IN_TAB, SEND, 'You can close this tab.'].filter((line) => text()!.includes(line));
    expect(said).toEqual([words]);
  });

  it('gets the files as buttons with their sizes, the first one leading', () => {
    show(state({ recordedHere: true, backupUnsent: true, ...COPY, lastTakeBackups: files(false) }));
    expect(choices()).toEqual([
      'primary: Download recording (4 MB)',
      'secondary: Download studio audio (2 MB)',
      'ghost: Back to home',
      'ghost: Rejoin',
    ]);
    const button = screen.getByRole('link', { name: 'Download recording (4 MB)' });
    expect(button).toHaveAttribute('href', 'blob:backup');
    expect(button).toHaveAttribute('download', 'openmeet-abc-defg-hij-backup-sam-lee.mp4');
    expect(button).toHaveClass('w-full', 'min-h-12');
  });

  it('gets only the one there is', () => {
    show(state({ recordedHere: true, backupUnsent: true, wavBackupBlobUrl: 'blob:wav', wavBackupBytes: 2_000_000 }));
    expect(choices()).toEqual(['primary: Download studio audio (2 MB)', 'ghost: Back to home', 'ghost: Rejoin']);
  });

  it('gets no download when none is here, and Rejoin to send it', () => {
    show(state({ backupTransfers: lost }));
    expect(choices()).toEqual(['primary: Back to home', 'ghost: Rejoin']);
  });

  /** The camera and the WAV of the last take, which the host has. */
  const ARRIVED = files(false).map((f) => ({ ...f, notArrived: false }));
  const SMALL = ['link: Download recording (4 MB)', 'link: Download studio audio (2 MB)'];
  const said = () => [IN_BROWSER, IN_TAB, SEND, 'You can close this tab.'].filter((line) => text()!.includes(line));

  it.each<[string, Partial<RoomState>, string, string]>([
    ['a screen of the last take', { lastTakeBackups: [...ARRIVED, guestFile({ tabOnly: false })] }, IN_BROWSER, 'Backup shared screen'],
    ['a screen that is only in this tab', { lastTakeBackups: [...ARRIVED, guestFile()], heldInTab: true }, IN_TAB, 'Backup shared screen'],
    [
      'an earlier take',
      { lastTakeBackups: ARRIVED, earlierTakeBackups: [guestFile({ kind: 'camera', tabOnly: false })] },
      IN_BROWSER,
      'Backup video of the earlier take',
    ],
    [
      'an earlier take, beside a last one that is only in this tab',
      { lastTakeBackups: ARRIVED.map((f) => ({ ...f, tabOnly: true })), earlierTakeBackups: [guestFile({ kind: 'camera', tabOnly: false })] },
      IN_BROWSER,
      'Backup video of the earlier take',
    ],
  ])('is led to what is missing, not to what arrived: %s', (_what, over, words, label) => {
    show(state({ recordedHere: true, backupUnsent: true, ...COPY, ...over }));
    expect(said()).toEqual([words]);
    expect(choices()).toEqual([`primary: ${label}`, ...SMALL, 'ghost: Back to home', 'ghost: Rejoin']);
  });

  it('is asked to send an old copy, over small links to a last take that arrived', () => {
    show(state({ recordedHere: true, backupTransfers: lost, ...COPY, lastTakeBackups: ARRIVED }));
    expect(said()).toEqual([SEND]);
    expect(choices()).toEqual(['primary: Back to home', 'ghost: Rejoin', ...SMALL]);
  });

  it.each<[string, Partial<RoomState>]>([
    ['the browser kept none of it', { backupUnsent: true, lastTakeBackups: ARRIVED }],
    [
      'the host turned down a file here that had arrived',
      {
        backupTransfers: lost,
        lastTakeBackups: ARRIVED.map((f) => (f.kind === 'wav' ? { ...f, tabOnly: true, transferId: lost[0]!.id } : f)),
      },
    ],
  ])('reads the title alone over small links when %s', (_what, over) => {
    show(state({ recordedHere: true, ...COPY, ...over }));
    expect(title()).toBe('Part of your recording may not have reached Maya');
    expect(said()).toEqual([]);
    expect(text()).not.toContain('Your recording is');
    expect(choices()).toEqual(['primary: Back to home', 'ghost: Rejoin', ...SMALL]);
  });

  // The room refuses this tab until the call has ended.
  it.each<[string, Partial<RoomState>, string, string[]]>([
    ['the copy in this browser', { backupUnsent: true, ...COPY, lastTakeBackups: files(false) }, 'Your recording is in this browser. Download it now.',
      ['primary: Download recording (4 MB)', 'secondary: Download studio audio (2 MB)', 'ghost: Back to home']],
    ['the copy in this tab', { backupUnsent: true, heldInTab: true, ...COPY, lastTakeBackups: files(true) }, IN_TAB,
      ['primary: Download recording (4 MB)', 'secondary: Download studio audio (2 MB)', 'ghost: Back to home']],
    ['an old copy in this browser', { backupTransfers: lost }, 'Your recording is in this browser. This tab can’t rejoin until the call has ended.',
      ['primary: Back to home']],
    ['nothing missing', {}, 'You can close this tab.', ['primary: Back to home']],
  ])('is not sent back into a call the host removed them from, with %s', (_what, over, words, buttons) => {
    show(state({ recordedHere: true, recordingReason: 'removed', ...over }));
    expect(text()).toContain(words);
    expect(text()).not.toContain('next time you open the room');
    expect(choices()).toEqual(buttons);
  });

  it('reads the good news when the host’s word comes later, with the focus on it', () => {
    const s = state({ recordedHere: true, backupUnsent: true, ...COPY, lastTakeBackups: files(false) });
    const { rerender, onDownload } = show(s);
    screen.getByRole('button', { name: 'Rejoin' }).focus();
    rerender(<LeftScreen slug="abc-defg-hij" state={{ ...s, backupUnsent: false }} hostName="Maya" onDownload={onDownload} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Your recording reached Maya' })).toHaveFocus();
  });
});

describe('everybody else', () => {
  it.each<[string, Partial<RoomState>, string]>([
    ['a producer', { role: 'producer' }, 'Your camera and voice weren’t recorded.'],
    ['a present-only device', { companion: true }, 'You can close this tab.'],
    ['a guest before any take', {}, 'Your camera and microphone are off. You can close this tab.'],
    ['a host before any take', { role: 'host' }, 'Your camera and microphone are off. You can close this tab.'],
  ])('%s reads that they left the call', (_who, over, words) => {
    show(state(over));
    expect(title()).toBe('You left the call');
    expect(text()).toContain(`You left the call${words}`);
    expect(choices()).toEqual(
      over.role === 'host' ? ['primary: Rejoin', 'ghost: Back to home'] : ['primary: Back to home', 'ghost: Rejoin']
    );
  });
});

describe('what the page gives away', () => {
  it('keeps names and folders apart from the words around them', () => {
    const { container, unmount } = show(
      host({ takes: [take({ folder: 'تسجيلات' }), attention([wrong({ who: 'نور علي' })], { take: 2, folder: 'تسجيلات' })] })
    );
    const apart = [...container.querySelectorAll('bdi')].map((el) => el.textContent);
    expect(new Set(apart)).toEqual(new Set(['نور', 'تسجيلات']));
    unmount();
    const guest = show(state({ recordedHere: true, ...COPY, lastTakeBackups: files(false) }), 'نور');
    expect([...guest.container.querySelectorAll('bdi')].map((el) => el.textContent)).toEqual(['نور', 'نور']);
  });

  it.each(SCREENS)('%s: no address, and no link but home and the files', (_view, s) => {
    show(s);
    expect(text()).not.toMatch(/https?:|abc-defg-hij|Dropbox/);
    const away = [...document.querySelectorAll('main a:not([download])')].map((a) => a.getAttribute('href'));
    expect(away).toEqual(['/']);
  });
});
